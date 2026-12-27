/// Tool schemas sent to the model.

use serde_json::{json, Value};

use crate::agent::model_router::ModelFamily;

mod defs;
use defs::{tool, read_file, list_dir, search_files, search_codebase, codebase_overview, map_module, grep, show_images, web_search, create_directory, create_file, edit_file, apply_patch, read_lints, delete_file, rename_file, run_terminal, git_status, git_fetch, git_log, git_stage, git_commit, git_diff, git_branches, git_create_branch, git_switch, git_sync, git_worktree, decide, check_done, list_terminals, read_terminal, schedule_followup, wait, write_to_terminal, save_plan, spawn_subagent, report_progress, update_todos, finish, list_chats, read_chat, plugin_list, plugin_search, plugin_tools, plugin_run, plugin_connect, generate_svg, generate_image, edit_image, send_file, request_access, show_map, save_media, browse, screenshot_page, inspect_runtime, mcp_search, mcp_call, adversarial_review, screenshot_desktop, system_diagnostics, profile_processes, inspect_ports, inspect_sqlite, http_request, analyze_trace, inspect_archive, extract_archive, inspect_font, inspect_computer, visit_url, plan_tests, message_subagent, stop_subagent, list_subagents};

/// Return the full tool set as a JSON array ready to drop into a chat completion request.
#[allow(dead_code)]
pub fn all_tools() -> Vec<Value> {
    all_tools_for_family(ModelFamily::Other)
}

pub fn all_tools_for_family(family: ModelFamily) -> Vec<Value> {
    let mut tools = vec![
        read_file(),
        list_dir(),
        search_codebase(),
        codebase_overview(),
        map_module(),
        search_files(),
        grep(),
        web_search(),
        visit_url(),
        inspect_computer(),
        screenshot_desktop(),
        system_diagnostics(),
        profile_processes(),
        inspect_ports(),
        inspect_sqlite(),
        http_request(),
        analyze_trace(),
        inspect_archive(),
        extract_archive(),
        inspect_font(),
        show_images(),
        show_map(),
        plugin_list(),
        plugin_search(),
        plugin_tools(),
        plugin_run(),
        plugin_connect(),
        create_directory(),
        create_file(),
    ];
    if family.uses_apply_patch() {
        tools.push(apply_patch());
    } else {
        tools.push(edit_file());
    }
    tools.extend([
        delete_file(),
        rename_file(),
        run_terminal(),
        git_status(),
        git_fetch(),
        git_log(),
        git_stage(),
        git_commit(),
        git_diff(),
        git_branches(),
        git_create_branch(),
        git_switch(),
        git_sync(),
        git_worktree(),
        decide(),
        check_done(),
        list_terminals(),
        read_terminal(),
        write_to_terminal(),
        wait(),
        read_lints(),
        plan_tests(),
        spawn_subagent(),
        message_subagent(),
        stop_subagent(),
        list_subagents(),
        report_progress(),
        update_todos(),
        browse(),
        screenshot_page(),
        inspect_runtime(),
        generate_svg(),
        generate_image(),
        edit_image(),
        save_media(),
        send_file(),
        request_access(),
        finish(),
    ]);
    tools
}

fn ask_tools() -> Vec<Value> {
    vec![
        read_file(),
        list_dir(),
        search_codebase(),
        codebase_overview(),
        map_module(),
        search_files(),
        grep(),
        web_search(),
        visit_url(),
        inspect_computer(),
        screenshot_desktop(),
        system_diagnostics(),
        profile_processes(),
        inspect_ports(),
        inspect_sqlite(),
        http_request(),
        analyze_trace(),
        inspect_archive(),
        inspect_font(),
        show_images(),
        generate_svg(),
        generate_image(),
        browse(),
        screenshot_page(),
        inspect_runtime(),
        plugin_list(),
        plugin_search(),
        plugin_tools(),
        plugin_connect(),
        read_lints(),
        send_file(),
        request_access(),
        git_diff(),
        git_branches(),
        decide(),
        check_done(),
        spawn_subagent(),
        finish(),
    ]
}

/// Return tools appropriate for the active chat mode (reduces token overhead).
/// Unknown mode strings get the Code tool list. Read-only is composer Ask only.
#[allow(dead_code)]
pub fn tools_for_mode(mode: &str, extra: Vec<Value>) -> Vec<Value> {
    tools_for_mode_and_family(mode, ModelFamily::Other, extra)
}

/// Mode + model-family tool selection (Cursor-style per-model tool shapes).
pub fn tools_for_mode_and_family(
    mode: &str,
    family: ModelFamily,
    extra: Vec<Value>,
) -> Vec<Value> {
    tools_for_mode_family_and_memory(mode, family, extra, false)
}

/// Like [`tools_for_mode_and_family`], optionally including past-chat memory tools.
pub fn tools_for_mode_family_and_memory(
    mode: &str,
    family: ModelFamily,
    extra: Vec<Value>,
    chat_memory_enabled: bool,
) -> Vec<Value> {
    let mut tools = match mode.to_ascii_lowercase().as_str() {
        "plan" => {
            let mut tools = ask_tools();
            tools.insert(tools.len().saturating_sub(1), save_plan());
            tools
        }
        "ask" => ask_tools(),
        "visual" | "design" | "code" | "review" | "agent" | "auto" => {
            let mut tools = all_tools_for_family(family);
            tools.extend(extra);
            tools
        }
        _ => {
            let mut tools = all_tools_for_family(family);
            tools.extend(extra);
            tools
        }
    };
    if chat_memory_enabled {
        insert_before_finish(&mut tools, list_chats());
        insert_before_finish(&mut tools, read_chat());
    }
    tools
}

