use crate::core::error::AppError;
use git2::{DiffFormat, DiffOptions, Repository, StatusOptions};
use std::path::Path;
use std::str;

use super::*;
use super::network::resolve_repo_relative_path;

pub fn git_status(path: String) -> Result<Vec<GitFileParams>, AppError> {
    let repo = open_repo_path(&path)?;

    if let Ok(head) = repo.head() {
        if head.target().is_none() {
            return Ok(Vec::new());
        }
    }

    let mut opts = StatusOptions::new();
    // Do not recurse untracked dirs — on large trees (linux kernel, huge monorepos)
    // that walks millions of files and freezes the UI. Top-level untracked entries
    // still appear; open a folder to see its contents via the explorer.
    opts.include_untracked(true)
        .recurse_untracked_dirs(false)
        .exclude_submodules(true)
        .include_unmodified(false);

    let statuses = match repo.statuses(Some(&mut opts)) {
        Ok(s) => s,
        Err(e) if is_unborn_or_invalid_ref(&e) => return Ok(Vec::new()),
        Err(e) => return Err(AppError::Git(e)),
    };

    // Soft cap so a dirty mega-tree can't serialize/render tens of thousands of rows.
    const MAX_STATUS_ENTRIES: usize = 2_500;
    let mut results = Vec::with_capacity(statuses.len().min(MAX_STATUS_ENTRIES));
    for entry in statuses.iter() {
        if results.len() >= MAX_STATUS_ENTRIES {
            break;
        }
        let status_bits = entry.status();
        let file_path = entry.path().unwrap_or("").to_string();
        if file_path
            .replace('\\', "/")
            .split('/')
            .any(|part| part == ".shape")
        {
            continue;
        }

        // Unmerged / conflicted entries take precedence over staged/WT classification.
        if status_bits.is_conflicted() {
            results.push(GitFileParams {
                path: file_path,
                status: "C".to_string(),
                staged: false,
            });
            continue;
        }

        // Check for staged changes (Index)
        if status_bits.is_index_new()
            || status_bits.is_index_modified()
            || status_bits.is_index_deleted()
            || status_bits.is_index_renamed()
            || status_bits.is_index_typechange()
        {
            let status_code = if status_bits.is_index_new() {
                "A"
            } else if status_bits.is_index_modified() {
                "M"
            } else if status_bits.is_index_deleted() {
                "D"
            } else if status_bits.is_index_renamed() {
                "R"
            } else {
                "M"
            };
            results.push(GitFileParams {
                path: file_path.clone(),
                status: status_code.to_string(),
                staged: true,
            });
        }

        if results.len() >= MAX_STATUS_ENTRIES {
            break;
        }

        // Check for unstaged changes (Working Tree)
        if status_bits.is_wt_new()
            || status_bits.is_wt_modified()
            || status_bits.is_wt_deleted()
            || status_bits.is_wt_renamed()
            || status_bits.is_wt_typechange()
        {
            let status_code = if status_bits.is_wt_new() {
                "U"
            } else if status_bits.is_wt_modified() {
                "M"
            } else if status_bits.is_wt_deleted() {
                "D"
            } else if status_bits.is_wt_renamed() {
                "R"
            } else {
                "M"
            };
            results.push(GitFileParams {
                path: file_path,
                status: status_code.to_string(),
                staged: false,
            });
        }
    }
    Ok(results)
}

pub fn git_stage(repo_path: String, file_path: String) -> Result<(), AppError> {
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let mut index = repo.index().map_err(|e| AppError::Git(e))?;

        let rel_path = resolve_repo_relative_path(&repo_path, &file_path);
        let path = Path::new(&rel_path);

        let full_path = Path::new(&repo_path).join(path);
        if full_path.exists() {
            index.add_path(path).map_err(|e| AppError::Git(e))?;
        } else {
            index.remove_path(path).map_err(|e| AppError::Git(e))?;
        }
        index.write().map_err(|e| AppError::Git(e))?;
        Ok(())
    };

    match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    }
}

/// Stage every changed path in one index write (avoids N× IPC round-trips).
pub fn git_stage_all(repo_path: String) -> Result<(), AppError> {
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let mut index = repo.index().map_err(|e| AppError::Git(e))?;
        let mut opts = StatusOptions::new();
        opts.include_untracked(true).recurse_untracked_dirs(true);
        let statuses = repo.statuses(Some(&mut opts)).map_err(|e| AppError::Git(e))?;
        for entry in statuses.iter() {
            if entry.status().is_conflicted() {
                continue;
            }
            let Some(path_str) = entry.path() else { continue };
            let path = Path::new(path_str);
            let full = Path::new(&repo_path).join(path);
            if full.exists() {
                index.add_path(path).map_err(|e| AppError::Git(e))?;
            } else {
                let _ = index.remove_path(path);
            }
        }
        index.write().map_err(|e| AppError::Git(e))?;
        Ok(())
    };

    match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    }
}

