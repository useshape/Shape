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

#[derive(Clone, Serialize)]
pub struct ShellProfile {
    id: String,
    label: String,
    path: String,
}

pub(super) fn command_exists(command: &str) -> Option<String> {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("where")
            .arg(command)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && std::path::Path::new(line).exists())
            .map(ToString::to_string)
    }
    #[cfg(not(windows))]
    {
        let output = std::process::Command::new("which")
            .arg(command)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map(ToString::to_string)
    }
}

/// Dynamically find Git Bash by locating the system git executable.
pub(super) fn find_git_bash() -> Option<String> {
    // Try environment variables first
    let prog_files =
        std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
    let common_paths = [
        format!(r"{}\Git\bin\bash.exe", prog_files),
        format!(r"{}\Git\usr\bin\bash.exe", prog_files),
        r"C:\Program Files (x86)\Git\bin\bash.exe".to_string(),
        r"C:\Program Files (x86)\Git\usr\bin\bash.exe".to_string(),
    ];

    for path in &common_paths {
        if std::path::Path::new(path).exists() {
            return Some(path.clone());
        }
    }

    if let Ok(git_path) = crate::core::git_bin::git_executable() {
        let git_path = std::path::Path::new(git_path);
        if git_path.exists() {
            if let Some(parent) = git_path.parent() {
                let git_root = if parent
                    .file_name()
                    .map(|f| f == "cmd" || f == "bin")
                    .unwrap_or(false)
                {
                    parent.parent()
                } else {
                    Some(parent)
                };

                if let Some(root) = git_root {
                    let candidates = [
                        root.join("bin").join("bash.exe"),
                        root.join("usr").join("bin").join("bash.exe"),
                    ];
                    for path in &candidates {
                        if path.exists() {
                            return Some(path.to_string_lossy().to_string());
                        }
                    }
                }
            }
        }
    }

    None
}

pub fn pty_available_shells() -> Result<Vec<ShellProfile>, AppError> {
    let mut shells = Vec::new();

    if let Some(path) = command_exists("pwsh.exe").or_else(|| command_exists("pwsh")) {
        shells.push(ShellProfile {
            id: "pwsh".to_string(),
            label: "PowerShell 7".to_string(),
            path,
        });
    }

    if let Some(path) = command_exists("powershell.exe").or_else(|| command_exists("powershell")) {
        shells.push(ShellProfile {
            id: "powershell".to_string(),
            label: "Windows PowerShell".to_string(),
            path,
        });
    }

    if let Some(path) = command_exists("cmd.exe").or_else(|| command_exists("cmd")) {
        shells.push(ShellProfile {
            id: "cmd".to_string(),
            label: "Command Prompt".to_string(),
            path,
        });
    }

    if let Some(path) = find_git_bash() {
        shells.push(ShellProfile {
            id: "gitbash".to_string(),
            label: "Git Bash".to_string(),
            path,
        });
    }

    if let Some(path) = command_exists("wsl.exe").or_else(|| command_exists("wsl")) {
        shells.push(ShellProfile {
            id: "wsl".to_string(),
            label: "WSL".to_string(),
            path,
        });
    }

    if let Some(path) = unix_shell_path("zsh") {
        shells.push(ShellProfile {
            id: "zsh".to_string(),
            label: "zsh".to_string(),
            path,
        });
    }

    if let Some(path) = unix_shell_path("bash") {
        shells.push(ShellProfile {
            id: "bash".to_string(),
            label: "bash".to_string(),
            path,
        });
    }

    Ok(shells)
}

pub(super) fn unix_shell_path(name: &str) -> Option<String> {
    command_exists(name).or_else(|| {
        for candidate in [
            format!("/bin/{name}"),
            format!("/usr/bin/{name}"),
            format!("/usr/local/bin/{name}"),
            format!("/opt/homebrew/bin/{name}"),
        ] {
            if std::path::Path::new(&candidate).is_file() {
                return Some(candidate);
            }
        }
        None
    })
}

