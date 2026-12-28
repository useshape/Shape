//! Computer-use helpers used by inspect_computer and terminal gating.

use std::path::Path;

pub fn summary(_project_path: &str, _computer_use: bool, _shell_automation: bool) -> String {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let name = sysinfo::System::name().unwrap_or_else(|| "Unknown".into());
    let version = sysinfo::System::long_os_version()
        .or_else(sysinfo::System::os_version)
        .unwrap_or_else(|| "unknown".into());
    let host = sysinfo::System::host_name().unwrap_or_else(|| "unknown".into());
    let arch = std::env::consts::ARCH;
    format!(
        "OS: {name} {version} ({arch})\nHost: {host}\nMemory: {} used / {} total\n",
        mb(sys.used_memory()),
        mb(sys.total_memory())
    )
}

pub fn lookup_program(query: &str) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("Pass query with the program name.".into());
    }
    let mut sys = sysinfo::System::new_all();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let needle = query.to_ascii_lowercase();
    let mut lines = Vec::new();
    for proc in sys.processes().values() {
        let name = proc.name().to_string_lossy();
        if !name.to_ascii_lowercase().contains(&needle) {
            continue;
        }
        let exe = proc
            .exe()
            .map(|path| path.display().to_string())
            .unwrap_or_default();
        lines.push(format!("{name} pid {} {exe}", proc.pid()));
        if lines.len() >= 12 {
            break;
        }
    }
    if cfg!(windows) {
        if let Ok(out) = std::process::Command::new("where.exe").arg(query).output() {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines().take(5) {
                    let line = line.trim();
                    if !line.is_empty() {
                        lines.push(format!("PATH {line}"));
                    }
                }
            }
        }
    }
    if lines.is_empty() {
        return Err(format!("No running program or PATH entry matches \"{query}\"."));
    }
    Ok(lines.join("\n"))
}

pub fn list_processes(query: &str) -> Result<String, String> {
    let text = crate::agent::tools::host::profile_processes(15);
    let needle = query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return Ok(text);
    }
    let filtered: Vec<_> = text
        .lines()
        .filter(|line| line.to_ascii_lowercase().contains(&needle) || line.starts_with("CPU"))
        .collect();
    if filtered.len() <= 1 {
        return Err(format!("No process matches \"{query}\"."));
    }
    Ok(filtered.join("\n"))
}

pub fn list_windows(query: &str) -> Result<String, String> {
    crate::agent::tools::host_shot::list_window_titles(query)
}

pub fn capture_window(query: &str) -> Result<WindowShot, String> {
    crate::agent::tools::host_shot::capture_named_window(query)
}

pub fn is_sensitive_surface(query: &str) -> bool {
    crate::agent::tools::host::sensitive_title(query)
}

fn mb(bytes: u64) -> String {
    format!("{:.0} MB", bytes as f64 / 1_048_576.0)
}

pub fn command_targets_secret(cmd_lower: &str) -> bool {
    command_targets_secret_for(cmd_lower, false)
}

pub fn command_targets_secret_for(cmd_lower: &str, allow_env: bool) -> bool {
    cmd_lower.contains(".ssh")
        || cmd_lower.contains(".aws")
        || cmd_lower.contains("id_rsa")
        || (!allow_env && cmd_lower.contains(".env") && !cmd_lower.contains(".env.example"))
}

pub fn touches_sealed_project(command: &str, sealed: &str, project_path: &str) -> bool {
    let sealed = Path::new(sealed);
    let project = Path::new(project_path);
    if sealed == project {
        return command_mentions_path(command, sealed);
    }
    command_mentions_path(command, sealed)
}

fn command_mentions_path(command: &str, path: &Path) -> bool {
    let raw = path.to_string_lossy();
    if raw.is_empty() {
        return false;
    }
    let lower = command.to_ascii_lowercase();
    let path_lower = raw.to_ascii_lowercase();
    let slash = path_lower.replace('\\', "/");
    lower.contains(&path_lower) || lower.contains(&slash)
}

pub struct WindowShot {
    pub png: Vec<u8>,
    pub title: String,
}
