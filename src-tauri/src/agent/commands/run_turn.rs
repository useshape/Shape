use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::Emitter;

use super::logging;
use super::streaming::{self, ProxyContext};
use crate::agent::model_router;
use crate::agent::models::AgentState;
use crate::agent::tools::dispatch::{self, SideEffect, ToolCtx, ToolOutcome};
use crate::commands::pty::PtyState;
use crate::core::error::AppError;
use crate::core::ram_debug;

mod policy;
mod markup;
use policy::{file_cache_insert, NUDGE_REASONING_ONLY, NUDGE_ASK_REASONING_ONLY, empty_length_needs_tool, readonly_hard_stop_after, DEDUPED_READONLY_TOOLS, tool_invalidates_reads, MAX_WAIT_CALLS_PER_TURN, duplicate_call_key, read_file_range_args, parse_read_result_range, duplicate_call_message, read_file_path_arg, is_access_denied_result, denied_path_retry_message, note_repeat, request_text, remember_edit, recovery_text, note_failure, StreamDrop, provider_retry, durable_user_turn, is_repeat_prose, is_redundant_coda, tool_result_looks_failed, record_usage, todos_required, starter_todos_json};
use markup::{is_web_lookup, prune_turn_api_history, primary_edit_target, push_tool_result, drop_prior_page_shots, inject_page_screenshot, append_persisted_think, track_stream_chunk, resolve_abs, upsert_terminal_ui_chunk};


pub const MAX_TOOL_LOOPS: usize = 50;
/// Code/Review: Cursor-scale room for long builds. Soft Continue-style stop only
/// after this many tool rounds — not a short “task too big” wall.
pub const MAX_TOOL_LOOPS_CODE: usize = 800;
pub const MAX_TOOL_LOOPS_VISUAL: usize = 25;

pub fn max_loops_for_mode(mode: &str) -> usize {
    match mode.to_ascii_lowercase().as_str() {
        "visual" | "design" => MAX_TOOL_LOOPS_VISUAL,
        "code" | "agent" | "review" => MAX_TOOL_LOOPS_CODE,
        _ => MAX_TOOL_LOOPS,
    }
}
/// Drop the largest cached file contents once this turn's cache exceeds the cap.
pub struct AgentTurnConfig<'a> {
    pub client: &'a Client,
    pub api_key: &'a str,
    pub api_messages: &'a mut Vec<Value>,
    pub tools: &'a [Value],
    pub model: &'a str,
    /// Model id sent to Shape Cloud (Auto stays `auto`; website resolves billing).
    pub proxy_model: &'a str,
    pub mode: &'a str,
    pub project_path: &'a str,
    /// Where this conversation is saved. Chat tools run in a scratch folder, so this
    /// stays the talk store instead of that folder.
    pub history_store: &'a str,
    /// Open code project Chat must not modify. None in Code.
    pub sealed_project: Option<&'a str>,
    pub app_handle: &'a tauri::AppHandle,
    pub agent_state: &'a AgentState,
    pub index_state: Option<&'a crate::agent::index::IndexState>,
    pub mcp_state: Option<&'a crate::mcp::McpState>,
    pub pty_state: Option<&'a PtyState>,
    pub cancel: tokio_util::sync::CancellationToken,
    pub proxy_ctx: ProxyContext,
    pub max_loops: usize,
    pub emit_complete: bool,
    /// File bodies already placed in turn context. Seeded into the read cache so
    /// the first edit does not spend a round re-reading them.
    pub known_files: Vec<(String, String)>,
}

pub struct AgentTurnOutcome {
    pub response_text: String,
    pub loop_count: usize,
    /// When the model stream died mid-turn (e.g. provider 403), we keep the
    /// partial tool transcript but surface this to the UI as `chat_complete.error`.
    pub interrupt_error: Option<String>,
    /// True when any tool wrote/deleted files this turn (drives the post-turn
    /// incremental index refresh).
    pub wrote_files: bool,
    /// `(byte offset into response_text, the user's comment)`. The offset is
    /// where the comment arrived, so the saved transcript can show it there.
    pub steer_marks: Vec<(usize, String)>,
}

async fn seed_task_list(
    config: &mut AgentTurnConfig<'_>,
    request: &str,
    allowed_tools: &[String],
    final_full_response: &mut String,
) -> bool {
    let args = starter_todos_json(request);
    let outcome = {
        let ctx = ToolCtx {
            project_path: config.project_path,
            mode: config.mode,
            ui: crate::agent::tools::dispatch::ToolUi::Live(config.app_handle),
            agent_state: config.agent_state,
            client: config.client,
            api_key: config.api_key,
            cancel: config.cancel.clone(),
            index_state: config.index_state,
            mcp_state: config.mcp_state,
            pty_state: config.pty_state,
            turn_id: config.proxy_ctx.turn_id.clone(),
            conversation_id: config.proxy_ctx.conversation_id.clone(),
            sealed_project: config.sealed_project,
            allowed_tools: Some(allowed_tools),
        };
        dispatch::execute_tool_safe("update_todos", &args, &ctx).await
    };
    if outcome.tool_result.starts_with("ERROR:") || outcome.tool_result.starts_with("BLOCKED:") {
        logging::note("task list seed failed");
        return false;
    }
    let call_id = "call_seed_todos";
    config.api_messages.push(json!({
        "role": "assistant",
        "content": "",
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {
                "name": "update_todos",
                "arguments": args,
            }
        }]
    }));
    push_tool_result(
        config.api_messages,
        call_id,
        "update_todos",
        &format!(
            "{}\nKeep this list current as steps finish. The user did not have to ask for it.",
            outcome.tool_result
        ),
    );
    if !outcome.ui_chunk.is_empty() {
        upsert_terminal_ui_chunk(final_full_response, &outcome.ui_chunk);
        emit_turn_chat_token(config, outcome.ui_chunk.clone());
        track_stream_chunk(config, &outcome.ui_chunk, None);
    }
    streaming::emit_chat_status(
        config.app_handle,
        json!({
            "phase": "tool",
            "label": "Setting up the tasks",
            "statusText": "Setting up the tasks.",
            "conversationId": config.proxy_ctx.conversation_id,
        }),
    );
    logging::note("seeded a task list for this job");
    true
}

fn tool_api_key<'a>(provider: &streaming::LlmProvider, key: &'a str, name: &str) -> &'a str {
    if name.starts_with("plugin_") && matches!(provider, streaming::LlmProvider::OpenRouter) {
        return "";
    }
    key
}

fn has_finish_summary(calls: &[streaming::ToolCall]) -> bool {
    calls.iter().any(|call| {
        serde_json::from_str::<Value>(&call.arguments)
            .ok()
            .and_then(|args| args.get("summary")?.as_str().map(streaming::visible_reply))
            .is_some_and(|text| !text.is_empty())
    })
}

fn needs_visible_reply(existing: &str, content: &str) -> bool {
    let reply = streaming::chat_text_for_response(content, false);
    (reply.is_empty() || is_redundant_coda(existing, &reply))
        && policy::strip_tool_markup(&super::messages::compact_talk_history(existing))
            .trim()
            .is_empty()
}

fn helper_titles(content: &str) -> Vec<String> {
    let mut titles = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("<subagent_ref") {
        let tag = &rest[start..];
        let end = tag.find("/>").unwrap_or(tag.len());
        let tag = &tag[..end];
        if let Some(at) = tag.find("agent=\"") {
            let value = &tag[at + 7..];
            if let Some(close) = value.find('"') {
                let title = streaming::clip_status_line(&value[..close]);
                if !title.is_empty() && !titles.iter().any(|seen| seen == &title) {
                    titles.push(title);
                }
            }
        }
        rest = &rest[start + 13..];
    }
    titles
}

fn waiting_reminder(content: &str) -> String {
    let titles = helper_titles(content);
    match titles.as_slice() {
        [title] => format!("{title} is running."),
        [] => "The helper is running.".to_string(),
        _ => "The helpers are running.".to_string(),
    }
}

fn remind_helpers_running(
    config: &AgentTurnConfig<'_>,
    conversation_id: &Option<String>,
    final_full_response: &mut String,
    reminded: &mut bool,
) {
    let Some(id) = conversation_id.as_deref() else {
        return;
    };
    if *reminded || !crate::agent::subagents::has_children(id) {
        return;
    }
    let line = waiting_reminder(final_full_response);
    if !final_full_response.contains(&line) {
        let chunk = format!("\n\n{line}\n");
        final_full_response.push_str(&chunk);
        emit_turn_chat_token(config, chunk.clone());
        track_stream_chunk(config, &chunk, None);
    }
    *reminded = true;
    emit_waiting_status(config, id, &line);
}

