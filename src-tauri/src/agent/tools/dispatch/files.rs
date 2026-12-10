//! File read/write/edit tools (edit_file, apply_patch, create, delete, rename).

use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::agent::commands::{checkpoints, logging, streaming};
use crate::agent::models::PendingEdit;
use crate::agent::security;
use crate::agent::tools::files;

use super::common::{
    blocked_outcome, error_outcome, escape_xml_attr, escape_xml_text, get_str,
    is_read_only_mode, ApprovalDecision, APPROVAL_MOVED_ON, APPROVAL_WAIT,
};
use super::{SideEffect, ToolCtx, ToolOutcome};


mod read;
mod media;
mod edits;

pub(super) use read::{tool_read_file, cat_ui_chunk, tool_list_dir, tool_create_directory, tool_create_file, tool_send_file, tool_show_files, tool_request_access};
use read::{image_read_outcome, plain, string_list, file_name, normalize_access_scope, access_scope_label, wait_for_access, apply_access_grant, read_env_file_outcome, numbered_slice};

pub(super) use media::{tool_save_media};
use media::{find_attached_bytes, decode_generated_media, decode_attached_image};

pub(super) use edits::{wait_for_edit_decision, cleanup_pending_edit, edit_pending_chunk, gate_edit_approval, record_checkpoint, tool_edit_file, append_lint_feedback, paths_match_diag, tool_read_lints, tool_apply_patch, tool_delete_file, tool_rename_file};
use edits::{looks_like_vacuous_assert};

