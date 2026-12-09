use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

use super::logging;
use super::streaming::{self, ProxyContext};
use crate::agent::model_router;
use crate::agent::models::AgentState;
use crate::agent::tools::dispatch::{self, SideEffect, ToolCtx, ToolOutcome};
use crate::commands::pty::PtyState;
use crate::core::error::AppError;
use crate::core::ram_debug;

pub const MAX_TOOL_LOOPS: usize = 50;
/// Code/Review: Cursor-scale room for long builds. Soft Continue-style stop only
/// after this many tool rounds — not a short “task too big” wall.
pub const MAX_TOOL_LOOPS_CODE: usize = 800;
pub const MAX_TOOL_LOOPS_VISUAL: usize = 25;

pub fn max_loops_for_mode(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => MAX_TOOL_LOOPS_VISUAL,
        "code" | "agent" | "review" => MAX_TOOL_LOOPS_CODE,
        _ => MAX_TOOL_LOOPS,
    }
}
/// Drop the largest cached file contents once this turn's cache exceeds the cap.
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
const MAX_CONSECUTIVE_EDIT_FAILURES: usize = 3;
// Low bar on purpose: forced synthesis is a rescue path for turns that end with
// literally nothing to show, not a quality gate. The old 80-char bar triggered
// an extra hidden model call after turns that had already answered briefly.
const SYNTHESIS_MIN_PROSE_CHARS: usize = 10;
const SYNTHESIS_MAX_TOKENS: u32 = 900;

const NUDGE_CONCISE_USER_REPLY: &str = "Stop calling tools. Give the user a short, concrete answer. \
Plain prose; bullets only if listing distinct items. No section headers, no soft closes.";

const VACUOUS_VERIFY_MARKER: &str = "A count of OK/pass lines is not verification";
const NUDGE_FALSE_GREEN: &str = "Do not stop. Those checks did not prove the bugs are gone. Print the actual leftover output of each case (raw markup, return value, or stderr — not a count of OK). Then edit only the lines that still fail, with a small SEARCH/REPLACE. Do not rewrite the whole file.";
const NUDGE_CONTINUE_OR_FINISH: &str = "Continue the task. If you still need to read or edit files, \
call the appropriate tools now. If the work is done, reply to the user in plain prose (finish is optional).";

const NUDGE_IMPLEMENT_THE_PATCH: &str = "You described a patch or plan. That is not the work. \
Call create_file, apply_patch, or edit_file now and implement what the user asked for. \
Do not call save_plan. Do not reply with 'Patch plan prepared'.";

const NUDGE_REASONING_ONLY: &str = "You thought but did not call any tools or reply to the user. \
Call the tools you need now (read/search/etc), or give a short answer. Do not only think again.";


const NUDGE_ASK_REASONING_ONLY: &str = "You thought but did not call tools or answer. \
Read or search what you need, then answer the user. Do not only think again.";

fn empty_length_needs_tool(finish_reason: Option<&str>, already: bool, cancelled: bool) -> bool {
    !already && !cancelled && finish_reason == Some("length")
}

const NUDGE_START_EDITING: &str = "You've done a lot of read-only exploration. Prefer making progress now: \
edit/create the files the user asked for, call render_design_previews if they want a preview, \
or answer in plain prose. You may still read a specific file you need — avoid broad search/list loops.";

/// After this many consecutive read-only rounds, nudge once toward editing.
/// Code tasks routinely need many reads; keep Visual tight (preview thrash).
fn readonly_nudge_after(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => 8,
        "ask" | "plan" => 12,
        _ => 3, // code / agent / review — a small edit should not tour the repo
    }
}

/// Hard-stop a read-only loop after enough explore rounds. Code mode needs
/// room for reviews and multi-file searches before forcing a reply.
fn readonly_hard_stop_after(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => 16,
        "ask" | "plan" => 32,
        _ => 32,
    }
}