fn emit_waiting_status(config: &AgentTurnConfig<'_>, conversation_id: &str, line: &str) {
    streaming::emit_chat_status(
        config.app_handle,
        json!({
            "phase": "model",
            "label": "Helpers running",
            "statusText": line,
            "conversationId": conversation_id,
        }),
    );
}

/// Keep the parent turn alive while helpers run. The parent can keep working,
/// wait, inspect, message, or stop them. A second attempt to end waits so
/// helper results are not dropped.
async fn hold_for_helpers(
    config: &mut AgentTurnConfig<'_>,
    conversation_id: &Option<String>,
    final_full_response: &mut String,
    reminded: &mut bool,
    nudged: &mut bool,
) -> bool {
    let Some(id) = conversation_id
        .as_deref()
        .filter(|id| crate::agent::parent_resume::needs_attention(id))
    else {
        return false;
    };
    remind_helpers_running(config, conversation_id, final_full_response, reminded);
    if crate::agent::parent_resume::has_pending(id) || crate::agent::subagents::has_mail(id) {
        return true;
    }
    if !*nudged {
        *nudged = true;
        config.api_messages.push(json!({
            "role": "user",
            "content": "Helpers are still running. Keep working on the rest of the request, or call wait if you need a helper result before the next step. You can list_subagents, message_subagent, or stop_subagent. Do not finish until you have reviewed helper results or the remaining work does not depend on them."
        }));
        return !config.cancel.is_cancelled();
    }
    crate::agent::parent_resume::wait_for_update(id, &config.cancel).await;
    !config.cancel.is_cancelled()
}

fn emit_turn_chat_token(config: &AgentTurnConfig<'_>, chunk: impl Into<String>) {
    let chunk = crate::agent::tools::browse::strip_data_urls(&chunk.into());
    if chunk.is_empty() {
        return;
    }
    let _ = config.app_handle.emit(
        "chat_token",
        json!({
            "chunk": chunk,
            "turnId": config.proxy_ctx.turn_id,
            "conversationId": config.proxy_ctx.conversation_id,
        }),
    );
}

/// Wait out a provider blip. `Ok` means the caller should run the request again.
async fn hold_provider_retry(
    config: &mut AgentTurnConfig<'_>,
    durable: bool,
    started: &mut Option<std::time::Instant>,
    attempts: &mut u32,
    has_visible_text: bool,
    loop_count: usize,
    message: &str,
) -> Result<(), StreamDrop> {
    let elapsed = started.map(|t| t.elapsed().as_millis()).unwrap_or(0);
    let wait = provider_retry(
        durable,
        elapsed,
        *attempts,
        has_visible_text,
        loop_count,
        config.cancel.is_cancelled(),
        message,
    )?;
    if started.is_none() {
        *started = Some(std::time::Instant::now());
    }
    *attempts += 1;
    let conversation_id = config.proxy_ctx.conversation_id.clone();
    streaming::emit_chat_status(
        config.app_handle,
        json!({
            "phase": "model",
            "label": wait.label,
            "conversationId": conversation_id,
        }),
    );
    tokio::select! {
        _ = config.cancel.cancelled() => return Err(StreamDrop::FailTurn),
        _ = tokio::time::sleep(std::time::Duration::from_millis(wait.delay_ms)) => {}
    }
    config.proxy_ctx.refresh_request_id();
    Ok(())
}

