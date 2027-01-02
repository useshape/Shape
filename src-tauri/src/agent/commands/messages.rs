/// Message building: converts internal ChatMessage history into the JSON
/// format expected by OpenRouter, with image support.

use regex::Regex;
use serde_json::{json, Value};
use super::logging;
use super::super::models::{ChatMessage, HistorySummary};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::LazyLock;

static ATTACHED_IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)<attached_image[^>]*>(data:[^<]+)</attached_image>"#).unwrap()
});

/// Converts our internal ChatMessage history into the JSON format expected by OpenRouter.
/// Detects <attached_image> tags in user messages and constructs multipart content for vision models.
pub fn build_messages_json(system_prompt: &str, history: &[ChatMessage], model: &str) -> Vec<Value> {
    let image_re = &*ATTACHED_IMAGE;
    let is_anthropic = model.starts_with("anthropic/");
    let accepts_images = crate::agent::model_router::model_accepts_images(model);

    logging::debug("messages", &format!(
        "Building messages: {} history items, model={}, is_anthropic={}, accepts_images={}",
        history.len(), model, is_anthropic, accepts_images
    ));

    let last_image_user = history.iter().rposition(|msg| {
        msg.role == "user" && image_re.is_match(&msg.content)
    });

    let mut msgs = vec![json!({"role": "system", "content": system_prompt})];
    for (idx, msg) in history.iter().enumerate() {
        if msg.content.trim().is_empty() {
            continue;
        }

        if msg.role == "user" && image_re.is_match(&msg.content) && !accepts_images {
            let stripped = image_re
                .replace_all(
                    &msg.content,
                    "
[image attachment omitted — this model cannot view images]
",
                )
                .to_string();
            msgs.push(json!({"role": msg.role, "content": stripped}));
            continue;
        }

        // Older turns' pixels were already billed. Re-sending every image on every
        // tool loop is one of the largest avoidable costs on vision models.
        if msg.role == "user"
            && image_re.is_match(&msg.content)
            && last_image_user != Some(idx)
        {
            let stripped = image_re
                .replace_all(
                    &msg.content,
                    "\n[earlier image omitted — already shown; do not re-describe it]\n",
                )
                .to_string();
            msgs.push(json!({"role": msg.role, "content": stripped}));
            continue;
        }

        // Check if this user message contains attached images
        if msg.role == "user" && image_re.is_match(&msg.content) {
            let mut content_parts: Vec<Value> = Vec::new();

            let text_only = image_re.replace_all(&msg.content, "").to_string();
            let text_cleaned = text_only.trim().to_string();

            if !text_cleaned.is_empty() {
                content_parts.push(json!({"type": "text", "text": text_cleaned}));
            }

            for caps in image_re.captures_iter(&msg.content) {
                if let Some(data_url_match) = caps.get(1) {
                    let data_url = data_url_match.as_str();

                    if is_anthropic {
                        if let Some(comma_pos) = data_url.find(',') {
                            let prefix = &data_url[..comma_pos];
                            let data = &data_url[comma_pos + 1..];

                            let media_type = if prefix.contains("image/png") {
                                "image/png"
                            } else if prefix.contains("image/gif") {
                                "image/gif"
                            } else if prefix.contains("image/webp") {
                                "image/webp"
                            } else {
                                "image/jpeg"
                            };

                            content_parts.push(json!({
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": media_type,
                                    "data": data
                                }
                            }));
                        } else {
                            content_parts.push(json!({
                                "type": "image_url",
                                "image_url": { "url": data_url }
                            }));
                        }
                    } else {
                        content_parts.push(json!({
                            "type": "image_url",
                            "image_url": { "url": data_url }
                        }));
                    }
                }
            }

            msgs.push(json!({"role": msg.role, "content": content_parts}));
        } else {
            msgs.push(json!({"role": msg.role, "content": msg.content}));
        }
    }

    logging::debug("messages", &format!("Built {} API messages", msgs.len()));
    msgs
}

fn attached_image_data_urls(tag_or_content: &str) -> Vec<String> {
    ATTACHED_IMAGE
        .captures_iter(tag_or_content)
        .filter_map(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .collect()
}

pub(crate) fn page_shot_lead(tag: &str) -> &'static str {
    if tag.contains("name=\"screen.png\"") {
        "A desktop screenshot was captured. The chat shows it. Say what is on screen in a sentence or two."
    } else if tag.contains("name=\"window.png\"") {
        "A window was captured. The chat shows it. Say what is in the window. If it is the wrong one, list windows and capture again with a tighter title."
    } else if tag.contains("name=\"browse.jpg\"") {
        "The in-app browser captured this view. Read the image together with the DOM snapshot. Console errors, broken layout, and missing controls are bugs to fix. Do not request another shot unless the page changes."
    } else if tag.contains("name=\"page.jpg\"") || tag.contains("name=\"page.png\"") {
        "screenshot_page captured this page. The chat shows it. Build Error overlays, blank pages, missing layout, or crash screens mean keep fixing."
    } else {
        "An image was captured. The chat shows it. Say what you see."
    }
}

