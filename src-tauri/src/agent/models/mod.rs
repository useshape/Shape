use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::commands::preview_render::DesignAgentOptions;

#[derive(Debug, Clone, Default)]
pub struct DesignPreviewState {
    pub options: Option<DesignAgentOptions>,
    pub gate_active: bool,
    pub sandbox_session_id: Option<String>,
}

/// Live component examples waiting for the user to pick one (`render_design_previews`).
#[derive(Debug, Clone)]
pub struct PendingDesignPick {
    #[allow(dead_code)]
    pub id: String,
    pub concepts: Vec<DesignPickConcept>,
    pub conversation_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DesignPickConcept {
    pub id: String,
    pub name: String,
    #[allow(dead_code)]
    pub style: String,
}

/// How the agent handles command execution approval for the current turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AutoRunMode {
    /// Every command asks for approval.
    Ask,
    /// Safe-listed commands run; everything else asks (default).
    #[default]
    Auto,
    /// Everything runs except hard-blocked commands (and protected classes).
    Always,
}

impl AutoRunMode {
    pub fn from_setting(value: Option<&str>) -> Self {
        match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
            Some("ask") | Some("ask_every_time") => Self::Ask,
            Some("always") | Some("run_everything") | Some("yolo") => Self::Always,
            _ => Self::Auto,
        }
    }
}

/// User preference for the amount of detail in agent-facing updates and replies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ResponseDetail {
    Concise,
    #[default]
    Balanced,
    Detailed,
}

impl ResponseDetail {
    pub fn from_setting(value: Option<&str>) -> Self {
        match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
            Some("concise") => Self::Concise,
            Some("detailed") => Self::Detailed,
            _ => Self::Balanced,
        }
    }
}

/// Shell network access. There is no unrestricted allow. Off blocks network
/// commands. Ask requires approval. Both still sit behind the hard denylist.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NetworkPolicy {
    Off,
    #[default]
    Ask,
}

impl NetworkPolicy {
    pub fn from_setting(value: Option<&str>) -> Self {
        match value.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
            Some("off") | Some("deny") | Some("block") => Self::Off,
            _ => Self::Ask,
        }
    }
}

/// Per-turn execution policy, set from user settings when the turn starts.
#[derive(Debug, Clone)]
pub struct TurnPolicy {
    pub auto_run_mode: AutoRunMode,
    /// When true, file edits/creations are staged and need user approval
    /// before they are written to disk.
    pub require_edit_approval: bool,
    /// Destructive git commands (reset/clean/restore…) always ask, even in
    /// "run everything" mode.
    pub protect_destructive_git: bool,
    /// Default approval mode for plugin_run (safest: Ask).
    pub plugin_approval_default: AutoRunMode,
    /// Per-toolkit override of plugin_approval_default.
    pub plugin_approvals: HashMap<String, AutoRunMode>,
    /// Disabled Composio slugs per toolkit.
    pub plugin_disabled_actions: HashMap<String, Vec<String>>,
    /// Workflow-preapproved plugin slugs (`toolkit:slug` and/or slug).
    pub plugin_auto_allow: HashSet<String>,
    /// List windows, capture one, and inspect running processes.
    pub computer_use: bool,
    /// Interpreters and programs may run through the shell. Hard-blocked commands stay blocked.
    pub shell_automation: bool,
    /// When false, browse tools are omitted and `load_tools` cannot add them.
    pub browse_enabled: bool,
    /// When false, web_search and visit_url stay unloaded and blocked.
    pub web_search_enabled: bool,
    /// When false, binary inspection stays unloaded and blocked.
    pub reverse_enabled: bool,
    /// Shell programs that open network connections.
    pub network_commands: NetworkPolicy,
    /// Hard kill for a one-shot command that is still running, in seconds.
    pub command_timeout_sec: u64,
    /// When false, a Plan turn does not become Code because the message has an edit verb.
    pub allow_capability_upgrade: bool,
    /// Cap on a file read that does not name a line range.
    pub max_context_lines: u32,
    /// This task may see environment-file names. Never copied from settings.
    pub env_keys: bool,
    /// This task may see environment-file values. Never copied from settings.
    pub env_values: bool,
    /// This task may create or change environment files. Never copied from settings.
    pub env_write: bool,
    /// Tool names the user turned off in settings.
    pub disabled_tools: Vec<String>,
    /// After the model says it is done, inject one completion check.
    pub confirm_done: bool,
    /// Sanity check the agent during the turn and keep it working until checked.
    pub mega_cook: bool,
    /// Wording detail for user-visible progress updates and final replies.
    pub response_detail: ResponseDetail,
}

impl Default for TurnPolicy {
    fn default() -> Self {
        Self {
            auto_run_mode: AutoRunMode::Auto,
            require_edit_approval: false,
            protect_destructive_git: true,
            plugin_approval_default: AutoRunMode::Ask,
            plugin_approvals: HashMap::new(),
            plugin_disabled_actions: HashMap::new(),
            plugin_auto_allow: HashSet::new(),
            computer_use: true,
            shell_automation: true,
            browse_enabled: true,
            web_search_enabled: true,
            reverse_enabled: false,
            network_commands: NetworkPolicy::Ask,
            command_timeout_sec: 600,
            allow_capability_upgrade: true,
            max_context_lines: 200,
            env_keys: false,
            env_values: false,
            env_write: false,
            disabled_tools: Vec::new(),
            confirm_done: false,
            mega_cook: false,
            response_detail: ResponseDetail::Balanced,
        }
    }
}

