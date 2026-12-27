//! Primary chat turn entrypoint.
use crate::agent::context::{
    build_context_breakdown, build_context_with_options, context_options_for_query,
};
use super::history;
use super::journals;
use super::logging;
use super::messages;
use super::run_turn;
use super::streaming;
use super::titles::{
    apply_generated_title, maybe_regenerate_title, text_for_title,
    title_from_message,
};
use crate::agent::decide::{self, Capability};
use crate::agent::tools::schema;
use crate::agent::model_router;
use crate::agent::models::{
    AgentState, AutoRunMode, ChatMessage, MessageStats, ResponseDetail, TurnPolicy,
};
use std::collections::HashMap;
use crate::agent::prompts;
use crate::app_state::AppState;
use crate::commands::pty::PtyState;
use crate::core::error::AppError;
use reqwest::Client;
use futures::FutureExt;
use serde_json::json;
use std::panic::AssertUnwindSafe;
use tauri::{Emitter, Manager};

use history::now_f64;

/// Keep a generated or renamed title when a late snapshot still holds the first-line placeholder.
fn title_for_snapshot(state: &AgentState, store: &str, id: &str, provisional: &str) -> String {
    state
        .conversations
        .lock()
        .ok()
        .and_then(|convs| {
            convs
                .get(store)
                .and_then(|list| list.iter().find(|c| c.id == id))
                .map(|c| c.title.clone())
        })
        .filter(|title| {
            let trimmed = title.trim();
            !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(provisional)
        })
        .unwrap_or_else(|| provisional.to_string())
}

const MODEL_DEFAULT: &str = model_router::MODEL_FAST;
const MODEL_TITLE_GEN: &str = model_router::MODEL_FAST;

fn push_finished_turn(
    hist: &mut Vec<crate::agent::models::ChatMessage>,
    assistant: crate::agent::models::ChatMessage,
    marks: &[(usize, String)],
) {
    let mut trailing_users = Vec::new();
    while hist.last().is_some_and(|m| m.role == "user") {
        if let Some(msg) = hist.pop() {
            trailing_users.push(msg);
        }
    }
    trailing_users.reverse();
    if marks.is_empty() {
        // The user message is still last while the reply lives in the in-flight
        // buffer. Put it back before the finished assistant, or the turn saves
        // as assistant then user.
        for msg in trailing_users {
            hist.push(msg);
        }
        history::replace_or_push_assistant(hist, assistant);
        return;
    }
    let full = assistant.content.clone();
    if hist.last().is_some_and(|m| m.role == "assistant") {
        hist.pop();
    }
    hist.extend(history::messages_with_steers(&full, marks, assistant));
    for msg in trailing_users {
        if !hist.iter().any(|m| m.role == "user" && m.content == msg.content) {
            hist.push(msg);
        }
    }
}

fn prepare_talk_turn(
    state: &AgentState,
    id: &str,
    resume: bool,
    policy: &TurnPolicy,
) -> schema::SteerPacks {
    let mut packs = decide::packs_for_user_turn(state.session_packs(id), decide::Packs::talk(), resume)
        .clamp(
            policy.browse_enabled,
            policy.shell_automation,
            policy.reverse_enabled,
            policy.web_search_enabled,
        );
    if crate::agent::subagents::swarm_mode() {
        packs.explore = true;
    }
    // The turn loop and load_tools both rebuild their schemas from this session.
    state.set_session_packs(id, packs);
    packs.into()
}

