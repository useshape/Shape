/// SSE streaming for chat completions through the Shape website proxy.
/// Reasoning deltas are shown in the UI as `<think>` blocks and attached to the
/// assistant message so the next request in the same turn can continue from them.

use futures::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Instant;
use tauri::Emitter;
use tauri::Manager;

use crate::core::error::AppError;
use super::logging;
use super::tool_call_leak_parser::{LeakedToolCallParser, ParsedLeakCall};

const STREAM_RESPONSE_HEADERS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

#[derive(Debug)]
enum StreamRequestError {
    Cancelled,
    TimedOut,
    Network(reqwest::Error),
}

async fn send_until_response_headers(
    request: reqwest::RequestBuilder,
    token: &tokio_util::sync::CancellationToken,
    timeout: std::time::Duration,
) -> Result<reqwest::Response, StreamRequestError> {
    tokio::select! {
        biased;
        _ = token.cancelled() => Err(StreamRequestError::Cancelled),
        result = tokio::time::timeout(timeout, request.send()) => match result {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(error)) => Err(StreamRequestError::Network(error)),
            Err(_) => Err(StreamRequestError::TimedOut),
        }
    }
}

pub fn completions_url() -> String {
    let base = crate::core::website_url::shape_website_base();
    format!("{}/api/ai/chat/completions", base)
}

/// Chat completions go through the Shape website proxy.
#[derive(Debug, Clone)]
pub enum LlmProvider {
    Shape,
    OpenRouter,
}

impl LlmProvider {
    pub fn api_key<'a>(&'a self, shape_token: &'a str) -> &'a str {
        match self {
            Self::Shape | Self::OpenRouter => shape_token,
        }
    }

    pub fn completions_url(&self) -> String {
        match self {
            Self::Shape => completions_url(),
            Self::OpenRouter => "https://openrouter.ai/api/v1/chat/completions".to_string(),
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Shape => "Shape",
            Self::OpenRouter => "OpenRouter",
        }
    }
}

fn llm_http_error(provider: &LlmProvider, model: &str, status: reqwest::StatusCode, text: &str) -> String {
    let parsed: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let detail = api_error_message(&parsed, text);
    let detail = detail.trim();
    if detail.is_empty() {
        format!(
            "{} API error {} for model {}",
            provider.label(),
            status,
            model
        )
    } else {
        let clipped: String = detail.chars().take(400).collect();
        format!(
            "{} API error {} for model {}: {}",
            provider.label(),
            status,
            model,
            clipped
        )
    }
}

/// Map catalog / Auto model ids onto the provider's expected slug.
/// `model` should already be normalized (including Auto → fast/vision).
pub fn rewrite_model_for_provider(model: &str, provider: &LlmProvider) -> Result<String, AppError> {
    let m = crate::agent::model_router::normalize_model(model);
    match provider {
        // A legacy Auto id is the included fast model, same as a direct catalog send.
        LlmProvider::Shape => {
            if crate::agent::model_router::is_auto_selection(model) {
                return Ok(crate::agent::model_router::proxy_model_id(model));
            }
            Ok(m)
        }
        LlmProvider::OpenRouter => {
            if crate::agent::model_router::is_auto_selection(model) {
                return Ok(crate::agent::model_router::MODEL_FAST.to_string());
            }
            Ok(m)
        }
    }
}

/// Billing / usage metadata sent with every proxied LLM request.
#[derive(Debug, Clone)]
pub struct ProxyContext {
    pub feature: String,
    pub turn_id: Option<String>,
    pub conversation_id: Option<String>,
    pub request_id: Option<String>,
    pub project_path: Option<String>,
    /// Serialized JSON context composition for usage analytics.
    pub context_breakdown: Option<String>,
    /// User-selected reasoning effort: `low` | `high` | `ultra` | `max`.
    pub reasoning_effort: Option<String>,
    /// OpenRouter service tier (`priority` / `fast`) — speed, not reasoning depth.
    pub service_tier: Option<String>,
    pub provider: LlmProvider,
}

impl Default for ProxyContext {
    fn default() -> Self {
        Self::new("chat")
    }
}

impl ProxyContext {
    pub fn new(feature: &str) -> Self {
        Self {
            feature: feature.to_string(),
            turn_id: None,
            conversation_id: None,
            request_id: Some(uuid::Uuid::new_v4().to_string()),
            project_path: None,
            context_breakdown: None,
            reasoning_effort: None,
            service_tier: None,
            provider: LlmProvider::Shape,
        }
    }

    pub fn with_provider(mut self, provider: LlmProvider) -> Self {
        self.provider = provider;
        self
    }

    pub fn with_feature(mut self, feature: &str) -> Self {
        self.feature = feature.to_string();
        self
    }

    pub fn with_turn(mut self, turn_id: Option<String>, conversation_id: Option<String>) -> Self {
        self.turn_id = turn_id;
        self.conversation_id = conversation_id;
        self
    }

    pub fn with_project_path(mut self, project_path: Option<String>) -> Self {
        self.project_path = project_path;
        self
    }

    pub fn with_context_breakdown(mut self, breakdown: Option<Value>) -> Self {
        self.context_breakdown = breakdown.map(|v| v.to_string());
        self
    }

    pub fn with_reasoning_effort(mut self, effort: Option<String>) -> Self {
        self.reasoning_effort = effort;
        self
    }

    pub fn with_service_tier(mut self, tier: Option<String>) -> Self {
        self.service_tier = tier;
        self
    }

    pub fn fresh_request(mut self) -> Self {
        self.request_id = Some(uuid::Uuid::new_v4().to_string());
        self
    }

    pub fn refresh_request_id(&mut self) {
        self.request_id = Some(uuid::Uuid::new_v4().to_string());
    }
}

pub(crate) fn emit_chat_status(app_handle: &tauri::AppHandle, payload: serde_json::Value) {
    let conv_id = payload
        .get("conversationId")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if let Some(label) = payload
        .get("label")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        if let Some(agent_state) = app_handle.try_state::<crate::agent::models::AgentState>() {
            agent_state.set_in_flight_activity_label_for(conv_id.as_deref(), Some(label));
        }
    } else if payload.get("phase").and_then(|v| v.as_str()) == Some("model")
        && payload.get("label").is_none()
    {
        if let Some(agent_state) = app_handle.try_state::<crate::agent::models::AgentState>() {
            agent_state.set_in_flight_activity_label_for(conv_id.as_deref(), None);
        }
    }
    let _ = app_handle.emit("chat_status", payload);
}

pub(crate) fn emit_stream_token(
    app_handle: &tauri::AppHandle,
    proxy_ctx: &ProxyContext,
    chunk: impl Into<String>,
) {
    let chunk = crate::agent::tools::browse::strip_data_urls(&chunk.into());
    if chunk.is_empty() {
        return;
    }
    if let Some(agent_state) = app_handle.try_state::<crate::agent::models::AgentState>() {
        agent_state.append_in_flight(
            &chunk,
            None,
            proxy_ctx.project_path.as_deref(),
            proxy_ctx.conversation_id.as_deref(),
        );
    }
    let _ = app_handle.emit(
        "chat_token",
        json!({
            "chunk": chunk,
            "turnId": proxy_ctx.turn_id,
            "conversationId": proxy_ctx.conversation_id,
        }),
    );
}

