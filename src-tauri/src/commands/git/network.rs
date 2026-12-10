use crate::core::error::AppError;
use git2::{DiffFormat, DiffOptions, Repository, StatusOptions};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str;

use super::*;

pub fn git_sync(path: String) -> Result<(), AppError> {
    git_pull(path.clone())?;
    git_push(path)
}

pub fn git_pull(path: String) -> Result<(), AppError> {
    let output = git_cmd()?
        .args(&["-C", &path, "pull", "--rebase"])
        .output()
        .map_err(|e| AppError::Io(e))?;

    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }
    crate::commands::stats::bump_event(&path, "user_git_pulls");
    Ok(())
}

pub fn git_push(path: String) -> Result<(), AppError> {
    let output = git_cmd()?
        .args(&["-C", &path, "push"])
        .output()
        .map_err(|e| AppError::Io(e))?;

    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }
    crate::commands::stats::bump_event(&path, "user_git_pushes");
    Ok(())
}

pub fn git_fetch(path: String) -> Result<(), AppError> {
    let output = git_cmd()?
        .args(&["-C", &path, "fetch", "--all", "--prune"])
        .output()
        .map_err(|e| AppError::Io(e))?;

    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }
    crate::commands::stats::bump_event(&path, "user_git_fetches");
    Ok(())
}

pub fn git_has_remote(path: String) -> Result<bool, AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    let remotes = repo.remotes().map_err(|e| AppError::Git(e))?;
    Ok(remotes.len() > 0)
}

pub fn git_remote_url(path: String) -> Result<String, AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    let remotes = repo.remotes().map_err(|e| AppError::Git(e))?;

    // Default to 'origin' if it exists
    let remote_name = if remotes.iter().any(|n| n == Some("origin")) {
        "origin"
    } else {
        match remotes.get(0) {
            Some(name) => name,
            _ => return Err(AppError::Message("No remote found".to_string())),
        }
    };

    let remote = repo
        .find_remote(remote_name)
        .map_err(|e| AppError::Git(e))?;
    let url = remote.url().unwrap_or("").to_string();
    Ok(url)
}

#[derive(Serialize, Clone)]
pub struct GitRemoteInfo {
    pub name: String,
    pub url: String,
}

pub fn git_list_remotes(path: String) -> Result<Vec<GitRemoteInfo>, AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    let remotes = repo.remotes().map_err(|e| AppError::Git(e))?;
    let mut out = Vec::new();
    for name in remotes.iter().flatten() {
        let remote = repo.find_remote(name).map_err(|e| AppError::Git(e))?;
        out.push(GitRemoteInfo {
            name: name.to_string(),
            url: remote.url().unwrap_or("").to_string(),
        });
    }
    Ok(out)
}

pub fn git_add_remote(path: String, name: String, url: String) -> Result<(), AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    repo.remote(&name, &url).map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_remove_remote(path: String, name: String) -> Result<(), AppError> {
    let repo = Repository::open(&path).map_err(|e| AppError::Git(e))?;
    repo.remote_delete(&name).map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_set_remote_url(path: String, name: String, url: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&path).args(["remote", "set-url", &name, &url]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(String::from_utf8_lossy(&output.stderr).to_string()));
    }
    Ok(())
}

pub fn git_get_item_content(
    repo_path: String,
    file_path: String,
    staged: bool,
) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let rel_path = resolve_repo_relative_path(&repo_path, &file_path);

    if staged {
        // If staged, base is HEAD
        let head = match repo.head() {
            Ok(h) => h,
            Err(_) => return Ok(String::new()), // No commits yet
        };
        let commit = head.peel_to_commit().map_err(|e| AppError::Git(e))?;
        let tree = commit.tree().map_err(|e| AppError::Git(e))?;
        let entry = match tree.get_path(Path::new(&rel_path)) {
            Ok(e) => e,
            Err(_) => return Ok(String::new()), // Not in HEAD (newly added)
        };
        let object = entry.to_object(&repo).map_err(|e| AppError::Git(e))?;
        let blob = object
            .as_blob()
            .ok_or(AppError::Message("Not a blob".to_string()))?;
        Ok(String::from_utf8_lossy(blob.content()).to_string())
    } else {
        // If unstaged, base is Index
        let index = repo.index().map_err(|e| AppError::Git(e))?;
        let entry = match index.get_path(Path::new(&rel_path), 0) {
            Some(e) => e,
            None => return Ok(String::new()), // Not in index (untracked)
        };
        let blob = repo.find_blob(entry.id).map_err(|e| AppError::Git(e))?;
        Ok(String::from_utf8_lossy(blob.content()).to_string())
    }
}

