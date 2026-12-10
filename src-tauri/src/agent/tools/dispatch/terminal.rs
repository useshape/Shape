//! Terminal session tools and command approval.

use serde_json::{json, Value};
use tauri::Emitter;

use crate::agent::commands::{logging, streaming, terminal};
use crate::agent::models::PendingCommand;
use crate::agent::security::{self, commands::CommandSafety};
use crate::agent::tools::files;
use crate::commands::pty::SessionKind;

use super::common::{
    blocked_outcome, cleanup_pending_command, clip, emit_command_resolved, error_outcome,
    escape_xml_text, get_str, is_read_only_mode, wait_for_command_decision, ApprovalDecision,
};
use super::discover::tool_grep;
use super::files::{cat_ui_chunk, tool_list_dir, tool_read_file};
use super::{SideEffect, ToolCtx, ToolOutcome};


mod run;
mod sessions;

pub(super) use run::{tool_run_terminal, execute_terminal_session, intercept_file_mutation_command, intercept_file_inspection_command, run_git_commit_with_approval, run_with_approval};
use run::{strip_redundant_sudo, blocked_shell, split_command_segments, tokenize_segment, BENIGN_PIPELINE_STAGES, command_name, is_benign_stage, ShellReadArgs, parse_shell_read_args, redirected, read_tail, intercept_one_inspection_segment};

pub(super) use sessions::{tool_list_terminals, format_session_snapshot, tool_read_terminal, tool_wait, tool_write_to_terminal};

#[cfg(test)]
mod tests {
    use super::*;
    use super::run::{strip_redundant_sudo, blocked_shell, split_command_segments, tokenize_segment, BENIGN_PIPELINE_STAGES, command_name, is_benign_stage, ShellReadArgs, parse_shell_read_args, redirected, read_tail, intercept_one_inspection_segment, tool_run_terminal, execute_terminal_session, intercept_file_mutation_command, intercept_file_inspection_command, run_git_commit_with_approval, run_with_approval};
    use super::sessions::{tool_list_terminals, format_session_snapshot, tool_read_terminal, tool_wait, tool_write_to_terminal};

    fn args(command: &str) -> (String, ShellReadArgs) {
        let tokens = tokenize_segment(command);
        let (head, rest) = tokens.split_first().expect("command");
        (command_name(head), parse_shell_read_args(rest))
    }

    #[test]
    fn splits_on_separators_outside_quotes() {
        assert_eq!(
            split_command_segments("Get-Item 'app/page.tsx' | Select-Object Length, Name"),
            vec!["Get-Item 'app/page.tsx'", "Select-Object Length, Name"]
        );
        assert_eq!(split_command_segments("echo 'a | b'"), vec!["echo 'a | b'"]);
        assert_eq!(split_command_segments("a && b"), vec!["a", "b"]);
        let chained = split_command_segments("Get-Content src/server.js; Get-Content src/user.js");
        assert_eq!(chained.len(), 2);
        assert!(command_name(tokenize_segment(&chained[0]).first().unwrap()).contains("get-content"));
        assert!(!is_benign_stage(&chained[1]));
    }

    #[test]
    fn tokenizes_quoted_paths() {
        assert_eq!(
            tokenize_segment("Select-String -Path 'app/my page.tsx' -Pattern \"function X\""),
            vec!["Select-String", "-Path", "app/my page.tsx", "-Pattern", "function X"]
        );
    }

    #[test]
    fn formatting_stages_do_not_block_interception() {
        assert!(is_benign_stage("Select-Object Length, Name"));
        assert!(is_benign_stage("Format-Table"));
        assert!(!is_benign_stage("Remove-Item x"));
        assert!(!is_benign_stage("node script.js"));
    }

    #[test]
    fn reads_powershell_named_parameters() {
        let (name, parsed) = args("Get-Content -Path 'app/page.tsx' -TotalCount 40");
        assert_eq!(name, "get-content");
        assert_eq!(parsed.path.as_deref(), Some("app/page.tsx"));
        assert_eq!(parsed.head, Some(40));
    }

    #[test]
    fn reads_select_string_with_context() {
        let (name, parsed) = args("Select-String -Path 'app/page.tsx' -Pattern 'function X' -Context 0,50");
        assert_eq!(name, "select-string");
        assert_eq!(parsed.path.as_deref(), Some("app/page.tsx"));
        assert_eq!(parsed.pattern.as_deref(), Some("function X"));
        assert_eq!(parsed.context, 0);
    }

    #[test]
    fn valueless_flags_do_not_swallow_the_next_argument() {
        // `-n` means "line numbers" here, not a count, so `pattern` must survive.
        let (_, parsed) = args("grep -n pattern src/main.rs");
        assert_eq!(parsed.head, None);
        assert_eq!(parsed.positional, vec!["pattern", "src/main.rs"]);

        let (_, counted) = args("head -n 25 src/main.rs");
        assert_eq!(counted.head, Some(25));
        assert_eq!(counted.positional, vec!["src/main.rs"]);
    }

    #[test]
    fn strips_executable_paths_and_extensions() {
        assert_eq!(command_name("C:\\Windows\\System32\\findstr.exe"), "findstr");
        assert_eq!(command_name("/usr/bin/CAT"), "cat");
    }

    #[test]
    fn restricted_shell_blocks_one_liners() {
        let blocked = intercept_file_mutation_command(
            "python -c \"print(open('a.txt').read())\"",
            false,
        )
        .expect("blocked");
        assert!(blocked.tool_result.contains("read_file"), "{}", blocked.tool_result);

        let write = intercept_file_mutation_command("python -c \"open('a.txt','w').write('x')\"", false)
            .expect("blocked");
        assert!(write.tool_result.contains("edit_file") || write.tool_result.contains("automation"), "{}", write.tool_result);
    }

    #[test]
    fn automation_allows_scripts_and_blocks_secrets() {
        assert!(intercept_file_mutation_command("python script.py", true).is_none());
        assert!(intercept_file_mutation_command("python -c \"print(1)\"", true).is_none());
        let secret = intercept_file_mutation_command("python -c \"open('.env').read()\"", true)
            .expect("secret blocked");
        assert!(secret.tool_result.starts_with("BLOCKED:"), "{}", secret.tool_result);
    }
}
