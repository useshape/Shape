/// Agent terminal command execution.
///
/// Every command runs as a *terminal session* (see `commands::pty`):
///   * Piped subprocess by default — clean non-TTY output, deterministic exit.
///   * Direct-child PTY for dev servers / watch tasks that need a TTY.
///
/// `run_agent_command` blocks for a bounded foreground window streaming output
/// to the UI; if the command is still running at the deadline it converts to a
/// background session (it is NOT killed) and the caller gets the session id.
/// Completion is detected from the actual command process, so `read_terminal`
/// and `wait` report accurate `running` / `exit_code` state — the model never
/// has to guess from output text.
///
/// Two event channels are emitted:
///   * `shape-terminal-ai-action` — legacy payloads for the terminal panel.
///   * `agent-terminal-stream`   — command-correlated events for the chat UI's
///     live output card: `{ commandId, sessionId, kind, ... }`.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::agent::models::AgentState;
use crate::commands::pty::{self, AgentSessionCallbacks, PtyState};

use super::logging;

/// Foreground window before a still-running command converts to background.
pub const FOREGROUND_WINDOW_SECS: u64 = 90;
/// Dev servers return quickly — just long enough to catch instant failures.
pub const DEV_SERVER_CONFIRM_SECS: u64 = 3;

/// Output returned to the model is clipped to this many characters.
const MODEL_OUTPUT_CAP: usize = 8_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandExecutionMode {
    /// One-shot command (build, install, test, git…): piped subprocess.
    OneShot,
    /// Long-lived interactive process (dev server, watcher): PTY child.
    DevServer,
}

/// Classify how a command should be executed. Only genuinely long-lived
/// processes belong in `DevServer`; installs and builds are one-shot commands
/// that simply take a while — they run piped with a foreground window and
/// convert to background if slow.
pub fn classify_command(command: &str) -> CommandExecutionMode {
    let lower = command.trim().to_lowercase();
    const DEV_SERVER_PATTERNS: &[&str] = &[
        " run dev",
        "next dev",
        "nuxt dev",
        "npm start",
        "yarn dev",
        "pnpm dev",
        "bun dev",
        "yarn start",
        "pnpm start",
        " --watch",
        "cargo watch",
        "nodemon",
        "webpack serve",
        "vite dev",
        "vite serve",
        "turbo dev",
        "astro dev",
        "remix dev",
        "tauri dev",
        "storybook dev",
        "docker compose up",
        "docker-compose up",
    ];
    // `vite` alone (no subcommand) starts a dev server.
    if lower == "vite" || lower.starts_with("vite ") && !lower.contains("build") {
        return CommandExecutionMode::DevServer;
    }
    if DEV_SERVER_PATTERNS.iter().any(|p| lower.contains(p)) {
        CommandExecutionMode::DevServer
    } else {
        CommandExecutionMode::OneShot
    }
}

/// Remove ANSI escape sequences (CSI / OSC / single-char escapes) so PTY output
/// is readable for the model and in chat history.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            if c != '\r' {
                out.push(c);
            }
            continue;
        }
        match chars.peek() {
            // CSI: ESC [ ... final byte in @-~
            Some('[') => {
                chars.next();
                for n in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&n) {
                        break;
                    }
                }
            }
            // OSC: ESC ] ... terminated by BEL or ESC \
            Some(']') => {
                chars.next();
                let mut prev_esc = false;
                for n in chars.by_ref() {
                    if n == '\u{7}' || (prev_esc && n == '\\') {
                        break;
                    }
                    prev_esc = n == '\u{1b}';
                }
            }
            // Two-character escapes (ESC ( B etc.) and stray escapes.
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out
}

pub struct AgentCommandResult {
    pub session_id: u32,
    /// True when the command finished inside the foreground window.
    pub completed: bool,
    pub exit_code: Option<i32>,
    /// Cleaned output (full on completion, tail when backgrounded).
    pub output: String,
    pub cancelled: bool,
}

fn emit_panel_event(app: &AppHandle, payload: serde_json::Value) {
    let _ = app.emit("shape-terminal-ai-action", payload);
}

fn emit_chat_stream(app: &AppHandle, payload: serde_json::Value) {
    let _ = app.emit("agent-terminal-stream", payload);
}

