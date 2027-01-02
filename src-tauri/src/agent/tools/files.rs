use crate::agent::security::paths;
use crate::core::error::AppError;
use std::fs;


const LIST_DIR_MAX_ENTRIES: usize = 250;
/// Paths listed in the opening snapshot. Past this the tree is truncated, not omitted,
/// so a larger project still starts with a map instead of a list_dir round.
const SNAPSHOT_MAX_PATHS: usize = 160;
const SNAPSHOT_MAX_DEPTH: usize = 8;
/// Typical source files fit here, so the first turn does not spend a read_file
/// on a file the snapshot already named. Matches the default read window cap.
const SNAPSHOT_MAX_FILE_BYTES: u64 = 16_384;
// Prioritize files the user named. Other files stay discoverable in the tree.
const SNAPSHOT_MAX_BODY_BYTES: usize = 16_384;
/// A larger text file still starts with this many characters, so the first turn
/// can edit or search it without a read_file round for the opening.
const SNAPSHOT_EXCERPT_CHARS: usize = 8_000;
const SNAPSHOT_EXCERPT_MAX_BYTES: u64 = 262_144;
const MENTIONED_FILE_CAP: usize = 8;
const MENTIONED_FILE_BYTES: usize = 32_768;
const NAMED_BODY_BUDGET: usize = 32_768;
const OPEN_BODY_BUDGET: usize = 16_384;
const HANDOVER_FILE_CAP: usize = 4;
/// A modest web project fits in one listing. Depth 3 covers `src/components/Button.tsx`
/// without another model round per folder. Larger trees stay one level deep.
const TREE_MAX_DEPTH: usize = 3;
const TREE_MAX_NODES: usize = 80;
const TREE_IF_IMMEDIATE_AT_MOST: usize = 40;
const NOISY_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "build",
    "target",
    ".next",
    "coverage",
    "__pycache__",
    ".venv",
    "venv",
];

/// List files in a directory, validated against the project root.
pub fn list_files(path: &str, project_path: &str) -> Result<String, AppError> {
    let target = paths::validate_read_path(path, project_path)?;

    if !target.exists() {
        return Err(AppError::Message(format!("Path '{}' does not exist", path)));
    }

    if target.is_file() {
        return Ok(format!("{} is a file. Use read to see its content.", path));
    }

    let entries = fs::read_dir(&target).map_err(AppError::Io)?;
    let mut dirs: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    for entry in entries.filter_map(|e| e.ok()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() {
            dirs.push(name);
        } else {
            files.push(name);
        }
    }
    dirs.sort();
    files.sort();

    let total = dirs.len() + files.len();
    let mut list = String::new();
    // A wide directory stays one level. Expanding it would be a second kind of tour.
    if total > TREE_IF_IMMEDIATE_AT_MOST {
        list.push_str(&format!("Listing: {} ({} entries)\n", path, total));
        let mut shown = 0usize;
        for name in dirs.iter().chain(files.iter()) {
            if shown >= LIST_DIR_MAX_ENTRIES {
                list.push_str(&format!(
                    "… {} more (narrow the path or use search_files/grep)\n",
                    total - shown
                ));
                break;
            }
            let is_dir = shown < dirs.len();
            if is_dir && is_noisy_dir(name) {
                list.push_str(&format!(
                    "- {name}/  [generated — do not list; search_files/grep instead]\n"
                ));
            } else if is_dir {
                list.push_str(&format!("- {name}/\n"));
            } else {
                list.push_str(&format!("- {name}\n"));
            }
            shown += 1;
        }
        return Ok(list);
    }

    list.push_str(&format!(
        "Listing: {path} ({total} entries). The tree below is the project shape. Read the files you need in one response. Do not list these folders one by one.\n"
    ));
    for name in &dirs {
        if is_noisy_dir(name) {
            list.push_str(&format!(
                "- {name}/  [generated — do not list; search_files/grep instead]\n"
            ));
        }
    }
    let mut nodes = 0usize;
    let mut tree = String::new();
    let truncated = write_tree(&target, 1, &mut nodes, &mut tree);
    if nodes > 0 {
        list.push_str(&tree);
    }
    if truncated {
        list.push_str("… tree stopped at the size limit. Search inside one subdirectory if you still need it.\n");
    }
    Ok(list)
}