/// Text the user should see. Thinking markup and a status line that only
/// introduces a tool call are not a message.
pub(crate) fn visible_reply(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("<think>") {
        out.push_str(&rest[..start]);
        rest = &rest[start + "<think>".len()..];
        if let Some(end) = rest.find("</think>") {
            rest = &rest[end + "</think>".len()..];
        } else {
            rest = "";
        }
    }
    out.push_str(rest);
    let reply = out.trim();
    reply
        .strip_prefix("<result>")
        .and_then(|body| body.strip_suffix("</result>"))
        .unwrap_or(reply)
        .trim()
        .to_string()
}

/// Show the reply and prose that refers to a helper, including beside a tool call.
pub(crate) fn chat_text_for_response(content: &str, has_tools: bool) -> String {
    let reply = visible_reply(content);
    if has_helper_link(&reply) && (!has_tools || (reply.chars().count() <= 480 && !reply.contains(['<', '\r', '\n']))) {
        return reply;
    }
    if has_tools || reply.is_empty() || is_status_narration(&reply) {
        String::new()
    } else {
        reply
    }
}

pub(crate) fn has_helper_link(text: &str) -> bool {
    static LINK: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\[[^\[\]\r\n]+\]\(agent:thread-[a-zA-Z0-9_-]{1,93}\)").expect("agent link pattern")
    });
    LINK.is_match(text)
}

/// A short, user-facing progress update that precedes a tool call.
pub(crate) fn status_narration(text: &str) -> Option<String> {
    let reply = visible_reply(text);
    let reply = reply.trim();
    if reply.is_empty() {
        return None;
    }
    let mut lines = reply.lines().map(str::trim).filter(|line| !line.is_empty());
    let line = lines.next()?;
    if line.chars().count() > 120 {
        return None;
    }
    // A finished answer can start with a short sentence. Only treat extra
    // lines as a status when the whole reply is still a brief progress note.
    if lines.next().is_some() && reply.chars().count() > 160 {
        return None;
    }
    let cleaned = plain_overview(line, 16, 80);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub(crate) fn tool_status_label(name: &str) -> &'static str {
    match name {
        "read_file" => "Reading a file",
        "edit_file" | "apply_patch" | "create_file" => "Editing a file",
        "grep" | "search_files" | "search_codebase" => "Searching the project",
        "list_dir" => "Listing files",
        "run_terminal" => "Running a command",
        "update_todos" => "Updating tasks",
        "report_progress" => "Updating progress",
        "check_done" => "Checking the work",
        "read_lints" => "Checking lints",
        "web_search" | "visit_url" | "browse" => "Looking that up",
        _ => "Working",
    }
}

