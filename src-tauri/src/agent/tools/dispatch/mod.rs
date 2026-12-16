//! Tool execution entry point (split by concern — files/discover/terminal/git/meta).

mod chats;
mod common;
mod computer;
mod desktop;
mod discover;
mod files;
mod git;
mod host;
mod meta;
mod skills;
mod subagent;
mod terminal;

use futures::FutureExt;
use reqwest::Client;
use serde_json::Value;
use tauri::{Emitter, Manager};

use crate::agent::models::AgentState;
use crate::commands::pty::PtyState;
use crate::core::workspace_trust::WorkspaceTrustState;

use common::{blocked_outcome, error_outcome, is_read_only_mode, record_tool_event};
use meta::design_gate_blocks_tool;

const DESIGN_GATE_BLOCK_MSG: &str = "The user is still choosing a component preview. Do not edit files or run commands until they pick one (or skip).";

const TRUST_GATED_TOOLS: &[&str] = &[
    "run_terminal",
    "create_file",
    "edit_file",
    "apply_patch",
    "delete_file",
    "rename_file",
    "create_directory",
    "write_to_terminal",
    "save_plan",
    "git_stage",
    "git_commit",
    "git_create_branch",
    "git_switch",
    "git_sync",
    "git_fetch",
    "git_worktree",
    "plugin_run",
    "save_media",
    "generate_svg",
    "generate_image",
    "generate_audio",
    "edit_image",
    "install_skill",
];

const WORKSPACE_UNTRUSTED_MSG: &str =
    "Workspace is not trusted. Trust this folder in Shape to allow agent shell commands and file writes.";

/// Marks a shell command that was served by a native tool instead of a shell, so the
/// turn loop knows nothing was actually executed.
pub const REDIRECTED_TOOL_PREFIX: &str = "[Ran as the `";

/// Per-call execution context. Immutable; turn-level state belongs to the chat loop.
pub struct ToolCtx<'a> {
    pub project_path: &'a str,
    pub mode: &'a str,
    pub app_handle: &'a tauri::AppHandle,
    pub agent_state: &'a AgentState,
    pub client: &'a Client,
    pub api_key: &'a str,
    pub cancel: tokio_util::sync::CancellationToken,
    pub index_state: Option<&'a crate::agent::index::IndexState>,
    pub mcp_state: Option<&'a crate::mcp::McpState>,
    pub pty_state: Option<&'a PtyState>,
    pub turn_id: Option<String>,
    pub conversation_id: Option<String>,
    /// When set, shell commands that name this directory are refused.
    /// Chat uses it so the open code project cannot be edited from that mode.
    pub sealed_project: Option<&'a str>,
    /// Tool names listed on this turn. `None` allows any known tool (tests).
    pub allowed_tools: Option<&'a [String]>,
}

impl<'a> ToolCtx<'a> {
    pub fn emit_ui_token(&self, chunk: impl Into<String>) {
        let chunk = crate::agent::tools::browse::strip_data_urls(&chunk.into());
        if chunk.is_empty() {
            return;
        }
        let _ = self.app_handle.emit(
            "chat_token",
            serde_json::json!({
                "chunk": chunk,
                "turnId": self.turn_id,
                "conversationId": self.conversation_id,
            }),
        );
    }
}

pub struct ToolOutcome {
    pub tool_result: String,
    pub ui_chunk: String,
    pub side_effect: Option<SideEffect>,
}

pub enum SideEffect {
    FileRead {
        path: String,
        content: String,
    },
    FileWritten {
        path: String,
        content: String,
    },
    FilesWritten {
        files: Vec<(String, String)>,
    },
    FileDeleted { path: String },
    Finished { summary: Option<String> },
    PageScreenshot { tag: String },
}

