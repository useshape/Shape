use crate::app_state::{AppState, FileInfo, ProjectState};
use crate::core::error::AppError;
use fsindex::{Config, FileIndexer};
use fst::{automaton::Automaton, automaton::Str, IntoStreamer, Set, Streamer};
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config as MatcherConfig, Matcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(any(target_os = "windows", target_os = "macos"))]
use notify::{Event, RecursiveMode as NotifyRecursiveMode, Watcher};

use super::*;

pub async fn ls_dir(path: String) -> Result<Vec<FileEntry>, AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    let path_clone = path.clone();
    tokio::task::spawn_blocking(move || {
        let entries = fs::read_dir(&path_clone).map_err(|e| AppError::Io(e))?;
        let mut result = Vec::with_capacity(128);

        for entry in entries {
            if let Ok(entry) = entry {
                let file_type = entry.file_type().ok();
                let is_dir = file_type.map(|ft| ft.is_dir()).unwrap_or(false);
                let path_buf = entry.path();

                result.push(FileEntry {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: path_buf.to_string_lossy().into_owned(),
                    is_dir,
                });
            }
        }

        sort_entries(&mut result);
        Ok::<Vec<FileEntry>, AppError>(result)
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))?
}

/// Absolute path of the signed-in user's home directory. Used to resolve
/// user-level skill folders (`~/.claude/skills`, `~/.agents/skills`).
pub fn home_dir() -> Option<String> {
    dirs::home_dir().map(|path| path.to_string_lossy().into_owned())
}

pub(super) fn resolve_allowed_target(path: &str) -> Result<PathBuf, AppError> {
    crate::agent::security::paths::canonicalize_ipc_path(path)
}

/// Read a text file for the IDE. Paths are checked before and after resolving
/// symlinks, so a link cannot smuggle in a credential file.
pub async fn read_file(path: String) -> Result<String, AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    let resolved = resolve_allowed_target(&path)?;
    let bytes = tokio::fs::read(&resolved).await.map_err(AppError::Io)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Read a skill file only when its canonical path stays inside `root`.
/// A symlink such as `.agents/notes.md` → `~/Documents/notes.txt` is rejected.
pub async fn read_file_within(path: String, root: String) -> Result<String, AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    crate::agent::security::paths::assert_ipc_path_allowed(&root)?;
    let resolved_root = resolve_allowed_target(&root)?;
    let resolved = resolve_allowed_target(&path)?;
    crate::agent::security::paths::assert_resolved_within(&resolved, &resolved_root)?;
    let bytes = tokio::fs::read(&resolved).await.map_err(AppError::Io)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Confirm a directory's canonical path stays inside `root`. Used to drop a
/// project skill folder that is a symlink out of the project.
pub fn ensure_path_within(path: String, root: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    crate::agent::security::paths::assert_ipc_path_allowed(&root)?;
    let resolved_root = resolve_allowed_target(&root)?;
    let resolved = resolve_allowed_target(&path)?;
    crate::agent::security::paths::assert_resolved_within(&resolved, &resolved_root)
}

/// Read raw bytes for the IDE (images, previews) under the same path policy.
pub async fn read_file_bytes(path: String) -> Result<Vec<u8>, AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    let resolved = resolve_allowed_target(&path)?;
    tokio::fs::read(&resolved).await.map_err(AppError::Io)
}

pub async fn create_file(path: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    tokio::fs::write(&path, "").await.map_err(|e| AppError::Io(e))?;
    clear_cache();
    Ok(())
}

pub async fn create_dir(path: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    tokio::fs::create_dir_all(&path).await.map_err(|e| AppError::Io(e))?;
    clear_cache();
    Ok(())
}

pub async fn delete_path(path: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        if p.is_dir() {
            fs::remove_dir_all(&p).map_err(|e| AppError::Io(e))?;
        } else {
            fs::remove_file(&p).map_err(|e| AppError::Io(e))?;
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))??;
    clear_cache();
    Ok(())
}

pub async fn trash_path(path: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    let for_trash = path.clone();
    let trash_err = tokio::task::spawn_blocking(move || {
        trash::delete(&for_trash).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))?;

    if trash_err.is_ok() {
        clear_cache();
        return Ok(());
    }

    // Recycle Bin on Windows often rejects large folders (node_modules) or locked dirs.
    let p = PathBuf::from(&path);
    if p.is_dir() {
        delete_path(path).await?;
        return Ok(());
    }

    Err(AppError::Message(format!(
        "Couldn't move to Recycle Bin: {}",
        trash_err.err().unwrap_or_else(|| "unknown error".into())
    )))
}

