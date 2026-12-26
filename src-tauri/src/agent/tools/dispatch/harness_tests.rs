//! One scripted call per agent tool. Same idea as Codex `tool_harness` and
//! OpenCode's session tool tests: the model output is fixed, the tool runs,
//! and the result is what we assert. Nothing here calls a live model.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::json;

use super::{execute_tool, ToolCtx, ToolUi};
use crate::agent::model_router::ModelFamily;
use crate::agent::models::{AgentState, AutoRunMode, TurnPolicy};
use crate::commands::pty::PtyState;

struct Case {
    name: &'static str,
    args: String,
    needle: &'static str,
    /// Uses a cancelled token so an approval wait returns immediately.
    cancel: bool,
    /// May talk to the plugin host. Cap the wait.
    timed: bool,
}

fn case(name: &'static str, args: serde_json::Value, needle: &'static str) -> Case {
    Case {
        name,
        args: args.to_string(),
        needle,
        cancel: false,
        timed: false,
    }
}

pub(super) async fn run() -> Result<(), String> {
    let root = std::env::temp_dir().join(format!("shape-tool-harness-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("notes.txt"), "hello harness\n").unwrap();
    fs::write(
        root.join("crash.txt"),
        "Traceback (most recent call last):\n  File \"app.py\", line 3, in <module>\nValueError: bad input\n",
    )
    .unwrap();
    write_zip(&root);
    write_sqlite(&root);
    git(&root, &["init"]);
    git(&root, &["config", "user.email", "harness@example.com"]);
    git(&root, &["config", "user.name", "harness"]);
    git(&root, &["add", "notes.txt"]);
    git(&root, &["commit", "-m", "init"]);

    let agent = AgentState::new();
    agent.set_chat_memory_enabled(true);
    let mut policy = TurnPolicy::default();
    policy.browse_enabled = false;
    policy.web_search_enabled = false;
    policy.computer_use = true;
    policy.require_edit_approval = false;
    policy.auto_run_mode = AutoRunMode::Always;
    agent.set_turn_policy_for("conv", policy);
    let client = reqwest::Client::new();
    let pty = PtyState::new();
    let project = root.to_string_lossy().to_string();
    let live = tokio_util::sync::CancellationToken::new();
    let stopped = tokio_util::sync::CancellationToken::new();
    stopped.cancel();

    let mut cases = vec![
        case("read_file", json!({"path": "notes.txt"}), "hello harness"),
        case("list_dir", json!({"path": "."}), "notes.txt"),
        case("search_files", json!({"query": "notes.txt"}), "notes.txt"),
        case("grep", json!({"query": "hello harness", "path": "notes.txt"}), "hello harness"),
        case("search_codebase", json!({"query": "hello harness"}), "index"),
        case("codebase_overview", json!({}), "query"),
        case("map_module", json!({"path": "notes.txt"}), "notes.txt"),
        case("list_chats", json!({}), "chat"),
        case("read_chat", json!({"id": "missing-chat"}), "ERROR"),
        case("web_search", json!({"query": "shape"}), "off"),
        case("visit_url", json!({"url": "https://example.com"}), "off"),
        case("show_map", json!({}), "ERROR"),
        case("show_images", json!({}), "ERROR"),
        case("plugin_search", json!({}), "ERROR"),
        case("plugin_tools", json!({}), "ERROR"),
        case("plugin_run", json!({}), "ERROR"),
        case("plugin_connect", json!({"toolkit": "github"}), "Authorize"),
        case("create_directory", json!({"path": "nested"}), "nested"),
        case("create_file", json!({"path": "nested/made.txt", "content": "made\n"}), "made"),
        case("save_media", json!({}), "ERROR"),
        case("send_file", json!({"path": "notes.txt"}), "notes.txt"),
        case("show_files", json!({"path": "notes.txt"}), "notes.txt"),
        case(
            "edit_file",
            json!({
                "target_file": "notes.txt",
                "instructions": "Mark the line.",
                "code_edit": "<<<<<<< SEARCH\nhello harness\n=======\nhello harness edited\n>>>>>>> REPLACE\n"
            }),
            "edited",
        ),
        case(
            "apply_patch",
            json!({"input": "*** Begin Patch\n*** Add File: added.txt\n+from patch\n*** End Patch\n"}),
            "added.txt",
        ),
        case("read_lints", json!({"paths": ["notes.txt"]}), "App state"),
        case("plan_tests", json!({"changed": ["notes.txt"]}), "test"),
        case("delete_file", json!({"path": "crash.txt"}), "crash.txt"),
        case("rename_file", json!({"old_path": "nested/made.txt", "new_path": "nested/renamed.txt"}), "renamed.txt"),
        case("run_terminal", json!({"command": "Write-Output tool-harness"}), "tool-harness"),
        case("git_status", json!({}), "notes.txt"),
        case("git_fetch", json!({}), "fetch"),
        case("git_log", json!({"limit": 5}), "init"),
        case("git_stage", json!({"path": "notes.txt"}), "Staged"),
        case("git_diff", json!({}), "diff"),
        case("git_branches", json!({}), "*"),
        case("git_create_branch", json!({"name": "harness-b"}), "harness-b"),
        case("git_switch", json!({"name": "harness-b"}), "harness-b"),
        case("git_sync", json!({}), "ERROR"),
        case("git_worktree", json!({"action": "list"}), "worktree"),
        case("inspect_computer", json!({"action": "summary"}), "Computer"),
        case("system_diagnostics", json!({}), "CPU"),
        case("profile_processes", json!({}), "process"),
        case("inspect_ports", json!({}), "port"),
        case("inspect_sqlite", json!({"path": "sample.db", "action": "schema"}), "items"),
        case("http_request", json!({"url": "http://127.0.0.1:1/"}), "Request failed"),
        case("analyze_trace", json!({"text": "ValueError: bad input\nTraceback (most recent call last):\n  File \"app.py\", line 3, in <module>\nValueError: bad input"}), "ValueError"),
        case("inspect_archive", json!({"path": "sample.zip"}), "hello.txt"),
        case("extract_archive", json!({"path": "sample.zip", "dest": "unpacked"}), "Extracted 1 files"),
        case("inspect_font", json!({"path": "notes.txt"}), "ERROR"),
        case("decide", json!({}), "ERROR"),
        case("check_done", json!({"claim": "the file was edited", "evidence": "done"}), "FAIL"),
        case("list_terminals", json!({}), "No active"),
        case("read_terminal", json!({}), "ERROR"),
        case("write_to_terminal", json!({}), "session_id"),
        case("save_plan", json!({"title": "harness", "content": "Goal\n\nShip the harness.", "todos": ["write tests"]}), "harness"),
        case("spawn_subagent", json!({}), "ERROR"),
        case("message_subagent", json!({}), "ERROR"),
        case("stop_subagent", json!({}), "No running"),
        case("report_progress", json!({"message":"Tests passed."}), "Tests passed."),
        case("update_todos", json!({"todos": [{"id": "1", "content": "Ship", "detail": "The harness test is the done check.", "estimate": "10m", "status": "in_progress"}]}), "Ship"),
        case("browse", json!({"action": "open", "url": "https://example.com"}), "off"),
        case("screenshot_page", json!({"url": "https://example.com"}), "off"),
        case("inspect_runtime", json!({}), "off"),
        case("adversarial_review", json!({}), "off"),
        case("mcp_search", json!({"query": "files"}), "not configured"),
        case("mcp_call", json!({}), "ERROR"),
        case("generate_svg", json!({}), "prompt"),
        case("generate_image", json!({}), "prompt"),
        case("edit_image", json!({}), "prompt"),
        case("render_design_previews", json!({}), "Visual"),
        case("finish", json!({"summary": "Done here."}), "Done here"),
        case("schedule_followup", json!({"seconds": 20, "reason": "harness"}), "scheduled"),
        case("load_tools", json!({"packs": ["explore"]}), "explore"),
        case("load_skill", json!({"name": "terminal"}), "terminal"),
        case("install_skill", json!({}), "ERROR"),
        case("design_review", json!({}), "not available"),
        case("ask_user", json!({}), "questions card"),
    ];
    cases.push(Case {
        name: "screenshot_desktop",
        args: "{}".into(),
        needle: "cancelled",
        cancel: true,
        timed: false,
    });
    cases.push(Case {
        name: "plugin_list",
        args: "{}".into(),
        needle: "",
        cancel: false,
        timed: true,
    });
    cases.push(Case {
        name: "git_commit",
        args: json!({"message": "harness"}).to_string(),
        needle: "cancelled",
        cancel: true,
        timed: false,
    });
    cases.push(Case {
        name: "request_access",
        args: json!({"scope": "repo", "reason": "tests"}).to_string(),
        needle: "cancel",
        cancel: true,
        timed: false,
    });
    cases.push(Case {
        name: "wait",
        args: json!({"seconds": 30, "reason": "harness"}).to_string(),
        needle: "cancelled",
        cancel: true,
        timed: false,
    });

    let mut ran = BTreeSet::new();
    for item in &cases {
        if !ran.insert(item.name) {
            return Err(format!("duplicate case {}", item.name));
        }
        let token = if item.cancel { stopped.clone() } else { live.clone() };
        let ctx = ToolCtx {
            project_path: &project,
            mode: "code",
            ui: ToolUi::Silent,
            agent_state: &agent,
            client: &client,
            api_key: "",
            cancel: token,
            index_state: None,
            mcp_state: None,
            pty_state: Some(&pty),
            turn_id: Some("turn".into()),
            conversation_id: Some("conv".into()),
            sealed_project: None,
            allowed_tools: None,
        };
        let outcome = if item.timed {
            match tokio::time::timeout(Duration::from_secs(3), execute_tool(item.name, &item.args, &ctx)).await {
                Ok(outcome) => outcome,
                Err(_) => continue,
            }
        } else {
            execute_tool(item.name, &item.args, &ctx).await
        };
        let text = outcome.tool_result.to_ascii_lowercase();
        if text.contains("unknown tool") {
            return Err(format!(
                "{} returned an unknown-tool error:\n{}",
                item.name, outcome.tool_result
            ));
        }
        if !item.needle.is_empty()
            && !text.contains(&item.needle.to_ascii_lowercase())
            && !outcome
                .ui_chunk
                .to_ascii_lowercase()
                .contains(&item.needle.to_ascii_lowercase())
        {
            return Err(format!(
                "{} result did not contain {}:\n{}",
                item.name, item.needle, outcome.tool_result
            ));
        }
    }

    let extracted = fs::read_to_string(root.join("unpacked/hello.txt"))
        .map_err(|err| format!("extract_archive did not write its file: {err}"))?;
    if extracted != "hello from zip" {
        return Err(format!("extract_archive wrote unexpected content: {extracted}"));
    }

    let mut schema = BTreeSet::new();
    for mode in ["code", "ask", "plan", "visual"] {
        for family in [
            ModelFamily::OpenAi,
            ModelFamily::Other,
            ModelFamily::DeepSeek,
            ModelFamily::Anthropic,
        ] {
            for tool in crate::agent::tools::schema::tools_for_mode_and_family(mode, family, vec![]) {
                if let Some(name) = tool
                    .get("function")
                    .and_then(|f| f.get("name"))
                    .and_then(|n| n.as_str())
                {
                    schema.insert(name.to_string());
                }
            }
        }
    }
    for tool in crate::agent::tools::schema::stable_tools(ModelFamily::OpenAi) {
        if let Some(name) = tool
            .get("function")
            .and_then(|f| f.get("name"))
            .and_then(|n| n.as_str())
        {
            schema.insert(name.to_string());
        }
    }
    for extra in ["load_skill", "design_review", "ask_user"] {
        schema.insert((*extra).to_string());
    }
    let ran_owned: BTreeSet<String> = ran.iter().map(|s| (*s).to_string()).collect();
    let missing: Vec<_> = schema.difference(&ran_owned).cloned().collect();
    if !missing.is_empty() {
        return Err(format!(
            "schema tools with no harness case: {}",
            missing.join(", ")
        ));
    }

    let _ = fs::remove_dir_all(&root);
    Ok(())
}

#[tokio::test]
async fn every_agent_tool_returns_its_own_result() {
    run().await.unwrap();
}

fn git(root: &PathBuf, args: &[&str]) {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .unwrap_or_else(|e| panic!("git {}: {e}", args.join(" ")));
    assert!(
        out.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&out.stderr)
    );
}

fn write_zip(root: &PathBuf) {
    let file = fs::File::create(root.join("sample.zip")).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    zip.start_file("hello.txt", zip::write::SimpleFileOptions::default()).unwrap();
    std::io::Write::write_all(&mut zip, b"hello from zip").unwrap();
    zip.finish().unwrap();
}

fn write_sqlite(root: &PathBuf) {
    let conn = rusqlite::Connection::open(root.join("sample.db")).unwrap();
    conn.execute_batch("create table items (id integer primary key, name text); insert into items (name) values ('row');")
        .unwrap();
}
