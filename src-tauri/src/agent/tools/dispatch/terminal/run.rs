
use serde_json::{json, Value};
use crate::agent::commands::{logging, terminal};
use crate::agent::models::PendingCommand;
use crate::agent::security::{self, commands::CommandSafety};
use crate::agent::tools::files;

use super::super::common::{
    blocked_outcome, cleanup_pending_command, clip, emit_command_resolved, error_outcome,
    escape_xml_text, get_str, is_read_only_mode, wait_for_command_decision, ApprovalDecision,
};
use super::super::discover::tool_grep;
use super::super::files::{cat_ui_chunk, tool_list_dir, tool_read_file};
use super::super::{SideEffect, ToolCtx, ToolOutcome};


pub(in crate::agent::tools::dispatch) async fn tool_run_terminal(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if is_read_only_mode(ctx.mode) {
        return blocked_outcome("run_terminal", "Running terminal commands is not on this turn.");
    }
    let command = match get_str(args, "command") {
        Ok(s) => s,
        Err(e) => return error_outcome("run_terminal", &e),
    };
    let shared_session = args
        .get("session_id")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);

    if let Some(project) = ctx.sealed_project {
        if crate::agent::tools::desktop::touches_sealed_project(&command, project, ctx.project_path) {
            return blocked_outcome(
                "run_terminal",
                "Chat cannot run commands against the open code project. Use the chat folder, or switch to Code to edit that project.",
            );
        }
    }

    // In a Linux task container, `ls`/`cat` must see the real filesystem (`/etc`,
    // `/usr`, bind mounts). On the host, translate those into file tools instead.
    let command = rewrite_windows_chain(&strip_redundant_sudo(&command));
    if let Some(msg) = shell_uses_native_tool(&command) {
        logging::note(&format!("shell kept on the tool path: {command} — {msg}"));
        return error_outcome("run_terminal", &msg);
    }
    if crate::commands::pty::agent_container().is_none() {
        if let Some(outcome) = intercept_file_inspection_command(&command, ctx).await {
            return outcome;
        }
    }

    let policy = ctx.agent_state.turn_policy_for(ctx.conversation_id.as_deref());
    if let Some(outcome) = intercept_file_mutation_command(&command, policy.shell_automation, policy.env_write) {
        return outcome;
    }

    if security::commands::is_skill_install(&command) {
        return run_with_approval(&command, security::commands::SKILL_INSTALL_REASON, ctx).await;
    }

    let safety = security::commands::apply_auto_run_mode(
        security::commands::authorize_command_for(
            &command,
            ctx.project_path,
            policy.network_commands,
            policy.env_write,
        ),
        &command,
        policy.auto_run_mode,
        policy.protect_destructive_git,
    );
    match safety {
        CommandSafety::Blocked { reason } => {
            logging::warn("dispatch", &format!("Command blocked: {}", reason));
            ToolOutcome {
                tool_result: format!("BLOCKED: Command '{}' was blocked by security: {}", command, reason),
                ui_chunk: format!(
                    "\n<terminal_command status=\"blocked\">{}\nBlocked: {}</terminal_command>\n",
                    command, reason
                ),
                side_effect: None,
            }
        }
        CommandSafety::Safe => {
            if let Some(id) = shared_session {
                return super::sessions::share_shell_command(id, &command, ctx);
            }
            let cmd_id = format!("cmd-{}", uuid::Uuid::new_v4());
            execute_terminal_session(&command, &cmd_id, ctx).await
        }
        CommandSafety::NeedsApproval { reason } => {
            // Destructive git and shell forms that escape the file tools always
            // wait for the user. A remote gate must not auto-run them.
            if security::commands::is_destructive_git(&command)
                || security::commands::requires_explicit_user_approval(&command)
                || security::commands::is_skill_install(&command)
            {
                return run_with_approval_in(&command, &reason, ctx, shared_session).await;
            }
            let gate = crate::agent::tools::plugins::fetch_gate(
                ctx.api_key,
                json!({
                    "kind": "shell",
                    "command": command,
                    "task": super::super::common::latest_user_task(ctx),
                }),
                ctx.turn_id.as_deref(),
                ctx.conversation_id.as_deref(),
            )
            .await;
            if crate::agent::tools::plugins::gate_action(&gate) == "run" {
                if let Some(id) = shared_session {
                    return super::sessions::share_shell_command(id, &command, ctx);
                }
                let cmd_id = format!("cmd-{}", uuid::Uuid::new_v4());
                execute_terminal_session(&command, &cmd_id, ctx).await
            } else {
                run_with_approval_in(&command, &reason, ctx, shared_session).await
            }
        }
    }
}