pub async fn rename_path(
    app: AppHandle,
    state: State<'_, AppState>,
    old_path: String,
    new_path: String,
) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&old_path)?;
    crate::agent::security::paths::assert_ipc_path_allowed(&new_path)?;
    tokio::fs::rename(&old_path, &new_path).await.map_err(|e| AppError::Io(e))?;
    
    let mut state = state.0.lock()?;
    let old_p = PathBuf::from(&old_path);
    let new_p = PathBuf::from(&new_path);
    let mut updated = false;

    for file in state.open_files.iter_mut() {
        if file.path == old_path {
            file.path = new_path.clone();
            file.name = new_p.file_name().unwrap_or_default().to_string_lossy().to_string();
            updated = true;
        } else {
            let file_path = PathBuf::from(&file.path);
            if file_path.starts_with(&old_p) {
                if let Ok(rel) = file_path.strip_prefix(&old_p) {
                    file.path = new_p.join(rel).to_string_lossy().to_string();
                    updated = true;
                }
            }
        }
    }

    if let Some(active) = state.active_file.as_mut() {
        if *active == old_path {
            *active = new_path.clone();
            updated = true;
        } else {
            let active_path = PathBuf::from(&active);
            if active_path.starts_with(&old_p) {
                if let Ok(rel) = active_path.strip_prefix(&old_p) {
                    *active = new_p.join(rel).to_string_lossy().to_string();
                    updated = true;
                }
            }
        }
    }

    if updated {
        let _ = app.emit("project-state-update", &*state);
    }

    clear_cache();
    Ok(())
}

pub async fn pin_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    pinned: bool,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    if let Some(file) = state.open_files.iter_mut().find(|f| f.path == path) {
        file.is_pinned = pinned;
        
        // Re-order: pinned files first
        state.open_files.sort_by(|a, b| {
            if a.is_pinned == b.is_pinned {
                std::cmp::Ordering::Equal
            } else if a.is_pinned {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        
        let _ = app.emit("project-state-update", &*state);
    }
    Ok(())
}

pub async fn close_to_right(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    if let Some(pos) = state.open_files.iter().position(|f| f.path == path) {
        state.open_files.truncate(pos + 1);
        if let Some(active) = &state.active_file {
             if !state.open_files.iter().any(|f| &f.path == active) {
                 state.active_file = state.open_files.last().map(|f| f.path.clone());
             }
        }
        let _ = app.emit("project-state-update", &*state);
    }
    Ok(())
}

pub async fn close_saved(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    state.open_files.retain(|f| f.is_dirty);
    if let Some(active) = &state.active_file {
         if !state.open_files.iter().any(|f| &f.path == active) {
             state.active_file = state.open_files.last().map(|f| f.path.clone());
         }
    }
    let _ = app.emit("project-state-update", &*state);
    Ok(())
}

pub async fn copy_path(old_path: String, new_path: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&old_path)?;
    crate::agent::security::paths::assert_ipc_path_allowed(&new_path)?;
    let old_p = PathBuf::from(old_path);
    let new_p = PathBuf::from(new_path);
    tokio::task::spawn_blocking(move || {
        if old_p.is_dir() {
            let mut stack = vec![old_p.clone()];
            while let Some(current) = stack.pop() {
                let current_new = new_p.join(current.strip_prefix(&old_p).unwrap());
                if !current_new.exists() {
                    fs::create_dir_all(&current_new).map_err(|e| AppError::Io(e))?;
                }
                for entry in fs::read_dir(current).map_err(|e| AppError::Io(e))? {
                    let entry = entry.map_err(|e| AppError::Io(e))?;
                    let path = entry.path();
                    if path.is_dir() {
                        stack.push(path);
                    } else {
                        let target = current_new.join(entry.file_name());
                        fs::copy(&path, target).map_err(|e| AppError::Io(e))?;
                    }
                }
            }
        } else {
            fs::copy(&old_p, &new_p).map_err(|e| AppError::Io(e))?;
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))??;
    clear_cache();
    Ok(())
}

pub async fn reveal_path(path: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            Command::new("explorer")
                .arg(format!("/select,{}", path.replace("/", "\\")))
                .spawn()
                .map_err(|e| AppError::Io(e))?;
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .arg("-R")
                .arg(&path)
                .spawn()
                .map_err(|e| AppError::Io(e))?;
        }
        #[cfg(target_os = "linux")]
        {
            let parent = Path::new(&path).parent().unwrap_or(Path::new("/"));
            Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| AppError::Io(e))?;
        }
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))??;
    Ok(())
}
