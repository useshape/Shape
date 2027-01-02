//! Stop turn, apply edit, terminal/edit approvals.
use super::history;
use super::journals;
use super::logging;
use crate::agent::models::{AgentState, MessageStats};
use crate::app_state::AppState;
use crate::commands::preview_render::PreviewCaptureState;
use crate::core::error::AppError;
use tauri::{Emitter, Manager};

fn cancel_menu(state: &AgentState, conversation_id: &str) -> Option<(MessageStats, Option<String>)> {
    let flight = state
        .in_flight
        .lock()
        .ok()?
        .get(conversation_id)
        .cloned()?;
    let (input_tokens, output_tokens) = state.turn_meter_totals(&flight.turn_id);
    let now = history::now_f64();
    let duration_ms = ((now - flight.started_at) * 1000.0).max(0.0);
    Some((
        MessageStats {
            time_ms: duration_ms,
            cost: 0.0,
            tokens: input_tokens + output_tokens,
            input_tokens,
            output_tokens,
            credits_charged: None,
            used_auto: flight.used_auto,
            reasoning_effort: flight.reasoning_effort,
            mode: flight.mode,
            latency_ms: None,
            context_breakdown: flight.context_breakdown,
            turn_id: Some(flight.turn_id.clone()),
        },
        flight.model,
    ))
}

fn stamp_last_assistant(
    history: &mut [crate::agent::models::ChatMessage],
    stats: MessageStats,
    model: Option<String>,
) {
    let Some(last) = history.iter_mut().rev().find(|m| m.role == "assistant") else {
        return;
    };
    if last.stats.is_none() {
        last.stats = Some(stats);
    }
    if last.model.is_none() {
        last.model = model;
    }
}

#[tauri::command]
pub fn stop_chat_helpers(conversation_id: String, state: tauri::State<'_, AgentState>) -> Result<usize, AppError> {
    if conversation_id.trim().is_empty() {
        return Err(AppError::Message("A chat is required.".into()));
    }
    let ids = crate::agent::subagents::cancel_children(&conversation_id);
    for id in &ids {
        if let Some(token) = state.conversation_cancel_token(id) {
            token.cancel();
        }
        state.dismiss_unresolved_approvals_for(Some(id));
    }
    Ok(ids.len())
}