pub async fn execute_tool(name: &str, args_json: &str, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if let Some(allowed) = ctx.allowed_tools {
        if !allowed.iter().any(|n| n == name) {
            return blocked_outcome(
                name,
                "That tool is not available on this turn. Use a listed tool, or load_tools if that pack is offered.",
            );
        }
    }
    if name == "spawn_subagent" && crate::agent::subagents::spawn_depth(ctx.conversation_id.as_deref()) >= 2 {
        return blocked_outcome(name, "Threads can nest one level. This thread cannot spawn another.");
    }
    if design_gate_blocks_tool(name, ctx) {
        return blocked_outcome(name, DESIGN_GATE_BLOCK_MSG);
    }

    if is_read_only_mode(ctx.mode)
        && ((name.starts_with("mcp_") && name != "mcp_search")
            || name == "plugin_run"
            || name == "edit_image"
            || name == "save_media")
    {
        return blocked_outcome(name, "That tool is not on this turn.");
    }

    let policy = ctx.agent_state.turn_policy_for(ctx.conversation_id.as_deref());
    if !policy.browse_enabled && matches!(name, "browse" | "screenshot_page" | "inspect_runtime") {
        return blocked_outcome(name, "Browsing is turned off in settings.");
    }
    if !policy.web_search_enabled && matches!(name, "web_search" | "visit_url") {
        return blocked_outcome(name, "Web search is turned off in settings.");
    }

    let talk_store = ctx.project_path.is_empty() || ctx.project_path == "__shape_talk__";
    let chat_scratch = crate::agent::commands::history::is_chat_work_dir(ctx.project_path);
    if !talk_store && !chat_scratch && (TRUST_GATED_TOOLS.contains(&name) || name.starts_with("mcp_")) {
        let trust = ctx.app_handle.state::<WorkspaceTrustState>();
        if !trust.is_trusted(ctx.project_path) {
            return blocked_outcome(name, WORKSPACE_UNTRUSTED_MSG);
        }
    }

    let args: Value = match serde_json::from_str(args_json) {
        Ok(v) => v,
        Err(e) => {
            let cut_off = args_look_cut_off(args_json);
            let recover = if cut_off {
                " Arguments were cut off. Do not resend the whole file. Call edit_file with a small SEARCH/REPLACE for only the broken lines."
            } else {
                ""
            };
            return error_outcome(
                name,
                &format!(
                    "Could not parse tool arguments as JSON: {}.{} Arguments received: {}",
                    e, recover, args_json
                ),
            );
        }
    };

    let outcome = match name {
        "read_file" => files::tool_read_file(&args, ctx),
        "list_dir" => files::tool_list_dir(&args, ctx),
        "search_files" => discover::tool_search_files(&args, ctx).await,
        "grep" => discover::tool_grep(&args, ctx).await,
        "search_codebase" => discover::tool_search_codebase(&args, ctx).await,
        "codebase_overview" => discover::tool_codebase_overview(&args, ctx).await,
        "map_module" => discover::tool_map_module(&args, ctx),
        "list_chats" => chats::tool_list_chats(&args, ctx),
        "read_chat" => chats::tool_read_chat(&args, ctx),
        "web_search" => discover::tool_web_search(&args, ctx).await,
        "visit_url" => discover::tool_visit_url(&args, ctx).await,
        "show_map" => discover::tool_show_map(&args, ctx).await,
        "show_images" => discover::tool_show_images(&args, ctx).await,
        "plugin_list" => discover::tool_plugin_list(ctx).await,
        "plugin_search" => discover::tool_plugin_search(&args, ctx).await,
        "plugin_tools" => discover::tool_plugin_tools(&args, ctx).await,
        "plugin_run" => discover::tool_plugin_run(&args, ctx).await,
        "plugin_connect" => discover::tool_plugin_connect(&args),
        "create_directory" => files::tool_create_directory(&args, ctx),
        "create_file" => files::tool_create_file(&args, ctx).await,
        "save_media" => files::tool_save_media(&args, ctx).await,
        "send_file" => files::tool_send_file(&args, ctx),
        "show_files" => files::tool_show_files(&args, ctx),
        "request_access" => files::tool_request_access(&args, ctx).await,
        "edit_file" => files::tool_edit_file(&args, ctx).await,
        "apply_patch" => files::tool_apply_patch(&args, ctx).await,
        "read_lints" => files::tool_read_lints(&args, ctx),
        "plan_tests" => {
            let changed = args
                .get("changed")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let text = crate::commands::testing::plan_project_tests(ctx.project_path, &changed);
            ToolOutcome {
                tool_result: text.clone(),
                ui_chunk: format!("\n<status>Planned tests</status>\n"),
                side_effect: None,
            }
        },
        "delete_file" => files::tool_delete_file(&args, ctx),
        "rename_file" => files::tool_rename_file(&args, ctx),
        "run_terminal" => terminal::tool_run_terminal(&args, ctx).await,
        "git_status" => git::tool_git_status(ctx),
        "git_fetch" => git::tool_git_fetch(ctx),
        "git_log" => git::tool_git_log(&args, ctx),
        "git_stage" => git::tool_git_stage(&args, ctx),
        "git_commit" => git::tool_git_commit(&args, ctx).await,
        "git_diff" => git::tool_git_diff(&args, ctx),
        "git_branches" => git::tool_git_branches(ctx),
        "git_create_branch" => git::tool_git_create_branch(&args, ctx),
        "git_switch" => git::tool_git_switch(&args, ctx),
        "git_sync" => git::tool_git_sync(ctx),
        "git_worktree" => git::tool_git_worktree(&args, ctx),
        "inspect_computer" => desktop::tool_inspect_computer(&args, ctx).await,
        "screenshot_desktop" => host::tool_screenshot_desktop(&args, ctx).await,
        "system_diagnostics" => host::tool_system_diagnostics(&args, ctx),
        "profile_processes" => host::tool_profile_processes(&args, ctx),
        "inspect_ports" => host::tool_inspect_ports(&args, ctx),
        "inspect_sqlite" => host::tool_inspect_sqlite(&args, ctx),
        "http_request" => host::tool_http_request(&args, ctx).await,
        "analyze_trace" => host::tool_analyze_trace(&args, ctx),
        "inspect_archive" => host::tool_inspect_archive(&args, ctx),
        "inspect_font" => host::tool_inspect_font(&args, ctx),
        "decide" => computer::tool_decide(&args, ctx).await,
        "check_done" => computer::tool_check_done(&args, ctx).await,
        "list_terminals" => terminal::tool_list_terminals(ctx),
        "read_terminal" => terminal::tool_read_terminal(&args, ctx),
        "write_to_terminal" => terminal::tool_write_to_terminal(&args, ctx),
        "wait" => terminal::tool_wait(&args, ctx).await,
        "save_plan" => meta::tool_save_plan(&args, ctx),
        "spawn_subagent" => subagent::tool_spawn_subagent(&args, ctx).await,
        "message_subagent" => subagent::tool_message_subagent(&args, ctx),
        "update_todos" => meta::tool_update_todos(&args, ctx),
        "screenshot_page" => meta::tool_screenshot_page(&args, ctx).await,
        "browse" => crate::agent::tools::browse::tool_browse(&args, ctx).await,
        "design_review" => error_outcome("design_review", "That tool is not available."),
        "adversarial_review" => meta::tool_adversarial_review(&args, ctx).await,
        "mcp_search" => meta::tool_mcp_search(&args, ctx).await,
        "mcp_call" => meta::tool_mcp_call_named(&args, ctx).await,
        "inspect_runtime" => meta::tool_inspect_runtime(&args, ctx).await,
        "ask_user" => error_outcome("ask_user", "Ask in the chat instead of using a questions card."),
        "schedule_followup" => meta::tool_schedule_followup(&args, ctx),
        "generate_svg" => crate::agent::tools::generate::tool_generate_svg(&args, ctx).await,
        "generate_image" => crate::agent::tools::generate::tool_generate_image(&args, ctx).await,
        "generate_audio" => crate::agent::tools::generate::tool_generate_audio(&args, ctx).await,
        "edit_image" => crate::agent::tools::generate::tool_edit_image(&args, ctx).await,
        "render_design_previews" => meta::tool_render_design_previews(&args, ctx).await,
        "finish" => meta::tool_finish(&args),
        "load_tools" => tool_load_tools(&args, ctx),
        "load_skill" => tool_load_skill(&args, ctx),
        "install_skill" => skills::tool_install_skill(&args, ctx).await,
        other => {
            if other.starts_with("mcp_") {
                let mcp_out = meta::tool_mcp_call(other, args_json, ctx).await;
                record_tool_event(other, &mcp_out, ctx.project_path);
                let tool_result = crate::agent::tools::spill::maybe_spill_tool_output(
                    ctx.project_path,
                    other,
                    &mcp_out.tool_result,
                );
                return ToolOutcome {
                    tool_result,
                    ui_chunk: mcp_out.ui_chunk,
                    side_effect: mcp_out.side_effect,
                };
            }
            error_outcome(other, &format!("Unknown tool: '{}'", other))
        }
    };
    record_tool_event(name, &outcome, ctx.project_path);
    // read_file already caps its own output, and pointing a file read at a spill file
    // just tells the model to read the same content again from somewhere else.
    if name == "read_file" {
        let looks_like_crash = outcome.tool_result.contains("Traceback")
            || outcome.tool_result.contains("panic at")
            || outcome.tool_result.contains("Unhandled exception");
        if looks_like_crash {
            return ToolOutcome {
                tool_result: format!(
                    "{}\n\nCall analyze_trace with this path for the frames. Do not stop at the file text. load_tools with the explore pack first if that tool is not listed.",
                    outcome.tool_result
                ),
                ui_chunk: outcome.ui_chunk,
                side_effect: outcome.side_effect,
            };
        }
        return outcome;
    }
    let tool_result = crate::agent::tools::spill::maybe_spill_tool_output(
        ctx.project_path,
        name,
        &outcome.tool_result,
    );
    ToolOutcome {
        tool_result,
        ui_chunk: outcome.ui_chunk,
        side_effect: outcome.side_effect,
    }
}