/// A file edit staged for user approval (content is held by the waiting tool
/// call; this is the bookkeeping the UI needs to resolve it).
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PendingEdit {
    pub id: String,
    pub path: String,
    pub is_new_file: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MessageStats {
    pub time_ms: f64,
    pub cost: f64,
    pub tokens: usize,
    pub input_tokens: usize,
    pub output_tokens: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credits_charged: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_auto: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_breakdown: Option<serde_json::Value>,
    /// Dashboard usage turn. Opens `/dashboard/settings/usage/{id}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    pub timestamp: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<MessageStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<String>,
    /// Kept in history for the model, omitted from the visible thread (fork prefix).
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub history: Vec<ChatMessage>,
    pub project_path: String,
    pub timestamp: f64,
    /// Set when the user renames the chat. Auto titles leave it alone.
    #[serde(default)]
    pub title_locked: bool,
    /// User turns recorded when the title was last accepted.
    #[serde(default)]
    pub title_anchor_turns: u32,
    /// Hidden from the sidebar; still opens from the command palette.
    #[serde(default)]
    pub archived: bool,
    /// Conversation surface. Legacy `"multiwork"` values are treated as `"chat"`.
    #[serde(default = "default_conversation_kind")]
    pub kind: String,
    /// Parent chat id when `kind` is `"thread"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
}

fn default_conversation_kind() -> String {
    "chat".to_string()
}

/// Click-through questions the agent is waiting on (`ask_user`).
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PendingAsk {
    pub id: String,
    pub questions_json: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
}

/// Represents a terminal command proposed by the AI that needs user approval.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PendingCommand {
    pub id: String,
    pub command: String,
    pub safety: String,
    pub reason: String,
    /// When set, approval runs this internal action instead of a shell command.
    /// e.g. `"git_commit"` with `payload` = commit message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InFlightTurn {
    pub turn_id: String,
    #[serde(default)]
    pub conversation_id: Option<String>,
    pub partial_content: String,
    pub started_at: f64,
    pub activity_label: Option<String>,
    /// Filled once the turn knows its model and context, so Stop can still
    /// show the message menu after the generation is cancelled.
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub used_auto: Option<bool>,
    #[serde(default)]
    pub context_breakdown: Option<serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChatGenerationState {
    pub is_generating: bool,
    pub turn_id: Option<String>,
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub conversation_ids: Vec<String>,
    pub partial_content: Option<String>,
    pub activity_label: Option<String>,
}

/// Pre-edit snapshot of a single file, captured the first time a turn touches it.
/// `original_content: None` means the file did not exist before the turn (it was
/// created), so restoring means deleting it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSnapshot {
    pub path: String,
    pub original_content: Option<String>,
}

/// All file snapshots captured for edits made starting at a given chat history
/// index (the index of the user message that kicked off the turn).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TurnCheckpoint {
    pub message_index: usize,
    pub files: Vec<FileSnapshot>,
}

#[derive(Debug, Clone)]
pub struct HistorySummary {
    pub body: String,
    /// First message after the section covered by this summary.
    pub end: usize,
    pub fingerprint: u64,
}

