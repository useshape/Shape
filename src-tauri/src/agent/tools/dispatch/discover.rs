//! Search and web discovery tools.

use serde_json::{json, Value};
use crate::agent::commands::logging;
use crate::agent::models::{AutoRunMode, PendingCommand};
use crate::agent::tools::search;

use super::common::{
    clip, cleanup_pending_command, emit_command_resolved, error_outcome, escape_xml_attr,
    escape_xml_text, get_str, latest_user_task, wait_for_command_decision, ApprovalDecision,
};
use super::{ToolCtx, ToolOutcome};

pub(super) async fn tool_search_files(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("search_files", &e),
    };
    let proj_opt = Some(ctx.project_path.to_string());
    let res = search::execute_file_search(&query, &proj_opt).await;
    let ui = format!(
        "\n<search_result query=\"{}\">\n{}\n</search_result>\n",
        escape_xml_attr(&query),
        escape_xml_text(&clip(&res, 2000))
    );
    ToolOutcome {
        tool_result: clip(&res, 6000),
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) async fn tool_grep(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("grep", &e),
    };
    let opts = search::GrepOptions {
        path: args
            .get("path")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        glob: args
            .get("glob")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        context: args
            .get("context")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize,
        case_sensitive: args
            .get("case_sensitive")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        head_limit: args
            .get("head_limit")
            .and_then(|v| v.as_u64())
            .unwrap_or(80) as usize,
    };
    if opts.path.as_deref().is_some_and(|p| {
        std::path::Path::new(p)
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(crate::agent::security::paths::is_env_file_name)
    }) {
        return ToolOutcome {
            tool_result: "BLOCKED: environment files stay closed until this task grants them. Use read_file, which asks with request_access scope env and hides values until scope env_values. No setting opens an environment file.".to_string(),
            ui_chunk: "\n<tool_result>\n[grep] BLOCKED: environment file needs access\n</tool_result>\n".to_string(),
            side_effect: None,
        };
    }
    let proj_opt = Some(ctx.project_path.to_string());
    let res = search::execute_grep(&query, &proj_opt, opts).await;
    let ui = format!(
        "\n<search_result query=\"{}\">\n{}\n</search_result>\n",
        escape_xml_attr(&query),
        escape_xml_text(&clip(&res, 1500))
    );
    ToolOutcome {
        tool_result: clip(&res, 8000),
        ui_chunk: ui,
        side_effect: None,
    }
}

fn plugin_gate_without_an_app(query: &str, task: &str, reason: &str) -> bool {
    if !reason.to_ascii_lowercase().contains("plugin") {
        return false;
    }
    let blob = format!("{query}\n{task}").to_ascii_lowercase();
    const APPS: &[&str] = &[
        "slack", "github", "gmail", "notion", "linear", "youtube", "jira", "discord",
        "calendar", "figma",
    ];
    !APPS.iter().any(|app| blob.contains(app))
}

pub(super) async fn tool_web_search(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("web_search", &e),
    };
    let gate = crate::agent::tools::plugins::fetch_gate(
        ctx.api_key,
        json!({
            "kind": "web",
            "query": query,
            "task": latest_user_task(ctx),
        }),
        ctx.turn_id.as_deref(),
        ctx.conversation_id.as_deref(),
    )
    .await;
    if crate::agent::tools::plugins::gate_action(&gate) == "skip" {
        let reason = gate
            .get("reason")
            .and_then(|v| v.as_str())
            .unwrap_or("Skip this web search.");
        let task = latest_user_task(ctx);
        if plugin_gate_without_an_app(&query, &task, reason) {
            crate::agent::commands::logging::note(&format!(
                "web search kept: the gate named a plugin but the query does not ({query})"
            ));
        } else {
            return ToolOutcome {
                tool_result: reason.to_string(),
                ui_chunk: String::new(),
                side_effect: None,
            };
        }
    }
    let res = search::execute_web_search(&query, ctx.api_key).await;
    let ui = format!(
        "\n<web_result query=\"{}\">\n{}\n</web_result>\n",
        escape_xml_attr(&query),
        escape_xml_text(&clip(&res, 4000))
    );
    ToolOutcome {
        tool_result: clip(&res, 6000),
        ui_chunk: ui,
        side_effect: None,
    }
}

