# Test results

Times are UK (GMT). Commands were run in `C:\Users\User\Desktop\shape-monorepo\shape`.

## Passing

| Command | When | Result |
|---|---|---|
| `npx vitest run` | 9 Dec 2026, 7:50 PM | Exit 0. 91 files, 525 tests passed. |
| `npx vitest run tests/lib/catalog-cache.test.ts tests/lib/provider-icon.test.tsx tests/features/composer-files.test.ts tests/lib/external-link.test.ts` | 9 Dec 2026, 7:46 PM | Exit 0. 13 tests passed, after they had failed on the old code. |
| `npx vitest run tests/features/chat-markdown.test.tsx tests/features/browse-image.test.ts` | 9 Dec 2026, 7:49 PM | Exit 0. 4 tests passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=8` | 9 Dec 2026, 7:50 PM | Exit 0. 337 passed, 0 failed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib commands::open::` | 9 Dec 2026, 7:47 PM | Exit 0. 2 passed. |
| `npx vitest run tests/lib/catalog-cache.test.ts tests/lib/external-link.test.ts` | 9 Dec 2026, 8:21 PM | Exit 0. 10 tests passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib commands::open::` | 9 Dec 2026, 8:14 PM | Exit 0. 2 passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=8` | 9 Dec 2026, 8:15 PM | Exit 0. 337 passed, including the fresh-turn cap of 24. |
| `npx tsc --noEmit --pretty false --incremental false` | 9 Dec 2026, 8:15 PM | Exit 0, after excluding `validation/frontier-harness/tasks`. |
| `npx e2e run tests/shell.e2e.ts tests/catalog-session.e2e.ts` | 9 Dec 2026, 8:21 PM | Exit 0. 7 passed, on a dev server restarted at 8:18 PM. |
| `npx vitest run tests/lib/input-jitter.test.ts tests/lib/composer-scroll.test.ts` | 9 Dec 2026, 8:31 PM | Exit 0. 9 tests passed. |
| `npx vitest run tests/lib/startup-windows.test.ts` | 9 Dec 2026, 8:34 PM | Exit 0. 1 passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib browser::webview_debug::` | 9 Dec 2026, 8:34 PM | Exit 0. 1 passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib webview_recovery::` | 9 Dec 2026, 8:37 PM | Exit 0. 2 passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib a_posted_controller_reload` | 9 Dec 2026, 8:37 PM | Exit 0. 1 passed. |
| `npx vitest run` on the chat, agent, jitter, and startup-window files listed in the command | 9 Dec 2026, 8:38 PM | Exit 0. 14 files, 90 tests passed. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=8` | 9 Dec 2026, 8:38 PM | Exit 0. 341 passed, 0 failed. |
| `npx vitest run tests/lib/models-keys.test.ts tests/usage-display.test.ts` | 9 Dec 2026, 9:15 PM | Exit 0. 15 tests passed. |
| `npx vitest run tests/lib/auth-session.test.ts` | 9 Dec 2026, 9:17 PM | Exit 0. 2 tests passed. |
| `npx tsc --noEmit --pretty false --incremental false` | 9 Dec 2026, 9:28 PM | Exit 0. No type errors. |
| `npx eslint` on `features/chat/ui/composer/input.tsx`, `features/git/ui/manager/git-manager.tsx`, `features/chat/ui/blocks/browse-frame.tsx` | 9 Dec 2026, 9:30 PM | Exit 1. 13 errors, 12 warnings. Five are `react-hooks/set-state-in-effect` (four in the git manager, one in the browse frame spring). Not rewritten: the git highlight is set together with the section from each caller, and the browse `setPos` is the spring step. No failing behavior was reproduced. |
| `npx vitest run tests/features/chat-markdown.test.tsx tests/lib/external-link.test.ts` | 9 Dec 2026, 9:30 PM | Exit 0. 6 tests passed. |
| `npx vitest run tests/lib/orbit-images-route.test.ts tests/usage-display.test.ts` | 9 Dec 2026, 9:43 PM | Exit 0. 10 tests passed. |
| `npx tauri build --no-bundle --ignore-version-mismatches` | 9 Dec 2026, 9:51 PM | Exit 0. Local release binary only. No installer. `next build` succeeded after the orbit route was removed. |

The signed-in catalog test mocked `http://localhost:3000/api/account` and `/api/catalog`. It showed `Audit User` and stored `audit-model` with `e2e-audit-token`. The signed-in git test showed the empty-project message. Signed-out shell tests show `Authorize your account`.

## Corrected

The 7:50 PM shell run (5 passed) was against a server that still had auth loading. On the restarted server those assertions failed: signed-out `/` and `/settings` are the onboarding gate, not the welcome actions or the Plan heading.

Raising the tool cap to 25 was reverted. `screenshot_desktop` moved to the media pack. The fresh-turn test passes at 24.

## Not green / not run this pass

- `npx next build` was not re-run after the tsconfig exclude.
- Opening a real project failed in the browser: `set_project_path` throws without Tauri. No passing test claims it opened.
- Chat send and the Tauri window were not run.

## Failing before the fix, then passing

`npx vitest run` on the new catalog, icon, and composer tests at 7:45 PM exited 1: 5 failed, 4 passed. Failures were the shared catalog cache, the DeepSeek label for Auto, and `Dockerfile` being rejected.

`cargo test --lib` at 7:49 PM exited 101: 336 passed, 1 failed (`a_fresh_code_turn_does_not_ship_specialist_schemas`, 25 tools against a cap of 24). The later pass moved `screenshot_desktop` into the media pack and kept the cap at 24.

An earlier full Vitest run at 7:47 PM, while `tsc` and Cargo were also running, exited 1: 524 passed, 1 failed. `renders a mermaid fence as a code block` hit the 5000ms timeout. The same test passed in 380ms when run on its own, and the later full run passed 525. Treated as load, not a product failure.

## Not green

| Command | When | Result |
|---|---|---|
| `npx tsc --noEmit --pretty false --incremental false` | 9 Dec 2026, 7:50 PM | Exit 2. No errors in app sources after the `search.tsx` and `item.tsx` fixes. 20 errors remain, all under `validation/frontier-harness/tasks/bun-sourcemap-leak` (`Cannot find name 'Bun'`, missing fixture modules). |
| `npx next build` | 9 Dec 2026, 7:50 PM | Exit 1. `Compiled successfully in 19.9s`, then the same Bun fixture type errors. `Failed to type check.` |
| `npx eslint` on the edited files | 9 Dec 2026, 7:47 PM | Exit 1. 13 errors, 16 warnings. The errors are existing `react-hooks/set-state-in-effect` findings, not the new tests. |

## Not run

- `npm run test` and `npm run test:all` (Vitest and `cargo test --lib` were run directly; the preview runtime build was not repeated).
- `cargo test` for the binary target and integration tests outside `--lib`.
- Chat send, the Tauri window, and a completed project open.