pub(crate) fn is_page_shot_text(text: &str) -> bool {
    text.contains("screenshot_page captured")
        || text.contains("The in-app browser captured this view")
        || text.contains("A window was captured")
        || text.contains("A desktop screenshot was captured")
        || text.contains("An image was captured")
}

pub fn push_page_screenshot_followup(api_messages: &mut Vec<Value>, tag: &str, model: &str) {
    let accepts = crate::agent::model_router::model_accepts_images(model);
    let data_urls = attached_image_data_urls(tag);
    if accepts {
        if data_urls.is_empty() {
            api_messages.push(json!({
                "role": "user",
                "content": "screenshot_page ran but no image data was available. Do not claim the UI looks correct. Check the preview for Build Error overlays, blank pages, or broken layout another way (terminal, lints, reading the file).",
            }));
            return;
        }
        let is_anthropic = model.starts_with("anthropic/");
        let mut parts: Vec<Value> = vec![json!({
            "type": "text",
            "text": page_shot_lead(tag)
        })];
        for data_url in data_urls {
            if is_anthropic {
                if let Some(comma_pos) = data_url.find(',') {
                    let prefix = &data_url[..comma_pos];
                    let data = &data_url[comma_pos + 1..];
                    let media_type = if prefix.contains("image/png") {
                        "image/png"
                    } else if prefix.contains("image/gif") {
                        "image/gif"
                    } else if prefix.contains("image/webp") {
                        "image/webp"
                    } else {
                        "image/jpeg"
                    };
                    parts.push(json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": media_type,
                            "data": data
                        }
                    }));
                    continue;
                }
            }
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": data_url }
            }));
        }
        api_messages.push(json!({ "role": "user", "content": parts }));
    } else {
        api_messages.push(json!({
            "role": "user",
            "content": "screenshot_page captured a page for the user UI, but this model cannot see image pixels. Do not claim the UI looks correct from the screenshot. Verify via terminal output, Build Error text, lints, or reading the broken file instead.",
        }));
    }
}

const CLEARED_TOOL_RESULT: &str = "[cleared to save context. Do not call this tool again unless the file or command changed.]";
const CLEARED_SCREENSHOT_RESULT: &str =
    "[screenshot omitted to save context. Do not call screenshot_page again for this page. Continue from the capture you already used.]";
const TRIMMED_TOOL_RESULT_SUFFIX: &str =
    "\n[middle omitted to save context — use this excerpt. Do not re-read the file unless it changed.]";

fn is_cleared_note(content: &str) -> bool {
    content == CLEARED_TOOL_RESULT
        || content == CLEARED_SCREENSHOT_RESULT
        || content.starts_with("[cleared ")
        || content.starts_with("[screenshot omitted")
}

/// Keep the first fact so a later turn does not pay to rediscover it.
pub(crate) fn cleared_tool_note(name: &str, content: &str) -> String {
    if name == "screenshot_page" {
        return CLEARED_SCREENSHOT_RESULT.to_string();
    }
    let head: String = content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        .chars()
        .take(160)
        .collect();
    if head.is_empty() {
        return format!("[cleared {name} to save context. Do not call {name} again unless the file or command changed.]");
    }
    format!(
        "[cleared {name} to save context. Already known: {head}. Do not call {name} again unless the file or command changed.]"
    )
}

/// Soft budget (~30k tokens): trim old tool results only after a long turn.
/// Lower values rewrote the prompt prefix every loop and busted Gemini/OpenAI cache.
const TOOL_RESULT_SOFT_BUDGET: usize = 64_000;
/// Hard budget: clear old tool results entirely.
const TOOL_RESULT_CHAR_BUDGET: usize = 96_000;
/// Never touch results from the most recent tool rounds.
const TOOL_RESULT_KEEP_ROUNDS: usize = 4;
const TOOL_RESULT_TRIM_CHARS: usize = 600;
/// Keep raw tool-call arguments for this many recent rounds. Older create_file /
/// apply_patch payloads are the main driver of 100k–1M input-token turns.
const TOOL_CALL_ARG_KEEP_ROUNDS: usize = 2;
const TOOL_CALL_ARG_KEEP_CHARS: usize = 1_500;