fn unwrap_markdown_links(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some(rel_close) = chars[i + 1..].iter().position(|&c| c == ']') {
                let close = i + 1 + rel_close;
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(rel_end) = chars[close + 2..].iter().position(|&c| c == ')') {
                        out.extend(chars[i + 1..close].iter());
                        i = close + 2 + rel_end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Plain overview for tool and status lines: no links, brackets, or dashes.
pub(crate) fn plain_overview(line: &str, max_words: usize, max_chars: usize) -> String {
    let unwrapped = unwrap_markdown_links(line);
    let mut cleaned = String::new();
    for c in unwrapped.chars() {
        match c {
            '—' | '–' => cleaned.push(' '),
            '[' | ']' => {}
            _ => cleaned.push(c),
        }
    }
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    let mut clipped = String::new();
    for word in words.iter().take(max_words) {
        if !clipped.is_empty() {
            clipped.push(' ');
        }
        clipped.push_str(word);
        if clipped.chars().count() >= max_chars {
            break;
        }
    }
    if clipped.chars().count() > max_chars {
        clipped = clipped.chars().take(max_chars).collect::<String>().trim_end().to_string();
    }
    let source = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if clipped.chars().count() < source.chars().count() {
        clipped = clipped.trim_end_matches(['.', ',', ';', ':']).to_string();
        clipped.push('…');
    }
    clipped
}

pub(crate) fn clip_status_line(line: &str) -> String {
    plain_overview(line, 10, 64)
}

pub(crate) fn clip_progress_line(line: &str) -> String {
    plain_overview(line, 16, 100)
}

fn emit_live_status(app_handle: &tauri::AppHandle, proxy_ctx: &ProxyContext, content: &str) {
    let Some(status_text) = status_narration(content) else {
        return;
    };
    emit_chat_status(
        app_handle,
        json!({
            "phase": "tool",
            "statusText": status_text,
            "conversationId": proxy_ctx.conversation_id,
        }),
    );
}

/// A short "Let me check…" line is the model talking about the next tool.
/// It is not the answer.
pub(crate) fn is_status_narration(text: &str) -> bool {
    let t = text.trim().to_ascii_lowercase();
    if t.starts_with("let me know") {
        return false;
    }
    let lines = t.lines().count();
    if lines > 4 || t.chars().count() > 320 {
        return false;
    }
    t.starts_with("let me")
        || t.starts_with("now let me")
        || t.starts_with("now i'll")
        || t.starts_with("now i will")
        || t.starts_with("i'll check")
        || t.starts_with("i'll look")
        || t.starts_with("i'll read")
        || t.starts_with("i'll search")
        || t.starts_with("i'll also")
        || t.starts_with("i will check")
        || t.starts_with("i will look")
        || t.starts_with("let's check")
        || t.starts_with("let's look")
        || t.starts_with("let's read")
        || t.starts_with("next,")
        || t.starts_with("next i")
        || t.starts_with("checking ")
        || t.starts_with("looking ")
}

pub(crate) fn shape_proxy_request(
    client: &Client,
    api_key: &str,
    ctx: &ProxyContext,
) -> reqwest::RequestBuilder {
    let bearer = ctx.provider.api_key(api_key);
    let mut builder = client
        .post(ctx.provider.completions_url())
        .header("Authorization", format!("Bearer {}", bearer))
        .header("Content-Type", "application/json");

    if matches!(ctx.provider, LlmProvider::OpenRouter) {
        builder = builder
            .header("HTTP-Referer", "https://shape.ai")
            .header("X-Title", "Shape Code");
    }

    if matches!(ctx.provider, LlmProvider::Shape) {
        builder = builder
            .header("X-Shape-Feature", &ctx.feature)
            .header(
                "X-Shape-Client-Version",
                crate::core::build_attestation::client_version(),
            );
        if let Some(turn_id) = &ctx.turn_id {
            builder = builder.header("X-Shape-Turn-Id", turn_id);
        }
        if let Some(conv_id) = &ctx.conversation_id {
            builder = builder.header("X-Shape-Conversation-Id", conv_id);
        }
        if let Some(request_id) = &ctx.request_id {
            builder = builder.header("X-Shape-Request-Id", request_id);
        }
        if let Some(breakdown) = &ctx.context_breakdown {
            if breakdown.len() < 8_000 {
                builder = builder.header("X-Shape-Context-Breakdown", breakdown);
            }
        }
        let device_id = crate::commands::device_id::get_device_id()
            .ok()
            .filter(|id| !id.is_empty())
            .unwrap_or_default();
        if !device_id.is_empty() {
            builder = builder.header("X-Shape-Device-Id", &device_id);
        }
        if let Some(attestation) =
            crate::core::build_attestation::build_attestation_header(&device_id)
        {
            builder = builder.header("X-Shape-Build-Attestation", attestation);
        }
    }
    builder
}

fn content_delta_piece(accumulated: &str, delta_text: &str) -> String {
    if delta_text.is_empty() {
        return String::new();
    }
    if accumulated.is_empty() {
        return delta_text.to_string();
    }
    if let Some(suffix) = delta_text.strip_prefix(accumulated) {
        return suffix.to_string();
    }
    delta_text.to_string()
}

/// A single tool call accumulated from streamed deltas.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// Raw JSON-encoded argument string emitted by the model.
    pub arguments: String,
}

/// Outcome of one streamed assistant turn.
#[derive(Debug, Clone)]
pub struct StreamOutcome {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
    /// Finish reason from the provider (`stop`, `tool_calls`, `error`, …).
    pub finish_reason: Option<String>,
    #[allow(dead_code)]
    pub token_count: usize,
    pub input_tokens: usize,
    pub output_tokens: usize,
    /// Tokens served from the provider prompt cache, when the response reports them.
    pub cached_tokens: usize,
    /// True when any reasoning/thinking tokens were streamed this completion.
    pub had_reasoning: bool,
    /// Accumulated reasoning text (OpenRouter `reasoning` / `reasoning_content`).
    /// Replayed on the next in-turn request so models keep plan continuity.
    pub reasoning: Option<String>,
    /// Structured reasoning blocks when the provider emits them. Not echoed into
    /// later API requests — a 12k-token dump replayed as `reasoning` ballooned
    /// every subsequent loop.
    #[allow(dead_code)]
    pub reasoning_details: Option<Value>,
    /// True when reply text was already sent to the chat while the model streamed.
    pub reply_streamed: bool,
}

/// Stream a chat completion from OpenRouter with native tool calling.
///
/// Emits `chat_token` events to the UI for both regular content and `<think>` blocks
/// (the latter wraps streamed reasoning tokens). Returns the accumulated content,
/// any structured tool calls, and the finish reason.
pub async fn stream_chat(
    client: &Client,
    api_key: &str,
    messages: &[Value],
    tools: &[Value],
    app_handle: &tauri::AppHandle,
    token: tokio_util::sync::CancellationToken,
    model: &str,
    proxy_ctx: &ProxyContext,
) -> Result<StreamOutcome, AppError> {
    logging::info(
        "stream",
        &format!(
            "Starting stream: provider={}, url={}, model={}, messages={}, tools={}",
            proxy_ctx.provider.label(),
            proxy_ctx.provider.completions_url(),
            model,
            messages.len(),
            tools.len()
        ),
    );

    let max_tokens = get_model_max_tokens(model);
    logging::debug("stream", &format!("Using max_tokens={} for model={}", max_tokens, model));

    let model = rewrite_model_for_provider(model, &proxy_ctx.provider)?;

    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "stream_options": { "include_usage": true },
        "max_tokens": max_tokens,
    });

    // Sticky routing + prompt caching: pinning the provider per conversation lets
    // OpenRouter reuse the cached prompt prefix across the many round-trips of a
    // single agent turn (system prompt + tool schemas + earlier messages), which is
    // the bulk of the input-token cost.
    {
        if let Some(session) = proxy_ctx
            .conversation_id
            .as_ref()
            .or(proxy_ctx.turn_id.as_ref())
        {
            body["session_id"] = json!(session);
        }
        // Anthropic requires an explicit cache marker; OpenRouter's top-level
        // `cache_control` enables automatic breakpoint placement for multi-turn chats.
        if model.starts_with("anthropic/") {
            body["cache_control"] = json!({ "type": "ephemeral" });
        }

        // OpenRouter leaves Gemini thinking off unless requested. Without this, Flash
        // dumps plans into normal `content` instead of the reasoning channel (think UI).
        if let Some(reasoning) =
            reasoning_config_for_model(&model, proxy_ctx.reasoning_effort.as_deref())
        {
            body["reasoning"] = reasoning;
        }

        // Fast mode = OpenRouter priority / service_tier — independent of reasoning effort.
        if let Some(tier) = proxy_ctx.service_tier.as_deref() {
            let t = tier.trim().to_ascii_lowercase();
            if t == "priority" || t == "fast" || t == "flex" {
                body["service_tier"] = json!(if t == "fast" { "priority" } else { t.as_str() });
            }
        }
    }

    if !tools.is_empty() {
        body["tools"] = json!(tools);
        body["tool_choice"] = json!("auto");
        // Ask for a batch of independent calls in one round-trip. Serial calls
        // made the agent burn one full prompt think/check cycle per tool.
        body["parallel_tool_calls"] = json!(true);
        // The turn loop executes every returned call before the next request.
    }

    if crate::core::ram_debug::enabled() {
        let body_bytes = serde_json::to_vec(&body).map(|b| b.len()).unwrap_or(0);
        crate::core::ram_debug::snapshot(
            "stream_request",
            &format!(
                "model={model} body_bytes={body_bytes} body_mb={:.2} tools={} {}",
                body_bytes as f64 / (1024.0 * 1024.0),
                tools.len(),
                crate::core::ram_debug::digest_messages(messages)
            ),
        );
    }

    let mut retry_strategy = backoff::ExponentialBackoff::default();
    retry_strategy.max_elapsed_time = Some(std::time::Duration::from_secs(30));

    let resp = backoff::future::retry(retry_strategy, || async {
        if token.is_cancelled() {
            return Err(backoff::Error::Permanent(AppError::Message(
                "Cancelled".to_string(),
            )));
        }
        match send_until_response_headers(
            shape_proxy_request(client, api_key, proxy_ctx)
                .header("HTTP-Referer", "https://shape-ide.local")
                .json(&body),
            &token,
            STREAM_RESPONSE_HEADERS_TIMEOUT,
        )
        .await
        {
            Ok(response) => Ok(response),
            Err(StreamRequestError::Cancelled) => Err(backoff::Error::Permanent(
                AppError::Message("Cancelled".to_string()),
            )),
            Err(StreamRequestError::Network(error)) => {
                logging::warn("stream", &format!("Request failed (will retry): {error}"));
                Err(backoff::Error::transient(AppError::Network(error)))
            }
            Err(StreamRequestError::TimedOut) => {
                logging::warn(
                    "stream",
                    &format!(
                        "No response headers within {} seconds (will retry)",
                        STREAM_RESPONSE_HEADERS_TIMEOUT.as_secs()
                    ),
                );
                Err(backoff::Error::transient(AppError::Message(format!(
                    "Timed out waiting for model response headers after {} seconds.",
                    STREAM_RESPONSE_HEADERS_TIMEOUT.as_secs()
                ))))
            }
        }
    })
    .await;
    let resp = match resp {
        Ok(response) => response,
        Err(AppError::Message(msg)) if msg == "Cancelled" || token.is_cancelled() => {
            return Ok(StreamOutcome {
                content: String::new(),
                tool_calls: Vec::new(),
                finish_reason: None,
                token_count: 0,
                input_tokens: 0,
                output_tokens: 0,
                cached_tokens: 0,
                had_reasoning: false,
                reasoning: None,
                reasoning_details: None,
                reply_streamed: false,
            });
        }
        Err(err) => return Err(err),
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        logging::error(
            "stream",
            &format!(
                "API error {}: {}",
                status,
                &text[..text.floor_char_boundary(500)]
            ),
        );

        // Capability detection: some models on OpenRouter don't support function calling.
        // The provider responds 400 with a body that mentions "tool" / "function" support.
        // Surface a clear user-facing error so they switch models rather than seeing a
        // raw JSON error blob.
        if status.as_u16() == 400 && !tools.is_empty() {
            let lower = text.to_lowercase();
            let mentions_tools = lower.contains("tool")
                || lower.contains("function")
                || lower.contains("does not support");
            if mentions_tools {
                return Err(AppError::Message(format!(
                    "The model '{}' does not support tool/function calling, which Shape requires. Switch to a tool-capable model such as `anthropic/claude-sonnet-4`, `openai/gpt-5`, or `google/gemini-2.5-pro` in the model picker, then try again.",
                    model
                )));
            }
        }

        return Err(AppError::Message(llm_http_error(
            &proxy_ctx.provider,
            &model,
            status,
            &text,
        )));
    }

    logging::debug("stream", "SSE stream connected");
    emit_chat_status(
        app_handle,
        serde_json::json!({ "phase": "model", "conversationId": proxy_ctx.conversation_id }),
    );

    let mut stream = resp.bytes_stream();
    let mut content = String::new();
    let mut buffer = String::new();
    let mut token_buffer = String::new();
    let mut last_emit = Instant::now();
    let mut token_count: usize = 0;
    let mut input_tokens: usize = 0;
    let mut cached_tokens: usize = 0;
    let mut output_tokens: usize = 0;
    let mut in_thinking = false;
    let mut had_reasoning = false;
    let mut reasoning_acc = String::new();
    let mut reasoning_details_acc: Vec<Value> = Vec::new();
    let mut finish_reason: Option<String> = None;
    // Stream reply text live. Only start deferring once tool-call deltas appear
    // (Gemini often narrates into `content` while tooling — that chatter stays out).
    // Previously we deferred whenever tools were *registered*, which meant every
    // agent turn buffered the final answer until SSE ended — text popped in at once.
    let mut defer_content_emit = false;
    let mut reply_streamed = false;

    // Tool calls are streamed as deltas keyed by `index`. We accumulate by index.
    let mut tool_call_buf: Vec<ToolCallAccumulator> = Vec::new();
    let mut leak_parser = LeakedToolCallParser::new();
    let mut leaked_calls: Vec<ParsedLeakCall> = Vec::new();
    let mut announced_tool_name: Option<String> = None;

    while let Some(chunk_result) = {
        tokio::select! {
            biased;
            _ = token.cancelled() => {
                logging::info("stream", "Cancelled by user during stream");
                return Ok(StreamOutcome {
                    content,
                    tool_calls: Vec::new(),
                    finish_reason,
                    token_count,
                    input_tokens,
                    output_tokens,
                    cached_tokens,
                    had_reasoning,
                    reasoning: nonempty_string(reasoning_acc.clone()),
                    reasoning_details: nonempty_details(&reasoning_details_acc),
                    reply_streamed,
                });
            }
            next = stream.next() => next,
        }
    } {
            if token.is_cancelled() {
            logging::info("stream", "Cancelled by user during stream");
            if !defer_content_emit && !token_buffer.is_empty() {
                emit_stream_token(app_handle, proxy_ctx, token_buffer);
            }
            return Ok(StreamOutcome {
                content,
                tool_calls: Vec::new(),
                finish_reason,
                token_count,
                input_tokens,
                output_tokens,
                cached_tokens,
                had_reasoning,
                reasoning: nonempty_string(reasoning_acc.clone()),
                reasoning_details: nonempty_details(&reasoning_details_acc),
                reply_streamed,
            });
        }

        let chunk = match chunk_result {
            Ok(c) => c,
            Err(e) => {
                // Proxied SSE often closes the body right after `data: [DONE]`; reqwest may
                // surface that as a decode/read error even though the turn is complete.
                if finish_reason.is_some()
                    || !tool_call_buf.is_empty()
                    || !content.is_empty()
                    || token_count > 0
                {
                    logging::warn(
                        "stream",
                        &format!(
                            "Stream body closed after usable data (ignoring): {}",
                            e
                        ),
                    );
                    break;
                }
                return Err(AppError::Network(e));
            }
        };
        let text = String::from_utf8_lossy(&chunk);
        buffer.push_str(&text);

        while let Some(newline_pos) = buffer.find('\n') {
            if token.is_cancelled() {
                if !defer_content_emit && !token_buffer.is_empty() {
                    emit_stream_token(app_handle, proxy_ctx, token_buffer);
                }
                return Ok(StreamOutcome {
                    content,
                    tool_calls: finalize_tool_calls(tool_call_buf),
                    finish_reason,
                    token_count,
                    input_tokens,
                    output_tokens,
                    cached_tokens,
                    had_reasoning,
                    reasoning: nonempty_string(reasoning_acc.clone()),
                    reasoning_details: nonempty_details(&reasoning_details_acc),
                    reply_streamed,
                });
            }
            let line = buffer[..newline_pos].trim().to_string();
            buffer = buffer[newline_pos + 1..].to_string();

            if line.is_empty() || line.starts_with(':') {
                continue;
            }

            let Some(data) = line.strip_prefix("data: ") else { continue };
            if data.trim() == "[DONE]" {
                continue;
            }

            let parsed: Value = match serde_json::from_str(data) {
                Ok(v) => v,
                Err(_) => {
                    logging::warn(
                        "stream",
                        &format!("Failed to parse SSE data: {}", data.chars().take(200).collect::<String>()),
                    );
                    continue;
                }
            };

            if let Some(err) = parsed.get("error") {
                let err_msg = err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("Unknown streaming error");
                logging::error("stream", &format!("Stream error from API: {}", err_msg));
                // Reasoning-only chunks must not mask a hard provider error — otherwise
                // the turn falls through to a tool-less "synthesis" that invents answers.
                return Err(AppError::Message(format!("Model error: {}", err_msg)));
            }

            if let Some(usage) = parsed.get("usage") {
                if let Some(prompt) = usage.get("prompt_tokens").and_then(|v| v.as_u64()) {
                    input_tokens = prompt as usize;
                }
                if let Some(completion) = usage.get("completion_tokens").and_then(|v| v.as_u64()) {
                    output_tokens = completion as usize;
                }
                let cached = usage
                    .get("prompt_tokens_details")
                    .and_then(|d| d.get("cached_tokens"))
                    .and_then(|v| v.as_u64())
                    .or_else(|| usage.get("cache_read_input_tokens").and_then(|v| v.as_u64()))
                    .or_else(|| usage.get("cached_tokens").and_then(|v| v.as_u64()));
                if let Some(cached) = cached {
                    cached_tokens = cached as usize;
                }
            }

            let delta = match parsed.get("choices").and_then(|c| c.get(0)) {
                Some(choice) => &choice["delta"],
                None => continue,
            };

            if let Some(text) = delta["content"].as_str() {
                if !text.is_empty() {
                    if in_thinking {
                        let close = "</think>\n\n";
                        token_buffer.push_str(close);
                        in_thinking = false;
                    }
                    let piece = content_delta_piece(&content, text);
                    if !piece.is_empty() {
                        let (clean, mut parsed) = leak_parser.push(&piece);
                        leaked_calls.append(&mut parsed);
                        if !clean.is_empty() {
                            content.push_str(&clean);
                            token_count += 1;
                            // Reply text belongs in the chat. The bottom status line is
                            // only for a tool step, never a partial answer.
                            if defer_content_emit || !tool_call_buf.is_empty() {
                                emit_live_status(app_handle, proxy_ctx, &content);
                            } else {
                                token_buffer.push_str(&clean);
                                reply_streamed = true;
                            }
                        }
                    }
                }
            }

            let reasoning = delta["reasoning_content"]
                .as_str()
                .or_else(|| delta["reasoning"].as_str());
            if let Some(reasoning_text) = reasoning {
                if !reasoning_text.is_empty() {
                    had_reasoning = true;
                    reasoning_acc.push_str(reasoning_text);
                    if !in_thinking {
                        token_buffer.push_str("<think>");
                        in_thinking = true;
                    }
                    token_buffer.push_str(reasoning_text);
                    token_count += 1;
                }
            }

            // OpenRouter may stream reasoning_details as an array delta or full objects.
            if let Some(details) = delta.get("reasoning_details") {
                had_reasoning = true;
                if let Some(arr) = details.as_array() {
                    for item in arr {
                        reasoning_details_acc.push(item.clone());
                    }
                } else if !details.is_null() {
                    reasoning_details_acc.push(details.clone());
                }
            }
            // Some providers put accumulated details on the choice message (non-delta).
            if let Some(choice) = parsed.get("choices").and_then(|c| c.get(0)) {
                if let Some(msg_details) = choice
                    .get("message")
                    .and_then(|m| m.get("reasoning_details"))
                {
                    if let Some(arr) = msg_details.as_array() {
                        if !arr.is_empty() {
                            reasoning_details_acc = arr.clone();
                        }
                    }
                }
            }

            if let Some(tool_calls) = delta["tool_calls"].as_array() {
                if !tool_calls.is_empty() {
                    // Flush the sentence already in flight, including the few bytes
                    // held in case a tool marker was split across chunks. Prose that
                    // arrives after this point is tool-arg chatter and stays deferred.
                    if !defer_content_emit {
                        let (tail, mut parsed) = leak_parser.finalize();
                        leaked_calls.append(&mut parsed);
                        if !tail.is_empty() {
                            content.push_str(&tail);
                        }
                        leak_parser = LeakedToolCallParser::new();
                        defer_content_emit = true;
                        emit_live_status(app_handle, proxy_ctx, &content);
                    }
                }
                for tc in tool_calls {
                    let index = tc["index"].as_u64().unwrap_or(0) as usize;
                    while tool_call_buf.len() <= index {
                        tool_call_buf.push(ToolCallAccumulator::default());
                    }
                    let slot = &mut tool_call_buf[index];

                    if let Some(id) = tc["id"].as_str() {
                        if slot.id.is_empty() {
                            slot.id = id.to_string();
                        }
                    }
                    if let Some(name) = tc["function"]["name"].as_str() {
                        if slot.name.is_empty() {
                            slot.name = name.to_string();
                        }
                    }
                    if let Some(args) = tc["function"]["arguments"].as_str() {
                        slot.arguments.push_str(args);
                    }
                }

                // Long tool-arg streams (esp. render_design_previews) produce no chat tokens.
                let primary = tool_call_buf
                    .iter()
                    .find(|t| !t.name.is_empty())
                    .cloned();
                if let Some(primary) = primary {
                    let name = primary.name.clone();
                    let should_announce = name != "decide"
                        && announced_tool_name.as_deref() != Some(name.as_str());
                    if should_announce {
                        announced_tool_name = Some(name.clone());
                        emit_chat_status(
                            app_handle,
                            json!({
                                "phase": "tool",
                                "tool": name,
                                "label": tool_status_label(&name),
                                "conversationId": proxy_ctx.conversation_id,
                            }),
                        );
                        emit_live_status(app_handle, proxy_ctx, &content);
                    }
                }
            }

            if let Some(finish) = parsed
                .get("choices")
                .and_then(|c| c.get(0))
                .and_then(|c| c.get("finish_reason"))
                .and_then(|v| v.as_str())
            {
                if !finish.is_empty() {
                    if in_thinking {
                        let close = "</think>\n\n";
                        token_buffer.push_str(close);
                        in_thinking = false;
                    }
                    // Some providers (via OpenRouter) send a duplicate finish chunk —
                    // the second one is empty except for usage. Keep the first reason.
                    if finish_reason.is_none() {
                        logging::debug("stream", &format!("Finish reason: {}", finish));
                        finish_reason = Some(finish.to_string());
                    }
                }
            }

            if !token_buffer.is_empty() && (token_count == 1 || last_emit.elapsed().as_millis() >= 40) {
                emit_stream_token(app_handle, proxy_ctx, std::mem::take(&mut token_buffer));
                last_emit = Instant::now();
            }
        }
    }

    if in_thinking {
        token_buffer.push_str("</think>\n\n");
    }
    if !token_buffer.is_empty() {
        emit_stream_token(app_handle, proxy_ctx, token_buffer);
    }
    let (final_clean, mut final_leaked) = leak_parser.finalize();
    leaked_calls.append(&mut final_leaked);
    if !final_clean.is_empty() {
        content.push_str(&final_clean);
        if !defer_content_emit {
            emit_stream_token(app_handle, proxy_ctx, final_clean);
            reply_streamed = true;
        }
    }

    let structured_calls = finalize_tool_calls(tool_call_buf);
    let tool_calls = if leaked_calls.is_empty() || !structured_calls.is_empty() {
        structured_calls
    } else {
        leaked_calls
            .into_iter()
            .filter(|a| !a.name.is_empty())
            .enumerate()
            .map(|(i, a)| ToolCall {
                id: if a.id.is_empty() {
                    format!("call_{}", i)
                } else {
                    a.id
                },
                name: a.name,
                arguments: if a.arguments.is_empty() {
                    "{}".to_string()
                } else {
                    a.arguments
                },
            })
            .collect()
    };

    // The turn loop emits the final reply once it has joined any delegated work.
    if !tool_calls.is_empty()
        && finish_reason.as_deref() == Some("stop")
    {
        finish_reason = Some("tool_calls".to_string());
    }
    // SSE chunk counts have no relationship to prompt size. Missing usage
    // stays unknown so the context display can fall back to the estimate.
    let (final_input, final_output) = (input_tokens, output_tokens);
    logging::info(
        "stream",
        &format!(
            "Stream complete. {} chunks, {} in / {} out tokens, {} cached, {} chars, {} tool_calls",
            token_count,
            final_input,
            final_output,
            cached_tokens,
            content.len(),
            tool_calls.len()
        ),
    );

    if finish_reason.as_deref() == Some("length")
        && content.trim().is_empty()
        && tool_calls.is_empty()
    {
        logging::warn(
            "stream",
            "Model hit output length limit with no usable content or tool calls",
        );
        emit_chat_status(
            app_handle,
            serde_json::json!({
                "phase": "model",
                "label": "Hit output limit, retrying",
                "conversationId": proxy_ctx.conversation_id,
            }),
        );
    }

    Ok(StreamOutcome {
        content,
        tool_calls,
        finish_reason,
        token_count,
        input_tokens: final_input,
        output_tokens: final_output,
        cached_tokens,
        had_reasoning,
        reasoning: nonempty_string(reasoning_acc),
        reasoning_details: nonempty_details(&reasoning_details_acc),
        reply_streamed,
    })
}

