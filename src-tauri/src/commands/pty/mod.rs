use crate::core::error::AppError;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;


mod preview;
mod shells;
mod run;

use preview::{PtyOutput, PtyExit, scrape_preview_url, preview_probe_candidates, http_preview_serves, tcp_preview_reachable, probe_preview_until_ready};
pub use preview::{PreviewReadyEvent};

pub use shells::{ShellProfile, pty_available_shells, pty_spawn, spawn_session};
use shells::{command_exists, find_git_bash, unix_shell_path, default_pty_shell, unix_login_shell, node_module_bin_dirs, common_node_bin_dirs, join_path_dirs, apply_pty_path, with_ipv4_hostname, normalize_run_command, PREVIEW_RUN_LOCK, regex_is_package_dev};

pub use run::{spawn_agent_pty_command, pty_spawn_run, pty_read_output, agent_container, spawn_piped_session, pty_write, pty_resize, pty_kill, kill_session, pty_kill_all};
use run::{spawn_pty_with_command, PipeSource};

const SESSION_OUTPUT_CAP: usize = 512_000;
/// Finished agent sessions kept around for `read_terminal` after completion.
const MAX_FINISHED_SESSIONS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionKind {
    /// Interactive shell owned by the user's terminal panel.
    UserShell,
    /// Agent command running as the direct child of a PTY (dev servers, watch tasks).
    AgentPty,
    /// Agent command running as a piped subprocess (default: builds, installs, git…).
    AgentPiped,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionSnapshot {
    pub session_id: u32,
    pub command: Option<String>,
    pub running: bool,
    pub output: String,
    pub output_chars: usize,
    /// Present once the process has exited (or was killed: -1).
    pub exit_code: Option<i32>,
    pub kind: SessionKind,
    /// Heuristic: the last output line looks like an interactive prompt while
    /// the process is still alive. Advisory only.
    pub waiting_for_input: bool,
}

pub struct SessionMeta {
    pub output: Mutex<String>,
    pub command: Mutex<Option<String>>,
    pub running: AtomicBool,
    pub exit_code: Mutex<Option<i32>>,
    /// Signalled exactly once, when the session's process exits (or is killed).
    pub exit_notify: tokio::sync::Notify,
    pub kind: SessionKind,
    /// Only `pty_spawn_run` sessions scrape preview URLs from output.
    pub scrape_preview: AtomicBool,
    pub cwd: Mutex<Option<String>>,
    /// Chat that is currently typing into this session. Empty when nobody is.
    pub agent_owner: Mutex<Option<String>>,
    /// The user pressed X on the Terminal tab. The process stays up.
    pub agent_blocked: AtomicBool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentControlDecision {
    Allow,
    Blocked,
    OtherChat,
}

/// Whether this chat may type into a live session. A released session stays open.
pub fn decide_agent_control(
    blocked: bool,
    owner: Option<&str>,
    requester: &str,
) -> AgentControlDecision {
    if blocked {
        return AgentControlDecision::Blocked;
    }
    let requester = requester.trim();
    if let Some(owner) = owner.map(str::trim).filter(|s| !s.is_empty()) {
        if !requester.is_empty() && owner != requester {
            return AgentControlDecision::OtherChat;
        }
    }
    AgentControlDecision::Allow
}

impl SessionMeta {
    fn new(kind: SessionKind) -> Self {
        Self {
            output: Mutex::new(String::new()),
            command: Mutex::new(None),
            running: AtomicBool::new(true),
            exit_code: Mutex::new(None),
            exit_notify: tokio::sync::Notify::new(),
            kind,
            scrape_preview: AtomicBool::new(false),
            cwd: Mutex::new(None),
            agent_owner: Mutex::new(None),
            agent_blocked: AtomicBool::new(false),
        }
    }

    fn append_output(&self, data: &str) {
        if let Ok(mut buf) = self.output.lock() {
            buf.push_str(data);
            if buf.len() > SESSION_OUTPUT_CAP {
                let keep_from = buf.len().saturating_sub(SESSION_OUTPUT_CAP);
                // Avoid slicing mid-UTF-8-codepoint.
                let mut start = keep_from;
                while start < buf.len() && !buf.is_char_boundary(start) {
                    start += 1;
                }
                let trimmed = buf[start..].to_string();
                *buf = trimmed;
            }
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn exit_code(&self) -> Option<i32> {
        self.exit_code.lock().ok().and_then(|g| *g)
    }

    /// Mark the session finished and wake every waiter. Idempotent: only the
    /// first caller records the exit code.
    pub fn mark_exited(&self, code: Option<i32>) {
        if let Ok(mut slot) = self.exit_code.lock() {
            if slot.is_none() {
                *slot = Some(code.unwrap_or(-1));
            }
        }
        self.running.store(false, Ordering::SeqCst);
        self.exit_notify.notify_waiters();
    }
}

fn tail_of(text: &str, tail_chars: usize) -> String {
    let count = text.chars().count();
    if count <= tail_chars {
        return text.to_string();
    }
    text.chars().skip(count - tail_chars).collect()
}

/// Heuristic detection of an interactive prompt at the end of output.
/// Used to tell the agent/UI a command is probably waiting for input.
pub fn looks_like_input_prompt(output: &str) -> bool {
    let tail: String = tail_of(output, 400);
    let last_line = tail
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if last_line.is_empty() {
        return false;
    }
    const ENDINGS: &[&str] = &[
        "(y/n)",
        "(y/n):",
        "[y/n]",
        "[y/n]:",
        "(yes/no)",
        "(yes/no):",
        "[yes/no]",
        "password:",
        "passphrase:",
        "username:",
        "login:",
        "press any key to continue",
        "press enter to continue",
        "overwrite?",
        "are you sure?",
        "continue?",
        "proceed?",
    ];
    if ENDINGS.iter().any(|e| last_line.ends_with(e)) {
        return true;
    }
    // Inquirer-style selection prompts ("? Pick a framework › …").
    if last_line.starts_with("? ") && (last_line.contains('›') || last_line.contains("❯")) {
        return true;
    }
    false
}

pub struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn portable_pty::Child + Send>,
    cancellation_token: CancellationToken,
    meta: Arc<SessionMeta>,
}

/// Agent command running as a plain subprocess with piped stdio. Non-TTY output
/// is cleaner for the model, and process exit gives a deterministic lifecycle.
pub struct PipedSession {
    child: Arc<Mutex<Option<std::process::Child>>>,
    stdin: Mutex<Option<std::process::ChildStdin>>,
    meta: Arc<SessionMeta>,
}

/// Callbacks fired from session reader/monitor threads so the agent layer can
/// forward output to its own (command-correlated) events.
#[derive(Clone)]
pub struct AgentSessionCallbacks {
    pub on_output: Arc<dyn Fn(u32, &str) + Send + Sync>,
    pub on_exit: Arc<dyn Fn(u32, i32) + Send + Sync>,
}

pub struct PtyState {
    sessions: Mutex<HashMap<u32, PtySession>>,
    piped_sessions: Mutex<HashMap<u32, PipedSession>>,
    session_meta: Mutex<HashMap<u32, Arc<SessionMeta>>>,
    next_id: Mutex<u32>,
}

static SPAWN_LOCK: std::sync::LazyLock<Mutex<()>> = std::sync::LazyLock::new(|| Mutex::new(()));

impl PtyState {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            piped_sessions: Mutex::new(HashMap::new()),
            session_meta: Mutex::new(HashMap::new()),
            next_id: Mutex::new(1),
        }
    }

    pub fn kill_all_sync(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut session) in sessions.drain() {
                session.cancellation_token.cancel();
                let _ = session.child.kill();
                session.meta.mark_exited(Some(-1));
            }
        }
        if let Ok(mut piped) = self.piped_sessions.lock() {
            for (_, session) in piped.drain() {
                if let Ok(mut guard) = session.child.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
                session.meta.mark_exited(Some(-1));
            }
        }
        if let Ok(mut meta) = self.session_meta.lock() {
            meta.clear();
        }
    }

    pub fn mark_preview_scrape(&self, id: u32) {
        if let Ok(meta_map) = self.session_meta.lock() {
            if let Some(meta) = meta_map.get(&id) {
                meta.scrape_preview.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn claim_agent_control(&self, id: u32, conversation_id: &str) -> Result<(), AppError> {
        let meta = self.session_meta(id).ok_or_else(|| {
            AppError::Message(format!("Terminal session {id} not found"))
        })?;
        let owner = meta.agent_owner.lock().ok().and_then(|g| g.clone());
        let blocked = meta.agent_blocked.load(Ordering::SeqCst);
        match decide_agent_control(blocked, owner.as_deref(), conversation_id) {
            AgentControlDecision::Blocked => Err(AppError::Message(
                "The user stopped agent control of this terminal. The session is still open."
                    .into(),
            )),
            AgentControlDecision::OtherChat => Err(AppError::Message(
                "Another chat is controlling this terminal.".into(),
            )),
            AgentControlDecision::Allow => {
                if let Ok(mut guard) = meta.agent_owner.lock() {
                    let id = conversation_id.trim();
                    *guard = if id.is_empty() {
                        Some("agent".to_string())
                    } else {
                        Some(id.to_string())
                    };
                }
                Ok(())
            }
        }
    }

    /// Drop agent keystrokes. Does not kill the shell.
    pub fn release_agent_control(&self, id: u32) -> Result<(), AppError> {
        let meta = self.session_meta(id).ok_or_else(|| {
            AppError::Message(format!("Terminal session {id} not found"))
        })?;
        meta.agent_blocked.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = meta.agent_owner.lock() {
            *guard = None;
        }
        Ok(())
    }

    pub fn agent_control_label(&self, id: u32) -> &'static str {
        let Some(meta) = self.session_meta(id) else {
            return "no";
        };
        if meta.agent_blocked.load(Ordering::SeqCst) {
            return "released";
        }
        if meta
            .agent_owner
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|s| !s.is_empty())
            .is_some()
        {
            "controlling"
        } else {
            "no"
        }
    }

    pub fn set_session_command(&self, id: u32, command: String) {
        if let Ok(meta_map) = self.session_meta.lock() {
            if let Some(meta) = meta_map.get(&id) {
                if let Ok(mut cmd) = meta.command.lock() {
                    *cmd = Some(command);
                }
            }
        }
    }

    pub fn find_running_preview(&self, cwd: &str, command: &str) -> Option<u32> {
        let want_cwd = crate::core::paths::normalize_fs_path(cwd);
        let want_cmd = normalize_run_command(command);
        let ids: Vec<u32> = self
            .session_meta
            .lock()
            .ok()?
            .iter()
            .filter(|(_, meta)| meta.scrape_preview.load(Ordering::SeqCst))
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if self.session_is_running(id) != Some(true) {
                continue;
            }
            let Some(meta) = self.session_meta(id) else {
                continue;
            };
            let cmd = meta
                .command
                .lock()
                .ok()
                .and_then(|c| c.clone())
                .unwrap_or_default();
            let stored_cwd = meta
                .cwd
                .lock()
                .ok()
                .and_then(|c| c.clone())
                .unwrap_or_default();
            if crate::core::paths::normalize_fs_path(&stored_cwd) == want_cwd
                && normalize_run_command(&cmd) == want_cmd
            {
                return Some(id);
            }
        }
        None
    }

    pub fn session_meta(&self, id: u32) -> Option<Arc<SessionMeta>> {
        self.session_meta.lock().ok()?.get(&id).cloned()
    }

    pub fn session_is_running(&self, id: u32) -> Option<bool> {
        // Fast path: a recorded exit is authoritative for every session kind.
        let meta = self.session_meta(id)?;
        if !meta.is_running() {
            return Some(false);
        }
        // PTY sessions: confirm against the child process (reader EOF can lag).
        if let Ok(mut sessions) = self.sessions.lock() {
            if let Some(session) = sessions.get_mut(&id) {
                return match session.child.try_wait() {
                    Ok(Some(status)) => {
                        session.meta.mark_exited(Some(status.exit_code() as i32));
                        Some(false)
                    }
                    Ok(None) => Some(true),
                    Err(_) => {
                        session.meta.mark_exited(None);
                        Some(false)
                    }
                };
            }
        }
        // Piped sessions: the monitor thread owns exit detection.
        Some(meta.is_running())
    }

    pub fn read_session_output(
        &self,
        id: u32,
        tail_chars: usize,
    ) -> Result<TerminalSessionSnapshot, AppError> {
        let meta = self
            .session_meta(id)
            .ok_or_else(|| AppError::Message(format!("Terminal session {} not found", id)))?;

        let full_output = meta
            .output
            .lock()
            .map(|buf| buf.clone())
            .unwrap_or_default();
        let output_chars = full_output.chars().count();
        let tail = tail_chars.max(500).min(50_000);
        let output = tail_of(&full_output, tail);

        let running = self
            .session_is_running(id)
            .unwrap_or_else(|| meta.is_running());
        let command = meta.command.lock().ok().and_then(|c| c.clone());
        let waiting_for_input = running && looks_like_input_prompt(&full_output);

        Ok(TerminalSessionSnapshot {
            session_id: id,
            command,
            running,
            output,
            output_chars,
            exit_code: meta.exit_code(),
            kind: meta.kind,
            waiting_for_input,
        })
    }

    pub fn list_session_snapshots(&self) -> Vec<TerminalSessionSnapshot> {
        let mut ids: Vec<u32> = self
            .session_meta
            .lock()
            .map(|m| m.keys().copied().collect())
            .unwrap_or_default();
        ids.sort_unstable();
        ids.into_iter()
            .filter_map(|id| self.read_session_output(id, 500).ok())
            .collect()
    }

    pub fn write_to_session(&self, id: u32, data: &str) -> Result<(), AppError> {
        if let Ok(mut sessions) = self.sessions.lock() {
            if let Some(session) = sessions.get_mut(&id) {
                let mut writer = session
                    .writer
                    .lock()
                    .map_err(|e| AppError::Message(format!("PTY writer lock poisoned: {e}")))?;
                writer.write_all(data.as_bytes()).map_err(AppError::Io)?;
                writer.flush().map_err(AppError::Io)?;
                return Ok(());
            }
        }
        let piped = self.piped_sessions.lock()?;
        let session = piped
            .get(&id)
            .ok_or_else(|| AppError::Message(format!("Terminal session {} not found", id)))?;
        let mut stdin_guard = session
            .stdin
            .lock()
            .map_err(|_| AppError::Message("Terminal stdin lock failed".to_string()))?;
        let stdin = stdin_guard.as_mut().ok_or_else(|| {
            AppError::Message(format!("Terminal session {} has no open stdin", id))
        })?;
        stdin.write_all(data.as_bytes()).map_err(AppError::Io)?;
        stdin.flush().map_err(AppError::Io)?;
        Ok(())
    }

    /// Wait until the session exits, `max_wait` elapses, or `cancel` fires.
    /// Returns true if the session is finished when this returns.
    pub async fn wait_for_session_exit(
        &self,
        id: u32,
        max_wait: std::time::Duration,
        cancel: &CancellationToken,
    ) -> bool {
        let Some(meta) = self.session_meta(id) else {
            return true;
        };
        let deadline = tokio::time::Instant::now() + max_wait;
        loop {
            // Subscribe before re-checking state so an exit between the check
            // and the await cannot be missed.
            let notified = meta.exit_notify.notified();
            if self.session_is_running(id) != Some(true) {
                return true;
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return false;
            }
            // PTY exits are detected lazily by try_wait, so cap each wait slice.
            let slice = remaining.min(std::time::Duration::from_millis(500));
            tokio::select! {
                _ = notified => {}
                _ = tokio::time::sleep(slice) => {}
                _ = cancel.cancelled() => { return self.session_is_running(id) != Some(true); }
            }
        }
    }

    fn allocate_id(&self, client_id: Option<u32>) -> Result<u32, AppError> {
        let mut next = self.next_id.lock()?;
        let current = client_id.unwrap_or(*next);
        *next = (*next).max(current.saturating_add(1));
        Ok(current)
    }

    /// Drop metadata of old finished agent sessions so the maps do not grow
    /// without bound. Live sessions and user shells are never pruned.
    fn prune_finished_sessions(&self) {
        let Ok(mut meta_map) = self.session_meta.lock() else {
            return;
        };
        let mut finished: Vec<u32> = meta_map
            .iter()
            .filter(|(_, m)| !m.is_running() && m.kind != SessionKind::UserShell)
            .map(|(id, _)| *id)
            .collect();
        if finished.len() <= MAX_FINISHED_SESSIONS {
            return;
        }
        finished.sort_unstable();
        let remove_count = finished.len() - MAX_FINISHED_SESSIONS;
        let to_remove: Vec<u32> = finished.into_iter().take(remove_count).collect();
        for id in &to_remove {
            meta_map.remove(id);
        }
        drop(meta_map);
        if let Ok(mut sessions) = self.sessions.lock() {
            for id in &to_remove {
                sessions.remove(id);
            }
        }
        if let Ok(mut piped) = self.piped_sessions.lock() {
            for id in &to_remove {
                piped.remove(id);
            }
        }
    }
}

