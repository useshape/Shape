use crate::core::error::AppError;
use git2::{DiffFormat, DiffOptions, Repository, StatusOptions};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::str;

use super::*;

pub fn git_log_stream_start(
    path: String,
    caller_id: String,
    all_refs: Option<bool>,
) -> Result<(), AppError> {
    use std::io::BufReader;
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;

    // Stop any prior stream for this caller so refresh/unmount cannot leak children.
    let _ = git_log_stream_stop(caller_id.clone());

    let mut cmd = git_cmd()?;
    let order_flag = if caller_id == "graph" {
        "--date-order"
    } else {
        "--topo-order"
    };
    // Default: all refs for the graph; callers (source, empty-check) can pass false.
    let include_all = all_refs.unwrap_or(false);
    cmd.current_dir(&path).arg("log").arg(order_flag);
    if include_all {
        cmd.arg("--all");
    }
    cmd.args([
        // Subject only — full bodies bloated IPC/parse for the virtualized list.
        // Detail views already show the first line; clipboard copies subject.
        "--format=@@@START@@@%H%x00%an%x00%ae%x00%ct%x00%s%x00%D%x00%P%x00@@@MSG_END@@@",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Message(format!("git log start failed: {}", e)))?;
    let stdout = child.stdout.take().unwrap();

    let streamer = GitLogStreamer {
        _child: child,
        stdout: BufReader::new(stdout),
        lanes: Vec::new(),
        color_index: 0,
    };

    STREAMERS
        .lock()
        .unwrap()
        .insert(
            caller_id,
            std::sync::Arc::new(std::sync::Mutex::new(streamer)),
        );
    Ok(())
}

pub fn git_log_stream_stop(caller_id: String) -> Result<(), AppError> {
    if let Some(streamer) = STREAMERS.lock().unwrap().remove(&caller_id) {
        if let Ok(mut guard) = streamer.lock() {
            let _ = guard._child.kill();
            let _ = guard._child.wait();
        }
    }
    Ok(())
}

pub fn git_log_stream_next(caller_id: String, limit: usize) -> Result<Vec<GitLogEntry>, AppError> {
    use std::io::BufRead;

    let streamer_arc = {
        let guard = STREAMERS.lock().unwrap();
        guard.get(&caller_id).cloned()
    };
    let Some(streamer_arc) = streamer_arc else {
        return Ok(Vec::new());
    };

    let mut streamer = streamer_arc.lock().unwrap();

    let start = std::time::Instant::now();
    let mut logs = Vec::new();
    let mut current_block = String::new();
    let mut buf = String::new();

    let lane_colors = [
        "var(--color-accent)",
        "#f97316",
        "#a855f7",
        "#22c55e",
        "#ef4444",
        "#06b6d4",
        "#eab308",
        "#ec4899",
        "#14b8a6",
        "#8b5cf6",
    ];

    while logs.len() < limit {
        buf.clear();
        let bytes_read = streamer.stdout.read_line(&mut buf).unwrap_or(0);
        if bytes_read == 0 {
            break; // EOF
        }
        current_block.push_str(&buf);

        if current_block.contains("@@@MSG_END@@@") {
            if let Some(start_idx) = current_block.find("@@@START@@@") {
                let block = &current_block[start_idx + 11..];
                let parts: Vec<&str> = block.split('\x00').collect();

                if parts.len() >= 7 {
                    let hash = parts[0].trim();
                    let author = parts[1].trim();
                    let author_email = parts[2].trim();
                    let date = parts[3].trim();
                    let message = parts[4].trim();
                    let refs_str = parts[5].trim();
                    let parents_raw = parts[6].replace("@@@MSG_END@@@", "");
                    let parents_str = parents_raw.trim();

                    let refs: Vec<String> = if refs_str.is_empty() {
                        Vec::new()
                    } else {
                        refs_str.split(", ").map(|s| s.trim().to_string()).collect()
                    };

                    let parents: Vec<String> = if parents_str.is_empty() {
                        Vec::new()
                    } else {
                        parents_str
                            .split_whitespace()
                            .map(|h| h.to_string())
                            .collect()
                    };

                    let mut paths = Vec::new();
                    let dot_lane;
                    let mut was_expected = false;
                    let dot_color;

                    if let Some(idx) = streamer
                        .lanes
                        .iter()
                        .position(|l| l.as_ref().map_or(false, |slot| slot.hash == hash))
                    {
                        dot_lane = idx;
                        dot_color = streamer.lanes[idx].as_ref().unwrap().color.clone();
                        was_expected = true;
                    } else {
                        // Brand new tip. Find first `None` or append
                        dot_color = {
                            let c =
                                lane_colors[streamer.color_index % lane_colors.len()].to_string();
                            streamer.color_index += 1;
                            c
                        };
                        if let Some(idx) = streamer.lanes.iter().position(|l| l.is_none()) {
                            dot_lane = idx;
                            streamer.lanes[idx] = Some(LaneSlot {
                                hash: hash.to_string(),
                                color: dot_color.clone(),
                            });
                        } else {
                            dot_lane = streamer.lanes.len();
                            streamer.lanes.push(Some(LaneSlot {
                                hash: hash.to_string(),
                                color: dot_color.clone(),
                            }));
                        }
                    }

                    if was_expected {
                        paths.push(GraphPath {
                            path_type: "incoming".to_string(),
                            from_x: dot_lane,
                            to_x: dot_lane,
                            color: dot_color.clone(),
                        });
                    }

                    // Pre-capture before we consume it.
                    let prev_lanes = streamer.lanes.clone();
                    let mut next_lanes = prev_lanes.clone();

                    // Consume the dot_lane.
                    if !parents.is_empty() {
                        let parent0 = &parents[0];
                        let mut already_tracked_idx = None;
                        for (i, slot) in next_lanes.iter().enumerate() {
                            if i != dot_lane {
                                if let Some(s) = slot {
                                    if s.hash == *parent0 {
                                        already_tracked_idx = Some(i);
                                        break;
                                    }
                                }
                            }
                        }

                        if already_tracked_idx.is_some() {
                            next_lanes[dot_lane] = None;
                        } else {
                            next_lanes[dot_lane] = Some(LaneSlot {
                                hash: parent0.clone(),
                                color: dot_color.clone(),
                            });
                        }
                    } else {
                        next_lanes[dot_lane] = None;
                    }

                    // Extra parents
                    for p in 1..parents.len() {
                        let parent_hash = &parents[p];
                        let already_tracked = next_lanes
                            .iter()
                            .any(|l| l.as_ref().map_or(false, |s| s.hash == *parent_hash));
                        if !already_tracked {
                            let p_color = {
                                let c = lane_colors[streamer.color_index % lane_colors.len()]
                                    .to_string();
                                streamer.color_index += 1;
                                c
                            };
                            if let Some(empty_idx) = next_lanes.iter().position(|l| l.is_none()) {
                                next_lanes[empty_idx] = Some(LaneSlot {
                                    hash: parent_hash.clone(),
                                    color: p_color,
                                });
                            } else {
                                next_lanes.push(Some(LaneSlot {
                                    hash: parent_hash.clone(),
                                    color: p_color,
                                }));
                            }
                        }
                    }

                    // Compute clean outgoing vertical flows (SVG Paths)
                    for parent in &parents {
                        if let Some(target_idx) = next_lanes
                            .iter()
                            .position(|l| l.as_ref().map_or(false, |s| s.hash == *parent))
                        {
                            // Link node direct down to wherever the tracked parent landed.
                            paths.push(GraphPath {
                                path_type: "outgoing".to_string(),
                                from_x: dot_lane,
                                to_x: target_idx,
                                color: next_lanes[target_idx].as_ref().unwrap().color.clone(),
                            });
                        }
                    }

                    // Persist unchanged sparse columns visually
                    for (ni, slot_opt) in next_lanes.iter().enumerate() {
                        if ni != dot_lane {
                            if let Some(s) = slot_opt {
                                // Only draw passthrough if it was in prev_lanes! (otherwise it was an extra parent newly spawned by "outgoing")
                                if let Some(Some(_)) = prev_lanes.get(ni) {
                                    paths.push(GraphPath {
                                        path_type: "passthrough".to_string(),
                                        from_x: ni,
                                        to_x: ni,
                                        color: s.color.clone(),
                                    });
                                }
                            }
                        }
                    }

                    streamer.lanes = next_lanes;

                    logs.push(GitLogEntry {
                        hash: hash.to_string(),
                        author: author.to_string(),
                        author_email: author_email.to_string(),
                        date: date.to_string(),
                        message: message.to_string(),
                        files_changed: 0,
                        insertions: 0,
                        deletions: 0,
                        refs,
                        parent_count: parents.len(),
                        parents: parents.clone(),
                        graph_node: Some(GraphNode {
                            lane: dot_lane,
                            color: dot_color,
                            is_merge: parents.len() > 1,
                            paths,
                        }),
                    });
                }
            }
            current_block.clear();
        }
    }

    let duration = start.elapsed();
    if duration.as_millis() > 50 {
        eprintln!(
            "git_log_stream_next: {} commits in {:?}",
            logs.len(),
            duration
        );
    }

    Ok(logs)
}

pub fn git_log(path: String, limit: Option<usize>) -> Result<Vec<GitLogEntry>, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let limit_str = limit.unwrap_or(10).to_string();
    let mut cmd = git_cmd()?;
    cmd.current_dir(&path).args(&[
        "log",
        "-n",
        &limit_str,
        "--format=%H%x00%an%x00%ae%x00%ct%x00%s%x00%D%x00%P",
    ]);

    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git log failed: {}", e)))?;

    if !output.status.success() {
        return Ok(Vec::new());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut logs = Vec::new();

    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }

        let parts: Vec<&str> = line.split('\x00').collect();
        if parts.len() < 7 {
            continue;
        }

        let hash = parts[0].trim().to_string();
        let message = parts[4].trim().to_string();

        logs.push(GitLogEntry {
            hash,
            author: String::new(),
            author_email: String::new(),
            date: String::new(),
            message,
            files_changed: 0,
            insertions: 0,
            deletions: 0,
            refs: Vec::new(),
            parent_count: 0,
            parents: Vec::new(),
            graph_node: None,
        });
    }

    Ok(logs)
}

