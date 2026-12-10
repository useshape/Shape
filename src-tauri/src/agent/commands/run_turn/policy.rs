use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

use crate::agent::commands::logging;
use crate::agent::commands::streaming::{self, ProxyContext};
use crate::agent::model_router;
use crate::agent::models::AgentState;
use crate::agent::tools::dispatch::{self, SideEffect, ToolCtx, ToolOutcome};
use crate::commands::pty::PtyState;
use crate::core::error::AppError;
use crate::core::ram_debug;

use super::*;

pub(crate) const MAX_FILE_CACHE_BYTES: usize = 32 * 1024 * 1024;

pub(crate) fn file_cache_insert(cache: &mut HashMap<String, String>, path: String, content: String) {
    cache.insert(path.clone(), content);
    loop {
        let total: usize = cache.values().map(|s| s.len()).sum();
        if total <= MAX_FILE_CACHE_BYTES || cache.len() <= 1 {
            break;
        }
        let victim = cache
            .iter()
            .filter(|(k, _)| k.as_str() != path)
            .max_by_key(|(_, v)| v.len())
            .map(|(k, _)| k.clone());
        match victim {
            Some(key) => {
                cache.remove(&key);
            }
            None => break,
        }
    }
}
/// After this many consecutive failed edits on one file without a re-read, block
/// further edit_file calls until the model reads the file again.
pub(super) const MAX_CONSECUTIVE_EDIT_FAILURES: usize = 3;
// Low bar on purpose: forced synthesis is a rescue path for turns that end with
// literally nothing to show, not a quality gate. The old 80-char bar triggered
// an extra hidden model call after turns that had already answered briefly.
pub(super) const SYNTHESIS_MIN_PROSE_CHARS: usize = 10;
pub(super) const SYNTHESIS_MAX_TOKENS: u32 = 900;

pub(super) const NUDGE_CONCISE_USER_REPLY: &str = "Stop calling tools. Give the user a short, concrete answer. \
Plain prose; bullets only if listing distinct items. No section headers, no soft closes.";

pub(super) const VACUOUS_VERIFY_MARKER: &str = "A count of OK/pass lines is not verification";
pub(super) const NUDGE_FALSE_GREEN: &str = "Do not stop. Those checks did not prove the bugs are gone. Print the actual leftover output of each case (raw markup, return value, or stderr — not a count of OK). Then edit only the lines that still fail, with a small SEARCH/REPLACE. Do not rewrite the whole file.";

pub(super) const NUDGE_IMPLEMENT_THE_PATCH: &str = "You described a patch or plan. That is not the work. \
Call create_file, apply_patch, or edit_file now and implement what the user asked for. \
Do not call save_plan. Do not reply with 'Patch plan prepared'.";

pub(super) const NUDGE_REASONING_ONLY: &str = "You thought but did not call any tools or reply to the user. \
Call the tools you need now (read/search/etc), or give a short answer. Do not only think again.";


pub(super) const NUDGE_ASK_REASONING_ONLY: &str = "You thought but did not call tools or answer. \
Read or search what you need, then answer the user. Do not only think again.";

pub(super) fn empty_length_needs_tool(finish_reason: Option<&str>, already: bool, cancelled: bool) -> bool {
    !already && !cancelled && finish_reason == Some("length")
}

pub(super) const NUDGE_START_EDITING: &str = "You've done a lot of read-only exploration. Prefer making progress now: \
edit/create the files the user asked for, call render_design_previews if they want a preview, \
or answer in plain prose. You may still read a specific file you need — avoid broad search/list loops.";

/// After this many consecutive read-only rounds, nudge once toward editing.
/// Code tasks routinely need many reads; keep Visual tight (preview thrash).
pub(super) fn readonly_nudge_after(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => 8,
        "ask" | "plan" => 12,
        _ => 3, // code / agent / review — a small edit should not tour the repo
    }
}

/// Hard-stop a read-only loop after enough explore rounds. Code mode needs
/// room for reviews and multi-file searches before forcing a reply.
pub(super) fn readonly_hard_stop_after(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => 16,
        "ask" | "plan" => 32,
        _ => 32,
    }
}