/// One tool list for the whole conversation. Mode, git status, and MCP servers
/// must not add or remove tools: that invalidates the cached prefix.
pub fn stable_tools(family: ModelFamily) -> Vec<Value> {
    let mut tools = all_tools_for_family(family);
    for tool in [
        list_chats(),
        read_chat(),
        mcp_search(),
        mcp_call(),
        schedule_followup(),
        install_skill(),
    ] {
        insert_before_finish(&mut tools, tool);
    }
    tools
}

#[derive(Clone, Debug)]
pub struct SteerPacks {
    pub workspace: bool,
    pub plugins: bool,
    pub browse: bool,
    pub web: bool,
    pub git: bool,
    pub terminal: bool,
    pub media: bool,
    pub reverse: bool,
    pub mods: bool,
    pub explore: bool,
    pub git_write: bool,
    pub hint: String,
}

impl SteerPacks {
    #[cfg(test)]
    pub fn all_on() -> Self {
        Self {
            workspace: true,
            plugins: true,
            browse: true,
            web: true,
            git: true,
            terminal: true,
            media: true,
            reverse: true,
            mods: true,
            explore: true,
            git_write: true,
            hint: String::new(),
        }
    }
}

impl From<crate::agent::decide::Packs> for SteerPacks {
    fn from(p: crate::agent::decide::Packs) -> Self {
        SteerPacks {
            workspace: p.workspace,
            plugins: p.plugins,
            browse: p.browse,
            web: p.web,
            git: p.git,
            terminal: p.terminal,
            media: p.media,
            reverse: p.reverse,
            mods: p.mods,
            explore: p.explore,
            git_write: p.git_write,
            hint: String::new(),
        }
    }
}

pub fn tool_fn_name(tool: &Value) -> &str {
    tool.get("function")
        .and_then(|f| f.get("name"))
        .and_then(|n| n.as_str())
        .unwrap_or("")
}

pub fn strip_spawn_subagent(tools: &mut Vec<Value>) {
    tools.retain(|tool| tool_fn_name(tool) != "spawn_subagent");
}

pub fn listed_tool_names(tools: &[Value]) -> Vec<String> {
    tools
        .iter()
        .map(|tool| tool_fn_name(tool).to_string())
        .filter(|name| !name.is_empty())
        .collect()
}

fn steer_pack_for(name: &str) -> Option<&'static str> {
    match name {
        "create_directory" | "create_file" | "apply_patch" | "edit_file" | "delete_file"
        | "rename_file" | "read_lints" => Some("workspace"),
        "codebase_overview" | "map_module" | "search_codebase" | "schedule_followup"
        | "adversarial_review" | "send_file" | "spawn_subagent" | "message_subagent"
        | "stop_subagent" | "list_subagents" | "check_done" | "decide" | "show_map"
        | "http_request" | "analyze_trace" => Some("explore"),
        "plugin_list" | "plugin_tools" | "plugin_search" | "plugin_run" | "plugin_connect"
        | "mcp_search" | "mcp_call" => Some("plugins"),
        "web_search" | "visit_url" => Some("web"),
        "browse" | "screenshot_page" | "inspect_runtime" => Some("browse"),
        "git_status" | "git_log" | "git_diff" | "git_branches" => Some("git"),
        "git_fetch" | "git_stage" | "git_commit" | "git_create_branch" | "git_switch" | "git_sync"
        | "git_worktree" => Some("git_write"),
        "run_terminal" | "wait" | "list_terminals" | "read_terminal" | "write_to_terminal" => {
            Some("terminal")
        }
        "generate_svg" | "generate_image" | "edit_image" | "save_media"
        | "inspect_computer" | "screenshot_desktop" | "show_images" | "system_diagnostics"
        | "profile_processes" | "inspect_ports" | "inspect_sqlite" | "inspect_archive"
        | "extract_archive" | "inspect_font" => Some("media"),
        _ => None,
    }
}

/// Drop unused tool packs so the main model does not pay for their schemas.
/// Core tools (finish, decide, …) always stay.
pub fn apply_steer_packs(tools: Vec<Value>, packs: &SteerPacks) -> Vec<Value> {
    if packs.workspace
        && packs.plugins
        && packs.browse
        && packs.web
        && packs.git
        && packs.terminal
        && packs.media
        && packs.reverse
        && packs.mods
        && packs.explore
        && packs.git_write
    {
        return tools;
    }
    tools
        .into_iter()
        .filter(|tool| match steer_pack_for(tool_fn_name(tool)) {
            Some("workspace") => packs.workspace,
            Some("plugins") => packs.plugins,
            Some("browse") => packs.browse,
            Some("web") => packs.web,
            Some("git") => packs.git,
            Some("terminal") => packs.terminal,
            Some("media") => packs.media,
            Some("reverse") => packs.reverse,
            Some("mods") => packs.mods,
            Some("explore") => packs.explore,
            Some("git_write") => packs.git_write,
            _ => true,
        })
        .collect()
}

