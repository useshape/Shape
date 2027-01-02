use crate::core::error::AppError;
use git2::Repository;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str;
use std::sync::atomic::{AtomicBool, Ordering};

const SHAPE_ATTRIBUTION: &str = "Co-authored-by: Shape Code <shape@useshape.org>";
static COMMIT_ATTRIBUTION: AtomicBool = AtomicBool::new(true);

pub fn set_commit_attribution(enabled: bool) {
    COMMIT_ATTRIBUTION.store(enabled, Ordering::Relaxed);
}

fn with_commit_attribution(message: String) -> String {
    if !COMMIT_ATTRIBUTION.load(Ordering::Relaxed) {
        return message;
    }
    if message.contains("Co-authored-by: Shape") {
        return message;
    }
    let trimmed = message.trim_end();
    format!("{trimmed}\n\n{SHAPE_ATTRIBUTION}\n")
}

mod hunks;
pub use hunks::{
    git_list_hunks, git_restore_hunk, git_stage_hunk, git_unstage_hunk, GitHunkList,
};

mod staging;
pub use staging::{git_status, git_stage, git_stage_all, git_unstage_all, git_unstage, git_discard_changes, git_commit, git_commit_amend, git_diff, git_staged_diff, git_file_diff, git_set_upstream, git_diff_branches};

mod history;
pub use history::{git_log_stream_start, git_log_stream_stop, git_log_stream_next, git_log, git_commit_files, git_commit_patch, git_commit_message, git_diff_range_patch, git_cherry_pick, git_revert_commit, git_create_branch_from_commit, git_checkout_commit};

mod network;
pub use network::{git_sync, git_pull, git_push, git_fetch, git_has_remote, git_remote_url, GitRemoteInfo, git_list_remotes, git_add_remote, git_remove_remote, git_set_remote_url, git_get_item_content, BlameLine, GitStashEntry, git_blame_file, git_stash_list, git_stash_save, git_stash_apply, git_stash_pop, git_stash_drop, git_stash_show, git_get_commit_file_content, git_clone, GitTagEntry, git_list_tags, git_reset, git_create_tag, git_delete_tag, git_diff_name_status, git_get_file_at_ref, git_merge_abort, git_rebase_abort, git_in_progress};


pub(super) fn git_cmd() -> Result<Command, AppError> {
    crate::core::git_bin::git_command()
}

fn open_git_repo(path: &str) -> Result<Repository, AppError> {
    Repository::discover(path)
        .or_else(|_| Repository::open(path))
        .map_err(AppError::Git)
}

#[derive(Serialize, Clone)]
pub struct GitRepoInfo {
    pub path: String,
    pub name: String,
    #[serde(rename = "isBare")]
    pub is_bare: bool,
}

const GIT_DISCOVER_MAX_DEPTH: usize = 8;
const GIT_DISCOVER_MAX_REPOS: usize = 64;

fn is_git_scan_ignored(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | ".next"
            | "target"
            | "dist"
            | "build"
            | "out"
            | ".shape"
            | ".idea"
            | ".vscode"
            | "venv"
            | ".venv"
            | "__pycache__"
    )
}

fn normalize_path_str(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn is_git_metadata(path: &Path) -> bool {
    if path.is_dir() {
        return true;
    }
    if path.is_file() {
        if let Ok(contents) = fs::read_to_string(path) {
            return contents.trim().starts_with("gitdir:");
        }
    }
    false
}

fn repo_name_for(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "repository".to_string())
}

fn scan_for_git_repos(
    dir: &Path,
    workspace_root: &Path,
    depth: usize,
    repos: &mut Vec<GitRepoInfo>,
    seen: &mut HashMap<String, ()>,
) {
    if depth > GIT_DISCOVER_MAX_DEPTH || repos.len() >= GIT_DISCOVER_MAX_REPOS {
        return;
    }

    let git_meta = dir.join(".git");
    if is_git_metadata(&git_meta) {
        let key = normalize_path_str(dir);
        if !seen.contains_key(&key) {
            seen.insert(key.clone(), ());
            let is_bare = git_meta.is_file();
            repos.push(GitRepoInfo {
                path: key,
                name: repo_name_for(dir),
                is_bare,
            });
        }
    }

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if is_git_scan_ignored(&name_str) {
            continue;
        }
        let child = entry.path();
        if !child.starts_with(workspace_root) {
            continue;
        }
        scan_for_git_repos(&child, workspace_root, depth + 1, repos, seen);
    }
}

/// Discover git repositories under a workspace folder (VS Code–style multi-root scan).
///
/// If the workspace root itself is a git repo, return only that repo and do **not**
/// walk the tree looking for nested repos. Walking depth-8 under trees like the
/// Linux kernel freezes the UI for minutes. Nested package repos are still found
/// when the workspace root is *not* itself a git checkout (parent-of-packages layout).
pub fn git_discover_repos(workspace_root: String) -> Result<Vec<GitRepoInfo>, AppError> {
    let root = PathBuf::from(&workspace_root);
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let root_git = root.join(".git");
    if is_git_metadata(&root_git) {
        return Ok(vec![GitRepoInfo {
            path: normalize_path_str(&root),
            name: repo_name_for(&root),
            is_bare: root_git.is_file(),
        }]);
    }

    let mut repos = Vec::new();
    let mut seen = HashMap::new();
    scan_for_git_repos(&root, &root, 0, &mut repos, &mut seen);

    repos.sort_by(|a, b| {
        a.path
            .matches('/')
            .count()
            .cmp(&b.path.matches('/').count())
            .then_with(|| a.path.cmp(&b.path))
    });

    Ok(repos)
}