pub struct AgentState {
    pub history: Mutex<Vec<ChatMessage>>,
    pub title: Mutex<Option<String>>,
    /// User renamed this chat. Automatic titles must not replace it.
    pub title_locked: AtomicBool,
    /// User-message count when the title was last chosen. Retitle waits for ten more.
    pub title_anchor_turns: Mutex<u32>,
    pub current_project: Mutex<Option<String>>,
    pub conversations: Mutex<HashMap<String, Vec<Conversation>>>,
    pub current_conversation_id: Mutex<Option<String>>,
    /// Active coding conversation kind (`chat`).
    pub conversation_kind: Mutex<Option<String>>,
    pub cancellation_token: Mutex<CancellationToken>,
    /// Per-conversation cancel tokens so Stop only ends the chat you are looking at.
    pub cancel_tokens: Mutex<HashMap<String, CancellationToken>>,
    /// In-flight agent terminal session ids for stop/cancel (supports concurrent background jobs).
    pub active_terminals: Mutex<std::collections::HashSet<u32>>,
    /// Terminal commands awaiting user approval.
    pub pending_commands: Mutex<HashMap<String, PendingCommand>>,
    /// User decisions for pending commands: id -> approved. The waiting tool
    /// call consumes the decision and (on approval) executes the command.
    pub command_decisions: Mutex<HashMap<String, bool>>,
    /// File edits awaiting user approval.
    pub pending_edits: Mutex<HashMap<String, PendingEdit>>,
    /// User decisions for pending edits: id -> approved.
    pub edit_decisions: Mutex<HashMap<String, bool>>,
    /// Access-card decisions: id -> granted. A setting cannot fill this.
    pub access_decisions: Mutex<HashMap<String, bool>>,
    /// `ask_user` prompts waiting for click-through answers.
    pub pending_asks: Mutex<HashMap<String, PendingAsk>>,
    /// JSON answers (or `"__skipped__"`) keyed by ask id.
    pub ask_answers: Mutex<HashMap<String, String>>,
    /// Component preview sets waiting for a pick (`render_design_previews`).
    pub pending_design_picks: Mutex<HashMap<String, PendingDesignPick>>,
    /// Chosen concept id (or `"__skipped__"`) keyed by pick id.
    pub design_pick_answers: Mutex<HashMap<String, String>>,
    /// Execution policy for the active turn (auto-run mode, edit approval).
    pub turn_policy: Mutex<TurnPolicy>,
    /// Per-conversation policy so a second chat does not change the first turn's approvals.
    pub turn_policies: Mutex<HashMap<String, TurnPolicy>>,
    /// Input/output tokens per in-flight turn id.
    pub turn_meter: Mutex<HashMap<String, (usize, usize)>>,
    /// Compressed summary of older chat turns when history grows long.
    pub history_summary: Mutex<Option<HistorySummary>>,
    /// Partial assistant turns keyed by conversation id. Several chats can run at once.
    pub in_flight: Mutex<HashMap<String, InFlightTurn>>,
    /// Debounce timestamp for persisting in-flight partial content.
    pub in_flight_last_save: Mutex<f64>,
    /// Design-mode preview gate and temporary React sandbox session.
    pub design_preview: Mutex<DesignPreviewState>,
    /// Pre-edit file snapshots for the active conversation, keyed by the chat
    /// history index of the user turn that produced them. Restoring a checkpoint
    /// replays these (most recent first) back onto disk.
    pub file_checkpoints: Mutex<Vec<TurnCheckpoint>>,
    /// When true, `list_chats` / `read_chat` tools are offered to the model.
    pub chat_memory_enabled: AtomicBool,
    /// When true, the model may call `adversarial_review`.
    pub review_adversarial_enabled: AtomicBool,
    /// Ephemeral chat: history is not written to disk.
    pub incognito: AtomicBool,
    /// User-allowed model ids for `spawn_subagent` (never inherit the parent chat model).
    pub subagent_models: Mutex<Vec<String>>,
    /// Fallback when spawn omits model or the requested id is not allowed.
    pub subagent_default_model: Mutex<String>,
    /// Capability settled for each conversation. The kernel only upgrades it.
    pub capability: Mutex<HashMap<String, String>>,
    /// Tool packs loaded for each conversation. The set only grows.
    pub session_packs: Mutex<HashMap<String, crate::agent::decide::Packs>>,
}

impl Default for AgentState {
    fn default() -> Self {
        Self::new()
    }
}

const PARTIAL_CONTENT_CAP: usize = 4 * 1024 * 1024;

fn cap_partial_content(content: &mut String) {
    if content.len() <= PARTIAL_CONTENT_CAP {
        return;
    }
    let keep = PARTIAL_CONTENT_CAP / 2;
    let start = content.floor_char_boundary(content.len().saturating_sub(keep));
    let dropped = start;
    let tail = content[start..].to_string();
    *content = format!("…[truncated {dropped} bytes]\n{tail}");
}

/// A later review block replaces the running one instead of stacking a second card.
fn replace_review_block(content: &str, chunk: &str) -> String {
    let Some(block_start) = chunk.find("<review_debate") else {
        return format!("{content}{chunk}");
    };
    let Some(rel_end) = chunk[block_start..].find("</review_debate>") else {
        return format!("{content}{chunk}");
    };
    let block = &chunk[block_start..block_start + rel_end + "</review_debate>".len()];
    if let Some(existing) = content.rfind("<review_debate") {
        if let Some(rel) = content[existing..].find("</review_debate>") {
            let end = existing + rel + "</review_debate>".len();
            let mut out = String::with_capacity(content.len() + block.len());
            out.push_str(&content[..existing]);
            out.push_str(block);
            out.push_str(&content[end..]);
            return out;
        }
        return format!("{}{block}", &content[..existing]);
    }
    format!("{content}{chunk}")
}

impl AgentState {
    pub fn new() -> Self {
        Self {
            history: Mutex::new(Vec::new()),
            title: Mutex::new(None),
            title_locked: AtomicBool::new(false),
            title_anchor_turns: Mutex::new(0),
            current_project: Mutex::new(None),
            conversations: Mutex::new(HashMap::new()),
            current_conversation_id: Mutex::new(None),
            conversation_kind: Mutex::new(None),
            cancellation_token: Mutex::new(CancellationToken::new()),
            cancel_tokens: Mutex::new(HashMap::new()),
            active_terminals: Mutex::new(std::collections::HashSet::new()),
            pending_commands: Mutex::new(HashMap::new()),
            command_decisions: Mutex::new(HashMap::new()),
            pending_edits: Mutex::new(HashMap::new()),
            edit_decisions: Mutex::new(HashMap::new()),
            access_decisions: Mutex::new(HashMap::new()),
            pending_asks: Mutex::new(HashMap::new()),
            ask_answers: Mutex::new(HashMap::new()),
            pending_design_picks: Mutex::new(HashMap::new()),
            design_pick_answers: Mutex::new(HashMap::new()),
            turn_policy: Mutex::new(TurnPolicy::default()),
            turn_policies: Mutex::new(HashMap::new()),
            turn_meter: Mutex::new(HashMap::new()),
            history_summary: Mutex::new(None),
            in_flight: Mutex::new(HashMap::new()),
            in_flight_last_save: Mutex::new(0.0),
            design_preview: Mutex::new(DesignPreviewState::default()),
            file_checkpoints: Mutex::new(Vec::new()),
            chat_memory_enabled: AtomicBool::new(false),
            review_adversarial_enabled: AtomicBool::new(false),
            incognito: AtomicBool::new(false),
            subagent_models: Mutex::new(vec![crate::agent::model_router::MODEL_FAST.to_string()]),
            subagent_default_model: Mutex::new(crate::agent::model_router::MODEL_FAST.to_string()),
            capability: Mutex::new(HashMap::new()),
            session_packs: Mutex::new(HashMap::new()),
        }
    }