#[tauri::command]
pub async fn send_chat_message(
    message: String,
    model: Option<String>,
    mode: Option<String>,
    custom_system_prompt: Option<String>,
    custom_rules: Option<String>,
    access_token: Option<String>,
    _design_options: Option<crate::commands::preview_render::DesignAgentOptions>,
    review_adversarial_enabled: Option<bool>,
    goldfish_enabled: Option<bool>,
    goldfish_model: Option<String>,
    prompt_optimize: Option<bool>,
    auto_run_mode: Option<String>,
    require_edit_approval: Option<bool>,
    protect_destructive_git: Option<bool>,
    plugin_approval_default: Option<String>,
    plugin_approvals: Option<HashMap<String, String>>,
    plugin_disabled_actions: Option<HashMap<String, Vec<String>>>,
    plugin_auto_allow: Option<Vec<String>>,
    display_message: Option<String>,
    reasoning_effort: Option<String>,
    service_tier: Option<String>,
    models: Option<Vec<String>>,
    conversation_kind: Option<String>,
    subagent_models: Option<Vec<String>>,
    subagent_default_model: Option<String>,
    workspace_mode: Option<String>,
    worker_name: Option<String>,
    worker_job: Option<String>,
    selected_media_id: Option<String>,
    computer_use: Option<bool>,
    shell_automation: Option<bool>,
    browse_enabled: Option<bool>,
    web_search_enabled: Option<bool>,
    reverse_enabled: Option<bool>,
    network_commands: Option<String>,
    command_timeout_sec: Option<u64>,
    allow_capability_upgrade: Option<bool>,
    max_context_lines: Option<u32>,
    disabled_tools: Option<Vec<String>>,
    confirm_done_enabled: Option<bool>,
    response_detail: Option<String>,
    swarm_mode: Option<bool>,
    mega_cook: Option<bool>,
    conversation_id: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
    index_state: tauri::State<'_, crate::agent::index::IndexState>,
    mcp_state: tauri::State<'_, crate::mcp::McpState>,
    pty_state: tauri::State<'_, PtyState>,
    app_handle: tauri::AppHandle,
) -> Result<String, AppError> {
    tokio::task::yield_now().await;
    if let Some(v) = swarm_mode {
        crate::agent::subagents::set_swarm_mode(v);
    }
    let review_adversarial_on = review_adversarial_enabled.unwrap_or(false);
    let goldfish_on = goldfish_enabled.unwrap_or(true);
    let prompt_optimize_on = prompt_optimize.unwrap_or(true);
    state.set_review_adversarial_enabled(review_adversarial_on);
    let workspace = workspace_mode
        .clone()
        .unwrap_or_else(|| "Code".to_string());
    // Chat always bills as Auto. A paid model picked in Code must not follow it.
    // "Cowork" is a retired workspace id; treat stored clients as Chat.
    let talk = matches!(workspace.as_str(), "Chat" | "Cowork");
    let raw_model = if talk {
        MODEL_DEFAULT.to_string()
    } else {
        model
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| MODEL_DEFAULT.to_string())
    };
    let (auth_token, llm_provider) = match access_token.filter(|t| !t.trim().is_empty()) {
        Some(token) => (token, streaming::LlmProvider::Shape),
        None => match std::env::var("OPENROUTER_API_KEY") {
            Ok(key) if !key.trim().is_empty() => {
                (key.trim().to_string(), streaming::LlmProvider::OpenRouter)
            }
            _ => {
                return Err(AppError::Env(
                    "Sign in to Shape to use AI chat.".to_string(),
                ))
            }
        },
    };
    static CLIENT: std::sync::LazyLock<Client> = std::sync::LazyLock::new(Client::new);
    let client = CLIENT.clone();
    let current_proj_path = app_state.0.lock()?.project_path.clone();
    // The open thread is whatever the user is looking at. A late metadata
    // refresh must not leave the backend on the previous chat.
    if let Some(requested) = conversation_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty() && !id.starts_with("__"))
    {
        let current = state.current_conversation_id.lock()?.clone();
        if current.as_deref() != Some(requested) {
            crate::agent::commands::conversation::apply_focus_conversation(
                &state,
                requested,
                current_proj_path.clone(),
            )?;
        }
    }
    let store_path = Some(history::conversation_store(
        talk,
        current_proj_path.as_deref(),
    ));
    let turn_store = store_path
        .clone()
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let selected_auto = model_router::is_auto_selection(&raw_model);
    let model_to_use = model_router::normalize_model(&raw_model);
    let proxy_model = model_router::proxy_model_id(&raw_model);
    let history_has_images = state
        .history
        .lock()
        .map(|h| {
            h.iter().any(|m| {
                m.role == "user" && model_router::content_has_images(&m.content)
            })
        })
        .unwrap_or(false);
    let has_images = model_router::content_has_images(&message) || history_has_images;
    let mode_to_use = if talk {
        "Agent".to_string()
    } else {
        "Code".to_string()
    };
    // Auto stays on DeepSeek locally. The website maps `auto` for billing.
    // Vision-capable picks keep pixels; text-only models get a caption pass.
    let effort_raw = reasoning_effort
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("low");
    let effort_norm = if talk {
        "low".to_string()
    } else {
        match effort_raw.to_ascii_lowercase().as_str() {
            "super" => "super",
            "max" => "max",
            "ultra" => "ultra",
            "high" | "medium" => "high",
            "low" | "fast" => "low",
            _ => "low",
        }
        .to_string()
    };
    let tier_norm = service_tier
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let t = s.to_ascii_lowercase();
            if t == "fast" || t == "priority" {
                "priority".to_string()
            } else if t == "flex" {
                "flex".to_string()
            } else {
                t
            }
        });

    logging::info(
        "chat",
        &format!(
            "send_chat_message: provider={} url={} model={} (selected={}), mode={}, msg_len={}",
            llm_provider.label(),
            llm_provider.completions_url(),
            model_to_use,
            if selected_auto { "auto" } else { &raw_model },
            mode_to_use,
            message.len()
        ),
    );
    let hist_bytes = state
        .history
        .lock()
        .ok()
        .map(|h| h.iter().map(|m| m.content.len()).sum::<usize>())
        .unwrap_or(0);
    let hist_len = state.history.lock().ok().map(|h| h.len()).unwrap_or(0);
    crate::core::ram_debug::snapshot(
        "send_chat_start",
        &format!(
            "mode={mode_to_use} model={model_to_use} msg_len={} hist_msgs={hist_len} hist_bytes={hist_bytes} project={:?}",
            message.len(),
            current_proj_path
        ),
    );

    let family = model_router::model_family(&model_to_use);
    let family_prompt = prompts::family_prompt(family);
    let _ = conversation_kind;

    // Assign a persistence store for new conversations. Never clear a live
    // transcript just because the coding folder changed — background chats
    // keep running under their original store.
    {
        let new_conversation = state.current_conversation_id.lock()?.is_none();
        let mut active_proj = state.current_project.lock()?;
        if new_conversation {
            if let Some(store) = store_path.clone() {
                if !history::project_paths_equal(&Some(store.clone()), &*active_proj) {
                    if let Some(old_path) = active_proj.as_ref() {
                        let _ = history::save_current_conversation(&state, old_path);
                    }
                    *active_proj = Some(store);
                }
            }
        } else if active_proj.is_none() {
            *active_proj = store_path.clone();
        }
    }

    if state.conversation_kind.lock()?.is_none() {
        *state.conversation_kind.lock()? = Some("chat".to_string());
    }

    let stored_user_message = display_message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&message)
        .to_string();

    {
        let mut hist = state.history.lock()?;
        hist.push(ChatMessage {
            role: "user".to_string(),
            content: stored_user_message.clone(),
            timestamp: now_f64(),
            stats: None,
            model: Some(model_to_use.clone()),
            feedback: None,
            hidden: message.contains("<subagent_update>")
                || message.contains("<scheduled_followup"),
        });
    }

    // Mid-chat model switch: prior turns may carry a different family.
    let switch_hint = {
        let hist = state.history.lock()?;
        let prev_family = hist
            .iter()
            .rev()
            .skip(1) // skip the user message we just pushed
            .find_map(|m| m.model.as_deref().map(model_router::model_family));
        prev_family.and_then(|prev| model_router::mid_chat_switch_hint(prev, family))
    };

    // Promote draft chats immediately (id + title) so switching away mid-generation
    // cannot drop the conversation while the backend is still working.
    let owned_conversation_id = {
        let mut guard = state.current_conversation_id.lock()?;
        if guard.is_none() {
            *guard = Some(uuid::Uuid::new_v4().to_string());
        }
        guard.clone().expect("conversation id just ensured")
    };
    // Keep writing this chat into the project that already has it. Opening a
    // different folder mid-chat must not relocate the transcript.
    let turn_store =
        history::conversation_home(&state, &owned_conversation_id, &turn_store).unwrap_or(turn_store);
    if let Ok(mut active_proj) = state.current_project.lock() {
        if active_proj.as_deref() != Some(turn_store.as_str()) {
            *active_proj = Some(turn_store.clone());
        }
    }

    let _ = models;

    crate::agent::subagents::set_policy(&state, subagent_models, subagent_default_model);
    if message.contains("<subagent_update>") {
        let _ = crate::agent::parent_resume::take_pending(&owned_conversation_id);
    }

    let system_resume = message.contains("<subagent_update>") || message.contains("<scheduled_followup>");
    if system_resume && crate::agent::parent_resume::is_silenced(&owned_conversation_id) {
        logging::info("chat", "Ignored a wake because the user stopped this chat");
        if let Ok(mut hist) = state.history.lock() {
            if hist.last().map(|m| m.role == "user").unwrap_or(false) {
                hist.pop();
            }
        }
        return Ok(String::new());
    }
    if !system_resume {
        crate::agent::parent_resume::clear_parent_silence(&owned_conversation_id);
    }

    let turn_id = uuid::Uuid::new_v4().to_string();
    let conversation_id = Some(owned_conversation_id.clone());
    state.reset_turn_meter(&turn_id);
    // Stale approvals from an earlier turn must never resolve this turn's items.
    // Leave them alone when another chat is still generating.
    state.clear_pending_approvals_for(Some(&owned_conversation_id));
    let turn_policy = TurnPolicy {
        auto_run_mode: AutoRunMode::from_setting(auto_run_mode.as_deref()),
        require_edit_approval: require_edit_approval.unwrap_or(false),
        protect_destructive_git: protect_destructive_git.unwrap_or(true),
        plugin_approval_default: AutoRunMode::from_setting(
            plugin_approval_default.as_deref().or(Some("ask")),
        ),
        plugin_approvals: plugin_approvals
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k.to_ascii_lowercase(), AutoRunMode::from_setting(Some(&v))))
            .collect(),
        plugin_disabled_actions: plugin_disabled_actions
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k.to_ascii_lowercase(), v))
            .collect(),
        plugin_auto_allow: plugin_auto_allow
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect(),
        computer_use: computer_use.unwrap_or(true),
        shell_automation: shell_automation.unwrap_or(true),
        browse_enabled: browse_enabled.unwrap_or(true),
        web_search_enabled: web_search_enabled.unwrap_or(true),
        reverse_enabled: reverse_enabled.unwrap_or(false),
        network_commands: crate::agent::models::NetworkPolicy::from_setting(network_commands.as_deref()),
        command_timeout_sec: command_timeout_sec.unwrap_or(600).clamp(30, 1800),
        allow_capability_upgrade: allow_capability_upgrade.unwrap_or(true),
        max_context_lines: max_context_lines.unwrap_or(200).clamp(40, 2000),
        disabled_tools: disabled_tools.unwrap_or_default(),
        confirm_done: confirm_done_enabled.unwrap_or(false),
        mega_cook: mega_cook.unwrap_or(false),
        response_detail: ResponseDetail::from_setting(response_detail.as_deref()),
        // A new task starts closed. A grant earlier in this chat does not carry over,
        // and no setting can open environment files.
        env_keys: false,
        env_values: false,
    };
    state.set_turn_policy_for(&owned_conversation_id, turn_policy);
    if !state.try_begin_in_flight(turn_id.clone(), Some(owned_conversation_id.clone())) {
        // Roll back the optimistic user message we just pushed.
        if let Ok(mut hist) = state.history.lock() {
            if hist
                .last()
                .map(|m| m.role == "user" && m.content == stored_user_message)
                .unwrap_or(false)
            {
                hist.pop();
            }
        }
        // A background result arrived while this chat is still in its turn.
        // Put it back on that turn instead of starting a second run.
        if system_resume {
            crate::agent::parent_resume::enqueue_parent_message(
                &owned_conversation_id,
                message.clone(),
            );
            return Ok(String::new());
        }
        let last_user = state.history.lock().ok().and_then(|hist| {
            hist.iter()
                .rev()
                .find(|m| m.role == "user")
                .map(|m| m.content.clone())
        });
        if last_user.as_deref() == Some(stored_user_message.as_str()) {
            return Ok(String::new());
        }
        return Err(AppError::Message(
            "This chat is already generating. Stop it or wait before sending another message."
                .to_string(),
        ));
    }

    if let Some(ref project) = current_proj_path {
        crate::commands::stats::bump_event(project, "ai_chat_turns");
    }

    journals::save_turn_journal(&journals::TurnJournal {
        conversation_id: owned_conversation_id.clone(),
        turn_id: turn_id.clone(),
        project_path: state.current_project.lock().ok().and_then(|p| p.clone()),
        status: "running".to_string(),
        updated_at: now_f64(),
        subagent_ids: Vec::new(),
        note: None,
    });

    // Fresh cancel token for this conversation. Other chats keep their own.
    let cancel = state.begin_cancel_token(&owned_conversation_id);

    let needs_title = state.title.lock()?.is_none();
    let provisional_title = if needs_title {
        let provisional = title_from_message(&message);
        *state.title.lock()? = Some(provisional.clone());
        let turns = state
            .history
            .lock()?
            .iter()
            .filter(|m| m.role == "user")
            .count() as u32;
        state.set_title_meta(false, turns.max(1));
        provisional
    } else {
        state
            .title
            .lock()?
            .clone()
            .unwrap_or_else(|| title_from_message(&message))
    };

    let _ = app_handle.emit(
        "chat_title",
        json!({
            "title": &provisional_title,
            "conversationId": &owned_conversation_id,
        }),
    );
    let _ = app_handle.emit(
        "chat_started",
        json!({
            "turnId": &turn_id,
            "conversationId": &owned_conversation_id,
            "title": &provisional_title,
            "model": &model_to_use,
            "usedAuto": selected_auto,
        }),
    );
    let _ = history::save_current_conversation(&state, &turn_store);

    let opening_chat = state
        .history
        .lock()
        .map(|hist| hist.iter().filter(|m| m.role == "user").count() <= 1)
        .unwrap_or(false);
    if opening_chat {
        streaming::emit_chat_status(
            &app_handle,
            json!({
                "phase": "tool",
                "label": "Setting up",
                "conversationId": &owned_conversation_id,
            }),
        );
    }

    let owned_title = provisional_title.clone();

    // Placeholder is already on screen. Name the chat while the reply generates.
    if needs_title {
        let app_for_title = app_handle.clone();
        let client_for_title = client.clone();
        let auth_for_title = auth_token.clone();
        let turn_for_title = turn_id.clone();
        let conv_for_title = owned_conversation_id.clone();
        let source_for_title = text_for_title(&message);
        let provider_for_title = llm_provider.clone();
        let cancel_for_title = cancel.clone();
        let project_for_title = current_proj_path.clone();
        tauri::async_runtime::spawn(async move {
            apply_generated_title(
                app_for_title,
                client_for_title,
                auth_for_title,
                turn_for_title,
                conv_for_title,
                source_for_title,
                provider_for_title,
                cancel_for_title,
                project_for_title,
            )
            .await;
        });
    }

    index_state.set_api_context(
        Some(auth_token.clone()),
        Some(turn_id.clone()),
        conversation_id.clone(),
    );
    let proxy_base = streaming::ProxyContext::new("chat")
        .with_provider(llm_provider.clone())
        .with_turn(Some(turn_id.clone()), conversation_id.clone())
        .with_project_path(current_proj_path.clone())
        .with_reasoning_effort(Some(effort_norm.clone()))
        .with_service_tier(tier_norm.clone());

    let review_hint = mode.as_deref().is_some_and(|m| m.eq_ignore_ascii_case("review"));
    let policy_now = state.turn_policy_for(Some(&owned_conversation_id));
    let (mut steer, skill_notes, steer_task) = if talk {
        (
            prepare_talk_turn(&state, &owned_conversation_id, system_resume, &policy_now),
            String::new(),
            None,
        )
    } else {
        if opening_chat {
            streaming::emit_chat_status(
                &app_handle,
                json!({
                    "phase": "tool",
                    "label": "Loading skills",
                    "conversationId": &owned_conversation_id,
                }),
            );
        }
        let sticky = state
            .sticky_capability(&owned_conversation_id)
            .filter(|cap| matches!(cap, Capability::Code));
        let locks = decide::Locks {
            browse_enabled: policy_now.browse_enabled,
            shell_enabled: policy_now.shell_automation,
            allow_upgrade: policy_now.allow_capability_upgrade,
            reverse_enabled: policy_now.reverse_enabled,
            web_enabled: policy_now.web_search_enabled,
        };
        let mut decision = decide::decide(&message, sticky, locks, None);
        if review_hint && !decision.skills.contains(&"review") {
            decision.skills.insert(0, "review");
            decision.skills.truncate(2);
        }
        let mut packs = decide::packs_for_user_turn(
            state.session_packs(&owned_conversation_id),
            decision.packs,
            system_resume,
        )
        .clamp(
                policy_now.browse_enabled,
                policy_now.shell_automation,
                policy_now.reverse_enabled,
                policy_now.web_search_enabled,
            );
        if crate::agent::subagents::swarm_mode() {
            packs.explore = true;
        }
        // Classify-1 can take up to 1.5s. Start it now and finish the project
        // snapshot while it runs. Kernel packs already include the everyday tools.
        let steer_task = if !decision.confident
            && matches!(&llm_provider, streaming::LlmProvider::Shape)
        {
            if opening_chat {
                streaming::emit_chat_status(
                    &app_handle,
                    json!({
                        "phase": "tool",
                        "label": "Choosing tools",
                        "conversationId": &owned_conversation_id,
                    }),
                );
            }
            let token = auth_token.clone();
            let steer_message = message.clone();
            let mode = decision.capability.as_str().to_string();
            let turn = turn_id.clone();
            let conv = conversation_id.clone();
            Some(tokio::spawn(async move {
                crate::agent::steer::fetch(
                    &token,
                    &steer_message,
                    &mode,
                    Some(&turn),
                    conv.as_deref(),
                )
                .await
            }))
        } else {
            None
        };
        state.set_capability(&owned_conversation_id, decision.capability);
        state.set_session_packs(&owned_conversation_id, packs);
        let steer = schema::SteerPacks {
            hint: String::new(),
            ..packs.into()
        };
        let mut notes = String::new();
        for name in &decision.skills {
            if *name == "plan" {
                continue;
            }
            if let Some(body) = prompts::skill_body(name) {
                notes.push('\n');
                notes.push_str(body);
            }
        }
        (steer, notes, steer_task)
    };
    let mut context_opts = context_options_for_query(message.clone(), (*index_state).clone());
    let read_only_turn = mode_to_use.eq_ignore_ascii_case("ask") || mode_to_use.eq_ignore_ascii_case("plan");
    context_opts.include_repo_map = !talk && !read_only_turn && (steer.workspace || steer.git);
    context_opts.include_diagnostics = !talk && mode_to_use.eq_ignore_ascii_case("code") && steer.workspace;
    context_opts.include_git_status = !talk && steer.git;
    // Chat can see the open project. It still cannot see another mode's transcript.
    context_opts.include_workspace = true;
    if opening_chat && !talk {
        streaming::emit_chat_status(
            &app_handle,
            json!({
                "phase": "tool",
                "label": "Reading the project",
                "conversationId": &owned_conversation_id,
            }),
        );
    }
    let ctx_res = build_context_with_options(&app_state, context_opts).await;
    let (context_string, active_file, project_root) = ctx_res?;
    logging::debug(
        "chat",
        &format!(
            "Steer packs: workspace={} plugins={} browse={} web={} git={} terminal={} media={}",
            steer.workspace, steer.plugins, steer.browse, steer.web, steer.git, steer.terminal, steer.media
        ),
    );
    logging::debug("chat", &format!("Context built: {} chars", context_string.len()));

    let system_md = if talk {
        prompts::TALK_MD
    } else {
        prompts::SYSTEM_MD
    };
    let mut prompt_parts = vec![system_md.to_string()];
    if talk {
        prompt_parts.push(prompts::TALK_VOICE_MD.to_string());
    }
    if !family_prompt.trim().is_empty() {
        prompt_parts.push(format!("\n{}", family_prompt.trim()));
    }
    if let Some(hint) = &switch_hint {
        prompt_parts.push(hint.clone());
    }
    // Legacy "system instructions" are folded into rules — one concept for user guidance.
    let merged_rules = [custom_rules.as_deref(), custom_system_prompt.as_deref()]
        .iter()
        .filter_map(|s| s.map(str::trim).filter(|s| !s.is_empty()))
        .collect::<Vec<_>>()
        .join("\n\n");
    if !merged_rules.is_empty() {
        prompt_parts.push(format!("\n<user_rules>\n{}\n</user_rules>", merged_rules));
    }
    let response_detail_prompt = prompts::response_detail_instruction(policy_now.response_detail);
    prompt_parts.push(response_detail_prompt.to_string());
    // System prompt stays stable across turns so prompt caching can reuse it.
    // Mode and workspace context ride on the latest user message. Response style
    // stays here so the selected preference is an instruction and cache-stable.
    let final_system_prompt = prompt_parts.join("\n");

    let history_snapshot = {
        let mut snapshot = state.history.lock()?.clone();
        if messages::history_char_count(&snapshot) > messages::HISTORY_CHAR_BUDGET {
            let existing = state.history_summary.lock()?.clone();
            let middle = messages::slice_for_compression(&snapshot);
            if !middle.is_empty() {
                let spill_note = crate::agent::tools::spill::spill_history_transcript(
                    current_proj_path.as_deref().unwrap_or(""),
                    &middle,
                );
                let prompt = format!(
                    "Summarize this coding assistant conversation for future context. Preserve goals, decisions, files changed, errors fixed, and what the user is working on now. Be concise.\n\n{}",
                    middle
                );
                if let Ok((summary, _, _)) = streaming::complete_chat_with_max_tokens(
                    &client,
                    &auth_token,
                    &prompt,
                    MODEL_TITLE_GEN,
                    800,
                    &proxy_base
                        .clone()
                        .with_turn(Some(turn_id.clone()), conversation_id.clone()),
                )
                .await
                {
                    let merged = match existing {
                        Some(prev) => format!("{}\n\n{}", prev, summary),
                        None => summary,
                    };
                    let merged = match &spill_note {
                        Some(path) => format!(
                            "{merged}\n\n[Full pre-summary transcript spilled to `{path}` — read_file/grep that path if you need details lost in this summary.]"
                        ),
                        None => merged,
                    };
                    *state.history_summary.lock()? = Some(merged.clone());
                    snapshot = messages::apply_summary(&snapshot, Some(&merged));
                    logging::info("chat", "Compressed older chat history into summary");
                    let _ = app_handle.emit(
                        "chat_context_summarized",
                        json!({ "conversationId": conversation_id }),
                    );
                }
            } else if let Some(ref s) = existing {
                snapshot = messages::apply_summary(&snapshot, Some(s));
                let _ = app_handle.emit(
                    "chat_context_summarized",
                    json!({ "conversationId": conversation_id }),
                );
            }
        }
        snapshot
    };
    let mut api_history = messages::build_api_history(&history_snapshot);
    if prompt_optimize_on
        && super::prompt_optimize::should_optimize(&stored_user_message, true)
    {
        if let Some(rewrite) = super::prompt_optimize::tighten_message(
            &client,
            &auth_token,
            &stored_user_message,
            &model_to_use,
            &proxy_base,
            &app_handle,
            &owned_conversation_id,
            &cancel,
        )
        .await
        {
            if let Some(last) = api_history.iter_mut().rev().find(|msg| msg.role == "user") {
                last.content = rewrite;
            }
        }
    }
    if super::caption::should_caption(&model_to_use, has_images) {
        streaming::emit_chat_status(
            &app_handle,
            json!({ "phase": "tool", "label": "Looking at image…", "conversationId": &owned_conversation_id }),
        );
        let _ = super::caption::caption_history_images(
            &mut api_history,
            &client,
            &auth_token,
            &proxy_base,
            Some(&cancel),
        )
        .await;
    }
    let mut api_messages =
        messages::build_messages_json(&final_system_prompt, &api_history, &model_to_use);
    let mut turn_context = String::new();
    if talk {
        turn_context.push_str(&format!("\nWorkspace: {workspace}"));
        if let Some(name) = worker_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            turn_context.push_str(&format!("\nYou are {name}."));
        }
        if let Some(job) = worker_job.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            turn_context.push_str(&format!("\nJob: {job}"));
        }
        let work = history::chat_work_dir(&owned_conversation_id);
        turn_context.push_str(&format!("\nChat folder (files and shell run here): {work}"));
        if let Some(project) = current_proj_path.as_deref().filter(|p| !p.is_empty()) {
            turn_context.push_str(&format!(
                "\nOpen code project (do not read, write, or pass this path to the shell): {project}"
            ));
        }
        let ledger = crate::agent::media_stash::ledger_for_conversation(&owned_conversation_id);
        if !ledger.is_empty() {
            turn_context.push_str("\n\n");
            turn_context.push_str(&ledger);
        }
        if let Some(id) = selected_media_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            turn_context.push_str(&format!("\nSelected asset for “this”: media_id={id}"));
        }
        turn_context.push_str(
            "\nA new request is new work. Continue an earlier asset only when this message refers to it, and then edit_image that media_id. A story, fable, poem, or question is text. Call generate_image only when they asked for a picture, and use the count they named (one if they did not).",
        );
    }
    if !talk && !skill_notes.is_empty() {
        turn_context.push_str("\n");
        turn_context.push_str(&skill_notes);
    }
    turn_context.push_str("\n\nCURRENT CONTEXT:\n");
    turn_context.push_str(&context_string);
    if !talk {
        if let Some(root) = project_root.as_deref().filter(|path| !path.is_empty()) {
            if opening_chat {
                streaming::emit_chat_status(
                    &app_handle,
                    json!({
                        "phase": "tool",
                        "label": "Reading project files",
                        "conversationId": &owned_conversation_id,
                    }),
                );
            }
            if let Some(snapshot) = crate::agent::tools::files::small_project_snapshot(root) {
                turn_context.push('\n');
                turn_context.push_str(&snapshot);
                let named = crate::agent::tools::files::mentioned_file_bodies(root, &message, &snapshot);
                if !named.is_empty() {
                    turn_context.push('\n');
                    turn_context.push_str(&named);
                }
                let mut open_paths = Vec::new();
                if let Some(active) = active_file.clone() {
                    open_paths.push(active);
                }
                if let Ok(proj) = app_state.0.lock() {
                    for file in &proj.open_files {
                        if !open_paths.iter().any(|path| path == &file.path) {
                            open_paths.push(file.path.clone());
                        }
                    }
                }
                let open = crate::agent::tools::files::open_file_bodies(root, &open_paths, &turn_context);
                if !open.is_empty() {
                    turn_context.push('\n');
                    turn_context.push_str(&open);
                }
            }
        }
    }
    if let Some(task) = steer_task {
        let reply = task.await.ok().flatten();
        if let Some(hint) = reply.as_ref().map(|r| r.hint.clone()).filter(|h| !h.is_empty()) {
            steer.hint = hint;
        }
        let locks = decide::Locks {
            browse_enabled: policy_now.browse_enabled,
            shell_enabled: policy_now.shell_automation,
            allow_upgrade: policy_now.allow_capability_upgrade,
            reverse_enabled: policy_now.reverse_enabled,
            web_enabled: policy_now.web_search_enabled,
        };
        let capability = state
            .sticky_capability(&owned_conversation_id)
            .unwrap_or(decide::Capability::Code);
        let mut packs = crate::agent::steer::apply_unconfident(
            decide::Packs {
                workspace: steer.workspace,
                plugins: steer.plugins,
                browse: steer.browse,
                web: steer.web,
                git: steer.git,
                terminal: steer.terminal,
                media: steer.media,
                reverse: steer.reverse,
                mods: steer.mods,
                explore: steer.explore,
                git_write: steer.git_write,
            },
            capability,
            locks,
            reply.as_ref(),
        );
        if crate::agent::subagents::swarm_mode() {
            packs.explore = true;
        }
        state.set_session_packs(&owned_conversation_id, packs);
        let hint = steer.hint.clone();
        steer = schema::SteerPacks {
            hint,
            ..packs.into()
        };
        logging::debug(
            "chat",
            &format!(
                "Steer packs: workspace={} plugins={} browse={} web={} git={} terminal={} media={}",
                steer.workspace, steer.plugins, steer.browse, steer.web, steer.git, steer.terminal, steer.media
            ),
        );
    }
    if !talk && steer.media {
        state.begin_design_turn(None, &message);
    }
    if let Some(scratch) = crate::agent::scratch::ensure_for(&owned_conversation_id) {
        std::env::set_var("SHAPE_SCRATCH", &scratch);
        turn_context.push_str(&format!(
            "Scratch (ephemeral scripts and plots, not the project): {}\n",
            scratch.display()
        ));
    }
    if !steer.hint.is_empty() {
        turn_context.push_str("\n");
        turn_context.push_str(&steer.hint);
    }
    let goldfish_for_code = mode_to_use.eq_ignore_ascii_case("code")
        && !talk
        && goldfish_on
        && !crate::agent::subagents::is_thread_id(&owned_conversation_id);
    if goldfish_for_code {
        let model = goldfish_model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(MODEL_DEFAULT);
        let model = model_router::proxy_model_id(model);
        if let Some(note) = super::goldfish::review_request(
            &client,
            &auth_token,
            &message,
            &model,
            &proxy_base,
            &app_handle,
            &owned_conversation_id,
            &cancel,
        )
        .await
        {
            turn_context.push_str(&super::goldfish::context_note(&note));
        }
    }
    if !system_resume {
        let parked = crate::agent::parent_resume::take_pending(&owned_conversation_id);
        if !parked.is_empty() {
            turn_context.push_str(
                "\nBackground results that finished after the previous turn. Use them if they still matter:\n",
            );
            turn_context.push_str(&parked.join("\n\n"));
            turn_context.push('\n');
        }
    }
    if state.turn_policy_for(Some(&owned_conversation_id)).mega_cook
        && !crate::agent::subagents::tiny_or_simple_request(&message)
    {
        turn_context.push_str(
            "\nMega cook is on. Keep checking the work against the original request. After a few steps, name anything unfinished, untested, or claimed without evidence, then keep working. Do not stop at a first draft.",
        );
    }
    turn_context.push_str("\n");
    turn_context.push_str(&crate::agent::subagents::policy_line(&state));
    messages::append_turn_context(&mut api_messages, &turn_context);

    let mut tools = schema::assemble_tools(
        family,
        &steer,
        &mode_to_use,
        state.chat_memory_enabled(),
    );
    if !talk && decide::wants_plan_document(&message) {
        schema::include_save_plan(&mut tools);
    }
    if review_adversarial_on || decide::wants_adversarial_review(&message) {
        schema::include_adversarial_review(&mut tools);
    }
    if state.turn_policy_for(Some(&owned_conversation_id)).mega_cook {
        schema::include_check_done(&mut tools);
    }
    schema::strip_disabled_tools(
        &mut tools,
        &state
            .turn_policy_for(Some(&owned_conversation_id))
            .disabled_tools,
    );
    let mcp_tokens: u64 = 0;

    let summarized = state.history_summary.lock().ok().and_then(|g| g.clone());
    let conversation_json =
        serde_json::to_string(&messages::build_api_history(&history_snapshot)).unwrap_or_default();
    let rules_for_breakdown = if skill_notes.trim().is_empty() {
        merged_rules.clone()
    } else if merged_rules.is_empty() {
        skill_notes.clone()
    } else {
        format!("{merged_rules}\n{skill_notes}")
    };
    let rules_for_breakdown = if rules_for_breakdown.is_empty() {
        response_detail_prompt.to_string()
    } else {
        format!("{rules_for_breakdown}\n{response_detail_prompt}")
    };
    let mut breakdown = build_context_breakdown(
        system_md,
        family_prompt,
        &rules_for_breakdown,
        "",
        &context_string,
        &tools,
        &conversation_json,
        summarized.as_deref(),
        &model_to_use,
    );
    if mcp_tokens > 0 {
        let tools_tokens = breakdown
            .get("tools")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        breakdown["mcpTools"] = json!(mcp_tokens);
        breakdown["tools"] = json!(tools_tokens.saturating_sub(mcp_tokens));
    }
    let proxy_base = proxy_base.with_context_breakdown(Some(breakdown.clone()));
    state.set_in_flight_menu(
        &owned_conversation_id,
        &model_to_use,
        &mode_to_use,
        &effort_norm,
        selected_auto || talk,
        breakdown.clone(),
    );

    let project_path = current_proj_path.clone().unwrap_or_default();
    let sealed_project = if talk {
        current_proj_path.clone().filter(|path| !path.is_empty())
    } else {
        None
    };
    let turn_project = if talk {
        history::chat_work_dir(&owned_conversation_id)
    } else {
        project_path.clone()
    };
    if !talk && !project_path.is_empty() && index_state.should_background_index(&project_path) {
        let _ = index_state.spawn_background_index(app_handle.clone(), project_path.clone());
    }

        if cancel.is_cancelled() {
        state.clear_in_flight_if(&turn_id);
        let _ = app_handle.emit(
            "chat_complete",
            json!({
                "model": model_to_use,
                "turnId": &turn_id,
                "conversationId": &owned_conversation_id,
            }),
        );
        let _ = history::save_current_conversation(&state, &turn_store);
        return Ok(String::new());
    }

    let start_time = std::time::Instant::now();

    let turn_outcome = match AssertUnwindSafe(run_turn::run_agent_turn(run_turn::AgentTurnConfig {
        client: &client,
        api_key: &auth_token,
        api_messages: &mut api_messages,
        tools: &tools,
        model: &model_to_use,
        proxy_model: &proxy_model,
        mode: &mode_to_use,
        project_path: &turn_project,
        history_store: &turn_store,
        sealed_project: sealed_project.as_deref(),
        app_handle: &app_handle,
        agent_state: &*state,
        index_state: Some(&*index_state),
        mcp_state: Some(&*mcp_state),
        pty_state: Some(&*pty_state),
        cancel: cancel.clone(),
        proxy_ctx: proxy_base.clone(),
        max_loops: run_turn::max_loops_for_mode(&mode_to_use),
        emit_complete: true,
        known_files: crate::agent::tools::files::bodies_from_handover(&turn_context),
    }))
    .catch_unwind()
    .await
    {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(e)) => {
            // Keep the tool transcript and the menu details. A failed turn used
            // to emit chat_complete with no content, so the worked dropdown and
            // its model/context rows disappeared.
            seal_partial_turn(
                &app_handle,
                &state,
                &turn_store,
                &turn_id,
                &owned_conversation_id,
                &owned_title,
                &model_to_use,
                &mode_to_use,
                &effort_norm,
                selected_auto || talk,
                &breakdown,
                start_time,
                &e.to_string(),
            );
            return Err(e);
        }
        Err(panic) => {
            let msg = panic_message(&panic);
            logging::warn("chat", &format!("Agent turn panicked: {msg}"));
            let error = format!("Agent turn crashed: {msg}");
            seal_partial_turn(
                &app_handle,
                &state,
                &turn_store,
                &turn_id,
                &owned_conversation_id,
                &owned_title,
                &model_to_use,
                &mode_to_use,
                &effort_norm,
                selected_auto || talk,
                &breakdown,
                start_time,
                &error,
            );
            return Err(AppError::Message(error));
        }
    };

    let mut steer_marks = turn_outcome.steer_marks.clone();
    for note in crate::agent::parent_resume::take_user_steers(&owned_conversation_id) {
        if !steer_marks.iter().any(|(_, text)| text == &note) {
            steer_marks.push((turn_outcome.response_text.len(), note));
        }
    }
    let mut final_full_response = crate::agent::tools::browse::scrub_transcript_screenshots(
        &crate::agent::tools::browse::finish_browse_markup(turn_outcome.response_text).await,
    );
    if final_full_response.contains("<browse_session") {
        crate::agent::tools::browse::stop_session();
        let _ = app_handle.emit(
            "agent-browse",
            json!({
                "id": "live",
                "status": "stopped",
                "conversationId": &owned_conversation_id,
            }),
        );
    }
    let loop_count = turn_outcome.loop_count;
    let interrupt_error = turn_outcome.interrupt_error;

    // Keep the codebase index fresh after turns that changed files. The scan is
    // incremental (mtime manifest) and skipped when a job is already running.
    // Defer briefly so the next user turn isn't fighting disk I/O immediately,
    // and skip entirely if another turn has already started.
    if turn_outcome.wrote_files && !project_path.is_empty() {
        let app_for_index = app_handle.clone();
        let path_for_index = project_path.clone();
        let index_clone: crate::agent::index::IndexState = (*index_state).clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(750)).await;
            // Don't contend with an active agent turn.
            let busy = app_for_index
                .try_state::<AgentState>()
                .map(|s| s.any_in_flight())
                .unwrap_or(false);
            if busy {
                return;
            }
            let _ = index_clone.spawn_background_index(app_for_index, path_for_index);
        });
    }

    let (total_input_tokens, total_output_tokens) = state.turn_meter_totals(&turn_id);
    let billed_tokens = total_input_tokens + total_output_tokens;
    let duration_ms = start_time.elapsed().as_millis() as f64;

    let used_auto = selected_auto || talk;
    if talk {
        final_full_response = messages::compact_talk_history(&final_full_response);
    }

    let mut assistant_message = ChatMessage {
        role: "assistant".to_string(),
        content: final_full_response.clone(),
        timestamp: now_f64(),
        stats: Some(crate::agent::models::MessageStats {
            time_ms: duration_ms,
            cost: 0.0,
            tokens: billed_tokens,
            input_tokens: total_input_tokens,
            output_tokens: total_output_tokens,
            credits_charged: None,
            used_auto: Some(used_auto),
            reasoning_effort: Some(effort_norm.clone()),
            mode: Some(mode_to_use.clone()),
            latency_ms: None,
            context_breakdown: Some(breakdown.clone()),
            turn_id: Some(turn_id.clone()),
        }),
        model: Some(model_to_use.clone()),
        feedback: None,
        hidden: false,
    };

    let still_current = {
        let current = state.current_conversation_id.lock()?.clone();
        current.as_deref() == Some(owned_conversation_id.as_str())
    };
    let still_this_turn = state.in_flight_contains_turn(&turn_id);
    let was_cancelled = cancel.is_cancelled();
    if interrupt_error.is_some() && !was_cancelled {
        history::mark_turn_stopped(&mut assistant_message.content);
        final_full_response = assistant_message.content.clone();
    }

    logging::info(
        "chat",
        &format!(
            "Response complete: {} chars, {} tool loops, {} tokens ({} in / {} out){}",
            final_full_response.len(),
            loop_count,
            billed_tokens,
            total_input_tokens,
            total_output_tokens,
            if was_cancelled { " (cancelled)" } else { "" }
        ),
    );

    // Stopped / restored turns must not append — history may already be truncated.
    if still_current && still_this_turn && !was_cancelled {
        assistant_message.content = maybe_regenerate_title(
            &app_handle,
            &state,
            &client,
            &auth_token,
            &turn_id,
            conversation_id.as_deref(),
            &assistant_message.content,
        )
        .await;
        {
            let mut hist = state.history.lock()?;
            push_finished_turn(&mut hist, assistant_message.clone(), &steer_marks);
        }

        let _ = app_handle.emit(
            "chat_complete",
            json!({
                "stats": {
                    "timeMs": duration_ms,
                    "cost": 0.0,
                    "tokens": billed_tokens,
                    "inputTokens": total_input_tokens,
                    "outputTokens": total_output_tokens,
                    "loopCount": loop_count,
                    "creditsCharged": null,
                    "usedAuto": used_auto,
                    "reasoningEffort": &effort_norm,
                    "mode": &mode_to_use,
                    "contextBreakdown": breakdown,
                },
                "model": model_to_use,
                "turnId": &turn_id,
                "conversationId": &owned_conversation_id,
                "error": interrupt_error,
                "content": assistant_message.content,
            }),
        );

        // Drop the live partial before saving. Otherwise persistence appends
        // the streamed reply after the user message that was just restored.
        state.clear_in_flight_if(&turn_id);
        let _ = history::save_current_conversation(&state, &turn_store);
    } else if still_this_turn && !was_cancelled {
        // User started a new chat or switched conversations while this turn was
        // finishing — persist under the original id without touching live state.
        logging::info(
            "chat",
            "Turn finished after conversation switch — persisting to original conversation only",
        );
        let mut hist = {
            let convs = state.conversations.lock()?;
            convs
                .get(&turn_store)
                .and_then(|list| list.iter().find(|c| c.id == owned_conversation_id))
                .map(|c| c.history.clone())
                .unwrap_or_default()
        };
        push_finished_turn(&mut hist, assistant_message.clone(), &steer_marks);
        let _ = history::upsert_conversation_snapshot(
            &state,
            &turn_store,
            &owned_conversation_id,
            &title_for_snapshot(&state, &turn_store, &owned_conversation_id, &owned_title),
            hist,
        );
        // The open chat is still this turn. Send the same details the menu reads,
        // even though live history now belongs to whatever the user switched to.
        let _ = app_handle.emit(
            "chat_complete",
            json!({
                "stats": {
                    "timeMs": duration_ms,
                    "cost": 0.0,
                    "tokens": billed_tokens,
                    "inputTokens": total_input_tokens,
                    "outputTokens": total_output_tokens,
                    "loopCount": loop_count,
                    "creditsCharged": null,
                    "usedAuto": used_auto,
                    "reasoningEffort": &effort_norm,
                    "mode": &mode_to_use,
                    "contextBreakdown": breakdown,
                },
                "model": model_to_use,
                "turnId": &turn_id,
                "conversationId": &owned_conversation_id,
                "error": interrupt_error,
                "content": assistant_message.content,
            }),
        );
    } else if still_this_turn {
        // Cancelled (Stop / Redo / Restore) — keep any streamed tool/UI transcript so
        // Stop does not wipe the assistant message the user was looking at.
        history::mark_turn_stopped(&mut assistant_message.content);
        final_full_response = assistant_message.content.clone();
        if !final_full_response.trim().is_empty() {
            if still_current {
                {
                    let mut hist = state.history.lock()?;
                    push_finished_turn(&mut hist, assistant_message, &steer_marks);
                }
                let _ = history::save_current_conversation(&state, &turn_store);
            } else {
                let mut hist = {
                    let convs = state.conversations.lock()?;
                    convs
                        .get(&turn_store)
                        .and_then(|list| list.iter().find(|c| c.id == owned_conversation_id))
                        .map(|c| c.history.clone())
                        .unwrap_or_default()
                };
                push_finished_turn(&mut hist, assistant_message, &steer_marks);
                let _ = history::upsert_conversation_snapshot(
                    &state,
                    &turn_store,
                    &owned_conversation_id,
                    &title_for_snapshot(&state, &turn_store, &owned_conversation_id, &owned_title),
                    hist,
                );
            }
        }
        let _ = app_handle.emit(
            "chat_complete",
            json!({
                "stats": {
                    "timeMs": duration_ms,
                    "cost": 0.0,
                    "tokens": billed_tokens,
                    "inputTokens": total_input_tokens,
                    "outputTokens": total_output_tokens,
                    "loopCount": loop_count,
                    "creditsCharged": null,
                    "usedAuto": used_auto,
                    "reasoningEffort": &effort_norm,
                    "mode": &mode_to_use,
                    "contextBreakdown": breakdown,
                },
                "model": model_to_use,
                "turnId": &turn_id,
                "conversationId": &owned_conversation_id,
                "error": interrupt_error.or_else(|| Some("Cancelled".to_string())),
                "content": final_full_response,
            }),
        );
    }

    state.clear_in_flight_if(&turn_id);
    journals::clear_turn_journal(&owned_conversation_id, &turn_id);
    if was_cancelled {
        crate::agent::parent_resume::silence_parent(&owned_conversation_id);
    } else {
        crate::agent::parent_resume::schedule_wake_if_idle(&app_handle, Some(&owned_conversation_id));
    }

    crate::core::ram_debug::snapshot(
        "send_chat_end",
        &format!(
            "response_chars={} hist_msgs={}",
            final_full_response.len(),
            state.history.lock().ok().map(|h| h.len()).unwrap_or(0)
        ),
    );

    Ok(final_full_response)
}