/// Return the deepest discovered repo that contains `file_path`, or try libgit2 upward walk.
pub fn git_resolve_repo_for_file(workspace_root: String, file_path: String) -> Result<Option<String>, AppError> {
    let file = PathBuf::from(&file_path);
    let file_norm = normalize_path_str(&file);

    let repos = git_discover_repos(workspace_root.clone())?;
    let mut best: Option<&GitRepoInfo> = None;
    for repo in &repos {
        let repo_prefix = if repo.path.ends_with('/') {
            repo.path.clone()
        } else {
            format!("{}/", repo.path)
        };
        if file_norm == repo.path || file_norm.starts_with(&repo_prefix) {
            if best.map(|b| b.path.len()).unwrap_or(0) < repo.path.len() {
                best = Some(repo);
            }
        }
    }
    if let Some(repo) = best {
        return Ok(Some(repo.path.clone()));
    }

    // Fallback: libgit2 upward search from file or workspace
    if Repository::open(&file_path).is_ok() {
        return Ok(Some(normalize_path_str(&file)));
    }
    if let Some(parent) = file.parent() {
        if let Ok(repo) = Repository::open(parent) {
            if let Some(workdir) = repo.workdir() {
                return Ok(Some(normalize_path_str(workdir)));
            }
        }
    }
    if Repository::open(&workspace_root).is_ok() {
        return Ok(Some(normalize_path_str(Path::new(&workspace_root))));
    }

    Ok(None)
}

/// Open the best repo for a workspace path (direct open, nested discovery, or upward walk).
pub fn open_repo_path(workspace_root: &str) -> Result<Repository, AppError> {
    if let Ok(repo) = Repository::open(workspace_root) {
        return Ok(repo);
    }

    let repos = git_discover_repos(workspace_root.to_string())?;
    if repos.len() == 1 {
        return Repository::open(&repos[0].path).map_err(AppError::Git);
    }
    if !repos.is_empty() {
        // Prefer shallowest repo when workspace is parent of multiple packages
        return Repository::open(&repos[0].path).map_err(AppError::Git);
    }

    Repository::open(workspace_root).map_err(AppError::Git)
}

fn is_unborn_or_invalid_ref(e: &git2::Error) -> bool {
    e.code() == git2::ErrorCode::UnbornBranch
        || e.message().contains(".invalid")
        || e.message().contains("not valid")
}

fn default_branch_name(repo: &Repository) -> String {
    repo.config()
        .ok()
        .and_then(|cfg| cfg.get_string("init.defaultBranch").ok())
        .unwrap_or_else(|| "main".to_string())
}

#[derive(Serialize, Clone)]
pub struct GitFileParams {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Serialize, Clone)]
pub struct GraphPath {
    #[serde(rename = "type")]
    pub path_type: String, // "incoming", "outgoing", "passthrough"
    #[serde(rename = "fromX")]
    pub from_x: usize,
    #[serde(rename = "toX")]
    pub to_x: usize,
    pub color: String,
}

#[derive(Serialize, Clone)]
pub struct GraphNode {
    pub lane: usize,
    pub color: String,
    #[serde(rename = "isMerge")]
    pub is_merge: bool,
    pub paths: Vec<GraphPath>,
}

#[derive(Serialize, Clone)]
pub struct GitLogEntry {
    pub hash: String,
    pub message: String,
    pub author: String,
    pub author_email: String,
    pub date: String,
    pub files_changed: usize,
    pub insertions: usize,
    pub deletions: usize,
    pub refs: Vec<String>,
    pub parent_count: usize,
    pub parents: Vec<String>,
    #[serde(rename = "graphNode")]
    pub graph_node: Option<GraphNode>,
}

/// Lightweight commit sample for the manager activity minimap (full history, tiny payload).
#[derive(Serialize, Clone)]
pub struct GitActivityPoint {
    pub timestamp: u64,
    pub hash: String,
}

