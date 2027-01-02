//! Conversation list / load / clear / checkpoint restore / journals.
use super::checkpoints;
use super::history;
use super::journals;
use super::logging;
use crate::agent::models::{AgentState, ChatMessage};
use crate::app_state::AppState;
use crate::core::error::AppError;
use serde_json::json;
use tauri::Emitter;

/// Tauri keeps async commands on the WebView thread until the first `.await`.
async fn leave_webview() {
    tokio::task::yield_now().await;
}

#[tauri::command]
pub fn get_chat_title(state: tauri::State<'_, AgentState>) -> Result<String, AppError> {
    Ok(state
        .title
        .lock()?
        .clone()
        .unwrap_or_else(|| "New Chat".to_string()))
}

/// A comment typed while this chat is already generating. It shows up as its
/// own message and the same turn reads it after the current step. It does not
/// stop the agent or start another run.
#[tauri::command]
pub async fn steer_live_turn(
    message: String,
    conversation_id: Option<String>,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let text = message.trim().to_string();
    if text.is_empty() {
        return Err(AppError::Message("Empty message".to_string()));
    }
    let id = conversation_id
        .filter(|s| !s.is_empty())
        .or_else(|| {
            state
                .current_conversation_id
                .lock()
                .ok()
                .and_then(|g| g.clone())
        })
        .ok_or_else(|| AppError::Message("No chat".to_string()))?;
    let generating = state
        .in_flight
        .lock()
        .ok()
        .map(|g| g.contains_key(&id))
        .unwrap_or(false);
    if !generating {
        return Err(AppError::Message("not generating".to_string()));
    }
    if crate::agent::parent_resume::is_silenced(&id) {
        return Err(AppError::Message("stopped".to_string()));
    }
    crate::agent::parent_resume::enqueue_user_steer(&id, text);
    Ok(())
}

#[tauri::command]
pub fn get_current_conversation_id(state: tauri::State<'_, AgentState>) -> Result<Option<String>, AppError> {
    Ok(state.current_conversation_id.lock()?.clone())
}

#[tauri::command]
pub async fn get_chat_history(
    limit: Option<usize>,
    state: tauri::State<'_, AgentState>,
    _app_state: tauri::State<'_, AppState>,
) -> Result<Vec<ChatMessage>, AppError> {
    leave_webview().await;
    // Opening or closing a coding folder must not wipe the live conversation.
    // Persistence store is owned by load/new/send, not by the workspace path.
    let history = state.merge_in_flight_into_history(state.history.lock()?.clone());
    let Some(limit) = limit.filter(|n| *n > 0) else {
        return Ok(history);
    };
    if history.len() <= limit {
        return Ok(history);
    }
    Ok(history[history.len() - limit..].to_vec())
}

#[tauri::command]
pub fn get_chat_generation_state(
    state: tauri::State<'_, AgentState>,
) -> Result<crate::agent::models::ChatGenerationState, AppError> {
    Ok(state.generation_state())
}

#[tauri::command]
pub async fn get_conversations(
    _state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
    project_path: Option<String>,
    all: Option<bool>,
) -> Result<Vec<crate::agent::models::Conversation>, AppError> {
    leave_webview().await;
    let mut path = dirs::data_local_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    path.push("Shape");
    path.push("chat_history");

    let filter_path = if all.unwrap_or(false) {
        None
    } else {
        project_path.or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
    };

    let mut all_convs = Vec::new();
    if let Some(ref fp) = filter_path {
        all_convs = history::load_conversations(fp);
    } else if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(content) = std::fs::read_to_string(entry.path()) {
                    if let Ok(mut convs) =
                        serde_json::from_str::<Vec<crate::agent::models::Conversation>>(&content)
                    {
                        all_convs.append(&mut convs);
                    }
                }
            }
        }
    }

    Ok(history::keep_newest_conversations(all_convs))
}