#[cfg(test)]
mod control_tests {
    use super::{decide_agent_control, AgentControlDecision};

    #[test]
    fn user_release_blocks_without_a_new_claim() {
        assert_eq!(
            decide_agent_control(true, None, "chat-a"),
            AgentControlDecision::Blocked
        );
    }

    #[test]
    fn another_chat_cannot_take_the_session() {
        assert_eq!(
            decide_agent_control(false, Some("chat-a"), "chat-b"),
            AgentControlDecision::OtherChat
        );
        assert_eq!(
            decide_agent_control(false, Some("chat-a"), "chat-a"),
            AgentControlDecision::Allow
        );
    }

    #[test]
    fn an_idle_shell_can_be_claimed() {
        assert_eq!(
            decide_agent_control(false, None, "chat-a"),
            AgentControlDecision::Allow
        );
    }
}

#[cfg(test)]
mod scrape_tests {
    use super::*;
    use super::preview::{PtyOutput, PtyExit, scrape_preview_url, preview_probe_candidates, http_preview_serves, tcp_preview_reachable, probe_preview_until_ready};
    use super::shells::{command_exists, find_git_bash, unix_shell_path, default_pty_shell, unix_login_shell, node_module_bin_dirs, common_node_bin_dirs, join_path_dirs, apply_pty_path, with_ipv4_hostname, normalize_run_command, PREVIEW_RUN_LOCK, regex_is_package_dev};
    use super::run::{spawn_pty_with_command, PipeSource};