/// Every tool name, grouped by pack.
pub fn tool_pack_catalog() -> String {
    use std::collections::BTreeMap;
    let mut groups: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for family in [ModelFamily::Other, ModelFamily::OpenAi] {
        for tool in stable_tools(family) {
            let name = tool_fn_name(&tool);
            if name.is_empty() {
                continue;
            }
            let pack = steer_pack_for(name).unwrap_or("core");
            let list = groups.entry(pack).or_default();
            if !list.iter().any(|existing| existing == name) {
                list.push(name.to_string());
            }
        }
    }
    for name in ["load_tools", "load_skill", "install_skill"] {
        let list = groups.entry("core").or_default();
        if !list.iter().any(|existing| existing == name) {
            list.push((*name).to_string());
        }
    }
    let mut out = String::from(
        "Packs you can pass to load_tools. catalog only lists them. all loads every pack this turn is allowed to use.\n",
    );
    for (pack, mut names) in groups {
        names.sort();
        out.push_str(&format!("{pack}: {}\n", names.join(", ")));
    }
    out.push_str(
        "plugin_search lists plugin actions and says when some slugs were not shown.\n",
    );
    out
}

pub fn tool_names_for_pack(pack: &str) -> Vec<String> {
    let mut names = Vec::new();
    for family in [ModelFamily::Other, ModelFamily::OpenAi] {
        for tool in stable_tools(family) {
            let name = tool_fn_name(&tool);
            if steer_pack_for(name) == Some(pack) && !names.iter().any(|existing| existing == name) {
                names.push(name.to_string());
            }
        }
    }
    names.sort();
    names
}

pub fn apply_talk_tools(tools: Vec<Value>) -> Vec<Value> {
    const KEEP: &[&str] = &[
        "read_file",
        "list_dir",
        "search_files",
        "list_chats",
        "read_chat",
        "grep",
        "create_directory",
        "create_file",
        "edit_file",
        "apply_patch",
        "delete_file",
        "rename_file",
        "run_terminal",
        "generate_image",
        "edit_image",
        "generate_svg",
        "save_media",
        "send_file",
        "request_access",
        "show_images",
        "inspect_computer",
        "screenshot_desktop",
        "system_diagnostics",
        "profile_processes",
        "inspect_ports",
        "inspect_sqlite",
        "http_request",
        "analyze_trace",
        "inspect_archive",
        "extract_archive",
        "inspect_font",
        "load_tools",
        "load_skill",
        "install_skill",
        "spawn_subagent",
        "message_subagent",
        "stop_subagent",
        "list_subagents",
        "report_progress",
        "update_todos",
        "check_done",
        "wait",
        "web_search",
        "visit_url",
        "plugin_list",
        "plugin_search",
        "plugin_tools",
        "plugin_run",
        "plugin_connect",
        "browse",
        "screenshot_page",
        "schedule_followup",
        "adversarial_review",
        "finish",
        "decide",
    ];
    let mut tools: Vec<Value> = tools
        .into_iter()
        .filter(|tool| KEEP.contains(&tool_fn_name(tool)))
        .collect();
    if !tools.iter().any(|tool| tool_fn_name(tool) == "install_skill") {
        insert_before_finish(&mut tools, install_skill());
    }
    tools
}

const MUTATING_TOOLS: &[&str] = &[
    "create_directory",
    "create_file",
    "apply_patch",
    "edit_file",
    "delete_file",
    "rename_file",
    "run_terminal",
    "write_to_terminal",
    "git_stage",
    "git_commit",
    "git_fetch",
    "git_create_branch",
    "git_switch",
    "git_sync",
    "git_worktree",
    "update_todos",
    "plugin_run",
    "edit_image",
    "save_media",
    "extract_archive",
    "mcp_call",
];

fn is_mutating_tool(name: &str) -> bool {
    MUTATING_TOOLS.contains(&name)
}

/// Tools for one decided turn. Read-only capabilities drop mutating schemas
/// even when a pack is on. `load_tools` and `load_skill` are always present.
pub fn assemble_tools(
    family: ModelFamily,
    packs: &SteerPacks,
    capability: &str,
    chat_memory: bool,
) -> Vec<Value> {
    let mut tools = apply_steer_packs(stable_tools(family), packs);
    let read_only = capability.eq_ignore_ascii_case("ask") || capability.eq_ignore_ascii_case("plan");
    if read_only {
        tools.retain(|tool| !is_mutating_tool(tool_fn_name(tool)));
    }
    if !chat_memory {
        tools.retain(|tool| {
            let name = tool_fn_name(tool);
            name != "list_chats" && name != "read_chat"
        });
    }
    tools.retain(|tool| tool_fn_name(tool) != "save_plan");
    if !tools.iter().any(|tool| tool_fn_name(tool) == "load_tools") {
        insert_before_finish(&mut tools, load_tools());
        insert_before_finish(&mut tools, load_skill());
    }
    if !tools.iter().any(|tool| tool_fn_name(tool) == "install_skill") {
        insert_before_finish(&mut tools, install_skill());
    }
    if capability.eq_ignore_ascii_case("agent") {
        return apply_talk_tools(tools);
    }
    tools
}

pub fn include_save_plan(tools: &mut Vec<Value>) {
    if tools.iter().any(|tool| tool_fn_name(tool) == "save_plan") {
        return;
    }
    insert_before_finish(tools, save_plan());
}

pub fn strip_disabled_tools(tools: &mut Vec<Value>, disabled: &[String]) {
    if disabled.is_empty() {
        return;
    }
    tools.retain(|tool| {
        let name = tool_fn_name(tool);
        name == "finish"
            || name == "load_tools"
            || name == "load_skill"
            || !disabled.iter().any(|item| item == name)
    });
}