#[tauri::command]
pub fn update_turn_policy(
    state: tauri::State<'_, AgentState>,
    auto_run_mode: Option<String>,
    require_edit_approval: Option<bool>,
    protect_destructive_git: Option<bool>,
    computer_use: Option<bool>,
    shell_automation: Option<bool>,
    browse_enabled: Option<bool>,
    web_search_enabled: Option<bool>,
    reverse_enabled: Option<bool>,
    network_commands: Option<String>,
    command_timeout_sec: Option<u64>,
    allow_capability_upgrade: Option<bool>,
    max_context_lines: Option<u32>,
    resume_existing_turn: Option<bool>,
    disabled_tools: Option<Vec<String>>,
    confirm_done_enabled: Option<bool>,
    response_detail: Option<String>,
    swarm_mode: Option<bool>,
    mega_cook: Option<bool>,
) -> Result<(), String> {
    let mut policy = state.turn_policy();
    if let Some(mode) = auto_run_mode.as_deref() {
        policy.auto_run_mode = AutoRunMode::from_setting(Some(mode));
    }
    if let Some(v) = require_edit_approval {
        policy.require_edit_approval = v;
    }
    if let Some(v) = protect_destructive_git {
        policy.protect_destructive_git = v;
    }
    if let Some(v) = computer_use {
        policy.computer_use = v;
    }
    if let Some(v) = shell_automation {
        policy.shell_automation = v;
    }
    if let Some(v) = browse_enabled {
        policy.browse_enabled = v;
    }
    if let Some(v) = web_search_enabled {
        policy.web_search_enabled = v;
    }
    if let Some(v) = reverse_enabled {
        policy.reverse_enabled = v;
    }
    if let Some(v) = network_commands.as_deref() {
        policy.network_commands = crate::agent::models::NetworkPolicy::from_setting(Some(v));
    }
    if let Some(v) = command_timeout_sec {
        policy.command_timeout_sec = v.clamp(30, 1800);
    }
    if let Some(v) = allow_capability_upgrade {
        policy.allow_capability_upgrade = v;
    }
    if let Some(v) = max_context_lines {
        policy.max_context_lines = v.clamp(40, 2000);
    }
    if let Some(v) = resume_existing_turn {
        crate::agent::parent_resume::set_resume_existing_turn(v);
    }
    if let Some(v) = swarm_mode {
        crate::agent::subagents::set_swarm_mode(v);
    }
    if let Some(v) = disabled_tools {
        policy.disabled_tools = v;
    }
    if let Some(v) = confirm_done_enabled {
        policy.confirm_done = v;
    }
    if let Some(v) = mega_cook {
        policy.mega_cook = v;
    }
    if let Some(v) = response_detail.as_deref() {
        policy.response_detail = ResponseDetail::from_setting(Some(v));
    }
    if let Some(id) = state.current_conversation_id.lock().ok().and_then(|g| g.clone()) {
        state.set_turn_policy_for(&id, policy);
    } else {
        state.set_turn_policy(policy);
    }
    Ok(())
}

