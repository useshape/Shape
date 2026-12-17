/// Terminal-visible logging for the agent subsystem.
/// All log output goes to the Tauri terminal (stdout) so you can see it
/// in the dev console when running `cargo tauri dev`.

use std::fmt;

/// Log levels for agent operations
#[derive(Debug, Clone, Copy)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

impl fmt::Display for LogLevel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LogLevel::Debug => write!(f, "DEBUG"),
            LogLevel::Info => write!(f, "INFO"),
            LogLevel::Warn => write!(f, "WARN"),
            LogLevel::Error => write!(f, "ERROR"),
        }
    }
}

/// Print a log message to the terminal with timestamp, level, and context.
pub fn agent_log(level: LogLevel, component: &str, message: &str) {
    let timestamp = chrono_timestamp();
    eprintln!("[{timestamp}] [{level}] [agent::{component}] {message}");
    if matches!(level, LogLevel::Warn | LogLevel::Error) {
        crate::core::diagnostics::note_log("rust", &format!("{component}: {message}"));
    }
}

/// Convenience macros as functions
pub fn debug(component: &str, message: &str) {
    if crate::core::log_mode::agent_trace() {
        return;
    }
    agent_log(LogLevel::Debug, component, message);
}

/// Headless diagnosis. Printed on the console and appended to agent-trace.log.
/// A tool argument that is a whole file is summarized. An error, a command,
/// and a cut-off argument are kept, because that is what the last failures were.
pub fn note(message: &str) {
    emit(message);
}

pub fn model_step(
    loop_n: usize,
    finish: Option<&str>,
    calls: &[(&str, &str)],
    input_tokens: usize,
    output_tokens: usize,
) {
    if calls.is_empty() {
        emit(&format!(
            "loop {loop_n} finish={} in={input_tokens} out={output_tokens} no tool call",
            finish.unwrap_or("none")
        ));
        return;
    }
    let names = calls
        .iter()
        .map(|(name, _)| *name)
        .collect::<Vec<_>>()
        .join(", ");
    emit(&format!(
        "loop {loop_n} finish={} in={input_tokens} out={output_tokens} calls={}: {names}",
        finish.unwrap_or("none"),
        calls.len()
    ));
    for (name, args) in calls {
        emit(&format!("  {name} {}", describe_args(name, args)));
    }
}

pub fn tool_result(name: &str, content: &str) {
    emit(&format!("  -> {name} {}", describe_result(content)));
}

fn emit(message: &str) {
    if !crate::core::log_mode::agent_trace() {
        return;
    }
    eprintln!("[agent] {message}");
    let path = crate::core::ram_debug::shape_log_dir().join("agent-trace.log");
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        use std::io::Write;
        let _ = writeln!(file, "[agent] {message}");
    }
}

fn describe_args(name: &str, args: &str) -> String {
    let parsed = serde_json::from_str::<serde_json::Value>(args);
    let Ok(value) = parsed else {
        let tail: String = args.chars().rev().take(240).collect::<String>().chars().rev().collect();
        return format!(
            "INVALID JSON ({} chars). Tail: {tail}",
            args.chars().count()
        );
    };
    if let Some(command) = value.get("command").and_then(|v| v.as_str()) {
        return format!("command: {}", clip(command, 2000));
    }
    let path = ["path", "target_file", "file", "file_path", "target"]
        .iter()
        .find_map(|key| value.get(*key).and_then(|v| v.as_str()));
    if let Some(path) = path {
        let body = ["content", "input", "new_string", "old_string", "patch"]
            .iter()
            .find_map(|key| value.get(*key).and_then(|v| v.as_str()));
        let size = body.map(|text| text.chars().count()).unwrap_or(0);
        return format!("{name} path={path} body_chars={size}");
    }
    if args.chars().count() <= 1500 {
        return args.replace('\n', " ");
    }
    let keys = value
        .as_object()
        .map(|obj| obj.keys().cloned().collect::<Vec<_>>().join(","))
        .unwrap_or_else(|| "non-object".into());
    format!("{} chars keys={keys}", args.chars().count())
}

fn describe_result(content: &str) -> String {
    let flat = content.replace('\r', "").replace('\n', " | ");
    if flat.chars().count() <= 1200 {
        return flat;
    }
    let trimmed = content.trim_start();
    let interesting = trimmed.starts_with("ERROR")
        || trimmed.starts_with("BLOCKED")
        || trimmed.starts_with("DUPLICATE")
        || trimmed.starts_with("FAIL");
    if interesting {
        return clip(&flat, 4000);
    }
    format!(
        "{} chars | head: {} | tail: {}",
        content.chars().count(),
        clip(&flat, 500),
        tail(&flat, 1200)
    )
}

fn clip(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.replace('\r', "");
    }
    let head: String = text.chars().take(max).collect();
    format!("{head} …({count} chars)")
}

fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.replace('\r', "");
    }
    let skip = count - max;
    let end: String = text.chars().skip(skip).collect();
    format!("… {end}")
}

pub fn info(component: &str, message: &str) {
    agent_log(LogLevel::Info, component, message);
}

pub fn warn(component: &str, message: &str) {
    agent_log(LogLevel::Warn, component, message);
}

pub fn error(component: &str, message: &str) {
    agent_log(LogLevel::Error, component, message);
}

fn chrono_timestamp() -> String {
    use std::time::SystemTime;
    let now = SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs();
    let hours = (secs / 3600) % 24;
    let minutes = (secs / 60) % 60;
    let seconds = secs % 60;
    let millis = now.subsec_millis();
    format!("{:02}:{:02}:{:02}.{:03}", hours, minutes, seconds, millis)
}