/// Strip verbose tool XML from prior assistant turns, then trim middle history
/// when the API payload is large. Recent turns stay intact (Cursor-style).
pub fn build_api_history(history: &[ChatMessage]) -> Vec<ChatMessage> {
    let stripped: Vec<ChatMessage> = history
        .iter()
        .enumerate()
        .map(|(index, msg)| {
            let content = if msg.role == "assistant" {
                cap_message_tail(&strip_tool_markup_for_api(&msg.content), ASSISTANT_MESSAGE_API_CAP)
            } else if index + 1 == history.len() && msg.content.contains("<attached_image") {
                // Captioning and multipart conversion happen after history trimming.
                // Cap the surrounding text without chopping through pixel data.
                let text = ATTACHED_IMAGE.replace_all(&msg.content, "");
                let mut body = cap_message_tail(&collapse_data_urls(&text), USER_MESSAGE_API_CAP);
                for tag in ATTACHED_IMAGE.find_iter(&msg.content) {
                    body.push_str(tag.as_str());
                }
                body
            } else {
                cap_message_tail(&collapse_data_urls(&msg.content), USER_MESSAGE_API_CAP)
            };
            ChatMessage { content, ..msg.clone() }
        })
        .collect();

    trim_middle_history(&stripped, API_HISTORY_SOFT_BUDGET)
}

/// Saved Chat/Cowork replies keep the text and photos. Page dumps, browser frames,
/// and the model's "nothing left to do" notes stay out of the thread.
pub fn compact_talk_history(content: &str) -> String {
    let mut content = content.to_string();
    for (open, close) in [
        ("<web_result", "</web_result>"),
        ("<web_search", "</web_search>"),
        ("<web_visit", "</web_visit>"),
        ("<browse_session", "</browse_session>"),
        ("<think", "</think>"),
        ("<thought", "</thought>"),
        ("<tool_result", "</tool_result>"),
        ("<shown_images", "</shown_images>"),
        ("<search_result", "</search_result>"),
        ("<status", "</status>"),
        ("<todos", "</todos>"),
        ("<plugin_call", "</plugin_call>"),
        ("<place_map", "</place_map>"),
    ] {
        strip_paired(&mut content, open, close);
    }
    let kept = content
        .lines()
        .filter(|line| !is_self_talk_line(line))
        .collect::<Vec<_>>()
        .join("\n");
    cap_message_tail(&kept, 16_000)
}

fn strip_paired(content: &mut String, open: &str, close: &str) {
    loop {
        let Some(start) = content.find(open) else { break };
        let Some(rel) = content[start..].find(close) else {
            content.replace_range(start.., "");
            break;
        };
        let end = start + rel + close.len();
        content.replace_range(start..end, "");
    }
}

fn is_self_talk_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.chars().count() > 280 {
        return false;
    }
    let lower = trimmed.to_lowercase();
    lower.contains("nothing left to do")
        || lower.contains("nothing more to do")
        || lower.contains("nothing else to do")
        || lower.contains("no further action")
        || lower.contains("the answer is up above")
        || lower.contains("there is nothing left")
        || lower.contains("there's nothing left")
}

fn cap_message_tail(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let char_count = text.chars().count();
    let tail: String = text
        .chars()
        .skip(char_count.saturating_sub(max_chars))
        .collect();
    format!("[earlier part omitted]\n{tail}")
}

fn collapse_data_urls(content: &str) -> String {
    let mut out = String::new();
    let mut rest = content;
    while let Some(at) = rest.find("data:image") {
        out.push_str(&rest[..at]);
        let after = &rest[at..];
        let end = after
            .find(|c: char| c.is_whitespace() || c == '<' || c == '"')
            .unwrap_or(after.len());
        if end > 180 {
            out.push_str("[image]");
            rest = &after[end..];
        } else {
            let ch = after.chars().next().unwrap_or('d');
            out.push(ch);
            rest = &after[ch.len_utf8()..];
        }
    }
    out.push_str(rest);
    out
}

fn strip_think_blocks(content: &str) -> String {
    let mut out = content.to_string();
    for (open, close) in [("<think", "</think>"), ("<thought", "</thought>")] {
        loop {
            let Some(start) = out.find(open) else { break };
            let after_gt = out[start..]
                .find('>')
                .map(|i| start + i + 1)
                .unwrap_or(out.len());
            if let Some(rel_end) = out[after_gt..].find(close) {
                let end = after_gt + rel_end + close.len();
                out.replace_range(start..end, "");
            } else {
                out.replace_range(start.., "");
                break;
            }
        }
    }
    out
}