pub async fn run_agent_turn(mut config: AgentTurnConfig<'_>) -> Result<AgentTurnOutcome, AppError> {
    let mut loop_count = 0usize;
    let mut read_paths: HashSet<String> = HashSet::new();
    let mut edit_fail_counts: HashMap<String, usize> = HashMap::new();
    let mut needs_reread: HashSet<String> = HashSet::new();
    let mut file_cache: HashMap<String, String> = HashMap::new();
    for (path, content) in &config.known_files {
        let abs = resolve_abs(path, config.project_path);
        read_paths.insert(abs.clone());
        file_cache_insert(&mut file_cache, abs, content.clone());
    }
    let mut executed_readonly_calls: HashSet<String> = HashSet::new();
    // A turn may need several distinct actions. Identical requests are deduped below.
    let mut plugin_queries = std::collections::HashSet::new();
    let mut allow_plugin_query = |args: &str| {
        let key = serde_json::from_str::<Value>(args).ok().and_then(|v| {
            v.get("query")?.as_str().map(|q| q.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())
        }).unwrap_or_default();
        !key.is_empty() && plugin_queries.len() < 3 && plugin_queries.insert(key)
    };
    const SEARCH_LIMIT: &str = "Repeated query or discovery limit reached. Use previous results only for matching actions. If required details are missing, ask for them.";
    let mut plugin_run_keys: HashSet<String> = HashSet::new();
    // Line ranges already returned for each file this turn.
    let mut read_coverage: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
    let mut wait_calls = 0usize;
    let mut web_lookups = 0usize;
    let mut final_full_response = String::new();
    let mut finished_signal: Option<String> = None;
    let mut interrupt_error: Option<String> = None;
    let mut wrote_files = false;
    let mut consecutive_readonly_rounds = 0usize;
    let mut length_retries: u8 = 0;
    let mut shell_fail_n = 0usize;
    let mut mutation_epoch: u64 = 0;
    let mut truncated_retries = 0usize;
    let mut denied_paths: HashSet<String> = HashSet::new();
    let mut call_counts: HashMap<String, usize> = HashMap::new();
    let mut missing_reply_nudged = false;
    let mut helper_wait_reminded = false;
    let mut helper_hold_nudged = false;
    let mut todos_set = false;
    let mut todos_seeded = false;
    let mut status_format_rejected = false;
    let mut verification_due = false;
    let mut verification_requested = false;
    let mut confirm_done_requested = false;
    let turn_policy = config
        .agent_state
        .turn_policy_for(config.proxy_ctx.conversation_id.as_deref());
    let confirm_done = turn_policy.confirm_done;
    let mut edited_files: Vec<String> = Vec::new();
    let mut last_failure = String::new();
    let request = request_text(config.api_messages);
    let mega_cook = turn_policy.mega_cook
        && !crate::agent::subagents::tiny_or_simple_request(&request);
    let mut mega_cook_checks = 0usize;
    let mut mega_cook_final = false;
    let durable = durable_user_turn(&request);
    let mut provider_retry_started: Option<std::time::Instant> = None;
    let mut provider_retry_attempts: u32 = 0;

    let turn_id = config.proxy_ctx.turn_id.clone();
    let conversation_id = config.proxy_ctx.conversation_id.clone();
    crate::agent::parent_resume::set_parent_turn_active(conversation_id.as_deref(), true);
    struct ParentTurnGuard {
        turn: Option<String>,
        id: Option<String>,
    }
    impl Drop for ParentTurnGuard {
        fn drop(&mut self) {
            if let Some(turn) = &self.turn {
                crate::agent::subagents::clear_turn_spawns(turn);
            }
            crate::agent::parent_resume::set_parent_turn_active(self.id.as_deref(), false);
        }
    }
    let _parent_guard = ParentTurnGuard {
        turn: turn_id.clone(),
        id: conversation_id.clone(),
    };

    ram_debug::snapshot(
        "turn_start",
        &format!(
            "mode={} max_loops={} {}",
            config.mode,
            config.max_loops,
            ram_debug::digest_messages(config.api_messages)
        ),
    );
    let ram_stop = tokio_util::sync::CancellationToken::new();
    if ram_debug::enabled() {
        let stop = ram_stop.clone();
        tokio::spawn(async move {
            let mut sec = 0u64;
            loop {
                tokio::select! {
                    _ = stop.cancelled() => break,
                    _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                        sec += 1;
                        ram_debug::snapshot("sampler", &format!("sec={sec} agent_turn_alive=1"));
                    }
                }
            }
        });
    }
    struct RamSamplerGuard(tokio_util::sync::CancellationToken);
    impl Drop for RamSamplerGuard {
        fn drop(&mut self) {
            self.0.cancel();
        }
    }
    let _ram_sampler_guard = RamSamplerGuard(ram_stop.clone());
    let mut live_tools = config.tools.to_vec();
    crate::agent::tools::schema::strip_disabled_tools(
        &mut live_tools,
        &config
            .agent_state
            .turn_policy_for(config.proxy_ctx.conversation_id.as_deref())
            .disabled_tools,
    );
    let mut pack_sig = String::new();
    let mut steer_marks: Vec<(usize, String)> = Vec::new();

    'outer: loop {
        if loop_count == 0 {
            if let Some(id) = conversation_id.as_deref() {
                if policy::user_wants_threads_stopped(&request)
                    && crate::agent::subagents::has_children(id)
                {
                    let ids = crate::agent::subagents::cancel_children(id);
                    for child in &ids {
                        if let Some(token) = config.agent_state.conversation_cancel_token(child) {
                            token.cancel();
                        }
                    }
                    let note = "Stopped.".to_string();
                    final_full_response.push_str(&note);
                    emit_turn_chat_token(&config, note);
                    break;
                }
            }
        }
        if config.cancel.is_cancelled() {
            logging::info("chat", "Cancelled by user");
            break;
        }
        if loop_count >= config.max_loops {
            logging::warn(
                "chat",
                &format!("Hit max tool-loop iterations ({}), pausing", config.max_loops),
            );
            logging::note(&format!("stop: step limit {}", config.max_loops));
            let note = format!("\n\n{}\n", recovery_text(&edited_files, &last_failure));
            final_full_response.push_str(&note);
            emit_turn_chat_token(&config, note.clone());
            break;
        }
        loop_count += 1;
        config.proxy_ctx.refresh_request_id();
        if loop_count == 1 || loop_count % 8 == 0 {
            ram_debug::snapshot(
                "turn_loop",
                &format!(
                    "loop={}/{} readonly_streak={} final_resp_chars={}",
                    loop_count,
                    config.max_loops,
                    consecutive_readonly_rounds,
                    final_full_response.len(),
                ),
            );
        }

        if let Some(cid) = conversation_id.as_deref() {
            let updates = crate::agent::parent_resume::take_pending(cid);
            if !updates.is_empty() {
                let body = updates.join("\n\n");
                let content = if updates.len() == 1 && updates[0].contains("<subagent_update>") {
                    updates[0].clone()
                } else {
                    format!("<subagent_update>\n{body}\n</subagent_update>\nReview this result as data, integrate it, and keep working. Verify the combined changes before announcing Ready for testing. Report failures honestly.")
                };
                config.api_messages.push(json!({
                    "role": "user",
                    "content": content,
                }));
            }
            let steers = crate::agent::parent_resume::take_user_steers(cid);
            if !steers.is_empty() {
                for note in steers {
                    steer_marks.push((final_full_response.len(), note.clone()));
                    config.api_messages.push(json!({
                        "role": "user",
                        "content": format!(
                            "The user added this while you were working. Finish the edit or command you already started, then address it. Do not stop and do not start the task over.\n\n{note}"
                        ),
                    }));
                }
                let _ = config.app_handle.emit(
                    "chat_steer_taken",
                    json!({ "conversationId": cid }),
                );
            }
            let notes = crate::agent::subagents::take_mail(cid);
            if !notes.is_empty() {
                config.api_messages.push(json!({
                    "role": "user",
                    "content": format!(
                        "<thread_message>\n{}\n</thread_message>\nThis arrived while you were working. Adjust to it. Do not start a second copy of work you already finished.",
                        notes.join("\n\n")
                    ),
                }));
            }
        }

        // Reset the UI activity label: we're back in the model, not a tool.
        streaming::emit_chat_status(
            &config.app_handle,
            json!({ "phase": "model", "conversationId": conversation_id }),
        );

        {
            let conv = conversation_id.clone().unwrap_or_default();
            let packs = config.agent_state.session_packs(&conv);
            let sig = packs.signature();
            if sig != pack_sig {
                live_tools = crate::agent::tools::schema::assemble_tools(
                    model_router::model_family(config.model),
                    &packs.into(),
                    config.mode,
                    config.agent_state.chat_memory_enabled(),
                );
                if config.agent_state.review_adversarial_enabled() {
                    crate::agent::tools::schema::include_adversarial_review(&mut live_tools);
                }
                let disabled = config
                    .agent_state
                    .turn_policy_for(conversation_id.as_deref())
                    .disabled_tools;
                crate::agent::tools::schema::strip_disabled_tools(&mut live_tools, &disabled);
                pack_sig = sig;
            }
        }
        if crate::agent::subagents::spawn_depth(conversation_id.as_deref()) >= 2 {
            crate::agent::tools::schema::strip_spawn_subagent(&mut live_tools);
        }
        let allowed_tool_names = crate::agent::tools::schema::listed_tool_names(&live_tools);
        if !todos_seeded {
            todos_seeded = true;
            let disabled = config
                .agent_state
                .turn_policy_for(conversation_id.as_deref())
                .disabled_tools;
            let helper = crate::agent::subagents::spawn_depth(conversation_id.as_deref()) > 0;
            if todos_required(config.mode, &request, &live_tools, &disabled, helper)
                && seed_task_list(&mut config, &request, &allowed_tool_names, &mut final_full_response).await
            {
                todos_set = true;
            }
        }
        if crate::core::log_mode::agent_trace() {
            let schema_chars = serde_json::to_string(&live_tools)
                .map(|s| s.chars().count())
                .unwrap_or(0);
            logging::note(&format!(
                "loop {loop_count} listed_tools={} schema_chars={schema_chars} messages={}",
                live_tools.len(),
                config.api_messages.len()
            ));
        }

        let mut outcome = match streaming::stream_chat_with_retry(
            config.client,
            config.api_key,
            config.api_messages,
            &live_tools,
            config.app_handle,
            config.cancel.clone(),
            config.proxy_model,
            &config.proxy_ctx,
        )
        .await
        {
            Ok(o) => {
                let pairs: Vec<(&str, &str)> = o
                    .tool_calls
                    .iter()
                    .map(|call| (call.name.as_str(), call.arguments.as_str()))
                    .collect();
                logging::model_step(
                    loop_count,
                    o.finish_reason.as_deref(),
                    &pairs,
                    o.input_tokens,
                    o.output_tokens,
                );
                if pairs.is_empty() {
                    let reply = streaming::visible_reply(&o.content);
                    if !reply.is_empty() {
                        logging::note(&format!("reply: {}", reply.chars().take(500).collect::<String>()));
                    }
                }
                o
            },
            Err(e) => {
                logging::warn(
                    "chat",
                    &format!("Stream failed on loop {}: {}", loop_count, e),
                );
                match hold_provider_retry(
                    &mut config,
                    durable,
                    &mut provider_retry_started,
                    &mut provider_retry_attempts,
                    !final_full_response.trim().is_empty(),
                    loop_count,
                    &e.to_string(),
                )
                .await
                {
                    Ok(()) => {
                        loop_count = loop_count.saturating_sub(1);
                        logging::warn("chat", "Dropped model stream — retrying the turn");
                        continue;
                    }
                    Err(StreamDrop::Retry) => {
                        loop_count = loop_count.saturating_sub(1);
                        continue;
                    }
                    Err(StreamDrop::KeepPartial) => {
                        // Keep the tool transcript for the user, but mark the turn as
                        // failed so the UI shows an error card (tool_result tags are hidden).
                        interrupt_error = Some(e.to_string());
                        break 'outer;
                    }
                    Err(StreamDrop::FailTurn) if config.cancel.is_cancelled() => break 'outer,
                    Err(StreamDrop::FailTurn) => return Err(e),
                }
            }
        };

        if outcome.cached_tokens > 0 {
            logging::info(
                "chat",
                &format!("Prompt cache read {} tokens", outcome.cached_tokens),
            );
        }
        record_usage(&config, outcome.input_tokens, outcome.output_tokens);
        append_persisted_think(&mut final_full_response, outcome.reasoning.as_deref());

        if config.cancel.is_cancelled() {
            break;
        }

        // Provider signaled failure (common with Gemini via OpenRouter while emitting
        // a huge tool-arg payload). Retry once with tools still enabled — do not fall
        // through to a tool-less synthesis that invents design concepts as prose.
        let finish_failed = outcome.finish_reason.as_deref() == Some("error");
        if finish_failed && outcome.tool_calls.is_empty() {
            match hold_provider_retry(
                &mut config,
                durable,
                &mut provider_retry_started,
                &mut provider_retry_attempts,
                !final_full_response.trim().is_empty(),
                loop_count,
                "finish_reason=error",
            )
            .await
            {
                Ok(()) => {
                    loop_count = loop_count.saturating_sub(1);
                    logging::warn("chat", "Provider finish_reason=error with no tool calls — retrying");
                    continue;
                }
                Err(StreamDrop::Retry) => {
                    loop_count = loop_count.saturating_sub(1);
                    continue;
                }
                Err(_) if config.cancel.is_cancelled() => break 'outer,
                Err(_) => {
                    interrupt_error = Some(format!(
                        "The model ({}) failed while preparing tools. Try again or pick a different model.",
                        config.model
                    ));
                    break 'outer;
                }
            }
        }

        let ending = outcome.tool_calls.iter().all(|call| call.name == "finish");
        if ending {
            if hold_for_helpers(
                &mut config,
                &conversation_id,
                &mut final_full_response,
                &mut helper_wait_reminded,
                &mut helper_hold_nudged,
            )
            .await
            {
                continue;
            }
            if config.cancel.is_cancelled() {
                break;
            }
            if (verification_due || mega_cook) && !verification_requested && loop_count > 1 {
                verification_requested = true;
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "Check the changes with relevant tests or a preview if permitted. If checks pass, announce Ready for testing and how to try it. If checks are unavailable, say what is unverified. Respect any request to skip tests."
                }));
                continue;
            }
            if (confirm_done || mega_cook) && !confirm_done_requested {
                confirm_done_requested = true;
                logging::note("continue: confirm the work is actually done");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": if mega_cook {
                        "Mega cook: you marked this turn finished. Check the original request against what actually changed, including tests and helper results. If any part is unfinished, untested, or claimed without evidence, keep working and do not call finish. If it is fully done, call finish again."
                    } else {
                        "You marked this turn finished. Check the original request against what actually changed. If any part is unfinished, keep working and do not call finish. If it is fully done, call finish again."
                    }
                }));
                streaming::emit_chat_status(
                    config.app_handle,
                    json!({ "phase": "model", "label": if mega_cook { "Mega cook" } else { "Checking the work is done" }, "conversationId": conversation_id }),
                );
                continue;
            }
            if mega_cook && !mega_cook_final {
                mega_cook_final = true;
                logging::note("continue: mega cook final check");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "Mega cook: one more pass. Run the relevant checks if you have not. If a check failed or was skipped, fix it. Use check_done with concrete evidence before you claim the work is finished."
                }));
                streaming::emit_chat_status(
                    config.app_handle,
                    json!({ "phase": "model", "label": "Mega cook", "conversationId": conversation_id }),
                );
                continue;
            }
        }

        if outcome.content.trim().is_empty()
            && outcome.tool_calls.is_empty()
            && !outcome.had_reasoning
            && outcome.output_tokens == 0
            && loop_count == 1
        {
            if config.emit_complete {
                match hold_provider_retry(
                    &mut config,
                    durable,
                    &mut provider_retry_started,
                    &mut provider_retry_attempts,
                    false,
                    loop_count,
                    "empty response, no tool call",
                )
                .await
                {
                    Ok(()) | Err(StreamDrop::Retry) => {
                        loop_count = 0;
                        logging::warn("chat", "Empty model response — retrying");
                        continue;
                    }
                    Err(_) if config.cancel.is_cancelled() => break 'outer,
                    Err(_) => {}
                }
                // `send_chat_message` emits chat_complete (with the error) for us.
                return Err(AppError::Message(format!(
                    "The model ({}) returned an empty response. Try again or pick a different model.",
                    config.model
                )));
            }
            break;
        }

        // Some providers send the answer beside finish({}) instead of in summary.
        if ending && !outcome.tool_calls.is_empty() && !has_finish_summary(&outcome.tool_calls) {
            outcome.tool_calls.clear();
        }

        // Empty content and no tools: a length-limited think dump used to `break`
        // here, so the later length retry never ran and the turn died with 0 tools.
        if outcome.content.trim().is_empty()
            && outcome.tool_calls.is_empty()
            && empty_length_needs_tool(
                outcome.finish_reason.as_deref(),
                length_retries,
                config.cancel.is_cancelled(),
            )
        {
            length_retries = length_retries.saturating_add(1);
            logging::note("continue: output limit was spent on thinking and no tool was called");
            logging::info("chat", "Length limit with no tool call — dropping the dump and requiring a tool");
            config.api_messages.push(json!({
                "role": "user",
                "content": "The last reply used the whole output budget on thinking and called no tools. Do not continue that text. Call one tool now.",
            }));
            streaming::emit_chat_status(
                &config.app_handle,
                json!({ "phase": "model", "label": "Hit output limit, retrying", "conversationId": conversation_id }),
            );
            continue;
        }

        if outcome.tool_calls.is_empty()
            && needs_visible_reply(&final_full_response, &outcome.content)
        {
            if missing_reply_nudged {
                if hold_for_helpers(
                    &mut config,
                    &conversation_id,
                    &mut final_full_response,
                    &mut helper_wait_reminded,
                    &mut helper_hold_nudged,
                )
                .await
                {
                    continue;
                }
                if config.cancel.is_cancelled() {
                    break;
                }
                interrupt_error = Some("The model stopped without answering. Please try again.".into());
                break;
            }
            missing_reply_nudged = true;
            let nudge = if outcome.had_reasoning && outcome.content.trim().is_empty() {
                if config.mode.eq_ignore_ascii_case("ask") {
                    NUDGE_ASK_REASONING_ONLY
                } else {
                    NUDGE_REASONING_ONLY
                }
            } else {
                "Use any tools still needed, then give the user the answer in plain text. Do not repeat completed actions or just describe the next step."
            };
            config.api_messages.push(json!({ "role": "user", "content": nudge }));
            streaming::emit_chat_status(
                config.app_handle,
                json!({ "phase": "model", "label": "Continuing", "conversationId": conversation_id }),
            );
            continue;
        }

        provider_retry_started = None;
        provider_retry_attempts = 0;

        // OpenCode/Claude send tool_calls with empty content. Storing a Flash plan
        // essay here re-bills tens of thousands of tokens on every later loop.
        let stored_content = if !outcome.tool_calls.is_empty() || outcome.content.is_empty() {
            Value::Null
        } else {
            let reply = streaming::chat_text_for_response(&outcome.content, false);
            if reply.is_empty() {
                Value::Null
            } else {
                Value::String(reply)
            }
        };
        let mut assistant_msg = json!({
            "role": "assistant",
            "content": stored_content,
        });
        // Do not echo think tokens into the next request. A 12k-token dump stored as
        // `reasoning` becomes ~150k characters on every later loop (regex-log: 164k in).
        if !outcome.tool_calls.is_empty() {
            let calls: Vec<Value> = outcome
                .tool_calls
                .iter()
                .map(|c| {
                    json!({
                        "id": c.id,
                        "type": "function",
                        "function": {
                            "name": c.name,
                            "arguments": c.arguments,
                        }
                    })
                })
                .collect();
            assistant_msg["tool_calls"] = Value::Array(calls);
        }
        // Do not rewrite earlier assistant messages here. Gemini/OpenAI implicit
        // prompt cache requires a byte-identical prefix across tool loops; stripping
        // reasoning from prior turns forces a full re-bill of ~20k input tokens.
        config.api_messages.push(assistant_msg);

        if outcome.tool_calls.is_empty() {
            if outcome.finish_reason.as_deref() == Some("length")
                && length_retries == 0
                && !config.cancel.is_cancelled()
            {
                length_retries = length_retries.saturating_add(1);
                logging::note("continue: the reply hit the output limit before a tool call");
                config.api_messages.pop();
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "That reply was cut off. Continue the work with one tool call.",
                }));
                continue;
            }
            let reply = streaming::chat_text_for_response(&outcome.content, false);
            if !reply.is_empty()
                && !is_repeat_prose(&final_full_response, &reply)
                && !is_redundant_coda(&final_full_response, &reply)
            {
                final_full_response.push_str(&reply);
                streaming::emit_stream_token(config.app_handle, &config.proxy_ctx, reply);
            }
            if hold_for_helpers(
                &mut config,
                &conversation_id,
                &mut final_full_response,
                &mut helper_wait_reminded,
                &mut helper_hold_nudged,
            )
            .await
            {
                continue;
            }
            if config.cancel.is_cancelled() {
                break;
            }
            if (confirm_done || mega_cook) && !confirm_done_requested {
                confirm_done_requested = true;
                logging::note("continue: confirm the work is actually done");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": if mega_cook {
                        "Mega cook: you stopped without confirming the work is done. Check the original request against what actually changed, including tests and helper results. If any part is unfinished, untested, or claimed without evidence, keep working. If it is fully done, say so and call finish."
                    } else {
                        "You stopped without confirming the work is done. Check the original request against what actually changed. If any part is unfinished, keep working. If it is fully done, say so and call finish."
                    }
                }));
                streaming::emit_chat_status(
                    config.app_handle,
                    json!({ "phase": "model", "label": if mega_cook { "Mega cook" } else { "Checking the work is done" }, "conversationId": conversation_id }),
                );
                continue;
            }
            if mega_cook && !mega_cook_final {
                mega_cook_final = true;
                logging::note("continue: mega cook final check");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "Mega cook: one more pass. Run the relevant checks if you have not. If a check failed or was skipped, fix it. Use check_done with concrete evidence before you claim the work is finished."
                }));
                streaming::emit_chat_status(
                    config.app_handle,
                    json!({ "phase": "model", "label": "Mega cook", "conversationId": conversation_id }),
                );
                continue;
            }
            logging::note("stop: model returned text and no tool call");
            break;
        }

        let status_text = streaming::status_narration(&outcome.content);
        let tool_calls = outcome.tool_calls;

        // OpenCode: a length-capped step must not run truncated tool JSON.
        if outcome.finish_reason.as_deref() == Some("length") {
            let any_truncated = tool_calls.iter().any(|c| {
                serde_json::from_str::<Value>(&c.arguments).is_err()
            });
            if any_truncated {
                truncated_retries += 1;
                logging::note(&format!(
                    "continue: tool arguments were cut off (retry {truncated_retries}). Not executing them."
                ));
                for call in &tool_calls {
                    let truncated = serde_json::from_str::<Value>(&call.arguments).is_err();
                    let msg = if truncated {
                        "ERROR: Tool arguments were cut off by the output limit. Do not resend the whole file. Call edit_file with a small SEARCH/REPLACE for only the broken lines."
                    } else {
                        "ERROR: A sibling tool call was truncated, so this call was not run. Retry with a smaller edit."
                    };
                    push_tool_result(config.api_messages, &call.id, &call.name, msg);
                }
                // OpenCode caps truncated-arg recovery; a fourth giant rewrite is a doom loop.
                if truncated_retries == 4 {
                    config.api_messages.push(json!({
                        "role": "user",
                        "content": "That edit was cut off again. Send a smaller patch for only the broken lines and continue the task. Do not stop to report the error.",
                    }));
                }
                continue;
            }
        }

        if let Some(status_text) = status_text.clone() {
            streaming::emit_chat_status(
                config.app_handle,
                json!({
                    "phase": "tool",
                    "statusText": status_text,
                    "conversationId": conversation_id,
                }),
            );
        }

        if !todos_set {
            let disabled = config
                .agent_state
                .turn_policy_for(conversation_id.as_deref())
                .disabled_tools;
            let helper = crate::agent::subagents::spawn_depth(conversation_id.as_deref()) > 0;
            if todos_required(config.mode, &request, &live_tools, &disabled, helper) {
                let has_todos = tool_calls.iter().any(|call| call.name == "update_todos");
                if !has_todos {
                    if seed_task_list(&mut config, &request, &allowed_tool_names, &mut final_full_response).await {
                        todos_set = true;
                    } else {
                        logging::note("blocked: update_todos required before other tools");
                        for call in &tool_calls {
                            push_tool_result(
                                config.api_messages,
                                &call.id,
                                &call.name,
                                "BLOCKED: call update_todos before any other tool. Send 3 to 5 steps, one in_progress.",
                            );
                        }
                        continue;
                    }
                }
            }
        }

        // Independent reads have no ordering dependencies with each other, so
        // every consecutive readonly run in the batch executes concurrently.
        // Writes stay sequential, and a later read still waits for the write
        // in front of it.
        let mut round_had_write = false;
        let mut round_had_real_explore = false;
        let mut wave_at = 0usize;
        while wave_at < tool_calls.len() {
        let readonly_run = tool_calls[wave_at..]
            .iter()
            .take_while(|c| DEDUPED_READONLY_TOOLS.contains(&c.name.as_str()))
            .count();
        let parallel_batch = readonly_run > 1;
        let parallel_calls = if parallel_batch {
            &tool_calls[wave_at..wave_at + readonly_run]
        } else {
            &tool_calls[..0]
        };

        if parallel_batch {
            if config.cancel.is_cancelled() {
                break 'outer;
            }

            // Streaming already announced the first tool while the call was parsed.

            // The duplicate-call / denied-path guards still apply per call.
            let mut web_budget = MAX_WEB_LOOKUPS_PER_TURN.saturating_sub(web_lookups);
            let blocked: Vec<Option<String>> = parallel_calls
                .iter()
                .map(|call| {
                    if is_web_lookup(&call.name) {
                        if web_budget == 0 {
                            return Some(ENOUGH_RESEARCH.to_string());
                        }
                        web_budget -= 1;
                    }
                    if call.name == "plugin_search" && !allow_plugin_query(&call.arguments) {
                        return Some(SEARCH_LIMIT.into());
                    }
                    if call.name == "read_file" {
                        if let Some(path) = read_file_path_arg(&call.arguments) {
                            let abs = resolve_abs(&path, config.project_path);
                            if denied_paths.contains(&abs) || denied_paths.contains(&path) {
                                return Some(denied_path_retry_message(&path));
                            }
                        }
                    }
                    let key = duplicate_call_key(&call.name, &call.arguments);
                    if executed_readonly_calls.insert(key) {
                        None
                    } else {
                        Some(duplicate_call_message(&call.name))
                    }
                })
                .collect();
            web_lookups = MAX_WEB_LOOKUPS_PER_TURN.saturating_sub(web_budget);


            let ctxs: Vec<ToolCtx<'_>> = parallel_calls
                .iter()
                .map(|call| ToolCtx {
                    project_path: config.project_path,
                    mode: config.mode,
                    ui: crate::agent::tools::dispatch::ToolUi::Live(config.app_handle),
                    agent_state: config.agent_state,
                    client: config.client,
                    api_key: tool_api_key(&config.proxy_ctx.provider, config.api_key, &call.name),
                    cancel: config.cancel.clone(),
                    index_state: config.index_state,
                    mcp_state: config.mcp_state,
                    pty_state: config.pty_state,
                    turn_id: turn_id.clone(),
                    conversation_id: conversation_id.clone(),
                    sealed_project: config.sealed_project,
                    allowed_tools: Some(allowed_tool_names.as_slice()),
                })
                .collect();

            let run_indices: Vec<usize> = blocked
                .iter()
                .enumerate()
                .filter(|(_, b)| b.is_none())
                .map(|(i, _)| i)
                .collect();
            let executed = futures::future::join_all(run_indices.iter().map(|&i| {
                let call = &parallel_calls[i];
                dispatch::execute_tool_safe(&call.name, &call.arguments, &ctxs[i])
            }))
            .await;

            let mut results: Vec<Option<ToolOutcome>> =
                parallel_calls.iter().map(|_| None).collect();
            for (&i, out) in run_indices.iter().zip(executed) {
                results[i] = Some(out);
            }

            // Emit and record results in the model's original call order.
            for (i, call) in parallel_calls.iter().enumerate() {
                if let Some(msg) = &blocked[i] {
                    push_tool_result(config.api_messages, &call.id, &call.name, msg);
                    continue;
                }
                let Some(tool_outcome) = results[i].take() else {
                    continue;
                };
                if !tool_outcome.ui_chunk.is_empty() {
                    upsert_terminal_ui_chunk(&mut final_full_response, &tool_outcome.ui_chunk);
                    emit_turn_chat_token(&config, tool_outcome.ui_chunk.clone());
                    track_stream_chunk(&config, &tool_outcome.ui_chunk, None);
                }
                push_tool_result(
                    config.api_messages,
                    &call.id,
                    &call.name,
                    &tool_outcome.tool_result,
                );
                if call.name == "read_file" && is_access_denied_result(&tool_outcome.tool_result) {
                    if let Some(path) = read_file_path_arg(&call.arguments) {
                        denied_paths.insert(resolve_abs(&path, config.project_path));
                        denied_paths.insert(path);
                    }
                } else {
                    round_had_real_explore = true;
                }
                note_failure(&mut last_failure, &call.name, &tool_outcome.tool_result);
                if let Some(SideEffect::FileRead { path, content }) = &tool_outcome.side_effect {
                    let abs = resolve_abs(path, config.project_path);
                    read_paths.insert(abs.clone());
                    file_cache_insert(&mut file_cache, abs.clone(), content.clone());
                    if let Some(range) = parse_read_result_range(&tool_outcome.tool_result) {
                        read_coverage.entry(abs.clone()).or_default().push(range);
                    }
                    edit_fail_counts.remove(&abs);
                    needs_reread.remove(&abs);
                }
                if let Some(SideEffect::PageScreenshot { tag }) = &tool_outcome.side_effect {
                    let tag = tag.clone();
                    drop_prior_page_shots(config.api_messages);
                    inject_page_screenshot(&mut config, &tag).await;
                }
            }

            wave_at += readonly_run;
            continue;
        }

        let sequential_calls = &tool_calls[wave_at..wave_at + 1];
        for call in sequential_calls {
            if config.cancel.is_cancelled() {
                break 'outer;
            }

            if is_web_lookup(&call.name) {
                if web_lookups >= MAX_WEB_LOOKUPS_PER_TURN {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        ENOUGH_RESEARCH,
                    );
                    continue;
                }
                web_lookups += 1;
            }

            if call.name == "read_file" {
                if let Some(path) = read_file_path_arg(&call.arguments) {
                    let abs = resolve_abs(&path, config.project_path);
                    if denied_paths.contains(&abs) || denied_paths.contains(&path) {
                        push_tool_result(
                            config.api_messages,
                            &call.id,
                            &call.name,
                            &denied_path_retry_message(&path),
                        );
                        continue;
                    }
                }
            }

            // Loop guard: an identical read-only call cannot yield new information.
            // Block it with an actionable message instead of burning another result.
            if call.name == "plugin_search" && !allow_plugin_query(&call.arguments) {
                push_tool_result(config.api_messages, &call.id, &call.name, SEARCH_LIMIT);
                continue;
            }
            if call.name == "plugin_run" {
                let key = duplicate_call_key(&call.name, &call.arguments);
                if !plugin_run_keys.insert(key) {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        "This exact plugin call already ran. Reuse its result or provide the next page cursor.",
                    );
                    continue;
                }
            }
            if DEDUPED_READONLY_TOOLS.contains(&call.name.as_str()) {
                let key = duplicate_call_key(&call.name, &call.arguments);
                if !executed_readonly_calls.insert(key) {
                    let msg = duplicate_call_message(&call.name);
                    push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                    continue;
                }
                // Paging through a file produces a different key every time, so exact-argument
                // dedup never catches it. Compare line coverage instead.
                if call.name == "read_file" {
                    if let Some((path, start, end)) = read_file_range_args(&call.arguments) {
                        let abs = resolve_abs(&path, config.project_path);
                        let covered = read_coverage
                            .get(&abs)
                            .is_some_and(|seen| seen.iter().any(|(s, e)| *s <= start && *e >= end));
                        if covered && !needs_reread.contains(&abs) {
                            let msg = format!(
                                "DUPLICATE READ BLOCKED: lines {}-{} of '{}' are already in this conversation and the file has not changed since. \
                                 Scroll back to the earlier read_file result, or read a range you have not seen yet.",
                                start,
                                if end == usize::MAX { "end".to_string() } else { end.to_string() },
                                path
                            );
                            push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                            continue;
                        }
                    }
                }
            }

            let call_key = format!(
                "{mutation_epoch}\u{1}{}",
                duplicate_call_key(&call.name, &call.arguments)
            );
            let seen = call_counts.get(&call_key).copied().unwrap_or(0);
            if seen >= 2 {
                let msg = "This exact call already ran and nothing has changed since. It was not run again. Use the earlier result, or change the arguments. A later edit or command makes this call valid again.";
                push_tool_result(config.api_messages, &call.id, &call.name, msg);
                note_failure(&mut last_failure, &call.name, msg);
                call_counts.insert(call_key.clone(), seen + 1);
                continue;
            }

            if call.name == "update_todos" {
                todos_set = true;
            }

            if call.name == "wait" {
                wait_calls += 1;
                if wait_calls > MAX_WAIT_CALLS_PER_TURN {
                    let msg = format!(
                        "BLOCKED: wait was called {} times this turn. Poll once more with read_terminal if needed, then continue or call finish.",
                        MAX_WAIT_CALLS_PER_TURN
                    );
                    push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                    continue;
                }
            }

            let mut tool_hint: Option<String> = None;
            if call.name == "edit_file" || call.name == "apply_patch" {
                let target = primary_edit_target(&call.name, &call.arguments).unwrap_or_default();
                    if !target.is_empty() {
                        let abs = resolve_abs(&target, config.project_path);
                        if needs_reread.contains(&abs) {
                            let fails = edit_fail_counts.get(&abs).copied().unwrap_or(0);
                            let hint_msg = format!(
                                "BLOCKED: edit_file on '{}' failed {} time(s) this turn. \
                                 Call read_file on it now (required), then retry with a unique SEARCH block from the latest content.",
                                target, fails.max(1)
                            );
                            push_tool_result(config.api_messages, &call.id, &call.name, &hint_msg);
                            let ui = format!("\n<tool_result>\n[edit_file] {}\n</tool_result>\n", hint_msg);
                            emit_turn_chat_token(&config, ui.clone());
                            final_full_response.push_str(&ui);
                            continue;
                        }
                        if !read_paths.contains(&abs) && std::path::Path::new(&abs).exists() {
                            tool_hint = Some(format!(
                                "Hint: you have not read '{}' this turn. Call read_file first if the edit fails.",
                                target
                            ));
                        }
                    }
            }

            // Serve unchanged full-file reads from the turn cache when possible.
            if call.name == "read_file" {
                if let Ok(args_val) = serde_json::from_str::<Value>(&call.arguments) {
                    let path = args_val.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let has_range = args_val.get("start_line").is_some()
                        || args_val.get("end_line").is_some();
                    if !path.is_empty() && !has_range {
                        let abs = resolve_abs(path, config.project_path);
                        if !needs_reread.contains(&abs) {
                            if let Some(cached) = file_cache.get(&abs) {
                                let cap = crate::agent::tools::files::MAX_READ_CHARS;
                                let display = if cached.chars().count() > cap {
                                    let head: String = cached.chars().take(cap).collect();
                                    format!(
                                        "{}\n\n[truncated — file longer than {cap} chars; call read_file again with start_line/end_line to see more]\n\
                                         [served from turn cache]",
                                        head
                                    )
                                } else {
                                    format!("{}\n\n[served from turn cache — content unchanged since last read/write]", cached)
                                };
                                let ui = format!("\n<cat>{}</cat>\n", path);
                                upsert_terminal_ui_chunk(&mut final_full_response, &ui);
                                emit_turn_chat_token(&config, ui.clone());
                                track_stream_chunk(&config, &ui, None);
                                push_tool_result(config.api_messages, &call.id, &call.name, &display);
                                if let Some(range) = parse_read_result_range(cached) {
                                    read_coverage.entry(abs.clone()).or_default().push(range);
                                }
                                read_paths.insert(abs.clone());
                                edit_fail_counts.remove(&abs);
                                continue;
                            }
                        }
                    }
                }
            }

            let ctx = ToolCtx {
                project_path: config.project_path,
                mode: config.mode,
                ui: crate::agent::tools::dispatch::ToolUi::Live(config.app_handle),
                agent_state: config.agent_state,
                client: config.client,
                api_key: tool_api_key(&config.proxy_ctx.provider, config.api_key, &call.name),
                cancel: config.cancel.clone(),
                index_state: config.index_state,
                mcp_state: config.mcp_state,
                pty_state: config.pty_state,
                turn_id: turn_id.clone(),
                conversation_id: conversation_id.clone(),
                sealed_project: config.sealed_project,
                allowed_tools: Some(allowed_tool_names.as_slice()),
            };

            if call.name == "finish" && !ending {
                push_tool_result(config.api_messages, &call.id, &call.name, "Review this batch's results before finishing.");
                continue;
            }
            let tool_outcome = dispatch::execute_tool_safe(&call.name, &call.arguments, &ctx).await;
            if matches!(call.name.as_str(), "run_terminal" | "read_lints" | "inspect_runtime" | "screenshot_page") {
                verification_due = false;
            }

            // Writing to disk can change what read-only tools would return, so repeated
            // reads become legitimate again.
            if tool_invalidates_reads(&call.name, &tool_outcome.tool_result) {
                executed_readonly_calls.clear();
                read_coverage.clear();
                round_had_write = true;
                if !tool_outcome.tool_result.starts_with("ERROR:") {
                    mutation_epoch = mutation_epoch.saturating_add(1);
                }
            }

            if call.name == "read_file" {
                if let (Some((path, _, _)), Some(range)) = (
                    read_file_range_args(&call.arguments),
                    parse_read_result_range(&tool_outcome.tool_result),
                ) {
                    let abs = resolve_abs(&path, config.project_path);
                    read_coverage.entry(abs).or_default().push(range);
                }
            }

            if !tool_outcome.ui_chunk.is_empty() {
                upsert_terminal_ui_chunk(&mut final_full_response, &tool_outcome.ui_chunk);
                emit_turn_chat_token(&config, tool_outcome.ui_chunk.clone());
                track_stream_chunk(&config, &tool_outcome.ui_chunk, None);
            }

            let mut content = tool_outcome.tool_result.clone();
            if let Some(hint) = tool_hint {
                content = format!("{}\n\n{}", hint, content);
            }
            note_failure(&mut last_failure, &call.name, &content);
            if call.name == "run_terminal" && tool_result_looks_failed(&content) {
                shell_fail_n += 1;
                if shell_fail_n >= 4 {
                    content.push_str(
                        "\n\nThe shell keeps failing. Do not retry a missing program with small variants. Install it, pick a command that exists in CURRENT CONTEXT, or finish the task with file tools.",
                    );
                }
            } else if call.name == "run_terminal" {
                shell_fail_n = 0;
            }
            push_tool_result(config.api_messages, &call.id, &call.name, &content);

            if call.name == "read_file" && is_access_denied_result(&content) {
                if let Some(path) = read_file_path_arg(&call.arguments) {
                    denied_paths.insert(resolve_abs(&path, config.project_path));
                    denied_paths.insert(path);
                }
            } else {
                round_had_real_explore = true;
            }

            let raw = tool_outcome.tool_result.as_str();
            let _ = note_repeat(&mut call_counts, &call_key);

            // Track failed edits so we force a re-read before the next attempt.
            if (call.name == "edit_file" || call.name == "apply_patch")
                && (raw.starts_with("ERROR:") || raw.starts_with("BLOCKED:"))
            {
                if let Some(target) = primary_edit_target(&call.name, &call.arguments) {
                    let abs = resolve_abs(&target, config.project_path);
                    let fails = edit_fail_counts.entry(abs.clone()).or_insert(0);
                    *fails += 1;
                    file_cache.remove(&abs);
                    needs_reread.insert(abs);
                }
            }

            if let Some(effect) = tool_outcome.side_effect {
                match effect {
                    SideEffect::FileRead { path, content: file_content } => {
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.insert(abs.clone());
                        file_cache_insert(&mut file_cache, abs.clone(), file_content);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                    }
                    SideEffect::FileWritten { path, content: file_content } => {
                        wrote_files = true;
                        verification_due = true;
                        remember_edit(&mut edited_files, &path, config.project_path);
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.insert(abs.clone());
                        file_cache_insert(&mut file_cache, abs.clone(), file_content);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                    }
                    SideEffect::FilesWritten { files } => {
                        wrote_files = true;
                        verification_due = true;
                        for (path, file_content) in files {
                            remember_edit(&mut edited_files, &path, config.project_path);
                            let abs = resolve_abs(&path, config.project_path);
                            read_paths.insert(abs.clone());
                            file_cache_insert(&mut file_cache, abs.clone(), file_content);
                            edit_fail_counts.remove(&abs);
                            needs_reread.remove(&abs);
                        }
                    }
                    SideEffect::FileDeleted { path } => {
                        wrote_files = true;
                        verification_due = true;
                        remember_edit(&mut edited_files, &path, config.project_path);
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.remove(&abs);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                        file_cache.remove(&abs);
                    }
                    SideEffect::Finished { summary } => {
                        finished_signal = Some(summary.unwrap_or_default());
                    }
                    SideEffect::PageScreenshot { tag } => {
                        drop_prior_page_shots(config.api_messages);
                        inject_page_screenshot(&mut config, &tag).await;
                    }
                }
            }
        }
            wave_at += 1;
        }

        remind_helpers_running(
            &config,
            &conversation_id,
            &mut final_full_response,
            &mut helper_wait_reminded,
        );

        if !tool_calls.is_empty()
            && status_text.is_none()
            && !outcome.content.trim().is_empty()
            && !status_format_rejected
        {
            status_format_rejected = true;
            config.api_messages.push(json!({
                "role": "user",
                "content": "Progress line rejected. Required format: exactly one line, 2 to 6 words, starts with a verb, no Let me, Now, I'll, I will, Let's, or Based on. Example: Checking the sidebar layout.",
            }));
        }

        if finished_signal.is_some() {
            if hold_for_helpers(
                &mut config,
                &conversation_id,
                &mut final_full_response,
                &mut helper_wait_reminded,
                &mut helper_hold_nudged,
            )
            .await
            {
                finished_signal = None;
                continue;
            }
            if config.cancel.is_cancelled() {
                break;
            }
            if mega_cook && !mega_cook_final {
                mega_cook_final = true;
                finished_signal = None;
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "Mega cook: you called finish. Check the original request against the work, tests, and helper results. If anything is unfinished or unverified, keep working. Use check_done with concrete evidence before you finish again."
                }));
                streaming::emit_chat_status(
                    config.app_handle,
                    json!({ "phase": "model", "label": "Mega cook", "conversationId": conversation_id }),
                );
                continue;
            }
            break;
        }

        if mega_cook
            && mega_cook_checks < 8
            && loop_count >= 3
            && loop_count % 3 == 0
        {
            mega_cook_checks += 1;
            logging::note("continue: mega cook mid-turn check");
            config.api_messages.push(json!({
                "role": "user",
                "content": "Mega cook: sanity check the last steps against the original request. Name anything unfinished, untested, skipped, or claimed without evidence. If any of that is true, keep working with tools. Do not call finish until the request is actually done and checked."
            }));
            streaming::emit_chat_status(
                config.app_handle,
                json!({ "phase": "model", "label": "Mega cook", "conversationId": conversation_id }),
            );
        }

        if round_had_write {
            consecutive_readonly_rounds = 0;
        } else if !round_had_real_explore {
            // Denied-path / duplicate-only rounds do not count toward the explore cap.
        } else {
            consecutive_readonly_rounds += 1;
            let hard_stop = if mega_cook {
                readonly_hard_stop_after(config.mode).saturating_add(16)
            } else {
                readonly_hard_stop_after(config.mode)
            };
            if consecutive_readonly_rounds >= hard_stop {
                if hold_for_helpers(
                    &mut config,
                    &conversation_id,
                    &mut final_full_response,
                    &mut helper_wait_reminded,
                    &mut helper_hold_nudged,
                )
                .await
                {
                    consecutive_readonly_rounds = 0;
                    continue;
                }
                if config.cancel.is_cancelled() {
                    break;
                }
                logging::note(&format!(
                    "stop: {consecutive_readonly_rounds} read-only rounds in a row"
                ));
                break;
            }
        }

        prune_turn_api_history(
            config.api_messages,
            &mut read_coverage,
            &mut executed_readonly_calls,
            loop_count,
        );
    }

    if let Some(ref summary) = finished_signal {
        if !summary.trim().is_empty() && !final_full_response.contains(summary.as_str()) {
            final_full_response.push_str(summary);
            final_full_response.push('\n');
            let chunk = format!("{}\n", summary);
            emit_turn_chat_token(&config, chunk.clone());
            track_stream_chunk(&config, &chunk, None);
        }
    }

    // Page JPEGs stay in the model follow-up (`inject_page_screenshot`) and the
    // live Browser pane. Putting them in the assistant transcript froze the UI
    // (100k+ character data URLs on every save and render).

    // `chat_complete` (with stats) is emitted from `send_chat_message` after the turn returns.

    ram_debug::snapshot(
        "turn_end",
        &format!(
            "loops={loop_count} wrote_files={wrote_files} resp_chars={} {} {}",
            final_full_response.len(),
            ram_debug::digest_messages(config.api_messages),
            ram_debug::digest_file_cache(&file_cache),
        ),
    );

    Ok(AgentTurnOutcome {
        response_text: final_full_response,
        loop_count,
        interrupt_error,
        wrote_files,
        steer_marks,
    })
}