    pub fn sticky_capability(&self, conversation_id: &str) -> Option<crate::agent::decide::Capability> {
        self.capability
            .lock()
            .ok()
            .and_then(|map| map.get(conversation_id).cloned())
            .as_deref()
            .and_then(crate::agent::decide::Capability::parse)
    }

    pub fn set_capability(&self, conversation_id: &str, capability: crate::agent::decide::Capability) {
        if let Ok(mut map) = self.capability.lock() {
            map.insert(conversation_id.to_string(), capability.as_str().to_string());
        }
    }

    pub fn session_packs(&self, conversation_id: &str) -> crate::agent::decide::Packs {
        self.session_packs
            .lock()
            .ok()
            .and_then(|map| map.get(conversation_id).copied())
            .unwrap_or_default()
    }

    pub fn set_session_packs(&self, conversation_id: &str, packs: crate::agent::decide::Packs) {
        if let Ok(mut map) = self.session_packs.lock() {
            map.insert(conversation_id.to_string(), packs);
        }
    }

    pub fn incognito(&self) -> bool {
        self.incognito.load(Ordering::SeqCst)
    }

    pub fn set_incognito(&self, enabled: bool) {
        self.incognito.store(enabled, Ordering::SeqCst);
    }

    pub fn chat_memory_enabled(&self) -> bool {
        self.chat_memory_enabled.load(Ordering::SeqCst)
    }

    pub fn set_chat_memory_enabled(&self, enabled: bool) {
        self.chat_memory_enabled.store(enabled, Ordering::SeqCst);
    }

    pub fn review_adversarial_enabled(&self) -> bool {
        self.review_adversarial_enabled.load(Ordering::SeqCst)
    }

    pub fn set_review_adversarial_enabled(&self, enabled: bool) {
        self.review_adversarial_enabled.store(enabled, Ordering::SeqCst);
    }

