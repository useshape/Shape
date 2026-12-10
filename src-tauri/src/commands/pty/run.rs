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

use super::*;

/// Spawn an agent command as the *direct child* of a fresh PTY. Process exit ==
/// command completion, so `running`/`exit_code` are accurate — unlike the old
/// approach of writing the command into a `-NoExit` shell whose process never
/// exited. Used for dev servers / watch tasks that need a TTY and stay alive.
///
/// On Windows we use `cmd.exe /D /S /C "<cmd>"` so `npm.cmd` resolves and the
/// full command string (including `-- --hostname …`) is preserved.
pub async fn spawn_agent_pty_command(
    app: &AppHandle,
    state: &PtyState,
    command: &str,
    cwd: &str,
    callbacks: Option<AgentSessionCallbacks>,
) -> Result<u32, AppError> {
    let command = with_ipv4_hostname(command);
    log::info!(
        "[preview] spawn_agent_pty_command cwd={} cmd={:?} bytes={:?}",
        cwd,
        command,
        command.as_bytes()
    );
    if agent_container().is_some() {
        return spawn_piped_session(state, &command, cwd, callbacks);
    }
    let cmd = if cfg!(target_os = "windows") {
        let mut c = CommandBuilder::new("cmd.exe");
        // /D = skip AutoRun, /S = strip quotes around /C string predictably
        c.arg("/D");
        c.arg("/S");
        c.arg("/C");
        // One argument; portable_pty will quote it for CreateProcess.
        c.arg(&command);
        c
    } else {
        let mut c = CommandBuilder::new("sh");
        c.arg("-c");
        c.arg(&command);
        c
    };
    let id = spawn_pty_with_command(
        app,
        state,
        cmd,
        Some(cwd.to_string()),
        None,
        32,
        120,
        SessionKind::AgentPty,
        callbacks,
    )
    .await?;
    state.set_session_command(id, command);
    state.prune_finished_sessions();
    Ok(id)
}

/// Spawn a background run command (dev server) as the PTY child, start TCP
/// probing in Rust, and return the session id. Used by Run + Design Mode.
pub async fn pty_spawn_run(
    app: AppHandle,
    state: tauri::State<'_, PtyState>,
    cwd: String,
    command: String,
) -> Result<u32, AppError> {
    let _guard = PREVIEW_RUN_LOCK.lock().await;
    let trimmed = with_ipv4_hostname(command.trim());
    if trimmed.is_empty() {
        return Err(AppError::Message("Empty run command".into()));
    }
    let cwd = crate::core::paths::spawn_cwd(&cwd);
    if let Some(id) = state.find_running_preview(&cwd, &trimmed) {
        log::info!(
            "[preview] pty_spawn_run reuse id={} cwd={} cmd={:?}",
            id,
            cwd,
            trimmed
        );
        return Ok(id);
    }
    if let Ok(path) = std::env::var("PATH") {
        let has_node = path
            .split(';')
            .any(|p| p.to_ascii_lowercase().contains("node"));
        let prefix: String = path.chars().take(200).collect();
        log::info!(
            "[preview] pty_spawn_run PATH_has_node={} PATH~={}",
            has_node,
            prefix
        );
    } else {
        log::warn!("[preview] pty_spawn_run: PATH unset");
    }
    log::info!("[preview] pty_spawn_run cwd={} cmd={:?}", cwd, trimmed);

    let id = spawn_agent_pty_command(&app, &state, &trimmed, &cwd, None).await?;
    state.mark_preview_scrape(id);
    log::info!("[preview] pty_spawn_run spawned id={}", id);

    let app_probe = app.clone();
    let cmd_probe = trimmed.clone();
    tauri::async_runtime::spawn(async move {
        probe_preview_until_ready(app_probe, id, cmd_probe).await;
    });

    Ok(id)
}