const MAX_WEB_LOOKUPS_PER_TURN: usize = 6;
const ENOUGH_RESEARCH: &str = "Enough research this turn. Implement the files the user asked for now. Do not search or visit more pages.";

#[cfg(test)]
mod file_cache_tests {
    use super::markup::upsert_media_chunk;
    use super::policy::*;
    use super::*;

    #[test]
    fn file_cache_drops_largest_when_over_cap() {
        let mut cache = HashMap::new();
        let big = "a".repeat(MAX_FILE_CACHE_BYTES / 2 + 1024);
        file_cache_insert(&mut cache, "a.rs".into(), big.clone());
        file_cache_insert(&mut cache, "b.rs".into(), big.clone());
        file_cache_insert(&mut cache, "c.rs".into(), "tiny".into());
        let total: usize = cache.values().map(|s| s.len()).sum();
        assert!(total <= MAX_FILE_CACHE_BYTES);
        assert!(cache.contains_key("c.rs"));
        assert!(cache.len() <= 2);
    }

    #[test]
    fn generated_images_append_until_the_same_id_is_revised() {
        let mut text = String::new();
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"a\">one</generated_image>",
        );
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"b\">two</generated_image>",
        );
        assert!(text.contains("one") && text.contains(">two<"));
        upsert_media_chunk(
            &mut text,
            "<generated_image media_id=\"b\">three</generated_image>",
        );
        assert!(text.contains("one"));
        assert!(text.contains("three"));
        assert!(!text.contains(">two<"));
    }

    #[test]
    fn a_length_dump_with_no_tools_must_retry_instead_of_ending_the_turn() {
        assert!(empty_length_needs_tool(Some("length"), 0, false));
        assert!(empty_length_needs_tool(Some("length"), 1, false));
        assert!(!empty_length_needs_tool(Some("length"), 2, false));
        assert!(!empty_length_needs_tool(Some("stop"), 0, false));
        assert!(!empty_length_needs_tool(Some("length"), 0, true));
    }

    #[test]
    fn a_failed_tool_is_recorded_by_name() {
        let mut recorded = String::new();
        note_failure(&mut recorded, "read_file", "ERROR: missing path");
        assert!(recorded.contains("read_file"), "{recorded}");
        assert!(recorded.contains("missing path"), "{recorded}");
        note_failure(&mut recorded, "grep", "found 3 matches");
        assert!(recorded.contains("read_file"), "a success must not wipe the failed tool");
    }

    #[test]
    fn a_dropped_turn_retries_once_then_keeps_the_partial_reply() {
        assert_eq!(policy::stream_drop_action(2, true, false, false), StreamDrop::Retry);
        assert_eq!(policy::stream_drop_action(2, true, true, false), StreamDrop::KeepPartial);
        assert_eq!(policy::stream_drop_action(1, false, true, false), StreamDrop::FailTurn);
        assert_eq!(policy::stream_drop_action(1, false, false, true), StreamDrop::FailTurn);
    }

    #[test]
    fn goal_and_loop_wait_out_a_provider_error() {
        assert!(durable_user_turn("Ship it\n\n<goal>Do not stop</goal>"));
        assert!(durable_user_turn("<loop>Keep working</loop>"));
        assert!(durable_user_turn("<agent_continue>The goal is not done</agent_continue>"));
        assert!(!durable_user_turn("Fix the login button"));

        let first = provider_retry(true, 0, 0, false, 1, false, "API error 502").unwrap();
        assert_eq!(first.delay_ms, 2_000);
        assert!(provider_retry(true, 4 * 60 * 1000, 9, false, 1, false, "502").is_ok());
        assert!(matches!(
            provider_retry(true, 5 * 60 * 1000, 12, false, 1, false, "502"),
            Err(StreamDrop::FailTurn)
        ));
        assert!(matches!(
            provider_retry(false, 0, 1, false, 1, false, "502"),
            Err(StreamDrop::FailTurn)
        ));
        assert!(matches!(
            provider_retry(true, 0, 0, false, 1, false, "401 unauthorized"),
            Err(StreamDrop::FailTurn)
        ));
        assert!(matches!(
            provider_retry(true, 0, 0, true, 3, false, "401 unauthorized"),
            Err(StreamDrop::KeepPartial)
        ));
        let quiet = provider_retry(true, 0, 0, false, 1, false, "empty response, no tool call").unwrap();
        assert_eq!(quiet.label, "Model didn't respond, retrying");
    }
}

