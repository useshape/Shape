use crate::core::error::AppError;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

use super::*;

#[derive(Clone, Serialize)]
pub(super) struct PtyOutput {
    pub(in crate::commands::pty) id: u32,
    pub(in crate::commands::pty) data: String,
}

#[derive(Clone, Serialize)]
pub(super) struct PtyExit {
    pub(in crate::commands::pty) id: u32,
}

/// Emitted when a background `pty_spawn_run` (or TCP probe) finds a live preview URL.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewReadyEvent {
    pub id: u32,
    pub url: String,
}

/// Pull a localhost preview URL out of **dev-server** output (Next / Vite / etc.).
/// Ignores casual mentions of localhost (curl, docs, the marketing site).
pub(super) fn scrape_preview_url(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let looks_like_listen_banner = lower.contains("local:")
        || lower.contains("network:")
        || lower.contains("local url")
        || (lower.contains("vite") && lower.contains("ready"))
        || lower.contains("compiled successfully");
    if !looks_like_listen_banner {
        return None;
    }
    const MARKERS: &[&str] = &[
        "http://localhost:",
        "http://127.0.0.1:",
        "http://0.0.0.0:",
        "https://localhost:",
        "https://127.0.0.1:",
    ];
    let mut best: Option<(usize, String)> = None;
    for marker in MARKERS {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(marker) {
            let start = search_from + rel;
            let rest = &text[start..];
            let end = rest
                .find(|c: char| {
                    c.is_whitespace()
                        || c < ' '
                        || c == '\u{1b}'
                        || c == '\''
                        || c == '"'
                        || c == ')'
                        || c == ']'
                        || c == ','
                        || c == '|'
                        || c == '<'
                })
                .unwrap_or(rest.len());
            let mut raw = rest[..end].trim_end_matches(['/', '#', '?']).to_string();
            // Keep path if present; normalize host for the iframe.
            if let Ok(mut u) = url::Url::parse(&raw) {
                let host = u.host_str().unwrap_or("127.0.0.1");
                if host == "0.0.0.0" || host == "localhost" {
                    let _ = u.set_host(Some("127.0.0.1"));
                }
                raw = u.to_string();
            }
            if best.as_ref().map(|(i, _)| start >= *i).unwrap_or(true) {
                best = Some((start, raw));
            }
            search_from = start + marker.len();
        }
    }
    best.map(|(_, u)| u)
}

pub(super) fn preview_probe_candidates(command: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut add = |port: u16| {
        let u = format!("http://127.0.0.1:{port}/");
        if !urls.contains(&u) {
            urls.push(u);
        }
    };
    // Explicit --port / -p in the start command.
    let re_ports = [
        ("--port", true),
        ("-p", true),
        ("--port=", false),
        ("-p=", false),
    ];
    for (flag, spaced) in re_ports {
        if let Some(idx) = command.find(flag) {
            let after = &command[idx + flag.len()..];
            let token = if spaced {
                after.split_whitespace().next().unwrap_or("")
            } else {
                after.split_whitespace().next().unwrap_or(after)
            };
            if let Ok(port) = token.trim().parse::<u16>() {
                add(port);
            }
        }
    }
    urls
}

pub(super) async fn http_preview_serves(url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(2))
        .timeout(std::time::Duration::from_millis(900))
        .no_proxy()
        .build()
    else {
        return false;
    };
    match client
        .get(url)
        .header("accept", "text/html,*/*")
        .send()
        .await
    {
        Ok(res) => {
            let code = res.status().as_u16();
            // Port is accepting HTTP. 4xx is still a real server (wrong path).
            code < 500
        }
        Err(_) => false,
    }
}

pub(super) async fn tcp_preview_reachable(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("127.0.0.1");
    let port = parsed.port_or_known_default().unwrap_or(80);
    let mut addrs = vec![format!("{host}:{port}")];
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower == "0.0.0.0" {
        addrs.push(format!("127.0.0.1:{port}"));
    }
    for addr in addrs {
        let connect = tokio::net::TcpStream::connect(addr);
        match tokio::time::timeout(std::time::Duration::from_millis(350), connect).await {
            Ok(Ok(_)) => return true,
            _ => continue,
        }
    }
    false
}

pub(super) async fn probe_preview_until_ready(app: AppHandle, id: u32, command: String) {
    let candidates = preview_probe_candidates(&command);
    if candidates.is_empty() {
        log::info!(
            "[preview] tcp probe skip id={} (no port in command; wait for this PTY's URL scrape)",
            id
        );
        return;
    }
    log::info!(
        "[preview] tcp probe start id={} candidates={:?}",
        id,
        candidates
    );
    for attempt in 0..200 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        for url in &candidates {
            if tcp_preview_reachable(url).await && http_preview_serves(url).await {
                log::info!(
                    "[preview] http READY id={} url={} attempt={}",
                    id,
                    url,
                    attempt
                );
                let _ = app.emit(
                    "preview-ready",
                    PreviewReadyEvent {
                        id,
                        url: url.clone(),
                    },
                );
                return;
            }
        }
        if attempt % 20 == 0 {
            log::info!(
                "[preview] tcp still waiting id={} attempt={} ({}ms)",
                id,
                attempt,
                attempt * 250
            );
        }
    }
    log::warn!("[preview] tcp probe TIMEOUT id={} after ~50s", id);
}
