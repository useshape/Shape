# Performance audit

Date: 9 December 2026, 9:15 PM UK.

## Input and window

Typing called `setCaret` on keydown, before the character existed, and re-rendered the controlled textarea. Measuring composer height sets `height: auto`, which drops the caret in WebView2. Both are fixed (`330ee7b`).

Dragging the window emitted `tauri://resize` every frame. Each event asked the OS if the window was maximized and updated titlebar width. Sync now waits 150ms after the last event.

The steer preview waits 500ms, then skips `setState` when the pack flags are unchanged.

## Idle WebView2

An idle log the user kept showed about six `msedgewebview2` processes and ~200MB. Tauri was creating a second hidden onboarding webview at process start, and debug builds added `--site-per-process`. Both are gone (`2b49914`). The 10s `ram-debug.log` sampler in `src-tauri/src/core/ram_debug.rs` is still on by default (`SHAPE_RAM_DEBUG=0` turns it off). It walks child processes so the log can show WebView2 cost. That walk was not removed.

A diagnostics heartbeat still runs every 5s so a frozen window can be told from a quiet one. That timer is intentional.

Live working-set numbers were not measured after the window removal. `bun run test:idle` needs a running `Shape.exe` and at least five minutes.

## Reload

`reload_main` posted `CoreWebView2.Reload` and then also ran `location.reload()`, which canceled the navigation. Connection failures now retry every 500ms for 4 seconds (`7b6125f`).

## Release window

The 9:51 PM rebuild did not include a new memory sample. The model menu opened and was closed without a send. `next build` compiled in about 7 seconds once the orbit route was gone. The Rust release compile reused `src-tauri/target`.

## Not measured

`npx next build` was not re-run after the tsconfig exclude. No Tauri CPU profile. No Lighthouse pass. The app is a desktop shell, not a public web page.
