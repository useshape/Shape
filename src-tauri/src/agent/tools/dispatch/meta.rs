//! Plan, todos, finish, design, and MCP tools.

use serde_json::{json, Value};
use base64::Engine;

use crate::agent::commands::streaming;
use crate::agent::tools::page_shot;
use crate::commands::preview_render;

use super::common::{
    blocked_outcome, clip, error_outcome, escape_todo_content,
    escape_xml_attr, escape_xml_text, get_str,
};
use super::{SideEffect, ToolCtx, ToolOutcome};

pub(super) async fn tool_adversarial_review(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if !ctx.agent_state.review_adversarial_enabled() {
        return blocked_outcome(
            "adversarial_review",
            "Adversarial review is turned off in settings.",
        );
    }
    let focus = args
        .get("focus")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let mut implementer = ctx
        .conversation_id
        .as_deref()
        .and_then(|id| {
            ctx.agent_state
                .in_flight
                .lock()
                .ok()
                .and_then(|g| g.get(id).map(|f| f.partial_content.clone()))
        })
        .unwrap_or_default();
    if implementer.trim().is_empty() {
        if let Ok(history) = ctx.agent_state.history.lock() {
            implementer = history
                .iter()
                .rev()
                .find(|m| m.role == "assistant")
                .map(|m| m.content.clone())
                .unwrap_or_default();
        }
    }
    if !focus.is_empty() {
        implementer = format!("Review focus: {focus}\n\n{implementer}");
    }
    if implementer.trim().is_empty() {
        return error_outcome(
            "adversarial_review",
            "There is nothing to review yet. Make the edits first, then call this when the user asks for a review.",
        );
    }
    let proxy = streaming::ProxyContext::new("review")
        .with_turn(ctx.turn_id.clone(), ctx.conversation_id.clone())
        .with_project_path(Some(ctx.project_path.to_string()));
    match crate::agent::commands::adversarial_review::run_adversarial_review(
        ctx.client,
        ctx.api_key,
        &implementer,
        ctx.project_path,
        &proxy,
        match ctx.live_app() {
            Some(app) => app,
            None => return error_outcome("adversarial_review", "No application handle."),
        },
        &ctx.cancel,
    )
    .await
    {
        Ok(review) => {
            let summary = review
                .synthesis
                .clone()
                .unwrap_or_else(|| "Review finished.".to_string());
            ToolOutcome {
                tool_result: summary,
                ui_chunk: review.markup,
                side_effect: None,
            }
        }
        Err(e) => error_outcome("adversarial_review", &e.to_string()),
    }
}

pub(super) async fn tool_mcp_search(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(mcp_state) = ctx.mcp_state else {
        return error_outcome("mcp_search", "MCP is not configured.");
    };
    let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
    let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(3) as usize;
    let offset = args.get("offset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    match mcp_state.search_catalog(query, offset, limit) {
        Ok(text) => ToolOutcome {
            tool_result: text.clone(),
            ui_chunk: format!(
                "\n<tool_result>\n[mcp_search]\n{}\n</tool_result>\n",
                escape_xml_text(&clip(&text, 1500))
            ),
            side_effect: None,
        },
        Err(e) => error_outcome("mcp_search", &e),
    }
}

pub(super) async fn tool_mcp_call_named(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let name = match get_str(args, "name") {
        Ok(name) => name,
        Err(e) => return error_outcome("mcp_call", &e),
    };
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
    let args_json = serde_json::to_string(&arguments).unwrap_or_else(|_| "{}".into());
    tool_mcp_call(&name, &args_json, ctx).await
}