fn make_callbacks(
    app: &AppHandle,
    command_id: &str,
    forward_panel_data: bool,
    conversation_id: Option<String>,
) -> AgentSessionCallbacks {
    let app_out = app.clone();
    let app_exit = app.clone();
    let cmd_id_out = command_id.to_string();
    let cmd_id_exit = command_id.to_string();
    let exit_conversation = conversation_id.clone();
    let output_buf = Arc::new(std::sync::Mutex::new(String::new()));
    let waiting_emitted = Arc::new(std::sync::atomic::AtomicBool::new(false));
    AgentSessionCallbacks {
        on_output: Arc::new(move |session_id, data| {
            emit_chat_stream(
                &app_out,
                json!({
                    "commandId": cmd_id_out,
                    "sessionId": session_id,
                    "kind": "data",
                    "data": data,
                }),
            );
            if let Ok(mut buf) = output_buf.lock() {
                buf.push_str(&data);
                if buf.len() > 8_000 {
                    let mut drain = buf.len() - 8_000;
                    while drain < buf.len() && !buf.is_char_boundary(drain) {
                        drain += 1;
                    }
                    buf.drain(..drain);
                }
                if !waiting_emitted.load(std::sync::atomic::Ordering::Relaxed)
                    && pty::looks_like_input_prompt(&strip_ansi(&buf))
                {
                    waiting_emitted.store(true, std::sync::atomic::Ordering::Relaxed);
                    emit_chat_stream(
                        &app_out,
                        json!({
                            "commandId": cmd_id_out,
                            "sessionId": session_id,
                            "kind": "waiting_for_input",
                        }),
                    );
                }
            }
            if forward_panel_data {
                emit_panel_event(
                    &app_out,
                    json!({ "type": "data", "data": data.replace('\n', "\r\n") }),
                );
                let _ = app_out.emit(
                    "pty-output",
                    json!({ "id": session_id, "data": data }),
                );
            }
        }),
        on_exit: Arc::new(move |session_id, exit_code| {
            if let Some(cid) = exit_conversation.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let note = format!(
                    "Background command {cmd_id_exit} in session {session_id} finished with exit code {exit_code}."
                );
                crate::agent::parent_resume::notify_parent_finished(&app_exit, Some(cid), note);
            }
            emit_chat_stream(
                &app_exit,
                json!({
                    "commandId": cmd_id_exit,
                    "sessionId": session_id,
                    "kind": "exit",
                    "exitCode": exit_code,
                }),
            );
            if forward_panel_data {
                emit_panel_event(
                    &app_exit,
                    json!({ "type": "finish", "exitCode": exit_code }),
                );
                let _ = app_exit.emit(
                    "pty-exit",
                    json!({ "id": session_id, "exit_code": exit_code }),
                );
            }
        }),
    }
}

