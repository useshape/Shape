//! Background threads. Parent is not blocked; results arrive as an update.

use serde_json::Value;

use crate::agent::checkout::Isolation;
use crate::agent::commands::history;
use crate::agent::subagents;
use super::common::{error_outcome, escape_xml_attr, get_str};
use super::{ToolCtx, ToolOutcome};

pub(super) fn helper_store<'a>(ctx: &'a ToolCtx<'a>) -> &'a str {
    if history::is_chat_work_dir(ctx.project_path)
        || ctx.project_path.is_empty()
        || ctx.project_path == history::TALK_STORE
    {
        history::TALK_STORE
    } else {
        ctx.sealed_project.unwrap_or(ctx.project_path)
    }
}

pub(super) async fn tool_spawn_subagent(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if subagents::spawn_depth(ctx.conversation_id.as_deref()) >= 2 {
        return error_outcome(
            "spawn_subagent",
            "Threads can nest one level. This thread cannot spawn another.",
        );
    }
    let task = match get_str(args, "task") {
        Ok(s) => s,
        Err(e) => return error_outcome("spawn_subagent", &e),
    };
    if let Err(e) = subagents::can_spawn() {
        return error_outcome("spawn_subagent", &e);
    }
    let mut title = args
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Thread")
        .to_string();
    if title.chars().count() > 40 {
        title = format!("{}…", title.chars().take(39).collect::<String>());
    }
    let isolation = Isolation::parse(args.get("isolation").and_then(|v| v.as_str()));
    let ask_like = ctx.mode.eq_ignore_ascii_case("ask") || ctx.mode.eq_ignore_ascii_case("plan");
    let isolation = if ask_like {
        Isolation::Shared
    } else {
        isolation
    };
    if isolation == Isolation::Worktree {
        if !ctx.workspace_trusted() {
            return error_outcome(
                "spawn_subagent",
                "Workspace is not trusted. Trust this folder before using worktree isolation.",
            );
        }
    }
    let requested_model = args.get("model").and_then(|v| v.as_str());
    let model = subagents::resolve_model(ctx.agent_state, requested_model);

    let user_task = super::common::latest_user_task(ctx);
    let gate = crate::agent::tools::plugins::fetch_gate(
        ctx.api_key,
        serde_json::json!({
            "kind": "spawn",
            "task": format!("{}\nUser: {}", task, user_task),
        }),
        ctx.turn_id.as_deref(),
        ctx.conversation_id.as_deref(),
    )
    .await;
    let skip = crate::agent::tools::plugins::gate_action(&gate) == "skip"
        && super::common::honor_spawn_skip(&user_task);
    if skip && (!subagents::swarm_mode() || subagents::tiny_or_simple_request(&user_task)) {
        return ToolOutcome {
            tool_result: "Do not spawn a thread. Do the task in this chat, and do not call spawn_subagent again.".into(),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }

    let budget = subagents::requested_spawn_budget(&user_task);
    let turn_key = ctx.turn_id.clone().unwrap_or_default();
    if let Err(e) = subagents::claim_turn_spawn(&turn_key, budget) {
        return error_outcome("spawn_subagent", &e);
    }

    let history_store = if history::is_chat_work_dir(ctx.project_path)
        || ctx.project_path.is_empty()
        || ctx.project_path == history::TALK_STORE
    {
        history::TALK_STORE.to_string()
    } else {
        ctx.project_path.to_string()
    };

    let Some(app) = ctx.live_app().cloned() else {
        subagents::release_turn_spawn(&turn_key);
        return error_outcome("spawn_subagent", "No application handle.");
    };
    let spawned = match subagents::spawn(
        app,
        ctx.project_path.to_string(),
        ctx.sealed_project.map(|path| path.to_string()),
        ctx.api_key.to_string(),
        model.clone(),
        ctx.mode.to_string(),
        task.clone(),
        title.clone(),
        isolation,
        ctx.conversation_id.clone(),
        ctx.turn_id.clone(),
        history_store,
    ) {
        Ok(spawned) => spawned,
        Err(e) => {
            subagents::release_turn_spawn(&turn_key);
            return error_outcome("spawn_subagent", &e);
        }
    };
    let id = spawned.id;
    let isolation = spawned.isolation;

    let running_ui = format!(
        "\n<subagent_ref id=\"{}\" agent=\"{}\" status=\"running\" render=\"metadata\" />\n",
        escape_xml_attr(&id),
        escape_xml_attr(&title),
    );

    ToolOutcome {
        tool_result: format!(
            "Started thread `{id}` ({title}) on `{model}` with {iso} isolation. It stays nested under this chat. Use [a short helper name](agent:{id}) in a natural sentence in report_progress or your reply. When you delegate a checklist task, use update_todos and set that task's assignee_id to `{id}`. You can keep working, wait, message it, inspect it, or stop it. Only report completion after reviewing the result.\n{note}",
            iso = isolation.as_str(),
            note = spawned.note
        ),
        ui_chunk: running_ui,
        side_effect: None,
    }
}

pub(super) fn tool_stop_subagent(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let raw = args.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
    if raw.is_empty() {
        let Some(parent) = ctx.conversation_id.as_deref().filter(|s| !s.is_empty()) else {
            return error_outcome("stop_subagent", "No chat to stop threads in.");
        };
        if !crate::agent::subagents::has_children(parent) {
            return error_outcome("stop_subagent", "No running thread to stop.");
        }
        let ids = crate::agent::subagents::cancel_children(parent);
        for child in &ids {
            if let Some(token) = ctx.agent_state.conversation_cancel_token(child) {
                token.cancel();
            }
        }
        return ToolOutcome {
            tool_result: format!("Stopped {} thread(s).", ids.len()),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }
    let id = crate::agent::subagents::followup_thread_id(raw);
    if !crate::agent::subagents::is_thread_id(&id) {
        return error_outcome("stop_subagent", "id must be a thread id from spawn_subagent.");
    }
    if let Some(here) = ctx.conversation_id.as_deref() {
        let path = helper_store(ctx);
        if !crate::agent::subagents::same_network(ctx.agent_state, path, here, &id) {
            return error_outcome("stop_subagent", "That helper is not in this chat.");
        }
    }
    crate::agent::subagents::cancel_thread(&id);
    if let Some(token) = ctx.agent_state.conversation_cancel_token(&id) {
        token.cancel();
    }
    ToolOutcome {
        tool_result: format!("Stopped `{id}`."),
        ui_chunk: String::new(),
        side_effect: None,
    }
}

pub(super) fn tool_message_subagent(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let id = match get_str(args, "id") {
        Ok(s) => s,
        Err(e) => return error_outcome("message_subagent", &e),
    };
    let text = match get_str(args, "text") {
        Ok(s) => s,
        Err(e) => return error_outcome("message_subagent", &e),
    };
    let id = crate::agent::subagents::followup_thread_id(&id);
    if !crate::agent::subagents::is_thread_id(&id) {
        return error_outcome("message_subagent", "id must be a thread id from spawn_subagent.");
    }
    if let Some(here) = ctx.conversation_id.as_deref() {
        let path = helper_store(ctx);
        if !crate::agent::subagents::same_network(ctx.agent_state, path, here, &id) {
            return error_outcome("message_subagent", "That helper is not in this chat.");
        }
    }
    crate::agent::subagents::push_mail(&id, text.clone());
    let path = helper_store(ctx);
    if !path.is_empty() {
        let _ = crate::agent::commands::history::append_thread_messages(
            ctx.agent_state,
            path,
            &id,
            vec![crate::agent::models::ChatMessage {
                role: "user".into(),
                content: text.clone(),
                timestamp: crate::agent::commands::history::now_f64(),
                stats: None,
                model: None,
                feedback: None,
                hidden: false,
            }],
        );
    }
    let was_live = crate::agent::subagents::thread_is_live(&id);
    if !was_live {
        let _ = crate::agent::subagents::take_mail(&id);
        let path = helper_store(ctx);
        let Some(app) = ctx.live_app().cloned() else {
            return error_outcome("message_subagent", "No application handle.");
        };
        if let Err(err) = crate::agent::subagents::resume_finished_thread(
            app,
            &id,
            path,
            ctx.api_key,
        ) {
            return error_outcome("message_subagent", &err);
        }
    }
    let live = was_live || crate::agent::subagents::thread_is_live(&id);
    let _ = ctx.emit(
        "agent-subagent",
        serde_json::json!({
            "id": id,
            "activity": "New instruction",
            "status": if live { "running" } else { "pending" },
        }),
    );
    ToolOutcome {
        tool_result: if was_live {
            format!("Sent to `{id}`. It will read this on its next step and keep its own history.")
        } else {
            format!("Started `{id}` again with this message. It keeps that thread's history.")
        },
        ui_chunk: if was_live {
            String::new()
        } else {
            format!(
                "\n<subagent_ref id=\"{}\" agent=\"{}\" status=\"running\" />\n",
                escape_xml_attr(&id),
                escape_xml_attr(&id),
            )
        },
        side_effect: None,
    }
}

pub(super) fn tool_list_subagents(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(here) = ctx.conversation_id.as_deref().filter(|s| !s.is_empty()) else {
        return error_outcome("list_subagents", "No chat to list helpers in.");
    };
    let path = helper_store(ctx);
    let root = crate::agent::subagents::network_root(ctx.agent_state, path, here);
    let focus = args
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let body = crate::agent::subagents::network_snapshot(ctx.agent_state, path, &root, focus);
    ToolOutcome {
        tool_result: body,
        ui_chunk: String::new(),
        side_effect: None,
    }
}