/// Read-only tools are deterministic within a turn (until a file is written), so an
/// identical repeated call is always a reasoning loop, never new information.
const DEDUPED_READONLY_TOOLS: &[&str] = &[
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
const READ_INVALIDATING_TOOLS: &[&str] = &[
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

fn tool_invalidates_reads(name: &str, tool_result: &str) -> bool {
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
const MAX_WAIT_CALLS_PER_TURN: usize = 6;

fn duplicate_call_key(name: &str, arguments: &str) -> String {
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
fn read_file_range_args(arguments: &str) -> Option<(String, usize, usize)> {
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
fn parse_read_result_range(tool_result: &str) -> Option<(usize, usize)> {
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

fn duplicate_call_message(name: &str) -> String {
    if name == "screenshot_page" {
        return "DUPLICATE CALL BLOCKED: this page was already captured this turn. Do not call screenshot_page again. Use the earlier capture and continue.".to_string();
    }
    format!(
        "DUPLICATE CALL BLOCKED: you already called {} with these exact arguments this turn and the result has not changed. \
         Do not repeat it. Use the earlier result, try a different tool or different arguments, or answer the user.",
        name
    )
}

fn read_file_path_arg(arguments: &str) -> Option<String> {
    let args: Value = serde_json::from_str(arguments).ok()?;
    let path = args.get("path")?.as_str()?.trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

fn is_access_denied_result(result: &str) -> bool {
    let lower = result.to_lowercase();
    lower.contains("access denied")
        || lower.contains("sensitive file")
        || lower.contains("cannot be read by the ai")
}

fn denied_path_retry_message(path: &str) -> String {
    format!(
        "Access denied (already told this turn): '{}' is blocked. Do not retry this path. \
Continue with other files or answer from what you already have.",
        path
    )
}

fn looks_like_premature_success(content: &str) -> bool {
    let t = content.to_ascii_lowercase();
    t.contains("all tests pass")
        || t.contains("every test")
        || t.contains("complete and tested")
        || (t.contains("is complete") && t.contains("test"))
        || (t.contains("verified") && (t.contains("payload") || t.contains("behaviors")))
}

const NUDGE_PREMATURE: &str = "Do not claim this is done. No tool result in this turn shows the check passing. \
Run the check and read its output, or say what is still unverified. Do not repeat a call you already made.";

/// Same arguments three times in one turn is a loop, even when other calls sit between them.
fn note_repeat(counts: &mut HashMap<String, usize>, key: &str) -> bool {
    let n = counts.entry(key.to_string()).or_insert(0);
    *n += 1;
    *n >= 3
}

fn user_words(text: &str) -> &str {
    text.split("<turn_context>").next().unwrap_or(text)
}

fn request_text(messages: &[Value]) -> String {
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

fn is_injected_nudge(text: &str) -> bool {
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

fn named_request_paths(text: &str) -> Vec<String> {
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

fn norm_path(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase()
}

fn path_in_request(target: &str, named: &[String], allow_tests: bool) -> bool {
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

fn narrow_change(text: &str) -> bool {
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

fn write_targets(name: &str, arguments: &str) -> Vec<String> {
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

fn already_edited(target: &str, edited: &[String]) -> bool {
    let target = norm_path(target);
    edited.iter().any(|path| {
        let path = norm_path(path);
        path == target || path.ends_with(&format!("/{target}")) || target.ends_with(&format!("/{path}"))
    })
}

fn scope_refusal(name: &str, arguments: &str, named: &[String], edited: &[String], narrow: bool, allow_tests: bool) -> Option<String> {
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

fn concrete_check(name: &str, arguments: &str, content: &str) -> bool {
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

fn remember_edit(edited: &mut Vec<String>, path: &str, project: &str) {
    let shown = display_path(path, project);
    if !shown.is_empty() && !already_edited(&shown, edited) {
        edited.push(shown);
    }
}

fn display_path(path: &str, project: &str) -> String {
    let norm = path.replace('\\', "/");
    let root = project.replace('\\', "/");
    norm.strip_prefix(&root)
        .unwrap_or(&norm)
        .trim_start_matches('/')
        .to_string()
}

fn recovery_text(edited: &[String], last_failure: &str) -> String {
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

fn note_failure(last_failure: &mut String, content: &str) {
    if tool_result_looks_failed(content) || content.starts_with("ERROR:") || content.starts_with("BLOCKED:") {
        *last_failure = content.to_string();
    }
}

/// Model often narrates the next step ("Let me try the edit again") as plain text
/// and then the turn ends because text-without-tools is treated as completion.
/// Only the tail counts — a finished answer that mentions "I'll implement…" mid-body
/// is not unfinished, and nudging it makes the model repeat the whole reply.
fn looks_like_incomplete_work(content: &str) -> bool {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return false;
    }
    const MARKERS: &[&str] = &[
        "let me check",
        "let me look",
        "let me read",
        "let me try",
        "let me fix",
        "let me edit",
        "let me open",
        "let me run",
        "let me see",
        "let me pull",
        "let me find",
        "let me grab",
        "i'll ",
        "i will ",
        "i am going to",
        "i'm going to",
        "try again",
        "edit again",
        "need to read",
        "need to edit",
        "going to ",
        "i should ",
        "one more",
        "once more",
        "retry",
        "next i ",
        "i can try",
        "let's ",
        "installing",
        "next i'll",
        "i'll install",
        "i'll add",
        "i'll update",
        "i'll rebuild",
        "continuing",
        "working on",
        "still need",
        "hang on",
        "one sec",
        "give me a moment",
    ];
    let last_line = trimmed
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(trimmed)
        .trim()
        .to_lowercase();
    if !MARKERS.iter().any(|m| last_line.contains(m)) {
        return false;
    }
    // A long finished write-up can mention "I'll implement…" in a step. Only treat
    // it as unfinished when the last line is a short next-step pledge.
    let chars = trimmed.chars().count();
    let ends_complete = matches!(trimmed.as_bytes().last(), Some(b'.' | b'!' | b'?' | b'`'));
    if chars >= 280 && ends_complete && last_line.chars().count() >= 80 {
        return false;
    }
    true
}

fn looks_like_patch_plan_stall(content: &str) -> bool {
    let t = content.to_ascii_lowercase();
    t.contains("patch plan prepared")
        || t.contains("next steps: apply patch")
        || t.contains("apply patch with code files")
        || (t.contains("patch plan") && t.contains("next steps"))
}

/// True when `incoming` is the same user-facing prose we already showed.
fn is_repeat_prose(existing: &str, incoming: &str) -> bool {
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
fn is_redundant_coda(existing: &str, incoming: &str) -> bool {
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

fn tool_result_looks_failed(result: &str) -> bool {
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

const PROMPT_SYNTHESIS_USER: &str = "Write a short answer for the user from the tool results below. \
Plain prose; bullets only if listing distinct items. No `##` headers or report formatting.";

fn strip_tool_markup(content: &str) -> String {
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

fn has_substantive_text(content: &str) -> bool {
    strip_tool_markup(content).chars().count() >= SYNTHESIS_MIN_PROSE_CHARS
}

fn has_written_summary(finished_signal: &Option<String>) -> bool {
    finished_signal
        .as_ref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

fn record_usage(config: &AgentTurnConfig<'_>, input_tokens: usize, output_tokens: usize) {
    config
        .agent_state
        .record_turn_usage(config.proxy_ctx.turn_id.as_deref(), input_tokens, output_tokens);
}

fn collect_tool_context(api_messages: &[Value]) -> String {
    api_messages
        .iter()
        .filter(|m| m.get("role").and_then(|r| r.as_str()) == Some("tool"))
        .filter_map(|m| m.get("content").and_then(|c| c.as_str()))
        .take(24)
        .map(|s| clip_text(s, 2500))
        .collect::<Vec<_>>()
        .join("\n\n---\n\n")
}

async fn synthesize_from_tool_context(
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

async fn force_text_response(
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

pub struct AgentTurnConfig<'a> {
    pub client: &'a Client,
    pub api_key: &'a str,
    pub api_messages: &'a mut Vec<Value>,
    pub tools: &'a [Value],
    pub model: &'a str,
    /// Model id sent to Shape Cloud (Auto stays `auto`; website resolves billing).
    pub proxy_model: &'a str,
    pub mode: &'a str,
    pub project_path: &'a str,
    /// Where this conversation is saved. Chat tools run in a scratch folder, so this
    /// stays the talk store instead of that folder.
    pub history_store: &'a str,
    /// Open code project Chat must not modify. None in Code.
    pub sealed_project: Option<&'a str>,
    pub app_handle: &'a tauri::AppHandle,
    pub agent_state: &'a AgentState,
    pub index_state: Option<&'a crate::agent::index::IndexState>,
    pub mcp_state: Option<&'a crate::mcp::McpState>,
    pub pty_state: Option<&'a PtyState>,
    pub cancel: tokio_util::sync::CancellationToken,
    pub proxy_ctx: ProxyContext,
    pub max_loops: usize,
    pub emit_complete: bool,
}

pub struct AgentTurnOutcome {
    pub response_text: String,
    pub loop_count: usize,
    /// When the model stream died mid-turn (e.g. provider 403), we keep the
    /// partial tool transcript but surface this to the UI as `chat_complete.error`.
    pub interrupt_error: Option<String>,
    /// True when any tool wrote/deleted files this turn (drives the post-turn
    /// incremental index refresh).
    pub wrote_files: bool,
}

fn emit_turn_chat_token(config: &AgentTurnConfig<'_>, chunk: impl Into<String>) {
    let chunk = crate::agent::tools::browse::strip_data_urls(&chunk.into());
    if chunk.is_empty() {
        return;
    }
    let _ = config.app_handle.emit(
        "chat_token",
        json!({
            "chunk": chunk,
            "turnId": config.proxy_ctx.turn_id,
            "conversationId": config.proxy_ctx.conversation_id,
        }),
    );
}

pub async fn run_agent_turn(mut config: AgentTurnConfig<'_>) -> Result<AgentTurnOutcome, AppError> {
    let mut loop_count = 0usize;
    let mut total_input_tokens = 0usize;
    let mut total_output_tokens = 0usize;
    let mut read_paths: HashSet<String> = HashSet::new();
    let mut edit_fail_counts: HashMap<String, usize> = HashMap::new();
    let mut needs_reread: HashSet<String> = HashSet::new();
    let mut file_cache: HashMap<String, String> = HashMap::new();
    let mut executed_readonly_calls: HashSet<String> = HashSet::new();
    let mut plugin_search_used = false;
    let mut plugin_run_keys: HashSet<String> = HashSet::new();
    // Line ranges already returned for each file this turn.
    let mut read_coverage: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
    let mut wait_calls = 0usize;
    let mut web_lookups = 0usize;
    let mut final_full_response = String::new();
    let mut finished_signal: Option<String> = None;
    let mut ended_with_text_completion = false;
    let mut interrupt_error: Option<String> = None;
    let mut wrote_files = false;
    let mut empty_response_retried = false;
    let mut incomplete_text_nudged = false;
    let mut false_green_nudged = false;
    let mut saw_vacuous_verification = false;
    let mut reasoning_only_nudged = false;
    let mut consecutive_readonly_rounds = 0usize;
    let mut explore_nudge_sent = false;
    let mut length_retried = false;
    let mut repeat_key = String::new();
    let mut repeat_n = 0usize;
    let mut error_key = String::new();
    let mut error_n = 0usize;
    let mut shell_fail_n = 0usize;
    let mut stuck = false;
    let mut last_round_failed = false;
    let mut truncated_retries = 0usize;
    let mut denied_paths: HashSet<String> = HashSet::new();
    let mut call_counts: HashMap<String, usize> = HashMap::new();
    let mut premature_nudged = false;
    let mut saw_concrete_check = false;
    let mut scope_blocks = 0usize;
    let mut edited_files: Vec<String> = Vec::new();
    let mut last_failure = String::new();
    let request = request_text(config.api_messages);
    let named_paths = named_request_paths(&request);
    let narrow = narrow_change(&request);
    let allow_test_files = request.to_ascii_lowercase().contains("test");

    let turn_id = config.proxy_ctx.turn_id.clone();
    let conversation_id = config.proxy_ctx.conversation_id.clone();
    crate::agent::parent_resume::set_parent_turn_active(conversation_id.as_deref(), true);
    struct ParentTurnGuard {
        id: Option<String>,
    }
    impl Drop for ParentTurnGuard {
        fn drop(&mut self) {
            crate::agent::parent_resume::set_parent_turn_active(self.id.as_deref(), false);
        }
    }
    let _parent_guard = ParentTurnGuard {
        id: conversation_id.clone(),
    };

    ram_debug::snapshot(
        "turn_start",
        &format!(
            "mode={} max_loops={} {}",
            config.mode,
            config.max_loops,
            ram_debug::digest_messages(config.api_messages)
        ),
    );
    let ram_stop = tokio_util::sync::CancellationToken::new();
    if ram_debug::enabled() {
        let stop = ram_stop.clone();
        tokio::spawn(async move {
            let mut sec = 0u64;
            loop {
                tokio::select! {
                    _ = stop.cancelled() => break,
                    _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                        sec += 1;
                        ram_debug::snapshot("sampler", &format!("sec={sec} agent_turn_alive=1"));
                    }
                }
            }
        });
    }
    struct RamSamplerGuard(tokio_util::sync::CancellationToken);
    impl Drop for RamSamplerGuard {
        fn drop(&mut self) {
            self.0.cancel();
        }
    }
    let _ram_sampler_guard = RamSamplerGuard(ram_stop.clone());
    let mut live_tools = config.tools.to_vec();
    let mut pack_sig = String::new();

    'outer: loop {
        if config.cancel.is_cancelled() {
            logging::info("chat", "Cancelled by user");
            break;
        }
        if loop_count >= config.max_loops {
            logging::warn(
                "chat",
                &format!("Hit max tool-loop iterations ({}), pausing", config.max_loops),
            );
            let note = format!("\n\n{}\n", recovery_text(&edited_files, &last_failure));
            final_full_response.push_str(&note);
            emit_turn_chat_token(&config, note.clone());
            break;
        }
        loop_count += 1;
        config.proxy_ctx.refresh_request_id();
        ram_debug::snapshot(
            "turn_loop",
            &format!(
                "loop={}/{} readonly_streak={} final_resp_chars={} {} {}",
                loop_count,
                config.max_loops,
                consecutive_readonly_rounds,
                final_full_response.len(),
                ram_debug::digest_messages(config.api_messages),
                ram_debug::digest_file_cache(&file_cache),
            ),
        );

        if let Some(cid) = conversation_id.as_deref() {
            let updates = crate::agent::parent_resume::take_pending(cid);
            if !updates.is_empty() {
                let body = updates.join("\n\n");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": format!("<subagent_update>\n{body}\n</subagent_update>\nThe background thread finished. Use this result and reply to the user. Do not stay silent, and do not wait for another thread unless you still need it."),
                }));
            }
        }

        // Reset the UI activity label: we're back in the model, not a tool.
        streaming::emit_chat_status(
            &config.app_handle,
            json!({ "phase": "model", "conversationId": conversation_id }),
        );

        {
            let conv = conversation_id.clone().unwrap_or_default();
            let packs = config.agent_state.session_packs(&conv);
            let sig = packs.signature();
            if sig != pack_sig {
                let steer = crate::agent::tools::schema::SteerPacks {
                    workspace: packs.workspace,
                    plugins: packs.plugins,
                    browse: packs.browse,
                    web: packs.web,
                    git: packs.git,
                    terminal: packs.terminal,
                    media: packs.media,
                    reverse: packs.reverse,
                    mods: packs.mods,
                    explore: packs.explore,
                    git_write: packs.git_write,
                    hint: String::new(),
                };
                let family = model_router::model_family(config.model);
                live_tools = if config.mode.eq_ignore_ascii_case("agent") {
                    crate::agent::tools::schema::apply_talk_tools(
                        crate::agent::tools::schema::apply_steer_packs(
                            crate::agent::tools::schema::stable_tools(family),
                            &steer,
                        ),
                    )
                } else {
                    crate::agent::tools::schema::assemble_tools(
                        family,
                        &steer,
                        config.mode,
                        config.agent_state.chat_memory_enabled(),
                    )
                };
                if config.agent_state.review_adversarial_enabled() {
                    crate::agent::tools::schema::include_adversarial_review(&mut live_tools);
                }
                pack_sig = sig;
            }
        }
        if crate::agent::subagents::spawn_depth(conversation_id.as_deref()) >= 2 {
            crate::agent::tools::schema::strip_spawn_subagent(&mut live_tools);
        }
        let allowed_tool_names = crate::agent::tools::schema::listed_tool_names(&live_tools);

        let outcome = match streaming::stream_chat_with_retry(
            config.client,
            config.api_key,
            config.api_messages,
            &live_tools,
            config.app_handle,
            config.cancel.clone(),
            config.proxy_model,
            &config.proxy_ctx,
        )
        .await
        {
            Ok(o) => o,
            Err(e) => {
                logging::warn(
                    "chat",
                    &format!("Stream failed on loop {}: {}", loop_count, e),
                );
                if loop_count > 1 || !final_full_response.trim().is_empty() {
                    // Keep the tool transcript for the user, but mark the turn as
                    // failed so the UI shows an error card (tool_result tags are hidden).
                    interrupt_error = Some(e.to_string());
                    break 'outer;
                }
                return Err(e);
            }
        };

        if outcome.cached_tokens > 0 {
            logging::info(
                "chat",
                &format!("Prompt cache read {} tokens", outcome.cached_tokens),
            );
        }
        record_usage(&config, outcome.input_tokens, outcome.output_tokens);
        total_input_tokens += outcome.input_tokens;
        total_output_tokens += outcome.output_tokens;
        append_persisted_think(&mut final_full_response, outcome.reasoning.as_deref());

        if config.cancel.is_cancelled() {
            break;
        }

        // Provider signaled failure (common with Gemini via OpenRouter while emitting
        // a huge tool-arg payload). Retry once with tools still enabled — do not fall
        // through to a tool-less synthesis that invents design concepts as prose.
        let finish_failed = outcome.finish_reason.as_deref() == Some("error");
        if finish_failed && outcome.tool_calls.is_empty() {
            if !empty_response_retried {
                empty_response_retried = true;
                loop_count = loop_count.saturating_sub(1);
                logging::warn(
                    "chat",
                    "Provider finish_reason=error with no tool calls — retrying once with tools",
                );
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Retrying after model error", "conversationId": conversation_id }),
                );
                continue;
            }
            interrupt_error = Some(format!(
                "The model ({}) failed while preparing tools. Try again or pick a different model.",
                config.model
            ));
            break 'outer;
        }

        if !outcome.content.is_empty() {
            // Final answers always land in the reply. Brief mid-tool checkpoints
            // (Cursor-style sanity notes) also surface; long essays stay API-only.
            if outcome.tool_calls.is_empty() || streaming::is_brief_checkpoint(&outcome.content) {
                if !is_repeat_prose(&final_full_response, &outcome.content)
                    && !is_redundant_coda(&final_full_response, &outcome.content)
                {
                    if !outcome.tool_calls.is_empty() && !final_full_response.ends_with('\n') {
                        final_full_response.push('\n');
                    }
                    final_full_response.push_str(&outcome.content);
                    if !outcome.tool_calls.is_empty() {
                        final_full_response.push_str("\n\n");
                    }
                }
            }
        }

        if outcome.content.trim().is_empty()
            && outcome.tool_calls.is_empty()
            && !outcome.had_reasoning
            && outcome.output_tokens == 0
        {
            if loop_count == 1 && config.emit_complete && !empty_response_retried {
                // Providers occasionally return a blank first completion; retry once
                // before surfacing an error to the user.
                empty_response_retried = true;
                loop_count = 0;
                logging::warn("chat", "Empty model response on first loop — retrying once");
                continue;
            }
            if loop_count <= 1 && config.emit_complete {
                // `send_chat_message` emits chat_complete (with the error) for us.
                return Err(AppError::Message(format!(
                    "The model ({}) returned an empty response. Try again or pick a different model.",
                    config.model
                )));
            }
            break;
        }

        // Empty content and no tools: a length-limited think dump used to `break`
        // here, so the later length retry never ran and the turn died with 0 tools.
        if outcome.content.trim().is_empty() && outcome.tool_calls.is_empty() {
            if empty_length_needs_tool(
                outcome.finish_reason.as_deref(),
                length_retried,
                config.cancel.is_cancelled(),
            ) {
                length_retried = true;
                logging::info("chat", "Length limit with no tool call — dropping the dump and requiring a tool");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last reply used the whole output budget on thinking and called no tools. Do not continue that text. Call one tool now.",
                }));
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Hit output limit — retrying", "conversationId": conversation_id }),
                );
                continue;
            }
            if outcome.had_reasoning
                && !reasoning_only_nudged
                && !config.cancel.is_cancelled()
                && loop_count < config.max_loops
            {
                reasoning_only_nudged = true;
                let nudge = if config.mode.eq_ignore_ascii_case("ask") {
                    NUDGE_ASK_REASONING_ONLY
                } else {
                    NUDGE_REASONING_ONLY
                };
                logging::info(
                    "chat",
                    &format!(
                        "Reasoning-only stop in {} mode — nudging model to continue",
                        config.mode
                    ),
                );
                config.api_messages.push(json!({
                    "role": "user",
                    "content": nudge,
                }));
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Continuing", "conversationId": conversation_id }),
                );
                continue;
            }
            break;
        }

        // OpenCode/Claude send tool_calls with empty content. Storing a Flash plan
        // essay here re-bills tens of thousands of tokens on every later loop.
        let stored_content = if !outcome.tool_calls.is_empty() {
            if streaming::is_brief_checkpoint(&outcome.content) {
                Value::String(outcome.content.clone())
            } else {
                Value::Null
            }
        } else if outcome.content.is_empty() {
            Value::Null
        } else {
            Value::String(outcome.content.clone())
        };
        let mut assistant_msg = json!({
            "role": "assistant",
            "content": stored_content,
        });
        // Do not echo think tokens into the next request. A 12k-token dump stored as
        // `reasoning` becomes ~150k characters on every later loop (regex-log: 164k in).
        if !outcome.tool_calls.is_empty() {
            let calls: Vec<Value> = outcome
                .tool_calls
                .iter()
                .map(|c| {
                    json!({
                        "id": c.id,
                        "type": "function",
                        "function": {
                            "name": c.name,
                            "arguments": c.arguments,
                        }
                    })
                })
                .collect();
            assistant_msg["tool_calls"] = Value::Array(calls);
        }
        // Do not rewrite earlier assistant messages here. Gemini/OpenAI implicit
        // prompt cache requires a byte-identical prefix across tool loops; stripping
        // reasoning from prior turns forces a full re-bill of ~20k input tokens.
        config.api_messages.push(assistant_msg);

        if outcome.tool_calls.is_empty() {
            if outcome.finish_reason.as_deref() == Some("length")
                && !length_retried
                && !config.cancel.is_cancelled()
            {
                length_retried = true;
                // A cut-off essay is not progress. Drop it so the next call is a tool call.
                config.api_messages.pop();
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last reply was cut off before it did anything. Do not continue it. Call one tool now.",
                }));
                continue;
            }
            let content = outcome.content.trim();
            // Models often narrate the next tool step as prose ("Let me try the edit
            // again") and stop. Nudge once so the turn does not die mid-task.
            if saw_vacuous_verification
                && !false_green_nudged
                && !config.cancel.is_cancelled()
            {
                false_green_nudged = true;
                logging::info("chat", "Victory lap after vacuous tests — demanding real output");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_FALSE_GREEN,
                }));
                continue;
            }
            if last_round_failed
                && !incomplete_text_nudged
                && !config.cancel.is_cancelled()
            {
                incomplete_text_nudged = true;
                logging::info("chat", "Text-only reply after a failed tool — nudging to recover");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last command or edit failed. Do not stop and do not rewrite the whole file. Fix the lines that failed, or explain the blocker.",
                }));
                continue;
            }
            if !incomplete_text_nudged
                && !config.cancel.is_cancelled()
                && (
                    (loop_count > 1 && looks_like_incomplete_work(content))
                    || (!wrote_files && looks_like_patch_plan_stall(content))
                )
            {
                incomplete_text_nudged = true;
                logging::info(
                    "chat",
                    "Text-only reply looks unfinished — nudging model to continue or finish",
                );
                config.api_messages.push(json!({
                    "role": "user",
                    "content": if last_round_failed {
                        "The last command failed. Do not stop. Read the error, adjust, and continue the task (or explain the blocker if you are genuinely stuck)."
                    } else if looks_like_patch_plan_stall(content) {
                        NUDGE_IMPLEMENT_THE_PATCH
                    } else {
                        NUDGE_CONTINUE_OR_FINISH
                    },
                }));
                continue;
            }
            if !premature_nudged
                && !saw_concrete_check
                && looks_like_premature_success(content)
                && !config.cancel.is_cancelled()
            {
                premature_nudged = true;
                logging::info("chat", "Done claim without a passing check — asking for evidence");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_PREMATURE,
                }));
                continue;
            }
            ended_with_text_completion = !content.is_empty();
            break;
        }

        let tool_calls = outcome.tool_calls;
        let mut round_failed = false;

        // OpenCode: a length-capped step must not run truncated tool JSON.
        if outcome.finish_reason.as_deref() == Some("length") {
            let any_truncated = tool_calls.iter().any(|c| {
                serde_json::from_str::<Value>(&c.arguments).is_err()
            });
            if any_truncated {
                truncated_retries += 1;
                logging::info("chat", "Output limit cut off a tool call — not executing truncated arguments");
                for call in &tool_calls {
                    let truncated = serde_json::from_str::<Value>(&call.arguments).is_err();
                    let msg = if truncated {
                        "ERROR: Tool arguments were cut off by the output limit. Do not resend the whole file. Call edit_file with a small SEARCH/REPLACE for only the broken lines."
                    } else {
                        "ERROR: A sibling tool call was truncated, so this call was not run. Retry with a smaller edit."
                    };
                    push_tool_result(config.api_messages, &call.id, &call.name, msg);
                }
                last_round_failed = true;
                // OpenCode caps truncated-arg recovery; a fourth giant rewrite is a doom loop.
                if truncated_retries >= 4 {
                    config.api_messages.push(json!({
                        "role": "user",
                        "content": "Stop repeating that call. Reply with what you have, or name the blocker.",
                    }));
                    break 'outer;
                }
                continue;
            }
        }

        // A multi-call batch of read-only tools has no ordering dependencies, so
        // execute it concurrently instead of one call at a time. This is where
        // most of the "gathering context" latency in a turn comes from.
        let parallel_batch = tool_calls.len() > 1
            && tool_calls
                .iter()
                .all(|c| DEDUPED_READONLY_TOOLS.contains(&c.name.as_str()));

        if parallel_batch {
            if config.cancel.is_cancelled() {
                break 'outer;
            }

            // Streaming already announced the first tool while the call was parsed.

            // The duplicate-call / denied-path guards still apply per call.
            let mut plugin_search_in_batch = false;
            let mut web_budget = MAX_WEB_LOOKUPS_PER_TURN.saturating_sub(web_lookups);
            let blocked: Vec<Option<String>> = tool_calls
                .iter()
                .map(|call| {
                    if is_web_lookup(&call.name) {
                        if web_budget == 0 {
                            return Some(ENOUGH_RESEARCH.to_string());
                        }
                        web_budget -= 1;
                    }
                    if call.name == "plugin_list" || call.name == "plugin_tools" {
                        return Some(
                            "Skip catalog dumps. plugin_search once, then plugin_run the recommended slug with the args it listed."
                                .to_string(),
                        );
                    }
                    if call.name == "plugin_search" {
                        if plugin_search_used || plugin_search_in_batch {
                            return Some(
                                "You already ran plugin_search this turn. plugin_run the recommended slug from that result exactly. Do not invent slugs. Do not web_search."
                                    .to_string(),
                            );
                        }
                        plugin_search_in_batch = true;
                    }
                    if call.name == "read_file" {
                        if let Some(path) = read_file_path_arg(&call.arguments) {
                            let abs = resolve_abs(&path, config.project_path);
                            if denied_paths.contains(&abs) || denied_paths.contains(&path) {
                                return Some(denied_path_retry_message(&path));
                            }
                        }
                    }
                    let key = duplicate_call_key(&call.name, &call.arguments);
                    if executed_readonly_calls.insert(key) {
                        None
                    } else {
                        Some(duplicate_call_message(&call.name))
                    }
                })
                .collect();
            web_lookups = MAX_WEB_LOOKUPS_PER_TURN.saturating_sub(web_budget);
            if plugin_search_in_batch {
                plugin_search_used = true;
            }

            let ctxs: Vec<ToolCtx<'_>> = tool_calls
                .iter()
                .map(|_| ToolCtx {
                    project_path: config.project_path,
                    mode: config.mode,
                    app_handle: config.app_handle,
                    agent_state: config.agent_state,
                    client: config.client,
                    api_key: config.api_key,
                    cancel: config.cancel.clone(),
                    index_state: config.index_state,
                    mcp_state: config.mcp_state,
                    pty_state: config.pty_state,
                    turn_id: turn_id.clone(),
                    conversation_id: conversation_id.clone(),
                    sealed_project: config.sealed_project,
                    allowed_tools: Some(allowed_tool_names.as_slice()),
                })
                .collect();

            let run_indices: Vec<usize> = blocked
                .iter()
                .enumerate()
                .filter(|(_, b)| b.is_none())
                .map(|(i, _)| i)
                .collect();
            let executed = futures::future::join_all(run_indices.iter().map(|&i| {
                let call = &tool_calls[i];
                dispatch::execute_tool_safe(&call.name, &call.arguments, &ctxs[i])
            }))
            .await;

            let mut results: Vec<Option<ToolOutcome>> =
                tool_calls.iter().map(|_| None).collect();
            for (&i, out) in run_indices.iter().zip(executed) {
                results[i] = Some(out);
            }

            let mut round_had_real_explore = false;
            // Emit and record results in the model's original call order.
            for (i, call) in tool_calls.iter().enumerate() {
                if let Some(msg) = &blocked[i] {
                    push_tool_result(config.api_messages, &call.id, &call.name, msg);
                    continue;
                }
                let Some(tool_outcome) = results[i].take() else {
                    continue;
                };
                if !tool_outcome.ui_chunk.is_empty() {
                    upsert_terminal_ui_chunk(&mut final_full_response, &tool_outcome.ui_chunk);
                    emit_turn_chat_token(&config, tool_outcome.ui_chunk.clone());
                    track_stream_chunk(&config, &tool_outcome.ui_chunk, None);
                }
                push_tool_result(
                    config.api_messages,
                    &call.id,
                    &call.name,
                    &tool_outcome.tool_result,
                );
                if call.name == "read_file" && is_access_denied_result(&tool_outcome.tool_result) {
                    if let Some(path) = read_file_path_arg(&call.arguments) {
                        denied_paths.insert(resolve_abs(&path, config.project_path));
                        denied_paths.insert(path);
                    }
                } else {
                    round_had_real_explore = true;
                }
                if tool_result_looks_failed(&tool_outcome.tool_result) {
                    round_failed = true;
                }
                if concrete_check(&call.name, &call.arguments, &tool_outcome.tool_result) {
                    saw_concrete_check = true;
                }
                note_failure(&mut last_failure, &tool_outcome.tool_result);
                if let Some(SideEffect::FileRead { path, content }) = &tool_outcome.side_effect {
                    let abs = resolve_abs(path, config.project_path);
                    read_paths.insert(abs.clone());
                    file_cache_insert(&mut file_cache, abs.clone(), content.clone());
                    if let Some(range) = parse_read_result_range(&tool_outcome.tool_result) {
                        read_coverage.entry(abs.clone()).or_default().push(range);
                    }
                    edit_fail_counts.remove(&abs);
                    needs_reread.remove(&abs);
                }
                if let Some(SideEffect::PageScreenshot { tag }) = &tool_outcome.side_effect {
                    let tag = tag.clone();
                    drop_prior_page_shots(config.api_messages);
                    inject_page_screenshot(&mut config, &tag).await;
                }
            }

            // Prune only as overflow protection. Rewriting earlier tool results
            // busts the cached prompt prefix (Claude Code uses cache_edits instead).
            prune_turn_api_history(
                config.api_messages,
                &mut read_coverage,
                &mut executed_readonly_calls,
                loop_count,
            );

            // Skip explore counting when every call was a duplicate or denied retry.
            if !round_had_real_explore {
                last_round_failed = round_failed;
                continue;
            }
            consecutive_readonly_rounds += 1;
            let hard_stop = readonly_hard_stop_after(config.mode);
            if consecutive_readonly_rounds >= hard_stop {
                logging::warn(
                    "chat",
                    &format!(
                        "Read-only thrash after {} rounds — synthesizing reply",
                        consecutive_readonly_rounds
                    ),
                );
                if !has_substantive_text(&final_full_response) {
                    force_text_response(
                        &mut config,
                        &mut final_full_response,
                        &mut total_input_tokens,
                        &mut total_output_tokens,
                        NUDGE_CONCISE_USER_REPLY,
                    )
                    .await;
                }
                break 'outer;
            }
            if consecutive_readonly_rounds >= readonly_nudge_after(config.mode) && !explore_nudge_sent {
                explore_nudge_sent = true;
                logging::info("chat", "Read-only thrash — nudging model toward editing");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_START_EDITING,
                }));
            }
            last_round_failed = round_failed;
            continue;
        }

        let mut round_had_write = false;
        let mut round_had_real_explore = false;
        for call in tool_calls {
            if config.cancel.is_cancelled() {
                break 'outer;
            }

            if is_web_lookup(&call.name) {
                if web_lookups >= MAX_WEB_LOOKUPS_PER_TURN {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        ENOUGH_RESEARCH,
                    );
                    continue;
                }
                web_lookups += 1;
            }

            if call.name == "read_file" {
                if let Some(path) = read_file_path_arg(&call.arguments) {
                    let abs = resolve_abs(&path, config.project_path);
                    if denied_paths.contains(&abs) || denied_paths.contains(&path) {
                        push_tool_result(
                            config.api_messages,
                            &call.id,
                            &call.name,
                            &denied_path_retry_message(&path),
                        );
                        continue;
                    }
                }
            }

            // Loop guard: an identical read-only call cannot yield new information.
            // Block it with an actionable message instead of burning another result.
            if call.name == "plugin_search" {
                if plugin_search_used {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        "You already ran plugin_search this turn. plugin_run the recommended slug from that result exactly. Do not invent slugs. Do not web_search.",
                    );
                    continue;
                }
                plugin_search_used = true;
            }
            if call.name == "plugin_list" || call.name == "plugin_tools" {
                push_tool_result(
                    config.api_messages,
                    &call.id,
                    &call.name,
                    "Skip catalog dumps. plugin_search once, then plugin_run the recommended slug with the args it listed.",
                );
                continue;
            }
            if call.name == "ask_user" && plugin_search_used {
                push_tool_result(
                    config.api_messages,
                    &call.id,
                    &call.name,
                    "Do not ask the user which plugin action to run. plugin_run the recommended slug from plugin_search now.",
                );
                continue;
            }
            if call.name == "plugin_run" {
                let slug = serde_json::from_str::<Value>(&call.arguments)
                    .ok()
                    .and_then(|v| {
                        v.get("slug")
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_ascii_uppercase())
                    })
                    .unwrap_or_default();
                let key = if slug.contains("LIST") {
                    format!("plugin_run\u{1}{slug}")
                } else {
                    duplicate_call_key(&call.name, &call.arguments)
                };
                if !plugin_run_keys.insert(key) {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        "You already listed that. plugin_run the FETCH/HISTORY/GET slug with the id from that list. Do not list again.",
                    );
                    continue;
                }
            }
            if DEDUPED_READONLY_TOOLS.contains(&call.name.as_str()) {
                let key = duplicate_call_key(&call.name, &call.arguments);
                if !executed_readonly_calls.insert(key) {
                    let msg = duplicate_call_message(&call.name);
                    push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                    continue;
                }
                // Paging through a file produces a different key every time, so exact-argument
                // dedup never catches it. Compare line coverage instead.
                if call.name == "read_file" {
                    if let Some((path, start, end)) = read_file_range_args(&call.arguments) {
                        let abs = resolve_abs(&path, config.project_path);
                        let covered = read_coverage
                            .get(&abs)
                            .is_some_and(|seen| seen.iter().any(|(s, e)| *s <= start && *e >= end));
                        if covered && !needs_reread.contains(&abs) {
                            let msg = format!(
                                "DUPLICATE READ BLOCKED: lines {}-{} of '{}' are already in this conversation and the file has not changed since. \
                                 Scroll back to the earlier read_file result, or read a range you have not seen yet.",
                                start,
                                if end == usize::MAX { "end".to_string() } else { end.to_string() },
                                path
                            );
                            push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                            continue;
                        }
                    }
                }
            }

            if let Some(msg) = scope_refusal(
                &call.name,
                &call.arguments,
                &named_paths,
                &edited_files,
                narrow,
                allow_test_files,
            ) {
                push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                note_failure(&mut last_failure, &msg);
                scope_blocks += 1;
                if scope_blocks >= 2 {
                    stuck = true;
                }
                continue;
            }

            if call.name == "wait" {
                wait_calls += 1;
                if wait_calls > MAX_WAIT_CALLS_PER_TURN {
                    let msg = format!(
                        "BLOCKED: wait was called {} times this turn. Poll once more with read_terminal if needed, then continue or call finish.",
                        MAX_WAIT_CALLS_PER_TURN
                    );
                    push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                    continue;
                }
            }

            let mut tool_hint: Option<String> = None;
            if call.name == "edit_file" || call.name == "apply_patch" {
                let target = primary_edit_target(&call.name, &call.arguments).unwrap_or_default();
                    if !target.is_empty() {
                        let abs = resolve_abs(&target, config.project_path);
                        if needs_reread.contains(&abs) {
                            let fails = edit_fail_counts.get(&abs).copied().unwrap_or(0);
                            if fails >= MAX_CONSECUTIVE_EDIT_FAILURES {
                                stuck = true;
                            }
                            let hint_msg = format!(
                                "BLOCKED: edit_file on '{}' failed {} time(s) this turn. \
                                 Call read_file on it now (required), then retry with a unique SEARCH block from the latest content.",
                                target, fails.max(1)
                            );
                            push_tool_result(config.api_messages, &call.id, &call.name, &hint_msg);
                            let ui = format!("\n<tool_result>\n[edit_file] {}\n</tool_result>\n", hint_msg);
                            emit_turn_chat_token(&config, ui.clone());
                            final_full_response.push_str(&ui);
                            continue;
                        }
                        if !read_paths.contains(&abs) && std::path::Path::new(&abs).exists() {
                            tool_hint = Some(format!(
                                "Hint: you have not read '{}' this turn. Call read_file first if the edit fails.",
                                target
                            ));
                        }
                    }
            }

            // Serve unchanged full-file reads from the turn cache when possible.
            if call.name == "read_file" {
                if let Ok(args_val) = serde_json::from_str::<Value>(&call.arguments) {
                    let path = args_val.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let has_range = args_val.get("start_line").is_some()
                        || args_val.get("end_line").is_some();
                    if !path.is_empty() && !has_range {
                        let abs = resolve_abs(path, config.project_path);
                        if !needs_reread.contains(&abs) {
                            if let Some(cached) = file_cache.get(&abs) {
                                let cap = crate::agent::tools::files::MAX_READ_CHARS;
                                let display = if cached.chars().count() > cap {
                                    let head: String = cached.chars().take(cap).collect();
                                    format!(
                                        "{}\n\n[truncated — file longer than {cap} chars; call read_file again with start_line/end_line to see more]\n\
                                         [served from turn cache]",
                                        head
                                    )
                                } else {
                                    format!("{}\n\n[served from turn cache — content unchanged since last read/write]", cached)
                                };
                                let ui = format!("\n<cat>{}</cat>\n", path);
                                upsert_terminal_ui_chunk(&mut final_full_response, &ui);
                                emit_turn_chat_token(&config, ui.clone());
                                track_stream_chunk(&config, &ui, None);
                                push_tool_result(config.api_messages, &call.id, &call.name, &display);
                                if let Some(range) = parse_read_result_range(cached) {
                                    read_coverage.entry(abs.clone()).or_default().push(range);
                                }
                                read_paths.insert(abs.clone());
                                edit_fail_counts.remove(&abs);
                                continue;
                            }
                        }
                    }
                }
            }

            let ctx = ToolCtx {
                project_path: config.project_path,
                mode: config.mode,
                app_handle: config.app_handle,
                agent_state: config.agent_state,
                client: config.client,
                api_key: config.api_key,
                cancel: config.cancel.clone(),
                index_state: config.index_state,
                mcp_state: config.mcp_state,
                pty_state: config.pty_state,
                turn_id: turn_id.clone(),
                conversation_id: conversation_id.clone(),
                sealed_project: config.sealed_project,
                allowed_tools: Some(allowed_tool_names.as_slice()),
            };

            let tool_outcome = dispatch::execute_tool_safe(&call.name, &call.arguments, &ctx).await;

            // Writing to disk can change what read-only tools would return, so repeated
            // reads become legitimate again.
            if tool_invalidates_reads(&call.name, &tool_outcome.tool_result) {
                executed_readonly_calls.clear();
                read_coverage.clear();
                round_had_write = true;
            }

            if call.name == "read_file" {
                if let (Some((path, _, _)), Some(range)) = (
                    read_file_range_args(&call.arguments),
                    parse_read_result_range(&tool_outcome.tool_result),
                ) {
                    let abs = resolve_abs(&path, config.project_path);
                    read_coverage.entry(abs).or_default().push(range);
                }
            }

            if !tool_outcome.ui_chunk.is_empty() {
                upsert_terminal_ui_chunk(&mut final_full_response, &tool_outcome.ui_chunk);
                emit_turn_chat_token(&config, tool_outcome.ui_chunk.clone());
                track_stream_chunk(&config, &tool_outcome.ui_chunk, None);
            }

            let mut content = tool_outcome.tool_result.clone();
            if let Some(hint) = tool_hint {
                content = format!("{}\n\n{}", hint, content);
            }
            if content.contains(VACUOUS_VERIFY_MARKER) {
                saw_vacuous_verification = true;
            }
            if concrete_check(&call.name, &call.arguments, &content) {
                saw_concrete_check = true;
            }
            note_failure(&mut last_failure, &content);
            if call.name == "run_terminal" && tool_result_looks_failed(&content) {
                shell_fail_n += 1;
                if shell_fail_n >= 4 {
                    content.push_str(
                        "\n\nThe shell keeps failing. Do not retry a missing program with small variants. Install it, pick a command that exists in CURRENT CONTEXT, or finish the task with file tools.",
                    );
                }
            } else if call.name == "run_terminal" {
                shell_fail_n = 0;
            }
            push_tool_result(config.api_messages, &call.id, &call.name, &content);

            if call.name == "read_file" && is_access_denied_result(&content) {
                if let Some(path) = read_file_path_arg(&call.arguments) {
                    denied_paths.insert(resolve_abs(&path, config.project_path));
                    denied_paths.insert(path);
                }
            } else {
                round_had_real_explore = true;
            }

            if tool_result_looks_failed(&content) {
                round_failed = true;
            }
            let call_key = format!("{}\u{1}{}", call.name, call.arguments.trim());
            if call_key == repeat_key {
                repeat_n += 1;
            } else {
                repeat_key = call_key.clone();
                repeat_n = 1;
            }
            let raw = tool_outcome.tool_result.as_str();
            if raw.starts_with("ERROR:") || raw.starts_with("BLOCKED:") {
                let sig: String = raw.chars().take(160).collect();
                if sig == error_key {
                    error_n += 1;
                } else {
                    error_key = sig;
                    error_n = 1;
                }
            } else {
                error_n = 0;
            }
            if repeat_n >= 3 || note_repeat(&mut call_counts, &call_key) || error_n >= 3 || shell_fail_n >= 8 {
                stuck = true;
            }

            // Track failed edits so we force a re-read before the next attempt.
            if (call.name == "edit_file" || call.name == "apply_patch")
                && (raw.starts_with("ERROR:") || raw.starts_with("BLOCKED:"))
            {
                if let Some(target) = primary_edit_target(&call.name, &call.arguments) {
                    let abs = resolve_abs(&target, config.project_path);
                    let fails = edit_fail_counts.entry(abs.clone()).or_insert(0);
                    *fails += 1;
                    file_cache.remove(&abs);
                    needs_reread.insert(abs);
                    if *fails >= MAX_CONSECUTIVE_EDIT_FAILURES {
                        stuck = true;
                    }
                }
            }

            if let Some(effect) = tool_outcome.side_effect {
                match effect {
                    SideEffect::FileRead { path, content: file_content } => {
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.insert(abs.clone());
                        file_cache_insert(&mut file_cache, abs.clone(), file_content);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                    }
                    SideEffect::FileWritten { path, content: file_content } => {
                        wrote_files = true;
                        remember_edit(&mut edited_files, &path, config.project_path);
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.insert(abs.clone());
                        file_cache_insert(&mut file_cache, abs.clone(), file_content);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                    }
                    SideEffect::FilesWritten { files } => {
                        wrote_files = true;
                        for (path, file_content) in files {
                            remember_edit(&mut edited_files, &path, config.project_path);
                            let abs = resolve_abs(&path, config.project_path);
                            read_paths.insert(abs.clone());
                            file_cache_insert(&mut file_cache, abs.clone(), file_content);
                            edit_fail_counts.remove(&abs);
                            needs_reread.remove(&abs);
                        }
                    }
                    SideEffect::FileDeleted { path } => {
                        wrote_files = true;
                        remember_edit(&mut edited_files, &path, config.project_path);
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.remove(&abs);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                        file_cache.remove(&abs);
                    }
                    SideEffect::Finished { summary } => {
                        finished_signal = Some(summary.unwrap_or_default());
                    }
                    SideEffect::PageScreenshot { tag } => {
                        drop_prior_page_shots(config.api_messages);
                        inject_page_screenshot(&mut config, &tag).await;
                    }
                }
            }
        }

        last_round_failed = round_failed;

        if stuck && !config.cancel.is_cancelled() {
            let note = format!("\n\n{}\n", recovery_text(&edited_files, &last_failure));
            if !final_full_response.contains("Stopped so this turn does not keep repeating") {
                final_full_response.push_str(&note);
                emit_turn_chat_token(&config, note);
            }
            break;
        }

        if finished_signal.is_some() {
            let stall = finished_signal
                .as_deref()
                .is_some_and(looks_like_patch_plan_stall);
            if saw_vacuous_verification && !false_green_nudged && !config.cancel.is_cancelled() {
                false_green_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish after vacuous tests — demanding real output");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_FALSE_GREEN,
                }));
                continue;
            }
            if last_round_failed && !incomplete_text_nudged && !config.cancel.is_cancelled() {
                incomplete_text_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish after a failed tool — nudging model to recover");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last command failed. Do not finish yet. Recover from the error or explain the blocker, then continue the task.",
                }));
                continue;
            }
            if !premature_nudged
                && !saw_concrete_check
                && finished_signal.as_deref().is_some_and(looks_like_premature_success)
                && !config.cancel.is_cancelled()
            {
                premature_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish claimed success without a passing check");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_PREMATURE,
                }));
                continue;
            }
            if stall && !wrote_files && !incomplete_text_nudged && !config.cancel.is_cancelled() {
                incomplete_text_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish with a patch plan and no files — nudging to implement");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_IMPLEMENT_THE_PATCH,
                }));
                continue;
            }
            break;
        }

        if round_had_write {
            consecutive_readonly_rounds = 0;
        } else if !round_had_real_explore {
            // Denied-path / duplicate-only rounds do not count toward the explore cap.
        } else {
            consecutive_readonly_rounds += 1;
            let hard_stop = readonly_hard_stop_after(config.mode);
            if consecutive_readonly_rounds >= hard_stop {
                logging::warn(
                    "chat",
                    &format!(
                        "Read-only thrash after {} rounds — synthesizing reply",
                        consecutive_readonly_rounds
                    ),
                );
                if !has_substantive_text(&final_full_response) {
                    force_text_response(
                        &mut config,
                        &mut final_full_response,
                        &mut total_input_tokens,
                        &mut total_output_tokens,
                        NUDGE_CONCISE_USER_REPLY,
                    )
                    .await;
                }
                break;
            }
            if consecutive_readonly_rounds >= readonly_nudge_after(config.mode) && !explore_nudge_sent {
                explore_nudge_sent = true;
                logging::info("chat", "Read-only thrash — nudging model toward editing");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_START_EDITING,
                }));
            }
        }

        prune_turn_api_history(
            config.api_messages,
            &mut read_coverage,
            &mut executed_readonly_calls,
            loop_count,
        );
    }

    if let Some(ref summary) = finished_signal {
        if !summary.trim().is_empty() && !final_full_response.contains(summary.as_str()) {
            final_full_response.push_str(summary);
            final_full_response.push('\n');
            let chunk = format!("{}\n", summary);
            emit_turn_chat_token(&config, chunk.clone());
            track_stream_chunk(&config, &chunk, None);
        }
    }

    if !has_written_summary(&finished_signal)
        && !ended_with_text_completion
        && !has_substantive_text(&final_full_response)
        && interrupt_error.is_none()
        && !config.cancel.is_cancelled()
    {
            logging::info("chat", "No written summary yet — forcing synthesis stream");
            force_text_response(
                &mut config,
                &mut final_full_response,
                &mut total_input_tokens,
                &mut total_output_tokens,
                NUDGE_CONCISE_USER_REPLY,
            )
            .await;
    }

    // Page JPEGs stay in the model follow-up (`inject_page_screenshot`) and the
    // live Browser pane. Putting them in the assistant transcript froze the UI
    // (100k+ character data URLs on every save and render).

    // `chat_complete` (with stats) is emitted from `send_chat_message` after the turn returns.

    ram_debug::snapshot(
        "turn_end",
        &format!(
            "loops={loop_count} wrote_files={wrote_files} resp_chars={} {} {}",
            final_full_response.len(),
            ram_debug::digest_messages(config.api_messages),
            ram_debug::digest_file_cache(&file_cache),
        ),
    );

    Ok(AgentTurnOutcome {
        response_text: final_full_response,
        loop_count,
        interrupt_error,
        wrote_files,
    })
}