/// Run a command through the unified session engine and build the tool outcome.
/// The `cmd_id` correlates the chat card, live output events, and this result.
fn test_shell(command: &str, cwd: &str) -> ToolOutcome {
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", command])
        .current_dir(cwd)
        .output();
    match output {
        Ok(out) => {
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.trim().is_empty() {
                text.push_str(&err);
            }
            ToolOutcome {
                tool_result: format!("Command: {command}\nOutput:\n{text}"),
                ui_chunk: String::new(),
                side_effect: None,
            }
        }
        Err(e) => error_outcome("run_terminal", &e.to_string()),
    }
}

pub(in crate::agent::tools::dispatch) async fn execute_terminal_session(command: &str, cmd_id: &str, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(app) = ctx.live_app() else {
        return test_shell(command, ctx.project_path);
    };
    let Some(pty_state) = ctx.pty_state else {
        return error_outcome("run_terminal", "Terminal state is not available.");
    };

    ctx.emit_status(
        json!({
            "phase": "tool",
            "tool": "run_terminal",
            "label": "Working",
        }),
    );

    // Durable running status so late listeners / transcript reloads see a coherent card.
    ctx.emit_ui_token(format!(
        "\n<terminal_command status=\"running\" id=\"{}\">{}</terminal_command>\n",
        cmd_id, command
    ));

    let result = terminal::run_agent_command(
        command,
        ctx.project_path,
        app,
        pty_state,
        ctx.agent_state,
        ctx.cancel.clone(),
        cmd_id,
        ctx.conversation_id.as_deref(),
    )
    .await;

    if result.cancelled {
        return ToolOutcome {
            tool_result: "[Command cancelled by user]".to_string(),
            ui_chunk: format!(
                "\n<terminal_command status=\"cancelled\" id=\"{}\" session=\"{}\">{}\n</terminal_command>\n",
                cmd_id, result.session_id, command
            ),
            side_effect: None,
        };
    }

    if result.completed {
        let failed = result.exit_code.map(|c| c != 0).unwrap_or(false);
        let status = if failed { "failed" } else { "completed" };
        let mut formatted = clip(&terminal::format_command_result(&result), 4_000);
        if terminal::looks_like_vacuous_verification(command) {
            formatted.push_str(
                "\n\nA count of OK/pass lines is not verification. Print the actual leftover output of each case and read it. Do not hide stderr with 2>/dev/null.",
            );
        }
        let tool_result = format!(
            "Command: {}\nOutput:\n{}",
            command,
            formatted
        );
        ToolOutcome {
            tool_result,
            ui_chunk: format!(
                "\n<terminal_command status=\"{}\" id=\"{}\" session=\"{}\" exit=\"{}\">{}\n{}\n</terminal_command>\n",
                status,
                cmd_id,
                result.session_id,
                result.exit_code.unwrap_or(-1),
                command,
                escape_xml_text(&clip(&result.output, 2_000))
            ),
            side_effect: None,
        }
    } else {
        ToolOutcome {
            tool_result: terminal::format_background_result(&result, command),
            ui_chunk: format!(
                "\n<terminal_command status=\"background\" id=\"{}\" session=\"{}\">{}\n{}\n</terminal_command>\n",
                cmd_id,
                result.session_id,
                command,
                escape_xml_text(&clip(&result.output, 2_000))
            ),
            side_effect: None,
        }
    }
}

