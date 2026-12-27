use crate::app_state::{AppState, FileInfo, ProjectState};
use crate::core::error::AppError;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

use super::*;

#[cfg(windows)]
fn windows_gui_exe(launcher: &str, executable: &str, folder: &str) -> Option<PathBuf> {
    let install_dirs = std::env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("Programs"))
        .into_iter()
        .chain(std::env::var_os("ProgramFiles").map(PathBuf::from));
    for dir in install_dirs {
        let candidate = dir.join(folder).join(executable);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let output = Command::new("where.exe")
        .arg(launcher)
        .creation_flags(0x08000000)
        .output()
        .ok()?;
    String::from_utf8_lossy(&output.stdout).lines().find_map(|line| {
        let path = PathBuf::from(line.trim());
        path.ancestors()
            .skip(1)
            .take(3)
            .map(|dir| dir.join(executable))
            .find(|candidate| candidate.is_file())
    })
}

pub async fn open_in_app(app: String, path: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let key = app.to_lowercase();
        if key == "explorer" {
            #[cfg(target_os = "windows")]
            {
                let path = path.replace('/', "\\");
                let target = if std::path::Path::new(&path).is_file() {
                    format!("/select,{path}")
                } else {
                    path
                };
                Command::new("explorer").arg(target).spawn()?;
            }
            #[cfg(target_os = "macos")]
            {
                Command::new("open").arg(&path).spawn().map_err(|e| AppError::Io(e))?;
            }
            #[cfg(target_os = "linux")]
            {
                Command::new("xdg-open").arg(&path).spawn().map_err(|e| AppError::Io(e))?;
            }
            return Ok::<(), AppError>(());
        }

        let (launcher, label) = match key.as_str() {
            "cursor" => ("cursor", "Cursor"),
            "code" | "vscode" => ("code", "Visual Studio Code"),
            "zed" => ("zed", "Zed"),
            "devin" => ("devin-desktop", "Devin"),
            _ => return Err(AppError::Message("Unsupported Open in application.".into())),
        };

        #[cfg(target_os = "macos")]
        {
            let _ = launcher;
            Command::new("open").args(["-a", label, &path]).spawn()?;
            return Ok::<(), AppError>(());
        }

        #[cfg(windows)]
        {
            let (executable, folder) = match launcher {
                "cursor" => ("Cursor.exe", "cursor"),
                "code" => ("Code.exe", "Microsoft VS Code"),
                "zed" => ("Zed.exe", "Zed"),
                _ => ("Devin.exe", "Devin"),
            };
            let resolved = windows_gui_exe(launcher, executable, folder)
                .ok_or_else(|| AppError::Message(format!("Couldn't find {label}. Check that it is installed.")))?;
            Command::new(resolved).arg(&path).spawn()?;
            return Ok::<(), AppError>(());
        }

        #[cfg(not(any(target_os = "macos", windows)))]
        {
            Command::new(launcher)
                .arg(&path)
                .spawn()
                .map_err(|e| AppError::Message(format!("Couldn't open {label}: {e}")))?;
            Ok::<(), AppError>(())
        }
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))??;
    Ok(())
}

pub async fn save_file(app: tauri::AppHandle, path: String, content: String) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    match tokio::fs::write(&path, &content).await {
        Ok(_) => {
            let state_mutex = app.state::<AppState>();
            let project_path = {
                let state = state_mutex.0.lock()?;
                state.project_path.clone()
            };

            if let Some(project) = project_path {
                let _ = crate::commands::history::save_history_version(&project, &path, &content);
                crate::commands::stats::bump_event(&project, "user_file_saves");
            }

            let mut state = state_mutex.0.lock()?;
            if let Some(file) = state.open_files.iter_mut().find(|f| f.path == path) {
                file.is_dirty = false;
            }
            let _ = app.emit("project-state-update", &*state);
            Ok(())
        }
        Err(e) => Err(AppError::Io(e)),
    }
}

pub async fn save_file_bytes(app: tauri::AppHandle, path: String, bytes: Vec<u8>) -> Result<(), AppError> {
    crate::agent::security::paths::assert_ipc_path_allowed(&path)?;
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(AppError::Io)?;

    let state_mutex = app.state::<AppState>();
    let mut state = state_mutex.0.lock()?;
    if let Some(file) = state.open_files.iter_mut().find(|f| f.path == path) {
        file.is_dirty = false;
    }
    let _ = app.emit("project-state-update", &*state);
    Ok(())
}

pub async fn mark_file_dirty(app: tauri::AppHandle, path: String, dirty: bool) -> Result<(), AppError> {
    let state_mutex = app.state::<AppState>();
    let mut state = state_mutex.0.lock()?;
    if let Some(file) = state.open_files.iter_mut().find(|f| f.path == path) {
        if file.is_dirty != dirty {
            file.is_dirty = dirty;
            let _ = app.emit("project-state-update", &*state);
        }
    }
    Ok(())
}

pub(super) fn emit_state(app: &AppHandle, state: &ProjectState) {
    let _ = app.emit("project-state-update", state);
}