const MAX_WEB_LOOKUPS_PER_TURN: usize = 6;
const ENOUGH_RESEARCH: &str = "Enough research this turn. Implement the files the user asked for now. Do not search or visit more pages.";

fn is_web_lookup(name: &str) -> bool {
    name == "web_search" || name == "visit_url"
}

fn prune_turn_api_history(
    api_messages: &mut Vec<Value>,
    read_coverage: &mut HashMap<String, Vec<(usize, usize)>>,
    executed_readonly_calls: &mut HashSet<String>,
    loop_count: usize,
) {
    // Rewrite old tool results every fourth step so the cached prefix stays
    // stable between those steps.
    if loop_count != 1 && loop_count % 4 != 0 {
        return;
    }
    if super::messages::clear_old_tool_results(api_messages) {
        read_coverage.clear();
        executed_readonly_calls.clear();
    }
    super::messages::compact_old_tool_call_args(api_messages);
}

fn primary_edit_target(name: &str, arguments: &str) -> Option<String> {
    let args: Value = serde_json::from_str(arguments).ok()?;
    if name == "edit_file" {
        return args
            .get("target_file")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
    }
    if name == "apply_patch" {
        let input = args.get("input").and_then(|v| v.as_str())?;
        for line in input.lines() {
            let line = line.trim();
            for prefix in ["*** Update File:", "*** Add File:", "*** Delete File:"] {
                if let Some(rest) = line.strip_prefix(prefix) {
                    let path = rest.trim();
                    if !path.is_empty() {
                        return Some(path.to_string());
                    }
                }
            }
        }
    }
    None
}