pub(super) fn default_pty_shell() -> String {
    if cfg!(windows) {
        "powershell.exe".to_string()
    } else if cfg!(target_os = "macos") {
        "zsh".to_string()
    } else {
        "bash".to_string()
    }
}

pub(super) fn unix_login_shell(name: &str) -> CommandBuilder {
    let path = unix_shell_path(name).unwrap_or_else(|| name.to_string());
    log::info!("Spawning unix shell from: {}", path);
    let mut builder = CommandBuilder::new(&path);
    builder.arg("-l");
    builder.arg("-i");
    builder
}

pub async fn pty_spawn(
    app: AppHandle,
    state: tauri::State<'_, PtyState>,
    cwd: Option<String>,
    shell: Option<String>,
    client_id: Option<u32>,
    rows: u16,
    cols: u16,
) -> Result<u32, AppError> {
    spawn_session(&app, &state, cwd, shell, client_id, rows, cols).await
}

/// Spawn a PTY session running an interactive shell (user terminal panel).
pub async fn spawn_session(
    app: &AppHandle,
    state: &PtyState,
    cwd: Option<String>,
    shell: Option<String>,
    client_id: Option<u32>,
    rows: u16,
    cols: u16,
) -> Result<u32, AppError> {
    let shell_name = shell.unwrap_or_else(default_pty_shell).to_lowercase();

    let cmd = if !cfg!(windows)
        && (shell_name == "zsh" || shell_name.ends_with("/zsh") || shell_name.contains("zsh"))
    {
        unix_login_shell("zsh")
    } else if !cfg!(windows)
        && (shell_name == "bash" || shell_name.ends_with("/bash") || shell_name.contains("bash"))
    {
        unix_login_shell("bash")
    } else if cfg!(windows) && (shell_name.contains("bash") || shell_name.contains("git")) {
        let bash_path = find_git_bash().unwrap_or_else(|| "bash.exe".to_string());
        log::info!("Spawning Git Bash from: {}", bash_path);
        let mut builder = CommandBuilder::new(&bash_path);
        builder.arg("-l"); // --login
        builder.arg("-i"); // interactive
        builder
    } else if shell_name == "wsl" || shell_name.contains("wsl") {
        let mut wsl = CommandBuilder::new("wsl.exe");
        wsl.arg("--cd");
        wsl.arg("~");
        wsl
    } else if shell_name == "pwsh" {
        let mut ps = CommandBuilder::new("pwsh.exe");
        ps.arg("-NoLogo");
        ps.arg("-NoExit");
        ps
    } else if shell_name.contains("powershell") || shell_name.contains("pwsh") {
        let mut ps = CommandBuilder::new("powershell.exe");
        ps.arg("-NoLogo");
        ps.arg("-NoProfile");
        ps.arg("-NoExit");
        ps
    } else if shell_name.contains("cmd") {
        let mut cmd_exe = CommandBuilder::new("cmd.exe");
        cmd_exe.arg("/Q"); // quiet
        cmd_exe
    } else {
        CommandBuilder::new(&shell_name)
    };

    spawn_pty_with_command(
        app,
        state,
        cmd,
        cwd,
        client_id,
        rows,
        cols,
        SessionKind::UserShell,
        None,
    )
    .await
}

/// Ensure Next/Vite-style dev servers bind on IPv4 loopback so TCP probe + iframe
/// work on Windows. Prefer `--hostname` (never bare `-H` after `--`) so shell
/// joining cannot collapse `-- -H` into the broken `---H`.
pub(super) fn node_module_bin_dirs(cwd: &str) -> Vec<PathBuf> {
    let mut current = PathBuf::from(cwd);
    let mut bins = Vec::new();
    for _ in 0..8 {
        let bin = current.join("node_modules").join(".bin");
        if bin.is_dir() {
            bins.push(bin);
        }
        match current.parent() {
            Some(parent) if parent != current.as_path() => current = parent.to_path_buf(),
            _ => break,
        }
    }
    bins
}

