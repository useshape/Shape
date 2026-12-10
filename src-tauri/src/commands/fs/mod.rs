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


mod paths;
mod project;
mod search;

pub use paths::{ls_dir, home_dir, read_file, read_file_within, ensure_path_within, read_file_bytes, create_file, create_dir, delete_path, trash_path, rename_path, pin_file, close_to_right, close_saved, copy_path, reveal_path};
use paths::{resolve_allowed_target};

use project::{windows_gui_exe, emit_state};
pub use project::{open_in_app, save_file, save_file_bytes, mark_file_dirty, set_project_path, open_file, close_file, close_all_files, set_active_file, reorder_files, get_rust_deps, get_project_state, set_diagnostics};

pub use search::{search_project_files, search_content, replace_content, close_active_file_helper, close_all_files_helper};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WatchMode {
    NonRecursive,
    Recursive,
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn notify_mode(mode: WatchMode) -> NotifyRecursiveMode {
    match mode {
        WatchMode::NonRecursive => NotifyRecursiveMode::NonRecursive,
        WatchMode::Recursive => NotifyRecursiveMode::Recursive,
    }
}

#[derive(Clone, Serialize)]
pub struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
pub struct SearchResult {
    name: String,
    path: String,
    relative_path: String,
    score: i64,
}

#[derive(serde::Deserialize)]
pub struct SearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub is_regex: bool,
    pub include_pattern: Option<String>,
    pub exclude_pattern: Option<String>,
    pub respect_gitignore: bool,
    pub include_hidden: bool,
    pub follow_symlinks: bool,
    pub exclude_tests: bool,
    pub exclude_docs: bool,
    pub exclude_build: bool,
    pub exclude_assets: bool,
    pub only_source: bool,
}

#[derive(Serialize)]
pub struct ContentSearchResult {
    pub path: String,
    pub relative_path: String,
    pub matches: Vec<ContentMatch>,
}

#[derive(Serialize, Clone, serde::Deserialize)]
pub struct ContentMatch {
    pub line_number: usize,
    pub line_text: String,
    pub column_start: usize,
    pub column_end: usize,
}

#[derive(Serialize)]
pub struct ReplaceResult {
    pub files_modified: usize,
    pub replacements_count: usize,
    pub errors: Vec<String>,
}

fn line_starts(content: &str) -> Vec<usize> {
    let mut starts = vec![0];
    for (i, c) in content.char_indices() {
        if c == '\n' {
            starts.push(i + c.len_utf8());
        }
    }
    starts
}

fn apply_replacements_to_content(
    content: &str,
    matches: &[ContentMatch],
    replacement: &str,
) -> (String, usize) {
    if matches.is_empty() {
        return (content.to_string(), 0);
    }

    let line_starts = line_starts(content);
    let mut ranges: Vec<(usize, usize)> = matches
        .iter()
        .map(|m| {
            let line_idx = m.line_number.saturating_sub(1);
            let line_start = line_starts.get(line_idx).copied().unwrap_or(0);
            (line_start + m.column_start, line_start + m.column_end)
        })
        .collect();

    ranges.sort_by(|a, b| b.0.cmp(&a.0));

    let mut result = content.to_string();
    let mut count = 0;
    for (start, end) in ranges {
        if start <= result.len() && end <= result.len() && start <= end {
            result.replace_range(start..end, replacement);
            count += 1;
        }
    }
    (result, count)
}

struct FsCache {
    root: String,
    file_rel_to_abs: HashMap<String, String>,
    file_rel_paths: Vec<String>,
}

static FS_CACHE: OnceLock<Mutex<Option<FsCache>>> = OnceLock::new();

fn fs_cache() -> &'static Mutex<Option<FsCache>> {
    FS_CACHE.get_or_init(|| Mutex::new(None))
}

fn normalize_rel(path: &Path) -> String {
    let raw = path.to_string_lossy().into_owned();
    raw.replace('\\', "/")
}

fn sort_entries(entries: &mut Vec<FileEntry>) {
    entries.sort_unstable_by(|a, b| {
        if a.is_dir != b.is_dir {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        }
    });
}

fn build_fs_cache(root: &str) -> Result<FsCache, AppError> {
    let root_path = PathBuf::from(root);
    if !root_path.exists() {
        return Err(AppError::Message("Project path does not exist".to_string()));
    }

    let config = Config::builder()
        .respect_gitignore(true)
        .include_hidden(false)
        .read_contents(false)
        .parallel(true)
        .build();

    let indexer = FileIndexer::with_config(&root_path, config);
    let mut file_rel_to_abs: HashMap<String, String> = HashMap::new();
    let mut file_rel_paths: Vec<String> = Vec::new();

    for indexed in indexer.files_result().flatten() {
        let abs = indexed.path;
        if !abs.is_file() {
            continue;
        }

        let rel = match abs.strip_prefix(&root_path) {
            Ok(r) => r.to_path_buf(),
            Err(_) => continue,
        };

        let rel_norm = normalize_rel(&rel);
        let abs_norm = abs.to_string_lossy().into_owned();
        file_rel_to_abs.insert(rel_norm.clone(), abs_norm.clone());
        file_rel_paths.push(rel_norm);
    }

    Ok(FsCache {
        root: root.to_string(),
        file_rel_to_abs,
        file_rel_paths,
    })
}