/// Returns true when the walk hit the node cap.
fn write_tree(dir: &std::path::Path, depth: usize, nodes: &mut usize, out: &mut String) -> bool {
    if depth > TREE_MAX_DEPTH {
        return false;
    }
    let mut entries: Vec<_> = match fs::read_dir(dir) {
        Ok(entries) => entries.filter_map(|entry| entry.ok()).collect(),
        Err(_) => return false,
    };
    entries.sort_by_key(|entry| entry.file_name());
    entries.sort_by_key(|entry| !entry.path().is_dir());
    let indent = "  ".repeat(depth.saturating_sub(1));
    for entry in entries {
        if *nodes >= TREE_MAX_NODES {
            return true;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_dir = entry.path().is_dir();
        if is_dir && is_noisy_dir(&name) {
            continue;
        }
        *nodes += 1;
        if is_dir {
            if depth >= TREE_MAX_DEPTH {
                out.push_str(&format!("{indent}{name}/ (not expanded)\n"));
            } else {
                out.push_str(&format!("{indent}{name}/\n"));
                if write_tree(&entry.path(), depth + 1, nodes, out) {
                    return true;
                }
            }
        } else {
            out.push_str(&format!("{indent}{name}\n"));
        }
    }
    false
}

fn is_noisy_dir(name: &str) -> bool {
    NOISY_DIR_NAMES
        .iter()
        .any(|n| name.eq_ignore_ascii_case(n))
}

fn is_secret_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".p12")
        || lower.contains("id_rsa")
        || lower.contains("credentials")
}

fn is_lockfile(name: &str) -> bool {
    matches!(
        name,
        "package-lock.json"
            | "yarn.lock"
            | "pnpm-lock.yaml"
            | "bun.lock"
            | "Cargo.lock"
            | "composer.lock"
    )
}

/// Tree plus the bodies of small text files, handed over before the first model call.
/// Larger trees stay truncated instead of omitted. `node_modules` and the other
/// generated directories are not counted.
enum SnapKind {
    Dir,
    /// Depth limit. The name is here; the children are not.
    DirUnexpanded,
    File,
}

/// Avoid materializing large build artifacts, videos or archives during send.
fn snapshot_bytes(path: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if size > SNAPSHOT_EXCERPT_MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(SNAPSHOT_EXCERPT_MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= SNAPSHOT_EXCERPT_MAX_BYTES).then_some(bytes)
}

pub fn small_project_snapshot(project_path: &str) -> Option<String> {
    let root = std::path::Path::new(project_path);
    if !root.is_dir() {
        return None;
    }
    let mut paths: Vec<(String, SnapKind)> = Vec::new();
    let complete = collect_snapshot(root, "", 0, &mut paths);
    if paths.is_empty() {
        return Some(
            "=== PROJECT ===\nThe folder is empty. Do not list_dir the root. Create the files the request needs.\n"
                .to_string(),
        );
    }
    paths.sort_by(|a, b| a.0.cmp(&b.0));

    let mut bodies: Vec<(String, String)> = Vec::new();
    let mut notes: Vec<String> = Vec::with_capacity(paths.len());
    let mut body_bytes = 0usize;
    let mut omitted_for_budget = false;
    for (rel, kind) in &paths {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        match kind {
            SnapKind::Dir => notes.push(format!("{rel}/")),
            SnapKind::DirUnexpanded => notes.push(format!("{rel}/ (not expanded)")),
            SnapKind::File if is_secret_file(name) => notes.push(format!("{rel} (hidden)")),
            SnapKind::File if is_lockfile(name) => notes.push(format!("{rel} (lockfile)")),
            SnapKind::File if omitted_for_budget => notes.push(format!("{rel} (not inlined)")),
            SnapKind::File => {
                let full = root.join(rel);
                let bytes = match snapshot_bytes(&full) {
                    Some(bytes) => bytes,
                    None => {
                        notes.push(format!("{rel} (not inlined)"));
                        continue;
                    }
                };
                if bytes.len() as u64 > SNAPSHOT_MAX_FILE_BYTES {
                    if let Some(excerpt) = text_excerpt(&bytes) {
                        if body_bytes + excerpt.len() > SNAPSHOT_MAX_BODY_BYTES {
                            omitted_for_budget = true;
                            notes.push(format!("{rel} (larger)"));
                        } else {
                            body_bytes += excerpt.len();
                            notes.push(format!("{rel} (excerpt)"));
                            bodies.push((rel.clone(), excerpt));
                        }
                    } else {
                        notes.push(format!("{rel} (larger)"));
                    }
                } else if bytes.is_empty() {
                    notes.push(rel.clone());
                    bodies.push((rel.clone(), String::new()));
                } else if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
                    notes.push(format!("{rel} (binary)"));
                } else if body_bytes + bytes.len() > SNAPSHOT_MAX_BODY_BYTES {
                    omitted_for_budget = true;
                    notes.push(format!("{rel} (not inlined)"));
                } else {
                    body_bytes += bytes.len();
                    notes.push(rel.clone());
                    bodies.push((rel.clone(), String::from_utf8_lossy(&bytes).into_owned()));
                }
            }
        }
    }

    let mut out = String::from(
        "=== PROJECT ===\nFile bodies below are already read. Do not read_file those. Do not list_dir a directory that is expanded here. A path marked excerpt shows the opening; page the rest with start_line only if you need it. Read or list a path marked larger, hidden, binary, lockfile, not inlined, or not expanded.\n",
    );
    for note in &notes {
        out.push_str(note);
        out.push('\n');
    }
    if !complete {
        out.push_str("… tree stopped at the size limit. Search or list a subdirectory if you still need it.\n");
    }
    for (rel, text) in &bodies {
        out.push_str(&format!("\n--- {rel} ---\n{text}"));
        if !text.ends_with('\n') {
            out.push('\n');
        }
    }
    Some(out)
}

