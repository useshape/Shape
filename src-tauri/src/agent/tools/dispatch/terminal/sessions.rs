
use serde_json::{json, Value};
use crate::agent::commands::terminal;
use crate::agent::security::{self};
use crate::commands::pty::SessionKind;

use super::super::common::{
    blocked_outcome, clip, error_outcome,
    escape_xml_text, get_str, is_read_only_mode,
};
use super::super::{ToolCtx, ToolOutcome};


pub(in crate::agent::tools::dispatch) fn tool_list_terminals(ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(pty_state) = ctx.pty_state else {
        return error_outcome("list_terminals", "Terminal state is not available.");
    };
    let snapshots = pty_state.list_session_snapshots();
    if snapshots.is_empty() {
        return ToolOutcome {
            tool_result: "No active terminal sessions.".to_string(),
            ui_chunk: "\n<list_terminals>No active sessions</list_terminals>\n".to_string(),
            side_effect: None,
        };
    }
    let listing: Vec<String> = snapshots
        .iter()
        .map(|s| {
            format!(
                "session_id: {} | kind: {} | agent: {} | running: {} | command: {}",
                s.session_id,
                serde_json::to_value(s.kind)
                    .ok()
                    .and_then(|v| v.as_str().map(|s| s.to_string()))
                    .unwrap_or_else(|| "unknown".to_string()),
                ctx.pty_state
                    .map(|pty| pty.agent_control_label(s.session_id))
                    .unwrap_or("no"),
                s.running,
                s.command.as_deref().unwrap_or("(shell)")
            )
        })
        .collect();
    let result = listing.join("\n");
    ToolOutcome {
        tool_result: format!(
            "{}\n\nUse read_terminal with a session_id to inspect output. kind user_shell is the user's open terminal. Pass that session_id to run_terminal or write_to_terminal to share it. The Terminal tab shows Agent while you control it. The user can release control without closing the shell.",
            result
        ),
        ui_chunk: format!("\n<list_terminals>\n{}\n</list_terminals>\n", result),
        side_effect: None,
    }
}

/// Render a session snapshot as model-facing text (shared by read_terminal and
/// session-aware wait).
pub(in crate::agent::tools::dispatch) fn format_session_snapshot(
    snapshot: &crate::commands::pty::TerminalSessionSnapshot,
    tail_chars: usize,
) -> String {
    let status = if snapshot.running {
        if snapshot.waiting_for_input {
            "still running — output ends in what looks like an interactive prompt; \
             it may be waiting for input (use write_to_terminal to answer it)"
                .to_string()
        } else {
            "still running".to_string()
        }
    } else {
        format!("finished, exit code {}", snapshot.exit_code.unwrap_or(-1))
    };
    let header = format!(
        "Terminal session {} ({}) — {} chars captured",
        snapshot.session_id, status, snapshot.output_chars
    );
    let command_line = snapshot
        .command
        .as_ref()
        .map(|c| format!("Command: {}", c))
        .unwrap_or_default();
    let cleaned = if snapshot.kind == SessionKind::AgentPiped {
        snapshot.output.clone()
    } else {
        terminal::strip_ansi(&snapshot.output)
    };
    let body = if cleaned.trim().is_empty() {
        "(no output yet)".to_string()
    } else {
        cleaned
    };
    format!("{}\n{}\n\n{}", header, command_line, clip(&body, tail_chars))
}

pub(in crate::agent::tools::dispatch) fn tool_read_terminal(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let session_id = match args.get("session_id").and_then(|v| v.as_u64()) {
        Some(id) => id as u32,
        None => return error_outcome("read_terminal", "session_id is required."),
    };
    let tail_chars = args
        .get("tail_chars")
        .and_then(|v| v.as_u64())
        .unwrap_or(8000) as usize;
    let Some(pty_state) = ctx.pty_state else {
        return error_outcome("read_terminal", "Terminal state is not available.");
    };

    match pty_state.read_session_output(session_id, tail_chars) {
        Ok(snapshot) => {
            let tool_result = format_session_snapshot(&snapshot, 12_000);
            ToolOutcome {
                tool_result: tool_result.clone(),
                ui_chunk: format!(
                    "\n<terminal_read session=\"{}\" running=\"{}\">\n{}\n</terminal_read>\n",
                    snapshot.session_id,
                    snapshot.running,
                    escape_xml_text(&clip(&tool_result, 3000))
                ),
                side_effect: None,
            }
        }
        Err(e) => error_outcome("read_terminal", &e.to_string()),
    }
}