fn push_tool_result(api_messages: &mut Vec<Value>, id: &str, name: &str, content: &str) {
    ram_debug::tool(name, id, content.len(), &content.chars().take(80).collect::<String>());
    api_messages.push(json!({
        "role": "tool",
        "tool_call_id": id,
        "name": name,
        "content": content,
    }));
}

/// Keep only the latest page or file image in the live turn. Each JPEG is tens of
/// thousands of input tokens, and the next action only needs the current frame.
fn drop_prior_page_shots(api_messages: &mut Vec<Value>) {
    api_messages.retain(|msg| !is_injected_page_shot(msg));
}

fn is_injected_page_shot(msg: &Value) -> bool {
    if msg.get("role").and_then(|role| role.as_str()) != Some("user") {
        return false;
    }
    match msg.get("content") {
        Some(Value::String(text)) => super::messages::is_page_shot_text(text),
        Some(Value::Array(parts)) => parts.iter().any(|part| {
            part.get("text")
                .and_then(|text| text.as_str())
                .is_some_and(super::messages::is_page_shot_text)
        }),
        _ => false,
    }
}

async fn inject_page_screenshot(config: &mut AgentTurnConfig<'_>, tag: &str) {
    if model_router::model_accepts_images(config.model) {
        super::messages::push_page_screenshot_followup(config.api_messages, tag, config.model);
        return;
    }
    match super::caption::describe_attached_images(
        config.client,
        config.api_key,
        tag,
        &config.proxy_ctx,
        Some(&config.cancel),
    )
    .await
    {
        Ok(desc) if !desc.trim().is_empty() => {
            config.api_messages.push(json!({
                "role": "user",
                "content": format!(
                    "{}\n\n[image description]\n{desc}\n\nUse this description. If the image does not show the goal, keep working.",
                    super::messages::page_shot_lead(tag)
                ),
            }));
        }
        _ => {
            super::messages::push_page_screenshot_followup(config.api_messages, tag, config.model);
        }
    }
}