/// Bodies of files the user named, when those files exist and were not already inlined.
pub fn mentioned_file_bodies(project_path: &str, message: &str, snapshot: &str) -> String {
    let root = std::path::Path::new(project_path);
    if !root.is_dir() {
        return String::new();
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut added = 0usize;
    let mut remaining = NAMED_BODY_BUDGET;
    let mut out = String::new();
    for token in message.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '{' | '}')) {
        let token = token.trim_matches(|c: char| matches!(c, '.' | ':' | '!' | '?'));
        if token.is_empty() || !looks_like_project_path(token) {
            continue;
        }
        let Some(rel) = resolve_mentioned_path(root, token) else {
            continue;
        };
        if !seen.insert(rel.clone()) {
            continue;
        }
        if snapshot.contains(&format!("--- {rel} ---")) {
            continue;
        }
        let name = rel.rsplit('/').next().unwrap_or(&rel);
        if is_secret_file(name) || is_lockfile(name) {
            continue;
        }
        let Ok(full) = paths::validate_read_path(&rel, project_path) else {
            continue;
        };
        if !full.is_file() {
            continue;
        }
        let Some(bytes) = snapshot_bytes(&full) else {
            continue;
        };
        let Some(body) = handover_body(&bytes, remaining.min(MENTIONED_FILE_BYTES))
            .filter(|body| body.len() <= remaining) else {
            continue;
        };
        remaining -= body.len();
        if out.is_empty() {
            out.push_str("=== NAMED FILES ===\nThese files were named in the request and are already read. Do not read_file them again.\n");
        }
        out.push_str(&format!("\n--- {rel} ---\n{body}"));
        if !out.ends_with('\n') {
            out.push('\n');
        }
        added += 1;
        if added >= MENTIONED_FILE_CAP || remaining == 0 {
            break;
        }
    }
    out
}