fn nonempty_string(s: String) -> Option<String> {
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn nonempty_details(details: &[Value]) -> Option<Value> {
    if details.is_empty() {
        None
    } else {
        Some(Value::Array(details.to_vec()))
    }
}

/// Stream with one automatic retry on a completely empty response.
///
/// OpenRouter occasionally returns a 200 with zero content and zero tool_calls (transient
/// upstream hiccup). The pre-refactor code treated this as "model is done" and silently
/// ended the conversation — masking the failure. We retry once before bubbling up.
pub async fn stream_chat_with_retry(
    client: &Client,
    api_key: &str,
    messages: &[Value],
    tools: &[Value],
    app_handle: &tauri::AppHandle,
    token: tokio_util::sync::CancellationToken,
    model: &str,
    proxy_ctx: &ProxyContext,
) -> Result<StreamOutcome, AppError> {
    let first = stream_chat(
        client,
        api_key,
        messages,
        tools,
        app_handle,
        token.clone(),
        model,
        proxy_ctx,
    )
    .await?;
    if !first.content.trim().is_empty()
        || !first.tool_calls.is_empty()
        || first.had_reasoning
        || first.output_tokens > 0
    {
        return Ok(first);
    }
    if token.is_cancelled() {
        return Ok(first);
    }
    logging::warn(
        "stream",
        "Empty response received, retrying once before bailing",
    );
    // A retry is a new attempt. Reusing the billed request id is a 409.
    let mut retry_ctx = proxy_ctx.clone();
    retry_ctx.refresh_request_id();
    let second = stream_chat(
        client,
        api_key,
        messages,
        tools,
        app_handle,
        token,
        model,
        &retry_ctx,
    )
    .await?;
    Ok(second)
}

#[derive(Default, Clone)]
pub(crate) struct ToolCallAccumulator {
    id: String,
    name: String,
    arguments: String,
}

fn finalize_tool_calls(buf: Vec<ToolCallAccumulator>) -> Vec<ToolCall> {
    buf.into_iter()
        .filter(|a| !a.name.is_empty())
        .enumerate()
        .map(|(i, a)| ToolCall {
            id: if a.id.is_empty() {
                format!("call_{}", i)
            } else {
                a.id
            },
            name: a.name,
            arguments: if a.arguments.is_empty() {
                "{}".to_string()
            } else {
                a.arguments
            },
        })
        .collect()
}

fn completion_message_text(json: &Value) -> String {
    let content = &json["choices"][0]["message"]["content"];
    if let Some(text) = content.as_str() {
        let trimmed = text.trim().trim_matches('"').trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(parts) = content.as_array() {
        let joined = parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(" ");
        let trimmed = joined.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    // Some models spend the completion on reasoning and leave content empty.
    // A short reasoning line is still a usable title or commit subject.
    let message = &json["choices"][0]["message"];
    let reasoning = message
        .get("reasoning")
        .and_then(|v| v.as_str())
        .or_else(|| message.get("reasoning_content").and_then(|v| v.as_str()));
    if let Some(line) = reasoning.and_then(|text| text.lines().map(str::trim).find(|line| !line.is_empty())) {
        if line.chars().count() <= 80 {
            return line.to_string();
        }
    }
    String::new()
}

/// Simple wrapper for non-streaming calls (title generation, commit messages, fast-apply).
pub async fn complete_chat(
    client: &Client,
    api_key: &str,
    prompt: &str,
    model: &str,
    proxy_ctx: &ProxyContext,
) -> Result<String, AppError> {
    complete_chat_cancellable(client, api_key, prompt, model, proxy_ctx, None).await
}

/// Same as [`complete_chat`], but aborts when `cancel` fires (Stop during title gen).
pub async fn complete_chat_cancellable(
    client: &Client,
    api_key: &str,
    prompt: &str,
    model: &str,
    proxy_ctx: &ProxyContext,
    cancel: Option<&tokio_util::sync::CancellationToken>,
) -> Result<String, AppError> {
    logging::debug(
        "complete",
        &format!("Non-streaming call: model={}, prompt_len={}", model, prompt.len()),
    );

    if cancel.is_some_and(|t| t.is_cancelled()) {
        return Err(AppError::Message("Cancelled".to_string()));
    }

    let model = rewrite_model_for_provider(model, &proxy_ctx.provider)?;

    let mut body = json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": if proxy_ctx.feature == "title" { 160 } else { 30 },
    });
    // Title calls are a few words. Leaving reasoning on spends the whole budget
    // before any title text is written, and the chat keeps the chopped placeholder.
    if proxy_ctx.feature == "title" {
        body["reasoning"] = json!({ "enabled": false, "exclude": true });
    }

    let send_fut = shape_proxy_request(client, api_key, proxy_ctx)
        .json(&body)
        .send();

    let resp = match cancel {
        Some(token) => {
            tokio::select! {
                biased;
                _ = token.cancelled() => {
                    return Err(AppError::Message("Cancelled".to_string()));
                }
                result = send_fut => result,
            }
        }
        None => send_fut.await,
    }
    .map_err(|e| AppError::Message(format!("Title gen failed: {}", e)))?;

    if cancel.is_some_and(|t| t.is_cancelled()) {
        return Err(AppError::Message("Cancelled".to_string()));
    }

    let json = completion_json(resp, &proxy_ctx.provider).await?;
    let content = completion_message_text(&json);
    if content.is_empty() {
        return Err(AppError::Message(
            "Completion returned no text.".to_string(),
        ));
    }

    logging::debug(
        "complete",
        &format!("Result: {}", &content[..content.floor_char_boundary(80)]),
    );
    Ok(content)
}

/// Non-streaming completion with arbitrary message parts (image captions).
pub async fn complete_chat_messages(
    client: &Client,
    api_key: &str,
    messages: Vec<Value>,
    model: &str,
    max_tokens: u32,
    proxy_ctx: &ProxyContext,
    cancel: Option<&tokio_util::sync::CancellationToken>,
) -> Result<String, AppError> {
    if cancel.is_some_and(|t| t.is_cancelled()) {
        return Err(AppError::Message("Cancelled".to_string()));
    }

    let model = rewrite_model_for_provider(model, &proxy_ctx.provider)?;
    let mut body = json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
    });
    let disable_reasoning = matches!(
        proxy_ctx.feature.as_str(),
        "commit" | "title" | "file-edit" | "caption" | "review" | "goldfish" | "prompt" | "summary"
    );
    if disable_reasoning {
        body["reasoning"] = json!({ "enabled": false, "exclude": true });
        body["tool_choice"] = json!("none");
    }

    let mut resp = post_completion(client, api_key, proxy_ctx, &body, cancel).await?;
    if disable_reasoning && !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.map_err(|e| e.to_string())?;
        if reasoning_cannot_be_disabled(&text) {
            if let Some(object) = body.as_object_mut() {
                object.remove("reasoning");
            }
            resp = post_completion(client, api_key, proxy_ctx, &body, cancel).await?;
        } else {
            return Err(completion_status_error(status, &text, &proxy_ctx.provider));
        }
    }

    if cancel.is_some_and(|t| t.is_cancelled()) {
        return Err(AppError::Message("Cancelled".to_string()));
    }

    let json = completion_json(resp, &proxy_ctx.provider).await?;
    let content = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    Ok(content)
}