/// Fetch timestamp + short hash samples for the Git Manager activity chart.
/// Streams git stdout (no giant String buffer), hard-caps samples, and prefers
/// recent history so opening Graph stays responsive on large repos.
pub fn git_activity_timeline(
    path: String,
    all_refs: Option<bool>,
    rev: Option<String>,
    author: Option<String>,
) -> Result<Vec<GitActivityPoint>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;

    let include_all = all_refs.unwrap_or(true);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&path)
        .arg("log")
        .arg("--date-order")
        .arg("--format=%ct %h")
        // Soft cap — chart only needs density, not every commit over IPC.
        .arg("--max-count=2500");

    if let Some(a) = author.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        cmd.arg(format!("--author={}", a));
    }

    let rev = rev.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty());
    if let Some(r) = rev {
        cmd.arg(r);
    } else if include_all {
        cmd.arg("--all");
    }

    cmd.stdout(Stdio::piped()).stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Message(format!("git activity timeline failed: {}", e)))?;
    let stdout = child.stdout.take().ok_or_else(|| {
        AppError::Message("git activity timeline: missing stdout".into())
    })?;

    let reader = BufReader::new(stdout);
    let mut points = Vec::with_capacity(1024);
    const MAX_POINTS: usize = 2_500;
    for line in reader.lines() {
        if points.len() >= MAX_POINTS {
            break;
        }
        let Ok(line) = line else { continue };
        let mut parts = line.split_whitespace();
        let Some(ts_raw) = parts.next() else { continue };
        let Some(hash) = parts.next() else { continue };
        let Ok(timestamp) = ts_raw.parse::<u64>() else { continue };
        points.push(GitActivityPoint {
            timestamp,
            hash: hash.to_string(),
        });
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(points)
}

pub fn git_init(path: String) -> Result<(), AppError> {
    let repo_path = Path::new(&path);
    if repo_path.join(".git").exists() {
        return Err(AppError::Message(
            "A Git repository already exists in this folder.".to_string(),
        ));
    }

    // Warn if a parent directory is already a git repository
    let mut parent = repo_path.parent();
    while let Some(dir) = parent {
        if dir.join(".git").exists() {
            return Err(AppError::Message(
                "A Git repository already exists in a parent folder. Open that repository or initialize in a folder outside it.".to_string(),
            ));
        }
        parent = dir.parent();
    }

    Repository::init(repo_path).map_err(|e| AppError::Git(e))?;
    Ok(())
}

fn push_branch_name(result: &mut Vec<String>, seen: &mut HashSet<String>, name: &str) {
    let name = name.trim();
    if name.is_empty() {
        return;
    }
    if seen.insert(name.to_string()) {
        result.push(name.to_string());
    }
}

pub fn git_branches(path: String) -> Result<Vec<String>, AppError> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();

    if let Ok(repo) = open_git_repo(&path) {
        if let Ok(head) = repo.head() {
            if let Some(name) = head.shorthand() {
                push_branch_name(&mut result, &mut seen, name);
            }
        }
        if let Ok(locals) = repo.branches(Some(git2::BranchType::Local)) {
            for b in locals {
                if result.len() >= 80 {
                    break;
                }
                if let Ok((branch, _)) = b {
                    if let Ok(Some(name)) = branch.name() {
                        push_branch_name(&mut result, &mut seen, name);
                    }
                }
            }
        }
    }

    if let Ok(mut cmd) = git_cmd() {
        if let Ok(output) = cmd
            .args(["-C", &path, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"])
            .output()
        {
            if output.status.success() {
                for line in String::from_utf8_lossy(&output.stdout).lines() {
                    if result.len() >= 80 {
                        break;
                    }
                    push_branch_name(&mut result, &mut seen, line);
                }
            }
        }
    }

    if result.is_empty() {
        return Err(AppError::Message("No git branches found in this folder.".into()));
    }
    Ok(result)
}

pub fn git_remote_branches(path: String) -> Result<Vec<String>, AppError> {
    let output = git_cmd()?
        .args([
            "-C",
            &path,
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "--count=200",
            "refs/remotes",
        ])
        .output()?;

    if output.status.success() {
        let mut result = Vec::new();
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let name = line.trim();
            if !name.is_empty() {
                result.push(name.to_string());
            }
        }
        return Ok(result);
    }

    let repo = open_git_repo(&path)?;
    let branches = repo
        .branches(Some(git2::BranchType::Remote))
        .map_err(AppError::Git)?;
    let mut result = Vec::new();
    for b in branches {
        if result.len() >= 200 {
            break;
        }
        let (branch, _) = b.map_err(AppError::Git)?;
        if let Ok(Some(name)) = branch.name() {
            result.push(name.to_string());
        }
    }
    Ok(result)
}

pub fn git_rename_branch(
    repo_path: String,
    old_name: String,
    new_name: String,
) -> Result<(), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let mut branch = repo
        .find_branch(&old_name, git2::BranchType::Local)
        .map_err(|e| AppError::Git(e))?;
    branch.rename(&new_name, false).map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_create_branch(repo_path: String, branch_name: String) -> Result<(), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let head = repo.head().map_err(|e| AppError::Git(e))?;
    let commit = head.peel_to_commit().map_err(|e| AppError::Git(e))?;

    repo.branch(&branch_name, &commit, false)
        .map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_delete_branch(repo_path: String, branch_name: String) -> Result<(), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let mut branch = repo
        .find_branch(&branch_name, git2::BranchType::Local)
        .map_err(|e| AppError::Git(e))?;
    branch.delete().map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_switch_branch(repo_path: String, branch_name: String) -> Result<(), AppError> {
    let repo = open_git_repo(&repo_path)?;
    match repo.find_branch(&branch_name, git2::BranchType::Local) {
        Ok(_) => return git_switch_local_branch(&repo_path, &branch_name),
        Err(e) if e.code() != git2::ErrorCode::NotFound => return Err(e.into()),
        Err(_) => {}
    }
    let remote = repo.find_branch(&branch_name, git2::BranchType::Remote)?;
    if remote.get().symbolic_target().is_some() {
        return Err(AppError::Message("Choose a remote branch to track.".into()));
    }
    switch_branch(&repo_path, &format!("refs/remotes/{branch_name}"), true)
}

