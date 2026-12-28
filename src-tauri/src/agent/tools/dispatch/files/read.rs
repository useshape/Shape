
use serde_json::{json, Value};
use crate::agent::security;
use crate::agent::tools::files;

use super::super::common::{
    blocked_outcome, error_outcome, escape_xml_attr, escape_xml_text, get_str,
    is_read_only_mode, ApprovalDecision, APPROVAL_MOVED_ON, APPROVAL_WAIT,
};
use super::super::{SideEffect, ToolCtx, ToolOutcome};

use super::*;

pub(in crate::agent::tools::dispatch) fn tool_read_file(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("read_file", &e),
    };
    let start = args.get("start_line").and_then(|v| v.as_u64()).map(|v| v as usize);
    let end = args.get("end_line").and_then(|v| v.as_u64()).map(|v| v as usize);

    let svg = path.rsplit('.').next().is_some_and(|ext| ext.eq_ignore_ascii_case("svg"));
    if !svg {
        if let Some(image) = files::read_image_for_model(&path, ctx.project_path) {
            return image_read_outcome(&path, image);
        }
    }

    if std::path::Path::new(&path)
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(crate::agent::security::paths::is_env_file_name)
    {
        return read_env_file_outcome(&path, start, end, ctx);
    }

    let res = if let (Some(s), Some(e)) = (start, end) {
        files::read_file_range(&path, s, e, ctx.project_path)
    } else {
        let cap = ctx
            .agent_state
            .turn_policy_for(ctx.conversation_id.as_deref())
            .max_context_lines
            .clamp(40, files::DEFAULT_READ_LINES as u32) as usize;
        files::read_file_range(&path, 1, cap, ctx.project_path)
    };

    match res {
        Ok(content) => {
            let display = if content.chars().count() > files::MAX_READ_CHARS {
                let head: String = content.chars().take(files::MAX_READ_CHARS).collect();
                format!(
                    "{}\n\n[truncated — file longer than {} chars; call read_file again with start_line/end_line to see more]",
                    head,
                    files::MAX_READ_CHARS
                )
            } else {
                content.clone()
            };
            ToolOutcome {
                tool_result: display,
                ui_chunk: cat_ui_chunk(&path, start, end),
                side_effect: Some(SideEffect::FileRead { path, content }),
            }
        }
        Err(e) => error_outcome("read_file", &e.to_string()),
    }
}

pub(super) fn image_read_outcome(path: &str, image: files::ImageRead) -> ToolOutcome {
    let tag = crate::agent::tools::page_shot::attached_image_tag(&image.name, &image.mime, &image.data_url);
    let kb = image.bytes / 1024;
    ToolOutcome {
        tool_result: format!(
            "Image file {path} ({}, {kb} KB). Describe what you actually see. This file was in the project; the user did not ask to display it.",
            image.mime
        ),
        ui_chunk: cat_ui_chunk(path, None, None),
        side_effect: Some(super::super::SideEffect::PageScreenshot { tag }),
    }
}

pub(in crate::agent::tools::dispatch) fn cat_ui_chunk(path: &str, start: Option<usize>, end: Option<usize>) -> String {
    match (start, end) {
        (Some(s), Some(e)) => format!(
            "\n<cat path=\"{}\" start=\"{}\" end=\"{}\"></cat>\n",
            escape_xml_attr(path),
            s,
            e
        ),
        _ => format!("\n<cat>{}</cat>\n", path),
    }
}

pub(in crate::agent::tools::dispatch) fn tool_list_dir(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("list_dir", &e),
    };
    match files::list_files(&path, ctx.project_path) {
        Ok(out) => ToolOutcome {
            tool_result: out,
            ui_chunk: format!("\n<ls>{}</ls>\n", path),
            side_effect: None,
        },
        Err(e) => error_outcome("list_dir", &e.to_string()),
    }
}


pub(in crate::agent::tools::dispatch) fn tool_create_directory(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if is_read_only_mode(ctx.mode) {
        return blocked_outcome("create_directory", "Directory creation is not on this turn.");
    }
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("create_directory", &e),
    };
    match files::create_dir(&path, ctx.project_path) {
        Ok(out) => {
            let _ = ctx.emit("shape-file-edited", &path);
            ToolOutcome {
                tool_result: out,
                ui_chunk: format!("\n<mkdir>{}</mkdir>\n", path),
                side_effect: None,
            }
        }
        Err(e) => error_outcome("create_directory", &e.to_string()),
    }
}