#[tauri::command]
pub async fn get_conversation(
    id: String,
    project_path: Option<String>,
    state: tauri::State<'_, AgentState>,
) -> Result<crate::agent::models::Conversation, AppError> {
    leave_webview().await;
    history::find_conversation_by_id(&id, project_path.as_deref())
        .map(|(_, mut conv)| {
            history::collapse_duplicate_assistants(&mut conv.history);
            conv.history = state.merge_in_flight_into_history_for(conv.history, Some(&id));
            conv
        })
        .ok_or_else(|| AppError::Message("Conversation not found".to_string()))
}

#[tauri::command]
pub fn clear_chat_history(state: tauri::State<'_, AgentState>) -> Result<(), AppError> {
    state.history.lock()?.clear();
    state.title.lock()?.take();
    state.reset_title_meta();
    *state.history_summary.lock()? = None;
    *state.current_conversation_id.lock()? = None;
    state.clear_design_preview_state();
    state.clear_file_checkpoints();
    Ok(())
}

/// Restore both chat history and any file edits made from `index` onward. This is
/// what powers the "restore to here" / redo flow: rewinding a turn should undo the
/// file changes it made, not just hide the messages describing them.
///
/// Always cancels any in-flight generation first — otherwise Redo truncates the
/// transcript while the old turn keeps running (ghost approvals / missing messages).
#[tauri::command]
pub async fn restore_checkpoint(
    index: usize,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
    pty_state: tauri::State<'_, crate::commands::pty::PtyState>,
    app_handle: tauri::AppHandle,
) -> Result<(), AppError> {
    let aborted_turn = {
        let turn_id = state.in_flight_turn_id();
        let conv_id = state
            .in_flight_conversation_id()
            .or_else(|| state.current_conversation_id.lock().ok().and_then(|g| g.clone()));
        if turn_id.is_some() {
            logging::info("chat", "Restore/redo cancelling in-flight generation");
            if let Some(id) = conv_id.as_deref() {
                if let Some(token) = state.conversation_cancel_token(id) {
                    token.cancel();
                }
            }
            state.clear_in_flight();
            turn_id.zip(conv_id)
        } else {
            None
        }
    };
    state.kill_active_terminal(&pty_state).await;
    if let Some((turn_id, conv_id)) = aborted_turn {
        let _ = app_handle.emit(
            "chat_complete",
            json!({
                "turnId": turn_id,
                "conversationId": conv_id,
                "error": "Cancelled",
            }),
        );
    }

    {
        let mut history = state.history.lock()?;
        if index < history.len() {
            history.truncate(index);
        }
    }
    // Drop design gate / sandbox so restore past Continue does not leave writes blocked.
    state.clear_design_preview_state();

    let project_path = app_state.0.lock()?.project_path.clone().unwrap_or_default();
    let snapshots = state.take_checkpoints_from(index);
    for snap in snapshots {
        let abs_path = if std::path::Path::new(&snap.path).is_absolute() {
            snap.path.clone()
        } else {
            std::path::Path::new(&project_path)
                .join(&snap.path)
                .to_string_lossy()
                .into_owned()
        };
        let result = match &snap.original_content {
            Some(content) => {
                if let Some(parent) = std::path::Path::new(&abs_path).parent() {
                    let _ = tokio::fs::create_dir_all(parent).await;
                }
                tokio::fs::write(&abs_path, content).await
            }
            None => match tokio::fs::remove_file(&abs_path).await {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            },
        };
        if let Err(e) = result {
            logging::warn(
                "checkpoints",
                &format!("Failed to restore checkpoint for {}: {}", snap.path, e),
            );
            continue;
        }
        let _ = app_handle.emit("shape-file-edited", &abs_path);
    }

    if let Some(conv_id) = state.current_conversation_id.lock()?.clone() {
        checkpoints::save_checkpoints(&conv_id, &state.file_checkpoints_snapshot());
    }

    Ok(())
}