pub fn git_switch_local_branch(path: &str, name: &str) -> Result<(), AppError> {
    switch_branch(path, name, false)
}

fn switch_branch(path: &str, name: &str, track: bool) -> Result<(), AppError> {
    if name.starts_with('-') || !git2::Reference::is_valid_name(&format!("refs/heads/{name}")) {
        return Err(AppError::Message("Invalid branch name.".into()));
    }
    // One non-forced switch protects the index and other worktrees. Ignored files
    // (e.g. local configuration) must also survive a collision on the target.
    let mut cmd = git_cmd()?;
    cmd.current_dir(path).args([
        "-c", "core.hooksPath=/dev/null",
        "switch", "--no-overwrite-ignore", "--no-guess", "--no-recurse-submodules",
    ]);
    if track {
        cmd.arg("--track");
    }
    let output = cmd.args(["--", name]).output()?;
    if !output.status.success() {
        return Err(AppError::Message(String::from_utf8_lossy(&output.stderr).trim().to_owned()));
    }
    Ok(())
}

pub fn git_current_branch(path: String) -> Result<String, AppError> {
    let repo = open_git_repo(&path)?;
    let head = match repo.head() {
        Ok(h) => h,
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => {
            return Ok(default_branch_name(&repo));
        }
        Err(e) => return Err(AppError::Git(e)),
    };
    if head.target().is_none() {
        return Ok(default_branch_name(&repo));
    }
    let name = head.shorthand().unwrap_or("main").to_string();
    Ok(name)
}

#[derive(Clone)]
struct LaneSlot {
    hash: String,
    color: String,
}

struct GitLogStreamer {
    _child: std::process::Child,
    stdout: std::io::BufReader<std::process::ChildStdout>,
    lanes: Vec<Option<LaneSlot>>,
    color_index: usize,
}

static STREAMERS: std::sync::LazyLock<
    std::sync::Mutex<HashMap<String, std::sync::Arc<std::sync::Mutex<GitLogStreamer>>>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

#[derive(Serialize, Clone)]
pub struct GitSyncStatus {
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Serialize, Clone)]
pub struct GitBranchDetail {
    pub name: String,
    #[serde(rename = "isRemote")]
    pub is_remote: bool,
    pub author: String,
    #[serde(rename = "authorEmail")]
    pub author_email: String,
    pub date: String,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
}

