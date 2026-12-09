//! Shared helpers for tool dispatch.

use serde_json::{json, Value};
use tauri::Emitter;

use super::{ToolCtx, ToolOutcome};

pub(super) enum ApprovalDecision {
    Approved,
    Rejected,
    Cancelled,
    TimedOut,
}

/// How long an approval sits before the turn continues without it.
pub(super) const APPROVAL_WAIT: std::time::Duration = std::time::Duration::from_secs(5 * 60);

pub(super) const APPROVAL_MOVED_ON: &str = "No answer for 5 minutes, so this step was not approved. If the task can continue without it, do that now. If it cannot, try another approach or stop and tell the user what is still waiting. Do not ask for this same approval again.";

pub(super) async fn wait_for_command_decision(cmd_id: &str, ctx: &ToolCtx<'_>) -> ApprovalDecision {
    let started = std::time::Instant::now();
    loop {
        if let Ok(mut decisions) = ctx.agent_state.command_decisions.lock() {
            if let Some(approved) = decisions.remove(cmd_id) {
                return if approved {
                    ApprovalDecision::Approved
                } else {
                    ApprovalDecision::Rejected
                };
            }
        }
        if ctx.cancel.is_cancelled() {
            return ApprovalDecision::Cancelled;
        }
        let still_pending = ctx
            .agent_state
            .pending_commands
            .lock()
            .map(|p| p.contains_key(cmd_id))
            .unwrap_or(false);
        if !still_pending {
            if let Ok(mut decisions) = ctx.agent_state.command_decisions.lock() {
                if let Some(approved) = decisions.remove(cmd_id) {
                    return if approved {
                        ApprovalDecision::Approved
                    } else {
                        ApprovalDecision::Rejected
                    };
                }
            }
            if ctx.cancel.is_cancelled() {
                return ApprovalDecision::Cancelled;
            }
            return ApprovalDecision::Rejected;
        }
        if started.elapsed() >= APPROVAL_WAIT {
            return ApprovalDecision::TimedOut;
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

pub(super) fn cleanup_pending_command(cmd_id: &str, ctx: &ToolCtx<'_>) {
    if let Ok(mut pendings) = ctx.agent_state.pending_commands.lock() {
        pendings.remove(cmd_id);
    }
    if let Ok(mut decisions) = ctx.agent_state.command_decisions.lock() {
        decisions.remove(cmd_id);
    }
}

pub(super) async fn wait_for_design_pick(pick_id: &str, ctx: &ToolCtx<'_>) -> Option<String> {
    let started = std::time::Instant::now();
    loop {
        if let Ok(mut answers) = ctx.agent_state.design_pick_answers.lock() {
            if let Some(payload) = answers.remove(pick_id) {
                return Some(payload);
            }
        }
        if ctx.cancel.is_cancelled() {
            return None;
        }
        let still_pending = ctx
            .agent_state
            .pending_design_picks
            .lock()
            .map(|p| p.contains_key(pick_id))
            .unwrap_or(false);
        if !still_pending {
            if let Ok(mut answers) = ctx.agent_state.design_pick_answers.lock() {
                if let Some(payload) = answers.remove(pick_id) {
                    return Some(payload);
                }
            }
            return None;
        }
        if started.elapsed() >= APPROVAL_WAIT {
            return Some("__timeout__".to_string());
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

pub(super) fn cleanup_pending_design_pick(pick_id: &str, ctx: &ToolCtx<'_>) {
    if let Ok(mut pendings) = ctx.agent_state.pending_design_picks.lock() {
        pendings.remove(pick_id);
    }
    if let Ok(mut answers) = ctx.agent_state.design_pick_answers.lock() {
        answers.remove(pick_id);
    }
}

pub(super) fn emit_command_resolved(ctx: &ToolCtx<'_>, cmd_id: &str, approved: bool) {
    let _ = ctx.app_handle.emit(
        "agent-command-resolved",
        json!({ "id": cmd_id, "approved": approved }),
    );
}

pub(super) fn is_read_only_mode(mode: &str) -> bool {
    mode.eq_ignore_ascii_case("ask") || mode.eq_ignore_ascii_case("plan")
}

pub(super) fn get_str(args: &Value, key: &str) -> Result<String, String> {
    match args.get(key).and_then(|v| v.as_str()) {
        Some(s) if !s.is_empty() => Ok(s.to_string()),
        Some(_) => Err(format!("Argument '{}' must be a non-empty string.", key)),
        None => Err(format!("Argument '{}' is required.", key)),
    }
}

pub(super) fn latest_user_task(ctx: &ToolCtx<'_>) -> String {
    ctx.agent_state
        .history
        .lock()
        .ok()
        .and_then(|h| {
            h.iter().rev().find(|m| m.role == "user").map(|m| {
                m.content.chars().take(1500).collect::<String>()
            })
        })
        .unwrap_or_default()
}

/// Cloud spawn skip is for unsolicited whole-request dumps. Honor an explicit
/// user ask for a thread/subagent, including handing the whole build to one.
pub(super) fn user_requested_thread(user: &str) -> bool {
    let t = user.to_ascii_lowercase();
    if t.contains("subagent") || t.contains("sub-agent") || t.contains("sub agent") {
        return true;
    }
    if !has_thread_word(&t) {
        return false;
    }
    const ASK: &[&str] = &[
        "use", "using", "make", "making", "spawn", "start", "open", "create", "run",
        "running", "background", "want", "please", "should", "via",
    ];
    ASK.iter().any(|w| has_word(&t, w))
}

fn has_thread_word(t: &str) -> bool {
    let bytes = t.as_bytes();
    let mut i = 0;
    while i + 6 <= bytes.len() {
        if bytes[i..].starts_with(b"thread") {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let after = i + 6;
            let after_ok = after == bytes.len()
                || bytes[after] == b's'
                || !bytes[after].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn has_word(t: &str, word: &str) -> bool {
    let bytes = t.as_bytes();
    let w = word.as_bytes();
    let mut i = 0;
    while i + w.len() <= bytes.len() {
        if bytes[i..].starts_with(w) {
            let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let after = i + w.len();
            let after_ok = after == bytes.len() || !bytes[after].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

pub(super) fn honor_spawn_skip(user: &str) -> bool {
    !user_requested_thread(user)
}

/// Short UI copy for tool errors. Keep fenced file dumps in `tool_result` only —
/// markdown fences inside `<tool_result>` leak into the chat transcript.
fn ui_error_message(message: &str) -> String {
    let head = message
        .split("```")
        .next()
        .unwrap_or(message)
        .replace("</tool_result>", "")
        .replace("<tool_result>", "");
    let first: String = head.lines().take(3).collect::<Vec<_>>().join("\n");
    clip(first.trim(), 400)
}

pub(super) fn error_outcome(tool: &str, message: &str) -> ToolOutcome {
    let ui = format!(
        "\n<tool_result>\n[{}] ERROR: {}\n</tool_result>\n",
        tool,
        ui_error_message(message)
    );
    ToolOutcome {
        tool_result: format!("ERROR: {}", message),
        ui_chunk: ui,
        side_effect: None,
    }
}

fn reason_needs_access(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.contains("setting")
        || lower.contains("approval")
        || lower.contains("turned off")
        || lower.contains("permission")
        || lower.contains("not allowed")
}

pub(super) fn blocked_outcome(tool: &str, reason: &str) -> ToolOutcome {
    let ui = format!(
        "\n<tool_result>\n[{}] BLOCKED: {}\n</tool_result>\n",
        tool, reason
    );
    let ask = reason_needs_access(reason);
    ToolOutcome {
        tool_result: if ask {
            format!(
                "BLOCKED: {reason}\nA setting blocked this. Call request_access for that scope and stop. Do not retry the blocked tool."
            )
        } else {
            format!("BLOCKED: {reason}\nDo not retry the blocked tool.")
        },
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let trimmed: String = text.chars().take(limit).collect();
    format!("{}\n... [truncated, {} chars total]", trimmed, text.chars().count())
}

pub(super) fn escape_xml_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) fn escape_xml_preview_source(s: &str) -> String {
    escape_xml_attr(s)
}

pub(super) fn escape_todo_content(s: &str) -> String {
    s.replace("</todo>", "</todo\u{200B}>")
        .replace("</todos>", "</todos\u{200B}>")
}

pub(super) fn escape_xml_text(s: &str) -> String {
    s.replace("</original>", "</original\u{200B}>")
        .replace("</replacement>", "</replacement\u{200B}>")
        .replace("</edit>", "</edit\u{200B}>")
}

pub(super) fn record_tool_event(name: &str, outcome: &ToolOutcome, project_path: &str) {
    if outcome.tool_result.starts_with("ERROR:") || outcome.tool_result.starts_with("BLOCKED:") {
        return;
    }
    let key = match name {
        "run_terminal" | "write_to_terminal" => "ai_terminal_runs",
        "edit_file" | "apply_patch" => "ai_file_edits",
        "create_file" | "create_directory" => "ai_file_creates",
        "delete_file" => "ai_file_deletes",
        "rename_file" => "ai_file_renames",
        "search_files" | "grep" | "search_codebase" | "web_search" | "visit_url"
        | "plugin_list" | "plugin_search" | "plugin_tools" | "plugin_run"
        | "inspect_runtime" | "generate_svg" | "generate_image" | "save_media" => "ai_searches",
        "read_file" | "list_dir" | "read_terminal" | "list_terminals" | "send_file"
        | "map_module" => "ai_reads",
        "git_commit" => "ai_git_commits",
        "git_fetch" => "ai_git_fetches",
        "git_stage" => "ai_git_stages",
        "render_design_previews" => "ai_design_previews",
        "save_plan" => "ai_plan_saves",
        "spawn_subagent" => "ai_subagents",
        "update_todos" => "ai_todo_updates",
        "ask_user" => "ai_todo_updates",
        _ if name.starts_with("mcp_") => "ai_mcp_calls",
        _ => return,
    };
    crate::commands::stats::bump_event(project_path, key);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_outcome_ui_drops_fenced_file_dump() {
        let message = "Could not apply the edit to app/globals.css. Reason: Incomplete SEARCH/REPLACE block.\n\n\
Nearest region of the current file (40 lines around best match):\n```\n@import 'tailwindcss';\nbody{color:red}\n```\n\
Call read_file for the full content before retrying.";
        let out = error_outcome("edit_file", message);
        assert!(out.tool_result.contains("Incomplete SEARCH/REPLACE"));
        assert!(out.tool_result.contains("@import 'tailwindcss'"));
        assert!(
            !out.ui_chunk.contains("```"),
            "ui_chunk must not wrap a markdown fence: {}",
            out.ui_chunk
        );
        assert!(!out.ui_chunk.contains("@import"));
        assert!(out.ui_chunk.contains("Incomplete SEARCH/REPLACE"));
        assert!(out.ui_chunk.contains("<tool_result>"));
        assert!(out.ui_chunk.contains("</tool_result>"));
    }

    #[test]
    fn user_requested_thread_honors_explicit_ask() {
        assert!(user_requested_thread("make a thread that makes it"));
        assert!(user_requested_thread("use a subagent to build the whole app"));
        assert!(user_requested_thread("Please spawn a background thread for this."));
        assert!(!user_requested_thread("build the whole app from scratch"));
        assert!(!user_requested_thread("the main thread hangs on startup"));
        assert!(!honor_spawn_skip("make a thread that makes it"));
        assert!(honor_spawn_skip("build everything"));
    }
}