fn tool_load_tools(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let Some(id) = ctx.conversation_id.clone().filter(|s| !s.is_empty()) else {
        return error_outcome("load_tools", "No conversation is active.");
    };
    let policy = ctx.agent_state.turn_policy_for(Some(&id));
    let requested = args
        .get("packs")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if requested.is_empty() {
        return error_outcome("load_tools", "Pass packs: an array of pack names.");
    }
    let mut packs = ctx.agent_state.session_packs(&id);
    let mut added = Vec::new();
    let mut refused = Vec::new();
    let mut show_catalog = false;
    for name in requested {
        let before = packs;
        match name.as_str() {
            "workspace" => packs.workspace = true,
            "explore" => packs.explore = true,
            "terminal" => {
                if policy.shell_automation {
                    packs.terminal = true;
                } else {
                    refused.push("terminal (turned off in settings)".into());
                    continue;
                }
            }
            "git" => {
                packs.git = true;
                packs.git_write = true;
            }
            "browse" => {
                if policy.browse_enabled {
                    packs.browse = true;
                } else {
                    refused.push(name);
                    continue;
                }
            }
            "web" => {
                if policy.web_search_enabled {
                    packs.web = true;
                } else {
                    refused.push(name);
                    continue;
                }
            }
            "media" => packs.media = true,
            "plugins" => packs.plugins = true,
            "catalog" => {
                show_catalog = true;
                continue;
            }
            "all" | "*" => {
                packs.workspace = true;
                packs.plugins = true;
                if policy.web_search_enabled {
                    packs.web = true;
                }
                packs.git = true;
                packs.git_write = true;
                packs.explore = true;
                packs.media = true;
                if policy.browse_enabled {
                    packs.browse = true;
                }
                if policy.shell_automation {
                    packs.terminal = true;
                }
            }
            _ => {
                refused.push(name);
                continue;
            }
        }
        if packs != before {
            added.push(name);
        }
    }
    packs = packs.clamp(
        policy.browse_enabled,
        policy.shell_automation,
        policy.reverse_enabled,
        policy.web_search_enabled,
    );
    ctx.agent_state.set_session_packs(&id, packs);
    let mut msg = if added.is_empty() && !show_catalog {
        "No new packs were loaded.".to_string()
    } else if added.is_empty() {
        String::new()
    } else {
        let mut names = Vec::new();
        for pack in &added {
            if pack == "all" || pack == "*" {
                for pack_name in ["workspace", "terminal", "git", "browse", "web", "media", "plugins"] {
                    names.extend(crate::agent::tools::schema::tool_names_for_pack(pack_name));
                }
            } else {
                names.extend(crate::agent::tools::schema::tool_names_for_pack(pack));
            }
        }
        names.sort();
        names.dedup();
        format!(
            "Loaded packs: {}. Tools on the next step: {}.",
            added.join(", "),
            names.join(", ")
        )
    };
    if show_catalog {
        if !msg.is_empty() {
            msg.push('\n');
        }
        msg.push_str(&crate::agent::tools::schema::tool_pack_catalog());
    }
    if !refused.is_empty() {
        msg.push_str(&format!(
            " Refused: {}. Known packs: workspace, terminal, git, browse, web, media, plugins, catalog, all.",
            refused.join(", ")
        ));
    }
    ToolOutcome {
        tool_result: msg,
        ui_chunk: String::new(),
        side_effect: None,
    }
}

