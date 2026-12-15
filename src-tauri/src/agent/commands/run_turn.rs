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
use policy::{file_cache_insert, MAX_CONSECUTIVE_EDIT_FAILURES, NUDGE_CONCISE_USER_REPLY, VACUOUS_VERIFY_MARKER, NUDGE_FALSE_GREEN, NUDGE_IMPLEMENT_THE_PATCH, NUDGE_REASONING_ONLY, NUDGE_ASK_REASONING_ONLY, empty_length_needs_tool, NUDGE_START_EDITING, readonly_nudge_after, readonly_hard_stop_after, DEDUPED_READONLY_TOOLS, tool_invalidates_reads, MAX_WAIT_CALLS_PER_TURN, duplicate_call_key, read_file_range_args, parse_read_result_range, duplicate_call_message, read_file_path_arg, is_access_denied_result, denied_path_retry_message, looks_like_premature_success, NUDGE_PREMATURE, note_repeat, request_text, named_request_paths, narrow_change, scope_refusal, concrete_check, remember_edit, recovery_text, note_failure, tool_error_stops_run, StreamDrop, stream_drop_action, looks_like_patch_plan_stall, is_repeat_prose, is_redundant_coda, tool_result_looks_failed, has_substantive_text, has_written_summary, record_usage, force_text_response};
use markup::{is_web_lookup, prune_turn_api_history, primary_edit_target, push_tool_result, drop_prior_page_shots, inject_page_screenshot, append_persisted_think, track_stream_chunk, resolve_abs, upsert_terminal_ui_chunk, clip_text};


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