#[cfg(test)]
mod reply_dedupe_tests {
    use super::*;

    #[test]
    fn plugin_lookup_only_receives_a_shape_token() {
        use streaming::LlmProvider;
        assert_eq!(tool_api_key(&LlmProvider::Shape, "session", "plugin_list"), "session");
        assert_eq!(tool_api_key(&LlmProvider::OpenRouter, "provider", "plugin_list"), "");
    }

    #[test]
    fn hidden_tool_output_and_reasoning_do_not_count_as_an_answer() {
        let answer = "Your connected apps are Google Calendar, Gmail, Slack, Linear, and GitHub.";
        let hidden = format!("<think>{answer}</think>\n<plugin_call slug=\"plugin_list\">{answer}</plugin_call>");
        assert!(!is_repeat_prose(&hidden, answer));
        assert!(needs_visible_reply(&hidden, ""));
        assert!(needs_visible_reply(&hidden, "<result> </result>"));
        assert!(needs_visible_reply(&hidden, "Let me check."));
        assert!(!needs_visible_reply(&hidden, answer));
        assert!(!needs_visible_reply("<plugin_connect>Authorize</plugin_connect>", ""));
    }

    #[test]
    fn empty_finish_does_not_swallow_accompanying_prose() {
        let call = |args: Value| streaming::ToolCall {
            name: "finish".into(),
            id: "done".into(),
            arguments: args.to_string(),
        };
        assert!(!has_finish_summary(&[call(json!({}))]));
        assert!(!has_finish_summary(&[call(json!({"summary":"<result></result>"}))]));
        assert!(has_finish_summary(&[call(json!({"summary":"Slack"}))]));
    }