/// Return buffered PTY output so the Terminal UI can attach late and still
/// show everything that printed while the panel was closed.
pub async fn pty_read_output(
    state: tauri::State<'_, PtyState>,
    id: u32,
    tail_chars: Option<usize>,
) -> Result<TerminalSessionSnapshot, AppError> {
    let tail = tail_chars
        .unwrap_or(SESSION_OUTPUT_CAP)
        .min(SESSION_OUTPUT_CAP);
    log::info!("[preview] pty_read_output id={} tail={}", id, tail);
    let snap = state.read_session_output(id, tail)?;
    log::info!(
        "[preview] pty_read_output id={} chars={} running={}",
        id,
        snap.output_chars,
        snap.running
    );
    Ok(snap)
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn spawn_pty_with_command(
    app: &AppHandle,
    state: &PtyState,
    mut cmd: CommandBuilder,
    cwd: Option<String>,
    client_id: Option<u32>,
    rows: u16,
    cols: u16,
    kind: SessionKind,
    callbacks: Option<AgentSessionCallbacks>,
) -> Result<u32, AppError> {
    let _spawn_guard = SPAWN_LOCK.lock()?;
    let pty_system = native_pty_system();

    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    if let Some(ref dir) = cwd {
        if !dir.is_empty() {
            let spawn_dir = crate::core::paths::spawn_cwd(dir);
            log::info!("Setting PTY CWD to: {}", spawn_dir);
            cmd.cwd(&spawn_dir);
            apply_pty_path(&mut cmd, Some(&spawn_dir));
        } else {
            log::warn!("PTY CWD is empty string, falling back to process default");
            apply_pty_path(&mut cmd, None);
        }
    } else {
        apply_pty_path(&mut cmd, None);
    }

    cmd.env("TERM", "xterm-256color");
    cmd.env("CLAW_TERMINAL", "1");
    if let Ok(scratch) = std::env::var("SHAPE_SCRATCH") {
        if !scratch.trim().is_empty() {
            cmd.env("SHAPE_SCRATCH", scratch);
        }
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| AppError::Message(e.to_string()))?;
    let writer = Arc::new(Mutex::new(
        pair.master
            .take_writer()
            .map_err(|e| AppError::Message(e.to_string()))?,
    ));

    // portable-pty 0.9 ConPTY uses PSEUDOCONSOLE_INHERIT_CURSOR: it emits
    // ESC[6n (DSR) on startup and blocks the child until the host replies
    // with ESC[1;1R (CPR). Without this reply, npm never starts — the only
    // output is those 4 bytes. See microsoft/terminal#1810, turborepo#11816.
    #[cfg(windows)]
    {
        if let Ok(mut w) = writer.lock() {
            match w.write_all(b"\x1b[1;1R") {
                Ok(()) => {
                    let _ = w.flush();
                    log::info!("[pty] ConPTY DSR reply ESC[1;1R");
                }
                Err(e) => log::warn!("[pty] ConPTY DSR reply failed: {e}"),
            }
        }
    }

    let id = state.allocate_id(client_id)?;

    let cancellation_token = CancellationToken::new();
    let meta = Arc::new(SessionMeta::new(kind));
    if let Some(ref dir) = cwd {
        if !dir.is_empty() {
            if let Ok(mut slot) = meta.cwd.lock() {
                *slot = Some(crate::core::paths::spawn_cwd(dir));
            }
        }
    }

    {
        let mut sessions = state.sessions.lock()?;
        let mut meta_map = state.session_meta.lock()?;
        meta_map.insert(id, meta.clone());
        sessions.insert(
            id,
            PtySession {
                master: pair.master,
                writer: writer.clone(),
                child,
                cancellation_token: cancellation_token.clone(),
                meta: meta.clone(),
            },
        );
    }

    // Reader thread: stream PTY output to the terminal panel (and agent callbacks).
    let session_id = id;
    let token = cancellation_token;
    let app_for_thread = app.clone();
    let writer_for_reader = writer;
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            if token.is_cancelled() {
                meta.mark_exited(meta.exit_code().or(Some(-1)));
                if let Some(cb) = &callbacks {
                    (cb.on_exit)(session_id, meta.exit_code().unwrap_or(-1));
                }
                let _ = app_for_thread.emit("pty-exit", PtyExit { id: session_id });
                break;
            }
            match reader.read(&mut buf) {
                Ok(0) => {
                    // EOF: the child exited. Exit code is filled in lazily by
                    // session_is_running / kill; mark finished so waiters wake.
                    meta.mark_exited(meta.exit_code());
                    if let Some(cb) = &callbacks {
                        (cb.on_exit)(session_id, meta.exit_code().unwrap_or(-1));
                    }
                    let _ = app_for_thread.emit("pty-exit", PtyExit { id: session_id });
                    break;
                }
                Ok(n) => {
                    #[cfg(windows)]
                    if buf[..n].windows(4).any(|w| w == b"\x1b[6n") {
                        if let Ok(mut w) = writer_for_reader.lock() {
                            let _ = w.write_all(b"\x1b[1;1R");
                            let _ = w.flush();
                            log::info!("[pty] ConPTY reactive DSR reply id={}", session_id);
                        }
                    }
                    let data = String::from_utf8_lossy(&buf[..n]).to_string();
                    meta.append_output(&data);
                    if meta.scrape_preview.load(Ordering::SeqCst) {
                        let preview: String = data.chars().take(160).collect();
                        let hex: Vec<String> = buf[..n.min(32)]
                            .iter()
                            .map(|b| format!("{b:02x}"))
                            .collect();
                        log::info!(
                            "[preview] pty {} out ({}b) hex={} text={}",
                            session_id,
                            n,
                            hex.join(" "),
                            preview.replace('\n', "\\n").replace('\r', "\\r")
                        );
                        if let Some(url) = scrape_preview_url(&data) {
                            log::info!("[preview] pty {} scraped url {}", session_id, url);
                            crate::agent::tools::page_shot::remember_preview_url(&url);
                            let _ = app_for_thread.emit(
                                "preview-ready",
                                PreviewReadyEvent {
                                    id: session_id,
                                    url,
                                },
                            );
                        }
                    }
                    if let Some(cb) = &callbacks {
                        (cb.on_output)(session_id, &data);
                    }
                    let _ = app_for_thread.emit(
                        "pty-output",
                        PtyOutput {
                            id: session_id,
                            data,
                        },
                    );
                }
                Err(_) => {
                    meta.mark_exited(meta.exit_code());
                    if let Some(cb) = &callbacks {
                        (cb.on_exit)(session_id, meta.exit_code().unwrap_or(-1));
                    }
                    if !token.is_cancelled() {
                        let _ = app_for_thread.emit("pty-exit", PtyExit { id: session_id });
                    }
                    break;
                }
            }
        }
    });

    Ok(id)
}

