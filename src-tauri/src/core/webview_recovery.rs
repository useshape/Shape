//! Notify the UI when the Next.js origin fails to load in the webview.
//! Also recover the white sheet left behind when the GPU process dies.

use std::path::PathBuf;

/// Written after the graphics process exits. The next launch composites in
/// software so a laptop GPU that already reset its driver is not asked to
/// do it again. CPU and RAM stay where they were; this is the compositor.
pub fn gpu_failed_before() -> bool {
    gpu_failure_marker().is_file()
}

fn gpu_failure_marker() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("shape").join("webview-gpu-failed")
}

fn note_gpu_failure() {
    let path = gpu_failure_marker();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, b"1");
}

#[cfg(windows)]
pub fn install(app: &tauri::AppHandle) {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    use tauri::{Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::{NavigationCompletedEventHandler, ProcessFailedEventHandler};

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
        let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut ok = windows_core::BOOL(1);
            args.IsSuccess(&mut ok)?;
            if ok.as_bool() {
                return Ok(());
            }
            let _ = handle.emit("webview-load-failed", ());
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_NavigationCompleted(&handler, &mut token);
        std::mem::forget(handler);

        // The page keeps running when the GPU process exits. The window is
        // the white sheet. Reload brings the compositor back. A second death
        // inside a few seconds is left alone so we do not reload forever;
        // the marker makes the next launch use software compositing.
        static LAST_RELOAD_MS: AtomicU64 = AtomicU64::new(0);
        let failed = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            args.ProcessFailedKind(&mut kind)?;
            let gpu = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED;
            let render = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
            if !gpu && !render {
                return Ok(());
            }
            if gpu {
                note_gpu_failure();
            }
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let previous = LAST_RELOAD_MS.load(Ordering::Relaxed);
            if previous != 0 && now.saturating_sub(previous) < 8_000 {
                return Ok(());
            }
            LAST_RELOAD_MS.store(now, Ordering::Relaxed);
            if let Some(core) = sender {
                let _ = core.Reload();
            }
            Ok(())
        }));
        let mut failed_token = 0i64;
        let _ = core.add_ProcessFailed(&failed, &mut failed_token);
        std::mem::forget(failed);
    });
}

#[cfg(not(windows))]
pub fn install(_app: &tauri::AppHandle) {}