#[derive(Serialize, Clone)]
pub struct BlameLine {
    pub line: u32,
    pub commit: String,
    pub author: String,
    pub date: String,
    pub summary: String,
}

#[derive(Serialize, Clone)]
pub struct GitStashEntry {
    pub index: usize,
    pub message: String,
    pub date: String,
}

pub(super) fn resolve_repo_relative_path(repo_path: &str, file_path: &str) -> String {
    let clean_path = file_path.replace('\\', "/");
    let joined: PathBuf = if Path::new(&clean_path).is_absolute() {
        PathBuf::from(&clean_path)
    } else {
        Path::new(repo_path).join(&clean_path)
    };
    if let Ok(repo_canon) = std::fs::canonicalize(repo_path) {
        if let Ok(file_canon) = std::fs::canonicalize(&joined) {
            if let Ok(rel) = file_canon.strip_prefix(&repo_canon) {
                return rel.to_string_lossy().replace('\\', "/");
            }
        }
    }

    let norm_repo = repo_path.replace('\\', "/").trim_end_matches('/').to_string();
    let norm_file = clean_path.clone();
    if norm_file.len() > norm_repo.len()
        && norm_file[..norm_repo.len()].eq_ignore_ascii_case(&norm_repo)
        && norm_file.chars().nth(norm_repo.len()) == Some('/')
    {
        return norm_file[norm_repo.len() + 1..].to_string();
    }

    if Path::new(&clean_path).is_absolute() {
        clean_path
            .rsplit('/')
            .next()
            .unwrap_or(&clean_path)
            .to_string()
    } else {
        clean_path
    }
}

pub fn git_blame_file(repo_path: String, file_path: String) -> Result<Vec<BlameLine>, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let rel_path = resolve_repo_relative_path(&repo_path, &file_path);

    let mut opts = git2::BlameOptions::new();
    let blame = repo
        .blame_file(Path::new(&rel_path), Some(&mut opts))
        .map_err(|e| AppError::Git(e))?;

    let mut results = Vec::new();
    for line_idx in 0..blame.len() {
        if let Some(hunk) = blame.get_index(line_idx) {
            let commit_id = hunk.final_commit_id();
            let commit = repo.find_commit(commit_id).map_err(|e| AppError::Git(e))?;
            let author = commit
                .author()
                .name()
                .unwrap_or("Unknown")
                .to_string();
            let date = commit.time().seconds().to_string();
            let summary = commit.summary().unwrap_or("").to_string();
            results.push(BlameLine {
                line: line_idx as u32 + 1,
                commit: commit_id.to_string(),
                author,
                date,
                summary,
            });
        }
    }
    Ok(results)
}

pub fn git_stash_list(repo_path: String) -> Result<Vec<GitStashEntry>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path)
        .args(["stash", "list", "--format=%gd%x00%gs%x00%ct"]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() && output.stdout.is_empty() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut entries = Vec::new();
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x00').collect();
        if parts.len() < 3 {
            continue;
        }
        let ref_str = parts[0].trim();
        let index = ref_str
            .strip_prefix("stash@{")
            .and_then(|s| s.strip_suffix('}'))
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(entries.len());
        entries.push(GitStashEntry {
            index,
            message: parts[1].trim().to_string(),
            date: parts[2].trim().to_string(),
        });
    }
    Ok(entries)
}