    #[test]
    fn scrape_next_js_banner() {
        let t = "▲ Next.js 16.3.0 (Turbopack)\r\n- Local:         http://127.0.0.1:3000\r\n- Network:    http://127.0.0.1:3000\r\n";
        let u = scrape_preview_url(t).expect("url");
        assert!(u.contains("127.0.0.1:3000"), "{u}");
    }

    #[test]
    fn scrape_stops_at_ansi() {
        let t = "Local: http://127.0.0.1:3000\u{1b}[32mReady";
        let u = scrape_preview_url(t).expect("url");
        assert!(u.starts_with("http://127.0.0.1:3000"), "{u}");
        assert!(!u.contains('\u{1b}'), "{u}");
    }

    #[test]
    fn scrape_ignores_casual_localhost_mentions() {
        assert!(scrape_preview_url("GET http://localhost:3000/api\n").is_none());
        assert!(scrape_preview_url("open http://127.0.0.1:3000 for the website\n").is_none());
    }

    #[test]
    fn run_commands_match_with_or_without_hostname() {
        assert_eq!(
            normalize_run_command("bun run dev"),
            normalize_run_command("bun run dev -- --hostname 127.0.0.1")
        );
    }

    #[test]
    fn pnpm_framework_script_gets_hostname() {
        let out = with_ipv4_hostname("pnpm dev:next");
        assert_eq!(out, "pnpm dev:next -- --hostname 127.0.0.1");
    }

    #[test]
    fn next_dev_gets_hostname_flag() {
        let out = with_ipv4_hostname("next dev --turbopack --port 3003");
        assert_eq!(out, "next dev --turbopack --port 3003 --hostname 127.0.0.1");
    }
}