/// Run a command as a terminal session with a bounded foreground window.
pub async fn run_agent_command(
    command: &str,
    cwd: &str,
    app: &AppHandle,
    pty_state: &PtyState,
    agent_state: &AgentState,
    cancel: tokio_util::sync::CancellationToken,
    command_id: &str,
    conversation_id: Option<&str>,
) -> AgentCommandResult {
    let mode = classify_command(command);
    logging::info(
        "terminal",
        &format!("Running ({:?}): {} (cwd={})", mode, command, cwd),
    );

    let (session_id, is_pty) = match mode {
        CommandExecutionMode::DevServer => {
            let callbacks = make_callbacks(
                app,
                command_id,
                false,
                conversation_id.map(|s| s.to_string()),
            );
            match pty::spawn_agent_pty_command(app, pty_state, command, cwd, Some(callbacks)).await
            {
                Ok(id) => (id, true),
                Err(e) => return spawn_failure(app, command_id, command, e.to_string()),
            }
        }
        CommandExecutionMode::OneShot => {
            let callbacks = make_callbacks(
                app,
                command_id,
                true,
                conversation_id.map(|s| s.to_string()),
            );
            match pty::spawn_piped_session(pty_state, command, cwd, Some(callbacks)) {
                Ok(id) => (id, false),
                Err(e) => return spawn_failure(app, command_id, command, e.to_string()),
            }
        }
    };

    agent_state.register_session(session_id);

    emit_chat_stream(
        app,
        json!({
            "commandId": command_id,
            "sessionId": session_id,
            "kind": "start",
            "command": command,
        }),
    );

    let window = match mode {
        CommandExecutionMode::DevServer => Duration::from_secs(DEV_SERVER_CONFIRM_SECS),
        CommandExecutionMode::OneShot => Duration::from_secs(FOREGROUND_WINDOW_SECS),
    };

    let finished = pty_state
        .wait_for_session_exit(session_id, window, &cancel)
        .await;

    if cancel.is_cancelled() {
        let _ = pty::kill_session(pty_state, session_id).await;
        agent_state.unregister_session(session_id);
        emit_panel_event(app, json!({ "type": "finish", "exitCode": -1, "cancelled": true }));
        emit_chat_stream(
            app,
            json!({
                "commandId": command_id,
                "sessionId": session_id,
                "kind": "exit",
                "exitCode": -1,
                "cancelled": true,
            }),
        );
        return AgentCommandResult {
            session_id,
            completed: false,
            exit_code: Some(-1),
            output: "[Command cancelled by user]".to_string(),
            cancelled: true,
        };
    }

    let snapshot = pty_state
        .read_session_output(session_id, MODEL_OUTPUT_CAP)
        .ok();
    let raw_output = snapshot.as_ref().map(|s| s.output.clone()).unwrap_or_default();
    let output = if is_pty { strip_ansi(&raw_output) } else { raw_output };
    let exit_code = snapshot.as_ref().and_then(|s| s.exit_code);

    if finished {
        agent_state.unregister_session(session_id);
        logging::info(
            "terminal",
            &format!(
                "Command finished in foreground: exit={:?}, {} chars",
                exit_code,
                output.len()
            ),
        );
        AgentCommandResult {
            session_id,
            completed: true,
            exit_code,
            output,
            cancelled: false,
        }
    } else {
        // Still running: hand it to the background. Deliberately NOT killed —
        // the session keeps streaming and `wait`/`read_terminal` track it.
        // Keep session registered so Stop can still kill it.
        // Open a real terminal tab now so the user can read it and close it.
        emit_panel_event(
            app,
            json!({
                "type": "start",
                "command": command,
                "interactive": true,
                "sessionId": session_id,
                "commandId": command_id,
            }),
        );
        emit_chat_stream(
            app,
            json!({
                "commandId": command_id,
                "sessionId": session_id,
                "kind": "background",
            }),
        );
        logging::info(
            "terminal",
            &format!("Command moved to background session {}", session_id),
        );
        if matches!(mode, CommandExecutionMode::OneShot) {
            let timeout_sec = agent_state.turn_policy().command_timeout_sec.clamp(30, 1800);
            let app_kill = app.clone();
            let sid = session_id;
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(timeout_sec)).await;
                if let Some(pty) = app_kill.try_state::<PtyState>() {
                    let _ = pty::kill_session(&pty, sid).await;
                }
            });
        }
        AgentCommandResult {
            session_id,
            completed: false,
            exit_code: None,
            output,
            cancelled: false,
        }
    }
}

fn spawn_failure(
    app: &AppHandle,
    command_id: &str,
    command: &str,
    err: String,
) -> AgentCommandResult {
    let msg = format!("Failed to spawn command: {}", err);
    logging::error("terminal", &msg);
    emit_chat_stream(
        app,
        json!({
            "commandId": command_id,
            "kind": "exit",
            "exitCode": -1,
            "data": msg,
            "command": command,
        }),
    );
    AgentCommandResult {
        session_id: 0,
        completed: true,
        exit_code: Some(-1),
        output: msg,
        cancelled: false,
    }
}

/// Format a completed command result for the model.
pub fn format_command_result(result: &AgentCommandResult) -> String {
    if result.cancelled {
        return "[Command cancelled by user]".to_string();
    }
    let mut out = clip(&result.output, MODEL_OUTPUT_CAP);
    match result.exit_code {
        Some(0) => {
            if out.trim().is_empty() {
                out = "[Command completed with exit code 0]".to_string();
            }
        }
        Some(code) => {
            out.push_str(&format!("\n[Exit code: {}]", code));
            if looks_like_missing_binary(&result.output) {
                out.push_str(
                    "\n\nThat program is not installed in this shell. Install it here, or use a different command that exists.",
                );
            }
        }
        None => {}
    }
    if looks_like_merge_conflict(&result.output) {
        out.push_str(
            "\n\nMerge conflict. Take a recorded revision with `git checkout --theirs -- <path>` \
             (incoming) or `--ours` (current), or `git restore --source=<commit> <path>`. \
             Then git add and git commit. Do not rewrite the file from memory.",
        );
    }
    out
}