/// Keep `<think>` in the saved transcript so Worked-for still shows thoughts after
/// reload. API history strips these before the next model request.
fn append_persisted_think(accumulated: &mut String, reasoning: Option<&str>) {
    let Some(text) = reasoning.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    if accumulated.contains(text) {
        return;
    }
    accumulated.push_str("<think>\n");
    accumulated.push_str(text);
    accumulated.push_str("\n</think>\n");
}

fn track_stream_chunk(config: &AgentTurnConfig<'_>, chunk: &str, activity_label: Option<&str>) {
    if chunk.is_empty() {
        return;
    }
    let proj = if config.history_store.is_empty()
        || crate::agent::commands::history::is_chat_work_dir(config.history_store)
    {
        None
    } else {
        Some(config.history_store)
    };
    config
        .agent_state
        .append_in_flight(
            chunk,
            activity_label,
            proj,
            config.proxy_ctx.conversation_id.as_deref(),
        );
}

fn resolve_abs(path: &str, project_path: &str) -> String {
    crate::agent::security::paths::resolve_safe_path(path, project_path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string())
}

fn upsert_terminal_ui_chunk(accumulated: &mut String, chunk: &str) {
    if chunk.contains("<browse_session") {
        upsert_tagged_block(accumulated, chunk, "<browse_session", "</browse_session>");
        return;
    }
    if chunk.contains("<todos") {
        upsert_tagged_block(accumulated, chunk, "<todos", "</todos>");
        return;
    }
    if chunk.contains("<generated_svg")
        || chunk.contains("<generated_image")
        || chunk.contains("<generated_audio")
    {
        upsert_media_chunk(accumulated, chunk);
        return;
    }
    let tag = if chunk.contains("<terminal_command") {
        ("<terminal_command", "</terminal_command>")
    } else if chunk.contains("<edit_pending") {
        ("<edit_pending", "</edit_pending>")
    } else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(id) = extract_xml_attr(chunk, "id") else {
        accumulated.push_str(chunk);
        return;
    };

    let marker = format!("id=\"{}\"", id);
    let Some(marker_pos) = accumulated.rfind(&marker) else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(block_start) = accumulated[..marker_pos].rfind(tag.0) else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(rel_end) = accumulated[block_start..].find(tag.1) else {
        accumulated.push_str(chunk);
        return;
    };

    let block_end = block_start + rel_end + tag.1.len();
    accumulated.replace_range(block_start..block_end, chunk);
}