/// When set, `run_terminal` execs inside this container (Harbor/TB-style Linux
/// shell) instead of the host. Workdir defaults to `/app`.
pub fn agent_container() -> Option<(String, String)> {
    let id = std::env::var("SHAPE_AGENT_CONTAINER").ok()?;
    let id = id.trim();
    if id.is_empty() {
        return None;
    }
    let workdir = std::env::var("SHAPE_AGENT_CONTAINER_WORKDIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/app".to_string());
    Some((id.to_string(), workdir))
}

/// Spawn an agent command as a piped subprocess registered as a terminal session.
/// This is the default engine for one-shot commands: clean non-TTY output for the
/// model, deterministic exit codes, and the same session tools (read/wait/kill)
/// as PTY sessions.
pub fn spawn_piped_session(
    state: &PtyState,
    command: &str,
    cwd: &str,
    callbacks: Option<AgentSessionCallbacks>,
) -> Result<u32, AppError> {
    use std::process::{Command as StdCommand, Stdio};

    let container = agent_container();
    let mut cmd = if let Some((ref id, ref workdir)) = container {
        // Persistent task container: same Linux environment the verifier uses.
        let mut c = StdCommand::new("docker");
        c.args([
            "exec",
            "-i",
            "-w",
            workdir.as_str(),
            "-e",
            "GIT_CONFIG_COUNT=1",
            "-e",
            "GIT_CONFIG_KEY_0=core.autocrlf",
            "-e",
            "GIT_CONFIG_VALUE_0=false",
            "-e",
            "DEBIAN_FRONTEND=noninteractive",
            id.as_str(),
            "bash",
            "-lc",
            command,
        ]);
        c
    } else if cfg!(target_os = "windows") {
        let mut c = StdCommand::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        c
    } else {
        let mut c = StdCommand::new("sh");
        c.args(["-c", command]);
        c
    };

    #[cfg(windows)]
    crate::core::process::hide_console(&mut cmd);
    crate::core::process::apply_trusted_binary_env(&mut cmd);
    // Linux task verifiers hash LF files. Windows git with autocrlf=true rewrites
    // checkouts to CRLF and fails those hashes (fix-git default.html).
    if container.is_none() {
        cmd.env("GIT_CONFIG_COUNT", "1");
        cmd.env("GIT_CONFIG_KEY_0", "core.autocrlf");
        cmd.env("GIT_CONFIG_VALUE_0", "false");
        cmd.current_dir(cwd);
    }

    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Message(format!("Failed to spawn command: {}", e)))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdin = child.stdin.take();

    let id = state.allocate_id(None)?;
    let meta = Arc::new(SessionMeta::new(SessionKind::AgentPiped));
    if let Ok(mut cmd_slot) = meta.command.lock() {
        *cmd_slot = Some(command.to_string());
    }
    let child_slot = Arc::new(Mutex::new(Some(child)));

    {
        let mut piped = state.piped_sessions.lock()?;
        let mut meta_map = state.session_meta.lock()?;
        meta_map.insert(id, meta.clone());
        piped.insert(
            id,
            PipedSession {
                child: child_slot.clone(),
                stdin: Mutex::new(stdin),
                meta: meta.clone(),
            },
        );
    }

    // Reader threads: drain pipes into the session buffer + callbacks.
    for pipe in [stdout.map(PipeSource::Out), stderr.map(PipeSource::Err)]
        .into_iter()
        .flatten()
    {
        let meta_r = meta.clone();
        let cb = callbacks.clone();
        thread::spawn(move || {
            let mut reader: Box<dyn Read + Send> = match pipe {
                PipeSource::Out(o) => Box::new(o),
                PipeSource::Err(e) => Box::new(e),
            };
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let data = String::from_utf8_lossy(&buf[..n]).to_string();
                        meta_r.append_output(&data);
                        if let Some(cb) = &cb {
                            (cb.on_output)(id, &data);
                        }
                    }
                }
            }
        });
    }

    // Monitor thread: observe exit without holding the child lock while waiting,
    // so kill_session can always take the lock and terminate the process.
    let meta_m = meta;
    let cb_exit = callbacks;
    thread::spawn(move || {
        loop {
            let status = {
                let Ok(mut guard) = child_slot.lock() else {
                    break;
                };
                match guard.as_mut() {
                    Some(child) => match child.try_wait() {
                        Ok(Some(status)) => Some(status.code().unwrap_or(-1)),
                        Ok(None) => None,
                        Err(_) => Some(-1),
                    },
                    // Killed and reaped elsewhere.
                    None => Some(meta_m.exit_code().unwrap_or(-1)),
                }
            };
            if let Some(code) = status {
                meta_m.mark_exited(Some(code));
                if let Some(cb) = &cb_exit {
                    (cb.on_exit)(id, code);
                }
                break;
            }
            thread::sleep(std::time::Duration::from_millis(100));
        }
    });

    state.prune_finished_sessions();
    Ok(id)
}

