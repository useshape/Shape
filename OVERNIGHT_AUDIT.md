# Overnight audit

Date: 9 December 2026, evening, UK time. Branch at start: `agent/working-standard` (`33d5d5a`). Scope: the `shape` folder only.

## What was inspected

- Git history on this branch, including `33d5d5a` (finished replies, tool rows, chat tabs) and the uncommitted working tree that was already present.
- Chat composer file filter, model menu, catalog fetch, provider marks, markdown and GitHub links, the Windows external-URL opener, browse screenshot sources, the message details menu, and the agent tool schema list.
- Desktop shell in the browser via e2e.com: welcome, onboarding, settings, git with no project, and the title-bar drag region.
- Local Cursor transcripts under `C:\Users\User\.cursor\projects\c-Users-User-Desktop-shape-monorepo\agent-transcripts\`. The compaction index for the latest thread is mostly website work (homepage, pricing, onboarding). It does not describe the bugs fixed here. Transcript folders for `c-Users-User-Desktop-shape-monorepo-Shape` exist; the uuid paths listed as files could not be opened as text.

## Outcome

Bugs that were reproduced now have regression tests and fixes. See `BUG_TRACKER.md`. The app's Vitest suite and the Rust library tests pass. `next build` compiles, then stops in typecheck on the Bun validation fixtures. Those fixtures were already outside the desktop app.

## Left unverified

- Tauri window, a real project folder, a signed-in catalog refresh, and sending a chat. The e2e target is the browser on port 48921, which has no desktop project.
- `npm run test` (it builds the preview runtime before Vitest). Vitest itself was run with `npx vitest run`.
- A full `npx eslint` of the repo. A scoped lint of edited files still reports existing `set-state-in-effect` warnings in components this audit did not introduce.
