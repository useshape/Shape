//! When the Next.js origin fails to load, retry for a few seconds.
//! A page reload does not restart this process, so a connection blip has to
//! be retried from the webview host. After the budget, the UI can show reconnect.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Nathan's bound: the dev server should be back within this, without a process restart.
pub const NAV_RETRY_BUDGET_MS: u64 = 4_000;
pub const NAV_RETRY_EVERY_MS: u64 = 500;

/// WebView2 `COREWEBVIEW2_WEB_ERROR_STATUS` values for "the server is not there yet".
pub fn navigation_failure_is_retryable(status: i32) -> bool {
    matches!(status, 6 | 7 | 9 | 10 | 11 | 12 | 13)
}

pub fn should_retry_navigation(elapsed_ms: u64) -> bool {
    elapsed_ms < NAV_RETRY_BUDGET_MS
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailAction {
    /// A retry is already posted, or the navigation was canceled by that retry.
    Ignore,
    Retry,
    GiveUp,
}

pub fn fail_action(status: i32, elapsed_ms: u64, retry_pending: bool) -> FailAction {
    if status == 14 {
        return FailAction::Ignore;
    }
    if !navigation_failure_is_retryable(status) {
        return FailAction::GiveUp;
    }
    if retry_pending {
        return FailAction::Ignore;
    }
    if should_retry_navigation(elapsed_ms) {
        FailAction::Retry
    } else {
        FailAction::GiveUp
    }
}

struct RetryState {
    started: Option<Instant>,
    pending: bool,
}

static RETRY: Mutex<RetryState> = Mutex::new(RetryState {
    started: None,
    pending: false,
});

fn retry_lock() -> std::sync::MutexGuard<'static, RetryState> {
    RETRY.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn note_success() {
    let mut state = retry_lock();
    state.started = None;
    state.pending = false;
}

fn decide(status: i32) -> FailAction {
    let mut state = retry_lock();
    let elapsed = state
        .started
        .map(|start| start.elapsed().as_millis() as u64)
        .unwrap_or(0);
    let action = fail_action(status, elapsed, state.pending);
    match action {
        FailAction::Retry => {
            if state.started.is_none() {
                state.started = Some(Instant::now());
            }
            state.pending = true;
        }
        FailAction::GiveUp => {
            state.started = None;
            state.pending = false;
        }
        FailAction::Ignore => {}
    }
    action
}

fn clear_pending() {
    retry_lock().pending = false;
}

const GPU_COMPOSITING_DISABLE: &str = "--disable-gpu-compositing";

/// One GPU-process exit must not leave compositing off for this session or the next launch.
pub fn browser_args_without_disabled_gpu_compositing(args: &str) -> String {
    args.split_whitespace()
        .filter(|part| *part != GPU_COMPOSITING_DISABLE)
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn clear_disabled_gpu_compositing() {
    if let Ok(existing) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        let next = browser_args_without_disabled_gpu_compositing(&existing);
        if next != existing {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", next);
        }
    }
    let Some(root) = dirs::data_local_dir() else {
        return;
    };
    let base = root.join("com.shape.app").join("EBWebView");
    clear_gpu_compositing_file(&base.join("Local State"));
    clear_gpu_compositing_file(&base.join("Default").join("Preferences"));
}

fn clear_gpu_compositing_file(path: &std::path::Path) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return;
    };
    if !strip_disabled_gpu_compositing(&mut value) {
        return;
    }
    if let Ok(next) = serde_json::to_string(&value) {
        let _ = std::fs::write(path, next);
    }
}