fn strip_tool_markup_for_api(content: &str) -> String {
    let mut content = collapse_data_urls(content);
    for (open, close, placeholder) in [
        ("<attached_image", "</attached_image>", "[image]"),
        ("<generated_image", "</generated_image>", "[image]"),
        ("<sent_file", "</sent_file>", "[file]"),
        ("<file_chip", "</file_chip>", "[files]"),
        ("<access_request", "</access_request>", "[access request]"),
        ("<browse_session", "</browse_session>", "[browser frame]"),
        ("<web_result", "</web_result>", ""),
        ("<web_search", "</web_search>", ""),
        ("<web_visit", "</web_visit>", ""),
        ("<shown_images", "</shown_images>", ""),
        ("<search_result", "</search_result>", ""),
        ("<insight_card", "</insight_card>", "[chart]"),
        ("<chart", "</chart>", "[chart]"),
        ("<filter_table", "</filter_table>", "[filter table]"),
        ("<records_table", "</records_table>", "[records]"),
        ("<stat_cards", "</stat_cards>", "[stats]"),
    ] {
        loop {
            let Some(start) = content.find(open) else { break };
            let Some(rel) = content[start..].find(close) else {
                content.replace_range(start.., placeholder);
                break;
            };
            let end = start + rel + close.len();
            content.replace_range(start..end, placeholder);
        }
    }
    let tags = [
        "<cat>", "</cat>", "<ls>", "</ls>", "<edit>", "</edit>",
        "<status>", "</status>", "<tool_result>", "</tool_result>",
        "<search_result", "<inspect_runtime", "<terminal_command", "</terminal_command>",
        "<chat_renamed", "<forked_from", "<turn_stopped",
        "<questions", "</questions>", "<question", "</question>",
    ];
    let mut out = strip_think_blocks(&content);
    for tag in tags {
        while let Some(start) = out.find(tag) {
            if tag.starts_with('<') && !tag.ends_with('>') {
                if let Some(end) = out[start..].find('>') {
                    out.replace_range(start..start + end + 1, "");
                    continue;
                }
            }
            out = out.replacen(tag, "", 1);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Graduated tool-result pruning: trim first, then clear. Preserves recent rounds.
///
/// Returns true when a `read_file` result was pruned, which tells the caller its record
/// of what the model has already seen is stale — otherwise the turn loop would block a
/// re-read of content it just removed from the transcript.
pub fn clear_old_tool_results(api_messages: &mut [Value]) -> bool {
    let content_len = |msg: &Value| {
        msg.get("content")
            .and_then(|c| c.as_str())
            .map(|s| s.len())
            .unwrap_or(0)
    };
    let is_read = |msg: &Value| msg.get("name").and_then(|n| n.as_str()) == Some("read_file");
    let mut total: usize = api_messages.iter().map(content_len).sum();
    if total <= TOOL_RESULT_SOFT_BUDGET {
        return false;
    }

    let protected_from = protected_tool_round_index(api_messages);
    if protected_from == 0 {
        return false;
    }
    let mut pruned_read = false;

    // Phase 1: trim verbose old results to a short head+tail excerpt. File reads are the
    // most expensive thing to reconstruct, so only touch them once everything else is trimmed.
    for reads_now in [false, true] {
        for msg in api_messages.iter_mut().take(protected_from) {
            if total <= TOOL_RESULT_SOFT_BUDGET {
                break;
            }
            if msg.get("role").and_then(|r| r.as_str()) != Some("tool") || is_read(msg) != reads_now
            {
                continue;
            }
            let Some(content) = msg.get("content").and_then(|c| c.as_str()) else {
                continue;
            };
            if content.len() <= TOOL_RESULT_TRIM_CHARS
                || is_cleared_note(content)
                || content.ends_with(TRIMMED_TOOL_RESULT_SUFFIX)
            {
                continue;
            }
            let trimmed = truncate_with_ellipsis(content, TOOL_RESULT_TRIM_CHARS);
            let trimmed = format!("{trimmed}{TRIMMED_TOOL_RESULT_SUFFIX}");
            let len = content.len();
            if let Some(obj) = msg.as_object_mut() {
                obj.insert("content".to_string(), Value::String(trimmed.clone()));
                total = total.saturating_sub(len) + trimmed.len();
                pruned_read |= reads_now;
            }
        }
    }

    // Phase 2: clear oldest results if still over the hard budget.
    if total <= TOOL_RESULT_CHAR_BUDGET {
        return pruned_read;
    }
    for msg in api_messages.iter_mut().take(protected_from) {
        if total <= TOOL_RESULT_CHAR_BUDGET {
            break;
        }
        if msg.get("role").and_then(|r| r.as_str()) == Some("tool") {
            let existing = msg.get("content").and_then(|c| c.as_str()).unwrap_or("");
            if is_cleared_note(existing) {
                continue;
            }
            let len = content_len(msg);
            let was_read = is_read(msg);
            let name = msg.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
            let note = cleared_tool_note(name, existing);
            if let Some(obj) = msg.as_object_mut() {
                obj.insert("content".to_string(), Value::String(note.clone()));
                total = total.saturating_sub(len) + note.len();
                pruned_read |= was_read;
            }
        }
    }
    pruned_read
}

/// Drop executed tool-call argument bodies so later loops do not re-pay for them.
pub fn compact_old_tool_call_args(api_messages: &mut [Value]) {
    let mut starts: Vec<usize> = Vec::new();
    for (i, msg) in api_messages.iter().enumerate() {
        if msg.get("role").and_then(|r| r.as_str()) == Some("assistant")
            && msg.get("tool_calls").is_some()
        {
            starts.push(i);
        }
    }
    if starts.len() <= TOOL_CALL_ARG_KEEP_ROUNDS {
        return;
    }
    let keep_from = starts[starts.len() - TOOL_CALL_ARG_KEEP_ROUNDS];
    for msg in api_messages.iter_mut().take(keep_from) {
        let Some(calls) = msg
            .get_mut("tool_calls")
            .and_then(|v| v.as_array_mut())
        else {
            continue;
        };
        for call in calls {
            let Some(fn_obj) = call.get_mut("function").and_then(|v| v.as_object_mut()) else {
                continue;
            };
            let name = fn_obj
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let Some(args) = fn_obj.get("arguments").and_then(|v| v.as_str()) else {
                continue;
            };
            if args.len() <= TOOL_CALL_ARG_KEEP_CHARS {
                continue;
            }
            fn_obj.insert(
                "arguments".to_string(),
                Value::String(compacted_tool_args(&name, args)),
            );
        }
    }
}

fn compacted_tool_args(name: &str, args: &str) -> String {
    let path = serde_json::from_str::<Value>(args)
        .ok()
        .and_then(|v| {
            v.get("path")
                .and_then(|p| p.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_default();
    if path.is_empty() {
        format!("{{\"_omitted\":true,\"tool\":\"{name}\",\"_chars\":{}}}", args.len())
    } else {
        format!(
            "{{\"path\":{},\"_omitted\":true,\"_chars\":{}}}",
            serde_json::to_string(&path).unwrap_or_else(|_| "\"\"".into()),
            args.len()
        )
    }
}

fn protected_tool_round_index(api_messages: &[Value]) -> usize {
    let mut tool_round_starts: Vec<usize> = Vec::new();
    for (i, msg) in api_messages.iter().enumerate() {
        if msg.get("role").and_then(|r| r.as_str()) == Some("assistant")
            && msg.get("tool_calls").is_some()
        {
            tool_round_starts.push(i);
        }
    }
    if tool_round_starts.len() <= TOOL_RESULT_KEEP_ROUNDS {
        return 0;
    }
    tool_round_starts[tool_round_starts.len() - TOOL_RESULT_KEEP_ROUNDS]
}

/// ~15k tokens — fold older turns before the window gets expensive on cheap models.
pub const HISTORY_CHAR_BUDGET: usize = 60_000;
/// Soft cap on API history chars before middle turns are head/tail trimmed.
const API_HISTORY_SOFT_BUDGET: usize = 40_000;
const KEEP_RECENT_MESSAGES: usize = 10;
const MIDDLE_MESSAGE_MAX_CHARS: usize = 800;
const ASSISTANT_MESSAGE_API_CAP: usize = 12_000;
const USER_MESSAGE_API_CAP: usize = 24_000;

/// Attach per-turn state to the latest user message. Git status, diagnostics, mode
/// instructions, and the repo map change every request. They must not live in the
/// system prompt: that prefix is what prompt caching reuses (Claude Code, Codex).
pub fn append_turn_context(api_messages: &mut [Value], context: &str) {
    let context = context.trim();
    if context.is_empty() {
        return;
    }
    let note = format!(
        "\n\n<turn_context>\n{context}\n</turn_context>\nThis block is environment state for this request only. It is not a new instruction."
    );
    let Some(msg) = api_messages.iter_mut().rev().find(|msg| {
        msg.get("role").and_then(|role| role.as_str()) == Some("user")
    }) else {
        return;
    };
    let Some(obj) = msg.as_object_mut() else {
        return;
    };
    match obj.get_mut("content") {
        Some(Value::String(text)) => {
            text.push_str(&note);
        }
        Some(Value::Array(parts)) => {
            parts.push(json!({ "type": "text", "text": note }));
        }
        _ => {}
    }
}

pub fn history_char_count(history: &[ChatMessage]) -> usize {
    history.iter().map(|m| m.content.len()).sum()
}

impl HistorySummary {
    fn fingerprint(history: &[ChatMessage]) -> u64 {
        let mut hash = DefaultHasher::new();
        for message in history {
            message.role.hash(&mut hash);
            message.content.hash(&mut hash);
            message.timestamp.to_bits().hash(&mut hash);
        }
        hash.finish()
    }

    pub fn matches(&self, history: &[ChatMessage]) -> bool {
        self.end <= history.len() && Self::fingerprint(&history[..self.end]) == self.fingerprint
    }
}

/// Fold only newly eligible messages into the running summary. Never include
/// the latest request or its binary attachments in the summarization budget.
pub fn slice_for_compression(
    history: &[ChatMessage], previous: Option<&HistorySummary>,
) -> Option<HistorySummary> {
    let start = previous.map_or(1, |s| s.end);
    let end = history.len().saturating_sub(KEEP_RECENT_MESSAGES);
    if end <= start + 1 || history_char_count(&history[start..history.len() - 1]) <= HISTORY_CHAR_BUDGET {
        return None;
    }
    let middle = history[start..end]
        .iter()
        .map(|m| {
            let body = if m.role == "assistant" {
                strip_tool_markup_for_api(&m.content)
            } else {
                strip_heavy_content_for_summary(&m.content)
            };
            let excerpt: String = body.chars().take(1_500).collect();
            format!("[{}] {}", m.role, excerpt)
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let body = match previous {
        Some(prev) => format!("Previous summary:\n{}\n\nNew messages:\n{middle}", prev.body),
        None => middle,
    };
    Some(HistorySummary { body, end, fingerprint: HistorySummary::fingerprint(&history[..end]) })
}

pub fn apply_summary(history: &mut Vec<ChatMessage>, summary: &HistorySummary) {
    history.splice(1..summary.end, [ChatMessage {
        role: "user".to_string(),
        content: format!(
            "<chat_summary>\nEarlier conversation summary (for context):\n{}\n</chat_summary>",
            summary.body.trim()
        ),
        timestamp: now_f64(),
        stats: None,
        model: None,
        feedback: None,
        hidden: false,
    }]);
}

fn trim_middle_history(history: &[ChatMessage], soft_budget: usize) -> Vec<ChatMessage> {
    let total: usize = history.iter().map(|m| m.content.len()).sum();
    if total <= soft_budget || history.len() <= KEEP_RECENT_MESSAGES + 2 {
        return history.to_vec();
    }

    let protect_tail = KEEP_RECENT_MESSAGES.min(history.len());
    let protect_head = 1usize;
    let trim_end = history.len().saturating_sub(protect_tail);

    history
        .iter()
        .enumerate()
        .map(|(i, msg)| {
            if i < protect_head || i >= trim_end || (i == 1 && msg.content.starts_with("<chat_summary>")) {
                return msg.clone();
            }
            if msg.content.chars().count() <= MIDDLE_MESSAGE_MAX_CHARS {
                return msg.clone();
            }
            ChatMessage {
                content: truncate_with_ellipsis(&msg.content, MIDDLE_MESSAGE_MAX_CHARS),
                ..msg.clone()
            }
        })
        .collect()
}

fn truncate_with_ellipsis(text: &str, max_chars: usize) -> String {
    let char_count = text.chars().count();
    if char_count <= max_chars {
        return text.to_string();
    }
    let head = max_chars * 2 / 3;
    let tail = max_chars.saturating_sub(head).max(80);
    let head_s: String = text.chars().take(head).collect();
    let tail_s: String = text.chars().skip(char_count.saturating_sub(tail)).collect();
    let omitted = char_count.saturating_sub(head + tail);
    format!("{head_s}\n\n[... {omitted} chars omitted ...]\n\n{tail_s}")
}

pub(crate) fn strip_heavy_content_for_summary(content: &str) -> String {
    static IMAGE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?s)<attached_image[^>]*>.*?</attached_image>"#).unwrap());
    IMAGE_RE
        .replace_all(content, "[attached image omitted from summary]")
        .to_string()
}

fn now_f64() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::model_router::{MODEL_FAST, MODEL_FAST_VISION};

    #[test]
    fn running_summary_only_folds_new_turns_and_invalidates_on_history_changes() {
        let mut history: Vec<_> = (0..18)
            .map(|i| msg("user", &format!("message-{i} {}", "z".repeat(4400))))
            .collect();
        let mut summary = slice_for_compression(&history, None).unwrap();
        assert_eq!(summary.end, 8);
        assert!(summary.body.contains("message-7 "));
        summary.body = "first decisions".into();
        history.push(msg("user", "continue"));
        assert!(summary.matches(&history));
        assert!(slice_for_compression(&history, Some(&summary)).is_none());
        let mut request = history.clone();
        apply_summary(&mut request, &summary);
        assert!(request[1].content.contains("first decisions"));
        assert!(request[2].content.starts_with("message-8 "));
        assert_eq!(request.last().unwrap().content, "continue");
        history.extend((0..10).map(|_| msg("user", &"n".repeat(4000))));
        let next = slice_for_compression(&history, Some(&summary)).unwrap();
        assert!(next.body.contains("first decisions"));
        assert!(next.body.contains("message-8 "));
        assert!(!next.body.contains("message-7 "));
        history[3].content = "edited".into();
        assert!(!summary.matches(&history));
        assert!(!next.matches(&history));
    }

    #[test]
    fn history_trimming_preserves_current_pixels_and_omits_previous_images() {
        let pixels = format!("<attached_image>data:image/png;base64,{}</attached_image>", "x".repeat(90_000));
        let messages = vec![msg("user", &pixels), msg("user", &format!("{pixels}Check the layout"))];
        let api = build_api_history(&messages);
        assert!(!api[0].content.contains("base64"));
        assert!(api[1].content.contains("Check the layout"));
        assert_eq!(super::super::caption::content_data_urls(&api[1].content).len(), 1);
        let request = build_messages_json("sys", &api, MODEL_FAST_VISION);
        assert_eq!(request[2]["content"][1]["type"], "image_url");
    }

    #[test]
    fn trim_middle_history_preserves_recent_turns() {
        let history: Vec<ChatMessage> = (0..20)
            .map(|i| ChatMessage {
                role: if i % 2 == 0 { "user" } else { "assistant" }.to_string(),
                content: "x".repeat(10_000),
                timestamp: 0.0,
                stats: None,
                model: None,
                feedback: None,
                hidden: false,
            })
            .collect();
        let trimmed = trim_middle_history(&history, 50_000);
        assert_eq!(trimmed.len(), history.len());
        assert_eq!(trimmed.last().unwrap().content.len(), 10_000);
        assert!(trimmed[5].content.contains("chars omitted"));
    }

    #[test]
    fn a_huge_recent_reply_is_not_sent_back() {
        let dump = format!(
            "<web_result query=\"restaurants\">{}</web_result>\nThere's nothing left to do.",
            "x".repeat(80_000)
        );
        let history = vec![
            ChatMessage {
                role: "user".into(),
                content: "find a place".into(),
                timestamp: 0.0,
                stats: None,
                model: None,
                feedback: None,
                hidden: false,
            },
            ChatMessage {
                role: "assistant".into(),
                content: dump,
                timestamp: 0.0,
                stats: None,
                model: None,
                feedback: None,
                hidden: false,
            },
        ];
        let api = build_api_history(&history);
        assert!(api[1].content.len() < 13_000);
        assert!(!api[1].content.contains("web_result"));
        let saved = compact_talk_history(&history[1].content);
        assert!(!saved.to_lowercase().contains("nothing left to do"));
        assert!(saved.len() < 1_000);
    }

    #[test]
    fn truncate_with_ellipsis_keeps_head_and_tail() {
        let text = (0..100).map(|i| format!("line{i} ")).collect::<String>();
        let out = truncate_with_ellipsis(&text, 40);
        assert!(out.contains("chars omitted"));
        assert!(out.starts_with("line0"));
    }

    fn msg(role: &str, content: &str) -> ChatMessage {
        ChatMessage {
            role: role.to_string(),
            content: content.to_string(),
            timestamp: 0.0,
            stats: None,
            model: None,
            feedback: None,
            hidden: false,
        }
    }

    #[test]
    fn build_messages_strips_images_for_text_only_model() {
        let history = vec![msg(
            "user",
            "look <attached_image name=\"a.png\">data:image/png;base64,aaa</attached_image>",
        )];
        let out = build_messages_json("sys", &history, MODEL_FAST);
        assert_eq!(out.len(), 2);
        let content = out[1].get("content").and_then(|c| c.as_str()).unwrap();
        assert!(content.contains("cannot view images") || content.contains("omitted"));
        assert!(!content.contains("data:image"));
        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("image_url"));
    }

    #[test]
    fn build_messages_emits_image_url_for_vision_model() {
        let history = vec![msg(
            "user",
            "look <attached_image name=\"a.png\">data:image/png;base64,aaa</attached_image>",
        )];
        let out = build_messages_json("sys", &history, MODEL_FAST_VISION);
        let content = out[1].get("content").unwrap();
        assert!(content.is_array());
        let parts = content.as_array().unwrap();
        assert!(parts
            .iter()
            .any(|p| p.get("type").and_then(|t| t.as_str()) == Some("image_url")));
        assert!(parts.iter().any(|p| {
            p.pointer("/image_url/url")
                .and_then(|u| u.as_str())
                .is_some_and(|u| u.starts_with("data:image/png"))
        }));
    }

    #[test]
    fn build_messages_omits_older_user_images() {
        let history = vec![
            msg(
                "user",
                "first <attached_image name=\"a.png\">data:image/png;base64,aaa</attached_image>",
            ),
            msg("assistant", "ok"),
            msg(
                "user",
                "second <attached_image name=\"b.png\">data:image/png;base64,bbb</attached_image>",
            ),
        ];
        let out = build_messages_json("sys", &history, MODEL_FAST_VISION);
        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("aaa"));
        assert!(serialized.contains("bbb"));
        assert!(serialized.contains("earlier image omitted"));
    }

    #[test]
    fn build_messages_ignores_assistant_image_tags_as_multipart() {
        let history = vec![msg(
            "assistant",
            "done <attached_image name=\"a.png\">data:image/png;base64,aaa</attached_image>",
        )];
        let out = build_messages_json("sys", &history, MODEL_FAST_VISION);
        let content = out[1].get("content").and_then(|c| c.as_str()).unwrap();
        assert!(content.contains("<attached_image"));
        let serialized = serde_json::to_string(&out).unwrap();
        assert!(!serialized.contains("\"type\":\"image_url\""));
    }

    #[test]
    fn desktop_screenshot_lead_is_not_a_page_capture() {
        let tag = "<attached_image name=\"screen.png\" type=\"image/png\">data:image/png;base64,abc</attached_image>";
        let lead = page_shot_lead(tag);
        assert!(lead.contains("desktop screenshot"));
        assert!(!lead.contains("screenshot_page"));
        assert!(is_page_shot_text(lead));
    }

    #[test]
    fn screenshot_followup_injects_user_image_for_vision() {
        let mut api = Vec::new();
        let tag = "<attached_image name=\"page.png\" type=\"image/png\">data:image/png;base64,abc</attached_image>";
        push_page_screenshot_followup(&mut api, tag, MODEL_FAST_VISION);
        assert_eq!(api.len(), 1);
        assert_eq!(api[0]["role"], "user");
        let parts = api[0]["content"].as_array().unwrap();
        assert!(parts.iter().any(|p| p["type"] == "image_url"));
        assert_eq!(
            parts.iter().find(|p| p["type"] == "image_url").unwrap()["image_url"]["url"],
            "data:image/png;base64,abc"
        );
    }

    #[test]
    fn screenshot_followup_text_only_when_model_rejects_images() {
        let mut api = Vec::new();
        let tag = "<attached_image name=\"page.png\" type=\"image/png\">data:image/png;base64,abc</attached_image>";
        push_page_screenshot_followup(&mut api, tag, MODEL_FAST);
        assert_eq!(api.len(), 1);
        assert_eq!(api[0]["role"], "user");
        let text = api[0]["content"].as_str().unwrap();
        assert!(text.contains("cannot see image"));
        assert!(!serde_json::to_string(&api).unwrap().contains("image_url"));
    }

    #[test]
    fn cleared_screenshot_does_not_ask_for_another_capture() {
        let mut api = vec![
            json!({"role":"assistant","tool_calls":[{"id":"1"}]}),
            json!({
                "role": "tool",
                "name": "screenshot_page",
                "content": "Captured http://localhost:5173/ ".repeat(40)
            }),
        ];
        for i in 0..8 {
            api.push(json!({"role":"assistant","tool_calls":[{"id": format!("a{i}")}]}));
            api.push(json!({
                "role": "tool",
                "name": "read_file",
                "content": "y".repeat(30_000)
            }));
        }
        clear_old_tool_results(&mut api);
        let shot = api[1]["content"].as_str().unwrap();
        assert!(shot.contains("Do not call screenshot_page again"));
        assert!(!shot.contains("re-call the tool"));
    }

    #[test]
    fn a_large_prompt_does_not_erase_the_first_tool_result() {
        let mut messages = vec![
            json!({"role":"user","content":"p".repeat(100_000)}),
            json!({"role":"assistant","tool_calls":[{"id":"1"}]}),
            json!({"role":"tool","name":"read_file","content":"source".repeat(2_000)}),
        ];
        assert!(!clear_old_tool_results(&mut messages));
        assert_eq!(messages[2]["content"], "source".repeat(2_000));
    }

    #[test]
    fn cleared_read_keeps_the_first_fact() {
        let mut api = vec![json!({"role":"user","content":"fix it"})];
        api.push(json!({"role":"assistant","tool_calls":[{"id":"1"}]}));
        api.push(json!({
            "role": "tool",
            "name": "grep",
            "content": format!("found the handler in src/login.ts\n{}", "y".repeat(20_000))
        }));
        for i in 0..8 {
            api.push(json!({"role":"assistant","tool_calls":[{"id": format!("a{i}")}]}));
            api.push(json!({
                "role": "tool",
                "name": "read_file",
                "content": "z".repeat(30_000)
            }));
        }
        clear_old_tool_results(&mut api);
        let note = api[2]["content"].as_str().unwrap();
        assert!(note.contains("Already known: found the handler in src/login.ts"));
        assert!(note.contains("Do not call grep again"));
    }

    #[test]
    fn compact_old_tool_call_args_drops_create_file_bodies() {
        let big = "x".repeat(4_000);
        let mut api = vec![
            json!({
                "role": "assistant",
                "tool_calls": [{
                    "id": "1",
                    "function": {
                        "name": "create_file",
                        "arguments": format!("{{\"path\":\"index.html\",\"content\":\"{big}\"}}")
                    }
                }]
            }),
            json!({"role":"tool","name":"create_file","content":"Created file index.html"}),
            json!({
                "role": "assistant",
                "tool_calls": [{
                    "id": "2",
                    "function": {"name": "read_lints", "arguments": "{\"paths\":[\"index.html\"]}"}
                }]
            }),
            json!({"role":"tool","name":"read_lints","content":"ok"}),
            json!({
                "role": "assistant",
                "tool_calls": [{
                    "id": "3",
                    "function": {"name": "read_lints", "arguments": "{\"paths\":[\"index.html\"]}"}
                }]
            }),
            json!({"role":"tool","name":"read_lints","content":"ok"}),
        ];
        compact_old_tool_call_args(&mut api);
        let args = api[0]["tool_calls"][0]["function"]["arguments"]
            .as_str()
            .unwrap();
        assert!(args.contains("_omitted"));
        assert!(args.contains("index.html"));
        assert!(!args.contains(&big));
        let recent = api[4]["tool_calls"][0]["function"]["arguments"]
            .as_str()
            .unwrap();
        assert!(!recent.contains("_omitted"));
    }
}
