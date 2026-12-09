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
| `npx e2e run tests/shell.e2e.ts` | 9 Dec 2026, 7:50 PM | Exit 0. 5 passed. Reused the server already on `http://127.0.0.1:48921/`. |

The shell journeys that passed: welcome actions with no project, onboarding heading, settings Plan heading, git empty-state copy, and no full-stage drag region.

## Failing before the fix, then passing

`npx vitest run` on the new catalog, icon, and composer tests at 7:45 PM exited 1: 5 failed, 4 passed. Failures were the shared catalog cache, the DeepSeek label for Auto, and `Dockerfile` being rejected.

`cargo test --lib` at 7:49 PM exited 101: 336 passed, 1 failed (`a_fresh_code_turn_does_not_ship_specialist_schemas`, 25 tools against a cap of 24). After the cap change, that test passed, then the full library run passed.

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
- A signed-in or project-open e2e journey.