/// Bodies of the active file and other open files that the snapshot did not already inline.
pub fn open_file_bodies(project_path: &str, paths_in: &[String], snapshot: &str) -> String {
    let mut out = String::new();
    let mut added = 0usize;
    let mut remaining = OPEN_BODY_BUDGET;
    for path in paths_in {
        if added >= HANDOVER_FILE_CAP || remaining == 0 {
            break;
        }
        let Ok(full) = paths::validate_read_path(path, project_path) else {
            continue;
        };
        let rel = full
            .strip_prefix(std::path::Path::new(project_path))
            .map(|rest| rest.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| path.replace('\\', "/"));
        if rel.is_empty() || snapshot.contains(&format!("--- {rel} ---")) {
            continue;
        }
        let name = rel.rsplit('/').next().unwrap_or(&rel);
        if is_secret_file(name) || is_lockfile(name) {
            continue;
        }
        if !full.is_file() {
            continue;
        }
        let Some(bytes) = snapshot_bytes(&full) else {
            continue;
        };
        let Some(body) = handover_body(&bytes, remaining.min(MENTIONED_FILE_BYTES))
            .filter(|body| body.len() <= remaining) else {
            continue;
        };
        remaining -= body.len();
        if out.is_empty() {
            out.push_str("=== OPEN FILES ===\nThese open files are already read. Do not read_file them again.\n");
        }
        out.push_str(&format!("\n--- {rel} ---\n{body}"));
        if !out.ends_with('\n') {
            out.push('\n');
        }
        added += 1;
    }
    out
}

/// File bodies already handed over in turn context, for the turn cache.
pub fn bodies_from_handover(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("\n--- ") {
        rest = &rest[start + 5..];
        let Some(header_end) = rest.find(" ---\n") else {
            break;
        };
        let rel = rest[..header_end].trim().replace('\\', "/");
        rest = &rest[header_end + 5..];
        let body_end = rest.find("\n--- ").unwrap_or(rest.len());
        let body = rest[..body_end].trim_end_matches('\n').to_string();
        if !rel.is_empty() {
            out.push((rel, body));
        }
        rest = &rest[body_end..];
    }
    out
}

fn text_excerpt(bytes: &[u8]) -> Option<String> {
    if bytes.len() as u64 > SNAPSHOT_EXCERPT_MAX_BYTES || bytes.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    let excerpt: String = text.chars().take(SNAPSHOT_EXCERPT_CHARS).collect();
    if excerpt.len() == text.len() {
        Some(excerpt)
    } else {
        Some(format!("{excerpt}\n… excerpt. Page the rest with start_line if you need it.\n"))
    }
}

fn handover_body(bytes: &[u8], full_limit: usize) -> Option<String> {
    if bytes.is_empty() || bytes.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    if bytes.len() <= full_limit {
        return Some(text.to_string());
    }
    text_excerpt(bytes)
}

fn resolve_mentioned_path(root: &std::path::Path, token: &str) -> Option<String> {
    let rel = token.replace('\\', "/");
    if root.join(&rel).is_file() {
        return Some(rel);
    }
    if rel.contains('/') {
        return None;
    }
    let mut matches = Vec::new();
    collect_basename_matches(root, "", token, &mut matches);
    if matches.len() == 1 {
        matches.pop()
    } else {
        None
    }
}

fn collect_basename_matches(
    dir: &std::path::Path,
    rel: &str,
    basename: &str,
    out: &mut Vec<String>,
) {
    if out.len() > 1 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(|entry| entry.ok()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if ft.is_dir() {
            if is_noisy_dir(&name) {
                continue;
            }
            collect_basename_matches(&entry.path(), &child_rel, basename, out);
        } else if ft.is_file() && name.eq_ignore_ascii_case(basename) {
            out.push(child_rel);
            if out.len() > 1 {
                return;
            }
        }
    }
}

fn looks_like_project_path(token: &str) -> bool {
    if token.contains('/') || token.contains('\\') {
        return token.len() < 240;
    }
    let Some((stem, ext)) = token.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && (1..=8).contains(&ext.len())
        && ext.chars().all(|c| c.is_ascii_alphanumeric())
        && token.len() < 120
}

/// `false` when the walk passed the path cap. Deeper folders stay listed, not expanded.
fn collect_snapshot(
    dir: &std::path::Path,
    rel: &str,
    depth: usize,
    out: &mut Vec<(String, SnapKind)>,
) -> bool {
    let mut entries: Vec<_> = match fs::read_dir(dir) {
        Ok(entries) => entries.filter_map(|entry| entry.ok()).collect(),
        Err(_) => return true,
    };
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if ft.is_symlink() {
            continue;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if ft.is_dir() {
            if is_noisy_dir(&name) {
                continue;
            }
            if out.len() >= SNAPSHOT_MAX_PATHS {
                return false;
            }
            if depth + 1 >= SNAPSHOT_MAX_DEPTH {
                out.push((child_rel, SnapKind::DirUnexpanded));
            } else {
                out.push((child_rel.clone(), SnapKind::Dir));
                if !collect_snapshot(&entry.path(), &child_rel, depth + 1, out) {
                    return false;
                }
            }
        } else if ft.is_file() {
            if out.len() >= SNAPSHOT_MAX_PATHS {
                return false;
            }
            out.push((child_rel, SnapKind::File));
        }
    }
    true
}

