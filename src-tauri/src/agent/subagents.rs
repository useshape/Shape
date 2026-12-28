//! Background threads: a child chat tab reports once when it finishes.
//! Default checkout is shared. `isolation=worktree` uses a sibling git worktree.

use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use futures::FutureExt;
use reqwest::Client;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio_util::sync::CancellationToken;

use crate::agent::checkout::{self, Isolation};
use crate::agent::commands::history;
use crate::agent::commands::run_turn::{self, AgentTurnConfig};
use crate::agent::commands::streaming::ProxyContext;
use crate::agent::model_router;
use crate::agent::models::{AgentState, ChatMessage};
use crate::agent::prompts;
use crate::agent::tools::schema;
use crate::commands::pty::PtyState;
use crate::core::workspace_trust::WorkspaceTrustState;

const MAX_SUBAGENTS: usize = 4;
const SWARM_SUBAGENTS: usize = 16;
const DEFAULT_SUBAGENT_MODEL: &str = crate::agent::model_router::MODEL_FAST;
static SWARM: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn set_swarm_mode(enabled: bool) {
    SWARM.store(enabled, Ordering::SeqCst);
}

pub fn swarm_mode() -> bool {
    SWARM.load(Ordering::SeqCst)
}

/// Greetings, thanks, and other short messages stay in this chat even in swarm mode.
pub fn tiny_or_simple_request(user: &str) -> bool {
    let t = user.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "hi" | "hello" | "hey" | "yo" | "thanks" | "thank you" | "ok" | "okay" | "yes" | "no" | "sure"
    ) {
        return true;
    }
    let words = t.split_whitespace().count();
    if words <= 4 && t.len() <= 48 && !t.contains('\n') {
        return true;
    }
    // Short conversational questions stay in this chat. A real task names work to do.
    if words == 0 || words > 8 || t.len() > 72 || t.contains('\n') {
        return false;
    }
    let work = [
        "fix", "add", "build", "implement", "create", "refactor", "audit", "write",
        "change", "update", "remove", "delete", "make", "swarm", "improve", "edit",
        "rename", "install", "deploy", "test", "review", "migrate", "replace",
    ];
    !lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| work.contains(&word))
}

pub fn max_subagents() -> usize {
    if swarm_mode() {
        SWARM_SUBAGENTS
    } else {
        MAX_SUBAGENTS
    }
}

fn is_auto_model(id: &str) -> bool {
    let t = id.trim();
    t.is_empty()
        || t.eq_ignore_ascii_case("auto")
        || t.eq_ignore_ascii_case("openrouter/auto")
        || t == crate::agent::model_router::MODEL_FAST
}

fn normalize_model_id(id: &str) -> String {
    if is_auto_model(id) {
        DEFAULT_SUBAGENT_MODEL.to_string()
    } else {
        id.trim().to_string()
    }
}

fn allowed_subagent_models(models: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in models {
        let id = normalize_model_id(raw);
        if id.is_empty() || out.iter().any(|x| x == &id) {
            continue;
        }
        out.push(id);
    }
    if out.is_empty() {
        out.push(DEFAULT_SUBAGENT_MODEL.to_string());
    }
    out
}

fn model_allowed(id: &str, allowed: &[String]) -> bool {
    if is_auto_model(id) {
        return allowed.iter().any(|m| is_auto_model(m));
    }
    allowed.iter().any(|m| m == id)
}

/// Clamp a spawn request to the user's subagent allowlist. Never falls back to the parent chat model.
pub fn pick_subagent_model(requested: Option<&str>, allowed: &[String], default: &str) -> String {
    let allowed = allowed_subagent_models(allowed);
    let fallback = if model_allowed(default, &allowed) {
        normalize_model_id(default)
    } else {
        allowed[0].clone()
    };
    if let Some(req) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let id = normalize_model_id(req);
        if model_allowed(&id, &allowed) {
            return id;
        }
    }
    fallback
}

pub fn set_policy(state: &AgentState, models: Option<Vec<String>>, default: Option<String>) {
    let allowed = allowed_subagent_models(&models.unwrap_or_default());
    let chosen = pick_subagent_model(None, &allowed, default.as_deref().unwrap_or(DEFAULT_SUBAGENT_MODEL));
    if let Ok(mut g) = state.subagent_models.lock() {
        *g = allowed;
    }
    if let Ok(mut g) = state.subagent_default_model.lock() {
        *g = chosen;
    }
}

pub fn resolve_model(state: &AgentState, requested: Option<&str>) -> String {
    let allowed = state
        .subagent_models
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| vec![DEFAULT_SUBAGENT_MODEL.to_string()]);
    let default = state
        .subagent_default_model
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| DEFAULT_SUBAGENT_MODEL.to_string());
    pick_subagent_model(requested, &allowed, &default)
}

pub fn policy_line(state: &AgentState) -> String {
    let allowed = state
        .subagent_models
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| vec![DEFAULT_SUBAGENT_MODEL.to_string()]);
    let default = state
        .subagent_default_model
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| DEFAULT_SUBAGENT_MODEL.to_string());
    format!(
        "Thread models allowed: {}. Default: {}. Do not pass any other model to spawn_subagent — disallowed ids are ignored and never inherit the parent chat model.{}",
        allowed.join(", "),
        default,
        if swarm_mode() {
            " Swarm mode is on. Unless this is a tiny request or a simple message, delegate independent parts to helpers. A small project may only need a few. A larger project can use more. Keep working yourself, and coordinate them with list_subagents, message_subagent, and stop_subagent."
        } else {
            ""
        }
    )
}