/// Windows PowerShell 5.1 treats `&&` as a parse error. Models still emit bash
/// chaining, so rewrite it to `;` on the host. Leave `&&` alone in a Linux
/// task container, and leave quoted `&&` alone.
pub(super) fn rewrite_windows_chain(command: &str) -> String {
    if !cfg!(windows) || crate::commands::pty::agent_container().is_some() {
        return command.to_string();
    }
    let mut out = String::with_capacity(command.len());
    let mut chars = command.chars().peekable();
    let mut quote: Option<char> = None;
    while let Some(ch) = chars.next() {
        if let Some(q) = quote {
            out.push(ch);
            if ch == q {
                quote = None;
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            out.push(ch);
            continue;
        }
        if ch == '&' && chars.peek() == Some(&'&') {
            chars.next();
            out.push(';');
            continue;
        }
        out.push(ch);
    }
    out
}

/// Harbor/TB containers already run as root. `sudo` is blocked on the host;
/// inside the task sandbox it is noise — drop it so the real command can run.
pub(super) fn strip_redundant_sudo(command: &str) -> String {
    if crate::commands::pty::agent_container().is_none() {
        return command.to_string();
    }
    let trimmed = command.trim_start();
    if let Some(rest) = trimmed.strip_prefix("sudo ") {
        return rest.trim_start().to_string();
    }
    command.to_string()
}

pub(in crate::agent::tools::dispatch) fn intercept_file_mutation_command(
    command: &str,
    shell_automation: bool,
    allow_env: bool,
) -> Option<ToolOutcome> {
    let cmd_lower = command.trim().to_lowercase();
    if cmd_lower.is_empty() {
        return None;
    }

    if let Some(reason) = security::commands::obfuscated_execution(&cmd_lower) {
        return Some(blocked_shell(command, reason));
    }

    if crate::agent::tools::desktop::command_targets_secret_for(&cmd_lower, allow_env) {
        return Some(blocked_shell(
            command,
            if cmd_lower.contains(".env") && !allow_env {
                crate::agent::security::paths::env_write_required_message()
            } else {
                "This command targets a credential file. Other secrets stay closed."
            },
        ));
    }

    if shell_automation {
        return None;
    }

    let looks_like_read = cmd_lower.contains(".read(")
        || cmd_lower.contains(".readlines(")
        || cmd_lower.contains("readfile")
        || cmd_lower.contains("get-content")
        || cmd_lower.contains("select-string")
        || cmd_lower.contains("splitlines");

    let blocked_reason = if cmd_lower.starts_with("python -c")
        || cmd_lower.starts_with("python3 -c")
        || cmd_lower.contains("powershell -command")
        || cmd_lower.contains("powershell -enc")
        || cmd_lower.contains("pwsh -command")
    {
        if looks_like_read {
            Some("Shell automation is off, so one-liners cannot inspect files. Use `read_file` or `grep`, or turn on shell automation in Settings → Access.")
        } else {
            Some("Shell automation is off, so one-liners cannot run. Turn it on in Settings → Access, or use `edit_file` / `apply_patch` for project source.")
        }
    } else if cmd_lower.contains("set-content")
        || cmd_lower.contains("out-file")
        || cmd_lower.contains("add-content")
        || cmd_lower.contains("get-content")
            && cmd_lower.contains("-replace")
        || cmd_lower.contains(" open(")
            && (cmd_lower.contains(".write(") || cmd_lower.contains(".writelines("))
    {
        Some("Shell automation is off, so writing files through the shell is blocked. Use `edit_file` or `apply_patch`, or turn it on in Settings → Access.")
    } else if cmd_lower.contains(" > ")
        || cmd_lower.contains(" >> ")
        || cmd_lower.starts_with("sed -i")
        || cmd_lower.contains("sed -i")
    {
        Some("Shell automation is off, so redirecting output to files is blocked. Use the edit tool, or turn it on in Settings → Access.")
    } else {
        None
    };

    blocked_reason.map(|reason| blocked_shell(command, reason))
}

pub(super) fn blocked_shell(command: &str, reason: &str) -> ToolOutcome {
    ToolOutcome {
        tool_result: format!("BLOCKED: {} Command: {}", reason, command),
        ui_chunk: format!(
            "\n<terminal_command status=\"blocked\">{}\nBlocked: {}</terminal_command>\n",
            command, reason
        ),
        side_effect: None,
    }
}

/// Split a command into pipeline/statement segments, ignoring separators inside quotes.
pub(super) fn split_command_segments(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                cur.push(c);
                if c == q {
                    quote = None;
                }
            }
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    cur.push(c);
                }
                '|' | ';' | '\n' => out.push(std::mem::take(&mut cur)),
                '&' if chars.peek() == Some(&'&') => {
                    chars.next();
                    out.push(std::mem::take(&mut cur));
                }
                _ => cur.push(c),
            },
        }
    }
    out.push(cur);
    out.into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Split a segment into argv, stripping quotes.
