use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

use crate::agent::commands::logging;
use crate::agent::commands::streaming::{self, ProxyContext};
use crate::agent::model_router;
use crate::agent::models::AgentState;
use crate::agent::tools::dispatch::{self, SideEffect, ToolCtx, ToolOutcome};
use crate::commands::pty::PtyState;
use crate::core::error::AppError;
use crate::core::ram_debug;

use super::*;

pub(super) fn is_web_lookup(name: &str) -> bool {
    name == "web_search" || name == "visit_url"
}

pub(super) fn prune_turn_api_history(
    api_messages: &mut Vec<Value>,
    read_coverage: &mut HashMap<String, Vec<(usize, usize)>>,
    executed_readonly_calls: &mut HashSet<String>,
    loop_count: usize,
) {
    // Rewrite old tool results every fourth step so the cached prefix stays
    // stable between those steps.
    if loop_count != 1 && loop_count % 4 != 0 {
        return;
    }
    if crate::agent::commands::messages::clear_old_tool_results(api_messages) {
        read_coverage.clear();
        executed_readonly_calls.clear();
    }
    crate::agent::commands::messages::compact_old_tool_call_args(api_messages);
}

pub(super) fn primary_edit_target(name: &str, arguments: &str) -> Option<String> {
    let args: Value = serde_json::from_str(arguments).ok()?;
    if name == "edit_file" {
        return args
            .get("target_file")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
    }
    if name == "apply_patch" {
        let input = args.get("input").and_then(|v| v.as_str())?;
        for line in input.lines() {
            let line = line.trim();
            for prefix in ["*** Update File:", "*** Add File:", "*** Delete File:"] {
                if let Some(rest) = line.strip_prefix(prefix) {
                    let path = rest.trim();
                    if !path.is_empty() {
                        return Some(path.to_string());
                    }
                }
            }
        }
    }
    None
}

pub(super) fn push_tool_result(api_messages: &mut Vec<Value>, id: &str, name: &str, content: &str) {
    ram_debug::tool(name, id, content.len(), &content.chars().take(80).collect::<String>());
    api_messages.push(json!({
        "role": "tool",
        "tool_call_id": id,
        "name": name,
        "content": content,
    }));
}

/// Keep only the latest page or file image in the live turn. Each JPEG is tens of
/// thousands of input tokens, and the next action only needs the current frame.
pub(super) fn drop_prior_page_shots(api_messages: &mut Vec<Value>) {
    api_messages.retain(|msg| !is_injected_page_shot(msg));
}

pub(super) fn is_injected_page_shot(msg: &Value) -> bool {
    if msg.get("role").and_then(|role| role.as_str()) != Some("user") {
        return false;
    }
    match msg.get("content") {
        Some(Value::String(text)) => crate::agent::commands::messages::is_page_shot_text(text),
        Some(Value::Array(parts)) => parts.iter().any(|part| {
            part.get("text")
                .and_then(|text| text.as_str())
                .is_some_and(crate::agent::commands::messages::is_page_shot_text)
        }),
        _ => false,
    }
}

pub(super) async fn inject_page_screenshot(config: &mut AgentTurnConfig<'_>, tag: &str) {
    if model_router::model_accepts_images(config.model) {
        crate::agent::commands::messages::push_page_screenshot_followup(config.api_messages, tag, config.model);
        return;
    }
    match crate::agent::commands::caption::describe_attached_images(
        config.client,
        config.api_key,
        tag,
        &config.proxy_ctx,
        Some(&config.cancel),
    )
    .await
    {
        Ok(desc) if !desc.trim().is_empty() => {
            config.api_messages.push(json!({
                "role": "user",
                "content": format!(
                    "{}\n\n[image description]\n{desc}\n\nUse this description. If the image does not show the goal, keep working.",
                    crate::agent::commands::messages::page_shot_lead(tag)
                ),
            }));
        }
        _ => {
            crate::agent::commands::messages::push_page_screenshot_followup(config.api_messages, tag, config.model);
        }
    }
}

/// Keep `<think>` in the saved transcript so Worked-for still shows thoughts after
/// reload. API history strips these before the next model request.
pub(super) fn append_persisted_think(accumulated: &mut String, reasoning: Option<&str>) {
    let Some(text) = reasoning.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    if accumulated.contains(text) {
        return;
    }
    accumulated.push_str("<think>\n");
    accumulated.push_str(text);
    accumulated.push_str("\n</think>\n");
}