fn upsert_media_chunk(accumulated: &mut String, chunk: &str) {
    let Some(id) = extract_xml_attr(chunk, "media_id") else {
        accumulated.push_str(chunk);
        return;
    };
    let marker = format!("media_id=\"{id}\"");
    let Some(marker_pos) = accumulated.rfind(&marker) else {
        accumulated.push_str(chunk);
        return;
    };
    let start_tag = if chunk.contains("<generated_svg") {
        "<generated_svg"
    } else if chunk.contains("<generated_audio") {
        "<generated_audio"
    } else {
        "<generated_image"
    };
    let end_tag = if chunk.contains("<generated_svg") {
        "</generated_svg>"
    } else if chunk.contains("<generated_audio") {
        "</generated_audio>"
    } else {
        "</generated_image>"
    };
    let Some(block_start) = accumulated[..marker_pos].rfind(start_tag) else {
        accumulated.push_str(chunk);
        return;
    };
    let Some(rel_end) = accumulated[block_start..].find(end_tag) else {
        accumulated.push_str(chunk);
        return;
    };
    let block_end = block_start + rel_end + end_tag.len();
    accumulated.replace_range(block_start..block_end, chunk.trim());
}

fn upsert_tagged_block(accumulated: &mut String, chunk: &str, start_tag: &str, end_tag: &str) {
    if let Some(block_start) = accumulated.rfind(start_tag) {
        if let Some(rel_end) = accumulated[block_start..].find(end_tag) {
            let block_end = block_start + rel_end + end_tag.len();
            accumulated.replace_range(block_start..block_end, chunk.trim());
            return;
        }
        accumulated.replace_range(block_start.., chunk.trim());
        return;
    }
    accumulated.push_str(chunk);
}