/// Default window for a plain `read_file`. Larger files must be paged with
/// start_line/end_line — dumping 1000+ unnumbered lines every tool loop is
/// the main driver of 20k+ input tokens on Gemini/Claude.
pub const DEFAULT_READ_LINES: usize = 400;
/// Hard cap on a single read result (~4k tokens). Prefer paging over silent middles.
pub const MAX_READ_CHARS: usize = 16_000;

pub struct ImageRead {
    pub name: String,
    pub mime: String,
    pub data_url: String,
    pub bytes: usize,
}

/// Project images the user did not attach. None when the path is not an image.
pub fn read_image_for_model(path: &str, project_path: &str) -> Option<ImageRead> {
    let mime = image_mime(path)?;
    let target = paths::validate_read_path(path, project_path).ok()?;
    if !target.is_file() {
        return None;
    }
    let bytes = fs::read(&target).ok()?;
    if bytes.is_empty() || bytes.len() > 4_000_000 {
        return None;
    }
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "image".into());
    let len = bytes.len();
    Some(ImageRead {
        name,
        mime: mime.to_string(),
        data_url: format!("data:{mime};base64,{b64}"),
        bytes: len,
    })
}

fn image_mime(path: &str) -> Option<&'static str> {
    let lower = path.rsplit('.').next()?.to_ascii_lowercase();
    match lower.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

pub struct SentFile {
    pub name: String,
    pub mime: String,
    pub data_url: String,
    pub bytes: usize,
}

fn mime_for_name(name: &str) -> String {
    image_mime(name)
        .map(|m| m.to_string())
        .unwrap_or_else(|| {
            let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
            match ext.as_str() {
                "txt" | "md" | "log" => "text/plain".into(),
                "json" => "application/json".into(),
                "pdf" => "application/pdf".into(),
                "csv" => "text/csv".into(),
                "html" | "htm" => "text/html".into(),
                "js" | "mjs" | "cjs" | "ts" | "tsx" | "jsx" => "text/plain".into(),
                "zip" => "application/zip".into(),
                "mp3" => "audio/mpeg".into(),
                "wav" => "audio/wav".into(),
                "mp4" => "video/mp4".into(),
                _ => "application/octet-stream".into(),
            }
        })
}

/// Bytes of a project file, capped, for handing the user a download in chat.
pub fn read_file_for_send(path: &str, project_path: &str) -> Result<SentFile, AppError> {
    let target = paths::validate_read_path(path, project_path)?;
    if !target.is_file() {
        return Err(AppError::Message(format!("File '{path}' does not exist")));
    }
    let bytes = fs::read(&target).map_err(AppError::Io)?;
    if bytes.is_empty() {
        return Err(AppError::Message(format!("File '{path}' is empty")));
    }
    if bytes.len() > 4_000_000 {
        return Err(AppError::Message(
            "File is over 4 MB. Point the user at the path instead of sending it.".into(),
        ));
    }
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let mime = mime_for_name(&name);
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
    Ok(SentFile {
        name,
        mime: mime.clone(),
        data_url: format!("data:{mime};base64,{b64}"),
        bytes: bytes.len(),
    })
}

/// Read a file's contents, validated against the project root and sensitive file checks.
/// When no line range is given, returns at most [`DEFAULT_READ_LINES`] lines.
pub fn read_file(path: &str, project_path: &str) -> Result<String, AppError> {
    read_file_range(path, 1, DEFAULT_READ_LINES, project_path)
}

fn is_not_a_project_path(path: &str) -> bool {
    let t = path.trim();
    t.is_empty() || t.contains('<') || t.contains('>') || t.eq_ignore_ascii_case("turn_context")
}