pub(super) async fn tool_mcp_call(name: &str, args_json: &str, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(mcp_state) = ctx.mcp_state else {
        return error_outcome(name, "MCP is not configured.");
    };
    match mcp_state.call_tool(name, args_json) {
        Ok(text) => ToolOutcome {
            tool_result: clip(&text, 12000),
            ui_chunk: format!(
                "\n<tool_result>\n[MCP {}]\n{}\n</tool_result>\n",
                name,
                escape_xml_text(&clip(&text, 2000))
            ),
            side_effect: None,
        },
        Err(e) => error_outcome(name, &e),
    }
}
pub(super) fn tool_save_plan(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if ctx.mode.eq_ignore_ascii_case("ask") {
        return blocked_outcome("save_plan", "Saving a plan is not on this turn.");
    }
    if ctx.project_path.is_empty() {
        return error_outcome("save_plan", "No project is open.");
    }
    let title = match get_str(args, "title") {
        Ok(s) => s,
        Err(e) => return error_outcome("save_plan", &e),
    };
    let content = match get_str(args, "content") {
        Ok(s) => s,
        Err(e) => return error_outcome("save_plan", &e),
    };
    let mut todos: Vec<String> = args
        .get("todos")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if todos.is_empty() {
        todos = extract_todo_labels(&content);
    }
    if todos.is_empty() {
        return error_outcome(
            "save_plan",
            "Pass a `todos` array of checklist items (kept outside the markdown). Example: [\"Add login route\", \"Wire session\"].",
        );
    }
    let checklist = format!(
        "## Todos\n{}",
        todos
            .iter()
            .map(|t| format!("- [ ] {t}"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    if let Err(e) = validate_plan_todos_section(&checklist) {
        return error_outcome("save_plan", &e);
    }
    let body = strip_todos_section(&content);
    let file_body = format_plan_file(&body, &todos);
    let slug = slugify_plan_title(&title);
    if slug.is_empty() {
        return error_outcome("save_plan", "title must contain at least one alphanumeric character.");
    }
    let Some(abs_dir) = plan_storage_dir(ctx.project_path) else {
        return error_outcome("save_plan", "Could not resolve the app data directory.");
    };
    if let Err(e) = std::fs::create_dir_all(&abs_dir) {
        return error_outcome("save_plan", &format!("Failed to create plans directory: {}", e));
    }
    let abs_path = abs_dir.join(format!("{}.md", slug));
    if let Err(e) = std::fs::write(&abs_path, &file_body) {
        return error_outcome("save_plan", &format!("Failed to write plan file: {}", e));
    }
    let stored = abs_path.to_string_lossy().replace('\\', "/");
    let _ = ctx.emit("shape-plan-saved", serde_json::json!({
        "path": stored,
        "title": title,
        "absolutePath": stored,
    }));
    ToolOutcome {
        tool_result: format!("Plan saved internally as {}", slug),
        ui_chunk: format!(
            "\n<plan_saved path=\"{}\" title=\"{}\"></plan_saved>\n",
            escape_xml_attr(&stored),
            escape_xml_attr(&title)
        ),
        side_effect: None,
    }
}

pub(super) fn tool_update_todos(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if ctx.mode.eq_ignore_ascii_case("ask") || ctx.mode.eq_ignore_ascii_case("plan") {
        return blocked_outcome(
            "update_todos",
            "update_todos is not on this turn.",
        );
    }
    let is_assignee = |id: &str| {
        ctx.conversation_id.as_deref().is_some_and(|parent| {
            crate::agent::subagents::is_direct_child(super::subagent::helper_store(ctx), parent, id)
        })
    };
    match render_todo_update(args, is_assignee) {
        Ok((tool_result, ui_chunk)) => ToolOutcome { tool_result, ui_chunk, side_effect: None },
        Err(error) => error_outcome("update_todos", &error),
    }
}

fn render_todo_update(args: &Value, is_assignee: impl Fn(&str) -> bool) -> Result<(String, String), String> {
    let todos = args.get("todos").and_then(Value::as_array).ok_or("todos must be an array.")?;
    let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("Todos");

    let mut ui = format!("\n<todos title=\"{}\">\n", escape_xml_attr(title));
    let mut summary_parts: Vec<String> = Vec::with_capacity(todos.len());
    let mut completed = 0usize;
    let mut in_progress = 0usize;
    let mut cancelled = 0usize;
    let mut ids = std::collections::HashSet::new();

    for (i, item) in todos.iter().enumerate() {
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| (i + 1).to_string());
        if !ids.insert(id.clone()) {
            return Err(format!("Task id '{id}' appears more than once."));
        }
        let content = item
            .get("content")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());
        let Some(content) = content else {
            return Err(format!("todos[{i}] is missing a non-empty content string."));
        };
        let status_raw = item
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("pending")
            .trim()
            .to_ascii_lowercase();
        let status = match status_raw.as_str() {
            "completed" | "done" | "complete" => {
                completed += 1;
                "completed"
            }
            "in_progress" | "active" | "doing" => {
                in_progress += 1;
                "in_progress"
            }
            "cancelled" | "canceled" => {
                cancelled += 1;
                "cancelled"
            }
            _ => "pending",
        };
        let assignee = item["assignee_id"].as_str().unwrap_or_default().trim();
        if !assignee.is_empty() && (!crate::agent::subagents::is_thread_id(assignee) || !is_assignee(assignee)) {
            return Err(format!("Task '{id}' must use a helper id returned by spawn_subagent in this chat."));
        }
        let detail = item
            .get("detail")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        let estimate = item
            .get("estimate")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        ui.push_str(&format!(
            "<todo id=\"{}\" status=\"{}\" estimate=\"{}\" detail=\"{}\" assignee=\"{}\">{}</todo>\n",
            escape_xml_attr(&id),
            status,
            escape_xml_attr(estimate),
            escape_xml_attr(detail),
            escape_xml_attr(assignee),
            escape_todo_content(content),
        ));
        let extra = match (detail.is_empty(), estimate.is_empty()) {
            (false, false) => format!(" — {detail} ({estimate})"),
            (false, true) => format!(" — {detail}"),
            (true, false) => format!(" ({estimate})"),
            (true, true) => String::new(),
        };
        let assignment = if assignee.is_empty() { String::new() } else { format!(" — assigned to {assignee}") };
        summary_parts.push(format!("[{status}] {id}: {content}{extra}{assignment}"));
    }
    ui.push_str("</todos>\n");

    let remaining = todos.len() - completed - cancelled;
    Ok((
        format!(
            "Todos updated: {remaining} remaining ({completed} completed, {in_progress} in progress).\n{}",
            summary_parts.join("\n")
        ),
        ui,
    ))
}

fn extract_todo_labels(content: &str) -> Vec<String> {
    let mut labels = Vec::new();
    let mut in_todos = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            let heading = trimmed[3..].trim();
            in_todos =
                heading.eq_ignore_ascii_case("todos") || heading.eq_ignore_ascii_case("todo");
            continue;
        }
        if in_todos {
            if let Some(label) = checkbox_label(trimmed) {
                labels.push(label);
            }
        }
    }
    labels
}