pub(super) async fn tool_visit_url(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let url = match get_str(args, "url") {
        Ok(s) => s,
        Err(e) => return error_outcome("visit_url", &e),
    };
    let url = match crate::agent::security::urls::validate_outbound_url(&url) {
        Ok(u) => u,
        Err(e) => return error_outcome("visit_url", &e),
    };
    ctx.emit_status(
        json!({
            "phase": "tool",
            "tool": "visit_url",
            "label": format!("Visiting {url}"),
        }),
    );
    match search::execute_visit_url(&url, ctx.api_key).await {
        Ok(res) => {
            let host = if res.host.is_empty() {
                res.url.clone()
            } else {
                res.host.clone()
            };
            let title = if res.title.is_empty() {
                host.clone()
            } else {
                res.title.clone()
            };
            let ui = format!(
                "\n<web_visit url=\"{}\" host=\"{}\" title=\"{}\"></web_visit>\n",
                escape_xml_attr(&res.url),
                escape_xml_attr(&host),
                escape_xml_attr(&title),
            );
            ToolOutcome {
                tool_result: clip(&res.formatted, 10000),
                ui_chunk: ui,
                side_effect: None,
            }
        }
        Err(e) => error_outcome("visit_url", &e),
    }
}
pub(super) async fn tool_search_codebase(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("search_codebase", &e),
    };
    let top_k = args
        .get("top_k")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
        .unwrap_or(8)
        .min(20);

    let Some(index_state) = ctx.index_state else {
        return error_outcome(
            "search_codebase",
            "Codebase index is not available. Use grep or search_files instead.",
        );
    };

    // Hybrid search does blocking work: index load from disk, a ripgrep subprocess,
    // and (when signed in) a *blocking* HTTP call for remote embeddings. Running that
    // directly on a tokio worker panics ("Cannot drop a runtime in a context where
    // blocking is not allowed") and kills the whole agent turn, so it must run on the
    // blocking pool. spawn_blocking also converts any panic into a catchable error
    // instead of unwinding the turn.
    let index_state_owned = index_state.clone();
    let project_path = ctx.project_path.to_string();
    let query_owned = query.clone();
    let embeddings_enabled = index_state.embeddings_enabled();
    let search_result = tokio::task::spawn_blocking(move || {
        index_state_owned.hybrid_search(
            &project_path,
            &query_owned,
            crate::agent::index::HybridOptions {
                top_k,
                n_retrieve: 50,
                embeddings_enabled,
                boost_paths: vec![],
            },
        )
    })
    .await
    .unwrap_or_else(|join_err| {
        logging::error(
            "dispatch",
            &format!("search_codebase task panicked: {}", join_err),
        );
        Err("Codebase search failed internally. Use grep or search_files instead.".to_string())
    });

    match search_result {
        Ok(hits) if hits.is_empty() => ToolOutcome {
            tool_result: "No results found. Try grep with a more specific term.".to_string(),
            ui_chunk: format!("\n<search_result query=\"{}\">No results</search_result>\n", escape_xml_attr(&query)),
            side_effect: None,
        },
        Ok(hits) => {
            let mut result = String::new();
            for hit in &hits {
                result.push_str(&format!(
                    "{}:{}-{} (score {:.2})\n{}\n---\n",
                    hit.file, hit.start_line, hit.end_line, hit.score, hit.excerpt
                ));
            }
            let ui = format!(
                "\n<search_result query=\"{}\">\n{}\n</search_result>\n",
                escape_xml_attr(&query),
                escape_xml_text(&clip(&result, 3000))
            );
            ToolOutcome {
                tool_result: clip(&result, 4000),
                ui_chunk: ui,
                side_effect: None,
            }
        }
        Err(e) => error_outcome("search_codebase", &e),
    }
}

pub(super) fn tool_map_module(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let path = match get_str(args, "path") {
        Ok(s) => s,
        Err(e) => return error_outcome("map_module", &e),
    };
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if matches!(
        ext.as_str(),
        "exe" | "dll" | "so" | "dylib" | "bin" | "o" | "obj" | "wasm"
    ) {
        return error_outcome(
            "map_module",
            "That file is a binary. Shape maps source in the open folder and does not decompile binaries.",
        );
    }
    match crate::agent::tools::files::read_file(&path, ctx.project_path) {
        Ok(content) => {
            let mapped = crate::agent::tools::symbols::map_source(&path, &content);
            let ui = format!(
                "\n<status>Mapped {}</status>\n",
                escape_xml_attr(&path)
            );
            ToolOutcome {
                tool_result: clip(&mapped, 8000),
                ui_chunk: ui,
                side_effect: None,
            }
        }
        Err(e) => error_outcome("map_module", &e.to_string()),
    }
}