async fn post_completion(
    client: &Client,
    api_key: &str,
    proxy_ctx: &ProxyContext,
    body: &Value,
    cancel: Option<&tokio_util::sync::CancellationToken>,
) -> Result<reqwest::Response, AppError> {
    if cancel.is_some_and(|t| t.is_cancelled()) {
        return Err(AppError::Message("Cancelled".to_string()));
    }
    let send_fut = shape_proxy_request(client, api_key, proxy_ctx)
        .json(body)
        .send();
    let resp = match cancel {
        Some(token) => {
            tokio::select! {
                biased;
                _ = token.cancelled() => {
                    return Err(AppError::Message("Cancelled".to_string()));
                }
                result = send_fut => result,
            }
        }
        None => send_fut.await,
    }
    .map_err(|e| AppError::Message(format!("Caption failed: {}", e)))?;
    Ok(resp)
}

fn reasoning_cannot_be_disabled(text: &str) -> bool {
    text.to_ascii_lowercase().contains("reasoning is mandatory")
}

fn completion_status_error(status: reqwest::StatusCode, text: &str, provider: &LlmProvider) -> AppError {
    let json: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let msg = api_error_message(&json, text);
    AppError::Message(if msg.is_empty() {
        format!("{} API error ({status})", provider.label())
    } else {
        format!("{} API error {}: {}", provider.label(), status, msg)
    })
}