pub fn git_commit_files(repo_path: String, hash: String) -> Result<Vec<GitFileParams>, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let obj = repo.revparse_single(&hash).map_err(|e| AppError::Git(e))?;
    let commit = obj
        .as_commit()
        .ok_or(AppError::Message("Object is not a commit".to_string()))?;
    let tree = commit.tree().map_err(|e| AppError::Git(e))?;

    let mut results = Vec::new();
    let parent_tree = if commit.parent_count() > 0 {
        let parent = commit.parent(0).map_err(|e| AppError::Git(e))?;
        Some(parent.tree().map_err(|e| AppError::Git(e))?)
    } else {
        None
    };

    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| AppError::Git(e))?;

    diff.foreach(
        &mut |delta, _| {
            let path = delta
                .new_file()
                .path()
                .unwrap_or(delta.old_file().path().unwrap_or(Path::new("")))
                .to_string_lossy()
                .to_string();
            let status = match delta.status() {
                git2::Delta::Added => "A",
                git2::Delta::Modified => "M",
                git2::Delta::Deleted => "D",
                git2::Delta::Renamed => "R",
                _ => "?",
            };
            results.push(GitFileParams {
                path,
                status: status.to_string(),
                staged: true, // Files in a commit are by definition "staged" in that context
            });
            true
        },
        None,
        None,
        None,
    )
    .map_err(|e| AppError::Git(e))?;

    Ok(results)
}