fn extract_xml_attr(chunk: &str, attr: &str) -> Option<String> {
    let pattern = format!("{}=\"", attr);
    let start = chunk.find(&pattern)? + pattern.len();
    let rest = &chunk[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}


fn clip_text(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let trimmed: String = text.chars().take(limit).collect();
    format!(
        "{}\n... [truncated, {} chars total]",
        trimmed,
        text.chars().count()
    )
}

#[cfg(test)]
mod file_cache_tests {
    use super::*;

    #[test]
    fn file_cache_drops_largest_when_over_cap() {
        let mut cache = HashMap::new();
        let big = "a".repeat(MAX_FILE_CACHE_BYTES / 2 + 1024);
        file_cache_insert(&mut cache, "a.rs".into(), big.clone());
        file_cache_insert(&mut cache, "b.rs".into(), big.clone());
        file_cache_insert(&mut cache, "c.rs".into(), "tiny".into());
        let total: usize = cache.values().map(|s| s.len()).sum();
        assert!(total <= MAX_FILE_CACHE_BYTES);
        assert!(cache.contains_key("c.rs"));
        assert!(cache.len() <= 2);
    }

    #[test]
    fn generated_images_append_until_the_same_id_is_revised() {
        let mut text = String::new();
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"a\">one</generated_image>",
        );
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"b\">two</generated_image>",
        );
        assert!(text.contains("one") && text.contains(">two<"));
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"b\">three</generated_image>",
        );
        assert!(text.contains("one"));
        assert!(text.contains("three"));
        assert!(!text.contains(">two<"));
    }

    #[test]
    fn a_length_dump_with_no_tools_must_retry_instead_of_ending_the_turn() {
        assert!(empty_length_needs_tool(Some("length"), false, false));
        assert!(!empty_length_needs_tool(Some("length"), true, false));
        assert!(!empty_length_needs_tool(Some("stop"), false, false));
        assert!(!empty_length_needs_tool(Some("length"), false, true));
    }
}

