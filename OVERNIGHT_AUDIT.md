# Overnight audit

Date: 9 December 2026, evening, UK time. Branch at start: `agent/working-standard` (`33d5d5a`). Scope: the `shape` folder only.

## What was inspected

- Git history on this branch, including `33d5d5a` (finished replies, tool rows, chat tabs) and the uncommitted working tree that was already present.
- Chat composer file filter, model menu, catalog fetch, provider marks, markdown and GitHub links, the Windows external-URL opener, browse screenshot sources, the message details menu, and the agent tool schema list.
- Desktop shell in the browser via e2e.com: welcome, onboarding, settings, git with no project, and the title-bar drag region.
- Local Cursor transcripts under `C:\Users\User\.cursor\projects\c-Users-User-Desktop-shape-monorepo\agent-transcripts\`. The compaction index for the latest thread is mostly website work (homepage, pricing, onboarding). It does not describe the bugs fixed here. Transcript folders for `c-Users-User-Desktop-shape-monorepo-Shape` exist; the uuid paths listed as files could not be opened as text.

## Outcome

Bugs that were reproduced now have regression tests and fixes. See `BUG_TRACKER.md`. The app's Vitest suite and the Rust library tests pass. `next build` compiles, then stops in typecheck on the Bun validation fixtures. Those fixtures were already outside the desktop app.

## Second pass

The first write-up overstated a few fixes. Windows links use `ShellExecuteW`, not a quoted `cmd` line. The editor uses the same link helper as chat. A stored catalog is not shown until the loaded token matches, and a fetch that finishes after sign-out does not refill memory. `screenshot_desktop` is a media-pack tool again, and the fresh-turn cap is 24. `tsc` is clean because gitignored `validation/frontier-harness/tasks` are excluded from the app program. That is not a product fix.

e2e was re-run on a dev server started at 8:18 PM UK time, after `allowedDevOrigins` included `127.0.0.1`. Signed-in catalog refresh and the signed-in git empty state passed. A real project was not opened. Chat send and the Tauri window were not run.

## Left unverified

- Opening a project. The browser target has no Tauri `invoke`, so `set_project_path` throws. Seeding `C:\Users\User\Desktop\shape-monorepo\shape` as a recent folder did not reach a workspace.
- Sending a chat.
- The Tauri window. It was not started.
- `npx next build` after the tsconfig exclude.