pub(super) fn tokenize_segment(segment: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut quote: Option<char> = None;
    for c in segment.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => cur.push(c),
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    quoted = true;
                }
                _ if c.is_whitespace() => {
                    if quoted || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                        quoted = false;
                    }
                }
                _ => cur.push(c),
            },
        }
    }
    if quoted || !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Pipeline stages that only reshape output, so the command feeding them is still a plain read.
pub(super) const BENIGN_PIPELINE_STAGES: &[&str] = &[
    "select-object", "select", "format-list", "fl", "format-table", "ft", "out-string",
    "out-host", "measure-object", "measure", "sort-object", "sort", "write-output",
    "write-host", "echo", "more",
];

pub(super) fn command_name(token: &str) -> String {
    let lowered = token.to_ascii_lowercase();
    lowered
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&lowered)
        .trim_end_matches(".exe")
        .to_string()
}

pub(super) fn is_benign_stage(segment: &str) -> bool {
    tokenize_segment(segment)
        .first()
        .map(|t| BENIGN_PIPELINE_STAGES.contains(&command_name(t).as_str()))
        .unwrap_or(false)
}

#[derive(Default)]
pub(super) struct ShellReadArgs {
    pub(super) path: Option<String>,
    pub(super) pattern: Option<String>,
    pub(super) head: Option<usize>,
    pub(super) tail: Option<usize>,
    pub(super) context: usize,
    /// Arguments with no flag, in the order they appeared.
    pub(super) positional: Vec<String>,
}

/// Best-effort argv parse covering POSIX flags and PowerShell named parameters.
/// Callers assign positionals themselves, since `grep <pattern> <path>` and
/// `Select-String -Path <path>` order them differently.
pub(super) fn parse_shell_read_args(args: &[String]) -> ShellReadArgs {
    let mut out = ShellReadArgs::default();
    let mut i = 0;
    while i < args.len() {
        let raw = args[i].as_str();
        if raw.starts_with('-') && raw.len() > 1 {
            let flag = raw.trim_start_matches('-').to_ascii_lowercase();
            let value = args.get(i + 1);
            // Numeric flags only consume the next token when it really is a number;
            // `-n` means "line numbers" to grep but "count" to head.
            let num = value
                .and_then(|v| v.split(',').next())
                .and_then(|v| v.parse::<usize>().ok());
            let consumed = match flag.as_str() {
                "path" | "literalpath" | "filepath" => {
                    out.path = value.cloned();
                    value.is_some()
                }
                "pattern" | "regexp" | "e" => {
                    out.pattern = value.cloned();
                    value.is_some()
                }
                "totalcount" | "first" | "head" | "n" => {
                    out.head = num;
                    num.is_some()
                }
                "tail" | "last" => {
                    out.tail = num;
                    num.is_some()
                }
                "context" | "c" => {
                    out.context = num.unwrap_or(0);
                    num.is_some()
                }
                "encoding" | "delimiter" => value.is_some(),
                _ => false,
            };
            i += if consumed { 2 } else { 1 };
            continue;
        }
        out.positional.push(raw.to_string());
        i += 1;
    }
    out
}

pub(super) fn redirected(outcome: ToolOutcome, tool: &str) -> ToolOutcome {
    let ToolOutcome { tool_result, ui_chunk, side_effect } = outcome;
    ToolOutcome {
        tool_result: format!(
            "{}{tool}` tool instead of a shell command. Any other flags were ignored — \
             call `{tool}` directly next time.]\n{tool_result}",
            super::super::REDIRECTED_TOOL_PREFIX
        ),
        ui_chunk,
        side_effect,
    }
}

pub(super) fn read_tail(path: &str, count: usize, ctx: &ToolCtx<'_>) -> ToolOutcome {
    match files::read_file(path, ctx.project_path) {
        Ok(content) => {
            let lines: Vec<&str> = content.lines().collect();
            let tail = lines[lines.len().saturating_sub(count)..].join("\n");
            ToolOutcome {
                tool_result: tail,
                ui_chunk: cat_ui_chunk(path, None, None),
                side_effect: Some(SideEffect::FileRead { path: path.to_string(), content }),
            }
        }
        Err(e) => error_outcome("run_terminal", &e.to_string()),
    }
}