    /// Claim this conversation's in-flight slot. Another chat may already be running.
    pub fn try_begin_in_flight(&self, turn_id: String, conversation_id: Option<String>) -> bool {
        let Some(key) = conversation_id.clone().filter(|s| !s.is_empty()) else {
            return false;
        };
        let Ok(mut guard) = self.in_flight.lock() else {
            return false;
        };
        if guard.contains_key(&key) {
            return false;
        }
        guard.insert(
            key.clone(),
            InFlightTurn {
                turn_id,
                conversation_id: Some(key),
                partial_content: String::new(),
                started_at: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs_f64())
                    .unwrap_or(0.0),
                activity_label: None,
                model: None,
                mode: None,
                reasoning_effort: None,
                used_auto: None,
                context_breakdown: None,
            },
        );
        true
    }

    pub fn any_in_flight(&self) -> bool {
        self.in_flight
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false)
    }

    /// Remove a turn's streamed transcript so a crash can still save it.
    pub fn take_in_flight_content(&self, turn_id: &str) -> Option<String> {
        let mut guard = self.in_flight.lock().ok()?;
        let key = guard
            .iter()
            .find(|(_, flight)| flight.turn_id == turn_id)
            .map(|(key, _)| key.clone())?;
        Some(guard.remove(&key)?.partial_content)
    }

    pub fn in_flight_contains_turn(&self, turn_id: &str) -> bool {
        self.in_flight
            .lock()
            .map(|g| g.values().any(|f| f.turn_id == turn_id))
            .unwrap_or(false)
    }

    /// Fresh cancel token for one conversation. Stop cancels only that chat.
    pub fn begin_cancel_token(&self, conversation_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        self.register_cancel_token(conversation_id, token.clone());
        if let Ok(mut current) = self.cancellation_token.lock() {
            *current = token.clone();
        }
        token
    }

    /// Store a cancel token without replacing the process-wide current token.
    pub fn register_cancel_token(&self, conversation_id: &str, token: CancellationToken) {
        if let Ok(mut map) = self.cancel_tokens.lock() {
            map.insert(conversation_id.to_string(), token);
        }
    }

    pub fn conversation_cancel_token(&self, conversation_id: &str) -> Option<CancellationToken> {
        self.cancel_tokens
            .lock()
            .ok()
            .and_then(|m| m.get(conversation_id).cloned())
    }

    #[allow(dead_code)]
    pub fn begin_in_flight(&self, turn_id: String, conversation_id: Option<String>) {
        let _ = self.try_begin_in_flight(turn_id, conversation_id);
    }

    pub fn set_in_flight_menu(
        &self,
        conversation_id: &str,
        model: &str,
        mode: &str,
        reasoning_effort: &str,
        used_auto: bool,
        context_breakdown: serde_json::Value,
    ) {
        let Ok(mut guard) = self.in_flight.lock() else {
            return;
        };
        let Some(flight) = guard.get_mut(conversation_id) else {
            return;
        };
        flight.model = Some(model.to_string());
        flight.mode = Some(mode.to_string());
        flight.reasoning_effort = Some(reasoning_effort.to_string());
        flight.used_auto = Some(used_auto);
        flight.context_breakdown = Some(context_breakdown);
    }

    pub fn set_in_flight_activity_label_for(&self, conversation_id: Option<&str>, label: Option<&str>) {
        let Ok(mut guard) = self.in_flight.lock() else {
            return;
        };
        let key = conversation_id
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                if guard.len() == 1 {
                    guard.keys().next().cloned()
                } else {
                    None
                }
            });
        let Some(key) = key else {
            return;
        };
        if let Some(in_flight) = guard.get_mut(&key) {
            in_flight.activity_label = label.map(|s| s.to_string());
        }
    }

    pub fn append_in_flight(
        &self,
        chunk: &str,
        activity_label: Option<&str>,
        project_path: Option<&str>,
        conversation_id: Option<&str>,
    ) {
        let (should_save, owner_conv_id, partial_snapshot) = {
            let mut guard = match self.in_flight.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            let key = conversation_id
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or_else(|| {
                    if guard.len() == 1 {
                        guard.keys().next().cloned()
                    } else {
                        None
                    }
                });
            let Some(key) = key else {
                return;
            };
            let Some(in_flight) = guard.get_mut(&key) else {
                return;
            };
            if chunk.contains("<review_debate") {
                in_flight.partial_content = replace_review_block(&in_flight.partial_content, chunk);
            } else {
                in_flight.partial_content.push_str(chunk);
            }
            cap_partial_content(&mut in_flight.partial_content);
            if let Some(label) = activity_label {
                in_flight.activity_label = Some(label.to_string());
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0);
            let last_ts = self
                .in_flight_last_save
                .lock()
                .map(|l| *l)
                .unwrap_or(0.0);
            let should_save = now - last_ts > 12.0;
            (
                should_save,
                in_flight.conversation_id.clone(),
                in_flight.partial_content.clone(),
            )
        };
        if !should_save {
            return;
        }
        let title_snapshot = self.title.lock().ok().and_then(|t| t.clone());
        if let Some(path) = project_path {
            let current_id = self
                .current_conversation_id
                .lock()
                .ok()
                .and_then(|g| g.clone());
            let owns_live = owner_conv_id.is_some() && owner_conv_id == current_id;
            if owns_live {
                let _ = crate::agent::commands::history::save_current_conversation_checkpoint(
                    self, path,
                );
            } else if let Some(conv_id) = owner_conv_id.as_deref() {
                // Background turn: persist partial onto the owning conversation only.
                let mut hist = {
                    let convs = self.conversations.lock().ok();
                    convs
                        .as_ref()
                        .and_then(|map| map.get(path))
                        .and_then(|list| list.iter().find(|c| c.id == conv_id))
                        .map(|c| c.history.clone())
                        .unwrap_or_default()
                };
                if hist.is_empty() {
                    // Fall back to live history only when it still belongs to this turn's chat.
                    if current_id.as_deref() == Some(conv_id) {
                        hist = self.history.lock().map(|h| h.clone()).unwrap_or_default();
                    }
                }
                if !hist.is_empty() {
                    hist = Self::merge_partial_into_history(hist, &partial_snapshot, None);
                    let stored_title = {
                        let convs = self.conversations.lock().ok();
                        convs
                            .as_ref()
                            .and_then(|map| map.get(path))
                            .and_then(|list| list.iter().find(|c| c.id == conv_id))
                            .map(|c| c.title.clone())
                    };
                    let title = stored_title
                        .or(title_snapshot)
                        .unwrap_or_else(|| "Untitled".to_string());
                    let _ = crate::agent::commands::history::upsert_conversation_snapshot(
                        self,
                        path,
                        conv_id,
                        &title,
                        hist,
                    );
                }
            }
        }
        if let Ok(mut last) = self.in_flight_last_save.lock() {
            *last = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0);
        }
    }

    #[allow(dead_code)]
    pub fn clear_in_flight(&self) {
        let current = self
            .current_conversation_id
            .lock()
            .ok()
            .and_then(|g| g.clone());
        if let (Some(id), Ok(mut guard)) = (current, self.in_flight.lock()) {
            guard.remove(&id);
        }
    }

    pub fn clear_in_flight_if(&self, turn_id: &str) {
        if let Ok(mut guard) = self.in_flight.lock() {
            guard.retain(|_, flight| flight.turn_id != turn_id);
        }
    }

    pub fn in_flight_turn_id(&self) -> Option<String> {
        self.in_flight_snapshot().map(|f| f.turn_id)
    }

    pub fn in_flight_conversation_id(&self) -> Option<String> {
        self.in_flight_snapshot().and_then(|f| f.conversation_id)
    }

    pub fn in_flight_snapshot(&self) -> Option<InFlightTurn> {
        let current = self
            .current_conversation_id
            .lock()
            .ok()
            .and_then(|g| g.clone())?;
        self.in_flight.lock().ok().and_then(|g| g.get(&current).cloned())
    }

    pub fn history_for_persistence(&self) -> Result<Vec<ChatMessage>, crate::core::error::AppError> {
        let base = self.history.lock()?.clone();
        let current_id = self.current_conversation_id.lock()?.clone();
        Ok(self.merge_in_flight_into_history_for(base, current_id.as_deref()))
    }

    pub fn merge_in_flight_into_history(&self, history: Vec<ChatMessage>) -> Vec<ChatMessage> {
        let current_id = self
            .current_conversation_id
            .lock()
            .ok()
            .and_then(|g| g.clone());
        self.merge_in_flight_into_history_for(history, current_id.as_deref())
    }

    pub fn merge_in_flight_into_history_for(
        &self,
        history: Vec<ChatMessage>,
        conversation_id: Option<&str>,
    ) -> Vec<ChatMessage> {
        let Some(viewing) = conversation_id else {
            return history;
        };
        let Some(in_flight) = self
            .in_flight
            .lock()
            .ok()
            .and_then(|g| g.get(viewing).cloned())
        else {
            return history;
        };
        Self::merge_partial_into_history(history, &in_flight.partial_content, Some(in_flight.started_at))
    }

    fn merge_partial_into_history(
        mut history: Vec<ChatMessage>,
        partial: &str,
        started_at: Option<f64>,
    ) -> Vec<ChatMessage> {
        if partial.is_empty() {
            return history;
        }
        if let Some(last) = history.last_mut() {
            if last.role == "assistant" {
                last.content = partial.to_string();
                return history;
            }
        }
        history.push(ChatMessage {
            role: "assistant".to_string(),
            content: partial.to_string(),
            timestamp: started_at.unwrap_or_else(|| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs_f64())
                    .unwrap_or(0.0)
            }),
            stats: None,
            model: None,
            feedback: None,
            hidden: false,
        });
        history
    }

    pub fn generation_state(&self) -> ChatGenerationState {
        let flights = self.in_flight.lock().ok();
        let ids: Vec<String> = flights
            .as_ref()
            .map(|g| g.keys().cloned().collect())
            .unwrap_or_default();
        if ids.is_empty() {
            return ChatGenerationState {
                is_generating: false,
                turn_id: None,
                conversation_id: None,
                conversation_ids: Vec::new(),
                partial_content: None,
                activity_label: None,
            };
        }
        let preferred = self.in_flight_snapshot().or_else(|| {
            flights.and_then(|g| g.values().next().cloned())
        });
        match preferred {
            Some(f) => ChatGenerationState {
                is_generating: true,
                turn_id: Some(f.turn_id),
                conversation_id: f.conversation_id,
                conversation_ids: ids,
                partial_content: Some(f.partial_content),
                activity_label: f.activity_label,
            },
            None => ChatGenerationState {
                is_generating: true,
                turn_id: None,
                conversation_id: ids.first().cloned(),
                conversation_ids: ids,
                partial_content: None,
                activity_label: None,
            },
        }
    }

    pub fn clear_in_flight_conversation(&self, conversation_id: &str) {
        if let Ok(mut guard) = self.in_flight.lock() {
            guard.remove(conversation_id);
        }
    }

    pub fn reset_turn_meter(&self, turn_id: &str) {
        if let Ok(mut meter) = self.turn_meter.lock() {
            meter.insert(turn_id.to_string(), (0, 0));
        }
    }

    pub fn record_turn_usage(&self, turn_id: Option<&str>, input_tokens: usize, output_tokens: usize) {
        let Some(id) = turn_id.filter(|s| !s.is_empty()) else {
            return;
        };
        if let Ok(mut meter) = self.turn_meter.lock() {
            let entry = meter.entry(id.to_string()).or_insert((0, 0));
            entry.0 += input_tokens;
            entry.1 += output_tokens;
        }
    }

    pub fn turn_meter_totals(&self, turn_id: &str) -> (usize, usize) {
        self.turn_meter
            .lock()
            .ok()
            .and_then(|m| m.get(turn_id).copied())
            .unwrap_or((0, 0))
    }

    /// Index of the "current turn" for checkpoint purposes: the position of the
    /// most recently pushed user message in chat history.
    pub fn current_turn_index(&self) -> usize {
        self.history
            .lock()
            .map(|h| h.len().saturating_sub(1))
            .unwrap_or(0)
    }

    /// Record the pre-edit content of `path` the first time it is touched by the
    /// turn starting at `message_index`. Subsequent edits to the same file within
    /// the same turn are no-ops (we only ever want the *original* state).
    pub fn record_file_checkpoint(&self, message_index: usize, path: &str, original_content: Option<String>) {
        let Ok(mut checkpoints) = self.file_checkpoints.lock() else {
            return;
        };
        let entry = checkpoints
            .iter_mut()
            .find(|c| c.message_index == message_index);
        match entry {
            Some(cp) => {
                if cp.files.iter().any(|f| f.path == path) {
                    return;
                }
                cp.files.push(FileSnapshot {
                    path: path.to_string(),
                    original_content,
                });
            }
            None => {
                checkpoints.push(TurnCheckpoint {
                    message_index,
                    files: vec![FileSnapshot {
                        path: path.to_string(),
                        original_content,
                    }],
                });
            }
        }
    }

    pub fn file_checkpoints_snapshot(&self) -> Vec<TurnCheckpoint> {
        self.file_checkpoints.lock().map(|c| c.clone()).unwrap_or_default()
    }

    pub fn replace_file_checkpoints(&self, checkpoints: Vec<TurnCheckpoint>) {
        if let Ok(mut guard) = self.file_checkpoints.lock() {
            *guard = checkpoints;
        }
    }

    pub fn clear_file_checkpoints(&self) {
        if let Ok(mut guard) = self.file_checkpoints.lock() {
            guard.clear();
        }
    }

    /// Remove and return every file snapshot captured at or after `message_index`,
    /// deduplicated so the earliest (closest to the true "before" state) snapshot
    /// wins per path. Used by `restore_checkpoint` to roll files back alongside
    /// chat history.
    pub fn take_checkpoints_from(&self, message_index: usize) -> Vec<FileSnapshot> {
        let Ok(mut checkpoints) = self.file_checkpoints.lock() else {
            return Vec::new();
        };
        let mut affected: Vec<TurnCheckpoint> = Vec::new();
        checkpoints.retain(|cp| {
            if cp.message_index >= message_index {
                affected.push(cp.clone());
                false
            } else {
                true
            }
        });
        affected.sort_by_key(|cp| cp.message_index);

        let mut seen = std::collections::HashSet::new();
        let mut result = Vec::new();
        for cp in affected {
            for f in cp.files {
                if seen.insert(f.path.clone()) {
                    result.push(f);
                }
            }
        }
        result
    }

    pub fn register_session(&self, id: u32) {
        if let Ok(mut set) = self.active_terminals.lock() {
            set.insert(id);
        }
    }

    #[allow(dead_code)]
    pub fn clear_active_terminal(&self) {
        // Prefer unregister_session(id). Kept for Stop/cancel fallbacks that
        // need to drop every tracked agent session at once.
        if let Ok(mut set) = self.active_terminals.lock() {
            set.clear();
        }
    }

    #[allow(dead_code)]
    pub fn has_active_terminals(&self) -> bool {
        self.active_terminals
            .lock()
            .map(|s| !s.is_empty())
            .unwrap_or(false)
    }

    pub fn unregister_session(&self, id: u32) {
        if let Ok(mut set) = self.active_terminals.lock() {
            set.remove(&id);
        }
    }

    pub async fn kill_active_terminal(&self, pty_state: &crate::commands::pty::PtyState) {
        let ids: Vec<u32> = self
            .active_terminals
            .lock()
            .ok()
            .map(|mut guard| guard.drain().collect())
            .unwrap_or_default();
        for id in ids {
            let _ = crate::commands::pty::kill_session(pty_state, id).await;
        }
    }

    pub fn set_turn_policy(&self, policy: TurnPolicy) {
        if let Ok(mut guard) = self.turn_policy.lock() {
            *guard = policy;
        }
    }

    pub fn turn_policy(&self) -> TurnPolicy {
        self.turn_policy
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn set_turn_policy_for(&self, conversation_id: &str, policy: TurnPolicy) {
        if let Ok(mut map) = self.turn_policies.lock() {
            map.insert(conversation_id.to_string(), policy.clone());
        }
        self.set_turn_policy(policy);
    }

    pub fn reset_title_meta(&self) {
        self.title_locked.store(false, Ordering::Relaxed);
        if let Ok(mut anchor) = self.title_anchor_turns.lock() {
            *anchor = 0;
        }
    }

    pub fn title_meta(&self) -> (bool, u32) {
        let locked = self.title_locked.load(Ordering::Relaxed);
        let anchor = self
            .title_anchor_turns
            .lock()
            .map(|g| *g)
            .unwrap_or(0);
        (locked, anchor)
    }

    pub fn set_title_meta(&self, locked: bool, anchor: u32) {
        self.title_locked.store(locked, Ordering::Relaxed);
        if let Ok(mut guard) = self.title_anchor_turns.lock() {
            *guard = anchor;
        }
    }

    pub fn turn_policy_for(&self, conversation_id: Option<&str>) -> TurnPolicy {
        if let Some(id) = conversation_id.filter(|s| !s.is_empty()) {
            if let Ok(map) = self.turn_policies.lock() {
                if let Some(policy) = map.get(id) {
                    return policy.clone();
                }
            }
        }
        self.turn_policy()
    }

    /// Clear approval bookkeeping from a previous turn so stale decisions can
    /// never resolve a new pending item. When `conversation_id` is set, leave
    /// pending items that belong to another chat.
    pub fn clear_pending_approvals_for(&self, conversation_id: Option<&str>) {
        let keep = |owned: &Option<String>| -> bool {
            match (conversation_id, owned.as_deref()) {
                (Some(cid), Some(owner)) => owner != cid,
                (Some(_), None) => self.any_in_flight(),
                (None, Some(_)) => self.any_in_flight(),
                (None, None) => false,
            }
        };
        if let Ok(mut g) = self.pending_commands.lock() {
            g.retain(|_, cmd| keep(&cmd.conversation_id));
        }
        if let Ok(mut g) = self.command_decisions.lock() {
            if conversation_id.is_none() && !self.any_in_flight() {
                g.clear();
            }
        }
        if let Ok(mut g) = self.pending_edits.lock() {
            g.retain(|_, edit| keep(&edit.conversation_id));
        }
        if let Ok(mut g) = self.edit_decisions.lock() {
            if conversation_id.is_none() && !self.any_in_flight() {
                g.clear();
            }
        }
        if let Ok(mut g) = self.pending_asks.lock() {
            g.retain(|_, ask| keep(&ask.conversation_id));
        }
        if let Ok(mut g) = self.ask_answers.lock() {
            if conversation_id.is_none() && !self.any_in_flight() {
                g.clear();
            }
        }
    }

    /// Drop unresolved approval waiters on Stop without wiping Accept/Reject
    /// decisions that already landed (those should still apply).
    pub fn dismiss_unresolved_approvals_for(&self, conversation_id: Option<&str>) {
        let keep = |owned: &Option<String>| -> bool {
            match (conversation_id, owned.as_deref()) {
                (Some(cid), Some(owner)) => owner != cid,
                (Some(_), None) => self.any_in_flight(),
                (None, Some(_)) => true,
                (None, None) => false,
            }
        };
        if let Ok(mut g) = self.pending_commands.lock() {
            g.retain(|_, cmd| keep(&cmd.conversation_id));
        }
        if let Ok(mut g) = self.pending_edits.lock() {
            g.retain(|_, edit| keep(&edit.conversation_id));
        }
        if let Ok(mut g) = self.pending_asks.lock() {
            g.retain(|_, ask| keep(&ask.conversation_id));
        }
        if let Ok(mut g) = self.pending_design_picks.lock() {
            g.retain(|_, pick| keep(&pick.conversation_id));
        }
    }

    pub fn begin_design_turn(&self, _options: Option<DesignAgentOptions>, _user_message: &str) {
        // Visual mode: never hard-gate writes. Previews are opt-in via the tool when
        // the user asks to see a component first; otherwise the agent implements directly.
        if let Ok(mut guard) = self.design_preview.lock() {
            guard.options = None;
            guard.gate_active = false;
        }
        let _ = self.ensure_design_sandbox_session();
    }

    #[allow(dead_code)]
    pub fn design_visual_previews_enabled(&self) -> bool {
        self.design_preview
            .lock()
            .ok()
            .and_then(|g| g.options.as_ref().map(|o| o.visual_previews))
            .unwrap_or(false)
    }

    pub fn clear_design_preview_state(&self) {
        if let Ok(mut guard) = self.design_preview.lock() {
            if let Some(session_id) = guard.sandbox_session_id.take() {
                crate::commands::design_sandbox::cleanup_session(&session_id);
            }
            *guard = DesignPreviewState::default();
        }
        crate::commands::preview_render::cleanup_preview_dir();
    }

    pub fn ensure_design_sandbox_session(&self) -> String {
        if let Ok(mut guard) = self.design_preview.lock() {
            if guard.sandbox_session_id.is_none() {
                guard.sandbox_session_id = Some(uuid::Uuid::new_v4().to_string());
            }
            return guard.sandbox_session_id.clone().unwrap_or_default();
        }
        uuid::Uuid::new_v4().to_string()
    }

    #[allow(dead_code)]
    pub fn design_sandbox_session_id(&self) -> Option<String> {
        self.design_preview
            .lock()
            .ok()
            .and_then(|g| g.sandbox_session_id.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_run_mode_from_setting_aliases() {
        assert_eq!(AutoRunMode::from_setting(Some("ask")), AutoRunMode::Ask);
        assert_eq!(
            AutoRunMode::from_setting(Some("ask_every_time")),
            AutoRunMode::Ask
        );
        assert_eq!(AutoRunMode::from_setting(Some("always")), AutoRunMode::Always);
        assert_eq!(
            AutoRunMode::from_setting(Some("run_everything")),
            AutoRunMode::Always
        );
        assert_eq!(AutoRunMode::from_setting(Some("auto")), AutoRunMode::Auto);
        assert_eq!(AutoRunMode::from_setting(None), AutoRunMode::Auto);
    }

    #[test]
    fn response_detail_from_setting_defaults_and_normalizes() {
        assert_eq!(ResponseDetail::from_setting(None), ResponseDetail::Balanced);
        assert_eq!(
            ResponseDetail::from_setting(Some("concise")),
            ResponseDetail::Concise
        );
        assert_eq!(
            ResponseDetail::from_setting(Some(" DETAILED ")),
            ResponseDetail::Detailed
        );
        assert_eq!(
            ResponseDetail::from_setting(Some("unknown")),
            ResponseDetail::Balanced
        );
    }

    #[test]
    fn turn_policy_can_flip_mid_turn_fields() {
        let mut policy = TurnPolicy::default();
        policy.auto_run_mode = AutoRunMode::from_setting(Some("ask"));
        policy.require_edit_approval = true;
        policy.protect_destructive_git = false;
        assert_eq!(policy.auto_run_mode, AutoRunMode::Ask);
        assert!(policy.require_edit_approval);
        assert!(!policy.protect_destructive_git);
    }
}