/// Read a range of lines from a file, validated against the project root.
pub fn read_file_range(
    path: &str,
    start_line: usize,
    end_line: usize,
    project_path: &str,
) -> Result<String, AppError> {
    if is_not_a_project_path(path) {
        return Err(AppError::Message(
            "That is not a project file. <turn_context> is already in the last user message.".into(),
        ));
    }
    let target = paths::validate_read_path(path, project_path)?;

    if !target.exists() {
        return Err(AppError::Message(format!("File '{}' does not exist", path)));
    }

    let content = fs::read_to_string(&target).map_err(AppError::Io)?;
    let lines: Vec<&str> = content.lines().collect();
    let total_lines = lines.len();

    if total_lines == 0 {
        return Ok(format!("File {} is empty", path));
    }

    let start = start_line.saturating_sub(1).min(total_lines - 1);
    let end = end_line.min(total_lines);

    if start >= end {
        return Err(AppError::Message(format!(
            "Invalid range: {}-{} (total lines: {})",
            start_line, end_line, total_lines
        )));
    }

    let mut body = String::new();
    let mut last = start;
    for (i, line) in lines[start..end].iter().enumerate() {
        let n = start + i + 1;
        let numbered = format!("{n:>6}|{line}\n");
        if !body.is_empty() && body.len() + numbered.len() > MAX_READ_CHARS {
            break;
        }
        body.push_str(&numbered);
        last = n;
    }
    let mut out = format!(
        "File {} (lines {}-{} of {}):\n{}",
        path,
        start + 1,
        last,
        total_lines,
        body.trim_end()
    );
    if last < total_lines {
        out.push_str(&format!(
            "\n\n[Showing lines {}-{} of {} — call read_file with start_line/end_line for the rest]",
            start + 1,
            last,
            total_lines
        ));
    }
    Ok(out)
}

/// Create a new file, validated against the project root and sensitive file checks.
pub fn create_file(path: &str, content: &str, project_path: &str) -> Result<String, AppError> {
    create_file_for(path, content, project_path, false)
}

pub fn create_file_for(
    path: &str,
    content: &str,
    project_path: &str,
    allow_env: bool,
) -> Result<String, AppError> {
    let target = paths::validate_write_path_for(path, project_path, allow_env)?;

    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(AppError::Io)?;
    }

    fs::write(&target, content).map_err(AppError::Io)?;
    Ok(format!("Created file {}", path))
}

/// Write raw bytes (images, SVGs from attachments or generated URLs).
pub fn write_bytes(path: &str, bytes: &[u8], project_path: &str) -> Result<String, AppError> {
    let target = paths::validate_write_path(path, project_path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(AppError::Io)?;
    }
    fs::write(&target, bytes).map_err(AppError::Io)?;
    Ok(format!("Wrote {} ({} bytes)", path, bytes.len()))
}

/// Delete a single file. Directories cannot be deleted by the AI.
/// Validated against the project root and sensitive file checks.
pub fn delete_file(path: &str, project_path: &str) -> Result<String, AppError> {
    delete_file_for(path, project_path, false)
}

pub fn delete_file_for(path: &str, project_path: &str, allow_env: bool) -> Result<String, AppError> {
    let target = paths::validate_delete_path_for(path, project_path, allow_env)?;

    if !target.exists() {
        return Err(AppError::Message(format!("Path '{}' does not exist", path)));
    }

    // validate_delete_path already blocks directories, but double-check
    if target.is_dir() {
        return Err(AppError::Message(
            "The AI cannot delete directories. Only individual files can be deleted.".to_string(),
        ));
    }

    trash::delete(&target).map_err(|e| {
        AppError::Message(format!(
            "Could not move {} to the trash ({e}). The file was not deleted.",
            path
        ))
    })?;
    Ok(format!("Moved {} to the trash", path))
}

/// Rename/move a file, validated against the project root.
pub fn rename_file(old_path: &str, new_path: &str, project_path: &str) -> Result<String, AppError> {
    rename_file_for(old_path, new_path, project_path, false)
}

