use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};

use serde_json::json;
use tauri::{AppHandle, Emitter};

static ACTIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
static PENDING: LazyLock<Mutex<HashMap<String, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
/// Comments typed while this chat is already generating. The live turn reads
/// them between steps. They are not a second run.
static STEER: LazyLock<Mutex<HashMap<String, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static WAKING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
/// User pressed Stop. Queued thread updates and follow-ups stay dropped until
/// the next message they actually typed.
static SILENCED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
/// Off unless the user turns on "Resume the current turn".
static RESUME_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn set_resume_existing_turn(enabled: bool) {
    RESUME_ENABLED.store(enabled, Ordering::SeqCst);
}

pub fn resume_existing_turn_enabled() -> bool {
    RESUME_ENABLED.load(Ordering::SeqCst)
}

/// A finished process may continue the same chat only when the user opted in,
/// that chat is idle, and they did not press Stop.
pub fn should_auto_resume(
    enabled: bool,
    turn_active: bool,
    silenced: bool,
    has_pending: bool,
) -> bool {
    enabled && !turn_active && !silenced && has_pending
}

fn is_parent_chat(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with("mw-worker-")
        && !id.starts_with("sub-run-")
        && !id.starts_with("thread-")
}

pub fn set_parent_turn_active(conversation_id: Option<&str>, active: bool) {
    let Some(id) = conversation_id.filter(|s| is_parent_chat(s)) else {
        return;
    };
    if let Ok(mut g) = ACTIVE.lock() {
        if active {
            g.insert(id.to_string());
        } else {
            g.remove(id);
        }
    }
}

pub fn parent_turn_active(conversation_id: &str) -> bool {
    ACTIVE
        .lock()
        .ok()
        .map(|g| g.contains(conversation_id))
        .unwrap_or(false)
}

pub fn enqueue_parent_message(conversation_id: &str, text: String) {
    if !is_parent_chat(conversation_id) || is_silenced(conversation_id) {
        return;
    }
    if let Ok(mut g) = PENDING.lock() {
        g.entry(conversation_id.to_string()).or_default().push(text);
    }
    wake_waiters();
}

pub fn enqueue_user_steer(conversation_id: &str, text: String) {
    if !is_parent_chat(conversation_id) || text.trim().is_empty() || is_silenced(conversation_id) {
        return;
    }
    if let Ok(mut g) = STEER.lock() {
        g.entry(conversation_id.to_string()).or_default().push(text);
    }
    wake_waiters();
}

pub fn take_user_steers(conversation_id: &str) -> Vec<String> {
    STEER
        .lock()
        .ok()
        .and_then(|mut g| g.remove(conversation_id))
        .unwrap_or_default()
}

pub fn take_pending(conversation_id: &str) -> Vec<String> {
    PENDING
        .lock()
        .ok()
        .and_then(|mut g| g.remove(conversation_id))
        .unwrap_or_default()
}

pub fn has_pending(conversation_id: &str) -> bool {
    PENDING.lock().is_ok_and(|g| g.contains_key(conversation_id))
}

static UPDATES: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn wake_waiters() {
    UPDATES.notify_waiters();
}

pub fn needs_attention(id: &str) -> bool {
    crate::agent::subagents::has_children(id)
        || has_pending(id)
        || has_steer(id)
}

fn has_steer(id: &str) -> bool {
    STEER.lock().is_ok_and(|g| g.contains_key(id)) || crate::agent::subagents::has_mail(id)
}

/// Keep the current turn alive without model polling. Subscribe before checking
/// the queues so a fast completion cannot be lost between the check and await.
pub async fn wait_for_update(id: &str, cancel: &tokio_util::sync::CancellationToken) {
    loop {
        let changed = UPDATES.notified();
        if !crate::agent::subagents::has_children(id) || has_pending(id) || has_steer(id) {
            return;
        }
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = changed => {}
        }
    }
}

pub fn is_silenced(conversation_id: &str) -> bool {
    SILENCED
        .lock()
        .ok()
        .map(|g| g.contains(conversation_id))
        .unwrap_or(false)
}

/// Drop anything waiting to wake this chat. Stop means the agent stays stopped.
pub fn silence_parent(conversation_id: &str) {
    if !is_parent_chat(conversation_id) {
        return;
    }
    if let Ok(mut g) = PENDING.lock() {
        g.remove(conversation_id);
    }
    if let Ok(mut g) = SILENCED.lock() {
        g.insert(conversation_id.to_string());
    }
}

/// Save comments typed during the turn so Stop does not erase them.
pub fn persist_user_steers(state: &crate::agent::models::AgentState, conversation_id: &str) {
    let notes = take_user_steers(conversation_id);
    if notes.is_empty() {
        return;
    }
    let current = state
        .current_conversation_id
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let mut hist = if current.as_deref() == Some(conversation_id) {
        state.history.lock().ok().map(|g| g.clone()).unwrap_or_default()
    } else {
        state
            .conversations
            .lock()
            .ok()
            .and_then(|map| {
                map.values()
                    .flatten()
                    .find(|c| c.id == conversation_id)
                    .map(|c| c.history.clone())
            })
            .unwrap_or_default()
    };
    for note in notes {
        let text = note.trim();
        if text.is_empty() {
            continue;
        }
        if hist.iter().rev().take(6).any(|m| m.role == "user" && m.content.trim() == text) {
            continue;
        }
        hist.push(crate::agent::models::ChatMessage {
            role: "user".to_string(),
            content: text.to_string(),
            timestamp: crate::agent::commands::history::now_f64(),
            stats: None,
            model: None,
            feedback: None,
            hidden: false,
        });
    }
    if current.as_deref() == Some(conversation_id) {
        if let Ok(mut live) = state.history.lock() {
            *live = hist.clone();
        }
    }
    if let Ok(mut map) = state.conversations.lock() {
        for list in map.values_mut() {
            if let Some(conv) = list.iter_mut().find(|c| c.id == conversation_id) {
                conv.history = hist;
                break;
            }
        }
    }
}