/// Stash the open transcript and drop it from the live buffer. Used when the
/// folder or workspace changes, so a send cannot append to the chat that was
/// on screen in the previous project. Does not mint a replacement id.
pub(crate) fn park_current_chat(
    state: &AgentState,
    next_store: Option<String>,
) -> Result<String, AppError> {
    // The folder being opened is not a place to file the chat that is on screen.
    let persist_path = state
        .current_project
        .lock()?
        .clone()
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let _ = history::stash_live_conversation(state, &persist_path);
    state.history.lock()?.clear();
    state.title.lock()?.take();
    state.reset_title_meta();
    if let Ok(mut summary) = state.history_summary.lock() {
        *summary = None;
    }
    *state.current_conversation_id.lock()? = None;
    if let Some(store) = next_store.filter(|s| !s.trim().is_empty()) {
        *state.current_project.lock()? = Some(store);
    }
    state.clear_design_preview_state();
    state.clear_file_checkpoints();
    Ok(persist_path)
}

#[tauri::command]
pub async fn park_chat(
    store_path: Option<String>,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    let persisted = park_current_chat(&state, store_path)?;
    let snapshot = state
        .conversations
        .lock()
        .ok()
        .and_then(|convs| convs.get(&persisted).cloned());
    if let Some(list) = snapshot {
        std::thread::spawn(move || history::save_conversations(&persisted, &list));
    }
    Ok(())
}

pub(crate) fn apply_new_chat(
    state: &AgentState,
    store_path: Option<String>,
    fallback_project: Option<String>,
) -> Result<String, AppError> {
    let persist_path = state
        .current_project
        .lock()?
        .clone()
        .or(fallback_project)
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let _ = history::stash_live_conversation(state, &persist_path);
    let snapshot = state
        .conversations
        .lock()
        .ok()
        .and_then(|convs| convs.get(&persist_path).cloned());
    if let Some(list) = snapshot {
        let path = persist_path.clone();
        std::thread::spawn(move || history::save_conversations(&path, &list));
    }
    *state.current_project.lock()? = Some(persist_path.clone());

    state.history.lock()?.clear();
    state.title.lock()?.take();
    state.reset_title_meta();
    *state.history_summary.lock()? = None;
    let next_id = uuid::Uuid::new_v4().to_string();
    *state.current_conversation_id.lock()? = Some(next_id.clone());
    *state.conversation_kind.lock()? = Some("chat".to_string());
    if let Some(store) = store_path.filter(|s| !s.trim().is_empty()) {
        *state.current_project.lock()? = Some(store);
    }
    state.clear_design_preview_state();
    state.clear_file_checkpoints();
    state.set_incognito(false);
    Ok(next_id)
}

#[tauri::command]
pub async fn new_chat(
    store_path: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
    index_state: tauri::State<'_, crate::agent::index::IndexState>,
    app_handle: tauri::AppHandle,
) -> Result<(), AppError> {
    leave_webview().await;
    let fallback = app_state.0.lock()?.project_path.clone();
    apply_new_chat(&state, store_path, fallback)?;
    if let Some(path) = app_state.0.lock()?.project_path.clone() {
        if index_state.should_background_index(&path) {
            let _ = index_state.spawn_background_index(app_handle, path);
        }
    }
    Ok(())
}

fn install_conversation(state: &AgentState, id: &str, load_proj: String, conv: crate::agent::models::Conversation) {
    let mut history = conv.history;
    history::collapse_duplicate_assistants(&mut history);
    history = state.merge_in_flight_into_history_for(history, Some(id));
    let user_turns = history.iter().filter(|m| m.role == "user").count() as u32;
    let anchor = if conv.title_anchor_turns == 0 {
        user_turns
    } else {
        conv.title_anchor_turns
    };
    if let Ok(mut hist) = state.history.lock() {
        *hist = history;
    }
    if let Ok(mut title) = state.title.lock() {
        *title = Some(conv.title);
    }
    state.set_title_meta(conv.title_locked, anchor);
    if let Ok(mut project) = state.current_project.lock() {
        *project = Some(load_proj);
    }
    if let Ok(mut current) = state.current_conversation_id.lock() {
        *current = Some(id.to_string());
    }
    if let Ok(mut kind) = state.conversation_kind.lock() {
        *kind = Some(if conv.kind.trim().is_empty() {
            "chat".to_string()
        } else {
            conv.kind
        });
    }
    state.clear_design_preview_state();
    state.set_incognito(false);
}

