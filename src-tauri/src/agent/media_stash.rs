//! Local media stash under app data so generated/attached files are reusable without re-download.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

static INDEX: LazyLock<Mutex<HashMap<String, MediaEntry>>> =
    LazyLock::new(|| Mutex::new(load_index()));

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StashMeta {
    pub model: Option<String>,
    pub parent_id: Option<String>,
    pub batch_id: Option<String>,
    pub ordinal: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaEntry {
    pub id: String,
    pub path: String,
    pub mime: String,
    pub kind: String,
    pub prompt: Option<String>,
    pub conversation_id: Option<String>,
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinal: Option<u32>,
}

fn app_data_dir() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("SHAPE_MEDIA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::data_local_dir().map(|d| d.join("Shape").join("media"))
}

fn index_path() -> Option<PathBuf> {
    app_data_dir().map(|d| d.join("index.json"))
}

fn load_index() -> HashMap<String, MediaEntry> {
    let Some(path) = index_path() else {
        return HashMap::new();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn persist_index(map: &HashMap<String, MediaEntry>) {
    let Some(path) = index_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(map) {
        let _ = fs::write(path, raw);
    }
}

fn ensure_dir(conversation_id: Option<&str>) -> Result<PathBuf, String> {
    let base = app_data_dir().ok_or_else(|| "Could not resolve app data directory.".to_string())?;
    let dir = match conversation_id.filter(|s| !s.is_empty()) {
        Some(cid) => base.join(cid),
        None => base.join("_shared"),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn ext_for(mime: &str, kind: &str) -> &'static str {
    let m = mime.to_ascii_lowercase();
    if m.contains("svg") || kind == "svg" {
        "svg"
    } else if m.contains("png") {
        "png"
    } else if m.contains("jpeg") || m.contains("jpg") {
        "jpg"
    } else if m.contains("webp") {
        "webp"
    } else if m.contains("mpeg") || m.contains("mp3") {
        "mp3"
    } else if m.contains("wav") {
        "wav"
    } else if kind == "audio" {
        "mp3"
    } else if m.contains("zip") || kind == "archive" {
        "zip"
    } else {
        "bin"
    }
}

pub fn stash_bytes(
    bytes: &[u8],
    mime: &str,
    kind: &str,
    conversation_id: Option<&str>,
    prompt: Option<&str>,
    name: Option<&str>,
) -> Result<MediaEntry, String> {
    stash_bytes_meta(bytes, mime, kind, conversation_id, prompt, name, StashMeta::default())
}

pub fn stash_bytes_meta(
    bytes: &[u8],
    mime: &str,
    kind: &str,
    conversation_id: Option<&str>,
    prompt: Option<&str>,
    name: Option<&str>,
    meta: StashMeta,
) -> Result<MediaEntry, String> {
    let dir = ensure_dir(conversation_id)?;
    let id = Uuid::new_v4().to_string();
    let ext = ext_for(mime, kind);
    let path = dir.join(format!("{id}.{ext}"));
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let entry = MediaEntry {
        id: id.clone(),
        path: path.to_string_lossy().into_owned(),
        mime: mime.to_string(),
        kind: kind.to_string(),
        prompt: prompt.map(|s| s.to_string()),
        conversation_id: conversation_id.map(|s| s.to_string()),
        name: name.map(|s| s.to_string()),
        model: meta.model,
        parent_id: meta.parent_id,
        batch_id: meta.batch_id,
        ordinal: meta.ordinal,
    };
    if let Ok(mut guard) = INDEX.lock() {
        guard.insert(id, entry.clone());
        persist_index(&guard);
    }
    Ok(entry)
}

pub fn stash_data_url(
    data_url: &str,
    kind: &str,
    conversation_id: Option<&str>,
    prompt: Option<&str>,
    name: Option<&str>,
) -> Result<MediaEntry, String> {
    let (mime, bytes) = decode_data_url(data_url)?;
    stash_bytes(&bytes, &mime, kind, conversation_id, prompt, name)
}

pub fn get(id: &str) -> Option<MediaEntry> {
    INDEX.lock().ok().and_then(|g| g.get(id).cloned())
}

pub fn read_bytes(id: &str) -> Result<Vec<u8>, String> {
    let entry = get(id).ok_or_else(|| format!("Unknown media_id '{id}'."))?;
    fs::read(&entry.path).map_err(|e| e.to_string())
}

pub fn list_for_conversation(conversation_id: &str) -> Vec<MediaEntry> {
    let Ok(guard) = INDEX.lock() else {
        return Vec::new();
    };
    let mut rows: Vec<_> = guard
        .values()
        .filter(|e| e.conversation_id.as_deref() == Some(conversation_id))
        .cloned()
        .collect();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows
}

pub fn ledger_for_conversation(conversation_id: &str) -> String {
    let rows = list_for_conversation(conversation_id);
    if rows.is_empty() {
        return String::new();
    }
    let mut lines = vec!["Media in this conversation:".to_string()];
    for (i, row) in rows.iter().enumerate() {
        let ordinal = row.ordinal.unwrap_or((i + 1) as u32);
        let prompt = row.prompt.as_deref().unwrap_or("").replace('\n', " ");
        let parent = row
            .parent_id
            .as_deref()
            .map(|p| format!(" parent={p}"))
            .unwrap_or_default();
        let model = row.model.as_deref().unwrap_or("-");
        lines.push(format!(
            "{ordinal}. media_id={} kind={} model={model}{parent} \"{prompt}\"",
            row.id, row.kind
        ));
    }
    lines.join("\n")
}

pub fn find_by_name(name: &str) -> Option<MediaEntry> {
    let needle = name.to_ascii_lowercase();
    INDEX.lock().ok().and_then(|g| {
        g.values()
            .find(|e| {
                e.name
                    .as_deref()
                    .map(|n| n.eq_ignore_ascii_case(&needle))
                    .unwrap_or(false)
                    || Path::new(&e.path)
                        .file_name()
                        .and_then(|f| f.to_str())
                        .map(|f| f.eq_ignore_ascii_case(&needle))
                        .unwrap_or(false)
            })
            .cloned()
    })
}

pub fn decode_data_url(data_url: &str) -> Result<(String, Vec<u8>), String> {
    let rest = data_url
        .strip_prefix("data:")
        .ok_or_else(|| "Expected a data: URL.".to_string())?;
    let (meta, b64) = rest
        .split_once(',')
        .ok_or_else(|| "Malformed data: URL.".to_string())?;
    let mime = meta
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .to_string();
    if !meta.contains(";base64") {
        return Err("Only base64 data: URLs are supported.".to_string());
    }
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| e.to_string())?;
    Ok((mime, bytes))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPayload {
    pub id: String,
    pub mime: String,
    pub kind: String,
    pub path: String,
    pub name: Option<String>,
    pub prompt: Option<String>,
    pub parent_id: Option<String>,
    pub bytes: Vec<u8>,
}

pub fn payload(id: &str) -> Result<MediaPayload, String> {
    let entry = get(id).ok_or_else(|| format!("Unknown media_id '{id}'."))?;
    let bytes = fs::read(&entry.path).map_err(|e| e.to_string())?;
    Ok(MediaPayload {
        id: entry.id,
        mime: entry.mime,
        kind: entry.kind,
        path: entry.path,
        name: entry.name,
        prompt: entry.prompt,
        parent_id: entry.parent_id,
        bytes,
    })
}

#[tauri::command]
pub async fn store_audio_attachment(data_url: String, name: String) -> Result<String, String> {
    if data_url.len() > 16_000_100 || !data_url.starts_with("data:audio/") {
        return Err("Choose an audio attachment up to 12 MB.".into());
    }
    stash_data_url(&data_url, "audio", None, None, Some(&name)).map(|entry| entry.id)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAttachment {
    pub id: String,
    pub path: String,
}

const MAX_ZIP_ATTACH_BYTES: usize = 20 * 1024 * 1024;

#[tauri::command]
pub async fn store_file_attachment(data_url: String, name: String) -> Result<StoredAttachment, String> {
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with(".zip") {
        return Err("Only zip attachments are stored this way.".into());
    }
    if data_url.len() > (MAX_ZIP_ATTACH_BYTES * 4 / 3) + 128 {
        return Err("This zip is too large to attach (20 MB max).".into());
    }
    let (mime, bytes) = decode_data_url(&data_url)?;
    if bytes.len() > MAX_ZIP_ATTACH_BYTES {
        return Err("This zip is too large to attach (20 MB max).".into());
    }
    let mime = if mime.contains("zip") {
        mime
    } else {
        "application/zip".into()
    };
    let entry = stash_bytes(&bytes, &mime, "archive", None, None, Some(&name))?;
    Ok(StoredAttachment {
        id: entry.id,
        path: entry.path,
    })
}

#[tauri::command]
pub fn read_media(id: String) -> Result<MediaPayload, String> {
    payload(&id)
}

#[cfg(test)]
fn reset_index_for_tests() {
    if let Ok(mut guard) = INDEX.lock() {
        *guard = load_index();
    }
}

#[cfg(test)]
pub struct TestMediaDir {
    path: PathBuf,
    previous: Option<std::ffi::OsString>,
    _lock: std::sync::MutexGuard<'static, ()>,
}

#[cfg(test)]
impl TestMediaDir {
    pub fn new() -> Self {
        static LOCK: Mutex<()> = Mutex::new(());
        let lock = LOCK.lock().unwrap_or_else(|err| err.into_inner());
        let path = std::env::temp_dir().join(format!("shape-media-test-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let previous = std::env::var_os("SHAPE_MEDIA_DIR");
        std::env::set_var("SHAPE_MEDIA_DIR", &path);
        reset_index_for_tests();
        Self {
            path,
            previous,
            _lock: lock,
        }
    }
}

#[cfg(test)]
impl Drop for TestMediaDir {
    fn drop(&mut self) {
        if let Some(previous) = &self.previous {
            std::env::set_var("SHAPE_MEDIA_DIR", previous);
        } else {
            std::env::remove_var("SHAPE_MEDIA_DIR");
        }
        reset_index_for_tests();
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stashes_png_with_ledger() {
        let _media = TestMediaDir::new();
        let bytes = b"\x89PNG\r\n\x1a\n";
        let entry = stash_bytes_meta(
            bytes,
            "image/png",
            "image",
            Some("conv-1"),
            Some("hero"),
            Some("hero.png"),
            StashMeta {
                parent_id: Some("parent-9".into()),
                ordinal: Some(1),
                ..StashMeta::default()
            },
        )
        .unwrap();
        assert!(entry.path.ends_with(".png"), "{}", entry.path);
        assert_eq!(entry.kind, "image");
        let ledger = ledger_for_conversation("conv-1");
        assert!(ledger.contains("Media in this conversation"));
        assert!(ledger.contains(&entry.id));
        assert!(ledger.contains("kind=image"));
        let loaded = payload(&entry.id).unwrap();
        assert_eq!(loaded.bytes, bytes);
        assert_eq!(loaded.parent_id.as_deref(), Some("parent-9"));
    }
}
