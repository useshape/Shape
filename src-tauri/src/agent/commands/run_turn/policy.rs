use serde_json::Value;
use std::collections::HashMap;

use crate::agent::tools::dispatch;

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
pub(super) const SYNTHESIS_MIN_PROSE_CHARS: usize = 10;

pub(super) const NUDGE_REASONING_ONLY: &str = "You thought but did not call any tools or reply to the user. \
Call the tools you need now (read/search/etc), or give a short answer. Do not only think again.";


pub(super) const NUDGE_ASK_REASONING_ONLY: &str = "You thought but did not call tools or answer. \
Read or search what you need, then answer the user. Do not only think again.";

pub(super) fn empty_length_needs_tool(finish_reason: Option<&str>, retries: u8, cancelled: bool) -> bool {
    retries < 2 && !cancelled && finish_reason == Some("length")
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

/// Same arguments three times in one turn is a loop, even when other calls sit between them.
pub(super) fn note_repeat(counts: &mut HashMap<String, usize>, key: &str) -> bool {
    let n = counts.entry(key.to_string()).or_insert(0);
    *n += 1;
    *n >= 3
}

pub(super) fn user_words(text: &str) -> &str {
    text.split("<turn_context>").next().unwrap_or(text)
}

/// The user told this chat to stop a thread. The harness cancels it.
/// The model does not get a turn to explain that it cannot.
pub(super) fn user_wants_threads_stopped(text: &str) -> bool {
    let t = user_words(text).trim().to_ascii_lowercase();
    if t.is_empty() || t.chars().count() > 240 {
        return false;
    }
    let stop = t.contains("stop") || t.contains("cancel") || t.contains("kill");
    let thread = t.contains("subagent")
        || t.contains("sub-agent")
        || t.contains("thread")
        || t.contains("background");
    stop && thread
}

pub(super) fn todos_required(
    mode: &str,
    request: &str,
    tools: &[Value],
    disabled: &[String],
    helper: bool,
) -> bool {
    if helper {
        return false;
    }
    if mode.eq_ignore_ascii_case("ask") || mode.eq_ignore_ascii_case("plan") {
        return false;
    }
    if crate::agent::subagents::tiny_or_simple_request(request) {
        return false;
    }
    if disabled.iter().any(|tool| tool == "update_todos") {
        return false;
    }
    tools
        .iter()
        .any(|tool| crate::agent::tools::schema::tool_fn_name(tool) == "update_todos")
}

pub(super) fn starter_todos_json(request: &str) -> String {
    let first = request
        .split_whitespace()
        .filter(|word| word.chars().any(|c| c.is_alphanumeric()))
        .take(5)
        .collect::<Vec<_>>()
        .join(" ");
    let first = if first.is_empty() {
        "Start the request".to_string()
    } else {
        first
    };
    serde_json::json!({
        "title": "Tasks",
        "todos": [
            {
                "id": "1",
                "content": first,
                "detail": "Work through the request.",
                "estimate": "15m",
                "status": "in_progress"
            },
            {
                "id": "2",
                "content": "Finish the remaining work",
                "detail": "Do the rest of what the request asked for.",
                "estimate": "20m",
                "status": "pending"
            },
            {
                "id": "3",
                "content": "Check the result",
                "detail": "Confirm the request is done.",
                "estimate": "10m",
                "status": "pending"
            }
        ]
    })
    .to_string()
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
    t.starts_with("You thought but")
        || t.starts_with("Call the tool, or reply")
        || t.starts_with("That reply was cut off")
        || t.starts_with("That edit was cut off")
        || t.starts_with("Enough research")
        || t.starts_with("Mega cook:")
        || t.starts_with("Helpers are still running")
        || t.starts_with("The user added this while you were working")
        || t.starts_with("Check the changes with relevant tests")
        || t.starts_with("You marked this turn finished")
        || t.starts_with("You stopped without confirming")
}

pub(super) fn norm_path(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches("./")
        .to_ascii_lowercase()
}

pub(super) fn already_edited(target: &str, edited: &[String]) -> bool {
    let target = norm_path(target);
    edited.iter().any(|path| {
        let path = norm_path(path);
        path == target || path.ends_with(&format!("/{target}")) || target.ends_with(&format!("/{path}"))
    })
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
    let mut out = String::from("This turn hit its step limit.\n");
    if !edited.is_empty() {
        out.push_str("Files touched: ");
        out.push_str(&edited.join(", "));
        out.push_str(".\n");
    }
    let line: String = last_failure
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .chars()
        .take(180)
        .collect();
    if !line.trim().is_empty() {
        out.push_str("Last result: ");
        out.push_str(line.trim());
        out.push_str(".\n");
    }
    out.push_str("Say continue to pick up from here.");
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

#[derive(Debug, PartialEq, Eq)]
pub(super) enum StreamDrop {
    Retry,
    KeepPartial,
    FailTurn,
}

/// Goal and loop runs wait out a provider blip. A person who stepped away
/// should not come back to a dead turn because of one 502.
pub(super) const DURABLE_RETRY_BUDGET_MS: u128 = 5 * 60 * 1000;

pub(super) fn durable_user_turn(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("<goal>") || lower.contains("<loop>") || lower.contains("<agent_continue>")
}

/// Auth, context, and "this model cannot call tools" will not get better by waiting.
pub(super) fn hard_provider_failure(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("cancelled")
        || lower.contains("401")
        || lower.contains("403")
        || lower.contains("unauthorized")
        || lower.contains("invalid api key")
        || lower.contains("does not support tool")
        || lower.contains("context length")
        || lower.contains("context window")
        || lower.contains("maximum context")
        || lower.contains("prompt is too long")
        || lower.contains("payload too large")
}

pub(super) fn provider_backoff_ms(attempt: u32) -> u64 {
    let base = 2_000u64.saturating_mul(1u64 << attempt.min(4));
    base.min(30_000)
}

pub(super) struct ProviderRetry {
    pub delay_ms: u64,
    pub label: &'static str,
}

/// `attempt` is how many waits have already happened. `elapsed_ms` is time
/// since the first failure in this streak.
pub(super) fn provider_retry(
    durable: bool,
    elapsed_ms: u128,
    attempt: u32,
    has_visible_text: bool,
    loop_count: usize,
    cancelled: bool,
    message: &str,
) -> Result<ProviderRetry, StreamDrop> {
    if cancelled || message.eq_ignore_ascii_case("cancelled") {
        return Err(stream_drop_action(loop_count, has_visible_text, true, true));
    }
    if hard_provider_failure(message) {
        return Err(if loop_count > 1 || has_visible_text {
            StreamDrop::KeepPartial
        } else {
            StreamDrop::FailTurn
        });
    }
    let waiting_out = durable && elapsed_ms < DURABLE_RETRY_BUDGET_MS;
    if waiting_out || attempt == 0 {
        let label = if message.contains("empty")
            || message.contains("no tool")
            || message.contains("finish_reason")
        {
            "Model didn't respond, retrying"
        } else {
            "Provider error, retrying"
        };
        return Ok(ProviderRetry {
            delay_ms: if durable {
                provider_backoff_ms(attempt)
            } else {
                0
            },
            label,
        });
    }
    Err(stream_drop_action(
        loop_count,
        has_visible_text,
        true,
        false,
    ))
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

/// True when `incoming` is the same user-facing prose we already showed.
pub(super) fn is_repeat_prose(existing: &str, incoming: &str) -> bool {
    let incoming = strip_tool_markup(incoming);
    if incoming.chars().count() < 48 {
        return false;
    }
    // Hidden reasoning and tool output may contain the answer verbatim.
    let existing = strip_tool_markup(&crate::agent::commands::messages::compact_talk_history(existing));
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

pub(super) fn record_usage(config: &AgentTurnConfig<'_>, input_tokens: usize, output_tokens: usize) {
    config
        .agent_state
        .record_turn_usage(config.proxy_ctx.turn_id.as_deref(), input_tokens, output_tokens);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stop_the_thread_cancels_without_another_model_turn() {
        assert!(user_wants_threads_stopped("stop the subagent actually its fine"));
        assert!(user_wants_threads_stopped("cancel that thread"));
        assert!(user_wants_threads_stopped("kill the background agent"));
        assert!(!user_wants_threads_stopped("stop formatting the rust file"));
        assert!(!user_wants_threads_stopped(""));
    }

    #[test]
    fn mega_cook_notes_are_not_the_user_request() {
        assert!(is_injected_nudge("Mega cook: sanity check the last steps against the original request."));
        assert!(is_injected_nudge("Helpers are still running. Keep working on the rest of the request"));
        let request = request_text(&[
            json!({"role": "user", "content": "improve this project and add a marketing page"}),
            json!({"role": "user", "content": "Mega cook: sanity check the last steps against the original request."}),
        ]);
        assert_eq!(request, "improve this project and add a marketing page");
    }

    #[test]
    fn a_real_job_gets_a_task_list_without_being_asked() {
        let tools = vec![json!({"function": {"name": "update_todos"}})];
        assert!(todos_required(
            "code",
            "look at the sidebar and explain how it works",
            &tools,
            &[],
            false,
        ));
        assert!(!todos_required("code", "thanks", &tools, &[], false));
        assert!(!todos_required(
            "ask",
            "look at the sidebar and explain how it works",
            &tools,
            &[],
            false,
        ));
        let args: Value = serde_json::from_str(&starter_todos_json(
            "look at the sidebar and explain how it works",
        ))
        .unwrap();
        assert_eq!(args["todos"].as_array().unwrap().len(), 3);
        assert_eq!(args["todos"][0]["status"], "in_progress");
        assert_eq!(args["todos"][0]["content"], "look at the sidebar and");
    }
}