    #[test]
    fn restated_answer_is_repeat_prose() {
        let first = "Design mode lives in Visual mode. Switch with the mode selector.";
        let again = "Design mode lives in Visual mode. Switch with the mode selector.\n\nNothing more to do here.";
        assert!(is_repeat_prose(first, first));
        assert!(is_repeat_prose(again, first));
    }

    #[test]
    fn coda_after_answer_is_redundant() {
        let first = "Design mode lives in Visual mode. Switch with the mode selector.";
        let coda = "Nothing more to do here — that was a question, not a change request. The answer is up above.";
        assert!(is_redundant_coda(first, coda));
        assert!(is_redundant_coda("", coda));
        assert!(is_redundant_coda("", "There's nothing left to do."));
        assert!(!is_redundant_coda("", "The restaurant is open until 10."));
    }
}

#[cfg(test)]
mod loop_guard_tests {
    use super::markup::primary_edit_target;
    use super::policy::tool_invalidates_reads;

    #[test]
    fn status_calls_do_not_count_as_writes() {
        assert!(!tool_invalidates_reads("git_status", "ok"));
        assert!(!tool_invalidates_reads("decide", "ok"));
        assert!(!tool_invalidates_reads("check_done", "ok"));
        assert!(!tool_invalidates_reads("load_skill", "ok"));
        assert!(tool_invalidates_reads("edit_file", "updated"));
        assert!(tool_invalidates_reads("git_commit", "committed"));
        assert!(!tool_invalidates_reads("git_status", "clean"));
        assert!(tool_invalidates_reads("run_terminal", "exit 0"));
        assert!(!tool_invalidates_reads("run_terminal", "BLOCKED: shell is off"));
    }