pub fn git_stash_save(repo_path: String, message: String, include_untracked: bool) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).arg("stash").arg("push");
    if include_untracked {
        cmd.arg("-u");
    }
    if !message.is_empty() {
        cmd.args(["-m", &message]);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

pub fn git_stash_apply(repo_path: String, index: usize) -> Result<(), AppError> {
    run_git_stash_action(&repo_path, "apply", index)
}

pub fn git_stash_pop(repo_path: String, index: usize) -> Result<(), AppError> {
    run_git_stash_action(&repo_path, "pop", index)
}

pub fn git_stash_drop(repo_path: String, index: usize) -> Result<(), AppError> {
    run_git_stash_action(&repo_path, "drop", index)
}

fn run_git_stash_action(repo_path: &str, action: &str, index: usize) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let stash_ref = format!("stash@{{{}}}", index);
    let mut cmd = git_cmd()?;
    cmd.current_dir(repo_path).args(["stash", action, &stash_ref]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

pub fn git_stash_show(repo_path: String, index: usize) -> Result<String, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let stash_ref = format!("stash@{{{}}}", index);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["stash", "show", "-p", &stash_ref]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn git_get_commit_file_content(
    repo_path: String,
    file_path: String,
    hash: String,
) -> Result<(String, String), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let obj = repo.revparse_single(&hash).map_err(|e| AppError::Git(e))?;
    let commit = obj
        .as_commit()
        .ok_or(AppError::Message("Object is not a commit".to_string()))?;

    let get_blob_content = |tree: &git2::Tree<'_>, path: &Path| -> String {
        if let Ok(entry) = tree.get_path(path) {
            if let Ok(object) = entry.to_object(&repo) {
                if let Some(blob) = object.as_blob() {
                    return String::from_utf8_lossy(blob.content()).to_string();
                }
            }
        }
        "".to_string()
    };

    let tree = commit.tree().map_err(|e| AppError::Git(e))?;
    let commit_content = get_blob_content(&tree, Path::new(&file_path));

    let parent_content = if commit.parent_count() > 0 {
        if let Ok(parent) = commit.parent(0) {
            if let Ok(parent_tree) = parent.tree() {
                get_blob_content(&parent_tree, Path::new(&file_path))
            } else {
                "".to_string()
            }
        } else {
            "".to_string()
        }
    } else {
        "".to_string()
    };

    Ok((parent_content, commit_content))
}

fn validate_clone_url(url: &str) -> Result<(), AppError> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Clone URL is required".to_string()));
    }
    let lower = trimmed.to_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("git@")
        || lower.starts_with("ssh://"))
    {
        return Err(AppError::Message("Unsupported clone URL scheme".to_string()));
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, ';' | '&' | '|' | '`' | '$' | '\n' | '\r'))
    {
        return Err(AppError::Message(
            "Clone URL contains invalid characters".to_string(),
        ));
    }
    Ok(())
}

fn clone_folder_name(url: &str) -> String {
    let mut s = url.trim().to_string();
    if let Some(cut) = s.find(['?', '#']) {
        s.truncate(cut);
    }
    while s.ends_with('/') || s.ends_with('\\') {
        s.pop();
    }
    if let Some(stripped) = s.strip_suffix(".git") {
        s = stripped.to_string();
        while s.ends_with('/') || s.ends_with('\\') {
            s.pop();
        }
    }
    let name = if let Some(idx) = s.rfind(['/', '\\']) {
        s[idx + 1..].to_string()
    } else if let Some(idx) = s.rfind(':') {
        s[idx + 1..].to_string()
    } else {
        String::new()
    };
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        "repository".to_string()
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod clone_folder_name_tests {
    use super::clone_folder_name;

    #[test]
    fn github_https_with_trailing_slash() {
        assert_eq!(
            clone_folder_name("https://github.com/useshape/Shape/"),
            "Shape"
        );
    }

    #[test]
    fn github_https_git_suffix() {
        assert_eq!(
            clone_folder_name("https://github.com/useshape/Shape.git"),
            "Shape"
        );
    }

    #[test]
    fn github_https_git_suffix_and_slash() {
        assert_eq!(
            clone_folder_name("https://github.com/useshape/Shape.git/"),
            "Shape"
        );
    }

    #[test]
    fn ssh_style() {
        assert_eq!(clone_folder_name("git@github.com:useshape/Shape.git"), "Shape");
    }

    #[test]
    fn query_string_is_ignored() {
        assert_eq!(
            clone_folder_name("https://github.com/useshape/Shape/?tab=readme-ov-file"),
            "Shape"
        );
    }
}

/// Clone a repository using argv (never shell interpolation).
pub fn git_clone(url: String, parent_dir: String) -> Result<String, AppError> {
    validate_clone_url(&url)?;
    let parent = Path::new(&parent_dir);
    if !parent.is_dir() {
        return Err(AppError::Message(
            "Parent directory does not exist".to_string(),
        ));
    }
    let folder = clone_folder_name(&url);
    if folder.is_empty() {
        return Err(AppError::Message("Could not derive clone folder name".to_string()));
    }
    let dest = parent.join(&folder);
    if dest.exists() {
        return Err(AppError::Message(format!(
            "Target folder already exists: {}",
            dest.display()
        )));
    }

    let output = git_cmd()?
        .current_dir(parent)
        .args(["clone", url.trim(), &folder])
        .output()
        .map_err(|e| AppError::Message(format!("git clone failed: {}", e)))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git clone failed: {}", stderr)));
    }

    Ok(dest.to_string_lossy().to_string())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitTagEntry {
    pub name: String,
    pub hash: String,
    pub date: String,
    pub message: String,
}

pub fn git_list_tags(repo_path: String) -> Result<Vec<GitTagEntry>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args([
        "for-each-ref",
        "--sort=-creatordate",
        "refs/tags/",
        "--format=%(refname:short)%00%(objectname:short)%00%(creatordate:relative)%00%(subject)",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git for-each-ref tags failed: {}", e)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git list tags failed: {}", stderr)));
    }

    let mut tags = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x00').collect();
        if parts.is_empty() || parts[0].is_empty() {
            continue;
        }
        tags.push(GitTagEntry {
            name: parts[0].to_string(),
            hash: parts.get(1).unwrap_or(&"").to_string(),
            date: parts.get(2).unwrap_or(&"").to_string(),
            message: parts.get(3).unwrap_or(&"").to_string(),
        });
    }
    Ok(tags)
}