pub(super) async fn tool_codebase_overview(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    match crate::agent::overview::answer_overview(args, ctx).await {
        Ok(result) => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let ui = format!(
                "\n<status>Mapped the repo for {}</status>\n",
                escape_xml_attr(query)
            );
            ToolOutcome {
                tool_result: clip(&result, 8000),
                ui_chunk: ui,
                side_effect: None,
            }
        }
        Err(e) => error_outcome("codebase_overview", &e),
    }
}

fn plugin_connect_ui(toolkit: &str, name: &str) -> String {
    format!(
        "\n<plugin_connect toolkit=\"{}\" name=\"{}\"></plugin_connect>\n",
        escape_xml_attr(toolkit),
        escape_xml_attr(name)
    )
}

fn guess_plugin_toolkit(query: &str) -> Option<(String, String)> {
    let q = query.to_ascii_lowercase();
    let hits = [
        ("gmail", "gmail", "Gmail"),
        ("google mail", "gmail", "Gmail"),
        ("google calendar", "googlecalendar", "Google Calendar"),
        ("calendar", "googlecalendar", "Google Calendar"),
        ("slack", "slack", "Slack"),
        ("linear", "linear", "Linear"),
        ("github", "github", "GitHub"),
        ("notion", "notion", "Notion"),
        ("hubspot", "hubspot", "HubSpot"),
        ("salesforce", "salesforce", "Salesforce"),
        ("outlook", "outlook", "Outlook"),
        ("discord", "discord", "Discord"),
    ];
    hits.iter().find(|(needle, _, _)| q.contains(needle)).map(|(_, toolkit, name)| {
        ((*toolkit).to_string(), (*name).to_string())
    })
}

fn plugin_needs_connect(res: &str) -> bool {
    let l = res.to_ascii_lowercase();
    l.contains("no plugins are connected")
        || l.contains("not connected")
        || l.contains("call plugin_connect")
}

fn plugin_call_ui(
    toolkit: &str,
    slug: &str,
    label: &str,
    status: &str,
    id: Option<&str>,
    body: &str,
) -> String {
    let id_attr = id
        .map(|v| format!(" id=\"{}\"", escape_xml_attr(v)))
        .unwrap_or_default();
    format!(
        "\n<plugin_call toolkit=\"{}\" slug=\"{}\" label=\"{}\" status=\"{}\"{}>\n{}\n</plugin_call>\n",
        escape_xml_attr(toolkit),
        escape_xml_attr(slug),
        escape_xml_attr(label),
        escape_xml_attr(status),
        id_attr,
        escape_xml_text(&clip(body, 2500))
    )
}