#[cfg(test)]
mod reply_dedupe_tests {
    use super::*;

    #[test]
    fn finished_howto_with_ill_is_not_incomplete() {
        let body = "\
This IDE has a few modes, and design work lives in Visual mode.\n\
1. Switch modes via the mode selector.\n\
2. In Visual mode, design-adjacent things become available.\n\
3. Tell me what you want changed and I'll implement it following your existing UI patterns, then you can see it in the preview.";
        assert!(!looks_like_incomplete_work(body));
    }

    #[test]
    fn trailing_let_me_is_incomplete() {
        assert!(looks_like_incomplete_work("Found the bug. Let me try the edit again"));
    }

    #[test]
    fn patch_plan_prose_is_a_stall() {
        let body = "Patch plan prepared: add a small Node.js server with JSON-file backed data store and a minimal frontend. Next steps: apply patch with code files.";
        assert!(looks_like_patch_plan_stall(body));
        assert!(!looks_like_patch_plan_stall("map: show aircraft heading"));
    }

    #[test]
    fn restated_answer_is_repeat_prose() {
        let first = "Design mode lives in Visual mode. Switch with the mode selector.";
        let again = "Design mode lives in Visual mode. Switch with the mode selector.\n\nNothing more to do here.";
        assert!(is_repeat_prose(first, first));
        assert!(is_repeat_prose(again, first));
    }

    #[test]
    fn coda_after_answer_is_redundant() {
        let first = "Design mode lives in Visual mode. Switch with the mode selector.";
        let coda = "Nothing more to do here — that was a question, not a change request. The answer is up above.";
        assert!(is_redundant_coda(first, coda));
        assert!(is_redundant_coda("", coda));
        assert!(is_redundant_coda("", "There's nothing left to do."));
        assert!(!is_redundant_coda("", "The restaurant is open until 10."));
    }
}

#[cfg(test)]
mod loop_guard_tests {
    use super::{primary_edit_target, tool_invalidates_reads};

    #[test]
    fn status_calls_do_not_count_as_writes() {
        assert!(!tool_invalidates_reads("git_status", "ok"));
        assert!(!tool_invalidates_reads("decide", "ok"));
        assert!(!tool_invalidates_reads("check_done", "ok"));
        assert!(!tool_invalidates_reads("load_skill", "ok"));
        assert!(tool_invalidates_reads("edit_file", "updated"));
        assert!(tool_invalidates_reads("git_commit", "committed"));
        assert!(!tool_invalidates_reads("git_status", "clean"));
        assert!(tool_invalidates_reads("run_terminal", "exit 0"));
        assert!(!tool_invalidates_reads("run_terminal", "BLOCKED: shell is off"));
    }

    #[test]
    fn premature_success_and_incomplete_work_are_distinct() {
        assert!(super::looks_like_premature_success(
            "`/app/filter.py` is complete and tested. Verified behaviors across 40+ test cases."
        ));
        assert!(super::looks_like_premature_success("All tests pass. Every test is green."));
        assert!(!super::looks_like_premature_success("The last command failed; I will keep going."));
    }

    #[test]
    fn named_files_reject_a_different_edit() {
        let request = "Fix the typo in src/app.ts only";
        let named = super::named_request_paths(request);
        assert_eq!(named, vec!["src/app.ts".to_string()]);
        assert!(super::path_in_request("src/app.ts", &named, false));
        assert!(!super::path_in_request("src/unrelated.rs", &named, false));
        let refusal = super::scope_refusal(
            "edit_file",
            r#"{"target_file":"src/unrelated.rs"}"#,
            &named,
            &[],
            true,
            false,
        );
        assert!(refusal.unwrap().contains("outside the files"));
    }

    #[test]
    fn a_small_change_stops_after_two_files() {
        let edited = vec!["a.ts".to_string(), "b.ts".to_string()];
        let refusal = super::scope_refusal(
            "edit_file",
            r#"{"target_file":"c.ts"}"#,
            &[],
            &edited,
            true,
            false,
        );
        assert!(refusal.is_some());
        assert!(super::scope_refusal(
            "edit_file",
            r#"{"target_file":"c.ts"}"#,
            &[],
            &edited,
            false,
            false,
        )
        .is_none());
    }

    #[test]
    fn turn_context_is_not_a_file_list() {
        let text = "Fix the parser.\n\n<turn_context>\nM src/generated.rs\n</turn_context>";
        assert!(super::named_request_paths(super::user_words(text)).is_empty());
    }

    #[test]
    fn identical_calls_count_across_other_work() {
        let mut counts = std::collections::HashMap::new();
        assert!(!super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
        assert!(!super::note_repeat(&mut counts, "read_file\u{1}src/app.ts"));
        assert!(!super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
        assert!(super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
    }

    #[test]
    fn recovery_names_the_files_and_the_restore() {
        let text = super::recovery_text(&["src/app.ts".into()], "ERROR: search block not found");
        assert!(text.contains("src/app.ts"));
        assert!(text.contains("Restore this message"));
        assert!(text.contains("search block not found"));
        assert!(super::recovery_text(&[], "").contains("No files were changed"));
    }

    #[test]
    fn a_passing_test_command_is_evidence() {
        assert!(super::concrete_check(
            "run_terminal",
            r#"{"command":"npm test"}"#,
            "exit code 0\n1 passed",
        ));
        assert!(!super::concrete_check("run_terminal", r#"{"command":"npm test"}"#, "exit code 1"));
        assert!(!super::concrete_check("run_terminal", r#"{"command":"echo hi"}"#, "exit code 0\nhi"));
    }

    #[test]
    fn patch_target_comes_from_the_header() {
        let patch = "*** Begin Patch\\n*** Update File: src/app.rs\\n@@\\n-a\\n+b\\n*** End Patch";
        let args = format!(r#"{{"input":"{patch}"}}"#);
        assert_eq!(
            primary_edit_target("apply_patch", &args).as_deref(),
            Some("src/app.rs")
        );
        assert_eq!(
            primary_edit_target("edit_file", r#"{"target_file":"src/main.rs"}"#).as_deref(),
            Some("src/main.rs")
        );
    }
}