fn api_error_message(json: &Value, fallback: &str) -> String {
    json.get("error")
        .and_then(|err| {
            err.as_str().map(|s| s.to_string()).or_else(|| {
                err.get("message")
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
        })
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback.chars().take(280).collect())
}

async fn completion_json(
    resp: reqwest::Response,
    provider: &LlmProvider,
) -> Result<Value, AppError> {
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let json: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(completion_status_error(status, &text, provider));
    }
    Ok(json)
}

pub async fn complete_chat_with_max_tokens(
    client: &Client,
    api_key: &str,
    message: &str,
    model: &str,
    max_tokens: u32,
    proxy_ctx: &ProxyContext,
) -> Result<(String, usize, usize), AppError> {
    let model = rewrite_model_for_provider(model, &proxy_ctx.provider)?;
    let mut body = json!({
        "model": model,
        "messages": [{"role": "user", "content": message}],
        "max_tokens": max_tokens,
    });
    if matches!(
        proxy_ctx.feature.as_str(),
        "commit" | "title" | "file-edit" | "caption" | "review" | "goldfish" | "prompt" | "summary"
    ) {
        body["reasoning"] = json!({ "enabled": false, "exclude": true });
        body["tool_choice"] = json!("none");
    }

    let resp = shape_proxy_request(client, api_key, proxy_ctx)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Message(format!("Completion failed: {}", e)))?;

    let json = completion_json(resp, &proxy_ctx.provider).await?;
    let content = completion_message_text(&json);
    let input_tokens = json["usage"]["prompt_tokens"].as_u64().unwrap_or(0) as usize;
    let output_tokens = json["usage"]["completion_tokens"].as_u64().unwrap_or(0) as usize;
    Ok((content, input_tokens, output_tokens))
}