/// The access card calls this. It does not change settings. The waiting tool
/// applies the grant to this task only.
#[tauri::command]
pub fn resolve_access_request(
    state: tauri::State<'_, AgentState>,
    id: String,
    granted: bool,
) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("missing access request id".to_string());
    }
    state
        .access_decisions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id.to_string(), granted);
    Ok(())
}

fn seal_partial_turn(
    app_handle: &tauri::AppHandle,
    state: &AgentState,
    turn_store: &str,
    turn_id: &str,
    conversation_id: &str,
    title: &str,
    model: &str,
    mode: &str,
    effort: &str,
    used_auto: bool,
    breakdown: &serde_json::Value,
    started: std::time::Instant,
    error: &str,
) {
    let partial = state.take_in_flight_content(turn_id).unwrap_or_default();
    state.clear_in_flight_if(turn_id);
    let (input_tokens, output_tokens) = state.turn_meter_totals(turn_id);
    let duration_ms = started.elapsed().as_millis() as f64;
    let billed = input_tokens + output_tokens;
    if !partial.trim().is_empty() {
        let assistant_message = ChatMessage {
            role: "assistant".to_string(),
            content: partial.clone(),
            timestamp: now_f64(),
            stats: Some(MessageStats {
                time_ms: duration_ms,
                cost: 0.0,
                tokens: billed,
                input_tokens,
                output_tokens,
                credits_charged: None,
                used_auto: Some(used_auto),
                reasoning_effort: Some(effort.to_string()),
                mode: Some(mode.to_string()),
                latency_ms: None,
                context_breakdown: Some(breakdown.clone()),
                turn_id: Some(turn_id.to_string()),
            }),
            model: Some(model.to_string()),
            feedback: None,
            hidden: false,
        };
        let still_current = state
            .current_conversation_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .as_deref()
            == Some(conversation_id);
        if still_current {
            if let Ok(mut hist) = state.history.lock() {
                history::replace_or_push_assistant(&mut hist, assistant_message);
            }
            let _ = history::save_current_conversation(state, turn_store);
        } else {
            let mut hist = state
                .conversations
                .lock()
                .ok()
                .and_then(|convs| {
                    convs
                        .get(turn_store)
                        .and_then(|list| list.iter().find(|c| c.id == conversation_id))
                        .map(|c| c.history.clone())
                })
                .unwrap_or_default();
            history::replace_or_push_assistant(&mut hist, assistant_message);
            let _ = history::upsert_conversation_snapshot(
                state,
                turn_store,
                conversation_id,
                &title_for_snapshot(state, turn_store, conversation_id, title),
                hist,
            );
        }
    }
    let _ = app_handle.emit(
        "chat_complete",
        json!({
            "error": error,
            "content": partial,
            "stats": {
                "timeMs": duration_ms,
                "cost": 0.0,
                "tokens": billed,
                "inputTokens": input_tokens,
                "outputTokens": output_tokens,
                "creditsCharged": null,
                "usedAuto": used_auto,
                "reasoningEffort": effort,
                "mode": mode,
                "contextBreakdown": breakdown,
            },
            "model": model,
            "turnId": turn_id,
            "conversationId": conversation_id,
        }),
    );
}