pub(crate) fn apply_focus_conversation(
    state: &AgentState,
    id: &str,
    preferred_proj: Option<String>,
) -> Result<(), AppError> {
    if state.current_conversation_id.lock()?.as_deref() == Some(id) {
        let empty = state.history.lock().map(|h| h.is_empty()).unwrap_or(true);
        if !empty {
            return Ok(());
        }
        // The id is current but the transcript is blank. Reload from disk when
        // a saved copy exists, so opening that chat does not show an empty thread.
        if let Some((disk_proj, disk_conv)) =
            history::find_conversation_by_id(id, preferred_proj.as_deref())
        {
            if !disk_conv.history.is_empty() {
                install_conversation(state, id, disk_proj, disk_conv);
            }
        }
        return Ok(());
    }
    let persist_path = state
        .current_project
        .lock()?
        .clone()
        .or_else(|| preferred_proj.clone())
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let _ = history::stash_live_conversation(state, &persist_path);

    let preferred = preferred_proj.filter(|p| !p.is_empty());
    let found = {
        let convs = state.conversations.lock()?;
        let preferred_hit = preferred.as_ref().and_then(|proj| {
            convs.get(proj).and_then(|list| {
                list.iter()
                    .find(|c| c.id == id)
                    .map(|c| (proj.clone(), c.clone()))
            })
        });
        preferred_hit.or_else(|| {
            convs.iter().find_map(|(proj, list)| {
                list.iter()
                    .find(|c| c.id == id)
                    .map(|c| (proj.clone(), c.clone()))
            })
        })
    };
    let (load_proj, conv) = if let Some(hit) = found {
        hit
    } else {
        history::find_conversation_by_id(id, preferred.as_deref())
            .ok_or_else(|| AppError::Message("Conversation not found".to_string()))?
    };
    let (load_proj, conv) = if conv.history.is_empty() {
        history::find_conversation_by_id(id, preferred.as_deref())
            .filter(|(_, disk)| !disk.history.is_empty())
            .unwrap_or((load_proj, conv))
    } else {
        (load_proj, conv)
    };
    install_conversation(state, id, load_proj, conv);
    Ok(())
}

#[tauri::command]
pub async fn load_conversation(
    id: String,
    project_path: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let preferred = project_path
        .or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
        .filter(|p| !p.is_empty());
    apply_focus_conversation(&state, &id, preferred)?;
    state.replace_file_checkpoints(checkpoints::load_checkpoints(&id));
    Ok(())
}

/// Point the agent at a conversation that is already on screen.
/// Uses the in-memory transcript and does not read or write the history file
/// when that transcript is cached. A live generation is left untouched.
#[tauri::command]
pub async fn focus_conversation(
    id: String,
    project_path: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let preferred = project_path
        .or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
        .filter(|p| !p.is_empty());
    apply_focus_conversation(&state, &id, preferred)
}

#[tauri::command]
pub fn set_chat_incognito(
    enabled: bool,
    state: tauri::State<'_, AgentState>,
) -> Result<(), AppError> {
    state.set_incognito(enabled);
    Ok(())
}

#[tauri::command]
pub fn get_chat_incognito(state: tauri::State<'_, AgentState>) -> Result<bool, AppError> {
    Ok(state.incognito())
}

#[tauri::command]
pub async fn rename_conversation(
    id: String,
    title: String,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::Message("Title cannot be empty".to_string()));
    }
    let proj_path = history::find_conversation_by_id(&id, state.current_project.lock().ok().and_then(|p| p.clone()).as_deref())
        .map(|(path, _)| path)
        .or_else(|| state.current_project.lock().ok().and_then(|p| p.clone()))
        .or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let current = state.current_conversation_id.lock()?.clone();
    if current.as_deref() == Some(id.as_str()) {
        *state.title.lock()? = Some(title.clone());
        let anchor = state.title_anchor_turns.lock().map(|g| *g).unwrap_or(0);
        state.set_title_meta(true, anchor);
        if !proj_path.is_empty() {
            let _ = history::save_current_conversation(&state, &proj_path);
        }
        return Ok(());
    }
    history::hydrate_project_conversations(&state, &proj_path);
    let snapshot = {
        let mut convs = state.conversations.lock()?;
        if let Some(list) = convs.get_mut(&proj_path) {
            if let Some(conv) = list.iter_mut().find(|c| c.id == id) {
                conv.title = title;
                conv.title_locked = true;
                conv.timestamp = history::now_f64();
            }
            Some(list.clone())
        } else {
            None
        }
    };
    if let Some(snapshot) = snapshot {
        history::save_conversations(&proj_path, &snapshot);
    }
    Ok(())
}