/// Reset current branch to `hash`. mode: soft | mixed | hard
pub fn git_reset(repo_path: String, hash: String, mode: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let flag = match mode.trim().to_lowercase().as_str() {
        "soft" => "--soft",
        "hard" => "--hard",
        _ => "--mixed",
    };
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["reset", flag, &hash]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

pub fn git_create_tag(
    repo_path: String,
    name: String,
    hash: String,
    message: Option<String>,
) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path);
    let msg = message.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty());
    if let Some(m) = msg {
        cmd.args(["tag", "-a", &name, &hash, "-m", m]);
    } else {
        cmd.args(["tag", &name, &hash]);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

pub fn git_delete_tag(repo_path: String, name: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["tag", "-d", &name]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

/// Changed files between two refs (`base...compare`), name-status only.
pub fn git_diff_name_status(
    repo_path: String,
    base: String,
    compare: String,
) -> Result<Vec<GitFileParams>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let range = format!("{}...{}", base, compare);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path)
        .args(["diff", "--name-status", "--find-renames", &range]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git diff name-status failed: {}", e)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git diff name-status failed: {}", stderr)));
    }

    let mut files = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split('\t');
        let Some(status_raw) = parts.next() else { continue };
        let status_char = status_raw.chars().next().unwrap_or('M');
        let status = status_char.to_string();
        // Renames: R100\told\tnew — take the new path.
        let path = if status_char == 'R' || status_char == 'C' {
            parts.next();
            parts.next().unwrap_or("").to_string()
        } else {
            parts.next().unwrap_or("").to_string()
        };
        if path.is_empty() {
            continue;
        }
        files.push(GitFileParams {
            path,
            status,
            staged: false,
        });
    }
    Ok(files)
}

/// File contents at a ref (`git show rev:path`). Missing file → empty string.
pub fn git_get_file_at_ref(
    repo_path: String,
    rev: String,
    file_path: String,
) -> Result<String, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let normalized = file_path.replace('\\', "/");
    let spec = format!("{}:{}", rev, normalized);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["show", &spec]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git show failed: {}", e)))?;
    if !output.status.success() {
        // New/deleted files are expected to miss on one side.
        return Ok(String::new());
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Abort an in-progress merge (`MERGE_HEAD` present).
pub fn git_merge_abort(repo_path: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["merge", "--abort"]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

/// Abort an in-progress rebase.
pub fn git_rebase_abort(repo_path: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["rebase", "--abort"]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().map_err(|e| AppError::Io(e))?;
    if !output.status.success() {
        return Err(AppError::Message(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(())
}

/// True when merge or rebase is in progress (conflict recovery UI).
pub fn git_in_progress(repo_path: String) -> Result<serde_json::Value, AppError> {
    let git_dir = Path::new(&repo_path).join(".git");
    let merge = git_dir.join("MERGE_HEAD").exists();
    let rebase = git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists();
    Ok(serde_json::json!({
        "merge": merge,
        "rebase": rebase,
    }))
}