fn ensure_cache(root: &str) -> Result<(), AppError> {
    let cache_mutex = fs_cache();
    let mut guard = cache_mutex.lock()?;
    let needs_rebuild = guard.as_ref().map(|c| c.root != root).unwrap_or(true);
    if needs_rebuild {
        *guard = Some(build_fs_cache(root)?);
    }
    Ok(())
}

fn clear_cache() {
    if let Ok(mut guard) = fs_cache().lock() {
        *guard = None;
    }
}

fn is_ignored_path(path: &Path) -> bool {
    if let Some(ext) = path.extension() {
        if ext == "tsbuildinfo" {
            return true;
        }
    }
    path.components().any(|component| {
        if let std::path::Component::Normal(p) = component {
            let s = p.to_string_lossy();
            s == ".git"
                || s == "node_modules"
                || s == ".next"
                || s == "target"
                || s == "dist"
                || s == "build"
                || s == "out"
                ||             s == ".shape"
                || s == ".idea"
                || s == ".vscode"
                || s == ".turbo"
                || s == ".cache"
                || s == "coverage"
                || s == "venv"
                || s == ".venv"
                || s == "__pycache__"
                || s == "out"
        } else {
            false
        }
    })
}

/// One recursive `ReadDirectoryChangesW` handle per top-level source folder.
/// Walking every subdirectory and attaching a non-recursive watch to each is
/// what blows RAM on Windows (~16 KiB buffer + kernel state per directory).
const MAX_RECURSIVE_WATCH_ROOTS: usize = 64;

enum WatchCmd {
    Add(PathBuf),
    Stop,
}