fn checkbox_label(trimmed: &str) -> Option<String> {
    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("- [ ]") {
        trimmed.get(5..)?.trim()
    } else if lower.starts_with("- [x]") {
        trimmed.get(5..)?.trim()
    } else if lower.starts_with("* [ ]") || lower.starts_with("* [x]") {
        trimmed.get(5..)?.trim()
    } else {
        return None;
    };
    if rest.is_empty() {
        None
    } else {
        Some(rest.to_string())
    }
}

fn strip_todos_section(content: &str) -> String {
    let mut out = String::new();
    let mut skip = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            let heading = trimmed[3..].trim();
            skip = heading.eq_ignore_ascii_case("todos") || heading.eq_ignore_ascii_case("todo");
            if skip {
                continue;
            }
        }
        if skip {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

fn format_plan_file(body: &str, todos: &[String]) -> String {
    let lines: Vec<String> = todos.iter().map(|t| format!("- [ ] {t}")).collect();
    format!(
        "{}\n\n<!--shape-todos\n{}\n-->\n",
        body.trim_end(),
        lines.join("\n")
    )
}

/// Plan content must include a `## Todos` / `## Todo` section with at least one checkbox.
pub(super) fn validate_plan_todos_section(content: &str) -> Result<(), String> {
    let mut saw_todos_heading = false;
    let mut in_todos = false;
    let mut found_checkbox = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            let heading = trimmed[3..].trim();
            let is_todos =
                heading.eq_ignore_ascii_case("todos") || heading.eq_ignore_ascii_case("todo");
            if in_todos && !is_todos {
                break;
            }
            in_todos = is_todos;
            if is_todos {
                saw_todos_heading = true;
            }
            continue;
        }
        if in_todos && is_markdown_checkbox_line(trimmed) {
            found_checkbox = true;
            break;
        }
    }
    if !saw_todos_heading {
        return Err(
            "Plan content must include a `## Todos` section with markdown checkboxes \
             (e.g. `- [ ] Implement X`). Add that section, then call save_plan again."
                .to_string(),
        );
    }
    if !found_checkbox {
        return Err(
            "`## Todos` section must include at least one markdown checkbox line \
             (`- [ ]` or `- [x]`). Add checklist items, then call save_plan again."
                .to_string(),
        );
    }
    Ok(())
}

