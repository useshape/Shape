# Refactoring log

Date: 9 December 2026, 9:15 PM UK. Each row kept behavior or replaced a legacy id with the catalog free model. Tests ran before the commit.

| Change | Why it is safe | Test |
|---|---|---|
| Letter keydown no longer samples the caret. Height measurement restores the selection. Window chrome syncs once after a resize burst. | Stops a mid-keystroke re-render and per-frame IPC. Ghost accept still samples the caret. | `tests/lib/input-jitter.test.ts` |
| Startup windows are `main` only. Debug browser flags omit `--site-per-process`. | Drops a hidden webview and extra renderers. The ram-debug sampler still logs every 10s. | `tests/lib/startup-windows.test.ts`, `browser::webview_debug` |
| A posted WebView2 reload does not also call `location.reload()`. Connection failures retry for 4s. | The second reload was canceling the first. Status 14 stays ignored. | `webview_recovery` tests, `a_posted_controller_reload` |
| Saved model `auto` resolves to the first real free catalog model. | Same rule as website `defaultFreeModel`. Concrete ids are unchanged. The word is still accepted as input. | `tests/lib/models-keys.test.ts` |
| A 400 or 401 from the refresh endpoint signs the session out. A network error does not. | The old tokens were left in place, so the UI stayed signed in. | `tests/lib/auth-session.test.ts` |
| Orbit photos call Openverse directly. | The API route blocked `next build` under `output: export`. | `tests/lib/orbit-images-route.test.ts` |
| Free-usage chip text does not say Auto. | The rebuilt window shows “3% of free usage used”. | `tests/usage-display.test.ts` |

No drive-by rename of shell `"auto"`, auto-run, or the Rust proxy id.

The 9:28 PM window pass did not change code. `tsc --noEmit` was clean. The `set-state-in-effect` errors were left in place.