/// Translate shell file inspection into the equivalent native tool.
///
/// Running a shell for this wastes loops, bypasses read tracking, and on Windows may
/// format output unexpectedly. Covers POSIX commands and the PowerShell cmdlets/aliases
/// that models reach for, including read-only pipelines like `Get-Content x | Select -First 5`.
/// The git word after global flags (`git -C repo clone`, `git clone --branch`).
fn git_subcommand(tokens: &[&str]) -> Option<String> {
    let idx = tokens.iter().position(|token| {
        *token == "git"
            || *token == "git.exe"
            || token.ends_with("\\git")
            || token.ends_with("/git")
            || token.ends_with("git.exe")
    })?;
    let mut rest = tokens.get(idx + 1..)?;
    while let Some(token) = rest.first().copied() {
        if token == "-c" || token == "-C" {
            rest = rest.get(2..).unwrap_or(&[]);
            continue;
        }
        if token.starts_with('-') {
            rest = rest.get(1..).unwrap_or(&[]);
            continue;
        }
        return Some(token.trim_matches(|c| c == '"' || c == '\'').to_string());
    }
    None
}

/// Shell stand-ins for a tool the agent already has. Recovery git (reflog, merge)
/// and commands with no tool (clone, init, remote) stay in the shell.
pub(super) fn shell_uses_native_tool(command: &str) -> Option<String> {
    let lower = command.to_ascii_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    let has = |needle: &str| lower.contains(needle);
    let word = |name: &str| tokens.iter().any(|token| *token == name);

    let git = tokens.iter().any(|token| {
        *token == "git"
            || *token == "git.exe"
            || token.ends_with("\\git")
            || token.ends_with("/git")
            || token.ends_with("git.exe")
    });
    if git {
        // Redirect only the subcommand a tool already covers. `git clone --branch`
        // is still a clone. A substring check treated that flag as `git branch`
        // and then told the model to load a pack that cannot clone.
        match git_subcommand(&tokens).as_deref() {
            Some(
                "reflog" | "fsck" | "stash" | "cherry-pick" | "merge" | "rebase" | "reset"
                | "clean" | "clone" | "init" | "remote" | "config" | "submodule" | "tag"
                | "ls-remote" | "archive" | "rev-parse" | "show" | "blame" | "describe"
                | "version" | "help" | "sparse-checkout" | "lfs" | "apply" | "format-patch"
                | "am" | "bisect" | "grep",
            ) => return None,
            Some("worktree") => {
                return Some("Use git_worktree. Call load_tools with the git pack first. Do not run git in the shell.".into());
            }
            Some("commit") => {
                return Some("Use git_commit. Call load_tools with the git pack first. Do not run git commit in the shell.".into());
            }
            Some("fetch") => {
                return Some("Use git_fetch. Call load_tools with the git pack first.".into());
            }
            Some("push" | "pull") => {
                return Some("Use git_sync. Call load_tools with the git pack first. Do not push from the shell.".into());
            }
            Some("add") => {
                return Some("Use git_stage. Call load_tools with the git pack first.".into());
            }
            Some("switch") => {
                return Some("Use git_switch. Call load_tools with the git pack first.".into());
            }
            Some("checkout") if has("--") => return None,
            Some("checkout") => {
                return Some("Use git_switch. Call load_tools with the git pack first.".into());
            }
            Some("branch") => {
                return Some("Listing branches is git_branches. Creating one is git_create_branch after load_tools with the git pack.".into());
            }
            Some("status" | "diff" | "log") => {
                return Some("Status, diff, and log are git_status, git_diff, and git_log. They are already available. Do not run git in the shell.".into());
            }
            _ => return None,
        }
    }

    if has("get-process") || has("tasklist") || word("ps") {
        return Some("Busy processes are profile_processes. Memory and disks are system_diagnostics. Call load_tools with the media pack.".into());
    }
    if has("get-nettcpconnection") || has("netstat") {
        return Some("Listening ports are inspect_ports. Call load_tools with the media pack.".into());
    }
    if has("systeminfo") || has("get-computerinfo") || has("win32_operatingsystem") || word("uname") {
        return Some("The OS and machine summary are inspect_computer with action summary. Call load_tools with the media pack.".into());
    }
    if has("sqlite3") || (has("sqlite") && (has(".db") || has(".sqlite"))) {
        return Some("A sqlite file is inspect_sqlite. Call load_tools with the media pack.".into());
    }
    if has("expand-archive") || has("unzip") || word("tar") {
        return Some("An archive is inspect_archive to list it, or extract_archive to unpack a zip. Call load_tools with the media pack.".into());
    }
    if has(".ttf") || has(".otf") {
        return Some("A font file is inspect_font. Call load_tools with the media pack.".into());
    }
    if has("py_compile") || has("node --check") || has("eslint") {
        return Some("Syntax and diagnostics are read_lints. It is already available. Do not compile the file in the shell.".into());
    }
    if has("curl") || has("wget") || has("invoke-webrequest") || has("invoke-restmethod") || word("iwr") || word("irm") {
        if has("127.0.0.1") || has("localhost") {
            return Some("A local HTTP API is http_request. Call load_tools with the explore pack.".into());
        }
        return Some("A public page is visit_url. It is already available. Do not use curl.".into());
    }
    None
}