pub(super) fn is_markdown_checkbox_line(trimmed: &str) -> bool {
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("- [ ]")
        || lower.starts_with("- [x]")
        || lower.starts_with("* [ ]")
        || lower.starts_with("* [x]")
}

pub(super) fn slugify_plan_title(title: &str) -> String {
    let raw: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    raw.split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// App-data directory for plans (not the user's project `.shape/plans`).
pub(super) fn plan_storage_dir(project_path: &str) -> Option<std::path::PathBuf> {
    let project_key: String = project_path
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(80)
        .collect();
    #[cfg(not(test))]
    let base = dirs::data_local_dir()?;
    #[cfg(test)]
    let base = std::env::temp_dir().join(format!("shape-tests-{}", std::process::id()));
    Some(base.join("Shape").join("plans").join(project_key))
}

#[cfg(test)]
mod plan_storage_tests {
    use super::*;

    #[test]
    fn plans_live_under_app_data_not_project() {
        let dir = plan_storage_dir(r"C:\Users\me\project").expect("dir");
        let as_str = dir.to_string_lossy().replace('\\', "/");
        assert!(as_str.contains("Shape/plans"), "{as_str}");
        assert!(!as_str.contains(".shape/plans"), "{as_str}");
    }
}


pub(super) async fn tool_screenshot_page(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let url_arg = args.get("url").and_then(|v| v.as_str());
    let path_arg = args.get("path").and_then(|v| v.as_str());
    let resolved = match page_shot::resolve_page_url(url_arg, path_arg) {
        Ok(u) => u,
        Err(e) => return error_outcome("screenshot_page", &e),
    };

    if crate::core::log_mode::agent_trace() {
        return match crate::browser::capture_url_jpeg(&resolved).await {
            Ok((bytes, width, height)) => page_shot_outcome(
                &bytes,
                "image/jpeg",
                "page.jpg",
                &resolved,
                width,
                height,
                ctx,
            ),
            Err(e) => error_outcome(
                "screenshot_page",
                &format!("Could not capture {resolved}: {e}. Skip screenshots if the page is not a website or is not running."),
            ),
        };
    }

    let captured = preview_render::capture_page_preview(
        match ctx.live_app().cloned() {
            Some(app) => app,
            None => return error_outcome("screenshot_page", "No application handle."),
        },
        resolved.clone(),
        Some(1280),
        Some(720),
    )
    .await;

    match captured {
        Ok(shot) => {
            let bytes = match std::fs::read(&shot.png_path) {
                Ok(b) if !b.is_empty() => b,
                Ok(_) => {
                    return error_outcome("screenshot_page", "Capture wrote an empty image.");
                }
                Err(e) => {
                    return error_outcome(
                        "screenshot_page",
                        &format!("Could not read captured image: {e}"),
                    );
                }
            };
            let (mime, name) = if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
                ("image/jpeg", "page.jpg")
            } else {
                ("image/png", "page.png")
            };
            page_shot_outcome(&bytes, mime, name, &resolved, shot.width, shot.height, ctx)
        }
        Err(e) => error_outcome(
            "screenshot_page",
            &format!(
                "Could not capture {resolved}: {e}. Skip screenshots if the preview is not a website or is not running."
            ),
        ),
    }
}

