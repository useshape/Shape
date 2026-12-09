---
name: overnight-audit
description: >-
  Audits the Shape desktop app (the shape folder only) for bugs in features,
  journeys, APIs, data, auth, forms, errors, jobs, config, accessibility,
  security, performance, and tests. Use when asked for an overnight audit,
  a full Shape app review, or to update OVERNIGHT_AUDIT.md, BUG_TRACKER.md,
  TEST_RESULTS.md, or DECISIONS.md.
---

# Overnight audit

Work only in `shape/`. Do not edit `website/`. Do not push, open a PR, deploy, commit secrets, or touch production data. Local commits are allowed only when nothing is pushed.

## Loop

1. Read `OVERNIGHT_AUDIT.md`, `BUG_TRACKER.md`, `TEST_RESULTS.md`, and `DECISIONS.md` before looking for new work.
2. Review `git log` and `git status`. Open local Cursor agent transcripts only when the files exist and can be read. Say so when they cannot. Do not invent prior chats.
3. Run the checks below and record the real command, exit code, and counts. A check that was not run is unverified.
4. Reproduce a bug with a failing test or a repeated manual step before changing product code. Then make the smallest permanent fix, add a regression test, and re-run that test.
5. Do not add empty `catch` blocks, disable a feature to go green, or rewrite code whose behavior is not already understood.
6. After a behavior is understood, remove dead code and duplication in that area only. Re-test. Behavior stays the same.
7. Update the four markdown files with what was found, fixed, run, and left unverified.
8. Stop when the next change would be speculative.

## Checks

From `shape/`:

```bash
npx vitest run
npx tsc --noEmit --pretty false --incremental false
npx eslint
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=8
npx e2e run tests/shell.e2e.ts
```

`npm run test` also builds the preview runtime before Vitest. `npm run test:all` adds the Rust suite. Prefer those when the machine can finish them. e2e.com drives `e2e.config.ts` (desktop target, `http://127.0.0.1:48921`). Read the e2e tool schema before calling it. Add a journey to `tests/*.e2e.ts` only after walking it.

## Records

- `OVERNIGHT_AUDIT.md` — what was inspected and the outcome
- `BUG_TRACKER.md` — each bug, how it was reproduced, and whether it is fixed
- `TEST_RESULTS.md` — commands and actual results
- `DECISIONS.md` — why a fix or a non-fix was chosen

Commit on a local branch with subject `area: what changed`. Do not push.