pub(crate) fn looks_like_vacuous_verification(command: &str) -> bool {
    let t = command.to_ascii_lowercase();
    let counts_ok = (t.contains("grep -c") || t.contains("| wc"))
        && (t.contains("ok") || t.contains("pass") || t.contains(": ok"));
    let hides_err = t.contains("2>/dev/null") || t.contains("2>$null");
    let tautology = (t.contains("\"no ") || t.contains("'no ")) && t.contains("not in");
    counts_ok
        || tautology
        || (hides_err && (t.contains("test") || t.contains("python") || t.contains("pytest")))
}

fn looks_like_missing_binary(output: &str) -> bool {
    let t = output.to_ascii_lowercase();
    t.contains("is not recognized")
        || t.contains("command not found")
        || t.contains("could not find command")
        || t.contains("not found in the path")
        || t.contains("no such file or directory") && t.contains("bin/")
}

fn looks_like_merge_conflict(output: &str) -> bool {
    let t = output.to_ascii_lowercase();
    t.contains("conflict (content)")
        || t.contains("automatic merge failed")
        || t.contains("fix conflicts and then commit")
        || t.contains("unmerged paths")
}

/// Format a backgrounded command result for the model.
pub fn format_background_result(result: &AgentCommandResult, command: &str) -> String {
    let tail = clip_tail(&result.output, 2_000);
    format!(
        "Command is still running after {}s and moved to background terminal session {}.\n\
         Command: {}\n\
         Output so far:\n{}\n\n\
         Next step: call `wait` with session_id={} — it returns as soon as the command finishes \
         (or when the wait window ends). Only dev servers/watchers run indefinitely; do not kill \
         or restart them, and do not re-run this command.",
        FOREGROUND_WINDOW_SECS, result.session_id, command, tail, result.session_id
    )
}

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let head: String = text.chars().take(limit).collect();
    format!("{}... [truncated, {} chars total]", head, text.chars().count())
}

fn clip_tail(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.to_string();
    }
    let tail: String = text.chars().skip(count - limit).collect();
    format!("[…{} earlier chars omitted]\n{}", count - limit, tail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_dev_servers() {
        assert_eq!(classify_command("npm run dev"), CommandExecutionMode::DevServer);
        assert_eq!(classify_command("pnpm dev"), CommandExecutionMode::DevServer);
        assert_eq!(classify_command("cargo watch -x check"), CommandExecutionMode::DevServer);
        assert_eq!(classify_command("vite"), CommandExecutionMode::DevServer);
        assert_eq!(classify_command("docker compose up"), CommandExecutionMode::DevServer);
    }

    #[test]
    fn classify_one_shot_builds_and_installs() {
        // Installs/builds are one-shot: bounded foreground, then background.
        assert_eq!(classify_command("npm install"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("npm ci"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("cargo build --release"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("cargo test"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("git status"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("vite build"), CommandExecutionMode::OneShot);
        assert_eq!(classify_command("npx create-next-app --yes ."), CommandExecutionMode::OneShot);
    }

    #[test]
    fn strip_ansi_removes_csi_and_osc() {
        assert_eq!(strip_ansi("\u{1b}[32mgreen\u{1b}[0m text"), "green text");
        assert_eq!(strip_ansi("\u{1b}]0;title\u{7}body"), "body");
        assert_eq!(strip_ansi("plain"), "plain");
        assert_eq!(strip_ansi("a\r\nb"), "a\nb");
        assert_eq!(strip_ansi("\u{1b}[2K\u{1b}[1Gnpm install"), "npm install");
    }

    #[test]
    fn merge_conflict_output_tells_the_model_to_use_git_not_memory() {
        assert!(looks_like_merge_conflict(
            "CONFLICT (content): Merge conflict in _includes/about.md\nAutomatic merge failed; fix conflicts and then commit the result."
        ));
        assert!(!looks_like_merge_conflict("On branch master\nnothing to commit"));
        assert!(looks_like_missing_binary(
            "openssl : The term 'openssl' is not recognized as the name of a cmdlet"
        ));
        assert!(looks_like_missing_binary("bash: nginx: command not found"));
    }

    #[test]
    fn vacuous_verification_catches_ok_counts_and_tautology_asserts() {
        assert!(looks_like_vacuous_verification(
            "python3 /tmp/test_payloads.py 2>/dev/null | grep -c ': OK'"
        ));
        assert!(looks_like_vacuous_verification(
            r#"python3 -c 'assert "no <script" not in out.lower()'"#
        ));
        assert!(!looks_like_vacuous_verification("python3 /app/filter.py /tmp/e.html && cat /tmp/e.html"));
        assert!(!looks_like_vacuous_verification("pytest -q tests/"));
    }
}