/// Returns appropriate max_tokens for a given model to avoid credit waste.
/// Premium/large models get higher limits; fast/nano models get lower limits.
fn get_model_max_tokens(model: &str) -> u32 {
    // Design previews stream large JSX tool args; 8k truncates mid-call and forces retries.
    match model {
        m if m.contains("opus") => 16384,
        m if m.contains("gpt-5") && !m.contains("nano") => 16384,
        m if m.contains("sonnet") => 16384,
        m if m.contains("gemini-2.5-pro") => 16384,
        m if m.contains("nano") => 8192,
        m if m.contains("flash") => 8192,
        _ => 16384,
    }
}

/// UI effort (`low` | `high` | `ultra` | `max` | `super`) → OpenRouter effort string.
fn openrouter_effort(user_effort: Option<&str>) -> &'static str {
    match user_effort.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("super") | Some("max") | Some("ultra") | Some("xhigh") => "xhigh",
        Some("high") | Some("medium") => "high",
        // fast / low / missing
        _ => "low",
    }
}

/// OpenRouter reasoning config so thinking-capable models stream into the
/// `reasoning` channel (Shape `<think>` UI) instead of dumping plans into content.
fn reasoning_config_for_model(model: &str, user_effort: Option<&str>) -> Option<Value> {
    let m = model.to_lowercase();
    let effort = openrouter_effort(user_effort);
    let raw = user_effort.map(|s| s.trim().to_ascii_lowercase());
    // Gemini uses token budget instead of effort strings. Super asks for a larger budget.
    let gemini_budget = if raw.as_deref() == Some("super") {
        32768
    } else {
        match effort {
            "xhigh" => 24576,
            "high" => 16384,
            _ => 4096,
        }
    };
    if m.contains("gemini") {
        Some(json!({ "max_tokens": gemini_budget }))
    } else if m.contains("anthropic/") || m.contains("claude") {
        // Anthropic via OpenRouter: low | medium | high (no xhigh) — map ultra → high
        let anth = if effort == "xhigh" { "high" } else if effort == "high" { "high" } else { "low" };
        Some(json!({ "effort": anth }))
    } else if m.contains("gpt-5") && !m.contains("nano") {
        Some(json!({ "effort": effort }))
    } else if m.contains("o1") || m.contains("o3") || m.contains("o4") {
        Some(json!({ "effort": effort }))
    } else if m.contains("flash") || m.contains("z-ai/") || m.contains("nano") {
        // Includes deepseek-v4-flash. effort:low still spent the whole
        // completion on reasoning and returned finish=length with no tool call.
        // Cap think tokens so a tool call still fits.
        Some(json!({ "max_tokens": if raw.as_deref() == Some("low") { 1024 } else { 3072 } }))
    } else if m.contains("deepseek") || m.contains("r1") {
        Some(json!({ "effort": if effort == "low" { "low" } else { "high" } }))
    } else {
        // Still request reasoning when user picks high/ultra on other models.
        if matches!(effort, "high" | "xhigh") {
            Some(json!({ "effort": effort }))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasoning_mandatory_errors_are_detected() {
        assert!(reasoning_cannot_be_disabled(
            r#"{"error":{"message":"Reasoning is mandatory for this endpoint and cannot be disabled.","code":400}}"#
        ));
        assert!(!reasoning_cannot_be_disabled("Invalid JSON"));
    }

    #[test]
    fn shape_auto_uses_the_included_model() {
        let shape = LlmProvider::Shape;
        assert_eq!(
            rewrite_model_for_provider("auto", &shape).unwrap(),
            crate::agent::model_router::MODEL_FAST
        );
        assert_eq!(
            rewrite_model_for_provider("openrouter/auto", &shape).unwrap(),
            crate::agent::model_router::MODEL_FAST
        );
    }

    #[test]
    fn openrouter_auto_uses_the_fast_model() {
        let or = LlmProvider::OpenRouter;
        assert_eq!(
            rewrite_model_for_provider("auto", &or).unwrap(),
            crate::agent::model_router::MODEL_FAST
        );
    }

    #[test]
    fn flash_models_cap_think_tokens_so_a_tool_call_still_fits() {
        let fast = reasoning_config_for_model("deepseek/deepseek-v4-flash", Some("low")).unwrap();
        assert_eq!(fast["max_tokens"], 1024);
        assert_eq!(get_model_max_tokens("z-ai/glm-5.3-flash"), 8192);
        let cfg = reasoning_config_for_model("z-ai/glm-5.3-flash", Some("max")).unwrap();
        assert_eq!(cfg.get("max_tokens").and_then(|v| v.as_u64()), Some(3072));
        assert!(cfg.get("effort").is_none());
        let deepseek = reasoning_config_for_model("deepseek/deepseek-v4-flash", None).unwrap();
        assert_eq!(deepseek.get("max_tokens").and_then(|v| v.as_u64()), Some(3072));
        assert!(deepseek.get("effort").is_none());
    }

    #[test]
    fn result_wrapper_keeps_the_answer_and_literal_examples() {
        let content = "<think>checked</think>\n<result> Slack and Gmail. </result>";
        assert_eq!(chat_text_for_response(content, false), "Slack and Gmail.");
        let example = "Example: <result>Hello</result>";
        assert_eq!(visible_reply(example), example);
    }

    #[test]
    fn narration_beside_a_tool_call_is_not_the_chat_message() {
        let status = "Let me also check the editor store.";
        assert_eq!(chat_text_for_response(status, true), "");
        assert_eq!(chat_text_for_response(status, false), "");
        assert_eq!(
            chat_text_for_response("Now let me verify the diff.", false),
            ""
        );
        assert_eq!(
            chat_text_for_response(
                "<think>looking at the store</think>\nThe store writes through one path.",
                false
            ),
            "The store writes through one path."
        );
        assert_eq!(
            chat_text_for_response("The store writes through one path.", true),
            ""
        );
        assert_eq!(chat_text_for_response("<think>unclosed", false), "");
        assert_eq!(
            chat_text_for_response("Let me know if you want this changed.", false),
            "Let me know if you want this changed."
        );
        assert_eq!(
            status_narration("Searching files for the auth store.\n"),
            Some("Searching files for the auth store.".into())
        );
        assert_eq!(
            status_narration("Checking the sidebar layout."),
            Some("Checking the sidebar layout.".into())
        );
        assert_eq!(
            status_narration("Let me look at how the composer is currently styled before changing anything."),
            Some("Let me look at how the composer is currently styled before changing anything.".into())
        );
        assert_eq!(
            status_narration("Now let me look at how the ProjectLayout sidebar is built."),
            Some("Now let me look at how the ProjectLayout sidebar is built.".into())
        );
        assert_eq!(
            status_narration("The store writes through one path, then it updates the cache, returns the saved row to the caller, and keeps the previous session around for the next read."),
            None
        );
        assert_eq!(
            status_narration("Started the helper — [Marketing page + SEO](agent:thread-1)"),
            Some("Started the helper Marketing page + SEO".into())
        );
        assert_eq!(
            clip_progress_line("Waiting on [Marketing page + SEO](agent:thread-1) — still running."),
            "Waiting on Marketing page + SEO still running."
        );
    }

    #[tokio::test]
    async fn stalled_response_headers_time_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (_socket, _) = listener.accept().await.unwrap();
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        });
        let token = tokio_util::sync::CancellationToken::new();

        let result = send_until_response_headers(
            Client::new().get(format!("http://{address}")),
            &token,
            std::time::Duration::from_millis(20),
        )
        .await;

        assert!(matches!(result, Err(StreamRequestError::TimedOut)));
        server.abort();
    }

    #[tokio::test]
    async fn response_header_wait_remains_cancellable() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let token = tokio_util::sync::CancellationToken::new();
        token.cancel();

        let result = send_until_response_headers(
            Client::new().get(format!("http://{address}")),
            &token,
            std::time::Duration::from_secs(5),
        )
        .await;

        assert!(matches!(result, Err(StreamRequestError::Cancelled)));
    }

    #[tokio::test]
    async fn response_body_is_not_limited_by_header_timeout() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            loop {
                let read = socket.read(&mut buffer).await.unwrap();
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            socket.write_all(b"ok").await.unwrap();
        });
        let token = tokio_util::sync::CancellationToken::new();

        let response = send_until_response_headers(
            Client::new().get(format!("http://{address}")),
            &token,
            std::time::Duration::from_millis(20),
        )
        .await
        .expect("headers arrive before the deadline");
        assert_eq!(response.text().await.unwrap(), "ok");
        server.await.unwrap();
    }
}