pub fn git_branch_details(
    path: String,
    current_branch: String,
    all_refs: Option<bool>,
) -> Result<Vec<GitBranchDetail>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let include_remotes = all_refs.unwrap_or(false);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&path).arg("for-each-ref").arg("--sort=-committerdate");
    cmd.arg("refs/heads/");
    if include_remotes {
        cmd.arg("refs/remotes/");
    }
    cmd.arg("--format=%(refname)|%(refname:short)|%(authorname)|%(authoremail)|%(committerdate:relative)");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git for-each-ref failed: {}", e)))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git for-each-ref failed: {}", stderr)));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut details: Vec<GitBranchDetail> = stdout
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.splitn(5, '|').collect();
            if parts.len() < 5 {
                return None;
            }
            let full_ref = parts[0].trim();
            let email = parts[3]
                .trim()
                .trim_start_matches('<')
                .trim_end_matches('>')
                .to_string();
            // Remotes keep `origin/foo` short name; locals keep branch name (may contain `/`).
            let is_remote = full_ref.starts_with("refs/remotes/");
            let name = if is_remote {
                full_ref.strip_prefix("refs/remotes/")?.to_string()
            } else {
                full_ref.strip_prefix("refs/heads/")?.to_string()
            };
            if name.ends_with("/HEAD") || name == "HEAD" {
                return None;
            }
            Some(GitBranchDetail {
                name,
                is_remote,
                author: parts[2].trim().to_string(),
                author_email: email,
                date: parts[4].trim().to_string(),
                ahead: None,
                behind: None,
            })
        })
        .collect();

    if !current_branch.is_empty() {
        let mut sync_cmd = git_cmd()?;
        sync_cmd
            .current_dir(&path)
            .args(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
        #[cfg(windows)]
        sync_cmd.creation_flags(0x08000000);

        if let Ok(sync_output) = sync_cmd.output() {
            if sync_output.status.success() {
                let sync_stdout = String::from_utf8_lossy(&sync_output.stdout);
                let counts: Vec<&str> = sync_stdout.trim().split_whitespace().collect();
                if counts.len() == 2 {
                    if let (Ok(ahead), Ok(behind)) = (counts[0].parse::<u32>(), counts[1].parse::<u32>()) {
                        for detail in details.iter_mut() {
                            if detail.name == current_branch {
                                detail.ahead = Some(ahead);
                                detail.behind = Some(behind);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(details)
}

const GRAPH_NODE_W: f32 = 200.0;
const GRAPH_NODE_H: f32 = 56.0;
const GRAPH_COL_GAP: f32 = 100.0;
const GRAPH_ROW_GAP: f32 = 28.0;
const GRAPH_PAD: f32 = 48.0;
/// Cap for branch explorer. LOD + viewport culling keep UI responsive past this.
const GRAPH_MAX_NODES: usize = 400;
/// Max siblings stacked in one column before wrapping right (prevents the "long column").
const GRAPH_ROWS_PER_COL: usize = 5;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchGraphNode {
    pub name: String,
    pub commit: String,
    pub author: String,
    pub author_email: String,
    pub date: String,
    pub ahead: u32,
    pub x: f32,
    pub y: f32,
    /// Primary parent (upstream or trunk). Prefer `parents` for multi-edge.
    pub parent_name: Option<String>,
    /// All inbound edges (upstream, and optionally extra merge parents later).
    pub parents: Vec<String>,
    pub is_current: bool,
    pub is_remote: bool,
    pub is_detached: bool,
    /// True when this tip has no shared parent edge (orphan / alternate root).
    pub is_orphan_root: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchGraph {
    pub nodes: Vec<GitBranchGraphNode>,
    pub width: f32,
    pub height: f32,
    pub current_branch: String,
    pub total: u32,
    pub truncated: bool,
    pub detached: bool,
}

struct RawBranchRef {
    name: String,
    commit: String,
    author: String,
    author_email: String,
    date: String,
    is_remote: bool,
    upstream: Option<String>,
}

fn parse_branch_refs(stdout: &str, is_remote: bool) -> Vec<RawBranchRef> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.splitn(6, '|').collect();
        if parts.len() < 5 {
            continue;
        }
        let name = parts[0].trim().to_string();
        if name.is_empty() || name.ends_with("/HEAD") {
            continue;
        }
        let upstream = parts
            .get(5)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        out.push(RawBranchRef {
            name,
            commit: parts[1].trim().to_string(),
            author: parts[2].trim().to_string(),
            author_email: parts[3]
                .trim()
                .trim_start_matches('<')
                .trim_end_matches('>')
                .to_string(),
            date: parts[4].trim().to_string(),
            is_remote,
            upstream,
        });
    }
    out
}

fn for_each_ref_branches(path: &str, refs: &str) -> Result<String, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(path).args([
        "for-each-ref",
        "--sort=-committerdate",
        refs,
        "--format=%(refname:short)|%(objectname:short)|%(authorname)|%(authoremail)|%(committerdate:relative)|%(upstream:short)",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git for-each-ref failed: {}", e)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git for-each-ref failed: {}", stderr)));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn head_state(path: &str) -> (String, Option<(String, String)>, bool) {
    // (display_name, Optional<(commit_short, author)>, detached)
    let Ok(repo) = Repository::open(path) else {
        return ("HEAD".into(), None, false);
    };
    let Ok(head) = repo.head() else {
        return ("HEAD".into(), None, false);
    };
    let detached = !head.is_branch();
    let commit_short = head
        .peel_to_commit()
        .ok()
        .map(|c| {
            let id = c.id().to_string();
            let short = id.chars().take(7).collect::<String>();
            let author = c.author().name().unwrap_or("").to_string();
            (short, author)
        });
    if detached {
        let name = commit_short
            .as_ref()
            .map(|(s, _)| format!("HEAD@{s}"))
            .unwrap_or_else(|| "HEAD".into());
        (name, commit_short, true)
    } else {
        let name = head.shorthand().unwrap_or("HEAD").to_string();
        (name, commit_short, false)
    }
}

/// Branch-tip flowchart (not the commit DAG — that lives in Git Graph).
/// Fast: for-each-ref + upstream edges only. No per-tip merge-base walks.
pub fn git_branch_graph(path: String, all_refs: Option<bool>) -> Result<GitBranchGraph, AppError> {
    let include_remotes = all_refs.unwrap_or(true);
    let (head_name, head_commit, detached) = head_state(&path);
    let current_branch = if detached {
        head_name.clone()
    } else {
        git_current_branch(path.clone()).unwrap_or(head_name.clone())
    };

    let local_out = for_each_ref_branches(&path, "refs/heads/")?;
    let mut locals = parse_branch_refs(&local_out, false);
    let mut remotes = if include_remotes {
        let remote_out = for_each_ref_branches(&path, "refs/remotes/")?;
        parse_branch_refs(&remote_out, true)
    } else {
        Vec::new()
    };

    let local_by_short: HashMap<String, String> = locals
        .iter()
        .map(|e| (e.name.clone(), e.commit.clone()))
        .collect();
    remotes.retain(|entry| {
        let short = entry
            .name
            .split_once('/')
            .map(|(_, rest)| rest)
            .unwrap_or(entry.name.as_str());
        match local_by_short.get(short) {
            Some(c) => c != &entry.commit,
            None => true,
        }
    });

    let total = (locals.len() + remotes.len() + if detached { 1 } else { 0 }) as u32;

    let mut selected: Vec<RawBranchRef> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let push_unique =
        |entry: RawBranchRef, selected: &mut Vec<RawBranchRef>, seen: &mut std::collections::HashSet<String>| {
            if selected.len() >= GRAPH_MAX_NODES {
                return;
            }
            if seen.insert(entry.name.clone()) {
                selected.push(entry);
            }
        };

    if detached {
        if let Some((commit, author)) = &head_commit {
            push_unique(
                RawBranchRef {
                    name: head_name.clone(),
                    commit: commit.clone(),
                    author: author.clone(),
                    author_email: String::new(),
                    date: "detached".into(),
                    is_remote: false,
                    upstream: None,
                },
                &mut selected,
                &mut seen,
            );
        }
    } else if let Some(pos) = locals.iter().position(|e| e.name == current_branch) {
        push_unique(locals.remove(pos), &mut selected, &mut seen);
    }

    for name in ["main", "master", "develop", "dev"] {
        if let Some(pos) = locals.iter().position(|e| e.name == name) {
            push_unique(locals.remove(pos), &mut selected, &mut seen);
        }
    }
    while !locals.is_empty() && selected.len() < GRAPH_MAX_NODES {
        push_unique(locals.remove(0), &mut selected, &mut seen);
    }
    while !remotes.is_empty() && selected.len() < GRAPH_MAX_NODES {
        push_unique(remotes.remove(0), &mut selected, &mut seen);
    }

    let truncated = total as usize > selected.len();
    if selected.is_empty() {
        return Ok(GitBranchGraph {
            nodes: Vec::new(),
            width: GRAPH_PAD * 2.0 + GRAPH_NODE_W,
            height: GRAPH_PAD * 2.0 + GRAPH_NODE_H,
            current_branch,
            total,
            truncated: false,
            detached,
        });
    }
    let names: std::collections::HashSet<String> =
        selected.iter().map(|e| e.name.clone()).collect();

    let trunk = selected
        .iter()
        .find(|e| e.name == "main" || e.name == "master")
        .map(|e| e.name.clone())
        .or_else(|| {
            if !detached {
                Some(current_branch.clone())
            } else {
                None
            }
        });

    // Resolve parents: prefer upstream if present in graph; else trunk; else orphan root.
    let mut parents_of: Vec<Vec<String>> = Vec::with_capacity(selected.len());
    for entry in &selected {
        let mut parents = Vec::new();
        if let Some(up) = &entry.upstream {
            if names.contains(up) && up != &entry.name {
                parents.push(up.clone());
            }
        }
        if parents.is_empty() {
            if let Some(t) = &trunk {
                if t != &entry.name && names.contains(t) {
                    // Don't force-link detached HEAD / alternate histories to trunk —
                    // only link when not already a known root candidate.
                    let looks_orphan_name = entry.name.starts_with("HEAD@") || entry.date == "detached";
                    if !looks_orphan_name {
                        parents.push(t.clone());
                    }
                }
            }
        }
        parents_of.push(parents);
    }

    // Roots = no parents (orphans + trunk + detached).
    let mut roots: Vec<usize> = (0..selected.len())
        .filter(|&i| parents_of[i].is_empty())
        .collect();
    if roots.is_empty() {
        roots.push(0);
    }
    roots.sort_by(|&a, &b| {
        let score = |i: usize| -> i32 {
            let n = &selected[i].name;
            if n == "main" || n == "master" {
                0
            } else if !detached && n == &current_branch {
                1
            } else if selected[i].name.starts_with("HEAD@") {
                2
            } else {
                3
            }
        };
        score(a).cmp(&score(b)).then_with(|| selected[a].name.cmp(&selected[b].name))
    });

    // Children grouped under first parent (tree for layout; extra parents drawn as extra edges).
    let mut children_of: HashMap<usize, Vec<usize>> = HashMap::new();
    let index_of: HashMap<String, usize> = selected
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name.clone(), i))
        .collect();
    for (i, parents) in parents_of.iter().enumerate() {
        if let Some(p) = parents.first() {
            if let Some(&pi) = index_of.get(p) {
                // Skip self-loops and ignore edges to already-deeper cycles at build time.
                if pi != i {
                    children_of.entry(pi).or_default().push(i);
                }
            }
        }
    }
    for kids in children_of.values_mut() {
        kids.sort_by(|&a, &b| {
            branch_group(&selected[a].name, selected[a].is_remote)
                .cmp(&branch_group(&selected[b].name, selected[b].is_remote))
                .then_with(|| selected[a].name.cmp(&selected[b].name))
        });
    }

    let mut positions: HashMap<usize, (f32, f32)> = HashMap::new();
    let (max_x, max_y) = layout_layered(&roots, &children_of, selected.len(), &mut positions);

    // Place any unvisited nodes (shouldn't happen) in a leftover grid.
    let mut orphan_i = 0usize;
    let mut max_x = max_x;
    let mut max_y = max_y;
    for i in 0..selected.len() {
        if positions.contains_key(&i) {
            continue;
        }
        let col = orphan_i / GRAPH_ROWS_PER_COL;
        let row = orphan_i % GRAPH_ROWS_PER_COL;
        let x = max_x + GRAPH_COL_GAP + col as f32 * (GRAPH_NODE_W + GRAPH_COL_GAP);
        let y = GRAPH_PAD + row as f32 * (GRAPH_NODE_H + GRAPH_ROW_GAP);
        positions.insert(i, (x, y));
        max_x = max_x.max(x + GRAPH_NODE_W);
        max_y = max_y.max(y + GRAPH_NODE_H);
        orphan_i += 1;
    }

    let width = max_x + GRAPH_PAD;
    let height = max_y + GRAPH_PAD;

    let mut nodes: Vec<GitBranchGraphNode> = Vec::with_capacity(selected.len());
    for (idx, entry) in selected.iter().enumerate() {
        let Some((x, y)) = positions.get(&idx).copied() else {
            continue;
        };
        let parents = parents_of[idx].clone();
        let is_orphan_root = parents.is_empty();
        nodes.push(GitBranchGraphNode {
            name: entry.name.clone(),
            commit: entry.commit.clone(),
            author: entry.author.clone(),
            author_email: entry.author_email.clone(),
            date: entry.date.clone(),
            ahead: 0,
            x,
            y,
            parent_name: parents.first().cloned(),
            parents,
            is_current: entry.name == current_branch
                || (detached && entry.name.starts_with("HEAD@")),
            is_remote: entry.is_remote,
            is_detached: detached && entry.name.starts_with("HEAD@"),
            is_orphan_root,
        });
    }

    Ok(GitBranchGraph {
        nodes,
        width,
        height,
        current_branch,
        total,
        truncated,
        detached,
    })
}

/// Cycle-safe layered layout (BFS depths). No recursion — avoids stack overflow
/// when upstream edges form cycles or long chains.
/// Within each depth, siblings fan into a wide grid (not one tall column).
fn layout_layered(
    roots: &[usize],
    children_of: &HashMap<usize, Vec<usize>>,
    n: usize,
    positions: &mut HashMap<usize, (f32, f32)>,
) -> (f32, f32) {
    use std::collections::VecDeque;

    let mut depth = vec![usize::MAX; n];
    let mut q = VecDeque::new();
    for &r in roots {
        if r < n && depth[r] == usize::MAX {
            depth[r] = 0;
            q.push_back(r);
        }
    }
    while let Some(u) = q.pop_front() {
        let Some(kids) = children_of.get(&u) else {
            continue;
        };
        for &v in kids {
            if v >= n {
                continue;
            }
            // First visit wins — ignore back-edges / cycles.
            if depth[v] == usize::MAX {
                depth[v] = depth[u].saturating_add(1);
                q.push_back(v);
            }
        }
    }
    for i in 0..n {
        if depth[i] == usize::MAX {
            depth[i] = 0;
        }
    }

    let mut layers: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..n {
        layers.entry(depth[i]).or_default().push(i);
    }
    let mut depth_keys: Vec<usize> = layers.keys().copied().collect();
    depth_keys.sort_unstable();

    let cell_w = GRAPH_NODE_W + GRAPH_COL_GAP;
    let cell_h = GRAPH_NODE_H + GRAPH_ROW_GAP;
    let mut cursor_x = GRAPH_PAD;
    let mut max_x = GRAPH_PAD + GRAPH_NODE_W;
    let mut max_y = GRAPH_PAD + GRAPH_NODE_H;

    for d in depth_keys {
        let nodes = layers.get_mut(&d).unwrap();
        // Stable-ish order within layer
        nodes.sort_unstable();

        let count = nodes.len().max(1);
        let n_f = count as f32;
        let target_cols = ((n_f * cell_h / cell_w).sqrt().ceil() as usize).clamp(1, 24);
        let rows_per_col = ((count + target_cols - 1) / target_cols).clamp(1, 14);

        let mut layer_max_x = cursor_x;
        for (i, &idx) in nodes.iter().enumerate() {
            let col = i / rows_per_col;
            let row = i % rows_per_col;
            let stagger = if col % 2 == 1 { cell_h * 0.28 } else { 0.0 };
            let x = cursor_x + col as f32 * cell_w;
            let y = GRAPH_PAD + row as f32 * cell_h + stagger;
            positions.insert(idx, (x, y));
            layer_max_x = layer_max_x.max(x + GRAPH_NODE_W);
            max_y = max_y.max(y + GRAPH_NODE_H);
        }
        max_x = max_x.max(layer_max_x);
        // Next depth starts to the right of this layer's grid.
        cursor_x = layer_max_x + GRAPH_COL_GAP;
    }

    (max_x, max_y)
}

fn branch_group(name: &str, is_remote: bool) -> String {
    let bare = if is_remote {
        name.split_once('/').map(|(_, r)| r).unwrap_or(name)
    } else {
        name
    };
    bare.split_once('/')
        .map(|(g, _)| g.to_string())
        .unwrap_or_else(|| {
            if is_remote {
                "remote".into()
            } else {
                "local".into()
            }
        })
}

#[cfg(test)]
mod branch_switch_tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) -> String {
        let output = git_cmd().unwrap().current_dir(dir).args(args).output().unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    #[test]
    fn keeps_index_and_worktree_and_refuses_overwrites() {
        let dir = std::env::temp_dir().join(format!("shape-switch-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.to_string_lossy().into_owned();
        git(&dir, &["init", "-b", "main"]);
        git(&dir, &["config", "user.email", "test@example.com"]);
        git(&dir, &["config", "user.name", "Test"]);
        git(&dir, &["config", "commit.gpgsign", "false"]);
        fs::write(dir.join("notes"), "base").unwrap();
        fs::write(dir.join("feature"), "base").unwrap();
        fs::write(dir.join(".gitignore"), "private.txt\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-m", "base"]);
        git(&dir, &["switch", "-c", "feat/test"]);
        fs::write(dir.join("feature"), "on branch").unwrap();
        fs::write(dir.join("private.txt"), "tracked there").unwrap();
        git(&dir, &["add", "-f", "feature", "private.txt"]);
        git(&dir, &["commit", "-m", "feature"]);
        git(&dir, &["switch", "main"]);

        let switch = |target: &str| git_switch_branch(path.clone(), target.into());
        fs::write(dir.join("feature"), "in progress").unwrap();
        assert!(switch("feat/test").is_err());
        assert_eq!(fs::read_to_string(dir.join("feature")).unwrap(), "in progress");
        assert_eq!(git_current_branch(path.clone()).unwrap(), "main");
        fs::write(dir.join("feature"), "base").unwrap();
        fs::write(dir.join("private.txt"), "ignored work").unwrap();
        assert!(switch("feat/test").is_err());
        assert_eq!(fs::read_to_string(dir.join("private.txt")).unwrap(), "ignored work");
        assert_eq!(git_current_branch(path.clone()).unwrap(), "main");
        fs::remove_file(dir.join("private.txt")).unwrap();

        fs::write(dir.join("notes"), "staged").unwrap();
        git(&dir, &["add", "notes"]);
        fs::write(dir.join("notes"), "unstaged").unwrap();
        fs::write(dir.join("draft"), "untracked").unwrap();
        switch("feat/test").unwrap();
        assert_eq!(git_current_branch(path.clone()).unwrap(), "feat/test");
        assert_eq!(fs::read_to_string(dir.join("feature")).unwrap(), "on branch");
        assert_eq!(git(&dir, &["show", ":notes"]), "staged");
        assert_eq!(fs::read_to_string(dir.join("notes")).unwrap(), "unstaged");
        assert_eq!(fs::read_to_string(dir.join("draft")).unwrap(), "untracked");
        assert!(switch("HEAD~1").is_err());
        assert_eq!(git_current_branch(path.clone()).unwrap(), "feat/test");

        git(&dir, &["remote", "add", "origin", "."]);
        git(&dir, &["update-ref", "refs/remotes/origin/task", "HEAD"]);
        switch("origin/task").unwrap();
        assert_eq!(git_current_branch(path).unwrap(), "task");
        assert_eq!(git(&dir, &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/task");
        fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod branch_graph_layout_tests {
    use super::*;

    #[test]
    fn star_graph_fans_out_horizontally() {
        let mut children_of: HashMap<usize, Vec<usize>> = HashMap::new();
        children_of.insert(0, (1..=20).collect());
        let mut positions = HashMap::new();
        let (max_x, max_y) = layout_layered(&[0], &children_of, 21, &mut positions);

        assert_eq!(positions.len(), 21);
        let xs: std::collections::HashSet<i32> = positions
            .values()
            .map(|(x, _)| (*x * 10.0) as i32)
            .collect();
        assert!(
            xs.len() >= 4,
            "expected multi-column fan-out, got {} unique x (max_x={max_x}, max_y={max_y})",
            xs.len()
        );
        let stacked_h = 20.0 * (GRAPH_NODE_H + GRAPH_ROW_GAP);
        assert!(
            max_y < stacked_h * 0.55,
            "layout still too tall: max_y={max_y} vs stacked={stacked_h}"
        );
    }

    #[test]
    fn cyclic_edges_do_not_stack_overflow() {
        let mut children_of: HashMap<usize, Vec<usize>> = HashMap::new();
        // A → B → C → A
        children_of.insert(0, vec![1]);
        children_of.insert(1, vec![2]);
        children_of.insert(2, vec![0]);
        let mut positions = HashMap::new();
        let (_max_x, _max_y) = layout_layered(&[0], &children_of, 3, &mut positions);
        assert_eq!(positions.len(), 3);
    }
}

pub fn git_sync_status(path: String) -> Result<GitSyncStatus, AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    let head = match repo.head() {
        Ok(h) => h,
        Err(_) => return Ok(GitSyncStatus { ahead: 0, behind: 0 }),
    };

    let local_oid = match head.target() {
        Some(oid) => oid,
        None => return Ok(GitSyncStatus { ahead: 0, behind: 0 }),
    };

    let upstream_oid = {
        let branch = git2::Branch::wrap(head);
        match branch.upstream() {
            Ok(upstream) => upstream.get().target(),
            Err(_) => None,
        }
    };

    if let Some(upstream_oid) = upstream_oid {
        let (ahead, behind) = repo
            .graph_ahead_behind(local_oid, upstream_oid)
            .map_err(|e| AppError::Git(e))?;
        Ok(GitSyncStatus {
            ahead: ahead as u32,
            behind: behind as u32,
        })
    } else {
        Ok(GitSyncStatus { ahead: 0, behind: 0 })
    }
}