#[tauri::command]
pub async fn stop_chat_message(
    conversation_id: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AgentState>,
    pty_state: tauri::State<'_, crate::commands::pty::PtyState>,
) -> Result<(), AppError> {
    let current_id = state
        .current_conversation_id
        .lock()
        .map_err(|e| AppError::Poison(e.to_string()))?
        .clone();
    let target_id = conversation_id
        .filter(|s| !s.trim().is_empty())
        .or_else(|| current_id.clone());
    let target_generating = target_id.as_deref().map(|id| {
        state
            .in_flight
            .lock()
            .ok()
            .map(|g| g.contains_key(id))
            .unwrap_or(false)
    }).unwrap_or(false);
    let stopping_thread = target_id
        .as_deref()
        .is_some_and(crate::agent::subagents::is_thread_id);
    if !target_generating && !stopping_thread {
        // Idle / launch remounts used to call stop and still abort captures +
        // kill PTYs below, which tore down WebView2 frames and reloaded the UI.
        // A new empty chat must not cancel a background turn. Stopping the
        // parent also leaves helpers running.
        return Ok(());
    }
    if stopping_thread {
        if let Some(id) = target_id.as_deref() {
            crate::agent::subagents::cancel_thread(id);
            if let Some(token) = state.conversation_cancel_token(id) {
                token.cancel();
            }
        }
    }
    if !target_generating {
        if let Some(id) = target_id.as_deref() {
            crate::agent::parent_resume::silence_parent(id);
            if let Some(token) = state.conversation_cancel_token(id) {
                token.cancel();
            }
            state.dismiss_unresolved_approvals_for(Some(id));
        }
        return Ok(());
    }
    let already_cancelled = target_id
        .as_deref()
        .and_then(|id| state.conversation_cancel_token(id))
        .map(|token| token.is_cancelled())
        .unwrap_or(false);
    if already_cancelled {
        if let Some(id) = target_id.as_deref() {
            crate::agent::parent_resume::silence_parent(id);
        }
        logging::debug("chat", "Stop ignored — generation already stopping");
        return Ok(());
    }

    if let Some(id) = target_id.as_deref() {
        crate::agent::parent_resume::silence_parent(id);
    }
    logging::info("chat", "Stop requested by user");
    let _ = crate::agent::tools::browse::finish_browse_markup(String::new()).await;
    crate::agent::tools::browse::stop_session();
    let _ = app.emit("agent-browse", serde_json::json!({"id": "live", "status": "stopped"}));
    // Cancel first so waiters observe Stop instead of a fake Reject (which
    // used to look like accepted edits were undone).
    if let Some(id) = target_id.as_deref() {
        if let Some(token) = state.conversation_cancel_token(id) {
            token.cancel();
        }
    }
    state.dismiss_unresolved_approvals_for(target_id.as_deref());

    // Unlock the UI immediately — title gen / long HTTP must not leave the
    // sidebar spinning until the upstream request finishes.
    let aborted = {
        let conv_id = target_id.clone();
        let turn_id = conv_id.as_deref().and_then(|id| {
            state
                .in_flight
                .lock()
                .ok()
                .and_then(|g| g.get(id).map(|f| f.turn_id.clone()))
        });
        let project_path = state.current_project.lock().ok().and_then(|p| p.clone());
        if let Some(ref project) = project_path {
            crate::commands::stats::bump_event(project, "chat_stops");
        }
        if let (Some(turn_id), Some(conv_id)) = (turn_id.clone(), conv_id.clone()) {
            journals::save_turn_journal(&journals::TurnJournal {
                conversation_id: conv_id.clone(),
                turn_id: turn_id.clone(),
                project_path,
                status: "interrupted".to_string(),
                updated_at: history::now_f64(),
                subagent_ids: Vec::new(),
                note: Some("Stopped by user".to_string()),
            });
        }
        turn_id.zip(conv_id)
    };
    let stopped_menu = target_id
        .as_deref()
        .and_then(|id| cancel_menu(state.inner(), id));
    let stopping_current = target_id.as_deref() == current_id.as_deref();
    if stopping_current {
        // Commit streamed assistant text into history *before* clearing in-flight.
        // Otherwise Stop + frontend history resync wipes the bubble the user saw.
        if let Ok(mut merged) = state.history_for_persistence() {
            if let Some(last) = merged.last_mut() {
                if last.role == "assistant" && last.content.contains("<browse_session") {
                    last.content = crate::agent::tools::browse::seal_browse_markup(&last.content);
                }
            }
            if let Some((stats, model)) = stopped_menu.clone() {
                stamp_last_assistant(&mut merged, stats, model);
            }
            history::mark_last_assistant_stopped(&mut merged);
            if let Ok(mut hist) = state.history.lock() {
                *hist = merged;
            }
        }
        if let Some(id) = target_id.as_deref() {
            crate::agent::parent_resume::persist_user_steers(state.inner(), id);
        }
        if let Some(path) = state.current_project.lock().ok().and_then(|p| p.clone()) {
            let _ = history::save_current_conversation(&state, &path);
        }
    } else if let Some(id) = target_id.as_deref() {
        if let Some(path) = state.current_project.lock().ok().and_then(|p| p.clone()) {
            let (title, hist) = {
                let convs = state.conversations.lock().ok();
                let stored = convs.as_ref().and_then(|map| {
                    map.get(&path).and_then(|list| list.iter().find(|c| c.id == id))
                });
                let title = stored
                    .map(|c| c.title.clone())
                    .unwrap_or_else(|| "Chat".to_string());
                let hist = stored.map(|c| c.history.clone()).unwrap_or_default();
                (title, hist)
            };
            let mut hist = state.merge_in_flight_into_history_for(hist, Some(id));
            if let Some((stats, model)) = stopped_menu.clone() {
                stamp_last_assistant(&mut hist, stats, model);
            }
            history::mark_last_assistant_stopped(&mut hist);
            let _ = history::upsert_conversation_snapshot(&state, &path, id, &title, hist);
            crate::agent::parent_resume::persist_user_steers(state.inner(), id);
        }
    }
    if let Some(id) = target_id.as_deref() {
        state.clear_in_flight_conversation(id);
    } else {
        state.clear_in_flight();
    }
    if let Some((turn_id, conv_id)) = aborted {
        let (stats, model) = stopped_menu
            .clone()
            .map(|(stats, model)| (Some(stats), model))
            .unwrap_or((None, None));
        let _ = app.emit(
            "chat_complete",
            serde_json::json!({
                "turnId": turn_id,
                "conversationId": conv_id,
                "error": "Cancelled",
                "stats": stats,
                "model": model,
            }),
        );
    }

    // Abort any in-flight design-preview capture and give the frontend
    // capture host a moment to tear down its offscreen iframe *before* we
    // kill the PTY. Doing this concurrently raced WebView2 teardown against
    // process teardown and surfaced as "invalid window handle" on Windows.
    app.state::<PreviewCaptureState>()
        .abort_and_drain(&app, "Preview capture cancelled")
        .await;

    let helpers_still_running = target_id
        .as_deref()
        .map(crate::agent::subagents::has_children)
        .unwrap_or(false);
    if stopping_thread || !helpers_still_running {
        state.kill_active_terminal(&pty_state).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn apply_file_edit(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    original: String,
    replacement: String,
) -> Result<(), AppError> {
    logging::info("edit", &format!("Manual apply_file_edit: path={}", path));
    let proj_path = state.0.lock()?.project_path.clone().unwrap_or_default();
    let abs_path = if std::path::Path::new(&path).is_absolute() {
        path.clone()
    } else {
        std::path::Path::new(&proj_path)
            .join(&path)
            .to_string_lossy()
            .into_owned()
    };
    if !proj_path.is_empty() {
        crate::agent::security::paths::resolve_safe_path(&path, &proj_path)?;
    } else {
        crate::agent::security::paths::assert_ipc_path_allowed(&abs_path)?;
    }

    // For manual edits from the UI we use a deterministic full-overwrite path: if the
    // caller provided an `original` block we honour it (search-and-replace), otherwise
    // we treat `replacement` as the full new content. No LLM round-trip needed.
    let current = tokio::fs::read_to_string(&abs_path).await.unwrap_or_default();
    let new_content = if original.trim().is_empty() {
        replacement
    } else {
        current.replacen(&original, &replacement, 1)
    };

    if let Some(parent) = std::path::Path::new(&abs_path).parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    crate::domain::filesystem::service::save_file(
        app.clone(),
        abs_path.clone(),
        new_content,
    )
    .await?;
    let _ = app.emit("shape-file-edited", abs_path);
    Ok(())
}

/// Record the user's approval. Execution happens inside the agent turn's
/// waiting tool call (same session engine, streaming, and cancel token as
/// auto-approved commands). The old design executed the command *here* and the
/// tool-side waiter timed out after 120s — a slow approval plus a slow command
/// told the model "rejected, do NOT retry" while the command actually ran.
#[tauri::command]
pub fn approve_terminal_command(
    id: String,
    state: tauri::State<'_, AgentState>,
) -> Result<String, AppError> {
    logging::info("terminal", &format!("Command approved: {}", id));
    if !state.pending_commands.lock()?.contains_key(&id) {
        return Err(AppError::Message(
            "Command not found or already processed".to_string(),
        ));
    }
    state.command_decisions.lock()?.insert(id, true);
    Ok("approved".to_string())
}

#[tauri::command]
pub fn reject_terminal_command(
    id: String,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    logging::info("terminal", &format!("Command rejected: {}", id));
    state.command_decisions.lock()?.insert(id.clone(), false);
    state.pending_commands.lock()?.remove(&id);
    Ok(())
}

/// Approve or reject a staged file edit (edit-approval mode). The waiting
/// `edit_file` / `create_file` tool call writes the file on approval.
#[tauri::command]
pub fn resolve_edit_approval(
    id: String,
    approved: bool,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    logging::info(
        "editing",
        &format!("Edit {}: {}", if approved { "approved" } else { "rejected" }, id),
    );
    if !state.pending_edits.lock()?.contains_key(&id) {
        return Err(AppError::Message(
            "Edit not found or already processed".to_string(),
        ));
    }
    state.edit_decisions.lock()?.insert(id.clone(), approved);
    if !approved {
        state.pending_edits.lock()?.remove(&id);
    }
    Ok(())
}

/// Record the user's click-through answers for a pending `ask_user` tool call.
#[tauri::command]
pub fn answer_ask_user(
    id: String,
    answers: String,
    skipped: Option<bool>,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    if !state.pending_asks.lock()?.contains_key(&id) {
        return Err(AppError::Message(
            "Question set not found or already answered".to_string(),
        ));
    }
    let payload = if skipped.unwrap_or(false) {
        "__skipped__".to_string()
    } else {
        answers
    };
    state.ask_answers.lock()?.insert(id, payload);
    Ok(())
}

/// Record the chosen concept for a pending `render_design_previews` gallery.
#[tauri::command]
pub fn select_design_preview(
    id: String,
    concept_id: Option<String>,
    skipped: Option<bool>,
    tweaks: Option<String>,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    let pending = state.pending_design_picks.lock()?;
    let Some(pick) = pending.get(&id) else {
        return Err(AppError::Message(
            "Design preview not found or already chosen".to_string(),
        ));
    };
    let payload = if skipped.unwrap_or(false) {
        "__skipped__".to_string()
    } else {
        let cid = concept_id.unwrap_or_default();
        let trimmed = cid.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::Message("Pick a concept id.".to_string()));
        }
        let known = pick
            .concepts
            .iter()
            .any(|c| c.id.eq_ignore_ascii_case(&trimmed) || c.name.eq_ignore_ascii_case(&trimmed));
        if !known {
            return Err(AppError::Message(
                "That concept is not in this preview set.".to_string(),
            ));
        }
        let mut obj = serde_json::json!({ "id": trimmed });
        if let Some(raw) = tweaks {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                obj["tweaks"] = v;
            }
        }
        obj.to_string()
    };
    drop(pending);
    state.design_pick_answers.lock()?.insert(id, payload);
    Ok(())
}