pub fn clear_parent_silence(conversation_id: &str) {
    if let Ok(mut g) = SILENCED.lock() {
        g.remove(conversation_id);
    }
}

/// Queue an update and, if the parent is idle, nudge the UI. The queue stays
/// until a parent turn claims it.
pub fn notify_parent_finished(app: &AppHandle, conversation_id: Option<&str>, text: String) {
    if let Some(id) = conversation_id.filter(|id| crate::agent::subagents::thread_is_live(id)) {
        crate::agent::subagents::push_mail(id, text);
        return;
    }
    let Some(id) = conversation_id.filter(|s| is_parent_chat(s)) else {
        return;
    };
    if is_silenced(id) {
        return;
    }
    enqueue_parent_message(id, text);
    if !should_auto_resume(
        resume_existing_turn_enabled(),
        parent_turn_active(id),
        false,
        true,
    ) {
        return;
    }
    schedule_wake(app.clone(), id.to_string());
}

pub fn schedule_wake_if_idle(app: &AppHandle, conversation_id: Option<&str>) {
    let Some(id) = conversation_id.filter(|s| is_parent_chat(s)) else {
        return;
    };
    if !should_auto_resume(
        resume_existing_turn_enabled(),
        parent_turn_active(id),
        is_silenced(id),
        has_pending(id),
    ) {
        return;
    }
    schedule_wake(app.clone(), id.to_string());
}

fn schedule_wake(app: AppHandle, id: String) {
    {
        let Ok(mut waking) = WAKING.lock() else {
            return;
        };
        if !waking.insert(id.clone()) {
            return;
        }
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        if !resume_existing_turn_enabled() || parent_turn_active(&id) || is_silenced(&id) {
            if let Ok(mut waking) = WAKING.lock() {
                waking.remove(&id);
            }
            if is_silenced(&id) {
                let _ = take_pending(&id);
            }
            return;
        }
        if let Ok(mut waking) = WAKING.lock() {
            waking.remove(&id);
        }
        let updates = take_pending(&id);
        if updates.is_empty() {
            return;
        }
        let body = format!(
            "<subagent_update>\n{}\n</subagent_update>\nThe background thread finished. Use this result and reply to the user. Do not stay silent, and do not wait for another thread unless you still need it.",
            updates.join("\n\n")
        );
        if app
            .emit(
                "parent_resume",
                json!({
                    "conversationId": id,
                    "message": body,
                }),
            )
            .is_err()
        {
            for text in updates {
                enqueue_parent_message(&id, text);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

    fn reset() {
        ACTIVE.lock().unwrap().clear();
        PENDING.lock().unwrap().clear();
        WAKING.lock().unwrap().clear();
        SILENCED.lock().unwrap().clear();
    }

    #[test]
    fn queues_while_parent_turn_is_active() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        set_parent_turn_active(Some("abc"), true);
        enqueue_parent_message("abc", "done".into());
        assert!(parent_turn_active("abc"));
        assert_eq!(take_pending("abc"), vec!["done".to_string()]);
        set_parent_turn_active(Some("abc"), false);
        assert!(!parent_turn_active("abc"));
    }

    #[test]
    fn ignores_worker_conversation_ids() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        enqueue_parent_message("mw-worker-1", "x".into());
        enqueue_parent_message("sub-run-9", "y".into());
        enqueue_parent_message("thread-abc", "z".into());
        assert!(take_pending("mw-worker-1").is_empty());
        assert!(take_pending("sub-run-9").is_empty());
        assert!(take_pending("thread-abc").is_empty());
    }

    #[test]
    fn coalesces_multiple_updates() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        enqueue_parent_message("boss", "one".into());
        enqueue_parent_message("boss", "two".into());
        let got = take_pending("boss");
        assert_eq!(got, vec!["one".to_string(), "two".to_string()]);
        assert!(take_pending("boss").is_empty());
    }

    #[test]
    fn take_pending_claims_the_queue() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        enqueue_parent_message("boss", "one".into());
        assert_eq!(take_pending("boss"), vec!["one".to_string()]);
        enqueue_parent_message("boss", "later".into());
        assert_eq!(take_pending("boss"), vec!["later".to_string()]);
        assert!(!has_pending("boss"));
    }

    #[test]
    fn auto_resume_stays_off_until_the_setting_is_on() {
        assert!(!should_auto_resume(false, false, false, true));
        assert!(!should_auto_resume(true, true, false, true));
        assert!(!should_auto_resume(true, false, true, true));
        assert!(!should_auto_resume(true, false, false, false));
        assert!(should_auto_resume(true, false, false, true));
    }

    #[test]
    fn one_chat_does_not_take_another_chats_queue() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        enqueue_parent_message("chat-a", "a-done".into());
        enqueue_parent_message("chat-b", "b-done".into());
        assert_eq!(take_pending("chat-a"), vec!["a-done".to_string()]);
        assert_eq!(take_pending("chat-b"), vec!["b-done".to_string()]);
    }

    #[test]
    fn stop_drops_a_queued_thread_update() {
        let _lock = TEST_LOCK.lock().unwrap();
        reset();
        enqueue_parent_message("boss", "done".into());
        silence_parent("boss");
        assert!(is_silenced("boss"));
        assert!(!has_pending("boss"));
        enqueue_parent_message("boss", "later".into());
        assert!(!has_pending("boss"));
        clear_parent_silence("boss");
        assert!(!is_silenced("boss"));
    }
}