pub(crate) fn collect_watch_roots(project_root: &Path) -> Vec<(PathBuf, WatchMode)> {
    let mut out = vec![(project_root.to_path_buf(), WatchMode::NonRecursive)];
    let Ok(entries) = fs::read_dir(project_root) else {
        return out;
    };
    let mut recursive = 0usize;
    for entry in entries.flatten() {
        if recursive >= MAX_RECURSIVE_WATCH_ROOTS {
            break;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() && !is_ignored_path(&path) {
            out.push((path, WatchMode::Recursive));
            recursive += 1;
        }
    }
    out
}

pub(crate) fn should_watch_created_dir(
    project_root: &Path,
    created: &Path,
    recursive_roots: usize,
) -> bool {
    if recursive_roots >= MAX_RECURSIVE_WATCH_ROOTS {
        return false;
    }
    if is_ignored_path(created) {
        return false;
    }
    created.parent() == Some(project_root)
}

struct WatchSession {
    tx: std::sync::mpsc::Sender<WatchCmd>,
}

impl Drop for WatchSession {
    fn drop(&mut self) {
        let _ = self.tx.send(WatchCmd::Stop);
    }
}

static FILE_WATCHER: OnceLock<Mutex<Option<WatchSession>>> = OnceLock::new();

fn start_watcher(app: AppHandle, path: &str) {
    let mut watcher_guard = FILE_WATCHER.get_or_init(|| Mutex::new(None)).lock().unwrap();
    *watcher_guard = None;

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (app, path);
        return;
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
    let app_clone = app.clone();
    let pending_paths: std::sync::Arc<std::sync::Mutex<HashSet<String>>> =
        std::sync::Arc::new(std::sync::Mutex::new(HashSet::new()));
    let pending_for_emit = pending_paths.clone();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let wake_queued = std::sync::Arc::new(AtomicBool::new(false));
    let wake_for_flush = wake_queued.clone();

    tokio::spawn(async move {
        let mut delay: Option<std::pin::Pin<Box<tokio::time::Sleep>>> = None;
        loop {
            tokio::select! {
                res = rx.recv() => {
                    if res.is_none() {
                        break;
                    }
                    delay = Some(Box::pin(tokio::time::sleep(std::time::Duration::from_millis(250))));
                }
                _ = async {
                    if let Some(ref mut d) = delay {
                        d.as_mut().await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {
                    delay = None;
                    wake_for_flush.store(false, Ordering::Relaxed);
                    let count = pending_for_emit
                        .lock()
                        .map(|mut set| {
                            let n = set.len();
                            set.clear();
                            n
                        })
                        .unwrap_or(0);
                    if count > 0 {
                        let _ = app_clone.emit("shape-files-changed", count);
                    }
                }
            }
        }
    });

    let (cmd_tx, cmd_rx) = std::sync::mpsc::channel::<WatchCmd>();
    let tx_clone = tx.clone();
    let cmd_for_events = cmd_tx.clone();
    let pending_for_watch = pending_paths.clone();
    let root = PathBuf::from(path);
    let wake_for_watch = wake_queued.clone();

    std::thread::Builder::new()
        .name("shape-fs-watch".into())
        .spawn(move || {
            let mut watcher = match notify::recommended_watcher(
                move |res: Result<Event, notify::Error>| {
                    let Ok(event) = res else {
                        return;
                    };
                    let mut any_interesting = false;
                    if let Ok(mut set) = pending_for_watch.lock() {
                        for p in &event.paths {
                            if is_ignored_path(p) {
                                continue;
                            }
                            set.insert(p.to_string_lossy().into_owned());
                            any_interesting = true;
                            if event.kind.is_create() && p.is_dir() {
                                let _ = cmd_for_events.send(WatchCmd::Add(p.to_path_buf()));
                            }
                        }
                        crate::core::ram_debug::note_watch_event(set.len());
                    }
                    if any_interesting
                        && wake_for_watch
                            .compare_exchange(false, true, Ordering::Relaxed, Ordering::Relaxed)
                            .is_ok()
                    {
                        let _ = tx_clone.send(());
                    }
                },
            ) {
                Ok(watcher) => watcher,
                Err(_) => return,
            };

            let roots = collect_watch_roots(&root);
            let mut recursive_roots = roots
                .iter()
                .filter(|(_, mode)| *mode == WatchMode::Recursive)
                .count();
            crate::core::ram_debug::note_watch_dirs(roots.len());
            for (dir, mode) in roots {
                let _ = watcher.watch(&dir, notify_mode(mode));
            }

            while let Ok(cmd) = cmd_rx.recv() {
                match cmd {
                    WatchCmd::Stop => break,
                    WatchCmd::Add(path) => {
                        if !should_watch_created_dir(&root, &path, recursive_roots) {
                            continue;
                        }
                        if watcher.watch(&path, NotifyRecursiveMode::Recursive).is_ok() {
                            recursive_roots += 1;
                            crate::core::ram_debug::note_watch_dirs(recursive_roots + 1);
                        }
                    }
                }
            }
        })
        .ok();

    *watcher_guard = Some(WatchSession { tx: cmd_tx });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::paths::{resolve_allowed_target};
    use super::project::{windows_gui_exe, emit_state};

    #[test]
    fn watch_roots_skip_dependency_trees() {
        let root = std::env::temp_dir().join(format!("shape-watch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("src").join("deep").join("nested")).unwrap();
        fs::create_dir_all(root.join("app")).unwrap();
        fs::create_dir_all(root.join("node_modules").join("leftpad")).unwrap();
        fs::create_dir_all(root.join("src-tauri").join("target").join("debug")).unwrap();
        fs::create_dir_all(root.join(".next").join("server")).unwrap();
        fs::create_dir_all(root.join("out").join("static")).unwrap();

        let roots = collect_watch_roots(&root);
        let rel: Vec<String> = roots
            .iter()
            .map(|(p, _)| {
                p.strip_prefix(&root)
                    .unwrap_or(p)
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();

        assert!(rel.iter().any(|n| n.is_empty() || *n == "."));
        assert!(rel.iter().any(|n| n == "src"));
        assert!(rel.iter().any(|n| n == "app"));
        assert!(rel.iter().all(|n| *n != "node_modules" && !n.contains("node_modules")));
        assert!(rel.iter().all(|n| *n != ".next" && *n != "out"));
        assert!(
            roots.len() <= 8,
            "too many watch roots for a small tree: {} {:?}",
            roots.len(),
            rel
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn watch_roots_stay_bounded_when_dependency_tree_is_huge() {
        let root = std::env::temp_dir().join(format!("shape-watch-huge-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("src")).unwrap();
        for i in 0..400 {
            fs::create_dir_all(root.join("node_modules").join(format!("pkg{i}")).join("dist")).unwrap();
        }
        let roots = collect_watch_roots(&root);
        assert!(
            roots.len() <= 4,
            "expected a handful of recursive roots, got {}",
            roots.len()
        );
        assert!(roots.iter().all(|(p, _)| !is_ignored_path(p) || p == &root));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn created_dirs_do_not_add_watches_under_existing_roots() {
        let root = PathBuf::from("C:/proj");
        assert!(should_watch_created_dir(&root, &root.join("vendor"), 0));
        assert!(!should_watch_created_dir(
            &root,
            &root.join("src").join("components"),
            0
        ));
        assert!(!should_watch_created_dir(&root, &root.join("node_modules"), 0));
        assert!(!should_watch_created_dir(&root, &root.join("vendor"), MAX_RECURSIVE_WATCH_ROOTS));
    }
}