fn strip_disabled_gpu_compositing(value: &mut serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => {
            let mut changed = false;
            if let Some(mode) = map.get_mut("hardware_acceleration_mode") {
                if let Some(enabled) = mode.get("enabled").and_then(|v| v.as_bool()) {
                    if !enabled {
                        if let Some(mode) = mode.as_object_mut() {
                            mode.insert("enabled".into(), serde_json::Value::Bool(true));
                            changed = true;
                        }
                    }
                }
            }
            for child in map.values_mut() {
                changed |= strip_disabled_gpu_compositing(child);
            }
            changed
        }
        serde_json::Value::Array(items) => {
            let before = items.len();
            items.retain(|item| item.as_str() != Some(GPU_COMPOSITING_DISABLE));
            let mut changed = items.len() != before;
            for item in items {
                changed |= strip_disabled_gpu_compositing(item);
            }
            changed
        }
        serde_json::Value::String(text) if text.contains(GPU_COMPOSITING_DISABLE) => {
            *text = browser_args_without_disabled_gpu_compositing(text);
            true
        }
        _ => false,
    }
}

#[cfg(windows)]
pub fn install(app: &tauri::AppHandle) {
    clear_disabled_gpu_compositing();
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{Emitter, Manager};
    use webview2_com::NavigationCompletedEventHandler;

    static INSTALLED: AtomicBool = AtomicBool::new(false);
    if INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        INSTALLED.store(false, Ordering::SeqCst);
        return;
    };
    let handle = app.clone();
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let core_for_events = core.clone();
        let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut ok = windows_core::BOOL(1);
            args.IsSuccess(&mut ok)?;
            if ok.as_bool() {
                note_success();
                return Ok(());
            }
            let mut status = Default::default();
            args.WebErrorStatus(&mut status)?;
            match decide(status.0) {
                FailAction::Ignore => {}
                FailAction::GiveUp => {
                    let _ = handle.emit("webview-load-failed", ());
                }
                FailAction::Retry => {
                    let url = page_url(&core_for_events);
                    let app = handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(NAV_RETRY_EVERY_MS));
                        clear_pending();
                        if url.is_empty() {
                            return;
                        }
                        navigate_main(&app, &url);
                    });
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_NavigationCompleted(&handler, &mut token);
        std::mem::forget(handler);
    });
}

#[cfg(windows)]
fn page_url(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> String {
    unsafe {
        let mut ptr = windows_core::PWSTR::null();
        if core.Source(&mut ptr).is_err() || ptr.is_null() {
            return String::new();
        }
        let url = ptr.to_string().unwrap_or_default();
        windows_core::imp::CoTaskMemFree(ptr.as_ptr() as *const _);
        if url.starts_with("http://") || url.starts_with("https://") {
            url
        } else {
            String::new()
        }
    }
}

#[cfg(windows)]
fn navigate_main(app: &tauri::AppHandle, url: &str) {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let target = url.to_string();
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let wide: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
        let _ = core.Stop();
        let _ = core.Navigate(windows_core::PCWSTR(wide.as_ptr()));
    });
}

#[cfg(not(windows))]
pub fn install(_app: &tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_down_server_is_retried_for_four_seconds_and_then_surfaced() {
        assert_eq!(fail_action(12, 0, false), FailAction::Retry);
        assert_eq!(fail_action(12, 3_500, false), FailAction::Retry);
        assert_eq!(fail_action(12, 0, true), FailAction::Ignore);
        assert_eq!(fail_action(12, NAV_RETRY_BUDGET_MS, false), FailAction::GiveUp);
    }

    #[test]
    fn a_canceled_navigation_is_not_a_failed_load() {
        assert_eq!(fail_action(14, 0, false), FailAction::Ignore);
        assert_eq!(fail_action(1, 0, false), FailAction::GiveUp);
    }

    #[test]
    fn one_gpu_exit_does_not_keep_compositing_disabled() {
        assert_eq!(
            browser_args_without_disabled_gpu_compositing(
                "--disable-gpu-compositing --remote-debugging-port=9222"
            ),
            "--remote-debugging-port=9222"
        );
        let mut state = serde_json::json!({
            "hardware_acceleration_mode": { "enabled": false },
            "switches": ["--disable-gpu-compositing", "--other"]
        });
        assert!(strip_disabled_gpu_compositing(&mut state));
        assert_eq!(state["hardware_acceleration_mode"]["enabled"], true);
        assert_eq!(state["switches"], serde_json::json!(["--other"]));
    }
}