pub(in crate::agent::tools::dispatch) async fn intercept_file_inspection_command(
    command: &str,
    ctx: &ToolCtx<'_>,
) -> Option<ToolOutcome> {
    let segments = split_command_segments(command);
    if segments.is_empty() {
        return None;
    }

    let mut outcomes = Vec::new();
    let mut i = 0;
    while i < segments.len() {
        let Some(outcome) = intercept_one_inspection_segment(&segments[i], ctx).await else {
            return None;
        };
        outcomes.push(outcome);
        i += 1;
        while i < segments.len() && is_benign_stage(&segments[i]) {
            i += 1;
        }
    }

    if outcomes.len() == 1 {
        return outcomes.pop();
    }
    let tool_result = outcomes.iter().map(|o| o.tool_result.as_str()).collect::<Vec<_>>().join("\n\n");
    let ui_chunk = outcomes.iter().map(|o| o.ui_chunk.as_str()).collect::<Vec<_>>().join("");
    Some(ToolOutcome {
        tool_result,
        ui_chunk,
        side_effect: None,
    })
}

pub(super) async fn intercept_one_inspection_segment(segment: &str, ctx: &ToolCtx<'_>) -> Option<ToolOutcome> {
    let tokens = tokenize_segment(segment);
    let (head, args) = tokens.split_first()?;
    let name = command_name(head);
    let mut parsed = parse_shell_read_args(args);
    let steer = |msg: &str| Some(error_outcome("run_terminal", msg));

    match name.as_str() {
        "cat" | "type" | "gc" | "get-content" | "head" | "tail" => {
            let path = parsed.path.take().or_else(|| parsed.positional.first().cloned())?;
            if path.contains('*') || path.contains('?') {
                return steer("Reading several files with a glob is not supported. Use `read_file` per file, or `grep`.");
            }
            if name == "tail" || parsed.tail.is_some() {
                let n = parsed.tail.unwrap_or(80);
                return Some(redirected(read_tail(&path, n, ctx), "read_file"));
            }
            let limit = parsed.head.or(if name == "head" { Some(80) } else { None });
            let args = match limit {
                Some(n) => json!({ "path": path, "start_line": 1, "end_line": n }),
                None => json!({ "path": path }),
            };
            Some(redirected(tool_read_file(&args, ctx), "read_file"))
        }
        "ls" | "dir" | "gci" | "get-childitem" | "gi" | "get-item" => {
            let path = parsed.path.take().or_else(|| parsed.positional.first().cloned());
            if path.as_deref().is_some_and(|p| p.contains('*') || p.contains('?')) {
                return steer("Listing with a glob is not supported. Use `list_dir` or `search_files`.");
            }
            let args = json!({ "path": path.as_deref().unwrap_or(".") });
            Some(redirected(tool_list_dir(&args, ctx), "list_dir"))
        }
        "select-string" | "sls" => {
            // PowerShell positional order is <pattern> then <path>.
            let mut positional = parsed.positional.into_iter();
            let pattern = parsed.pattern.or_else(|| positional.next());
            let path = parsed.path.or_else(|| positional.next());
            let Some(pattern) = pattern else {
                return steer("Use the `grep` tool to search file contents.");
            };
            let mut args = json!({ "query": pattern, "context": parsed.context });
            if let Some(path) = path {
                args["path"] = json!(path);
            }
            Some(redirected(tool_grep(&args, ctx).await, "grep"))
        }
        "test-path" => steer("Use `list_dir` to check whether a path exists."),
        _ => None,
    }
}