pub(super) fn common_node_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_if_dir = |path: PathBuf| {
        if path.is_dir() && !dirs.contains(&path) {
            dirs.push(path);
        }
    };
    push_if_dir(PathBuf::from(r"C:\Program Files\nodejs"));
    push_if_dir(PathBuf::from(r"C:\Program Files (x86)\nodejs"));
    if let Ok(appdata) = std::env::var("APPDATA") {
        push_if_dir(PathBuf::from(appdata).join("npm"));
    }
    if let Ok(home) = std::env::var("HOME") {
        let home = PathBuf::from(home);
        push_if_dir(home.join(".local").join("bin"));
        push_if_dir(home.join(".fnm"));
        push_if_dir(home.join("Library").join("pnpm"));
        push_if_dir(home.join(".nvm").join("current").join("bin"));
    }
    push_if_dir(PathBuf::from("/usr/local/bin"));
    push_if_dir(PathBuf::from("/opt/homebrew/bin"));
    push_if_dir(PathBuf::from("/opt/homebrew/opt/node/bin"));
    dirs
}

pub(super) fn join_path_dirs(mut dirs: Vec<PathBuf>, existing: Option<&OsStr>) -> Option<OsString> {
    if let Some(existing) = existing {
        for dir in std::env::split_paths(existing) {
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    if dirs.is_empty() {
        return existing.map(OsStr::to_os_string);
    }
    std::env::join_paths(&dirs).ok()
}

/// Keep Windows user/machine PATH from portable-pty, then prepend workspace
/// `node_modules/.bin` and common Node toolchain dirs (`pnpm`, `npm`, fnm).
pub(super) fn apply_pty_path(cmd: &mut CommandBuilder, cwd: Option<&str>) {
    let mut extras = Vec::new();
    if let Some(dir) = cwd.filter(|value| !value.is_empty()) {
        extras.extend(node_module_bin_dirs(dir));
    }
    extras.extend(common_node_bin_dirs());
    let extra_count = extras.len();
    let existing = cmd.get_env("PATH").map(OsStr::to_os_string);
    match join_path_dirs(extras, existing.as_deref()) {
        Some(joined) => {
            if extra_count > 0 {
                log::info!("[pty] prepended {extra_count} Node toolchain dirs to PATH");
            }
            cmd.env("PATH", joined);
        }
        None => log::warn!("[pty] failed to join Node toolchain PATH"),
    }
}

pub(super) fn with_ipv4_hostname(command: &str) -> String {
    let t = command.trim();
    let lower = t.to_ascii_lowercase();
    if lower.contains("--hostname")
        || lower.contains(" -h ")
        || lower.contains(" -h=")
        || lower.ends_with(" -h")
        || lower.contains("---h")
    {
        // Repair a previously collapsed `-- -H` → `---H`.
        if lower.contains("---h") {
            return t
                .replace("---H", "-- --hostname")
                .replace("---h", "-- --hostname");
        }
        return t.to_string();
    }
    let npm_dev = regex_is_package_dev(t);
    if npm_dev {
        return format!("{t} -- --hostname 127.0.0.1");
    }
    if lower.contains("next dev") {
        return format!("{t} --hostname 127.0.0.1");
    }
    t.to_string()
}

pub(super) fn normalize_run_command(command: &str) -> String {
    with_ipv4_hostname(command.trim())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub(super) static PREVIEW_RUN_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(super) fn regex_is_package_dev(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    for pm in ["npm ", "pnpm ", "yarn ", "bun "] {
        if let Some(rest) = lower.strip_prefix(pm) {
            let rest = rest.trim_start();
            if rest.starts_with("run dev") || rest.starts_with("dev") {
                return true;
            }
        }
    }
    false
}