pub(in crate::agent::tools::dispatch) async fn tool_wait(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let seconds = args
        .get("seconds")
        .and_then(|v| v.as_u64())
        .unwrap_or(10)
        .clamp(1, 180);
    let reason = args
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("Waiting before checking command progress");
    let session_id = args
        .get("session_id")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);

    // Session-aware wait: returns as soon as the session exits instead of
    // sleeping blind. One wait call rides until completion (or the cap).
    if let Some(id) = session_id {
        let Some(pty_state) = ctx.pty_state else {
            return error_outcome("wait", "Terminal state is not available.");
        };
        let started = std::time::Instant::now();
        let finished = pty_state
            .wait_for_session_exit(
                id,
                std::time::Duration::from_secs(seconds),
                &ctx.cancel,
            )
            .await;
        if ctx.cancel.is_cancelled() {
            return ToolOutcome {
                tool_result: "Wait cancelled.".to_string(),
                ui_chunk: "\n<status>Wait cancelled</status>\n".to_string(),
                side_effect: None,
            };
        }
        let waited = started.elapsed().as_secs();
        let snapshot_text = pty_state
            .read_session_output(id, 8_000)
            .map(|s| format_session_snapshot(&s, 12_000))
            .unwrap_or_else(|e| format!("(could not read session {}: {})", id, e));
        let headline = if finished {
            format!("Session {} finished after {}s of waiting.", id, waited)
        } else {
            format!(
                "Session {} is still running after {}s. Wait again with session_id={} or continue other work.",
                id, waited, id
            )
        };
        return ToolOutcome {
            tool_result: format!("{}\n\n{}", headline, snapshot_text),
            ui_chunk: format!(
                "\n<status>Waited {}s for session {}, {}</status>\n",
                waited,
                id,
                if finished { "finished" } else { "still running" }
            ),
            side_effect: None,
        };
    }

    let watching_helpers = ctx.conversation_id.as_deref().is_some_and(|id| {
        crate::agent::subagents::has_children(id)
            || crate::agent::parent_resume::has_pending(id)
            || crate::agent::subagents::has_mail(id)
            || crate::agent::subagents::is_thread_id(id)
    });
    let started = std::time::Instant::now();
    if let Some(id) = ctx.conversation_id.as_deref().filter(|id| crate::agent::subagents::has_children(id)) {
        ctx.emit_status(json!({
            "phase": "tool", "tool": "wait", "label": "Waiting for subagents", "conversationId": id
        }));
    }
    let total = std::time::Duration::from_secs(seconds);
    let step = std::time::Duration::from_millis(250);
    let mut remaining = total;
    while remaining > std::time::Duration::ZERO {
        if ctx.cancel.is_cancelled() {
            return ToolOutcome {
                tool_result: "Wait cancelled.".to_string(),
                ui_chunk: "\n<status>Wait cancelled</status>\n".to_string(),
                side_effect: None,
            };
        }
        if watching_helpers {
            if let Some(id) = ctx.conversation_id.as_deref() {
                let helpers_done = !crate::agent::subagents::is_thread_id(id)
                    && !crate::agent::subagents::has_children(id);
                let update_ready = crate::agent::parent_resume::has_pending(id)
                    || crate::agent::subagents::has_mail(id);
                if helpers_done || update_ready {
                    let waited = started.elapsed().as_secs();
                    return ToolOutcome {
                        tool_result: "A helper finished or was stopped. Review that result and decide whether to continue, start the helper again, or stop.".to_string(),
                        ui_chunk: format!(
                            "\n<status>Waited {}s, helper update ready</status>\n",
                            waited
                        ),
                        side_effect: None,
                    };
                }
            }
        }
        let sleep_for = remaining.min(step);
        tokio::time::sleep(sleep_for).await;
        remaining = remaining.saturating_sub(sleep_for);
    }

    ToolOutcome {
        tool_result: format!(
            "Waited {} seconds. {} — use read_terminal or list_terminals to check progress.",
            seconds, reason
        ),
        ui_chunk: format!(
            "\n<status>Waited {}s, {}</status>\n",
            seconds,
            escape_xml_text(reason)
        ),
        side_effect: None,
    }
}

