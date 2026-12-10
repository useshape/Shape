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

pub async fn search_project_files(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchResult>, AppError> {
    let project_root = {
        let state_guard = state.0.lock()?;
        state_guard
            .project_path
            .as_ref()
            .ok_or_else(|| AppError::Message("No project is open".to_string()))?
            .clone()
    };

    tokio::task::spawn_blocking(move || {
        ensure_cache(&project_root)?;

        let cache_guard = fs_cache().lock()?;
        let cache = cache_guard
            .as_ref()
            .ok_or_else(|| AppError::Message("Index cache unavailable".to_string()))?;

        let max_results = limit.unwrap_or(100).clamp(1, 500);
        let query_trimmed = query.trim();

        if query_trimmed.is_empty() {
            let mut initial = Vec::with_capacity(max_results);
            for rel in cache.file_rel_paths.iter().take(max_results) {
                if let Some(abs) = cache.file_rel_to_abs.get(rel) {
                    initial.push(SearchResult {
                        name: rel.rsplit('/').next().unwrap_or(rel).to_string(),
                        path: abs.clone(),
                        relative_path: rel.clone(),
                        score: 0,
                    });
                }
            }
            return Ok(initial);
        }

        let mut rg_hits: HashSet<String> = HashSet::new();
        let mut rg_cmd = Command::new("rg");
        rg_cmd.current_dir(&project_root)
            .arg("--files-with-matches")
            .arg("--max-count")
            .arg("1")
            .arg("--fixed-strings")
            .arg("--ignore-case")
            .arg("--glob")
            .arg("!.git")
            .arg("--glob")
            .arg("!node_modules")
            .arg("--")
            .arg(query_trimmed)
            .arg(".");
            
        #[cfg(windows)]
        rg_cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            
        let rg_out = rg_cmd.output();

        if let Ok(out) = rg_out {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    let normalized = line.trim_start_matches("./").replace('\\', "/");
                    if !normalized.is_empty() {
                        rg_hits.insert(normalized);
                    }
                }
            }
        }

        let mut lower_paths: Vec<String> = cache
            .file_rel_paths
            .iter()
            .map(|p| p.to_lowercase())
            .collect();
        lower_paths.sort_unstable();
        lower_paths.dedup();

        let query_lower = query_trimmed.to_lowercase();
        let prefix = query_lower
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .chars()
            .take(3)
            .collect::<String>();

        let narrowed: HashSet<String> = if !prefix.is_empty() {
            if let Ok(set) = Set::from_iter(lower_paths.iter()) {
                let automaton = Str::new(&prefix).starts_with();
                let mut stream = set.search(automaton).into_stream();
                let mut out = HashSet::new();
                while let Some(bytes) = stream.next() {
                    if let Ok(s) = String::from_utf8(bytes.to_vec()) {
                        out.insert(s);
                    }
                }
                out
            } else {
                HashSet::new()
            }
        } else {
            HashSet::new()
        };

        let candidate_rel: Vec<String> = if narrowed.is_empty() {
            cache.file_rel_paths.clone()
        } else {
            cache
                .file_rel_paths
                .iter()
                .filter(|rel| narrowed.contains(&rel.to_lowercase()))
                .cloned()
                .collect()
        };

        let candidate_refs: Vec<&str> = candidate_rel.iter().map(String::as_str).collect();
        let mut matcher = Matcher::new(MatcherConfig::DEFAULT.match_paths());
        let mut fuzzy = Pattern::parse(query_trimmed, CaseMatching::Ignore, Normalization::Smart)
            .match_list(candidate_refs, &mut matcher);

        fuzzy.sort_unstable_by(|a, b| b.1.cmp(&a.1));

        let mut results = Vec::with_capacity(max_results);
        for (relative_path, fuzzy_score) in fuzzy.into_iter().take(max_results * 3) {
            if let Some(abs) = cache.file_rel_to_abs.get(relative_path) {
                let basename = relative_path.rsplit('/').next().unwrap_or(relative_path);
                let rg_bonus = if rg_hits.contains(relative_path) {
                    1_000_i64
                } else {
                    0_i64
                };
                results.push(SearchResult {
                    name: basename.to_string(),
                    path: abs.clone(),
                    relative_path: relative_path.to_string(),
                    score: i64::from(fuzzy_score) + rg_bonus,
                });
            }

            if results.len() >= max_results {
                break;
            }
        }

        results.sort_unstable_by(|a, b| b.score.cmp(&a.score));
        Ok(results)
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))?
}

