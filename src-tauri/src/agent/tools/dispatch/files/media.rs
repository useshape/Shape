
use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::agent::commands::{checkpoints, logging, streaming};
use crate::agent::models::PendingEdit;
use crate::agent::security;
use crate::agent::tools::files;

use super::super::common::{
    blocked_outcome, error_outcome, escape_xml_attr, escape_xml_text, get_str,
    is_read_only_mode, ApprovalDecision, APPROVAL_MOVED_ON, APPROVAL_WAIT,
};
use super::super::{SideEffect, ToolCtx, ToolOutcome};

use super::*;

pub(in crate::agent::tools::dispatch) async fn tool_save_media(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if is_read_only_mode(ctx.mode) {
        return blocked_outcome(
            "save_media",
            "Saving media is not on this turn.",
        );
    }
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("save_media", &e),
    };
    let media_id = args
        .get("media_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let attachment = args
        .get("attachment")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let url = args
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let bytes = if let Some(id) = media_id {
        match crate::agent::media_stash::read_bytes(id) {
            Ok(b) => b,
            Err(e) => return error_outcome("save_media", &e),
        }
    } else if let Some(href) = url {
        if href.starts_with("data:") {
            match crate::agent::media_stash::decode_data_url(href) {
                Ok((_, b)) => b,
                Err(e) => return error_outcome("save_media", &e),
            }
        } else if href.starts_with("https://") || href.starts_with("http://") {
            match download_capped(&ctx.client, href).await {
                Ok(b) => b,
                Err(e) => return error_outcome("save_media", &e),
            }
        } else {
            return error_outcome("save_media", "url must be http(s) or a data: URL.");
        }
    } else if let Some(name) = attachment {
        if let Some(entry) = crate::agent::media_stash::find_by_name(name) {
            match std::fs::read(&entry.path) {
                Ok(b) => b,
                Err(e) => return error_outcome("save_media", &e.to_string()),
            }
        } else {
            match find_attached_bytes(ctx, name) {
                Ok(b) => b,
                Err(e) => return error_outcome("save_media", &e),
            }
        }
    } else {
        return error_outcome(
            "save_media",
            "Pass `media_id`, `attachment`, `url` (https or data:), or a generated media reference.",
        );
    };

    match files::write_bytes(&path, &bytes, ctx.project_path) {
        Ok(msg) => {
            let _ = ctx.app_handle.emit("shape-file-edited", &path);
            record_checkpoint(ctx, &path, None);
            ToolOutcome {
                tool_result: msg,
                ui_chunk: format!("\n<create_file>{}</create_file>\n", path),
                side_effect: Some(SideEffect::FileWritten {
                    path,
                    content: String::new(),
                }),
            }
        }
        Err(e) => error_outcome("save_media", &e.to_string()),
    }
}

const MAX_DOWNLOAD_BYTES: usize = 25 * 1024 * 1024;

fn reject_oversized(declared: Option<u64>, have: usize, incoming: usize) -> Result<(), String> {
    let over = declared.is_some_and(|n| n > MAX_DOWNLOAD_BYTES as u64)
        || have.saturating_add(incoming) > MAX_DOWNLOAD_BYTES;
    if over {
        Err(format!(
            "That file is larger than {} MB, so it was not saved.",
            MAX_DOWNLOAD_BYTES / (1024 * 1024)
        ))
    } else {
        Ok(())
    }
}

async fn download_capped(client: &reqwest::Client, href: &str) -> Result<Vec<u8>, String> {
    let mut resp = client
        .get(href)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Could not download media ({})", resp.status()));
    }
    reject_oversized(resp.content_length(), 0, 0)?;
    let mut out = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                reject_oversized(None, out.len(), chunk.len())?;
                out.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    if out.is_empty() {
        return Err("The URL returned an empty file.".into());
    }
    Ok(out)
}

pub(super) fn find_attached_bytes(ctx: &ToolCtx<'_>, name: &str) -> Result<Vec<u8>, String> {
    let history = ctx
        .agent_state
        .history
        .lock()
        .map_err(|_| "Could not read chat history.".to_string())?;
    let needle = name.to_ascii_lowercase();
    for msg in history.iter().rev() {
        if let Some(bytes) = decode_attached_image(&msg.content, &needle) {
            let _ = crate::agent::media_stash::stash_bytes(
                &bytes,
                "application/octet-stream",
                "attachment",
                ctx.conversation_id.as_deref(),
                None,
                Some(name),
            );
            return Ok(bytes);
        }
        if let Some(bytes) = decode_generated_media(&msg.content, &needle) {
            return Ok(bytes);
        }
    }
    Err(format!(
        "No attached or generated media named '{name}' in this chat."
    ))
}

pub(super) fn decode_generated_media(content: &str, name_lc: &str) -> Option<Vec<u8>> {
    for tag in ["generated_image", "generated_svg", "generated_audio", "attached_asset"] {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        let mut rest = content;
        while let Some(start) = rest.find(&open) {
            let after = &rest[start..];
            let end = after.find(&close)?;
            let block = &after[..end];
            let close_angle = block.find('>')?;
            let attrs = &block[..close_angle].to_ascii_lowercase();
            let body = block[close_angle + 1..].trim();
            let name_ok = name_lc.is_empty()
                || attrs.contains(&format!("name=\"{name_lc}\""))
                || attrs.contains(&format!("media_id=\"{name_lc}\""));
            if name_ok {
                if body.starts_with("data:") {
                    if let Ok((_, bytes)) = crate::agent::media_stash::decode_data_url(body) {
                        return Some(bytes);
                    }
                }
            }
            rest = &rest[start + end + close.len()..];
        }
    }
    None
}

pub(super) fn decode_attached_image(content: &str, name_lc: &str) -> Option<Vec<u8>> {
    let mut rest = content;
    while let Some(start) = rest.find("<attached_image") {
        let after = &rest[start..];
        let end = after.find("</attached_image>")?;
        let tag = &after[..end];
        let close = tag.find('>')?;
        let attrs = &tag[..close].to_ascii_lowercase();
        let body = tag[close + 1..].trim();
        let name_ok = attrs.contains(&format!("name=\"{name_lc}\""))
            || attrs.contains(&format!("name='{name_lc}'"))
            || (name_lc.is_empty() && attrs.contains("name="));
        if name_ok || (!name_lc.is_empty() && attrs.contains(name_lc)) {
            if let Some(comma) = body.find(',') {
                if body[..comma].contains("base64") {
                    let data = body[comma + 1..].trim();
                    if let Ok(bytes) = base64::Engine::decode(
                        &base64::engine::general_purpose::STANDARD,
                        data,
                    ) {
                        return Some(bytes);
                    }
                }
            }
        }
        rest = &after[end + "</attached_image>".len()..];
    }
    None
}

#[cfg(test)]
mod tests {
    use super::reject_oversized;

    #[test]
    fn download_cap_rejects_declared_and_accumulated_size() {
        assert!(reject_oversized(Some(26 * 1024 * 1024), 0, 0).is_err());
        assert!(reject_oversized(Some(100), 0, 0).is_ok());
        assert!(reject_oversized(None, 25 * 1024 * 1024 - 1, 2).is_err());
        assert!(reject_oversized(None, 10, 10).is_ok());
    }
}