/// Read-only tools are deterministic within a turn (until a file is written), so an
/// identical repeated call is always a reasoning loop, never new information.
pub(super) const DEDUPED_READONLY_TOOLS: &[&str] = &[
    "read_file",
    "list_dir",
    "grep",
    "search_files",
    "search_codebase",
    "web_search",
    "visit_url",
    "plugin_list",
    "plugin_search",
    "plugin_tools",
    "list_terminals",
    "read_lints",
    "screenshot_page",
    "git_status",
    "git_diff",
    "git_log",
    "git_branches",
    "decide",
    "check_done",
    "codebase_overview",
    "map_module",
];

/// Tools that can change files on disk, so earlier reads may be stale afterwards.
/// Deliberately narrower than "not read-only": a blocked command, a plan save or a
/// todo update cannot invalidate a read, and treating them as if they could let the
/// agent re-read the same file after every failed shell attempt.
pub(super) const READ_INVALIDATING_TOOLS: &[&str] = &[
    "create_directory",
    "create_file",
    "edit_file",
    "apply_patch",
    "delete_file",
    "rename_file",
    "run_terminal",
    "write_to_terminal",
    "git_fetch",
    "git_stage",
    "git_commit",
    "git_create_branch",
    "git_switch",
    "git_sync",
    "git_worktree",
];

pub(super) fn tool_invalidates_reads(name: &str, tool_result: &str) -> bool {
    if name.starts_with("mcp_") {
        return true;
    }
    if !READ_INVALIDATING_TOOLS.contains(&name) {
        return false;
    }
    // Blocked or redirected commands never reached a shell, so nothing changed.
    !tool_result.starts_with("BLOCKED:")
        && !tool_result.starts_with(dispatch::REDIRECTED_TOOL_PREFIX)
}

/// Cap how many times the agent can call `wait` in one turn (stops sleep loops).
pub(super) const MAX_WAIT_CALLS_PER_TURN: usize = 6;

pub(super) fn duplicate_call_key(name: &str, arguments: &str) -> String {
    if name == "screenshot_page" {
        if let Ok(args) = serde_json::from_str::<Value>(arguments) {
            let url = args.get("url").and_then(|v| v.as_str());
            let path = args.get("path").and_then(|v| v.as_str());
            if let Ok(resolved) = crate::agent::tools::page_shot::resolve_page_url(url, path) {
                return format!("screenshot_page\u{1}{resolved}");
            }
        }
    }
    format!("{}\u{1}{}", name, arguments.trim())
}

/// Line range a `read_file` call asked for, defaulting to a whole-file read.
pub(super) fn read_file_range_args(arguments: &str) -> Option<(String, usize, usize)> {
    let args: Value = serde_json::from_str(arguments).ok()?;
    let path = args.get("path")?.as_str()?.to_string();
    if path.is_empty() {
        return None;
    }
    let start = args.get("start_line").and_then(|v| v.as_u64()).unwrap_or(1).max(1) as usize;
    let end = args
        .get("end_line")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
        .unwrap_or(usize::MAX);
    Some((path, start, end.max(start)))
}

/// The range a `read_file` result actually returned, which can be smaller than the
/// range asked for when the file is short or the default line budget kicks in.
pub(super) fn parse_read_result_range(tool_result: &str) -> Option<(usize, usize)> {
    tool_result.lines().take(3).find_map(|line| {
        let (start, end) = line
            .split(" (lines ")
            .nth(1)?
            .split(" of ")
            .next()?
            .split_once('-')?;
        Some((start.trim().parse().ok()?, end.trim().parse().ok()?))
    })
}

pub(super) fn duplicate_call_message(name: &str) -> String {
    if name == "screenshot_page" {
        return "DUPLICATE CALL BLOCKED: this page was already captured this turn. Do not call screenshot_page again. Use the earlier capture and continue.".to_string();
    }
    format!(
        "DUPLICATE CALL BLOCKED: you already called {} with these exact arguments this turn and the result has not changed. \
         Do not repeat it. Use the earlier result, try a different tool or different arguments, or answer the user.",
        name
    )
}