pub fn include_check_done(tools: &mut Vec<Value>) {
    if tools.iter().any(|tool| tool_fn_name(tool) == "check_done") {
        return;
    }
    insert_before_finish(tools, check_done());
}

pub fn include_adversarial_review(tools: &mut Vec<Value>) {
    if tools.iter().any(|tool| tool_fn_name(tool) == "adversarial_review") {
        return;
    }
    insert_before_finish(tools, adversarial_review());
}

pub fn include_helper_network(tools: &mut Vec<Value>) {
    for tool in [message_subagent(), list_subagents(), stop_subagent()] {
        let name = tool_fn_name(&tool).to_string();
        if tools.iter().any(|item| tool_fn_name(item) == name) {
            continue;
        }
        insert_before_finish(tools, tool);
    }
}

/// What each deferred pack is for. The model matches the request to this.
/// The router does not.
pub fn deferred_pack_guide() -> &'static str {
    "Tools for the common case are already listed. If the request needs something that is not listed, call load_tools with that pack before you say you cannot do it. Do not substitute the shell, search_files, or read_file for a tool named here.\n\
explore: a project overview is codebase_overview. The shape of one source file is map_module. Where something lives is search_codebase. A later reminder is schedule_followup. Asking the user to pick is decide. Checking a claim against tool output is check_done. A place on a map is show_map. Handing them a file is send_file. A local HTTP API is http_request. A crash or traceback is analyze_trace. A helper thread is spawn_subagent, a follow-up to that same helper is message_subagent, checking helpers is list_subagents, and stopping one is stop_subagent.\n\
browse: open a site, click through it, screenshot that page, or read its console and network. visit_url only fetches text and is not a browser. A picture of the page is screenshot_page.\n\
media: a picture or photo is generate_image. An icon or chart is generate_svg. Changing a picture is edit_image. Saving that result into the project is save_media. A photo of a place or thing is show_images. A desktop screenshot is screenshot_desktop. Memory and disks are system_diagnostics. Busy programs are profile_processes. Listening ports are inspect_ports. This computer's OS is inspect_computer. A sqlite file is inspect_sqlite. A zip or tar is inspect_archive. Unpacking a zip into the project is extract_archive. A font file is inspect_font.\n
plugins: which apps are connected is plugin_list. What one app can do is plugin_tools. Finding an action is plugin_search. Running it is plugin_run. Connecting an app is plugin_connect. A tool server is mcp_search, then mcp_call.\n\
git: commit, stage, fetch, push, a new branch, switching, and a second checkout. Status, diff, log, and branches are already listed. Do not run git in the shell.\n\
terminal: a command is run_terminal. Wait for one that is still running with wait. Open sessions are list_terminals. Reading one is read_terminal. Typing into a live one is write_to_terminal.\n\
workspace, terminal, and web are already listed. Words inside files are grep, not search_files. catalog lists every tool name. all loads every pack this turn allows."
}

fn load_tools() -> Value {
    tool(
        "load_tools",
        deferred_pack_guide(),
        json!({
            "type": "object",
            "properties": {
                "packs": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "workspace, terminal, git, explore, browse, web, media, plugins, catalog, or all."
                }
            },
            "required": ["packs"],
            "additionalProperties": false
        }),
    )
}

fn load_skill() -> Value {
    tool(
        "load_skill",
        "Load a built-in procedure (terminal, git, edits, browse, plan, review) or a skill installed in .agents/skills. Pass catalog to list installed skills. A rule file is skill-name/rule-id.",
        json!({
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Built-in name, installed skill name, skill-name/rule-id, or catalog."}
            },
            "required": ["name"],
            "additionalProperties": false
        }),
    )
}

fn install_skill() -> Value {
    tool(
        "install_skill",
        "Install a skill with the Vercel skills CLI into .agents/skills. source is owner/repo or an https URL on github.com, gitlab.com, or skills.sh. skill is the skill name, or * for every skill in that source. This always asks the user, including when run-everything is on. After it is approved, call load_skill with the skill name. Do not run npx skills add yourself.",
        json!({
            "type": "object",
            "properties": {
                "source": {"type": "string", "description": "owner/repo, owner/repo@ref, or https://github.com/..., https://gitlab.com/..., https://skills.sh/..."},
                "skill": {"type": "string", "description": "Skill name, or * for every skill in the source."}
            },
            "required": ["source", "skill"],
            "additionalProperties": false
        }),
    )
}

fn insert_before_finish(tools: &mut Vec<Value>, tool: Value) {
    let finish_idx = tools.iter().position(|t| {
        t.get("function")
            .and_then(|f| f.get("name"))
            .and_then(|n| n.as_str())
            == Some("finish")
    });
    if let Some(i) = finish_idx {
        tools.insert(i, tool);
    } else {
        tools.push(tool);
    }
}