pub(super) enum PipeSource {
    Out(std::process::ChildStdout),
    Err(std::process::ChildStderr),
}

pub async fn pty_write(
    state: tauri::State<'_, PtyState>,
    id: u32,
    data: String,
) -> Result<(), AppError> {
    {
        let mut sessions = state.sessions.lock()?;
        if let Some(session) = sessions.get_mut(&id) {
            let mut writer = session
                .writer
                .lock()
                .map_err(|e| AppError::Message(format!("PTY writer lock poisoned: {e}")))?;
            writer
                .write_all(data.as_bytes())
                .map_err(|e| AppError::Io(e))?;
            writer.flush().map_err(|e| AppError::Io(e))?;
            return Ok(());
        }
    }
    let piped = state.piped_sessions.lock()?;
    let session = piped
        .get(&id)
        .ok_or(AppError::Message("Session not found".to_string()))?;
    let mut stdin = session
        .stdin
        .lock()
        .map_err(|e| AppError::Message(format!("Piped stdin lock poisoned: {e}")))?;
    let writer = stdin
        .as_mut()
        .ok_or(AppError::Message("Session stdin is closed".to_string()))?;
    writer
        .write_all(data.as_bytes())
        .map_err(|e| AppError::Io(e))?;
    writer.flush().map_err(|e| AppError::Io(e))?;
    Ok(())
}

pub async fn pty_resize(
    state: tauri::State<'_, PtyState>,
    id: u32,
    rows: u16,
    cols: u16,
) -> Result<(), AppError> {
    let sessions = state.sessions.lock()?;
    let session = sessions
        .get(&id)
        .ok_or(AppError::Message("Session not found".to_string()))?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::Message(e.to_string()))?;
    Ok(())
}

pub async fn pty_kill(state: tauri::State<'_, PtyState>, id: u32) -> Result<(), AppError> {
    kill_session(&state, id).await
}

pub async fn kill_session(state: &PtyState, id: u32) -> Result<(), AppError> {
    {
        let mut sessions = state.sessions.lock()?;
        if let Some(mut session) = sessions.remove(&id) {
            session.cancellation_token.cancel();
            let _ = session.child.kill();
            // Killed sessions report exit code -1 and wake any waiters.
            session.meta.mark_exited(Some(-1));
            return Ok(());
        }
    }
    let piped = {
        let mut piped_map = state.piped_sessions.lock()?;
        piped_map.remove(&id)
    };
    if let Some(session) = piped {
        if let Ok(mut guard) = session.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        session.meta.mark_exited(Some(-1));
    }
    Ok(())
}

pub async fn pty_kill_all(state: tauri::State<'_, PtyState>) -> Result<(), AppError> {
    {
        let mut sessions = state.sessions.lock()?;
        for (_, mut session) in sessions.drain() {
            session.cancellation_token.cancel();
            let _ = session.child.kill();
            session.meta.mark_exited(Some(-1));
        }
    }
    let mut piped = state.piped_sessions.lock()?;
    for (_, session) in piped.drain() {
        if let Ok(mut guard) = session.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        session.meta.mark_exited(Some(-1));
    }
    Ok(())
}