pub(super) fn read_file_path_arg(arguments: &str) -> Option<String> {
    let args: Value = serde_json::from_str(arguments).ok()?;
    let path = args.get("path")?.as_str()?.trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

pub(super) fn is_access_denied_result(result: &str) -> bool {
    let lower = result.to_lowercase();
    lower.contains("access denied")
        || lower.contains("sensitive file")
        || lower.contains("cannot be read by the ai")
}

pub(super) fn denied_path_retry_message(path: &str) -> String {
    format!(
        "Access denied (already told this turn): '{}' is blocked. Do not retry this path. \
Continue with other files or answer from what you already have.",
        path
    )
}

pub(super) fn looks_like_premature_success(content: &str) -> bool {
    let t = content.to_ascii_lowercase();
    t.contains("all tests pass")
        || t.contains("every test")
        || t.contains("complete and tested")
        || (t.contains("is complete") && t.contains("test"))
        || (t.contains("verified") && (t.contains("payload") || t.contains("behaviors")))
}

pub(super) const NUDGE_PREMATURE: &str = "Do not claim this is done. No tool result in this turn shows the check passing. \
Run the check and read its output, or say what is still unverified. Do not repeat a call you already made.";

/// Same arguments three times in one turn is a loop, even when other calls sit between them.
pub(super) fn note_repeat(counts: &mut HashMap<String, usize>, key: &str) -> bool {
    let n = counts.entry(key.to_string()).or_insert(0);
    *n += 1;
    *n >= 3
}

pub(super) fn user_words(text: &str) -> &str {
    text.split("<turn_context>").next().unwrap_or(text)
}

pub(super) fn request_text(messages: &[Value]) -> String {
    let mut found = String::new();
    for msg in messages {
        if msg.get("role").and_then(|r| r.as_str()) != Some("user") {
            continue;
        }
        let Some(text) = msg.get("content").and_then(|c| c.as_str()) else {
            continue;
        };
        let words = user_words(text).trim();
        if words.is_empty() || is_injected_nudge(words) {
            continue;
        }
        found = words.to_string();
    }
    found
}

pub(super) fn is_injected_nudge(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("Stop calling tools")
        || t.starts_with("Do not stop")
        || t.starts_with("Do not claim")
        || t.starts_with("Continue the task")
        || t.starts_with("You described a patch")
        || t.starts_with("You thought but")
        || t.starts_with("You've done a lot")
        || t.starts_with("Stop repeating")
        || t.starts_with("The last reply was cut")
        || t.starts_with("The last command")
        || t.starts_with("Enough research")
}

pub(super) fn named_request_paths(text: &str) -> Vec<String> {
    const EXTS: &[&str] = &[
        "rs", "ts", "tsx", "js", "jsx", "py", "go", "md", "json", "toml", "css", "scss", "html",
        "vue", "svelte", "sql", "yml", "yaml", "txt", "mjs", "cjs",
    ];
    let mut out = Vec::new();
    for raw in text.split(|c: char| {
        c.is_whitespace() || matches!(c, ',' | ';' | '(' | ')' | '"' | '\'' | '`' | '<' | '>' | '[' | ']')
    }) {
        let token = raw.trim_matches(|c: char| matches!(c, '.' | ':' | '?' | '!' | '*' | '#'));
        if token.len() < 3 || token.len() > 240 || token.contains("://") {
            continue;
        }
        let ext = token.rsplit('.').next().unwrap_or("");
        let file = token.contains('/') || token.contains('\\');
        if !file && !EXTS.contains(&ext) {
            continue;
        }
        out.push(token.replace('\\', "/"));
    }
    out.sort();
    out.dedup();
    out
}

pub(super) fn norm_path(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase()
}

pub(super) fn path_in_request(target: &str, named: &[String], allow_tests: bool) -> bool {
    if named.is_empty() {
        return true;
    }
    let target = norm_path(target);
    let file = target.rsplit('/').next().unwrap_or(&target);
    if allow_tests {
        let lower = file.to_ascii_lowercase();
        if lower.contains("test") || lower.contains("spec") {
            return true;
        }
    }
    let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(file);
    named.iter().any(|named_path| {
        let named_path = norm_path(named_path);
        if target == named_path || target.ends_with(&format!("/{named_path}")) || named_path.ends_with(&target) {
            return true;
        }
        let named_file = named_path.rsplit('/').next().unwrap_or(&named_path);
        if file == named_file {
            return true;
        }
        let named_stem = named_file.rsplit_once('.').map(|(s, _)| s).unwrap_or(named_file);
        stem.len() >= 4 && named_stem.len() >= 4 && (stem.starts_with(named_stem) || named_stem.starts_with(stem))
    })
}

pub(super) fn narrow_change(text: &str) -> bool {
    let t = text.to_ascii_lowercase();
    if t.contains("refactor")
        || t.contains("across the")
        || t.contains("all files")
        || t.contains("whole codebase")
        || t.contains("everywhere")
    {
        return false;
    }
    const NARROW: &[&str] = &[
        "typo",
        "rename ",
        "wording",
        "button label",
        "just change",
        "just fix",
        "just update",
        "only change",
        "only fix",
        "small change",
        "one line",
        "this file",
    ];
    NARROW.iter().any(|word| t.contains(word))
}

pub(super) fn write_targets(name: &str, arguments: &str) -> Vec<String> {
    let Ok(args) = serde_json::from_str::<Value>(arguments) else {
        return Vec::new();
    };
    if name == "apply_patch" {
        let Some(input) = args.get("input").and_then(|v| v.as_str()) else {
            return Vec::new();
        };
        let mut paths = Vec::new();
        for line in input.lines() {
            let line = line.trim();
            for prefix in ["*** Update File:", "*** Add File:", "*** Delete File:"] {
                if let Some(rest) = line.strip_prefix(prefix) {
                    let path = rest.trim();
                    if !path.is_empty() {
                        paths.push(path.to_string());
                    }
                }
            }
        }
        return paths;
    }
    if name == "rename_file" {
        return ["old_path", "new_path"]
            .into_iter()
            .filter_map(|key| args.get(key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
            .map(|s| s.to_string())
            .collect();
    }
    let key = match name {
        "edit_file" => "target_file",
        "create_file" | "delete_file" => "path",
        _ => return Vec::new(),
    };
    args.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| vec![s.to_string()])
        .unwrap_or_default()
}

pub(super) fn already_edited(target: &str, edited: &[String]) -> bool {
    let target = norm_path(target);
    edited.iter().any(|path| {
        let path = norm_path(path);
        path == target || path.ends_with(&format!("/{target}")) || target.ends_with(&format!("/{path}"))
    })
}

pub(super) fn scope_refusal(name: &str, arguments: &str, named: &[String], edited: &[String], narrow: bool, allow_tests: bool) -> Option<String> {
    let targets = write_targets(name, arguments);
    if targets.is_empty() {
        return None;
    }
    if !named.is_empty() {
        if let Some(bad) = targets.iter().find(|target| !path_in_request(target, named, allow_tests)) {
            return Some(format!(
                "BLOCKED: '{bad}' is outside the files named in the request ({}). Edit only those. If the bug is actually here, say so and stop instead of changing it.",
                named.join(", ")
            ));
        }
    }
    if narrow && edited.len() >= 2 && targets.iter().any(|target| !already_edited(target, edited)) {
        return Some(
            "BLOCKED: this was a small change and two files are already edited. Do not open more. Reply with what changed, or name the blocker."
                .to_string(),
        );
    }
    None
}

pub(super) fn concrete_check(name: &str, arguments: &str, content: &str) -> bool {
    if tool_result_looks_failed(content)
        || content.starts_with("BLOCKED:")
        || content.starts_with("ERROR:")
        || content.starts_with("FAIL")
    {
        return false;
    }
    match name {
        "check_done" => content.starts_with("PASS"),
        "read_lints" => {
            let lower = content.to_ascii_lowercase();
            content.len() > 8
                && (lower.contains("no error")
                    || lower.contains("0 error")
                    || lower.contains("no diagnostic")
                    || (!lower.contains("error") && !lower.contains("warning")))
        }
        "run_terminal" => {
            let command = serde_json::from_str::<Value>(arguments)
                .ok()
                .and_then(|v| v.get("command").and_then(|c| c.as_str()).map(|s| s.to_ascii_lowercase()))
                .unwrap_or_default();
            const MARKERS: &[&str] = &[
                "test", "lint", "pytest", "cargo", "vitest", "jest", "go test", "tsc", "ruff", "clippy",
            ];
            content.len() > 12 && MARKERS.iter().any(|marker| command.contains(marker))
        }
        _ => false,
    }
}

pub(super) fn remember_edit(edited: &mut Vec<String>, path: &str, project: &str) {
    let shown = display_path(path, project);
    if !shown.is_empty() && !already_edited(&shown, edited) {
        edited.push(shown);
    }
}

pub(super) fn display_path(path: &str, project: &str) -> String {
    let norm = path.replace('\\', "/");
    let root = project.replace('\\', "/");
    norm.strip_prefix(&root)
        .unwrap_or(&norm)
        .trim_start_matches('/')
        .to_string()
}

pub(super) fn recovery_text(edited: &[String], last_failure: &str) -> String {
    let mut out = String::from(
        "Stopped so this turn does not keep repeating and spending usage.\n",
    );
    if edited.is_empty() {
        out.push_str("No files were changed.\n");
    } else {
        out.push_str("Files touched: ");
        out.push_str(&edited.join(", "));
        out.push_str(".\nRestore this message to undo those files.\n");
    }
    let line: String = last_failure
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .chars()
        .take(180)
        .collect();
    if !line.trim().is_empty() {
        out.push_str("Last problem: ");
        out.push_str(line.trim());
        out.push_str(".\n");
    }
    out.push_str("Say continue to pick up from here, or say what to change.");
    out
}

pub(super) fn note_failure(last_failure: &mut String, tool: &str, content: &str) {
    if !(tool_result_looks_failed(content) || content.starts_with("ERROR:") || content.starts_with("BLOCKED:")) {
        return;
    }
    let line = content
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(content);
    let clipped: String = line.trim().chars().take(180).collect();
    *last_failure = format!("{tool}: {clipped}");
}

/// One recoverable tool error is not a reason to end the run. Three in a row is a loop.
pub(super) fn tool_error_stops_run(consecutive_errors: usize) -> bool {
    consecutive_errors >= 3
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum StreamDrop {
    Retry,
    KeepPartial,
    FailTurn,
}

/// A dropped model stream used to end the turn immediately. Retry once, then keep
/// any reply already shown, or fail the turn when nothing was produced.
pub(super) fn stream_drop_action(
    loop_count: usize,
    has_visible_text: bool,
    already_retried: bool,
    cancelled: bool,
) -> StreamDrop {
    if cancelled {
        return if loop_count > 1 || has_visible_text {
            StreamDrop::KeepPartial
        } else {
            StreamDrop::FailTurn
        };
    }
    if !already_retried {
        return StreamDrop::Retry;
    }
    if loop_count > 1 || has_visible_text {
        StreamDrop::KeepPartial
    } else {
        StreamDrop::FailTurn
    }
}

pub(super) fn looks_like_patch_plan_stall(content: &str) -> bool {
    let t = content.to_ascii_lowercase();
    t.contains("patch plan prepared")
        || t.contains("next steps: apply patch")
        || t.contains("apply patch with code files")
        || (t.contains("patch plan") && t.contains("next steps"))
}

/// True when `incoming` is the same user-facing prose we already showed.
pub(super) fn is_repeat_prose(existing: &str, incoming: &str) -> bool {
    let incoming = strip_tool_markup(incoming);
    if incoming.chars().count() < 48 {
        return false;
    }
    let existing = strip_tool_markup(existing);
    if existing.contains(&incoming) {
        return true;
    }
    let prefix: String = incoming.chars().take(240).collect();
    prefix.chars().count() >= 80 && existing.contains(&prefix)
}

/// Skip the model narrating its own stop. A short "nothing left to do" is not a reply.
pub(super) fn is_redundant_coda(existing: &str, incoming: &str) -> bool {
    let lower = strip_tool_markup(incoming).to_lowercase();
    let trimmed = lower.trim();
    let short = trimmed.chars().count() < 320;
    if short
        && (trimmed.contains("nothing left to do")
            || trimmed.contains("nothing more to do")
            || trimmed.contains("nothing else to do")
            || trimmed.contains("no further action")
            || trimmed.contains("the answer is up above")
            || trimmed.contains("there is nothing left")
            || trimmed.contains("there's nothing left"))
    {
        return true;
    }
    if !has_substantive_text(existing) {
        return false;
    }
    lower.contains("nothing more to do")
        || lower.contains("the answer is up above")
        || lower.contains("that was a question, not a change request")
}

pub(super) fn tool_result_looks_failed(result: &str) -> bool {
    let lower = result.to_lowercase();
    if lower.contains("exit code 0") || lower.contains("exit=0") {
        return false;
    }
    lower.contains("exit code ")
        || lower.contains("exit=")
        || lower.contains("error spawning")
        || lower.contains("command failed")
        || lower.contains("failed command")
        || lower.contains("syntax errors")
        || lower.contains("eperm:")
        || lower.contains("enoent")
}

pub(super) const PROMPT_SYNTHESIS_USER: &str = "Write a short answer for the user from the tool results below. \
Plain prose; bullets only if listing distinct items. No `##` headers or report formatting.";

pub(super) fn strip_tool_markup(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut in_tag = false;
    for c in content.chars() {
        if c == '<' {
            in_tag = true;
            continue;
        }
        if c == '>' {
            in_tag = false;
            continue;
        }
        if !in_tag {
            out.push(c);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn has_substantive_text(content: &str) -> bool {
    strip_tool_markup(content).chars().count() >= SYNTHESIS_MIN_PROSE_CHARS
}

pub(super) fn has_written_summary(finished_signal: &Option<String>) -> bool {
    finished_signal
        .as_ref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

pub(super) fn record_usage(config: &AgentTurnConfig<'_>, input_tokens: usize, output_tokens: usize) {
    config
        .agent_state
        .record_turn_usage(config.proxy_ctx.turn_id.as_deref(), input_tokens, output_tokens);
}

pub(super) fn collect_tool_context(api_messages: &[Value]) -> String {
    api_messages
        .iter()
        .filter(|m| m.get("role").and_then(|r| r.as_str()) == Some("tool"))
        .filter_map(|m| m.get("content").and_then(|c| c.as_str()))
        .take(24)
        .map(|s| clip_text(s, 2500))
        .collect::<Vec<_>>()
        .join("\n\n---\n\n")
}

pub(super) async fn synthesize_from_tool_context(
    config: &AgentTurnConfig<'_>,
    instruction: &str,
) -> String {
    let tool_context = collect_tool_context(config.api_messages);
    if tool_context.trim().is_empty() {
        return "Exploration finished but no findings were captured. Try asking again with a narrower question."
            .to_string();
    }
    let prompt = format!(
        "{}\n\n<tool_results>\n{}\n</tool_results>",
        instruction, tool_context
    );
    let proxy_ctx = config.proxy_ctx.clone().fresh_request();
    match streaming::complete_chat_with_max_tokens(
        config.client,
        config.api_key,
        &prompt,
        "auto",
        SYNTHESIS_MAX_TOKENS,
        &proxy_ctx,
    )
    .await
    {
        Ok((s, inp, out)) => {
            record_usage(config, inp, out);
            if has_substantive_text(&s) {
                s
            } else {
                clip_text(&tool_context, 4000)
            }
        }
        Err(_) => clip_text(&tool_context, 4000),
    }
}

pub(super) async fn force_text_response(
    config: &mut AgentTurnConfig<'_>,
    final_full_response: &mut String,
    total_input_tokens: &mut usize,
    total_output_tokens: &mut usize,
    nudge: &str,
) {
    if config.cancel.is_cancelled() {
        return;
    }
    if has_substantive_text(final_full_response) {
        return;
    }
    config.proxy_ctx.refresh_request_id();
    config.api_messages.push(json!({
        "role": "user",
        "content": nudge,
    }));
    let empty_tools: &[Value] = &[];
    match streaming::stream_chat_with_retry(
        config.client,
        config.api_key,
        config.api_messages,
        empty_tools,
        config.app_handle,
        config.cancel.clone(),
        config.proxy_model,
        &config.proxy_ctx,
    )
    .await
    {
        Ok(outcome) => {
            record_usage(config, outcome.input_tokens, outcome.output_tokens);
            *total_input_tokens += outcome.input_tokens;
            *total_output_tokens += outcome.output_tokens;
            if !outcome.content.trim().is_empty()
                && !is_repeat_prose(final_full_response, &outcome.content)
                && !is_redundant_coda(final_full_response, &outcome.content)
            {
                final_full_response.push_str(&outcome.content);
            } else if outcome.content.trim().is_empty() {
                // fall through to synthesize below
            }
        }
        Err(e) => {
            logging::warn("chat", &format!("Synthesis stream failed: {}", e));
        }
    }

    if !has_substantive_text(final_full_response) {
        let fallback = synthesize_from_tool_context(
            config,
            PROMPT_SYNTHESIS_USER,
        )
        .await;
        if !fallback.trim().is_empty() {
            final_full_response.push_str(&fallback);
            emit_turn_chat_token(config, fallback.clone());
        }
    }
}