fn panic_message(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_turn_keeps_plugins_when_rebuilding_tools_and_respects_settings() {
        let state = AgentState::new();
        let policy = TurnPolicy {
            web_search_enabled: false,
            shell_automation: false,
            ..TurnPolicy::default()
        };
        let mut stored = decide::Packs::default();
        stored.media = true;
        state.set_session_packs("chat", stored);
        assert!(prepare_talk_turn(&state, "chat", true, &policy).media);
        let initial = prepare_talk_turn(&state, "chat", false, &policy);
        assert!(!initial.media);
        let live = state.session_packs("chat");
        assert!(live.plugins && initial.plugins);
        assert!(!live.terminal && !live.web && !live.media);
        assert!(!state.session_packs("other").plugins);
        let tools = schema::assemble_tools(
            model_router::ModelFamily::DeepSeek, &live.into(), "Agent", false,
        );
        let names = schema::listed_tool_names(&tools);
        assert!(names.iter().any(|name| name == "plugin_list"));
        assert!(names.iter().any(|name| name == "load_tools"));
    }

    fn chat_msg(role: &str, content: &str) -> ChatMessage {
        ChatMessage {
            role: role.to_string(),
            content: content.to_string(),
            timestamp: 1.0,
            stats: None,
            model: None,
            feedback: None,
            hidden: false,
        }
    }

    #[test]
    fn finished_reply_stays_after_the_user_message() {
        let mut hist = vec![chat_msg("user", "can you see github")];
        push_finished_turn(
            &mut hist,
            chat_msg("assistant", "Yes, I can work with GitHub."),
            &[],
        );
        assert_eq!(hist.len(), 2);
        assert_eq!(hist[0].role, "user");
        assert_eq!(hist[1].role, "assistant");
        assert_eq!(hist[1].content, "Yes, I can work with GitHub.");
    }
}