#[tauri::command]
pub async fn set_conversation_archived(
    id: String,
    archived: bool,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let proj_path = history::find_conversation_by_id(
        &id,
        state.current_project.lock().ok().and_then(|p| p.clone()).as_deref(),
    )
    .map(|(path, _)| path)
    .or_else(|| state.current_project.lock().ok().and_then(|p| p.clone()))
    .or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
    .unwrap_or_else(|| history::TALK_STORE.to_string());
    history::hydrate_project_conversations(&state, &proj_path);
    let snapshot = {
        let mut convs = state.conversations.lock()?;
        if let Some(list) = convs.get_mut(&proj_path) {
            if let Some(conv) = list.iter_mut().find(|c| c.id == id) {
                conv.archived = archived;
            }
            Some(list.clone())
        } else {
            None
        }
    };
    if let Some(snapshot) = snapshot {
        history::save_conversations(&proj_path, &snapshot);
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_conversation(
    id: String,
    state: tauri::State<'_, AgentState>,
    _app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let current = state.current_conversation_id.lock().ok().and_then(|g| g.clone());
    if current.as_deref() == Some(id.as_str()) {
        if let Ok(mut hist) = state.history.lock() {
            hist.clear();
        }
        if let Ok(mut title) = state.title.lock() {
            title.take();
        }
        state.reset_title_meta();
        if let Ok(mut current_id) = state.current_conversation_id.lock() {
            *current_id = None;
        }
    }
    if let Ok(mut convs) = state.conversations.lock() {
        for list in convs.values_mut() {
            list.retain(|c| c.id != id);
        }
    }
    history::forget_conversation_on_disk(&id);
    checkpoints::delete_checkpoints(&id);
    for j in journals::list_open_turn_journals()
        .into_iter()
        .filter(|j| j.conversation_id == id)
    {
        journals::clear_turn_journal(&j.conversation_id, &j.turn_id);
    }
    Ok(())
}

#[tauri::command]
pub fn get_turn_journal(conversation_id: String, turn_id: String) -> Option<journals::TurnJournal> {
    journals::load_turn_journal(&conversation_id, &turn_id)
}

#[tauri::command]
pub fn get_open_turn_journals() -> Vec<journals::TurnJournal> {
    journals::list_open_turn_journals()
}

#[tauri::command]
pub async fn fork_conversation(
    message_index: Option<usize>,
    conversation_id: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, AppError> {
    leave_webview().await;
    let current_project = state
        .current_project
        .lock()?
        .clone()
        .or_else(|| app_state.0.lock().ok().and_then(|s| s.project_path.clone()))
        .unwrap_or_else(|| history::TALK_STORE.to_string());
    let (proj_path, source_id, source_title, history) = if let Some(id) = conversation_id.as_deref() {
        let (path, source) = history::find_conversation_by_id(id, Some(&current_project))
            .ok_or_else(|| AppError::Message("Conversation not found".to_string()))?;
        (path, source.id, source.title, source.history)
    } else {
        let _ = history::save_current_conversation(&state, &current_project);
        let source_id = state.current_conversation_id.lock()?.clone().unwrap_or_default();
        let source_title = state.title.lock()?.clone().unwrap_or_else(|| "Chat".to_string());
        let history = state.history.lock()?.clone();
        (current_project, source_id, source_title, history)
    };
    if history.is_empty() {
        return Err(AppError::Message("Nothing to fork.".to_string()));
    }
    let last = history.len() - 1;
    let end = message_index.unwrap_or(last).min(last);
    let mut sliced = history[..=end].to_vec();
    for (i, msg) in sliced.iter_mut().enumerate() {
        msg.hidden = i < end;
    }
    let attr_title = source_title.replace('&', "&amp;").replace('"', "&quot;");
    let banner = format!(
        "<forked_from id=\"{}\" title=\"{}\" />\n",
        source_id.replace('"', ""),
        attr_title
    );
    if let Some(msg) = sliced.get_mut(end) {
        msg.hidden = false;
        if msg.role == "assistant" && !msg.content.contains("<forked_from") {
            msg.content = format!("{}{}", banner, msg.content);
        }
    }

    let new_id = format!("fork-{}", uuid::Uuid::new_v4());
    let new_title = format!("Fork of {source_title}");
    history::upsert_conversation_snapshot(
        &state,
        &proj_path,
        &new_id,
        &new_title,
        sliced.clone(),
    )?;

    if conversation_id.is_none() {
        *state.history.lock()? = sliced;
        *state.title.lock()? = Some(new_title.clone());
        *state.current_conversation_id.lock()? = Some(new_id.clone());
        state.clear_design_preview_state();
        state.clear_file_checkpoints();
    }

    Ok(serde_json::json!({ "id": new_id, "title": new_title }))
}

fn normalize_feedback(feedback: Option<String>) -> Option<String> {
    feedback
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s == "up" || s == "down")
}

#[tauri::command]
pub async fn set_message_feedback(
    index: usize,
    feedback: Option<String>,
    conversation_id: Option<String>,
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let value = normalize_feedback(feedback);
    let current = state.current_conversation_id.lock()?.clone();
    let target = conversation_id.filter(|id| !id.is_empty());
    let use_live = target.is_none() || target.as_ref() == current.as_ref();
    if use_live {
        {
            let mut hist = state.history.lock()?;
            let Some(msg) = hist.get_mut(index) else {
                return Err(AppError::Message("Message not found.".to_string()));
            };
            msg.feedback = value;
        }
        if let Some(path) = app_state.0.lock()?.project_path.clone() {
            let _ = history::save_current_conversation(&state, &path);
        }
        return Ok(());
    }

    let id = target.unwrap_or_default();
    let Some(path) = app_state.0.lock()?.project_path.clone() else {
        return Err(AppError::Message("Message not found.".to_string()));
    };
    let (title, mut hist) = {
        let convs = state.conversations.lock()?;
        let Some(conv) = convs
            .get(&path)
            .and_then(|list| list.iter().find(|c| c.id == id))
        else {
            return Err(AppError::Message("Message not found.".to_string()));
        };
        if conv.history.get(index).is_none() {
            return Err(AppError::Message("Message not found.".to_string()));
        }
        (conv.title.clone(), conv.history.clone())
    };
    if let Some(msg) = hist.get_mut(index) {
        msg.feedback = value;
    }
    history::upsert_conversation_snapshot(&state, &path, &id, &title, hist)
}

#[tauri::command]
pub async fn flush_chat_history(
    state: tauri::State<'_, AgentState>,
    app_state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    leave_webview().await;
    let path = app_state.0.lock()?.project_path.clone();
    if let Some(path) = path {
        let _ = history::save_current_conversation(&state, &path);
    }
    Ok(())
}

#[tauri::command]
pub fn set_open_at_login(enabled: bool) -> Result<bool, AppError> {
    set_login_item(enabled)?;
    Ok(enabled)
}

#[tauri::command]
pub fn get_open_at_login() -> Result<bool, AppError> {
    Ok(login_item_enabled())
}

fn set_login_item(enabled: bool) -> Result<(), AppError> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        let hkcu = winreg::RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
            .map_err(|e| AppError::Message(e.to_string()))?;
        if enabled {
            let exe = std::env::current_exe().map_err(|e| AppError::Message(e.to_string()))?;
            let path = exe.to_string_lossy().to_string();
            key.set_value("Shape", &path)
                .map_err(|e| AppError::Message(e.to_string()))?;
        } else {
            let _ = key.delete_value("Shape");
        }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(())
    }
}