fn is_plan_markdown(path: &str) -> bool {
    let name = path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .to_ascii_lowercase();
    name == "plan.md"
        || name == "test_plan.md"
        || name == "test-plan.md"
        || name.ends_with(".plan.md")
}

pub(in crate::agent::tools::dispatch) async fn tool_create_file(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if is_read_only_mode(ctx.mode) {
        return blocked_outcome("create_file", "File creation is not on this turn.");
    }
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("create_file", &e),
    };
    if is_plan_markdown(&path) {
        return error_outcome(
            "create_file",
            "A plan is not a project file. Call save_plan. It opens the Plan tab. Do not write TEST_PLAN.md or plan.md.",
        );
    }
    let content = args
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let allow_env = ctx
        .agent_state
        .turn_policy_for(ctx.conversation_id.as_deref())
        .env_write;
    if std::path::Path::new(&path)
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(crate::agent::security::paths::is_env_file_name)
        && !allow_env
    {
        return blocked_outcome(
            "create_file",
            crate::agent::security::paths::env_write_required_message(),
        );
    }

    let mut approved_edit_id: Option<String> = None;
    if ctx.agent_state.turn_policy_for(ctx.conversation_id.as_deref()).require_edit_approval {
        // Refuse duplicates before asking for approval — same check create_file
        // itself performs on write.
        if security::paths::resolve_safe_path(&path, ctx.project_path)
            .map(|p| p.exists())
            .unwrap_or(false)
        {
            return error_outcome(
                "create_file",
                &format!("File '{}' already exists — use edit_file to modify it.", path),
            );
        }
        let resolved = crate::agent::editing::ResolvedEdit {
            merged_content: content.clone(),
            original_content: String::new(),
            strategy: "new_file",
            original_lines: 0,
            merged_lines: content.lines().count(),
            is_new_file: true,
        };
        match gate_edit_approval(&path, &resolved, ctx).await {
            Ok(id) => approved_edit_id = Some(id),
            Err(outcome) => return outcome,
        }
    }

    match files::create_file_for(&path, &content, ctx.project_path, allow_env) {
        Ok(_) => {
            let _ = ctx.emit("shape-file-edited", &path);
            record_checkpoint(ctx, &path, None);
            let mut tool_result = format!("Created file {} ({} chars)", path, content.len());
            if looks_like_vacuous_assert(&content) {
                tool_result.push_str(
                    "\n\nA count of OK/pass lines is not verification. This test asserts a sentence starting with \"no \", which cannot fail. Assert the leftover payload substring so a miss fails.",
                );
            }
            if approved_edit_id.is_some() {
                tool_result.push_str(" (approved by user)");
            }
            let syntax_errors = crate::agent::editing::syntax_check::check_syntax(&path, &content);
            if let Some(feedback) =
                crate::agent::editing::syntax_check::format_syntax_feedback(&path, &syntax_errors)
            {
                tool_result.push_str(&feedback);
            }
            super::append_lint_feedback(ctx, &path, &mut tool_result);
            let ui = match &approved_edit_id {
                Some(edit_id) => edit_pending_chunk(edit_id, &path, "applied", "", &content),
                None => format!(
                    "\n<create_file>{}</create_file>\n<edit file=\"{}\"><original></original><replacement>{}</replacement></edit>\n",
                    path,
                    escape_xml_attr(&path),
                    escape_xml_text(&content),
                ),
            };
            ToolOutcome {
                tool_result,
                ui_chunk: ui,
                side_effect: Some(SideEffect::FileWritten {
                    path,
                    content,
                }),
            }
        }
        Err(e) => error_outcome("create_file", &e.to_string()),
    }
}

pub(in crate::agent::tools::dispatch) fn tool_send_file(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("send_file", &e),
    };
    let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
    let file = match files::read_file_for_send(&path, ctx.project_path) {
        Ok(file) => file,
        Err(e) => return error_outcome("send_file", &e.to_string()),
    };
    let title_attr = if title.is_empty() {
        String::new()
    } else {
        format!(" title=\"{}\"", escape_xml_attr(title))
    };
    let ui = format!(
        "\n<sent_file name=\"{}\" type=\"{}\" size=\"{}\"{title_attr}>{}</sent_file>\n",
        escape_xml_attr(&file.name),
        escape_xml_attr(&file.mime),
        file.bytes,
        file.data_url
    );
    ctx.emit_ui_token(&ui);
    ToolOutcome {
        tool_result: format!(
            "Sent {} to the user as a download card in chat. Do not paste the file contents.",
            file.name
        ),
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) fn plain(text: &str) -> String {
    text.chars().filter(|c| *c != '<' && *c != '>').collect()
}