/// Reset the index to HEAD for all currently staged paths.
pub fn git_unstage_all(repo_path: String) -> Result<(), AppError> {
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let head = match repo.head() {
            Ok(h) => h,
            Err(_) => {
                let mut index = repo.index().map_err(|e| AppError::Git(e))?;
                let mut opts = StatusOptions::new();
                opts.include_untracked(true);
                let statuses = repo.statuses(Some(&mut opts)).map_err(|e| AppError::Git(e))?;
                for entry in statuses.iter() {
                    let bits = entry.status();
                    if bits.is_index_new()
                        || bits.is_index_modified()
                        || bits.is_index_deleted()
                        || bits.is_index_renamed()
                    {
                        if let Some(p) = entry.path() {
                            let _ = index.remove_path(Path::new(p));
                        }
                    }
                }
                index.write().map_err(|e| AppError::Git(e))?;
                return Ok(());
            }
        };
        let commit = head.peel_to_commit().map_err(|e| AppError::Git(e))?;
        let mut opts = StatusOptions::new();
        opts.include_untracked(false);
        let statuses = repo.statuses(Some(&mut opts)).map_err(|e| AppError::Git(e))?;
        let mut paths: Vec<String> = Vec::new();
        for entry in statuses.iter() {
            let bits = entry.status();
            if bits.is_index_new()
                || bits.is_index_modified()
                || bits.is_index_deleted()
                || bits.is_index_renamed()
                || bits.is_index_typechange()
            {
                if let Some(p) = entry.path() {
                    paths.push(p.to_string());
                }
            }
        }
        if !paths.is_empty() {
            let refs: Vec<&str> = paths.iter().map(|s| s.as_str()).collect();
            repo.reset_default(Some(commit.as_object()), &refs)
                .map_err(|e| AppError::Git(e))?;
        }
        Ok(())
    };

    match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    }
}

pub fn git_unstage(repo_path: String, file_path: String) -> Result<(), AppError> {
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let rel_path = resolve_repo_relative_path(&repo_path, &file_path);

        match repo.head() {
            Ok(head) => {
                let commit = head.peel_to_commit().map_err(|e| AppError::Git(e))?;
                repo.reset_default(Some(commit.as_object()), [&rel_path])
                    .map_err(|e| AppError::Git(e))?;
            }
            Err(_) => {
                let mut index = repo.index().map_err(|e| AppError::Git(e))?;
                let path = Path::new(&rel_path);
                let _ = index.remove_path(path);
                index.write().map_err(|e| AppError::Git(e))?;
            }
        }
        Ok(())
    };

    match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    }
}

pub fn git_discard_changes(repo_path: String, file_path: String) -> Result<(), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let rel_path = resolve_repo_relative_path(&repo_path, &file_path);

    let mut opts = git2::build::CheckoutBuilder::new();
    opts.force();
    opts.path(&rel_path);

    repo.checkout_index(None, Some(&mut opts))
        .map_err(|e| AppError::Git(e))?;

    Ok(())
}

pub fn git_commit(repo_path: String, message: String) -> Result<(), AppError> {
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let mut index = repo.index().map_err(|e| AppError::Git(e))?;
        let oid = index.write_tree().map_err(|e| AppError::Git(e))?;
        let tree = repo.find_tree(oid).map_err(|e| AppError::Git(e))?;

        let sig = repo.signature().map_err(|_| {
            AppError::Message(
                "Failed to find git signature (user.name/email configured?)".to_string(),
            )
        })?;

        let parent_commit = match repo.head() {
            Ok(head) => {
                let target = head.target().unwrap();
                Some(repo.find_commit(target).map_err(|e| AppError::Git(e))?)
            }
            Err(_) => None,
        };

        let parents = if let Some(ref p) = parent_commit {
            vec![p]
        } else {
            vec![]
        };

        repo.commit(Some("HEAD"), &sig, &sig, &with_commit_attribution(message.clone()), &tree, &parents)
            .map_err(|e| AppError::Git(e))?;

        Ok(())
    };

    let result = match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    };
    if result.is_ok() {
        crate::commands::stats::bump_event(&repo_path, "user_git_commits");
    }
    result
}

/// Amend HEAD with the current index and a new message (Git Desktop / GitKraken-style).
pub fn git_commit_amend(repo_path: String, message: String) -> Result<(), AppError> {
    let message = with_commit_attribution(message);
    let try_op = || -> Result<(), AppError> {
        let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
        let mut index = repo.index().map_err(|e| AppError::Git(e))?;
        let oid = index.write_tree().map_err(|e| AppError::Git(e))?;
        let tree = repo.find_tree(oid).map_err(|e| AppError::Git(e))?;

        let sig = repo.signature().map_err(|_| {
            AppError::Message(
                "Failed to find git signature (user.name/email configured?)".to_string(),
            )
        })?;

        let head = repo
            .head()
            .map_err(|e| AppError::Git(e))?
            .peel_to_commit()
            .map_err(|e| AppError::Git(e))?;

        head.amend(
            Some("HEAD"),
            Some(&sig),
            Some(&sig),
            None,
            Some(message.as_str()),
            Some(&tree),
        )
        .map_err(|e| AppError::Git(e))?;

        Ok(())
    };

    let result = match try_op() {
        Err(AppError::Git(e)) if e.code() == git2::ErrorCode::Locked => {
            let lock_path = Path::new(&repo_path).join(".git").join("index.lock");
            let _ = std::fs::remove_file(lock_path);
            try_op()
        }
        res => res,
    };
    if result.is_ok() {
        crate::commands::stats::bump_event(&repo_path, "user_git_commits");
    }
    result
}