pub async fn set_project_path(
    app: AppHandle,
    state: State<'_, AppState>,
    _agent_state: State<'_, crate::agent::models::AgentState>,
    path: Option<String>,
) -> Result<(), AppError> {
    let normalize = |p: &str| -> String {
        let trimmed = p.trim().trim_end_matches(['/', '\\']);
        #[cfg(target_os = "windows")]
        {
            return trimmed.replace('/', "\\");
        }
        #[cfg(not(target_os = "windows"))]
        {
            return trimmed.replace('\\', "/");
        }
    };

    let path = path.map(|p| normalize(&p));

    let changed = {
        let mut state = state.0.lock()?;
        let current = state.project_path.as_deref().map(normalize);
        let next = path.clone();
        let same = match (&current, &next) {
            (Some(a), Some(b)) => {
                #[cfg(target_os = "windows")]
                {
                    a.eq_ignore_ascii_case(b)
                }
                #[cfg(not(target_os = "windows"))]
                {
                    a == b
                }
            }
            (None, None) => true,
            _ => false,
        };
        if !same {
            state.project_path = next;
            state.open_files.clear();
            state.active_file = None;
            true
        } else {
            // Keep canonical form even when "same"
            if state.project_path != path {
                state.project_path = path.clone();
            }
            false
        }
    };

    if changed {
        if let Some(index_state) = app.try_state::<crate::agent::index::IndexState>() {
            index_state.drop_for_project_switch();
        }
    }

    if let Some(p) = path.as_ref() {
        start_watcher(app.clone(), p);
        if changed {
            if let Some(index_state) =
                app.try_state::<crate::agent::index::IndexState>()
            {
                if index_state.should_background_index(p) {
                    let _ = index_state.spawn_background_index(app.clone(), p.clone());
                }
            }
        }
    } else if changed {
        let mut watcher_guard = FILE_WATCHER.get_or_init(|| Mutex::new(None)).lock().unwrap();
        *watcher_guard = None;
    }

    clear_cache();
    let state = state.0.lock()?;
    emit_state(&app, &state);
    Ok(())
}

pub async fn open_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> Result<(), AppError> {
    // Virtual editor tabs (settings / subagent / design preview) are not real files.
    let is_virtual = path.starts_with("shape://");
    if !is_virtual {
        // Refuse to open missing paths as tabs (avoids broken "file not found" panes).
        let meta = std::fs::metadata(&path).map_err(|_| {
            AppError::Message(format!("File not found: {}", path))
        })?;
        if !meta.is_file() {
            return Err(AppError::Message(format!("Not a file: {}", path)));
        }
    }

    let mut state = state.0.lock()?;
    
    let mut normalized_request = path.replace("\\", "/");
    #[cfg(target_os = "windows")]
    { normalized_request = normalized_request.to_lowercase(); }

    let mut existing_path = None;
    for f in &state.open_files {
        let mut f_normalized = f.path.replace("\\", "/");
        #[cfg(target_os = "windows")]
        { f_normalized = f_normalized.to_lowercase(); }
        
        if f_normalized == normalized_request {
            existing_path = Some(f.path.clone());
            break;
        }
    }

    let was_new = existing_path.is_none();
    let project_for_stats = state.project_path.clone();
    let final_path = if let Some(p) = existing_path {
        p
    } else {
        state.open_files.push(FileInfo {
            path: path.clone(),
            name,
            is_dirty: false,
            is_pinned: false,
            kind: crate::app_state::FileKind::Text,
            diff_metadata: None,
        });
        path
    };

    state.active_file = Some(final_path);
    emit_state(&app, &state);
    if was_new {
        if let Some(project) = project_for_stats {
            crate::commands::stats::bump_event(&project, "user_files_opened");
        }
    }
    Ok(())
}

pub async fn close_file(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    if let Some(pos) = state.open_files.iter().position(|f| f.path == path) {
        state.open_files.remove(pos);
    }

    if state.active_file.as_ref() == Some(&path) {
        state.active_file = state.open_files.last().map(|f| f.path.clone());
    }
    emit_state(&app, &state);
    Ok(())
}

pub async fn close_all_files(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    state.open_files.clear();
    state.active_file = None;
    emit_state(&app, &state);
    Ok(())
}

pub async fn set_active_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    state.active_file = Some(path);
    emit_state(&app, &state);
    Ok(())
}

pub async fn reorder_files(
    app: AppHandle,
    state: State<'_, AppState>,
    files: Vec<FileInfo>,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    state.open_files = files;
    emit_state(&app, &state);
    Ok(())
}

pub async fn get_rust_deps(project_path: String) -> Result<Vec<(String, String)>, AppError> {
    tokio::task::spawn_blocking(move || {
        let cargo_path = format!("{}/Cargo.toml", project_path);
        if !std::path::Path::new(&cargo_path).exists() {
            return Ok(vec![]);
        }
        let content = fs::read_to_string(cargo_path).map_err(|e| AppError::Io(e))?;

        let mut deps = Vec::new();
        let mut in_deps = false;
        for line in content.lines() {
            let line = line.trim();
            if line == "[dependencies]" {
                in_deps = true;
                continue;
            }
            if line.starts_with('[') {
                in_deps = false;
            }
            if in_deps && !line.is_empty() {
                if let Some((name, version)) = line.split_once('=') {
                    deps.push((
                        name.trim().to_string(),
                        version.trim().trim_matches('"').to_string(),
                    ));
                }
            }
        }
        Ok(deps)
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))?
}

pub async fn get_project_state(state: State<'_, AppState>) -> Result<ProjectState, AppError> {
    let state = state.0.lock()?;
    // complex types need Clone or to be recreated
    Ok(ProjectState {
        project_path: state.project_path.clone(),
        open_files: state.open_files.clone(),
        active_file: state.active_file.clone(),
        diagnostics: state.diagnostics.clone(),
        color_history: state.color_history.clone(),
    })
}

pub async fn set_diagnostics(
    state: State<'_, AppState>,
    path: String,
    diagnostics: Vec<crate::app_state::Diagnostic>,
) -> Result<(), AppError> {
    let mut state = state.0.lock()?;
    state.diagnostics.insert(path, diagnostics);
    Ok(())
}