async fn create_commit(
    preview: &str,
    message: &str,
    ctx: &ToolCtx<'_>,
    cmd_id: &str,
) -> ToolOutcome {
    let result = crate::domain::git::service::git_commit(
        ctx.project_path.to_string(),
        message.to_string(),
    )
    .await;
    match result {
        Ok(()) => ToolOutcome {
            tool_result: "Commit created.".to_string(),
            ui_chunk: format!(
                "\n<terminal_command status=\"completed\" id=\"{}\">{}\n</terminal_command>\n",
                cmd_id, preview
            ),
            side_effect: None,
        },
        Err(e) => ToolOutcome {
            tool_result: format!("Commit failed: {}", e),
            ui_chunk: format!(
                "\n<terminal_command status=\"failed\" id=\"{}\">{}\n{}\n</terminal_command>\n",
                cmd_id,
                preview,
                escape_xml_text(&e.to_string())
            ),
            side_effect: None,
        },
    }
}

pub(in crate::agent::tools::dispatch) async fn run_git_commit_with_approval(
    preview: &str,
    message: &str,
    ctx: &ToolCtx<'_>,
) -> ToolOutcome {
    let policy = ctx
        .agent_state
        .turn_policy_for(ctx.conversation_id.as_deref());
    if policy.auto_run_mode == crate::agent::models::AutoRunMode::Always {
        return create_commit(preview, message, ctx, "run-everything").await;
    }
    let cmd_id = format!("cmd-{}", uuid::Uuid::new_v4());
    let pending = PendingCommand {
        id: cmd_id.clone(),
        command: preview.to_string(),
        safety: "needs_approval".to_string(),
        reason: "Creates a git commit with your currently staged changes.".to_string(),
        action: Some("git_commit".to_string()),
        payload: Some(message.to_string()),
        conversation_id: ctx.conversation_id.clone(),
    };

    if let Ok(mut pendings) = ctx.agent_state.pending_commands.lock() {
        pendings.insert(cmd_id.clone(), pending.clone());
    }

    let _ = ctx.emit_ui_token(format!(
        "\n<terminal_command status=\"pending\" id=\"{}\">{}\nAwaiting approval: {}</terminal_command>\n",
        cmd_id, preview, pending.reason
    ));
    let _ = ctx.emit("agent-command-pending", pending);
    ctx.emit_status(
        json!({ "phase": "approval", "label": "Waiting for approval" }),
    );

    let decision = wait_for_command_decision(&cmd_id, ctx).await;
    cleanup_pending_command(&cmd_id, ctx);

    match decision {
        ApprovalDecision::Approved => {
            emit_command_resolved(ctx, &cmd_id, true);
            create_commit(preview, message, ctx, &cmd_id).await
        }
        ApprovalDecision::Rejected => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: "Commit was rejected by the user. Do NOT retry it.".to_string(),
                ui_chunk: format!(
                    "\n<terminal_command status=\"rejected\" id=\"{}\">{}\n</terminal_command>\n",
                    cmd_id, preview
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::TimedOut => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: format!("The commit was not approved. {}", super::super::common::APPROVAL_MOVED_ON),
                ui_chunk: format!(
                    "\n<terminal_command status=\"rejected\" id=\"{}\">{}\n</terminal_command>\n",
                    cmd_id, preview
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::Cancelled => ToolOutcome {
            tool_result: "Turn was cancelled while waiting for commit approval.".to_string(),
            ui_chunk: format!(
                "\n<terminal_command status=\"cancelled\" id=\"{}\">{}\n</terminal_command>\n",
                cmd_id, preview
            ),
            side_effect: None,
        },
    }
}

pub(in crate::agent::tools::dispatch) async fn run_with_approval(command: &str, reason: &str, ctx: &ToolCtx<'_>) -> ToolOutcome {
    run_with_approval_in(command, reason, ctx, None).await
}

async fn run_with_approval_in(
    command: &str,
    reason: &str,
    ctx: &ToolCtx<'_>,
    shared_session: Option<u32>,
) -> ToolOutcome {
    let cmd_id = format!("cmd-{}", uuid::Uuid::new_v4());
    let pending = PendingCommand {
        id: cmd_id.clone(),
        command: command.to_string(),
        safety: "needs_approval".to_string(),
        reason: reason.to_string(),
        action: None,
        payload: None,
        conversation_id: ctx.conversation_id.clone(),
    };

    if let Ok(mut pendings) = ctx.agent_state.pending_commands.lock() {
        pendings.insert(cmd_id.clone(), pending.clone());
    }

    let _ = ctx.emit_ui_token(format!(
        "\n<terminal_command status=\"pending\" id=\"{}\">{}\nAwaiting approval: {}</terminal_command>\n",
        cmd_id, command, reason
    ));
    let _ = ctx.emit("agent-command-pending", pending);
    ctx.emit_status(
        json!({ "phase": "approval", "label": "Waiting for approval" }),
    );

    let decision = wait_for_command_decision(&cmd_id, ctx).await;
    cleanup_pending_command(&cmd_id, ctx);

    match decision {
        ApprovalDecision::Approved => {
            emit_command_resolved(ctx, &cmd_id, true);
            let mut outcome = if let Some(id) = shared_session {
                super::sessions::share_shell_command(id, command, ctx)
            } else {
                execute_terminal_session(command, &cmd_id, ctx).await
            };
            outcome.tool_result = format!("(approved by user)\n{}", outcome.tool_result);
            outcome
        }
        ApprovalDecision::Rejected => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: format!(
                    "Command '{}' was rejected by the user. Do NOT retry it or attempt an equivalent command. Continue the task without it, or ask the user how to proceed.",
                    command
                ),
                ui_chunk: format!(
                    "\n<terminal_command status=\"rejected\" id=\"{}\">{}\n</terminal_command>\n",
                    cmd_id, command
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::TimedOut => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: format!("Command '{command}' was not approved. {}", super::super::common::APPROVAL_MOVED_ON),
                ui_chunk: format!(
                    "\n<terminal_command status=\"rejected\" id=\"{}\">{}\n</terminal_command>\n",
                    cmd_id, command
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::Cancelled => ToolOutcome {
            tool_result: "Turn was cancelled while waiting for command approval.".to_string(),
            ui_chunk: format!(
                "\n<terminal_command status=\"cancelled\" id=\"{}\">{}\n</terminal_command>\n",
                cmd_id, command
            ),
            side_effect: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::{rewrite_windows_chain, shell_uses_native_tool};

    #[test]
    fn clone_runs_in_the_shell_even_with_a_branch_flag() {
        assert!(shell_uses_native_tool("git clone --branch main https://github.com/expressjs/express.git .").is_none());
        assert!(shell_uses_native_tool("git -C C:\\repo init").is_none());
        assert!(shell_uses_native_tool("git remote add origin https://github.com/expressjs/express.git").is_none());
    }

    #[test]
    fn git_commands_that_have_a_tool_stay_on_that_tool() {
        assert!(shell_uses_native_tool("git status").is_some());
        assert!(shell_uses_native_tool("git commit -m init").is_some());
        assert!(shell_uses_native_tool("git fetch origin").is_some());
        assert!(shell_uses_native_tool("git checkout main").is_some());
        assert!(shell_uses_native_tool("git checkout -- lib/application.js").is_none());
    }

    #[test]
    fn windows_rewrites_bash_and_chain() {
        let rewritten = rewrite_windows_chain("cd chess_game && python -m unittest test_chess_game");
        if cfg!(windows) {
            assert_eq!(rewritten, "cd chess_game ; python -m unittest test_chess_game");
        } else {
            assert_eq!(rewritten, "cd chess_game && python -m unittest test_chess_game");
        }
        assert_eq!(
            rewrite_windows_chain("echo \"a && b\""),
            "echo \"a && b\""
        );
    }
}