pub fn git_diff(repo_path: String) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let mut output = String::new();

    // 1. Staged changes (HEAD -> Index)
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut staged_opts = DiffOptions::new();
    let staged_diff = repo
        .diff_tree_to_index(head_tree.as_ref(), None, Some(&mut staged_opts))
        .map_err(|e| AppError::Git(e))?;

    staged_diff
        .print(DiffFormat::Patch, |_delta, _hunk, line| {
            if let Ok(text) = str::from_utf8(line.content()) {
                output.push_str(text);
            }
            true
        })
        .map_err(|e| AppError::Git(e))?;

    // 2. Unstaged changes (Index -> Workdir)
    let mut unstaged_opts = DiffOptions::new();
    unstaged_opts
        .include_untracked(true)
        .recurse_untracked_dirs(true);

    let unstaged_diff = repo
        .diff_index_to_workdir(None, Some(&mut unstaged_opts))
        .map_err(|e| AppError::Git(e))?;

    unstaged_diff
        .print(DiffFormat::Patch, |_delta, _hunk, line| {
            if let Ok(text) = str::from_utf8(line.content()) {
                output.push_str(text);
            }
            true
        })
        .map_err(|e| AppError::Git(e))?;

    Ok(output)
}

pub fn git_staged_diff(repo_path: String) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let mut output = String::new();

    // 1. Staged changes (HEAD -> Index)
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut staged_opts = DiffOptions::new();
    let staged_diff = repo
        .diff_tree_to_index(head_tree.as_ref(), None, Some(&mut staged_opts))
        .map_err(|e| AppError::Git(e))?;

    staged_diff
        .print(DiffFormat::Patch, |_delta, _hunk, line| {
            if let Ok(text) = str::from_utf8(line.content()) {
                output.push_str(text);
            }
            true
        })
        .map_err(|e| AppError::Git(e))?;

    Ok(output)
}

pub fn git_file_diff(repo_path: String, file_path: String) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let rel_path = resolve_repo_relative_path(&repo_path, &file_path);
    let mut opts = DiffOptions::new();
    opts.pathspec(&rel_path);
    opts.include_untracked(true);

    // If it's staged, we want to see diff between HEAD and Index
    // If it's unstaged, we want to see diff between Index and Workdir
    // For simplicity, we'll return both or the relevant one.
    // VS Code usually shows them separately.

    let mut output = String::new();

    // Check HEAD to Index (staged)
    let head = repo.head().ok();
    let tree = head.and_then(|h| h.peel_to_tree().ok());
    let diff_staged = repo
        .diff_tree_to_index(tree.as_ref(), None, Some(&mut opts))
        .map_err(|e| AppError::Git(e))?;

    diff_staged
        .print(DiffFormat::Patch, |_delta, _hunk, line| {
            if let Ok(text) = str::from_utf8(line.content()) {
                output.push_str(text);
            }
            true
        })
        .map_err(|e| e.to_string())?;

    // Check Index to Workdir (unstaged)
    let mut opts_wd = DiffOptions::new();
    opts_wd.pathspec(&rel_path);
    opts_wd.include_untracked(true);

    let diff_wd = repo
        .diff_index_to_workdir(None, Some(&mut opts_wd))
        .map_err(|e| AppError::Git(e))?;

    diff_wd
        .print(DiffFormat::Patch, |_delta, _hunk, line| {
            if let Ok(text) = str::from_utf8(line.content()) {
                output.push_str(text);
            }
            true
        })
        .map_err(|e| e.to_string())?;

    Ok(output)
}

pub fn git_set_upstream(repo_path: String, branch: String, upstream: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path)
        .args(["branch", "--set-upstream-to", &upstream, &branch]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let status = cmd
        .status()
        .map_err(|e| AppError::Message(format!("git set-upstream failed: {}", e)))?;
    if !status.success() {
        return Err(AppError::Message("git set-upstream failed".to_string()));
    }
    Ok(())
}

pub fn git_diff_branches(repo_path: String, base: String, compare: String) -> Result<String, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let range = format!("{}...{}", base, compare);
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["diff", "--stat", &range]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git diff failed: {}", e)))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git diff failed: {}", stderr)));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