/// Build a tool descriptor. Kept as a small helper so the per-tool definitions stay terse.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::model_router::ModelFamily;

    #[test]
    fn strip_disabled_tools_keeps_finish() {
        let mut tools = stable_tools(ModelFamily::OpenAi);
        strip_disabled_tools(&mut tools, &["generate_image".into(), "show_map".into()]);
        let names = tool_names(&tools);
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"show_map".to_string()));
        assert!(names.contains(&"finish".to_string()));
        assert!(names.contains(&"read_file".to_string()));
    }

    fn tool_names(tools: &[Value]) -> Vec<String> {
        tools
            .iter()
            .filter_map(|t| {
                t.get("function")
                    .and_then(|f| f.get("name"))
                    .and_then(|n| n.as_str())
                    .map(|s| s.to_string())
            })
            .collect()
    }

    #[test]
    fn openai_family_gets_apply_patch_not_edit_file() {
        let tools = tools_for_mode_and_family("code", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"apply_patch".to_string()));
        assert!(!names.contains(&"edit_file".to_string()));
        assert!(names.contains(&"read_lints".to_string()));
    }

    #[test]
    fn deepseek_family_gets_edit_file_not_apply_patch() {
        let tools = tools_for_mode_and_family("code", ModelFamily::DeepSeek, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"edit_file".to_string()));
        assert!(!names.contains(&"apply_patch".to_string()));
        assert!(names.contains(&"read_lints".to_string()));
    }

    #[test]
    fn ask_mode_is_read_only() {
        let tools = tools_for_mode_and_family("ask", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(!names.contains(&"edit_file".to_string()));
        assert!(!names.contains(&"apply_patch".to_string()));
        assert!(!names.contains(&"run_terminal".to_string()));
        assert!(names.contains(&"read_lints".to_string()));
        assert!(names.contains(&"map_module".to_string()));
        assert!(names.contains(&"plugin_list".to_string()));
        assert!(!names.contains(&"plugin_run".to_string()));
        assert!(names.contains(&"generate_svg".to_string()));
        assert!(names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"save_media".to_string()));
        assert!(!names.contains(&"ask_user".to_string()));
    }

    #[test]
    fn code_mode_includes_plugin_run() {
        let tools = tools_for_mode_and_family("code", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"plugin_run".to_string()));
        assert!(names.contains(&"plugin_list".to_string()));
        assert!(names.contains(&"screenshot_page".to_string()));
        assert!(names.contains(&"browse".to_string()));
        assert!(names.contains(&"generate_svg".to_string()));
        assert!(names.contains(&"generate_image".to_string()));
        assert!(names.contains(&"save_media".to_string()));
        assert!(!names.contains(&"ask_user".to_string()));
    }

    #[test]
    fn ask_mode_keeps_browser_research() {
        let tools = tools_for_mode_and_family("ask", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"screenshot_page".to_string()));
        assert!(names.contains(&"inspect_runtime".to_string()));
        assert!(names.contains(&"browse".to_string()));
    }

    #[test]
    fn unknown_mode_is_not_read_only() {
        let tools = tools_for_mode_and_family("auto", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"apply_patch".to_string()) || names.contains(&"edit_file".to_string()));
        assert!(names.contains(&"run_terminal".to_string()));
        assert!(names.contains(&"generate_svg".to_string()));
    }

    #[test]
    fn review_mode_includes_inspect_runtime() {
        let tools = tools_for_mode_and_family("review", ModelFamily::OpenAi, vec![]);
        let names = tool_names(&tools);
        assert!(names.contains(&"inspect_runtime".to_string()));
        assert!(names.contains(&"screenshot_page".to_string()));
    }

    #[test]
    fn visual_and_code_omit_design_previews() {
        let visual = tools_for_mode_and_family("visual", ModelFamily::OpenAi, vec![]);
        let code = tools_for_mode_and_family("code", ModelFamily::OpenAi, vec![]);
        let v = tool_names(&visual);
        let c = tool_names(&code);
        assert!(!v.contains(&"render_design_previews".to_string()));
        assert!(!c.contains(&"render_design_previews".to_string()));
    }

    #[test]
    fn stable_tools_ignore_mode() {
        let code = tool_names(&stable_tools(ModelFamily::OpenAi));
        assert!(code.contains(&"apply_patch".to_string()));
        assert!(code.contains(&"read_file".to_string()));
        assert!(code.contains(&"inspect_computer".to_string()));
        assert!(code.contains(&"mcp_search".to_string()));
        assert!(code.contains(&"mcp_call".to_string()));
        assert!(code.contains(&"list_chats".to_string()));
        assert!(!code.contains(&"render_design_previews".to_string()));
        assert_eq!(code, tool_names(&stable_tools(ModelFamily::OpenAi)));
    }

    #[test]
    fn steer_drops_unused_packs_keeps_core() {
        let tools = stable_tools(ModelFamily::OpenAi);
        let packs = SteerPacks {
            workspace: false,
            plugins: true,
            browse: false,
            web: false,
            git: false,
            terminal: false,
            media: false,
            reverse: false,
            mods: false,
            explore: false,
            git_write: false,
            hint: String::new(),
        };
        let names = tool_names(&apply_steer_packs(tools, &packs));
        assert!(names.contains(&"plugin_run".to_string()));
        assert!(names.contains(&"plugin_search".to_string()));
        assert!(names.contains(&"plugin_list".to_string()));
        assert!(names.contains(&"plugin_tools".to_string()));
        assert!(names.contains(&"finish".to_string()));
        assert!(names.contains(&"update_todos".to_string()));
        assert!(!names.contains(&"ask_user".to_string()));
        assert!(!names.contains(&"decide".to_string()));
        assert!(names.contains(&"read_file".to_string()));
        assert!(names.contains(&"grep".to_string()));
        assert!(names.contains(&"search_files".to_string()));
        assert!(!names.contains(&"search_codebase".to_string()));
        assert!(!names.contains(&"spawn_subagent".to_string()));
        assert!(!names.contains(&"wait".to_string()));
        assert!(!names.contains(&"edit_file".to_string()));
        assert!(!names.contains(&"apply_patch".to_string()));
        assert!(!names.contains(&"run_terminal".to_string()));
        assert!(!names.contains(&"web_search".to_string()));
        assert!(!names.contains(&"visit_url".to_string()));
        assert!(!names.contains(&"git_status".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"inspect_computer".to_string()));
        assert!(!names.contains(&"re_disassemble".to_string()));
    }

    #[test]
    fn steer_all_on_keeps_full_list() {
        let full = tool_names(&stable_tools(ModelFamily::OpenAi));
        assert_eq!(
            full,
            tool_names(&apply_steer_packs(
                stable_tools(ModelFamily::OpenAi),
                &SteerPacks::all_on()
            ))
        );
    }

    #[test]
    fn chat_memory_tools_only_when_enabled() {
        let off = tools_for_mode_family_and_memory("code", ModelFamily::OpenAi, vec![], false);
        let on = tools_for_mode_family_and_memory("code", ModelFamily::OpenAi, vec![], true);
        let off_names = tool_names(&off);
        let on_names = tool_names(&on);
        assert!(!off_names.contains(&"list_chats".to_string()));
        assert!(!off_names.contains(&"read_chat".to_string()));
        assert!(on_names.contains(&"list_chats".to_string()));
        assert!(on_names.contains(&"read_chat".to_string()));
        let ask_on = tools_for_mode_family_and_memory("ask", ModelFamily::OpenAi, vec![], true);
        let ask_names = tool_names(&ask_on);
        assert!(ask_names.contains(&"list_chats".to_string()));
        assert!(ask_names.contains(&"read_chat".to_string()));
    }

    #[test]
    fn a_fresh_code_turn_does_not_ship_specialist_schemas() {
        use crate::agent::decide::{decide, packs_for_user_turn, Locks, Packs};
        let stored = Packs {
            browse: true,
            media: true,
            plugins: true,
            reverse: true,
            mods: true,
            ..Packs::default()
        };
        let decision = decide("hello", None, Locks::default(), None);
        let packs = packs_for_user_turn(stored, decision.packs, false);
        let steer = SteerPacks {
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
        let tools = assemble_tools(ModelFamily::OpenAi, &steer, "Code", false);
        let names = tool_names(&tools);
        let bytes = serde_json::to_string(&tools).unwrap().len();
        let full = serde_json::to_string(&stable_tools(ModelFamily::OpenAi)).unwrap().len();
        assert!(
            names.len() <= 32,
            "fresh turn listed {} tools / {bytes} schema bytes (full catalog {full}): {names:?}",
            names.len()
        );
        assert!(
            bytes <= 19_000,
            "fresh schema is {bytes} bytes across {} tools (full catalog {full})",
            names.len()
        );
        for banned in [
            "browse",
            "generate_image",
            "generate_svg",
            "re_disassemble",
            "inspect_computer",
            "mod_scan",
            "check_done",
            "spawn_subagent",
            "message_subagent",
            "stop_subagent",
            "list_subagents",
            "http_request",
            "show_map",
            "analyze_trace",
        ] {
            assert!(
                !names.iter().any(|name| name == banned),
                "{banned} is on a fresh turn: {names:?}"
            );
        }
        assert!(
            names.iter().any(|name| name == "update_todos"),
            "update_todos should stay listed: {names:?}"
        );
    }

    #[test]
    fn default_turn_is_smaller_than_the_full_catalog() {
        use crate::agent::decide::{decide, Locks};
        let decision = decide("Why is the button disabled?", None, Locks::default(), Some(crate::agent::decide::Capability::Ask));
        let steer = SteerPacks {
            workspace: decision.packs.workspace,
            plugins: decision.packs.plugins,
            browse: decision.packs.browse,
            web: decision.packs.web,
            git: decision.packs.git,
            terminal: decision.packs.terminal,
            media: decision.packs.media,
            reverse: decision.packs.reverse,
            mods: decision.packs.mods,
            explore: decision.packs.explore,
            git_write: decision.packs.git_write,
            hint: String::new(),
        };
        let full = serde_json::to_string(&stable_tools(ModelFamily::OpenAi)).unwrap();
        let lean = serde_json::to_string(&assemble_tools(
            ModelFamily::OpenAi,
            &steer,
            decision.capability.as_str(),
            false,
        ))
        .unwrap();
        assert!(
            lean.len() * 2 < full.len(),
            "ask schema {} bytes, full catalog {} bytes",
            lean.len(),
            full.len()
        );
        let names = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &steer,
            decision.capability.as_str(),
            false,
        ));
        assert!(names.contains(&"load_tools".to_string()));
        assert!(names.contains(&"read_file".to_string()));
        assert!(names.contains(&"grep".to_string()));
        assert!(names.contains(&"run_terminal".to_string()));
        assert!(names.contains(&"web_search".to_string()));
        assert!(!names.contains(&"browse".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"re_disassemble".to_string()));
        assert!(!names.contains(&"adversarial_review".to_string()));
    }

    #[test]
    fn identity_question_still_has_edit_and_web() {
        use crate::agent::decide::{decide, Locks};
        let decision = decide("what model are you", None, Locks::default(), Some(crate::agent::decide::Capability::Ask));
        assert!(decision.packs.web);
        assert!(decision.packs.workspace);
        let names = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks {
                workspace: decision.packs.workspace,
                plugins: decision.packs.plugins,
                browse: decision.packs.browse,
                web: decision.packs.web,
                git: decision.packs.git,
                terminal: decision.packs.terminal,
                media: decision.packs.media,
                reverse: decision.packs.reverse,
                mods: decision.packs.mods,
                explore: decision.packs.explore,
                git_write: decision.packs.git_write,
                hint: String::new(),
            },
            decision.capability.as_str(),
            false,
        ));
        assert!(names.contains(&"read_file".to_string()));
        assert!(names.contains(&"load_tools".to_string()));
        assert!(names.contains(&"web_search".to_string()));
        assert!(names.contains(&"apply_patch".to_string()) || names.contains(&"edit_file".to_string()));
        assert!(!names.contains(&"browse".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"plugin_run".to_string()));
    }

    fn tool_schema_tokens(msg: &str) -> (Vec<String>, usize, bool, crate::agent::decide::Capability) {
        use crate::agent::decide::{decide, Locks};
        let decision = decide(msg, None, Locks::default(), None);
        let tools = assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(decision.packs),
            decision.capability.as_str(),
            false,
        );
        let json = serde_json::to_string(&tools).unwrap();
        (
            tool_names(&tools),
            (json.chars().count() + 3) / 4,
            decision.confident,
            decision.capability,
        )
    }

    #[test]
    fn kernel_and_hybrid_packs_beat_the_full_catalog() {
        use crate::agent::decide::{Capability, Locks, Packs};
        use crate::agent::steer::{apply_unconfident, SteerReply};

        let chars_to_toks = |s: &str| (s.chars().count() + 3) / 4;
        let full = chars_to_toks(&serde_json::to_string(&stable_tools(ModelFamily::OpenAi)).unwrap());
        let (id_names, identity, _id_conf, id_cap) = tool_schema_tokens("what model are you");
        let (_, ask, _ask_conf, ask_cap) = tool_schema_tokens("Why is the button disabled?");
        let (_, code, code_conf, code_cap) = tool_schema_tokens(
            "Fix the off-by-one in the pager and run the tests",
        );
        let vague = "Look at the header spacing on the settings page and tell me what feels off about the alignment of the rows";
        let (_, unconf, unconf_conf, unconf_cap) = tool_schema_tokens(vague);

        let jev_packs = apply_unconfident(
            Packs::default(),
            unconf_cap,
            Locks::default(),
            Some(&SteerReply {
                packs: Packs {
                    workspace: true,
                    ..Packs::default()
                },
                source: "jev".into(),
                hint: String::new(),
            }),
        );
        let jev_json = serde_json::to_string(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(jev_packs),
            unconf_cap.as_str(),
            false,
        ))
        .unwrap();
        let jev = chars_to_toks(&jev_json);

        eprintln!(
            "tool schema tokens (chars/4): identity={identity} ask={ask} code={code} unconfident={unconf} jev_workspace={jev} full={full}"
        );

        assert!(!code_conf, "extra packs come from classify, not a local guess");
        assert!(!unconf_conf);
        assert_eq!(code_cap, Capability::Code);
        assert_ne!(id_cap, Capability::Plan);
        assert_ne!(ask_cap, Capability::Plan);
        assert!(
            identity * 5 < full * 3,
            "identity {identity} toks vs full {full}"
        );
        assert!(
            ask * 5 < full * 3,
            "ask {ask} toks vs full {full}"
        );
        assert_eq!(identity, ask, "every message uses the same tool list");
        assert!(
            code < full,
            "kernel code {code} toks vs full {full}"
        );
        assert!(
            unconf < full && jev < full,
            "default {unconf} and jev-workspace {jev} stay under full {full}"
        );
        assert!(
            jev * 2 < full || jev + 500 < full,
            "jev workspace fill {jev} should stay well under full {full}"
        );
        assert!(id_names.contains(&"web_search".to_string()));
        assert!(id_names.contains(&"apply_patch".to_string()) || id_names.contains(&"edit_file".to_string()));
        assert!(!id_names.contains(&"generate_image".to_string()));
    }

    #[test]
    fn build_prompts_do_not_offer_save_plan() {
        use crate::agent::decide::{decide, wants_plan_document, Capability, Locks};
        const ITCH: &str = "Build a basic but fully functional developer marketplace inspired by itch.io.\n\nBefore coding, research itch.io properly. Explore the actual website.\n\nI want user accounts, project pages, browse/search, ratings, and a dashboard. Keep the scope small. Make sure all buttons actually work.";
        const GRAPH: &str = "can you quickly just use a python library to generate a graph and send it here.";
        for prompt in [ITCH, GRAPH] {
            assert!(!wants_plan_document(prompt), "{prompt}");
            let decision = decide(prompt, None, Locks::default(), None);
            assert_eq!(decision.capability, Capability::Code, "{prompt}");
            assert!(!decision.skills.contains(&"plan"), "{prompt}");
            let mut packs = decision.packs;
            packs.workspace = true;
            packs.terminal = true;
            packs.media = true;
            let tools = assemble_tools(
                ModelFamily::OpenAi,
                &SteerPacks::from(packs),
                "Code",
                false,
            );
            let names = tool_names(&tools);
            assert!(!names.contains(&"save_plan".to_string()), "{prompt}");
            assert!(
                names.contains(&"create_file".to_string())
                    || names.contains(&"apply_patch".to_string()),
                "{prompt}"
            );
            assert!(names.contains(&"run_terminal".to_string()), "{prompt}");
        }
        assert!(wants_plan_document(
            "Write a plan for the marketplace. Do not implement yet."
        ));
        let mut tools = assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::all_on(),
            "Code",
            false,
        );
        assert!(!tool_names(&tools).contains(&"save_plan".to_string()));
        include_save_plan(&mut tools);
        assert!(tool_names(&tools).contains(&"save_plan".to_string()));
    }

    #[test]
    fn adversarial_review_is_opt_in() {
        let mut tools = assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::all_on(),
            "Code",
            false,
        );
        let names = tool_names(&tools);
        assert!(!names.contains(&"adversarial_review".to_string()));
        include_adversarial_review(&mut tools);
        let names = tool_names(&tools);
        assert!(names.contains(&"adversarial_review".to_string()));
    }

    #[test]
    fn talk_tools_keep_workspace_web_not_media() {
        let names = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(crate::agent::decide::Packs::talk()),
            "Agent",
            false,
        ));
        assert!(names.contains(&"plugin_list".to_string()));
        assert!(names.contains(&"load_tools".to_string()));
        assert!(!names.contains(&"read_chat".to_string()));
        assert!(names.contains(&"web_search".to_string()));
        assert!(names.contains(&"visit_url".to_string()));
        assert!(!names.contains(&"ask_user".to_string()));
        assert!(names.contains(&"read_file".to_string()));
        assert!(names.contains(&"list_dir".to_string()));
        assert!(names.contains(&"run_terminal".to_string()));
        assert!(names.contains(&"apply_patch".to_string()));
        assert!(names.contains(&"create_file".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"inspect_computer".to_string()));
        assert!(!names.contains(&"re_disassemble".to_string()));
        assert!(!names.contains(&"git_status".to_string()));
        assert!(!names.contains(&"git_commit".to_string()));
    }

    #[test]
    fn hello_py_skips_media_mcp_and_host_inspect() {
        use crate::agent::decide::{decide, Locks};
        let decision = decide(
            "Create hello.py that prints hello world when run.",
            None,
            Locks::default(),
            None,
        );
        let mut packs = decision.packs;
        packs.workspace = true;
        packs.terminal = true;
        let names = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(packs),
            "Code",
            false,
        ));
        assert!(names.contains(&"create_file".to_string()) || names.contains(&"apply_patch".to_string()));
        assert!(names.contains(&"run_terminal".to_string()));
        assert!(names.contains(&"load_tools".to_string()));
        assert!(!names.contains(&"generate_audio".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
        assert!(!names.contains(&"mcp_call".to_string()));
        assert!(!names.contains(&"inspect_ports".to_string()));
        assert!(!names.contains(&"re_disassemble".to_string()));
        assert!(names.contains(&"web_search".to_string()));
        assert!(!names.contains(&"plugin_list".to_string()));
        assert!(!names.contains(&"inspect_computer".to_string()));
        assert!(!names.contains(&"browse".to_string()));
        let lean = serde_json::to_string(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(packs),
            "Code",
            false,
        ))
        .unwrap();
        let full = serde_json::to_string(&stable_tools(ModelFamily::OpenAi)).unwrap();
        assert!(
            lean.len() * 2 < full.len(),
            "hello.py schema {} should be far under full {}",
            lean.len(),
            full.len()
        );
    }

    #[test]
    fn web_research_does_not_ship_plugin_schemas() {
        use crate::agent::decide::{decide, Locks};
        let decision = decide(
            "What is the latest DeepSeek release? Search the web.",
            None,
            Locks::default(),
            None,
        );
        assert!(decision.packs.web);
        let names = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks::from(decision.packs),
            decision.capability.as_str(),
            false,
        ));
        assert!(names.contains(&"web_search".to_string()));
        assert!(!names.contains(&"plugin_list".to_string()));
        assert!(!names.contains(&"plugin_run".to_string()));
        assert!(!names.contains(&"generate_image".to_string()));
    }

    #[test]
    fn catalog_lists_every_tool_a_short_turn_omits() {
        let catalog = tool_pack_catalog();
        for family in [ModelFamily::Other, ModelFamily::OpenAi] {
            for tool in stable_tools(family) {
                let name = tool_fn_name(&tool);
                assert!(
                    catalog.split(|c: char| c == ',' || c == ' ' || c == '\n' || c == ':').any(|part| part == name),
                    "{name} missing from catalog"
                );
            }
        }
        assert!(catalog.contains("screenshot_desktop"));
        assert!(!catalog.contains("re_disassemble"));
        assert!(!catalog.contains("mod_scan"));
    }

    #[test]
    fn reverse_and_mod_tools_are_not_offered() {
        let names = tool_names(&stable_tools(ModelFamily::OpenAi));
        for name in &names {
            assert!(!name.starts_with("re_"), "{name}");
            assert!(!name.starts_with("mod_"), "{name}");
        }
        let guide = deferred_pack_guide();
        assert!(!guide.contains("reverse:"));
        assert!(!guide.contains("mods:"));
        let off = tool_names(&assemble_tools(
            ModelFamily::OpenAi,
            &SteerPacks {
                workspace: true,
                plugins: false,
                browse: false,
                web: false,
                git: false,
                terminal: true,
                media: false,
                reverse: true,
                mods: true,
                explore: false,
                git_write: false,
                hint: String::new(),
            },
            "Code",
            false,
        ));
        assert!(off.contains(&"run_terminal".to_string()));
        assert!(!off.contains(&"screenshot_desktop".to_string()));
        assert!(!off.iter().any(|name| name.starts_with("re_") || name.starts_with("mod_")));
    }
}