/// Patch text for a single commit (parent₀ → commit), for AI explain / review.
pub fn git_commit_patch(repo_path: String, hash: String) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let obj = repo.revparse_single(&hash).map_err(|e| AppError::Git(e))?;
    let commit = obj
        .as_commit()
        .ok_or(AppError::Message("Object is not a commit".to_string()))?;
    let tree = commit.tree().map_err(|e| AppError::Git(e))?;
    let parent_tree = if commit.parent_count() > 0 {
        let parent = commit.parent(0).map_err(|e| AppError::Git(e))?;
        Some(parent.tree().map_err(|e| AppError::Git(e))?)
    } else {
        None
    };

    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| AppError::Git(e))?;

    let mut output = String::new();
    diff.print(DiffFormat::Patch, |_delta, _hunk, line| {
        if let Ok(text) = str::from_utf8(line.content()) {
            output.push_str(text);
        }
        true
    })
    .map_err(|e| AppError::Git(e))?;
    Ok(output)
}

pub fn git_commit_message(repo_path: String, hash: String) -> Result<String, AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let obj = repo.revparse_single(&hash).map_err(|e| AppError::Git(e))?;
    let commit = obj
        .as_commit()
        .ok_or(AppError::Message("Object is not a commit".to_string()))?;
    Ok(commit.message().unwrap_or("").trim().to_string())
}

/// Full patch for `base...compare` (three-dot), for AI branch explain.
pub fn git_diff_range_patch(
    repo_path: String,
    base: String,
    compare: String,
) -> Result<String, AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let range = format!("{base}...{compare}");
    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(["diff", &range]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);

    let output = cmd
        .output()
        .map_err(|e| AppError::Message(format!("git diff failed: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Message(format!("git diff failed: {stderr}")));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn git_cherry_pick(repo_path: String, hash: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(&["cherry-pick", &hash]);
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

pub fn git_revert_commit(repo_path: String, hash: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path)
        .args(&["revert", "--no-edit", &hash]);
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

pub fn git_create_branch_from_commit(
    repo_path: String,
    branch_name: String,
    hash: String,
) -> Result<(), AppError> {
    let repo = Repository::open(&repo_path).map_err(|e| AppError::Git(e))?;
    let obj = repo.revparse_single(&hash).map_err(|e| AppError::Git(e))?;
    let commit = obj
        .as_commit()
        .ok_or(AppError::Message("Object is not a commit".to_string()))?;
    repo.branch(&branch_name, commit, false)
        .map_err(|e| AppError::Git(e))?;
    Ok(())
}

pub fn git_checkout_commit(repo_path: String, hash: String) -> Result<(), AppError> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;

    let mut cmd = git_cmd()?;
    cmd.current_dir(&repo_path).args(&["checkout", &hash]);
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