pub fn is_thread_id(id: &str) -> bool {
    id.starts_with("thread-") || id.starts_with("sub-run-")
}

/// A brand new thread. Follow-ups must not call this.
pub fn new_thread_id() -> String {
    format!("thread-{}", uuid::Uuid::new_v4())
}

/// A message to a thread that already exists keeps that id, running or finished.
pub fn followup_thread_id(existing_id: &str) -> String {
    existing_id.trim().to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadFollowup {
    /// The thread is still running. Hand it the message. Do not start another.
    Deliver,
    /// The thread finished. Start another turn on the same id.
    Resume,
    /// Nothing can run yet. Keep the message on the thread.
    SaveOnly,
}

pub fn thread_followup(live: bool, has_account: bool, has_folder: bool) -> ThreadFollowup {
    if live {
        ThreadFollowup::Deliver
    } else if has_account && has_folder {
        ThreadFollowup::Resume
    } else {
        ThreadFollowup::SaveOnly
    }
}

static RUNNING: AtomicUsize = AtomicUsize::new(0);

struct LiveThread {
    parent: String,
    cancel: CancellationToken,
}

static LIVE: LazyLock<Mutex<HashMap<String, LiveThread>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static MAIL: LazyLock<Mutex<HashMap<String, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn thread_is_live(id: &str) -> bool {
    LIVE.lock().ok().map(|g| g.contains_key(id)).unwrap_or(false)
}

/// A note for one thread. Another thread's mailbox is left alone.
pub fn push_mail(id: &str, text: String) {
    let id = id.trim();
    if id.is_empty() || text.trim().is_empty() {
        return;
    }
    if let Ok(mut mail) = MAIL.lock() {
        mail.entry(id.to_string()).or_default().push(text);
    }
    crate::agent::parent_resume::wake_waiters();
}

pub fn has_mail(id: &str) -> bool {
    MAIL.lock().is_ok_and(|mail| mail.contains_key(id))
}

pub fn take_mail(id: &str) -> Vec<String> {
    MAIL.lock()
        .ok()
        .and_then(|mut mail| mail.remove(id))
        .unwrap_or_default()
}

/// 0 = parent chat, 1 = thread, 2 = nested thread (max).
pub fn spawn_depth(conversation_id: Option<&str>) -> u8 {
    let Some(id) = conversation_id.filter(|s| !s.is_empty()) else {
        return 0;
    };
    if !is_thread_id(id) {
        return 0;
    }
    let parent = LIVE
        .lock()
        .ok()
        .and_then(|g| g.get(id).map(|t| t.parent.clone()))
        .unwrap_or_default();
    if is_thread_id(&parent) {
        2
    } else {
        1
    }
}

pub(crate) struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn try_reserve_slot() -> Result<SlotGuard, String> {
    let mut current = RUNNING.load(Ordering::SeqCst);
    loop {
        let cap = max_subagents();
        if current >= cap {
            return Err(format!(
                "At most {cap} threads can run at once. Wait for one to finish or keep working yourself."
            ));
        }
        match RUNNING.compare_exchange(current, current + 1, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return Ok(SlotGuard),
            Err(actual) => current = actual,
        }
    }
}

static TURN_SPAWNS: LazyLock<Mutex<HashMap<String, usize>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn word_number(word: &str) -> Option<usize> {
    match word {
        "a" | "an" | "one" | "single" => Some(1),
        "two" | "pair" => Some(2),
        "three" => Some(3),
        "four" => Some(4),
        "five" => Some(5),
        other => other.parse::<usize>().ok().filter(|n| *n > 0),
    }
}

/// Respect explicit counts. Independent work may otherwise use the bounded pool.
pub fn requested_spawn_budget(user: &str) -> usize {
    let t = user.to_ascii_lowercase();
    const NOUNS: &[&str] = &[
        "subagents",
        "subagent",
        "sub-agents",
        "sub-agent",
        "threads",
        "thread",
        "agents",
    ];
    for noun in NOUNS {
        let Some(idx) = t.find(noun) else { continue };
        let before = t[..idx].trim_end();
        let last = before
            .rsplit(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .unwrap_or("");
        if let Some(n) = word_number(last) {
            return n.clamp(1, max_subagents());
        }
    }
    max_subagents()
}

/// Reserve one spawn for this turn. Refuses once the request's budget is used.
pub fn claim_turn_spawn(turn_id: &str, budget: usize) -> Result<(), String> {
    if turn_id.is_empty() {
        return Ok(());
    }
    let budget = budget.clamp(1, max_subagents());
    let mut map = TURN_SPAWNS
        .lock()
        .map_err(|_| "Could not track threads for this turn.".to_string())?;
    let n = map.entry(turn_id.to_string()).or_insert(0);
    if *n >= budget {
        return Err(format!(
            "This request already started {n} thread(s). Do not call spawn_subagent again. Continue independently and incorporate existing results."
        ));
    }
    *n += 1;
    Ok(())
}

pub fn release_turn_spawn(turn_id: &str) {
    if turn_id.is_empty() {
        return;
    }
    let Ok(mut map) = TURN_SPAWNS.lock() else {
        return;
    };
    if let Some(n) = map.get_mut(turn_id) {
        *n = n.saturating_sub(1);
    }
}

pub fn clear_turn_spawns(turn_id: &str) {
    if let Ok(mut map) = TURN_SPAWNS.lock() {
        map.remove(turn_id);
    }
}

pub fn can_spawn() -> Result<(), String> {
    let cap = max_subagents();
    if RUNNING.load(Ordering::SeqCst) >= cap {
        Err(format!(
            "At most {cap} threads can run at once. Wait for one to finish or keep working yourself."
        ))
    } else {
        Ok(())
    }
}

#[cfg(test)]
pub fn running_count() -> usize {
    RUNNING.load(Ordering::SeqCst)
}

pub fn is_live(id: &str) -> bool {
    LIVE.lock()
        .ok()
        .map(|g| g.contains_key(id))
        .unwrap_or(false)
}

pub fn has_children(parent_id: &str) -> bool {
    LIVE.lock()
        .ok()
        .map(|g| g.values().any(|t| t.parent == parent_id))
        .unwrap_or(false)
}

pub fn is_direct_child(project_path: &str, parent_id: &str, thread_id: &str) -> bool {
    if let Some(parent) = LIVE.lock().ok().and_then(|live| live.get(thread_id).map(|thread| thread.parent.clone())) {
        return parent == parent_id;
    }
    history::find_conversation_by_id(thread_id, Some(project_path))
        .is_some_and(|(_, chat)| chat.kind == "thread" && chat.parent_id.as_deref() == Some(parent_id))
}

/// The parent chat that owns this helper network.
pub fn network_root(state: &AgentState, project_path: &str, id: &str) -> String {
    if !is_thread_id(id) {
        return id.to_string();
    }
    if let Some(parent) = LIVE.lock().ok().and_then(|g| g.get(id).map(|t| t.parent.clone())) {
        if !parent.is_empty() {
            return network_root(state, project_path, &parent);
        }
    }
    if let Some((_, conv)) = history::find_conversation_by_id(id, Some(project_path)) {
        if let Some(parent) = conv.parent_id.filter(|p| !p.is_empty()) {
            return network_root(state, project_path, &parent);
        }
    }
    let _ = state;
    id.to_string()
}

pub fn same_network(state: &AgentState, project_path: &str, a: &str, b: &str) -> bool {
    network_root(state, project_path, a) == network_root(state, project_path, b)
}

pub fn network_snapshot(
    state: &AgentState,
    project_path: &str,
    root: &str,
    focus: Option<&str>,
) -> String {
    history::hydrate_project_conversations(state, project_path);
    let convs = state
        .conversations
        .lock()
        .ok()
        .and_then(|map| map.get(project_path).cloned())
        .unwrap_or_else(|| history::load_conversations(project_path));
    let mut lines = Vec::new();
    for conv in convs.iter().filter(|c| c.kind == "thread") {
        let parent = conv.parent_id.as_deref().unwrap_or("");
        if parent != root && network_root(state, project_path, &conv.id) != root {
            continue;
        }
        if let Some(id) = focus {
            if conv.id != id {
                continue;
            }
        }
        let live = thread_is_live(&conv.id);
        let status = if live { "running" } else { "idle" };
        let last = conv
            .history
            .iter()
            .rev()
            .find(|m| m.role == "assistant")
            .map(|m| m.content.as_str())
            .unwrap_or("");
        let excerpt: String = last.chars().rev().take(if focus.is_some() { 1200 } else { 240 }).collect::<String>().chars().rev().collect();
        lines.push(format!(
            "{} | {} | {} | {}\n{}",
            conv.id,
            conv.title,
            status,
            parent,
            excerpt.trim()
        ));
    }
    if lines.is_empty() {
        if focus.is_some() {
            "No helper with that id is in this chat.".to_string()
        } else {
            "No helpers in this chat.".to_string()
        }
    } else {
        lines.join("\n\n")
    }
}

pub fn cancel_thread(id: &str) -> bool {
    LIVE.lock()
        .ok()
        .and_then(|g| g.get(id).map(|t| t.cancel.cancel()))
        .is_some()
}

pub fn cancel_children(parent_id: &str) -> Vec<String> {
    let Ok(g) = LIVE.lock() else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut parents = vec![parent_id];
    while let Some(parent) = parents.pop() {
        for (id, thread) in g.iter().filter(|(_, thread)| thread.parent == parent) {
            thread.cancel.cancel();
            ids.push(id.clone());
            parents.push(id);
        }
    }
    ids
}

fn register_live(id: &str, parent: &str, cancel: CancellationToken) {
    if let Ok(mut g) = LIVE.lock() {
        g.insert(
            id.to_string(),
            LiveThread {
                parent: parent.to_string(),
                cancel,
            },
        );
    }
}

fn unregister_live(id: &str) {
    if let Ok(mut g) = LIVE.lock() {
        g.remove(id);
    }
    crate::agent::parent_resume::wake_waiters();
}

fn emit_card(app: &AppHandle, payload: Value) {
    let _ = app.emit("agent-subagent", payload);
}

/// The next turn of a subagent chat is its own history plus the system prompt.
/// The new instruction is already the last user message, so it is not added twice.
pub fn thread_api_messages(system: &str, history: &[ChatMessage]) -> Vec<Value> {
    let mut out = vec![json!({"role": "system", "content": system})];
    for msg in history {
        if msg.hidden {
            continue;
        }
        if msg.role != "user" && msg.role != "assistant" {
            continue;
        }
        if msg.content.trim().is_empty() {
            continue;
        }
        out.push(json!({"role": msg.role, "content": msg.content}));
    }
    out
}

fn user_message(content: &str) -> ChatMessage {
    ChatMessage {
        role: "user".to_string(),
        content: content.to_string(),
        timestamp: history::now_f64(),
        stats: None,
        model: None,
        feedback: None,
        hidden: false,
    }
}

fn parent_thread_update(status: &str, body: &str) -> String {
    if status == "cancelled" {
        format!(
            "{body}\n\nThe user stopped this helper. Decide whether the original request still needs this work. If it does, start the helper again. If the user stopped it because the task should end, stop and say so."
        )
    } else {
        body.to_string()
    }
}

fn assistant_message(content: &str, model: &str) -> ChatMessage {
    ChatMessage {
        role: "assistant".to_string(),
        content: content.to_string(),
        timestamp: history::now_f64(),
        stats: None,
        model: Some(model.to_string()),
        feedback: None,
        hidden: false,
    }
}

pub struct SpawnedThread {
    pub id: String,
    pub isolation: Isolation,
    pub note: String,
}

pub fn resolve_isolation(mode: &str, requested: Isolation, parent_trusted: bool) -> Result<Isolation, String> {
    let ask_like = mode.eq_ignore_ascii_case("ask") || mode.eq_ignore_ascii_case("plan");
    if ask_like {
        return Ok(Isolation::Shared);
    }
    if requested == Isolation::Worktree && !parent_trusted {
        return Err(
            "Workspace is not trusted. Trust this folder before using worktree isolation."
                .to_string(),
        );
    }
    Ok(requested)
}

pub fn spawn(
    app: AppHandle,
    project_path: String,
    sealed_project: Option<String>,
    api_key: String,
    model: String,
    parent_mode: String,
    task: String,
    title: String,
    isolation: Isolation,
    parent_conversation_id: Option<String>,
    parent_turn_id: Option<String>,
    history_store: String,
) -> Result<SpawnedThread, String> {
    let isolation = resolve_isolation(&parent_mode, isolation, {
        let trust = app.state::<WorkspaceTrustState>();
        trust.is_trusted(&project_path)
    })?;
    let checkout = checkout::prepare(&project_path, &title, isolation);
    let actual_isolation = if checkout.isolated {
        Isolation::Worktree
    } else {
        Isolation::Shared
    };
    if checkout.isolated {
        app.state::<WorkspaceTrustState>()
            .set_trusted(&checkout.project_path, true);
    }
    let _slot = try_reserve_slot()?;
    let id = new_thread_id();
    let cancel = CancellationToken::new();
    let parent = parent_conversation_id.clone().unwrap_or_default();
    {
        let agent_state = app.state::<AgentState>();
        agent_state.register_cancel_token(&id, cancel.clone());
        if !parent.is_empty() {
            let parent_policy = agent_state.turn_policy_for(Some(&parent));
            agent_state.set_turn_policy_for(&id, parent_policy);
            agent_state.set_session_packs(&id, agent_state.session_packs(&parent));
        }
    }
    register_live(&id, &parent, cancel.clone());

    emit_card(
        &app,
        json!({
            "id": id,
            "title": title,
            "task": task,
            "model": model,
            "activity": "Starting…",
            "status": "running",
            "isolation": actual_isolation.as_str(),
            "turnId": parent_turn_id,
            "conversationId": parent_conversation_id,
            "threadId": id,
        }),
    );

    let spawn_id = id.clone();
    let title_for_task = title.clone();
    let task_for_task = task.clone();
    let model_for_task = model.clone();
    let isolation_for_task = actual_isolation;
    let parent_for_task = parent_conversation_id.clone();
    let parent_turn_for_task = parent_turn_id.clone();
    let cancel_for_task = cancel.clone();
    let store_for_task = history_store.clone();
    let checkout_note = checkout.note.clone();
    let checkout_for_task = checkout;
    tauri::async_runtime::spawn(async move {
        let _slot = _slot;
        let outcome = AssertUnwindSafe(run_thread_inner(
            app.clone(),
            project_path,
            sealed_project,
            api_key,
            model_for_task.clone(),
            parent_mode,
            task_for_task.clone(),
            title_for_task.clone(),
            spawn_id.clone(),
            checkout_for_task,
            parent_for_task.clone(),
            parent_turn_for_task.clone(),
            store_for_task.clone(),
            cancel_for_task.clone(),
            None,
        ))
        .catch_unwind()
        .await;

        let agent_state = app.state::<AgentState>();
        agent_state.clear_in_flight_conversation(&spawn_id);

        let (status, activity, transcript, branch) = match outcome {
            Ok(Ok(done)) => {
                let line = done
                    .report
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("Done")
                    .chars()
                    .take(96)
                    .collect::<String>();
                ("done", line, done.report, done.branch)
            }
            Ok(Err(err)) => {
                let status = if cancel_for_task.is_cancelled() {
                    "cancelled"
                } else {
                    "error"
                };
                (status, err.clone(), err, None::<String>)
            }
            Err(_) => (
                "error",
                "Thread panicked".to_string(),
                "Thread panicked".to_string(),
                None,
            ),
        };
        let status = if cancel_for_task.is_cancelled() {
            "cancelled"
        } else {
            status
        };

        emit_card(
            &app,
            json!({
                "id": spawn_id,
                "title": title_for_task,
                "task": task_for_task,
                "model": model_for_task,
                "activity": activity,
                "status": status,
                "transcript": transcript,
                "isolation": isolation_for_task.as_str(),
                "branch": branch,
                "turnId": parent_turn_for_task,
                "conversationId": parent_for_task,
                "threadId": spawn_id,
            }),
        );

        let _ = app.emit(
            "chat_complete",
            json!({
                "conversationId": spawn_id,
                "error": if status == "error" { Some(activity.clone()) } else { None },
                "content": transcript,
            }),
        );

        let branch_line = branch
            .as_deref()
            .map(|b| format!("\nBranch: `{b}` (not merged)."))
            .unwrap_or_default();
        let mut update = format!(
            "Thread \"{title_for_task}\" ({spawn_id}) {status}.{branch_line}\n\n{transcript}"
        );
        if status == "error" {
            update.push_str(
                "\n\nThis thread failed. Call spawn_subagent once more for the same task with a different allowed model. If that attempt fails too, do the task in this chat and say what went wrong.",
            );
        }
        let clipped: String = update.chars().take(1500).collect();
        if let Some(parent) = parent_for_task.as_deref() {
            history::patch_subagent_ref_status(
                &agent_state,
                &store_for_task,
                parent,
                &spawn_id,
                status,
            );
        }
        crate::agent::parent_resume::notify_parent_finished(
            &app,
            parent_for_task.as_deref(),
            parent_thread_update(status, &clipped),
        );
        unregister_live(&spawn_id);
    });

    Ok(SpawnedThread {
        id,
        isolation: actual_isolation,
        note: checkout_note,
    })
}

struct ThreadDone {
    report: String,
    branch: Option<String>,
}

async fn run_thread_inner(
    app: AppHandle,
    project_path: String,
    sealed_project: Option<String>,
    api_key: String,
    model: String,
    parent_mode: String,
    task: String,
    title: String,
    id: String,
    checkout: checkout::Checkout,
    parent_conversation_id: Option<String>,
    parent_turn_id: Option<String>,
    history_store: String,
    cancel: CancellationToken,
    prior_history: Option<Vec<ChatMessage>>,
) -> Result<ThreadDone, String> {
    let ask_like = parent_mode.eq_ignore_ascii_case("ask")
        || parent_mode.eq_ignore_ascii_case("plan");
    let talk = parent_mode.eq_ignore_ascii_case("agent");
    emit_card(
        &app,
        json!({
            "id": id,
            "activity": if checkout.isolated { "Worktree ready…" } else { "Working…" },
            "status": "running",
            "branch": checkout.branch,
            "isolation": if checkout.isolated { "worktree" } else { "shared" },
            "turnId": parent_turn_id,
            "conversationId": parent_conversation_id,
            "threadId": id,
        }),
    );

    let agent_state = app.state::<AgentState>();
    let index_state = app.state::<crate::agent::index::IndexState>();
    let mcp_state = app.state::<crate::mcp::McpState>();
    let pty_state = app.state::<PtyState>();
    let client = Client::new();

    let model_norm = model_router::normalize_model(&model);
    let proxy_model = model_router::proxy_model_id(&model);
    let family = model_router::model_family(&model_norm);

    let parent_id = parent_conversation_id.clone().unwrap_or_default();
    let parent_packs = agent_state.session_packs(&parent_id);
    let steer = if talk {
        crate::agent::decide::Packs::talk()
    } else {
        parent_packs
    };
    let mode = if ask_like {
        "Ask"
    } else if talk {
        "Agent"
    } else {
        "Code"
    };
    let mut tools = schema::assemble_tools(
        family,
        &steer.into(),
        mode,
        agent_state.chat_memory_enabled(),
    );
    if talk && ask_like {
        tools = schema::apply_talk_tools(tools);
    }
    schema::include_helper_network(&mut tools);
    if spawn_depth(Some(&id)) >= 2 || is_thread_id(&parent_id) {
        schema::strip_spawn_subagent(&mut tools);
    }
    let parent_policy = agent_state.turn_policy_for(Some(&parent_id));
    if parent_policy.mega_cook {
        schema::include_check_done(&mut tools);
    }
    schema::strip_disabled_tools(&mut tools, &parent_policy.disabled_tools);

    let cook = if parent_policy.mega_cook {
        "\n\nMega cook is on. Decide whether this task needs extra checking. Simple work can finish directly. Use check_done when the result is complex or easy to get wrong."
    } else {
        ""
    };
    let system = format!(
        "{}\n\n{}\n\n{}\n\nYou are named \"{title}\" (id {id}).{cook}",
        prompts::SUBAGENT_MD.trim(),
        prompts::family_prompt(family).trim(),
        prompts::response_detail_instruction(parent_policy.response_detail),
    );
    let user = format!("{task}\n\n<isolation>\n{}\n</isolation>", checkout.note);

    let mut api_messages = if let Some(prior) = prior_history.as_ref() {
        thread_api_messages(&system, prior)
    } else {
        vec![
            json!({"role": "system", "content": system}),
            json!({"role": "user", "content": user}),
        ]
    };
    if api_messages.len() < 2 {
        return Err("That thread has no messages to continue.".into());
    }

    let turn_id = uuid::Uuid::new_v4().to_string();
    let worker_conv = id.clone();
    let proxy_ctx = ProxyContext::new("subagent")
        .with_turn(Some(turn_id.clone()), Some(worker_conv.clone()))
        .with_project_path(Some(checkout.project_path.clone()));

    let _ = agent_state.try_begin_in_flight(turn_id.clone(), Some(worker_conv.clone()));
    let seed_history = vec![user_message(&task)];
    if prior_history.is_none() && !parent_id.is_empty() {
        let _ = history::upsert_thread_conversation(
            &agent_state,
            &history_store,
            &id,
            &title,
            &parent_id,
            seed_history,
        );
    }
    let _ = app.emit(
        "chat_started",
        json!({
            "turnId": turn_id,
            "conversationId": worker_conv,
            "title": title,
            "model": model_norm,
        }),
    );
    let _ = app.emit(
        "chat_token",
        json!({
            "chunk": format!("\n"),
            "turnId": turn_id,
            "conversationId": worker_conv,
        }),
    );

    let sealed = if talk {
        sealed_project.as_deref().or(Some(project_path.as_str()))
    } else {
        sealed_project.as_deref()
    };

    let outcome = run_turn::run_agent_turn(AgentTurnConfig {
        client: &client,
        api_key: &api_key,
        api_messages: &mut api_messages,
        tools: &tools,
        model: &model_norm,
        proxy_model: &proxy_model,
        mode,
        project_path: &checkout.project_path,
        history_store: &history_store,
        sealed_project: sealed,
        app_handle: &app,
        agent_state: &*agent_state,
        index_state: Some(&*index_state),
        mcp_state: Some(&*mcp_state),
        pty_state: Some(&*pty_state),
        cancel,
        proxy_ctx,
        max_loops: run_turn::max_loops_for_mode(mode),
        emit_complete: true,
        known_files: Vec::new(),
    })
    .await
    .map_err(|e| e.to_string())?;

    let report = if let Some(err) = outcome.interrupt_error {
        return Err(err);
    } else {
        outcome.response_text
    };

    if !parent_id.is_empty() {
        let _ = history::append_thread_messages(
            &agent_state,
            &history_store,
            &id,
            vec![assistant_message(&report, &model_norm)],
        );
        history::patch_subagent_ref_status(
            &agent_state,
            &history_store,
            &parent_id,
            &id,
            "done",
        );
    }

    Ok(ThreadDone {
        report,
        branch: checkout.branch,
    })
}

/// A finished subagent is still the same chat. A new message starts another turn on that id.
pub fn resume_finished_thread(
    app: AppHandle,
    id: &str,
    project_path: &str,
    api_key: &str,
) -> Result<(), String> {
    let resumed_id = followup_thread_id(id);
    let id = resumed_id.as_str();
    if thread_is_live(id) {
        return Ok(());
    }
    let (_, conv) = history::find_conversation_by_id(id, Some(project_path))
        .ok_or_else(|| format!("Thread {id} was not found"))?;
    let parent = conv.parent_id.clone().unwrap_or_default();
    let title = {
        let trimmed = conv.title.trim();
        if trimmed.is_empty() {
            "Thread".to_string()
        } else {
            trimmed.to_string()
        }
    };
    let model = conv
        .history
        .iter()
        .rev()
        .find_map(|msg| msg.model.clone())
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_SUBAGENT_MODEL.to_string());
    let history = conv.history.clone();
    let task = history
        .iter()
        .rev()
        .find(|msg| msg.role == "user")
        .map(|msg| msg.content.clone())
        .unwrap_or_default();
    let slot = try_reserve_slot()?;
    let cancel = CancellationToken::new();
    {
        let agent_state = app.state::<AgentState>();
        agent_state.register_cancel_token(id, cancel.clone());
    }
    register_live(id, &parent, cancel.clone());
    let checkout = checkout::prepare(project_path, &title, Isolation::Shared);
    emit_card(
        &app,
        json!({
            "id": id,
            "title": title,
            "task": task,
            "model": model,
            "activity": "Starting again…",
            "status": "running",
            "conversationId": parent,
            "threadId": id,
        }),
    );
    let id_owned = id.to_string();
    let project_owned = project_path.to_string();
    let api_owned = api_key.to_string();
    let parent_owned = parent.clone();
    let title_owned = title.clone();
    let task_owned = task.clone();
    let model_owned = model.clone();
    let store_owned = project_path.to_string();
    tauri::async_runtime::spawn(async move {
        let _slot = slot;
        let outcome = AssertUnwindSafe(run_thread_inner(
            app.clone(),
            project_owned,
            None,
            api_owned,
            model_owned.clone(),
            "Code".to_string(),
            task_owned.clone(),
            title_owned.clone(),
            id_owned.clone(),
            checkout,
            Some(parent_owned.clone()),
            None,
            store_owned.clone(),
            cancel.clone(),
            Some(history),
        ))
        .catch_unwind()
        .await;
        let agent_state = app.state::<AgentState>();
        agent_state.clear_in_flight_conversation(&id_owned);
        let (status, activity, transcript) = match outcome {
            Ok(Ok(done)) => ("done", "Done".to_string(), done.report),
            Ok(Err(err)) => {
                let status = if cancel.is_cancelled() { "cancelled" } else { "error" };
                (status, err.clone(), err)
            }
            Err(_) => ("error", "Thread panicked".to_string(), "Thread panicked".to_string()),
        };
        let status = if cancel.is_cancelled() { "cancelled" } else { status };
        emit_card(
            &app,
            json!({
                "id": id_owned,
                "title": title_owned,
                "activity": activity,
                "status": status,
                "transcript": transcript,
                "conversationId": parent_owned,
                "threadId": id_owned,
            }),
        );
        let _ = app.emit(
            "chat_complete",
            json!({
                "conversationId": id_owned,
                "error": if status == "error" { Some(activity.clone()) } else { None },
                "content": transcript,
            }),
        );
        if !parent_owned.is_empty() {
            crate::agent::parent_resume::notify_parent_finished(
                &app,
                Some(parent_owned.as_str()),
                parent_thread_update(
                    status,
                    &format!("Thread \"{title_owned}\" ({id_owned}) {status}.\n\n{transcript}"),
                ),
            );
        }
        unregister_live(&id_owned);
    });
    Ok(())
}

#[tauri::command]
pub fn message_thread(
    app: AppHandle,
    state: tauri::State<'_, AgentState>,
    id: String,
    text: String,
    project_path: Option<String>,
    access_token: Option<String>,
) -> Result<String, String> {
    let id = followup_thread_id(&id);
    if !is_thread_id(&id) {
        return Err("That is not a thread.".into());
    }
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("Message is empty.".into());
    }
    if let Some(path) = project_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        history::append_thread_messages(&state, path, &id, vec![user_message(&text)])
            .map_err(|e| e.to_string())?;
    }
    push_mail(&id, text);
    let live = thread_is_live(&id);
    emit_card(
        &app,
        json!({
            "id": id,
            "activity": "New instruction",
            "status": if live { "running" } else { "pending" },
        }),
    );
    let plan = thread_followup(
        live,
        access_token.as_deref().is_some_and(|token| !token.trim().is_empty()),
        project_path.as_deref().is_some_and(|path| !path.trim().is_empty()),
    );
    match plan {
        ThreadFollowup::Deliver => Ok("Delivered to the running thread.".into()),
        ThreadFollowup::SaveOnly => {
            let _ = take_mail(&id);
            Ok("Saved on the thread. It needs a signed-in account and a folder before it can start again.".into())
        }
        ThreadFollowup::Resume => {
            let _ = take_mail(&id);
            let token = access_token.unwrap_or_default();
            let path = project_path.unwrap_or_default();
            resume_finished_thread(app, &id, path.trim(), token.trim())?;
            Ok("Started that thread again with this message.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::models::{AgentState, ResponseDetail, TurnPolicy};

    #[test]
    fn spawned_thread_policy_keeps_parent_response_detail() {
        let agent = AgentState::new();
        let policy = TurnPolicy {
            response_detail: ResponseDetail::Detailed,
            ..TurnPolicy::default()
        };
        agent.set_turn_policy_for("parent", policy.clone());
        agent.set_turn_policy_for("child", agent.turn_policy_for(Some("parent")));

        assert_eq!(
            agent.turn_policy_for(Some("child")).response_detail,
            ResponseDetail::Detailed
        );
    }

    #[test]
    fn empty_allowlist_is_auto_even_if_opus_requested() {
        assert_eq!(
            pick_subagent_model(Some("anthropic/claude-opus-5.5"), &[], "auto"),
            crate::agent::model_router::MODEL_FAST
        );
    }

    #[test]
    fn mail_for_one_thread_does_not_leak() {
        let _ = take_mail("thread-mail-a");
        let _ = take_mail("thread-mail-b");
        push_mail("thread-mail-a", "one".into());
        push_mail("thread-mail-b", "two".into());
        assert_eq!(take_mail("thread-mail-a"), vec!["one".to_string()]);
        assert_eq!(take_mail("thread-mail-b"), vec!["two".to_string()]);
        assert!(take_mail("thread-mail-a").is_empty());
    }

    #[test]
    fn rejects_unlisted_flagship() {
        let allowed = vec!["auto".into(), "google/gemini-3.8-flash".into()];
        assert_eq!(
            pick_subagent_model(Some("anthropic/claude-opus-5.5"), &allowed, "auto"),
            crate::agent::model_router::MODEL_FAST
        );
    }

    #[test]
    fn accepts_allowed_model() {
        let allowed = vec!["auto".into(), "google/gemini-3.8-flash".into()];
        assert_eq!(
            pick_subagent_model(Some("google/gemini-3.8-flash"), &allowed, "auto"),
            "google/gemini-3.8-flash"
        );
    }

    #[test]
    fn auto_backend_slug_counts_as_auto() {
        assert_eq!(
            pick_subagent_model(Some("deepseek/deepseek-v4-flash"), &["auto".into()], "auto"),
            crate::agent::model_router::MODEL_FAST
        );
    }

    #[test]
    fn default_clamped_to_allowlist() {
        assert_eq!(
            pick_subagent_model(None, &["z-ai/glm-5.3-flash".into()], "anthropic/claude-opus-5.5"),
            "z-ai/glm-5.3-flash"
        );
    }

    #[test]
    fn tiny_requests_stay_out_of_swarm() {
        assert!(tiny_or_simple_request("hi"));
        assert!(tiny_or_simple_request("thanks"));
        assert!(tiny_or_simple_request("what is this?"));
        assert!(tiny_or_simple_request("how are you and who are you"));
        assert!(!tiny_or_simple_request("Audit the app and website for regressions"));
        assert!(!tiny_or_simple_request("fix the login bug in the settings page"));
    }

    #[test]
    fn swarm_raises_the_helper_cap_without_forcing_a_count() {
        set_swarm_mode(false);
        assert_eq!(max_subagents(), 4);
        set_swarm_mode(true);
        assert_eq!(max_subagents(), 16);
        set_swarm_mode(false);
        assert!(tiny_or_simple_request("hi"));
        assert!(!tiny_or_simple_request("improve this project, add a frontend marketing page"));
    }

    #[test]
    fn independent_work_can_fan_out_but_explicit_counts_are_respected() {
        assert_eq!(requested_spawn_budget("Audit the app and website"), max_subagents());
        assert_eq!(requested_spawn_budget("swarm with 30 subagents"), max_subagents());
        assert_eq!(requested_spawn_budget("use a subagent to audit the repo"), 1);
        assert_eq!(requested_spawn_budget("make a thread that writes a fable"), 1);
        assert_eq!(requested_spawn_budget("spawn 3 threads to review this"), 3);
        assert_eq!(requested_spawn_budget("two subagents, one for tests"), 2);
        assert!(claim_turn_spawn("turn-budget", 1).is_ok());
        assert!(claim_turn_spawn("turn-budget", 1).is_err());
        release_turn_spawn("turn-budget");
        assert!(claim_turn_spawn("turn-budget", 1).is_ok());
    }

    #[test]
    fn a_followup_restarts_that_thread_instead_of_minting_another() {
        let existing = "thread-9f3c";
        assert_eq!(followup_thread_id(existing), existing);
        assert_eq!(followup_thread_id("  thread-9f3c  "), existing);
        let minted = new_thread_id();
        assert!(minted.starts_with("thread-"));
        assert_ne!(minted, existing);
        assert_ne!(new_thread_id(), minted);
        assert_eq!(thread_followup(true, true, true), ThreadFollowup::Deliver);
        assert_eq!(thread_followup(false, true, true), ThreadFollowup::Resume);
        assert_eq!(thread_followup(false, false, true), ThreadFollowup::SaveOnly);
        assert_eq!(thread_followup(false, true, false), ThreadFollowup::SaveOnly);
        assert_eq!(followup_thread_id(existing), existing);
    }

    #[test]
    fn continuing_a_thread_sends_its_history_once() {
        let history = vec![
            user_message("look at the parser"),
            assistant_message("parser is fine", "model"),
            user_message("now check the tests"),
        ];
        let api = thread_api_messages("system", &history);
        assert_eq!(api.len(), 4);
        assert_eq!(api[0]["role"], "system");
        assert_eq!(api[1]["content"], "look at the parser");
        assert_eq!(api[3]["content"], "now check the tests");
        assert_eq!(
            api.iter().filter(|msg| msg["content"] == "now check the tests").count(),
            1
        );
    }

    #[test]
    fn thread_ids_are_not_parent_chats() {
        assert!(is_thread_id("thread-abc"));
        assert!(is_thread_id("sub-run-old"));
        assert!(!is_thread_id("12345"));
    }

    #[test]
    fn stopped_parent_cancels_descendants_but_not_neighbours() {
        let token = CancellationToken::new();
        let nested = CancellationToken::new();
        let other = CancellationToken::new();
        register_live("thread-parent", "cancel-test", token.clone());
        register_live("thread-child", "thread-parent", nested.clone());
        register_live("thread-neighbour", "other-test", other.clone());
        assert_eq!(cancel_children("cancel-test").len(), 2);
        assert!(token.is_cancelled() && nested.is_cancelled() && !other.is_cancelled());
        for id in ["thread-parent", "thread-child", "thread-neighbour"] {
            unregister_live(id);
        }
    }

    #[tokio::test]
    async fn parent_waits_for_its_worker_and_can_be_interrupted() {
        use crate::agent::parent_resume::{needs_attention, wait_for_update};
        use tokio::time::{timeout, Duration};
        let cancel = CancellationToken::new();
        register_live("thread-join-test", "join-test", CancellationToken::new());
        assert!(needs_attention("join-test"));
        assert!(timeout(Duration::from_millis(10), wait_for_update("join-test", &cancel)).await.is_err());
        cancel.cancel();
        timeout(Duration::from_secs(1), wait_for_update("join-test", &cancel)).await.unwrap();
        let next = CancellationToken::new();
        let release = async {
            tokio::task::yield_now().await;
            unregister_live("thread-join-test");
        };
        let (result, _) = tokio::join!(timeout(Duration::from_secs(1), wait_for_update("join-test", &next)), release);
        result.unwrap();
        assert!(!needs_attention("join-test"));
    }

    #[test]
    fn finishing_a_worker_during_parallel_streams_keeps_parent_state_isolated() {
        let state = AgentState::new();
        let alpha = "parallel-worker-alpha";
        let beta = "parallel-worker-beta";
        let alpha_worker = "thread-parallel-worker-alpha";
        let beta_worker = "thread-parallel-worker-beta";
        let beta_cancel = CancellationToken::new();

        assert!(state.try_begin_in_flight("parallel-alpha-turn".into(), Some(alpha.into())));
        assert!(state.try_begin_in_flight("parallel-beta-turn".into(), Some(beta.into())));
        register_live(alpha_worker, alpha, CancellationToken::new());
        register_live(beta_worker, beta, beta_cancel.clone());

        state.append_in_flight("alpha response", None, None, Some(alpha));
        state.append_in_flight("beta response", None, None, Some(beta));
        unregister_live(alpha_worker);
        let parents_after_completion = (has_children(alpha), has_children(beta));
        let beta_was_cancelled = beta_cancel.is_cancelled();
        let mut transcripts = Vec::new();
        for parent in [beta, alpha, beta] {
            *state.current_conversation_id.lock().unwrap() = Some(parent.into());
            let messages = state.history_for_persistence().unwrap();
            transcripts.push(
                messages
                    .into_iter()
                    .map(|message| message.content)
                    .collect::<Vec<_>>(),
            );
        }
        unregister_live(beta_worker);

        assert_eq!(parents_after_completion, (false, true));
        assert!(!beta_was_cancelled);
        assert_eq!(
            transcripts,
            vec![
                vec!["beta response"],
                vec!["alpha response"],
                vec!["beta response"],
            ],
        );
    }

    #[test]
    fn slot_is_released_after_guard_drops() {
        let before = running_count();
        {
            let _g = try_reserve_slot().expect("reserve");
            assert_eq!(running_count(), before + 1);
        }
        assert_eq!(running_count(), before);
    }

    #[test]
    fn worktree_refused_when_untrusted() {
        let err = resolve_isolation("Code", Isolation::Worktree, false).unwrap_err();
        assert!(err.to_ascii_lowercase().contains("not trusted"));
    }

    #[test]
    fn ask_and_plan_stay_shared() {
        assert_eq!(
            resolve_isolation("Ask", Isolation::Worktree, true).unwrap(),
            Isolation::Shared
        );
        assert_eq!(
            resolve_isolation("Plan", Isolation::Worktree, true).unwrap(),
            Isolation::Shared
        );
    }
}