pub async fn run_agent_turn(mut config: AgentTurnConfig<'_>) -> Result<AgentTurnOutcome, AppError> {
    let mut loop_count = 0usize;
    let mut total_input_tokens = 0usize;
    let mut total_output_tokens = 0usize;
    let mut read_paths: HashSet<String> = HashSet::new();
    let mut edit_fail_counts: HashMap<String, usize> = HashMap::new();
    let mut needs_reread: HashSet<String> = HashSet::new();
    let mut file_cache: HashMap<String, String> = HashMap::new();
    let mut executed_readonly_calls: HashSet<String> = HashSet::new();
    let mut plugin_search_used = false;
    let mut plugin_run_keys: HashSet<String> = HashSet::new();
    // Line ranges already returned for each file this turn.
    let mut read_coverage: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
    let mut wait_calls = 0usize;
    let mut web_lookups = 0usize;
    let mut final_full_response = String::new();
    let mut finished_signal: Option<String> = None;
    let mut ended_with_text_completion = false;
    let mut interrupt_error: Option<String> = None;
    let mut wrote_files = false;
    let mut empty_response_retried = false;
    let mut stream_drop_retried = false;
    let mut incomplete_text_nudged = false;
    let mut false_green_nudged = false;
    let mut saw_vacuous_verification = false;
    let mut reasoning_only_nudged = false;
    let mut consecutive_readonly_rounds = 0usize;
    let mut explore_nudge_sent = false;
    let mut length_retried = false;
    let mut any_tool = false;
    let mut only_shallow = true;
    let mut shallow_nudge_sent = false;
    let mut finish_nudge_sent = false;
    let mut repeat_key = String::new();
    let mut repeat_n = 0usize;
    let mut error_key = String::new();
    let mut error_n = 0usize;
    let mut shell_fail_n = 0usize;
    let mut stuck = false;
    let mut last_round_failed = false;
    let mut truncated_retries = 0usize;
    let mut denied_paths: HashSet<String> = HashSet::new();
    let mut call_counts: HashMap<String, usize> = HashMap::new();
    let mut premature_nudged = false;
    let mut plan_nudged = false;
    let mut saved_plan = false;
    let mut saw_concrete_check = false;
    let mut scope_blocks = 0usize;
    let mut edited_files: Vec<String> = Vec::new();
    let mut last_failure = String::new();
    let request = request_text(config.api_messages);
    let named_paths = named_request_paths(&request);
    let narrow = narrow_change(&request);
    let allow_test_files = request.to_ascii_lowercase().contains("test");

    let turn_id = config.proxy_ctx.turn_id.clone();
    let conversation_id = config.proxy_ctx.conversation_id.clone();
    crate::agent::parent_resume::set_parent_turn_active(conversation_id.as_deref(), true);
    struct ParentTurnGuard {
        id: Option<String>,
    }
    impl Drop for ParentTurnGuard {
        fn drop(&mut self) {
            crate::agent::parent_resume::set_parent_turn_active(self.id.as_deref(), false);
        }
    }
    let _parent_guard = ParentTurnGuard {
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
    let mut pack_sig = String::new();

    'outer: loop {
        if config.cancel.is_cancelled() {
            logging::info("chat", "Cancelled by user");
            break;
        }
        if loop_count >= config.max_loops {
            logging::warn(
                "chat",
                &format!("Hit max tool-loop iterations ({}), pausing", config.max_loops),
            );
            let note = format!("\n\n{}\n", recovery_text(&edited_files, &last_failure));
            final_full_response.push_str(&note);
            emit_turn_chat_token(&config, note.clone());
            break;
        }
        loop_count += 1;
        config.proxy_ctx.refresh_request_id();
        ram_debug::snapshot(
            "turn_loop",
            &format!(
                "loop={}/{} readonly_streak={} final_resp_chars={} {} {}",
                loop_count,
                config.max_loops,
                consecutive_readonly_rounds,
                final_full_response.len(),
                ram_debug::digest_messages(config.api_messages),
                ram_debug::digest_file_cache(&file_cache),
            ),
        );

        if let Some(cid) = conversation_id.as_deref() {
            let updates = crate::agent::parent_resume::take_pending(cid);
            if !updates.is_empty() {
                let body = updates.join("\n\n");
                let content = if updates.len() == 1 && updates[0].contains("<subagent_update>") {
                    updates[0].clone()
                } else {
                    format!("<subagent_update>\n{body}\n</subagent_update>\nThe background work finished. Use this result and reply to the user. Do not stay silent, and do not wait for another thread unless you still need it.")
                };
                config.api_messages.push(json!({
                    "role": "user",
                    "content": content,
                }));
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
                let steer = crate::agent::tools::schema::SteerPacks {
                    workspace: packs.workspace,
                    plugins: packs.plugins,
                    browse: packs.browse,
                    web: packs.web,
                    git: packs.git,
                    terminal: packs.terminal,
                    media: packs.media,
                    reverse: packs.reverse,
                    mods: packs.mods,
                    explore: packs.explore,
                    git_write: packs.git_write,
                    hint: String::new(),
                };
                let family = model_router::model_family(config.model);
                live_tools = if config.mode.eq_ignore_ascii_case("agent") {
                    crate::agent::tools::schema::apply_talk_tools(
                        crate::agent::tools::schema::apply_steer_packs(
                            crate::agent::tools::schema::stable_tools(family),
                            &steer,
                        ),
                    )
                } else {
                    crate::agent::tools::schema::assemble_tools(
                        family,
                        &steer,
                        config.mode,
                        config.agent_state.chat_memory_enabled(),
                    )
                };
                if config.agent_state.review_adversarial_enabled() {
                    crate::agent::tools::schema::include_adversarial_review(&mut live_tools);
                }
                pack_sig = sig;
            }
        }
        if crate::agent::subagents::spawn_depth(conversation_id.as_deref()) >= 2 {
            crate::agent::tools::schema::strip_spawn_subagent(&mut live_tools);
        }
        let allowed_tool_names = crate::agent::tools::schema::listed_tool_names(&live_tools);

        let outcome = match streaming::stream_chat_with_retry(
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
            Ok(o) => o,
            Err(e) => {
                logging::warn(
                    "chat",
                    &format!("Stream failed on loop {}: {}", loop_count, e),
                );
                match stream_drop_action(
                    loop_count,
                    !final_full_response.trim().is_empty(),
                    stream_drop_retried,
                    config.cancel.is_cancelled(),
                ) {
                    StreamDrop::Retry => {
                        stream_drop_retried = true;
                        loop_count = loop_count.saturating_sub(1);
                        logging::warn("chat", "Dropped model stream — retrying the turn once");
                        continue;
                    }
                    StreamDrop::KeepPartial => {
                        // Keep the tool transcript for the user, but mark the turn as
                        // failed so the UI shows an error card (tool_result tags are hidden).
                        interrupt_error = Some(e.to_string());
                        break 'outer;
                    }
                    StreamDrop::FailTurn => return Err(e),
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
        total_input_tokens += outcome.input_tokens;
        total_output_tokens += outcome.output_tokens;
        append_persisted_think(&mut final_full_response, outcome.reasoning.as_deref());

        if config.cancel.is_cancelled() {
            break;
        }

        // Provider signaled failure (common with Gemini via OpenRouter while emitting
        // a huge tool-arg payload). Retry once with tools still enabled — do not fall
        // through to a tool-less synthesis that invents design concepts as prose.
        let finish_failed = outcome.finish_reason.as_deref() == Some("error");
        if finish_failed && outcome.tool_calls.is_empty() {
            if !empty_response_retried {
                empty_response_retried = true;
                loop_count = loop_count.saturating_sub(1);
                logging::warn(
                    "chat",
                    "Provider finish_reason=error with no tool calls — retrying once with tools",
                );
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Retrying after model error", "conversationId": conversation_id }),
                );
                continue;
            }
            interrupt_error = Some(format!(
                "The model ({}) failed while preparing tools. Try again or pick a different model.",
                config.model
            ));
            break 'outer;
        }

        if !outcome.content.is_empty() {
            // Final answers always land in the reply. Brief mid-tool checkpoints
            // (Cursor-style sanity notes) also surface; long essays stay API-only.
            if outcome.tool_calls.is_empty() || streaming::is_brief_checkpoint(&outcome.content) {
                if !is_repeat_prose(&final_full_response, &outcome.content)
                    && !is_redundant_coda(&final_full_response, &outcome.content)
                {
                    if !outcome.tool_calls.is_empty() && !final_full_response.ends_with('\n') {
                        final_full_response.push('\n');
                    }
                    final_full_response.push_str(&outcome.content);
                    if !outcome.tool_calls.is_empty() {
                        final_full_response.push_str("\n\n");
                    }
                }
            }
        }

        if outcome.content.trim().is_empty()
            && outcome.tool_calls.is_empty()
            && !outcome.had_reasoning
            && outcome.output_tokens == 0
        {
            if loop_count == 1 && config.emit_complete && !empty_response_retried {
                // Providers occasionally return a blank first completion; retry once
                // before surfacing an error to the user.
                empty_response_retried = true;
                loop_count = 0;
                logging::warn("chat", "Empty model response on first loop — retrying once");
                continue;
            }
            if loop_count <= 1 && config.emit_complete {
                // `send_chat_message` emits chat_complete (with the error) for us.
                return Err(AppError::Message(format!(
                    "The model ({}) returned an empty response. Try again or pick a different model.",
                    config.model
                )));
            }
            break;
        }

        // Empty content and no tools: a length-limited think dump used to `break`
        // here, so the later length retry never ran and the turn died with 0 tools.
        if outcome.content.trim().is_empty() && outcome.tool_calls.is_empty() {
            if empty_length_needs_tool(
                outcome.finish_reason.as_deref(),
                length_retried,
                config.cancel.is_cancelled(),
            ) {
                length_retried = true;
                logging::info("chat", "Length limit with no tool call — dropping the dump and requiring a tool");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last reply used the whole output budget on thinking and called no tools. Do not continue that text. Call one tool now.",
                }));
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Hit output limit — retrying", "conversationId": conversation_id }),
                );
                continue;
            }
            if outcome.had_reasoning
                && !reasoning_only_nudged
                && !config.cancel.is_cancelled()
                && loop_count < config.max_loops
            {
                reasoning_only_nudged = true;
                let nudge = if config.mode.eq_ignore_ascii_case("ask") {
                    NUDGE_ASK_REASONING_ONLY
                } else {
                    NUDGE_REASONING_ONLY
                };
                logging::info(
                    "chat",
                    &format!(
                        "Reasoning-only stop in {} mode — nudging model to continue",
                        config.mode
                    ),
                );
                config.api_messages.push(json!({
                    "role": "user",
                    "content": nudge,
                }));
                streaming::emit_chat_status(
                    &config.app_handle,
                    json!({ "phase": "model", "label": "Continuing", "conversationId": conversation_id }),
                );
                continue;
            }
            break;
        }

        // OpenCode/Claude send tool_calls with empty content. Storing a Flash plan
        // essay here re-bills tens of thousands of tokens on every later loop.
        let stored_content = if !outcome.tool_calls.is_empty() {
            if streaming::is_brief_checkpoint(&outcome.content) {
                Value::String(outcome.content.clone())
            } else {
                Value::Null
            }
        } else if outcome.content.is_empty() {
            Value::Null
        } else {
            Value::String(outcome.content.clone())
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

        if !outcome.tool_calls.is_empty() {
            any_tool = true;
            for call in &outcome.tool_calls {
                if !matches!(call.name.as_str(), "read_file" | "list_dir" | "search_files") {
                    only_shallow = false;
                }
            }
        }

        if outcome.tool_calls.is_empty() {
            if any_tool && only_shallow && !shallow_nudge_sent && !config.cancel.is_cancelled() {
                shallow_nudge_sent = true;
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "You only looked at files. If this request is an overview, where something lives, the shape of a file, a checklist, a choice for the user, a check that the answer is backed by evidence, a crash, a plan, or which tests cover a file, call load_tools for that pack if needed and then that tool. Do not answer from the file read alone.",
                }));
                continue;
            }
            if !any_tool
                && !finish_nudge_sent
                && !outcome.content.trim().is_empty()
                && !config.cancel.is_cancelled()
            {
                finish_nudge_sent = true;
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "Call finish with the reply the user should see.",
                }));
                continue;
            }
            if outcome.finish_reason.as_deref() == Some("length")
                && !length_retried
                && !config.cancel.is_cancelled()
            {
                length_retried = true;
                // A cut-off essay is not progress. Drop it so the next call is a tool call.
                config.api_messages.pop();
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last reply was cut off before it did anything. Do not continue it. Call one tool now.",
                }));
                continue;
            }
            let content = outcome.content.trim();
            // A reply with text and no tool call is the end of the turn.
            // OpenAI's runner, Claude Code, and OpenCode all stop on that
            // structure: no tool call means the model handed the turn back.
            // Claude looks at the content blocks, not stop_reason. OpenCode
            // keeps going only when the message still has tool parts, even if
            // the provider said "stop". None of them read the sentence.
            // A failed tool and a cut-off reply are handled above from the
            // tool result and finish_reason, not from the prose.
            if saw_vacuous_verification
                && !false_green_nudged
                && !config.cancel.is_cancelled()
            {
                false_green_nudged = true;
                logging::info("chat", "Victory lap after vacuous tests — demanding real output");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_FALSE_GREEN,
                }));
                continue;
            }
            if last_round_failed
                && !incomplete_text_nudged
                && !config.cancel.is_cancelled()
            {
                incomplete_text_nudged = true;
                logging::info("chat", "Text-only reply after a failed tool — nudging to recover");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last command or edit failed. Do not stop and do not rewrite the whole file. Fix the lines that failed, or explain the blocker.",
                }));
                continue;
            }
            if !incomplete_text_nudged
                && !config.cancel.is_cancelled()
                && !wrote_files
                && looks_like_patch_plan_stall(content)
            {
                incomplete_text_nudged = true;
                logging::info("chat", "Patch plan was not applied — asking for the edit");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_IMPLEMENT_THE_PATCH,
                }));
                continue;
            }
            if !premature_nudged
                && !saw_concrete_check
                && looks_like_premature_success(content)
                && !config.cancel.is_cancelled()
            {
                premature_nudged = true;
                logging::info("chat", "Done claim without a passing check — asking for evidence");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_PREMATURE,
                }));
                continue;
            }
            if !saved_plan
                && !plan_nudged
                && crate::agent::decide::wants_plan_document(&request)
                && !config.cancel.is_cancelled()
            {
                plan_nudged = true;
                logging::info("chat", "Plan was written as chat — requiring save_plan");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "That prose is not the plan. Call save_plan now with the full plan. Do not create a markdown file. Do not stop until save_plan has run.",
                }));
                continue;
            }
            ended_with_text_completion = !content.is_empty();
            break;
        }

        if outcome.tool_calls.iter().any(|call| call.name == "save_plan") {
            saved_plan = true;
        }

        let tool_calls = outcome.tool_calls;
        let mut round_failed = false;

        // OpenCode: a length-capped step must not run truncated tool JSON.
        if outcome.finish_reason.as_deref() == Some("length") {
            let any_truncated = tool_calls.iter().any(|c| {
                serde_json::from_str::<Value>(&c.arguments).is_err()
            });
            if any_truncated {
                truncated_retries += 1;
                logging::info("chat", "Output limit cut off a tool call — not executing truncated arguments");
                for call in &tool_calls {
                    let truncated = serde_json::from_str::<Value>(&call.arguments).is_err();
                    let msg = if truncated {
                        "ERROR: Tool arguments were cut off by the output limit. Do not resend the whole file. Call edit_file with a small SEARCH/REPLACE for only the broken lines."
                    } else {
                        "ERROR: A sibling tool call was truncated, so this call was not run. Retry with a smaller edit."
                    };
                    push_tool_result(config.api_messages, &call.id, &call.name, msg);
                }
                last_round_failed = true;
                // OpenCode caps truncated-arg recovery; a fourth giant rewrite is a doom loop.
                if truncated_retries >= 4 {
                    config.api_messages.push(json!({
                        "role": "user",
                        "content": "Stop repeating that call. Reply with what you have, or name the blocker.",
                    }));
                    break 'outer;
                }
                continue;
            }
        }

        // A multi-call batch of read-only tools has no ordering dependencies, so
        // execute it concurrently instead of one call at a time. This is where
        // most of the "gathering context" latency in a turn comes from.
        let parallel_batch = tool_calls.len() > 1
            && tool_calls
                .iter()
                .all(|c| DEDUPED_READONLY_TOOLS.contains(&c.name.as_str()));

        if parallel_batch {
            if config.cancel.is_cancelled() {
                break 'outer;
            }

            // Streaming already announced the first tool while the call was parsed.

            // The duplicate-call / denied-path guards still apply per call.
            let mut plugin_search_in_batch = false;
            let mut web_budget = MAX_WEB_LOOKUPS_PER_TURN.saturating_sub(web_lookups);
            let blocked: Vec<Option<String>> = tool_calls
                .iter()
                .map(|call| {
                    if is_web_lookup(&call.name) {
                        if web_budget == 0 {
                            return Some(ENOUGH_RESEARCH.to_string());
                        }
                        web_budget -= 1;
                    }
                    if call.name == "plugin_search" {
                        if plugin_search_used || plugin_search_in_batch {
                            return Some(
                                "You already ran plugin_search this turn. plugin_run the recommended slug from that result exactly. Do not invent slugs. Do not web_search."
                                    .to_string(),
                            );
                        }
                        plugin_search_in_batch = true;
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
            if plugin_search_in_batch {
                plugin_search_used = true;
            }

            let ctxs: Vec<ToolCtx<'_>> = tool_calls
                .iter()
                .map(|_| ToolCtx {
                    project_path: config.project_path,
                    mode: config.mode,
                    app_handle: config.app_handle,
                    agent_state: config.agent_state,
                    client: config.client,
                    api_key: config.api_key,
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
                let call = &tool_calls[i];
                dispatch::execute_tool_safe(&call.name, &call.arguments, &ctxs[i])
            }))
            .await;

            let mut results: Vec<Option<ToolOutcome>> =
                tool_calls.iter().map(|_| None).collect();
            for (&i, out) in run_indices.iter().zip(executed) {
                results[i] = Some(out);
            }

            let mut round_had_real_explore = false;
            // Emit and record results in the model's original call order.
            for (i, call) in tool_calls.iter().enumerate() {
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
                if tool_result_looks_failed(&tool_outcome.tool_result) {
                    round_failed = true;
                }
                if concrete_check(&call.name, &call.arguments, &tool_outcome.tool_result) {
                    saw_concrete_check = true;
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

            // Prune only as overflow protection. Rewriting earlier tool results
            // busts the cached prompt prefix (Claude Code uses cache_edits instead).
            prune_turn_api_history(
                config.api_messages,
                &mut read_coverage,
                &mut executed_readonly_calls,
                loop_count,
            );

            // Skip explore counting when every call was a duplicate or denied retry.
            if !round_had_real_explore {
                last_round_failed = round_failed;
                continue;
            }
            consecutive_readonly_rounds += 1;
            let hard_stop = readonly_hard_stop_after(config.mode);
            if consecutive_readonly_rounds >= hard_stop {
                logging::warn(
                    "chat",
                    &format!(
                        "Read-only thrash after {} rounds — synthesizing reply",
                        consecutive_readonly_rounds
                    ),
                );
                if !has_substantive_text(&final_full_response) {
                    force_text_response(
                        &mut config,
                        &mut final_full_response,
                        &mut total_input_tokens,
                        &mut total_output_tokens,
                        NUDGE_CONCISE_USER_REPLY,
                    )
                    .await;
                }
                break 'outer;
            }
            if consecutive_readonly_rounds >= readonly_nudge_after(config.mode) && !explore_nudge_sent {
                explore_nudge_sent = true;
                logging::info("chat", "Read-only thrash — nudging model toward editing");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_START_EDITING,
                }));
            }
            last_round_failed = round_failed;
            continue;
        }

        let mut round_had_write = false;
        let mut round_had_real_explore = false;
        for call in tool_calls {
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
            if call.name == "plugin_search" {
                if plugin_search_used {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        "You already ran plugin_search this turn. plugin_run the recommended slug from that result exactly. Do not invent slugs. Do not web_search.",
                    );
                    continue;
                }
                plugin_search_used = true;
            }
            if call.name == "ask_user" && plugin_search_used {
                push_tool_result(
                    config.api_messages,
                    &call.id,
                    &call.name,
                    "Do not ask the user which plugin action to run. plugin_run the recommended slug from plugin_search now.",
                );
                continue;
            }
            if call.name == "plugin_run" {
                let slug = serde_json::from_str::<Value>(&call.arguments)
                    .ok()
                    .and_then(|v| {
                        v.get("slug")
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_ascii_uppercase())
                    })
                    .unwrap_or_default();
                let key = if slug.contains("LIST") {
                    format!("plugin_run\u{1}{slug}")
                } else {
                    duplicate_call_key(&call.name, &call.arguments)
                };
                if !plugin_run_keys.insert(key) {
                    push_tool_result(
                        config.api_messages,
                        &call.id,
                        &call.name,
                        "You already listed that. plugin_run the FETCH/HISTORY/GET slug with the id from that list. Do not list again.",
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

            if let Some(msg) = scope_refusal(
                &call.name,
                &call.arguments,
                &named_paths,
                &edited_files,
                narrow,
                allow_test_files,
            ) {
                push_tool_result(config.api_messages, &call.id, &call.name, &msg);
                note_failure(&mut last_failure, &call.name, &msg);
                scope_blocks += 1;
                if scope_blocks >= 2 {
                    stuck = true;
                }
                continue;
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
                            if fails >= MAX_CONSECUTIVE_EDIT_FAILURES {
                                stuck = true;
                            }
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
                app_handle: config.app_handle,
                agent_state: config.agent_state,
                client: config.client,
                api_key: config.api_key,
                cancel: config.cancel.clone(),
                index_state: config.index_state,
                mcp_state: config.mcp_state,
                pty_state: config.pty_state,
                turn_id: turn_id.clone(),
                conversation_id: conversation_id.clone(),
                sealed_project: config.sealed_project,
                allowed_tools: Some(allowed_tool_names.as_slice()),
            };

            let tool_outcome = dispatch::execute_tool_safe(&call.name, &call.arguments, &ctx).await;

            // Writing to disk can change what read-only tools would return, so repeated
            // reads become legitimate again.
            if tool_invalidates_reads(&call.name, &tool_outcome.tool_result) {
                executed_readonly_calls.clear();
                read_coverage.clear();
                round_had_write = true;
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
            if content.contains(VACUOUS_VERIFY_MARKER) {
                saw_vacuous_verification = true;
            }
            if concrete_check(&call.name, &call.arguments, &content) {
                saw_concrete_check = true;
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

            if tool_result_looks_failed(&content) {
                round_failed = true;
            }
            let call_key = format!("{}\u{1}{}", call.name, call.arguments.trim());
            if call_key == repeat_key {
                repeat_n += 1;
            } else {
                repeat_key = call_key.clone();
                repeat_n = 1;
            }
            let raw = tool_outcome.tool_result.as_str();
            if raw.starts_with("ERROR:") || raw.starts_with("BLOCKED:") {
                let sig: String = raw.chars().take(160).collect();
                if sig == error_key {
                    error_n += 1;
                } else {
                    error_key = sig;
                    error_n = 1;
                }
            } else {
                error_n = 0;
            }
            if repeat_n >= 3 || note_repeat(&mut call_counts, &call_key) || tool_error_stops_run(error_n) || shell_fail_n >= 8 {
                stuck = true;
            }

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
                    if *fails >= MAX_CONSECUTIVE_EDIT_FAILURES {
                        stuck = true;
                    }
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
                        remember_edit(&mut edited_files, &path, config.project_path);
                        let abs = resolve_abs(&path, config.project_path);
                        read_paths.insert(abs.clone());
                        file_cache_insert(&mut file_cache, abs.clone(), file_content);
                        edit_fail_counts.remove(&abs);
                        needs_reread.remove(&abs);
                    }
                    SideEffect::FilesWritten { files } => {
                        wrote_files = true;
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

        last_round_failed = round_failed;

        if stuck && !config.cancel.is_cancelled() {
            let note = format!("\n\n{}\n", recovery_text(&edited_files, &last_failure));
            if !final_full_response.contains("Stopped so this turn does not keep repeating") {
                final_full_response.push_str(&note);
                emit_turn_chat_token(&config, note);
            }
            break;
        }

        if finished_signal.is_some() {
            let stall = finished_signal
                .as_deref()
                .is_some_and(looks_like_patch_plan_stall);
            if saw_vacuous_verification && !false_green_nudged && !config.cancel.is_cancelled() {
                false_green_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish after vacuous tests — demanding real output");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_FALSE_GREEN,
                }));
                continue;
            }
            if last_round_failed && !incomplete_text_nudged && !config.cancel.is_cancelled() {
                incomplete_text_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish after a failed tool — nudging model to recover");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": "The last command failed. Do not finish yet. Recover from the error or explain the blocker, then continue the task.",
                }));
                continue;
            }
            if !premature_nudged
                && !saw_concrete_check
                && finished_signal.as_deref().is_some_and(looks_like_premature_success)
                && !config.cancel.is_cancelled()
            {
                premature_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish claimed success without a passing check");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_PREMATURE,
                }));
                continue;
            }
            if stall && !wrote_files && !incomplete_text_nudged && !config.cancel.is_cancelled() {
                incomplete_text_nudged = true;
                finished_signal = None;
                logging::info("chat", "finish with a patch plan and no files — nudging to implement");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_IMPLEMENT_THE_PATCH,
                }));
                continue;
            }
            break;
        }

        if round_had_write {
            consecutive_readonly_rounds = 0;
        } else if !round_had_real_explore {
            // Denied-path / duplicate-only rounds do not count toward the explore cap.
        } else {
            consecutive_readonly_rounds += 1;
            let hard_stop = readonly_hard_stop_after(config.mode);
            if consecutive_readonly_rounds >= hard_stop {
                logging::warn(
                    "chat",
                    &format!(
                        "Read-only thrash after {} rounds — synthesizing reply",
                        consecutive_readonly_rounds
                    ),
                );
                if !has_substantive_text(&final_full_response) {
                    force_text_response(
                        &mut config,
                        &mut final_full_response,
                        &mut total_input_tokens,
                        &mut total_output_tokens,
                        NUDGE_CONCISE_USER_REPLY,
                    )
                    .await;
                }
                break;
            }
            if consecutive_readonly_rounds >= readonly_nudge_after(config.mode) && !explore_nudge_sent {
                explore_nudge_sent = true;
                logging::info("chat", "Read-only thrash — nudging model toward editing");
                config.api_messages.push(json!({
                    "role": "user",
                    "content": NUDGE_START_EDITING,
                }));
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

    if !has_written_summary(&finished_signal)
        && !ended_with_text_completion
        && !has_substantive_text(&final_full_response)
        && interrupt_error.is_none()
        && !config.cancel.is_cancelled()
    {
            logging::info("chat", "No written summary yet — forcing synthesis stream");
            force_text_response(
                &mut config,
                &mut final_full_response,
                &mut total_input_tokens,
                &mut total_output_tokens,
                NUDGE_CONCISE_USER_REPLY,
            )
            .await;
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
        assert!(empty_length_needs_tool(Some("length"), false, false));
        assert!(!empty_length_needs_tool(Some("length"), true, false));
        assert!(!empty_length_needs_tool(Some("stop"), false, false));
        assert!(!empty_length_needs_tool(Some("length"), false, true));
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
    fn one_tool_error_does_not_stop_the_run() {
        assert!(!tool_error_stops_run(0));
        assert!(!tool_error_stops_run(1));
        assert!(tool_error_stops_run(3));
    }

    #[test]
    fn a_dropped_turn_retries_once_then_keeps_the_partial_reply() {
        assert_eq!(stream_drop_action(2, true, false, false), StreamDrop::Retry);
        assert_eq!(stream_drop_action(2, true, true, false), StreamDrop::KeepPartial);
        assert_eq!(stream_drop_action(1, false, true, false), StreamDrop::FailTurn);
        assert_eq!(stream_drop_action(1, false, false, true), StreamDrop::FailTurn);
    }
}

#[cfg(test)]
mod reply_dedupe_tests {
    use super::*;

    #[test]
    fn patch_plan_prose_is_a_stall() {
        let body = "Patch plan prepared: add a small Node.js server with JSON-file backed data store and a minimal frontend. Next steps: apply patch with code files.";
        assert!(looks_like_patch_plan_stall(body));
        assert!(!looks_like_patch_plan_stall("map: show aircraft heading"));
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
    fn premature_success_and_incomplete_work_are_distinct() {
        assert!(super::looks_like_premature_success(
            "`/app/filter.py` is complete and tested. Verified behaviors across 40+ test cases."
        ));
        assert!(super::looks_like_premature_success("All tests pass. Every test is green."));
        assert!(!super::looks_like_premature_success("The last command failed; I will keep going."));
    }

    #[test]
    fn named_files_reject_a_different_edit() {
        let request = "Fix the typo in src/app.ts only";
        let named = super::named_request_paths(request);
        assert_eq!(named, vec!["src/app.ts".to_string()]);
        assert!(super::policy::path_in_request("src/app.ts", &named, false));
        assert!(!super::policy::path_in_request("src/unrelated.rs", &named, false));
        let refusal = super::scope_refusal(
            "edit_file",
            r#"{"target_file":"src/unrelated.rs"}"#,
            &named,
            &[],
            true,
            false,
        );
        assert!(refusal.unwrap().contains("outside the files"));
    }

    #[test]
    fn a_small_change_stops_after_two_files() {
        let edited = vec!["a.ts".to_string(), "b.ts".to_string()];
        let refusal = super::scope_refusal(
            "edit_file",
            r#"{"target_file":"c.ts"}"#,
            &[],
            &edited,
            true,
            false,
        );
        assert!(refusal.is_some());
        assert!(super::scope_refusal(
            "edit_file",
            r#"{"target_file":"c.ts"}"#,
            &[],
            &edited,
            false,
            false,
        )
        .is_none());
    }

    #[test]
    fn turn_context_is_not_a_file_list() {
        let text = "Fix the parser.\n\n<turn_context>\nM src/generated.rs\n</turn_context>";
        assert!(super::named_request_paths(super::policy::user_words(text)).is_empty());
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
    fn recovery_names_the_files_and_the_restore() {
        let text = super::recovery_text(&["src/app.ts".into()], "ERROR: search block not found");
        assert!(text.contains("src/app.ts"));
        assert!(text.contains("Restore this message"));
        assert!(text.contains("search block not found"));
        assert!(super::recovery_text(&[], "").contains("No files were changed"));
    }

    #[test]
    fn a_passing_test_command_is_evidence() {
        assert!(super::concrete_check(
            "run_terminal",
            r#"{"command":"npm test"}"#,
            "exit code 0\n1 passed",
        ));
        assert!(!super::concrete_check("run_terminal", r#"{"command":"npm test"}"#, "exit code 1"));
        assert!(!super::concrete_check("run_terminal", r#"{"command":"echo hi"}"#, "exit code 0\nhi"));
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