pub(super) fn track_stream_chunk(config: &AgentTurnConfig<'_>, chunk: &str, activity_label: Option<&str>) {
    if chunk.is_empty() {
        return;
    }
    let proj = if config.history_store.is_empty()
        || crate::agent::commands::history::is_chat_work_dir(config.history_store)
    {
        None
    } else {
        Some(config.history_store)
    };
    config
        .agent_state
        .append_in_flight(
            chunk,
            activity_label,
            proj,
            config.proxy_ctx.conversation_id.as_deref(),
        );
}

pub(super) fn resolve_abs(path: &str, project_path: &str) -> String {
    crate::agent::security::paths::resolve_safe_path(path, project_path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string())
}

pub(super) fn upsert_terminal_ui_chunk(accumulated: &mut String, chunk: &str) {
    if chunk.contains("<browse_session") {
        upsert_tagged_block(accumulated, chunk, "<browse_session", "</browse_session>");
        return;
    }
    if chunk.contains("<todos") {
        upsert_tagged_block(accumulated, chunk, "<todos", "</todos>");
        return;
    }
    if chunk.contains("<generated_svg")
        || chunk.contains("<generated_image")
        || chunk.contains("<generated_audio")
    {
        upsert_media_chunk(accumulated, chunk);
        return;
    }
    let tag = if chunk.contains("<terminal_command") {
        ("<terminal_command", "</terminal_command>")
    } else if chunk.contains("<edit_pending") {
        ("<edit_pending", "</edit_pending>")
    } else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(id) = extract_xml_attr(chunk, "id") else {
        accumulated.push_str(chunk);
        return;
    };

    let marker = format!("id=\"{}\"", id);
    let Some(marker_pos) = accumulated.rfind(&marker) else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(block_start) = accumulated[..marker_pos].rfind(tag.0) else {
        accumulated.push_str(chunk);
        return;
    };

    let Some(rel_end) = accumulated[block_start..].find(tag.1) else {
        accumulated.push_str(chunk);
        return;
    };

    let block_end = block_start + rel_end + tag.1.len();
    accumulated.replace_range(block_start..block_end, chunk);
}

pub(super) fn upsert_media_chunk(accumulated: &mut String, chunk: &str) {
    let Some(id) = extract_xml_attr(chunk, "media_id") else {
        accumulated.push_str(chunk);
        return;
    };
    let marker = format!("media_id=\"{id}\"");
    let Some(marker_pos) = accumulated.rfind(&marker) else {
        accumulated.push_str(chunk);
        return;
    };
    let start_tag = if chunk.contains("<generated_svg") {
        "<generated_svg"
    } else if chunk.contains("<generated_audio") {
        "<generated_audio"
    } else {
        "<generated_image"
    };
    let end_tag = if chunk.contains("<generated_svg") {
        "</generated_svg>"
    } else if chunk.contains("<generated_audio") {
        "</generated_audio>"
    } else {
        "</generated_image>"
    };
    let Some(block_start) = accumulated[..marker_pos].rfind(start_tag) else {
        accumulated.push_str(chunk);
        return;
    };
    let Some(rel_end) = accumulated[block_start..].find(end_tag) else {
        accumulated.push_str(chunk);
        return;
    };
    let block_end = block_start + rel_end + end_tag.len();
    accumulated.replace_range(block_start..block_end, chunk.trim());
}

pub(super) fn upsert_tagged_block(accumulated: &mut String, chunk: &str, start_tag: &str, end_tag: &str) {
    if let Some(block_start) = accumulated.rfind(start_tag) {
        if let Some(rel_end) = accumulated[block_start..].find(end_tag) {
            let block_end = block_start + rel_end + end_tag.len();
            accumulated.replace_range(block_start..block_end, chunk.trim());
            return;
        }
        accumulated.replace_range(block_start.., chunk.trim());
        return;
    }
    accumulated.push_str(chunk);
}

pub(super) fn extract_xml_attr(chunk: &str, attr: &str) -> Option<String> {
    let pattern = format!("{}=\"", attr);
    let start = chunk.find(&pattern)? + pattern.len();
    let rest = &chunk[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}


pub(super) fn clip_text(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let trimmed: String = text.chars().take(limit).collect();
    format!(
        "{}\n... [truncated, {} chars total]",
        trimmed,
        text.chars().count()
    )
}