fn humanize_plugin_slug(slug: &str) -> String {
    let rest = slug.split_once('_').map(|(_, r)| r).unwrap_or(slug);
    rest.split('_')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let mut cs = p.chars();
            match cs.next() {
                Some(c) => format!("{}{}", c.to_uppercase(), cs.as_str().to_lowercase()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn toolkit_from_plugin_args(slug: &str, args: &Value) -> String {
    if let Some(t) = args.get("toolkit").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        return t.to_ascii_lowercase();
    }
    slug.split('_')
        .next()
        .unwrap_or("plugin")
        .to_ascii_lowercase()
}

fn plugin_slug_is_mutating(slug: &str) -> bool {
    let u = slug.to_ascii_uppercase();
    const WRITE: &[&str] = &[
        "SEND", "CREATE", "DELETE", "UPDATE", "POST", "WRITE", "REMOVE", "PATCH", "PUT",
        "INVITE", "CANCEL", "MERGE", "DEPLOY", "PUBLISH", "COMMENT", "ASSIGN", "CLOSE",
        "ARCHIVE", "UPLOAD", "INSERT",
    ];
    WRITE.iter().any(|k| u.contains(k))
}

fn plugin_needs_approval(mode: AutoRunMode, slug: &str) -> bool {
    match mode {
        AutoRunMode::Ask => true,
        AutoRunMode::Always => false,
        AutoRunMode::Auto => plugin_slug_is_mutating(slug),
    }
}

fn plugin_discovery_outcome(
    toolkit: &str,
    slug: &str,
    label: &str,
    res: String,
    query: Option<&str>,
) -> ToolOutcome {
    let status = if res.starts_with("ERROR") || res.starts_with("Plugins are not configured") {
        "error"
    } else {
        "ok"
    };
    let mut ui_chunk = plugin_call_ui(toolkit, slug, label, status, None, &res);
    if plugin_needs_connect(&res) {
        if let Some((id, name)) = query.and_then(guess_plugin_toolkit).or_else(|| {
            if toolkit != "plugins" {
                Some((toolkit.to_string(), toolkit.to_string()))
            } else {
                None
            }
        }) {
            ui_chunk.push_str(&plugin_connect_ui(&id, &name));
        }
    }
    ToolOutcome {
        tool_result: clip(&res, 8000),
        ui_chunk,
        side_effect: None,
    }
}

pub(super) fn tool_plugin_connect(args: &Value) -> ToolOutcome {
    let toolkit = match get_str(args, "toolkit") {
        Ok(s) => s,
        Err(e) => return error_outcome("plugin_connect", &e),
    };
    let name = args
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(toolkit.as_str());
    ToolOutcome {
        tool_result: "Showed an Authorize card in chat. Wait for the user to connect, then continue.".to_string(),
        ui_chunk: plugin_connect_ui(&toolkit, name),
        side_effect: None,
    }
}

pub(super) async fn tool_plugin_list(ctx: &ToolCtx<'_>) -> ToolOutcome {
    let res = crate::agent::tools::plugins::execute_plugin_list(ctx.api_key).await;
    plugin_discovery_outcome("plugins", "plugin_list", "Listed plugins", res, None)
}

pub(super) async fn tool_plugin_search(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("plugin_search", &e),
    };
    let res = crate::agent::tools::plugins::execute_plugin_search(
        &query,
        ctx.api_key,
        ctx.turn_id.as_deref(),
        ctx.conversation_id.as_deref(),
    )
    .await;
    let label = format!("Searched plugins for {query}");
    plugin_discovery_outcome("plugins", "plugin_search", &label, res, Some(&query))
}

pub(super) async fn tool_plugin_tools(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let toolkit = match get_str(args, "toolkit") {
        Ok(s) => s,
        Err(e) => return error_outcome("plugin_tools", &e),
    };
    let query = args.get("query").and_then(|v| v.as_str());
    let res =
        crate::agent::tools::plugins::execute_plugin_tools(&toolkit, query, ctx.api_key).await;
    let label = format!("Listed {toolkit} actions");
    plugin_discovery_outcome(&toolkit, "plugin_tools", &label, res, Some(&toolkit))
}

async fn execute_plugin_run_ui(
    toolkit: &str,
    slug: &str,
    label: &str,
    arguments: &Value,
    ctx: &ToolCtx<'_>,
    cmd_id: Option<&str>,
) -> ToolOutcome {
    let task = latest_user_task(ctx);
    let res = crate::agent::tools::plugins::execute_plugin_run(
        slug,
        arguments,
        ctx.api_key,
        ctx.turn_id.as_deref(),
        ctx.conversation_id.as_deref(),
        if task.is_empty() { None } else { Some(task.as_str()) },
    )
    .await;
    let err = res.starts_with("ERROR")
        || res.starts_with("Sign in")
        || res.starts_with("Plugin request")
        || res.starts_with("Monthly")
        || (!res.trim_start().starts_with('{') && res.to_ascii_lowercase().contains("error"));
    let status = if err { "error" } else { "ok" };
    let mut ui_chunk = plugin_call_ui(toolkit, slug, label, status, cmd_id, &res);
    if plugin_needs_connect(&res) {
        ui_chunk.push_str(&plugin_connect_ui(toolkit, toolkit));
    }
    ToolOutcome {
        tool_result: clip(&res, 8000),
        ui_chunk,
        side_effect: None,
    }
}

pub(super) async fn tool_plugin_run(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    let slug = match get_str(args, "slug") {
        Ok(s) => s,
        Err(e) => return error_outcome("plugin_run", &e),
    };
    let arguments = args.get("arguments").cloned().unwrap_or(json!({}));
    let toolkit = toolkit_from_plugin_args(&slug, args);
    let label = humanize_plugin_slug(&slug);
    let policy = ctx.agent_state.turn_policy_for(ctx.conversation_id.as_deref());
    if policy
        .plugin_disabled_actions
        .get(&toolkit)
        .map(|list| list.iter().any(|s| s.eq_ignore_ascii_case(&slug)))
        .unwrap_or(false)
    {
        return error_outcome(
            "plugin_run",
            "This action is turned off in plugin settings.",
        );
    }
    let mode = policy
        .plugin_approvals
        .get(&toolkit)
        .copied()
        .unwrap_or(policy.plugin_approval_default);
    let preapproved = {
        let slug_l = slug.to_ascii_lowercase();
        let pair = format!("{}:{}", toolkit, slug_l);
        policy.plugin_auto_allow.contains(&slug_l) || policy.plugin_auto_allow.contains(&pair)
    };

    if preapproved || !plugin_needs_approval(mode, &slug) {
        return execute_plugin_run_ui(&toolkit, &slug, &label, &arguments, ctx, None).await;
    }

    let gate = crate::agent::tools::plugins::fetch_gate(
        ctx.api_key,
        json!({
            "kind": "plugin",
            "slug": slug,
            "toolkit": toolkit,
            "args": arguments.to_string(),
            "task": latest_user_task(ctx),
        }),
        ctx.turn_id.as_deref(),
        ctx.conversation_id.as_deref(),
    )
    .await;
    if crate::agent::tools::plugins::gate_action(&gate) == "run" {
        return execute_plugin_run_ui(&toolkit, &slug, &label, &arguments, ctx, None).await;
    }

    let cmd_id = format!("cmd-{}", uuid::Uuid::new_v4());
    let pending = PendingCommand {
        id: cmd_id.clone(),
        command: format!("{toolkit}: {label}"),
        safety: "needs_approval".to_string(),
        reason: format!("Plugin action on {toolkit}"),
        action: Some("plugin_run".to_string()),
        payload: None,
        conversation_id: ctx.conversation_id.clone(),
    };
    if let Ok(mut pendings) = ctx.agent_state.pending_commands.lock() {
        pendings.insert(cmd_id.clone(), pending.clone());
    }
    let _ = ctx.emit_ui_token(plugin_call_ui(
        &toolkit,
        &slug,
        &label,
        "pending",
        Some(&cmd_id),
        "Awaiting approval",
    ));
    let _ = ctx.emit("agent-command-pending", pending);
    ctx.emit_status(
        json!({ "phase": "approval", "label": "Waiting for approval" }),
    );

    let decision = wait_for_command_decision(&cmd_id, ctx).await;
    cleanup_pending_command(&cmd_id, ctx);

    match decision {
        ApprovalDecision::Approved => {
            emit_command_resolved(ctx, &cmd_id, true);
            let mut outcome =
                execute_plugin_run_ui(&toolkit, &slug, &label, &arguments, ctx, Some(&cmd_id)).await;
            outcome.tool_result = format!("(approved by user)\n{}", outcome.tool_result);
            outcome
        }
        ApprovalDecision::Rejected => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: format!(
                    "Plugin action '{}' was rejected by the user. Do NOT retry it. Continue without it, or ask how to proceed.",
                    slug
                ),
                ui_chunk: plugin_call_ui(
                    &toolkit,
                    &slug,
                    &label,
                    "rejected",
                    Some(&cmd_id),
                    "Rejected",
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::TimedOut => {
            emit_command_resolved(ctx, &cmd_id, false);
            ToolOutcome {
                tool_result: format!("Plugin action '{slug}' was not approved. {}", super::common::APPROVAL_MOVED_ON),
                ui_chunk: plugin_call_ui(
                    &toolkit,
                    &slug,
                    &label,
                    "rejected",
                    Some(&cmd_id),
                    "No answer",
                ),
                side_effect: None,
            }
        }
        ApprovalDecision::Cancelled => ToolOutcome {
            tool_result: "Turn was cancelled while waiting for plugin approval.".to_string(),
            ui_chunk: plugin_call_ui(
                &toolkit,
                &slug,
                &label,
                "cancelled",
                Some(&cmd_id),
                "Cancelled",
            ),
            side_effect: None,
        },
    }
}

const VISUAL_UA: &str = "ShapeDesktop/1.0 (chat)";

fn plain_label(value: &str) -> String {
    value
        .chars()
        .filter(|c| *c != '<' && *c != '>')
        .take(120)
        .collect()
}

async fn geocode(query: &str) -> Option<(f64, f64, String)> {
    let resp = reqwest::Client::new()
        .get("https://nominatim.openstreetmap.org/search")
        .header("User-Agent", VISUAL_UA)
        .header("Accept", "application/json")
        .query(&[("format", "jsonv2"), ("limit", "1"), ("q", query)])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let rows: Vec<Value> = resp.json().await.ok()?;
    let hit = rows.first()?;
    let lat = hit.get("lat")?.as_str()?.parse().ok()?;
    let lng = hit.get("lon")?.as_str()?.parse().ok()?;
    let label = hit
        .get("display_name")
        .and_then(|v| v.as_str())
        .unwrap_or(query)
        .split(',')
        .next()
        .unwrap_or(query);
    Some((lat, lng, plain_label(label)))
}

fn photo_matches(query: &str, title: &str) -> bool {
    let letters = |value: &str| {
        value
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .flat_map(|c| c.to_lowercase())
            .collect::<String>()
    };
    let query = letters(query);
    let title = letters(title);
    query.len() >= 4 && title.contains(&query)
}

struct WikiPhoto {
    title: String,
    url: String,
    source: String,
}

async fn wiki_thumbs(query: &str, limit: usize) -> Vec<WikiPhoto> {
    let limit_s = limit.clamp(1, 8).to_string();
    let resp = match reqwest::Client::new()
        .get("https://en.wikipedia.org/w/api.php")
        .header("User-Agent", VISUAL_UA)
        .header("Accept", "application/json")
        .query(&[
            ("action", "query"),
            ("format", "json"),
            ("generator", "search"),
            ("gsrsearch", query),
            ("gsrlimit", limit_s.as_str()),
            ("prop", "pageimages|info"),
            ("inprop", "url"),
            ("piprop", "thumbnail|original"),
            ("pithumbsize", "960"),
            ("pilimit", limit_s.as_str()),
        ])
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp,
        _ => return Vec::new(),
    };
    let data: Value = match resp.json().await {
        Ok(data) => data,
        Err(_) => return Vec::new(),
    };
    let Some(pages) = data.pointer("/query/pages").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut images = Vec::new();
    for page in pages.values() {
        let thumb = page.pointer("/thumbnail/source").and_then(|v| v.as_str()).unwrap_or("");
        let original = page.pointer("/original/source").and_then(|v| v.as_str()).unwrap_or("");
        let url = if thumb.is_empty() { original } else { thumb };
        if url.is_empty() {
            continue;
        }
        let title = page
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(query);
        if !photo_matches(query, title) {
            continue;
        }
        let page_url = page.get("fullurl").and_then(|v| v.as_str()).unwrap_or("");
        let source = if !original.is_empty() {
            original
        } else if !page_url.is_empty() {
            page_url
        } else {
            url
        };
        images.push(WikiPhoto {
            title: plain_label(title),
            url: url.to_string(),
            source: source.to_string(),
        });
        if images.len() >= limit {
            break;
        }
    }
    images
}

pub(super) async fn tool_show_map(args: &Value, _ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("show_map", &e),
    };
    let mut names: Vec<String> = args
        .get("places")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(6)
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    if names.is_empty() {
        names.push(query.clone());
    }

    let mut places = Vec::new();
    for (index, name) in names.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
        }
        let Some((lat, lng, label)) = geocode(name).await else {
            continue;
        };
        let photo = wiki_thumbs(name, 1).await.into_iter().next();
        places.push(json!({
            "name": if label.is_empty() { plain_label(name) } else { label },
            "lat": lat,
            "lng": lng,
            "image": photo.as_ref().map(|photo| photo.url.clone()),
            "imageSource": photo.as_ref().map(|photo| photo.source.clone()),
        }));
    }

    if places.is_empty() {
        return ToolOutcome {
            tool_result: format!("Could not place \"{query}\" on a map."),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }

    let body = json!({ "query": plain_label(&query), "places": places });
    ToolOutcome {
        tool_result: format!("Showed a map for {query} with {} pin(s).", places.len()),
        ui_chunk: format!("\n<place_map>\n{body}\n</place_map>\n"),
        side_effect: None,
    }
}

pub(super) async fn tool_show_images(args: &Value, _ctx: &ToolCtx<'_>) -> ToolOutcome {
    let query = match get_str(args, "query") {
        Ok(s) => s,
        Err(e) => return error_outcome("show_images", &e),
    };
    let images = wiki_thumbs(&query, 8).await;
    if images.is_empty() {
        return ToolOutcome {
            tool_result: format!("No photos found for \"{query}\"."),
            ui_chunk: String::new(),
            side_effect: None,
        };
    }
    let body = json!({
        "query": plain_label(&query),
        "images": images.iter().map(|photo| json!({ "title": photo.title, "url": photo.url, "source": photo.source })).collect::<Vec<_>>(),
    });
    ToolOutcome {
        tool_result: format!("Showed {} photo(s) for {query}.", images.len()),
        ui_chunk: format!("\n<shown_images>\n{body}\n</shown_images>\n"),
        side_effect: None,
    }
}