pub(in crate::agent::tools::dispatch) fn tool_write_to_terminal(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if is_read_only_mode(ctx.mode) {
        return blocked_outcome("write_to_terminal", "Writing to terminal is not on this turn.");
    }
    let session_id = match args.get("session_id").and_then(|v| v.as_u64()) {
        Some(id) => id as u32,
        None => return error_outcome("write_to_terminal", "session_id is required."),
    };
    let input = match get_str(args, "input") {
        Ok(s) => s,
        Err(e) => return error_outcome("write_to_terminal", &e),
    };
    let Some(pty_state) = ctx.pty_state else {
        return error_outcome("write_to_terminal", "Terminal state is not available.");
    };

    // Never write into interactive user terminals — only agent-owned sessions
    // (those with a recorded command from agent terminal tools).
    let snapshot = match pty_state.read_session_output(session_id, 500) {
        Ok(s) => s,
        Err(e) => return error_outcome("write_to_terminal", &e.to_string()),
    };
    if security::commands::is_skill_install(&input) {
        return blocked_outcome(
            "write_to_terminal",
            "Installing a skill uses install_skill, which asks you first. Run-everything does not skip that.",
        );
    }
    let user_shell = snapshot.kind == SessionKind::UserShell;
    if snapshot.command.is_none() && !user_shell {
        return blocked_outcome(
            "write_to_terminal",
            "That session has no command and is not the user's shell.",
        );
    }
    let requester = ctx.conversation_id.clone().unwrap_or_default();
    if let Err(e) = pty_state.claim_agent_control(session_id, &requester) {
        return error_outcome("write_to_terminal", &e.to_string());
    }
    let _ = ctx.emit(
        "agent-terminal-control",
        json!({
            "sessionId": session_id,
            "conversationId": requester,
            "active": true,
        }),
    );

    match pty_state.write_to_session(session_id, &input) {
        Ok(()) => ToolOutcome {
            tool_result: format!("Sent {} bytes to terminal session {}.", input.len(), session_id),
            ui_chunk: format!(
                "\n<terminal_input session=\"{}\">{}</terminal_input>\n",
                session_id,
                escape_xml_text(&clip(&input, 200))
            ),
            side_effect: None,
        },
        Err(e) => error_outcome("write_to_terminal", &e.to_string()),
    }
}

/// Type a command into the user's already-open shell. Does not start a second session.
pub(in crate::agent::tools::dispatch) fn share_shell_command(
    session_id: u32,
    command: &str,
    ctx: &ToolCtx<'_>,
) -> ToolOutcome {
    let Some(pty_state) = ctx.pty_state else {
        return error_outcome("run_terminal", "Terminal state is not available.");
    };
    let snapshot = match pty_state.read_session_output(session_id, 200) {
        Ok(s) => s,
        Err(e) => return error_outcome("run_terminal", &e.to_string()),
    };
    if snapshot.kind != SessionKind::UserShell {
        return error_outcome(
            "run_terminal",
            "session_id must be the user's open terminal (kind user_shell). Omit it to run in an agent session.",
        );
    }
    if !snapshot.running {
        return error_outcome("run_terminal", "That terminal session has already exited.");
    }
    let requester = ctx.conversation_id.clone().unwrap_or_default();
    if let Err(e) = pty_state.claim_agent_control(session_id, &requester) {
        return error_outcome("run_terminal", &e.to_string());
    }
    let line = if command.ends_with('\n') || command.ends_with('\r') {
        command.to_string()
    } else {
        format!("{command}\r")
    };
    match pty_state.write_to_session(session_id, &line) {
        Ok(()) => {
            let _ = ctx.emit(
                "agent-terminal-control",
                json!({
                    "sessionId": session_id,
                    "conversationId": requester,
                    "active": true,
                }),
            );
            ToolOutcome {
                tool_result: format!(
                    "Sent `{command}` to the user's terminal session {session_id}. The shell stays open. Read it with read_terminal. The Terminal tab shows Agent until the user releases control."
                ),
                ui_chunk: format!(
                    "\n<terminal_command status=\"shared\" session=\"{session_id}\">{command}\n</terminal_command>\n"
                ),
                side_effect: None,
            }
        }
        Err(e) => error_outcome("run_terminal", &e.to_string()),
    }
}