pub fn rename_file_for(
    old_path: &str,
    new_path: &str,
    project_path: &str,
    allow_env: bool,
) -> Result<String, AppError> {
    let old_target = paths::validate_write_path_for(old_path, project_path, allow_env)?;
    let new_target = paths::validate_write_path_for(new_path, project_path, allow_env)?;

    if !old_target.exists() {
        return Err(AppError::Message(format!(
            "Path '{}' does not exist",
            old_path
        )));
    }

    if let Some(parent) = new_target.parent() {
        fs::create_dir_all(parent).map_err(AppError::Io)?;
    }

    fs::rename(&old_target, &new_target).map_err(AppError::Io)?;
    Ok(format!("Renamed {} to {}", old_path, new_path))
}

/// Create a new directory, validated against the project root.
pub fn create_dir(path: &str, project_path: &str) -> Result<String, AppError> {
    let target = paths::validate_write_path(path, project_path)?;
    fs::create_dir_all(&target).map_err(AppError::Io)?;
    Ok(format!("Created directory {}", path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_small_web_project_comes_back_in_one_listing() {
        let dir = std::env::temp_dir().join(format!("shape-web-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("public")).unwrap();
        std::fs::write(dir.join("index.html"), "<!doctype html>\n").unwrap();
        std::fs::write(dir.join("src").join("main.tsx"), "export {}\n").unwrap();
        std::fs::write(dir.join("src").join("game.ts"), "export {}\n").unwrap();
        std::fs::write(dir.join("public").join("logo.svg"), "<svg/>\n").unwrap();
        let root = dir.to_str().unwrap();
        let listing = list_files(".", root).unwrap();
        assert!(listing.contains("index.html"));
        assert!(listing.contains("main.tsx"), "{listing}");
        assert!(listing.contains("game.ts"), "{listing}");
        assert!(listing.contains("logo.svg"), "{listing}");
        assert!(listing.contains("Do not list these folders one by one"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_small_web_project_is_handed_over_before_the_first_think() {
        let dir = std::env::temp_dir().join(format!("shape-snap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src").join("components")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules").join("leftpad")).unwrap();
        std::fs::write(dir.join("package.json"), "{\"name\":\"game\"}\n").unwrap();
        std::fs::write(dir.join("src").join("main.tsx"), "export const start = 1\n").unwrap();
        std::fs::write(
            dir.join("src").join("components").join("Footer.tsx"),
            "export const Footer = 1\n",
        )
        .unwrap();
        std::fs::write(dir.join(".env"), "SECRET=hunter2\n").unwrap();
        std::fs::write(
            dir.join("node_modules").join("leftpad").join("index.js"),
            "module.exports = 1\n",
        )
        .unwrap();
        let big = "x".repeat(20_000);
        std::fs::write(dir.join("src").join("game.ts"), &big).unwrap();
        std::fs::write(dir.join("src").join("mid.ts"), "y".repeat(5_000)).unwrap();

        let snap = small_project_snapshot(dir.to_str().unwrap()).expect("small project");
        assert!(snap.contains("already read"), "{snap}");
        assert!(snap.contains("export const start = 1"), "{snap}");
        assert!(snap.contains("export const Footer = 1"), "{snap}");
        assert!(snap.contains("src/components/Footer.tsx"), "{snap}");
        assert!(snap.contains(".env (hidden)"), "{snap}");
        assert!(!snap.contains("hunter2"), "{snap}");
        assert!(!snap.contains("leftpad"), "{snap}");
        assert!(snap.contains("game.ts (excerpt)"), "{snap}");
        assert!(snap.contains("… excerpt."), "{snap}");
        assert!(!snap.contains(&big), "{snap}");
        assert!(snap.contains("--- src/mid.ts ---"), "{snap}");

        for i in 0..80 {
            std::fs::write(dir.join(format!("extra{i}.txt")), "n\n").unwrap();
        }
        let wider = small_project_snapshot(dir.to_str().unwrap()).expect("tree still handed over");
        assert!(wider.contains("extra0.txt"), "{wider}");

        let skipped = mentioned_file_bodies(
            dir.to_str().unwrap(),
            "Please edit src/game.ts and leave Footer alone.",
            &snap,
        );
        assert!(skipped.is_empty(), "{skipped}");
        let named = mentioned_file_bodies(
            dir.to_str().unwrap(),
            "Please edit src/game.ts and leave Footer alone.",
            "=== PROJECT ===\n",
        );
        assert!(named.contains("--- src/game.ts ---"), "{named}");
        assert!(named.contains(&big), "{named}");
        let by_name = mentioned_file_bodies(
            dir.to_str().unwrap(),
            "Please edit Footer.tsx.",
            "=== PROJECT ===\n",
        );
        assert!(by_name.contains("--- src/components/Footer.tsx ---"), "{by_name}");
        let bodies = bodies_from_handover(&snap);
        assert!(
            bodies.iter().any(|(path, body)| path == "src/main.tsx" && body.contains("export const start = 1")),
            "{bodies:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn large_project_lists_paths_while_bounding_unsolicited_source() {
        let dir = std::env::temp_dir().join(format!("shape-budget-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let paths: Vec<_> = (0..10).map(|i| format!("file{i}.ts")).collect();
        for name in &paths {
            std::fs::write(dir.join(name), "x".repeat(8_000)).unwrap();
        }
        std::fs::write(dir.join("large.dat"), "x".repeat(300_000)).unwrap();
        let root = dir.to_str().unwrap();
        let snapshot = small_project_snapshot(root).unwrap();
        assert!(snapshot.contains("file9.ts (not inlined)"));
        assert!(snapshot.len() < SNAPSHOT_MAX_BODY_BYTES + 1024);
        let named = mentioned_file_bodies(root, &paths.join(" "), "");
        let open = open_file_bodies(root, &paths, "");
        assert!(named.len() < NAMED_BODY_BUDGET + 1024);
        assert!(open.len() < OPEN_BODY_BUDGET + 1024);
        assert!(snapshot_bytes(&dir.join("large.dat")).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_empty_folder_says_so_instead_of_forcing_a_list() {
        let dir = std::env::temp_dir().join(format!("shape-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let snap = small_project_snapshot(dir.to_str().unwrap()).expect("empty project");
        assert!(snap.contains("empty"), "{snap}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn turn_context_is_not_a_file() {
        let err = read_file("<turn_context>", "/tmp").unwrap_err();
        assert!(err.to_string().contains("not a project file"), "{err}");
    }

    #[test]
    fn read_range_numbers_lines_and_pages() {
        let dir = std::env::temp_dir().join(format!("shape-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sample.rs");
        let body: String = (1..=20).map(|i| format!("line{i}\n")).collect();
        std::fs::write(&file, body).unwrap();
        let out = read_file_range("sample.rs", 2, 4, dir.to_str().unwrap()).unwrap();
        assert!(out.contains("lines 2-4 of 20"));
        assert!(out.contains("     2|line2"));
        assert!(out.contains("     4|line4"));
        assert!(!out.contains("line5"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Mock model script: create / read / list real files the way an agent turn would.
    #[test]
    fn mock_agent_tool_loop_stays_on_real_files() {
        let dir = std::env::temp_dir().join(format!("shape-mock-agent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules").join("left-pad")).unwrap();
        let root = dir.to_str().unwrap();

        let script: Vec<(&str, String)> = (0..40)
            .map(|i| {
                (
                    "create_file",
                    format!("src/mod{i}.rs"),
                )
            })
            .collect();

        for (i, (_tool, path)) in script.iter().enumerate() {
            create_file(path, &format!("pub fn n{i}() {{}}\n"), root).unwrap();
            let body = read_file(path, root).unwrap();
            assert!(body.contains(&format!("n{i}")));
            if i % 5 == 0 {
                create_dir(&format!("src/pkg{i}"), root).unwrap();
            }
        }

        let listing = list_files("src", root).unwrap();
        assert!(listing.contains("mod0.rs"));
        assert!(listing.contains("pkg0/"));
        let noisy = list_files(".", root).unwrap();
        assert!(noisy.contains("node_modules"));
        assert!(noisy.contains("generated"));

        let cache_total: usize = (0..40)
            .map(|i| {
                read_file(&format!("src/mod{i}.rs"), root)
                    .unwrap()
                    .len()
            })
            .sum();
        assert!(
            cache_total < 512_000,
            "mock turn file reads should stay small, got {cache_total}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_moves_a_workspace_file_to_the_trash() {
        let root = std::env::temp_dir().join(format!("shape-trash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("note.txt"), "hello").unwrap();
        let msg = delete_file("note.txt", root.to_str().unwrap()).unwrap();
        assert!(msg.contains("trash"), "{msg}");
        assert!(!root.join("note.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