pub async fn search_content(
    state: State<'_, AppState>,
    query: String,
    options: SearchOptions,
) -> Result<Vec<ContentSearchResult>, AppError> {
    let project_root = {
        let state_guard = state.0.lock()?;
        state_guard
            .project_path
            .as_ref()
            .ok_or_else(|| AppError::Message("No project is open".to_string()))?
            .clone()
    };

    if query.trim().is_empty() {
        return Ok(Vec::new());
    }

    tokio::task::spawn_blocking(move || {
        ensure_cache(&project_root)?;
        
        let mut args = vec![
            "--json".to_string(),
            "--column".to_string(),
            "--max-columns".to_string(),
            "500".to_string(),
            "--max-columns-preview".to_string(),
        ];

        if !options.case_sensitive {
            args.push("--ignore-case".to_string());
        }
        if options.whole_word {
            args.push("--word-regexp".to_string());
        }
        if !options.is_regex {
            args.push("--fixed-strings".to_string());
        }
        if !options.respect_gitignore {
            args.push("--no-ignore".to_string());
        }
        if options.include_hidden {
            args.push("--hidden".to_string());
        }
        if options.follow_symlinks {
            args.push("--follow".to_string());
        }

        if let Some(include) = &options.include_pattern {
            if !include.trim().is_empty() {
                for pattern in include.split(',') {
                    let trimmed = pattern.trim();
                    if !trimmed.is_empty() {
                        args.push("--glob".to_string());
                        args.push(trimmed.to_string());
                    }
                }
            }
        }
        if let Some(exclude) = &options.exclude_pattern {
            if !exclude.trim().is_empty() {
                for pattern in exclude.split(',') {
                    let trimmed = pattern.trim();
                    if !trimmed.is_empty() {
                        args.push("--glob".to_string());
                        args.push(format!("!{}", trimmed));
                    }
                }
            }
        } else if options.respect_gitignore {
            // Default excludes only if we are respecting ignore rules and no specific excludes provided
            args.push("--glob".to_string());
            args.push("!.git/*".to_string());
            args.push("--glob".to_string());
            args.push("!node_modules/*".to_string());
        }
        
        // --- Added the 5 general filters ---
        let mut exclusions = Vec::new();
        if options.exclude_tests {
            exclusions.extend(vec!["*test*", "*spec*", "tests/", "__tests__/", "test/"]);
        }
        if options.exclude_docs {
            exclusions.extend(vec!["*docs*", "*.md", "*.txt", "docs/", "doc/"]);
        }
        if options.exclude_build {
            exclusions.extend(vec!["build/", "dist/", "target/", "out/", ".next/", "node_modules/"]);
        }
        if options.exclude_assets {
            exclusions.extend(vec!["*.png", "*.jpg", "*.jpeg", "*.gif", "*.svg", "*.ico", "*.webp", "*.avif", "*.woff", "*.woff2", "*.ttf", "*.eot", "*.mp4", "*.webm", "*.mp3", "*.wav"]);
        }
        if options.only_source {
            exclusions.extend(vec!["*.json", "*.yaml", "*.yml", "*.toml", "*.xml", "*.csv", "*.lock", "*lock.json"]);
        }
        
        for excl in &exclusions {
            args.push("--glob".to_string());
            args.push(format!("!{}", excl));
        }

        if !options.respect_gitignore {
            args.push("--glob".to_string());
            args.push("!node_modules/*".to_string());
        }

        args.push("-m".to_string());
        args.push("50".to_string());
        args.push("--".to_string());
        args.push(query.clone());
        args.push(".".to_string());

        let mut rg_cmd = Command::new("rg");
        rg_cmd.current_dir(&project_root)
            .args(&args);
            
        #[cfg(windows)]
        rg_cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            
        let output = match rg_cmd.output() {
            Ok(out) => out,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // FALLBACK TO GIT GREP
                let mut git_cmd = crate::core::git_bin::git_command().map_err(|e| {
                    std::io::Error::new(std::io::ErrorKind::NotFound, e.to_string())
                })?;
                git_cmd.current_dir(&project_root)
                    .arg("grep")
                    .arg("-I") // ignore binaries
                    .arg("-n")
                    .arg("--column");
                
                if !options.case_sensitive {
                    git_cmd.arg("-i");
                }
                if options.whole_word {
                    git_cmd.arg("-w");
                }
                git_cmd.arg("-e").arg(&query);

                git_cmd.arg("--");

                if let Some(include) = &options.include_pattern {
                    if !include.trim().is_empty() {
                        for pattern in include.split(',') {
                            let trimmed = pattern.trim();
                            if !trimmed.is_empty() {
                                git_cmd.arg(trimmed);
                            }
                        }
                    }
                }

                // For git grep, path exclusion uses `:^pattern`
                for excl in &exclusions {
                    git_cmd.arg(format!(":^{}", excl));
                }

                #[cfg(windows)]
                git_cmd.creation_flags(0x08000000);

                let git_out = git_cmd.output().map_err(|err| {
                    AppError::Message(format!("ripgrep not installed, and git grep failed: {}", err))
                })?;

                if !git_out.status.success() {
                    // FALLBACK TO PURE RUST FS SEARCH FOR NON-GIT FOLDERS
                    let mut parse_results: std::collections::HashMap<String, ContentSearchResult> = std::collections::HashMap::new();
                    let mut total_matches = 0;
                    
                    if let Ok(cache_guard) = fs_cache().lock() {
                        if let Some(cache) = cache_guard.as_ref() {
                            let query_lower = query.to_lowercase();
                            let exc_tests = options.exclude_tests;
                            let exc_docs = options.exclude_docs;
                            let exc_build = options.exclude_build;
                            let exc_assets = options.exclude_assets;
                            let exc_source = options.only_source;
                            
                            let inc_patterns: Vec<String> = if let Some(inc) = &options.include_pattern {
                                inc.split(',').map(|s| s.trim().to_lowercase().replace("*", "")).filter(|s| !s.is_empty()).collect()
                            } else {
                                Vec::new()
                            };

                            for (rel_path, abs_path) in cache.file_rel_to_abs.iter() {
                                if total_matches >= 3000 { break; }
                                
                                let lower_path = rel_path.to_lowercase();
                                
                                if !inc_patterns.is_empty() {
                                    let mut matched = false;
                                    for pat in &inc_patterns {
                                        if lower_path.contains(pat) || lower_path.ends_with(pat) {
                                            matched = true;
                                            break;
                                        }
                                    }
                                    if !matched { continue; }
                                }
                                
                                if exc_tests && (lower_path.contains("test") || lower_path.contains("spec")) { continue; }
                                if exc_docs && (lower_path.contains("docs") || lower_path.ends_with(".md") || lower_path.ends_with(".txt")) { continue; }
                                if exc_build && (lower_path.contains("build/") || lower_path.contains("dist/") || lower_path.contains("target/") || lower_path.contains(".next/")) { continue; }
                                if exc_assets && (lower_path.ends_with(".png") || lower_path.ends_with(".jpg") || lower_path.ends_with(".svg") || lower_path.ends_with(".ico") || lower_path.ends_with(".mp4")) { continue; }
                                if exc_source && (lower_path.ends_with(".json") || lower_path.ends_with(".yaml") || lower_path.ends_with(".toml") || lower_path.ends_with(".lock")) { continue; }
                                
                                if let Ok(content) = std::fs::read_to_string(abs_path) {
                                    for (line_idx, line) in content.lines().enumerate() {
                                        let line_match = if !options.case_sensitive {
                                            line.to_lowercase().find(&query_lower)
                                        } else {
                                            line.find(&query)
                                        };
                                        
                                        if let Some(col_start) = line_match {
                                            let entry = parse_results.entry(rel_path.to_string()).or_insert_with(|| {
                                                ContentSearchResult {
                                                    path: abs_path.clone(),
                                                    relative_path: rel_path.clone(),
                                                    matches: Vec::new(),
                                                }
                                            });
                                            entry.matches.push(ContentMatch {
                                                line_number: line_idx + 1,
                                                line_text: line.to_string(),
                                                column_start: col_start,
                                                column_end: col_start + query.len(),
                                            });
                                            total_matches += 1;
                                            if total_matches >= 3000 { break; }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    return Ok(parse_results.into_values().collect());
                }

                let stdout = String::from_utf8_lossy(&git_out.stdout);
                let mut results: std::collections::HashMap<String, ContentSearchResult> = std::collections::HashMap::new();
                let mut total_matches = 0;
                let root_path = Path::new(&project_root);
                
                for line in stdout.lines() {
                    if total_matches >= 3000 { break; }
                    // Format: filepath:line:column:content
                    let parts: Vec<&str> = line.splitn(4, ':').collect();
                    if parts.len() >= 4 {
                        let rel_path = parts[0];
                        let line_num: usize = parts[1].parse().unwrap_or(0);
                        let col_num: usize = parts[2].parse().unwrap_or(1);
                        let content = parts[3];

                        let entry = results.entry(rel_path.to_string()).or_insert_with(|| {
                            let abs_path = root_path.join(rel_path).to_string_lossy().to_string();
                            ContentSearchResult {
                                path: abs_path,
                                relative_path: rel_path.to_string(),
                                matches: Vec::new(),
                            }
                        });

                        entry.matches.push(ContentMatch {
                            line_number: line_num,
                            line_text: content.to_string(),
                            column_start: col_num.saturating_sub(1),
                            column_end: col_num.saturating_sub(1) + query.len(),
                        });
                        total_matches += 1;
                    }
                }
                return Ok(results.into_values().collect());
            }
            Err(e) => return Err(AppError::Message(format!("Failed to execute ripgrep: {}", e))),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut results: Vec<ContentSearchResult> = Vec::new();
        let mut current_file_result: Option<ContentSearchResult> = None;

        let root_path = Path::new(&project_root);

        let mut total_matches = 0;
        const MAX_MATCHES: usize = 3000;

        for line in stdout.lines() {
            if total_matches >= MAX_MATCHES {
                break;
            }
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
                match value["type"].as_str() {
                    Some("begin") => {
                        let path = value["data"]["path"]["text"].as_str().unwrap_or_default();
                        let abs_path = root_path.join(path).to_string_lossy().to_string();
                        current_file_result = Some(ContentSearchResult {
                            path: abs_path,
                            relative_path: path.to_string(),
                            matches: Vec::new(),
                        });
                    }
                    Some("match") => {
                        if let Some(ref mut file_result) = current_file_result {
                            let line_number =
                                value["data"]["line_number"].as_u64().unwrap_or(0) as usize;
                            let line_text = value["data"]["lines"]["text"]
                                .as_str()
                                .unwrap_or_default()
                                .trim_end()
                                .to_string();

                            if let Some(submatches) = value["data"]["submatches"].as_array() {
                                for submatch in submatches {
                                    let start = submatch["start"].as_u64().unwrap_or(0) as usize;
                                    let end = submatch["end"].as_u64().unwrap_or(0) as usize;
                                    file_result.matches.push(ContentMatch {
                                        line_number,
                                        line_text: line_text.clone(),
                                        column_start: start,
                                        column_end: end,
                                    });
                                    total_matches += 1;
                                    if total_matches >= MAX_MATCHES {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    Some("end") => {
                        if let Some(file_result) = current_file_result.take() {
                            if !file_result.matches.is_empty() {
                                results.push(file_result);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        
        if let Some(file_result) = current_file_result.take() {
            if !file_result.matches.is_empty() {
                results.push(file_result);
            }
        }
        
        Ok(results)
    })
    .await
    .map_err(|e| AppError::Message(format!("Worker thread panicked: {}", e)))?
}

pub async fn replace_content(
    app: AppHandle,
    state: State<'_, AppState>,
    query: String,
    replacement: String,
    options: SearchOptions,
    single_match: Option<ContentMatch>,
    single_file_path: Option<String>,
) -> Result<ReplaceResult, AppError> {
    if query.trim().is_empty() {
        return Ok(ReplaceResult {
            files_modified: 0,
            replacements_count: 0,
            errors: Vec::new(),
        });
    }

    let search_results = search_content(state, query, options).await?;

    let mut files_modified = 0usize;
    let mut replacements_count = 0usize;
    let mut errors = Vec::new();

    for file_result in search_results {
        if let Some(ref target_path) = single_file_path {
            if file_result.path != *target_path && file_result.relative_path != *target_path {
                continue;
            }
        }

        let matches: Vec<ContentMatch> = if let Some(ref single) = single_match {
            file_result
                .matches
                .iter()
                .filter(|m| {
                    m.line_number == single.line_number
                        && m.column_start == single.column_start
                        && m.column_end == single.column_end
                })
                .cloned()
                .take(1)
                .collect()
        } else {
            file_result.matches.clone()
        };

        if matches.is_empty() {
            continue;
        }

        let path = file_result.path.clone();
        match tokio::fs::read_to_string(&path).await {
            Ok(content) => {
                let (new_content, count) =
                    apply_replacements_to_content(&content, &matches, &replacement);
                if count == 0 {
                    continue;
                }
                match save_file(app.clone(), path.clone(), new_content).await {
                    Ok(()) => {
                        let _ = app.emit("shape-file-edited", &path);
                        files_modified += 1;
                        replacements_count += count;
                    }
                    Err(e) => errors.push(format!("{}: {}", path, e)),
                }
            }
            Err(e) => errors.push(format!("{}: {}", path, e)),
        }

        if single_match.is_some() {
            break;
        }
    }

    Ok(ReplaceResult {
        files_modified,
        replacements_count,
        errors,
    })
}

pub fn close_active_file_helper(app: &AppHandle) -> Result<(), AppError> {
    let state_mutex = app.state::<AppState>();
    let mut state = state_mutex.0.lock()?;

    if let Some(active_path) = state.active_file.clone() {
        if let Some(pos) = state.open_files.iter().position(|f| f.path == active_path) {
            state.open_files.remove(pos);
        }
        // Logic to select next file
        state.active_file = state.open_files.last().map(|f| f.path.clone());

        let _ = app.emit("project-state-update", &*state);
    }
    Ok(())
}

pub fn close_all_files_helper(app: &AppHandle) -> Result<(), AppError> {
    let state_mutex = app.state::<AppState>();
    let mut state = state_mutex.0.lock()?;
    state.open_files.clear();
    state.active_file = None;
    let _ = app.emit("project-state-update", &*state);
    Ok(())
}