    #[test]
    fn identical_calls_count_across_other_work() {
        let mut counts = std::collections::HashMap::new();
        assert!(!super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
        assert!(!super::note_repeat(&mut counts, "read_file\u{1}src/app.ts"));
        assert!(!super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
        assert!(super::note_repeat(&mut counts, "run_terminal\u{1}npm test"));
    }

    #[test]
    fn recovery_names_the_files_without_claiming_nothing_changed() {
        let text = super::recovery_text(&["src/app.ts".into()], "ERROR: search block not found");
        assert!(text.contains("src/app.ts"));
        assert!(text.contains("search block not found"));
        assert!(text.contains("step limit"));
        assert!(!text.contains("same action"));
        assert!(!text.contains("No files were changed"));
        assert!(!text.contains("spending usage"));
        assert!(!super::recovery_text(&[], "").contains("No files were changed"));
    }

    #[test]
    fn patch_target_comes_from_the_header() {
        let patch = "*** Begin Patch\\n*** Update File: src/app.rs\\n@@\\n-a\\n+b\\n*** End Patch";
        let args = format!(r#"{{"input":"{patch}"}}"#);
        assert_eq!(
            primary_edit_target("apply_patch", &args).as_deref(),
            Some("src/app.rs")
        );
        assert_eq!(
            primary_edit_target("edit_file", r#"{"target_file":"src/main.rs"}"#).as_deref(),
            Some("src/main.rs")
        );
    }
}