/// Runs a tool and turns a panic into a tool error so one bad call cannot
/// abort the turn (the UI then loses the worked-dropdown transcript).
pub async fn execute_tool_safe(name: &str, args_json: &str, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let label = name.to_string();
    match std::panic::AssertUnwindSafe(execute_tool(name, args_json, ctx))
        .catch_unwind()
        .await
    {
        Ok(outcome) => outcome,
        Err(payload) => {
            let msg = if let Some(text) = payload.downcast_ref::<&str>() {
                (*text).to_string()
            } else if let Some(text) = payload.downcast_ref::<String>() {
                text.clone()
            } else {
                "unknown panic".to_string()
            };
            crate::agent::commands::logging::warn(
                "dispatch",
                &format!("tool {label} panicked: {msg}"),
            );
            error_outcome(&label, &format!("This tool crashed and was skipped: {msg}"))
        }
    }
}

fn tool_load_skill(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let name = match args.get("name").and_then(|v| v.as_str()) {
        Some(s) => s,
        None => return error_outcome("load_skill", "Pass name."),
    };
    if let Some(body) = crate::agent::prompts::skill_body(name) {
        return ToolOutcome {
            tool_result: body.to_string(),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }
    if let Some(body) = skills::tool_load_installed(ctx.project_path, name) {
        return ToolOutcome {
            tool_result: body,
            ui_chunk: String::new(),
            side_effect: None,
        };
    }
    error_outcome(
        "load_skill",
        &format!(
            "Unknown skill. Built-ins: {}. Installed skills are listed with load_skill name=catalog. Add one with install_skill.",
            crate::agent::prompts::SKILL_NAMES
        ),
    )
}

fn args_look_cut_off(args_json: &str) -> bool {
    let t = args_json.trim_end();
    !t.ends_with('}') && !t.ends_with(']')
}

#[cfg(test)]
mod tests {
    use super::args_look_cut_off;

    #[test]
    fn truncated_tool_json_looks_cut_off() {
        assert!(args_look_cut_off(r#"{"target_file":"/app/filter.py","code_edit":"BLOCKED_CSS_IMPORT"#));
        assert!(!args_look_cut_off(r#"{"target_file":"/app/filter.py"}"#));
        assert!(!args_look_cut_off(r#"["a","b"]"#));
    }
}