fn login_item_enabled() -> bool {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        let hkcu = winreg::RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") else {
            return false;
        };
        key.get_value::<String, _>("Shape").is_ok()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::models::{ChatMessage, Conversation};

    fn user(content: &str) -> ChatMessage {
        ChatMessage {
            role: "user".to_string(),
            content: content.to_string(),
            timestamp: 1.0,
            stats: None,
            model: None,
            feedback: None,
            hidden: false,
        }
    }

    fn conv(id: &str, content: &str, proj: &str) -> Conversation {
        Conversation {
            id: id.to_string(),
            title: id.to_string(),
            history: vec![user(content)],
            project_path: proj.to_string(),
            timestamp: 1.0,
            title_locked: false,
            title_anchor_turns: 1,
            archived: false,
            kind: "chat".to_string(),
            parent_id: None,
        }
    }

    #[test]
    fn focus_switches_away_from_generating_chat() {
        let state = AgentState::new();
        let proj = format!("shape-switch-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = Some(proj.clone());
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        assert!(state.try_begin_in_flight("turn-a".into(), Some("a".into())));
        history::stash_live_conversation(&state, &proj).unwrap();
        {
            let mut convs = state.conversations.lock().unwrap();
            convs
                .entry(proj.clone())
                .or_default()
                .push(conv("b", "hello b", &proj));
        }
        apply_focus_conversation(&state, "b", Some(proj.clone())).unwrap();
        assert_eq!(state.current_conversation_id.lock().unwrap().as_deref(), Some("b"));
        assert_eq!(state.history.lock().unwrap()[0].content, "hello b");
        assert!(state.in_flight_contains_turn("turn-a"));

        apply_focus_conversation(&state, "a", Some(proj.clone())).unwrap();
        assert_eq!(state.current_conversation_id.lock().unwrap().as_deref(), Some("a"));
        assert!(
            state
                .history
                .lock()
                .unwrap()
                .iter()
                .any(|m| m.content.contains("hello a"))
        );
        let _ = std::fs::remove_file(history::get_chat_history_path(&proj));
    }

    #[test]
    fn new_chat_during_turn_keeps_background_flight() {
        let state = AgentState::new();
        let proj = format!("shape-new-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = Some(proj.clone());
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        assert!(state.try_begin_in_flight("turn-a".into(), Some("a".into())));
        let started = std::time::Instant::now();
        let next = apply_new_chat(&state, Some(proj.clone()), Some(proj.clone())).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_millis(400));
        assert_ne!(next, "a");
        assert!(state.history.lock().unwrap().is_empty());
        let another = apply_new_chat(&state, Some(proj.clone()), Some(proj.clone())).unwrap();
        assert_ne!(next, another);
        assert!(state.in_flight_contains_turn("turn-a"));
        let _ = std::fs::remove_file(history::get_chat_history_path(&proj));
    }

    #[test]
    fn switching_tabs_during_two_streams_keeps_each_transcript() {
        use std::sync::Arc;
        let state = Arc::new(AgentState::new());
        let proj = format!("shape-race-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = Some(proj.clone());
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        assert!(state.try_begin_in_flight("turn-a".into(), Some("a".into())));
        assert!(state.try_begin_in_flight("turn-b".into(), Some("b".into())));
        history::stash_live_conversation(&state, &proj).unwrap();
        {
            let mut convs = state.conversations.lock().unwrap();
            convs
                .entry(proj.clone())
                .or_default()
                .push(conv("b", "hello b", &proj));
        }

        let writer = {
            let state = Arc::clone(&state);
            let proj = proj.clone();
            std::thread::spawn(move || {
                for i in 0..80 {
                    state.append_in_flight(
                        &format!("alpha-{i} "),
                        None,
                        Some(&proj),
                        Some("a"),
                    );
                    state.append_in_flight(&format!("beta-{i} "), None, Some(&proj), Some("b"));
                }
            })
        };

        let started = std::time::Instant::now();
        for _ in 0..40 {
            apply_focus_conversation(&state, "b", Some(proj.clone())).unwrap();
            assert_eq!(state.current_conversation_id.lock().unwrap().as_deref(), Some("b"));
            let live = state.history.lock().unwrap().clone();
            assert!(
                live.iter().any(|m| m.content.contains("hello b")),
                "live history must stay on the focused chat"
            );
            assert!(
                live.iter().all(|m| !m.content.contains("alpha-")),
                "background tokens must not land in the other chat"
            );
            apply_new_chat(&state, Some(proj.clone()), Some(proj.clone())).unwrap();
            assert!(state.history.lock().unwrap().is_empty());
            apply_focus_conversation(&state, "a", Some(proj.clone())).unwrap();
        }
        writer.join().unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        let alpha = state.take_in_flight_content("turn-a").unwrap();
        assert!(alpha.contains("alpha-79"));
        assert!(!alpha.contains("beta-"));

        apply_focus_conversation(&state, "b", Some(proj.clone())).unwrap();
        let beta = state.in_flight_snapshot().unwrap();
        assert_eq!(beta.turn_id, "turn-b");
        assert!(beta.partial_content.contains("beta-79"));
        assert!(!beta.partial_content.contains("alpha-"));
        let _ = std::fs::remove_file(history::get_chat_history_path(&proj));
    }

    #[test]
    fn parking_for_a_new_project_keeps_the_old_transcript() {
        let state = AgentState::new();
        let old = format!("shape-park-old-{}", uuid::Uuid::new_v4());
        let next = format!("shape-park-new-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = Some(old.clone());
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        let persisted = park_current_chat(&state, Some(next.clone())).unwrap();
        assert_eq!(persisted, old);
        assert!(state.current_conversation_id.lock().unwrap().is_none());
        assert!(state.history.lock().unwrap().is_empty());
        assert_eq!(state.current_project.lock().unwrap().as_deref(), Some(next.as_str()));
        let kept = state.conversations.lock().unwrap();
        let saved = kept.get(&old).and_then(|list| list.iter().find(|c| c.id == "a"));
        assert!(saved.is_some_and(|c| c.history.iter().any(|m| m.content.contains("hello a"))));
        let _ = std::fs::remove_file(history::get_chat_history_path(&old));
        let _ = std::fs::remove_file(history::get_chat_history_path(&next));
    }

    #[test]
    fn parking_without_a_home_does_not_file_the_chat_in_the_new_folder() {
        let state = AgentState::new();
        let next = format!("shape-park-orphan-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = None;
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        park_current_chat(&state, Some(next.clone())).unwrap();
        let kept = state.conversations.lock().unwrap();
        let moved = kept.get(&next).and_then(|list| list.iter().find(|c| c.id == "a"));
        assert!(moved.is_none());
        let _ = std::fs::remove_file(history::get_chat_history_path(&next));
    }

    #[test]
    fn parking_writes_the_transcript_into_the_old_folder_file() {
        let state = AgentState::new();
        let old = format!("shape-park-disk-old-{}", uuid::Uuid::new_v4());
        let next = format!("shape-park-disk-new-{}", uuid::Uuid::new_v4());
        *state.current_project.lock().unwrap() = Some(old.clone());
        *state.current_conversation_id.lock().unwrap() = Some("a".into());
        *state.history.lock().unwrap() = vec![user("hello a")];
        *state.title.lock().unwrap() = Some("a".into());
        let persisted = park_current_chat(&state, Some(next.clone())).unwrap();
        let list = state
            .conversations
            .lock()
            .unwrap()
            .get(&persisted)
            .cloned()
            .unwrap_or_default();
        history::save_conversations(&persisted, &list);
        assert!(history::load_conversations(&old).iter().any(|c| c.id == "a"));
        assert!(history::load_conversations(&next).iter().all(|c| c.id != "a"));
        let _ = std::fs::remove_file(history::get_chat_history_path(&old));
        let _ = std::fs::remove_file(history::get_chat_history_path(&next));
    }
}