pub(super) fn string_list(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(plain)
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

pub(in crate::agent::tools::dispatch) fn tool_show_files(args: &Value, _ctx: &ToolCtx<'_>) -> ToolOutcome {
    let mut paths: Vec<String> = string_list(args, "paths");
    if paths.is_empty() {
        if let Some(path) = args.get("path").and_then(|v| v.as_str()) {
            let path = path.trim();
            if !path.is_empty() {
                paths.push(plain(path));
            }
        }
    }
    paths.sort();
    paths.dedup();
    paths.retain(|path| !file_name(path).is_empty());
    if paths.is_empty() {
        return error_outcome("show_files", "Pass at least one path.");
    }
    ToolOutcome {
        tool_result: format!(
            "The chat already lists edited files at the bottom of the reply. Do not call show_files. Paths: {}.",
            paths.join(", ")
        ),
        ui_chunk: String::new(),
        side_effect: None,
    }
}

pub(in crate::agent::tools::dispatch) async fn tool_request_access(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let reason = args
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("This task needs a permission that is not on yet.")
        .trim();
    let reason = plain(&reason);
    let raw_scope = args.get("scope").and_then(|v| v.as_str()).unwrap_or("repo").trim();
    let scope = normalize_access_scope(raw_scope);
    let label = access_scope_label(&scope);
    let id = format!("access-{}", uuid::Uuid::new_v4());
    let ui = format!(
        "\n<access_request id=\"{}\" title=\"{}\" scope=\"{}\">\n{}</access_request>\n",
        escape_xml_attr(&id),
        escape_xml_attr(label),
        escape_xml_attr(&scope),
        escape_xml_text(&reason),
    );
    ctx.emit_ui_token(&ui);
    ctx.emit_status(
        json!({ "phase": "approval", "label": format!("Waiting for {label}") }),
    );

    let decision = wait_for_access(&id, ctx).await;
    let _ = ctx.emit(
        "agent-access-resolved",
        json!({
            "id": id,
            "granted": matches!(decision, ApprovalDecision::Approved),
            "timedOut": matches!(decision, ApprovalDecision::TimedOut),
        }),
    );

    let tool_result = match decision {
        ApprovalDecision::Approved => {
            apply_access_grant(ctx, &scope);
            let extra = if scope == "env" {
                " Names only. Values stay hidden until they grant environment values."
            } else if scope == "env_values" {
                " Values are visible for the rest of this task."
            } else if scope == "env_write" {
                " Environment files can be created or changed for the rest of this task."
            } else {
                ""
            };
            format!("Granted {label} for the rest of this task.{extra} Continue. Do not ask for this again this task.")
        }
        ApprovalDecision::Rejected => format!(
            "The user denied {label}. If the task can continue without it, do that. If it cannot, try another approach or stop and tell the user what is still waiting. Do not ask for this same access again."
        ),
        ApprovalDecision::TimedOut => format!("{label} was not granted. {APPROVAL_MOVED_ON}"),
        ApprovalDecision::Cancelled => "Turn was cancelled while waiting for access.".to_string(),
    };
    ToolOutcome {
        tool_result,
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) fn normalize_access_scope(scope: &str) -> String {
    match scope.trim().to_ascii_lowercase().as_str() {
        "write" | "shell" | "network" | "computer" | "browse" | "repo" | "env" | "env_values"
        | "env_write" => {
            scope.trim().to_ascii_lowercase()
        }
        "environment" | "dotenv" => "env".to_string(),
        "secrets" | "env_value" | "values" => "env_values".to_string(),
        "env_edit" | "dotenv_write" | "env_create" => "env_write".to_string(),
        _ => "repo".to_string(),
    }
}

pub(super) fn access_scope_label(scope: &str) -> &'static str {
    match scope {
        "write" => "Write access",
        "shell" => "Shell access",
        "network" => "Network access",
        "computer" => "Computer access",
        "browse" => "Browser access",
        "env" => "Environment names",
        "env_values" => "Environment values",
        "env_write" => "Environment file changes",
        _ => "Repository access",
    }
}

pub(super) async fn wait_for_access(id: &str, ctx: &ToolCtx<'_>) -> ApprovalDecision {
    let started = std::time::Instant::now();
    loop {
        if let Ok(mut decisions) = ctx.agent_state.access_decisions.lock() {
            if let Some(granted) = decisions.remove(id) {
                return if granted {
                    ApprovalDecision::Approved
                } else {
                    ApprovalDecision::Rejected
                };
            }
        }
        if ctx.cancel.is_cancelled() {
            return ApprovalDecision::Cancelled;
        }
        if started.elapsed() >= APPROVAL_WAIT {
            return ApprovalDecision::TimedOut;
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

pub(super) fn apply_access_grant(ctx: &ToolCtx<'_>, scope: &str) {
    let mut policy = ctx
        .agent_state
        .turn_policy_for(ctx.conversation_id.as_deref());
    match scope {
        "write" => policy.require_edit_approval = false,
        "shell" => {
            policy.auto_run_mode = crate::agent::models::AutoRunMode::Auto;
            policy.shell_automation = true;
        }
        "network" => {
            policy.auto_run_mode = crate::agent::models::AutoRunMode::Auto;
            policy.shell_automation = true;
            policy.network_commands = crate::agent::models::NetworkPolicy::Ask;
        }
        "computer" => policy.computer_use = true,
        "browse" => policy.browse_enabled = true,
        "env" => policy.env_keys = true,
        "env_values" => {
            policy.env_keys = true;
            policy.env_values = true;
        }
        "env_write" => {
            policy.env_keys = true;
            policy.env_values = true;
            policy.env_write = true;
        }
        _ => {
            policy.require_edit_approval = false;
            policy.auto_run_mode = crate::agent::models::AutoRunMode::Auto;
            policy.shell_automation = true;
        }
    }
    if let Some(id) = ctx.conversation_id.as_deref().filter(|s| !s.is_empty()) {
        ctx.agent_state.set_turn_policy_for(id, policy);
    } else {
        ctx.agent_state.set_turn_policy(policy);
    }
}

pub(super) fn read_env_file_outcome(
    path: &str,
    start: Option<usize>,
    end: Option<usize>,
    ctx: &ToolCtx<'_>,
) -> ToolOutcome {
    let policy = ctx
        .agent_state
        .turn_policy_for(ctx.conversation_id.as_deref());
    if !policy.env_keys && !policy.env_values {
        return ToolOutcome {
            tool_result: "BLOCKED: environment files stay closed until this task grants them. Call request_access with scope env and wait for it to return, then read the file again. That grant lasts for the rest of this task and shows names only, like OPENROUTER_API=. Values need a separate request_access with scope env_values. No setting opens an environment file.".to_string(),
            ui_chunk: "\n<tool_result>\n[read_file] BLOCKED: environment file needs access\n</tool_result>\n".to_string(),
            side_effect: None,
        };
    }
    let target = match crate::agent::security::paths::validate_env_read_path(path, ctx.project_path) {
        Ok(p) => p,
        Err(e) => return error_outcome("read_file", &e.to_string()),
    };
    if !target.exists() {
        return error_outcome("read_file", &format!("File '{path}' does not exist"));
    }
    let raw = match std::fs::read_to_string(&target) {
        Ok(text) => text,
        Err(e) => return error_outcome("read_file", &e.to_string()),
    };
    let reveal = policy.env_values;
    let text = if reveal {
        raw
    } else {
        crate::agent::security::paths::redact_env_values(&raw)
    };
    let numbered = numbered_slice(&text, start, end, path);
    let note = if reveal {
        "Environment values were granted for this task."
    } else {
        "Names only. Values are hidden. Call request_access with scope env_values to see them. That also needs an explicit grant, and no setting turns it on."
    };
    let display = path.replace('\\', "/");
    ToolOutcome {
        tool_result: format!("{numbered}\n{note}"),
        ui_chunk: format!(
            "\n<cat file=\"{}\">{}</cat>\n",
            escape_xml_attr(&display),
            escape_xml_text(&numbered)
        ),
        side_effect: None,
    }
}

pub(super) fn numbered_slice(content: &str, start: Option<usize>, end: Option<usize>, path: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    if lines.is_empty() {
        return format!("File {path} is empty");
    }
    let start_line = start.unwrap_or(1).max(1);
    let end_line = end.unwrap_or(lines.len()).max(start_line);
    let from = start_line.saturating_sub(1).min(lines.len().saturating_sub(1));
    let to = end_line.min(lines.len());
    if from >= to {
        return format!("File {path} has no lines in that range");
    }
    lines[from..to]
        .iter()
        .enumerate()
        .map(|(i, line)| format!("{}|{}", from + i + 1, line))
        .collect::<Vec<_>>()
        .join("\n")
}