fn page_shot_outcome(
    bytes: &[u8],
    mime: &str,
    name: &str,
    resolved: &str,
    width: u32,
    height: u32,
    ctx: &ToolCtx<'_>,
) -> ToolOutcome {
    let data_url = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    let tag = page_shot::attached_image_tag(name, mime, &data_url);
    let (card, media_id) = page_shot::share_image_card(
        bytes,
        mime,
        ctx.conversation_id.as_deref(),
        resolved,
        name,
    );
    let id_note = if media_id.is_empty() {
        String::new()
    } else {
        format!(" media_id={media_id}.")
    };
    ToolOutcome {
        tool_result: format!(
            "Captured {resolved} ({mime}, {width}x{height}).{id_note} The chat shows this image as a card the user can open or download. Do not paste the image or only describe it. Do not take another shot this turn unless you changed a different route. Build Error overlays, blank/white pages, or broken layout mean the work is not done."
        ),
        ui_chunk: if card.is_empty() {
            format!("\nCaptured {resolved}. The image could not be saved as a card.\n")
        } else {
            card
        },
        side_effect: Some(SideEffect::PageScreenshot { tag }),
    }
}

pub(super) async fn tool_inspect_runtime(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let kind = crate::agent::tools::runtime_inspect::detect_runtime_kind(ctx.project_path);
    if !kind.inspectable() {
        return error_outcome(
            "inspect_runtime",
            &crate::agent::tools::runtime_inspect::unsupported_message(&kind),
        );
    }
    let url_arg = args.get("url").and_then(|v| v.as_str());
    let path_arg = args.get("path").and_then(|v| v.as_str());
    let resolved = match crate::agent::tools::runtime_inspect::resolve_inspect_url(url_arg, path_arg)
    {
        Ok(u) => u,
        Err(e) => return error_outcome("inspect_runtime", &e),
    };

    let report = match crate::agent::tools::runtime_inspect::inspect_url(&resolved).await {
        Ok(r) => r,
        Err(e) => {
            return error_outcome(
                "inspect_runtime",
                &format!(
                    "Could not attach DevTools to {resolved}: {e}. Start the local preview or app (Electron/Tauri/Wails), or pass a loopback url."
                ),
            );
        }
    };
    let summary = report.lines().take(3).collect::<Vec<_>>().join(" · ");
    let ui = format!(
        "\n<inspect_runtime url=\"{}\" kind=\"{}\">\n{}\n</inspect_runtime>\n",
        escape_xml_attr(&resolved),
        escape_xml_attr(kind.label()),
        escape_xml_text(&clip(&summary, 240)),
    );
    ToolOutcome {
        tool_result: clip(&format!("Runtime kind: {}\n{report}", kind.label()), 8000),
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) fn tool_schedule_followup(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if ctx.cancel.is_cancelled() {
        return ToolOutcome {
            tool_result: "Follow-up was not scheduled because the turn was stopped.".to_string(),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }
    let seconds = args
        .get("seconds")
        .and_then(|v| v.as_i64())
        .unwrap_or(60)
        .clamp(20, 900);
    let reason = args
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("Follow up on the earlier request.")
        .trim()
        .to_string();
    let _ = ctx.emit(
        "chat_followup",
        json!({
            "conversationId": ctx.conversation_id,
            "seconds": seconds,
            "reason": reason,
        }),
    );
    ToolOutcome {
        tool_result: format!(
            "Follow-up scheduled in {seconds}s. Call finish now. Do not wait in this turn."
        ),
        ui_chunk: String::new(),
        side_effect: None,
    }
}

pub(super) fn tool_report_progress(args: &Value) -> ToolOutcome {
    let text = args["message"].as_str().unwrap_or_default().trim();
    if text.is_empty() || text.chars().count() > 480 || text.contains(['<', '\r', '\n']) {
        return error_outcome("report_progress", "Use a short message without tags (1-480 characters).");
    }
    let message = if streaming::has_helper_link(text) { text.to_string() } else { streaming::clip_progress_line(text) };
    if message.is_empty() {
        return error_outcome("report_progress", "Use a short sentence.");
    }
    ToolOutcome {
        tool_result: "Update shared. Continue the remaining work.".into(),
        ui_chunk: format!("\n\n{message}\n\n"),
        side_effect: None,
    }
}

pub(super) fn tool_finish(args: &Value) -> ToolOutcome {
    let summary = args
        .get("summary")
        .and_then(|v| v.as_str())
        .map(streaming::visible_reply);
    let ui_chunk = match &summary {
        Some(s) if !s.trim().is_empty() => format!("\n{}\n", s),
        _ => String::new(),
    };
    ToolOutcome {
        tool_result: "Turn finished.".to_string(),
        ui_chunk,
        side_effect: Some(SideEffect::Finished { summary }),
    }
}

#[cfg(test)]
mod tests {
    use super::{render_todo_update, validate_plan_todos_section};
    use serde_json::json;

    #[test]
    fn finish_emits_and_saves_only_the_visible_answer() {
        let outcome = super::tool_finish(&serde_json::json!({"summary":"<result>Slack</result>"}));
        assert_eq!(outcome.ui_chunk.trim(), "Slack");
        assert!(matches!(
            outcome.side_effect,
            Some(super::SideEffect::Finished { summary: Some(text) }) if text == "Slack"
        ));
    }

    #[test]
    fn plan_todos_requires_heading_and_checkbox() {
        assert!(validate_plan_todos_section("# Plan\n\nNo checklist.").is_err());
        assert!(validate_plan_todos_section("## Todos\n\nJust text.").is_err());
        assert!(validate_plan_todos_section(
            "## Overview\n\n## Todos\n\n- [ ] Do the thing\n"
        )
        .is_ok());
        assert!(validate_plan_todos_section("## Todo\n\n- [x] Done already\n").is_ok());
        // Checkbox under a later section does not count.
        assert!(validate_plan_todos_section(
            "## Todos\n\nNotes only.\n\n## Steps\n\n- [ ] Ignored\n"
        )
        .is_err());
    }

    #[test]
    fn update_todos_preserves_parallel_work_and_accepts_full_revisions() {
        let owned = |id: &str| id == "thread-helper";
        let mut todos = (1..=6).map(|id| json!({
            "id": id.to_string(), "content": format!("Task {id}"), "status": "pending"
        })).collect::<Vec<_>>();
        todos[0]["status"] = json!("in_progress");
        todos[1]["status"] = json!("in_progress");
        todos[2]["status"] = json!("completed");
        todos[1]["assignee_id"] = json!("thread-helper");
        let (summary, markup) = render_todo_update(&json!({"todos": todos}), owned).unwrap();
        assert!(summary.contains("5 remaining (1 completed, 2 in progress)"));
        assert!(markup.contains("assignee=\"thread-helper\""));
        assert_eq!(markup.matches("<todo ").count(), 6);

        todos.remove(0);
        todos[1]["status"] = json!("pending");
        todos.push(json!({"id":"new", "content":"A new task", "status":"pending"}));
        let (_, revised) = render_todo_update(&json!({"todos": todos}), owned).unwrap();
        assert!(!revised.contains("id=\"1\""));
        assert!(revised.contains("id=\"3\" status=\"pending\""));
        assert!(revised.contains("id=\"new\""));
        let (_, cleared) = render_todo_update(&json!({"todos": []}), owned).unwrap();
        assert!(!cleared.contains("<todo "));
        assert!(render_todo_update(&json!({"todos": todos}), |_| false).is_err());
    }

    #[test]
    fn progress_keeps_helper_links_inside_the_message() {
        let message = "While I check the layout, [the routing helper](agent:thread-review) is testing navigation.";
        let outcome = super::tool_report_progress(&json!({"message": message}));
        assert_eq!(outcome.ui_chunk.trim(), message);
        assert_eq!(super::streaming::chat_text_for_response(message, true), message);
    }
}

