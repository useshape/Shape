# Next steps

Date: 9 December 2026, 9:15 PM UK. Order is the audit order, not a calendar.

## In progress

1. Drive the Tauri window that is already running (process 20760, started 9:16 PM UK) and open one project. A rejected refresh token now signs the session out (`tests/lib/auth-session.test.ts`). PKCE resume and a live website login are still open.
2. Dead UI. Remove a screen only when a test shows the surrounding behavior is unchanged.

## Open

- Chat send to a live model. Do not call one just to mark the box.
- `npx next build` after the harness-task tsconfig exclude.
- `eslint` `set-state-in-effect` hits in git, composer input, and browse. Only fix one if a test shows a real bug.
- Uncommitted files from the project-bridge check: `tests/lib/project-bridge.test.ts`, `tests/recent-project.e2e.ts`. They are not part of the model commit unless that commit includes them on purpose.
- Rust still sends `"auto"` for editor rewrite and for `proxy_model_id` of a legacy selection. That matches the website. Do not delete it until the website stops accepting the word.

## Done this evening

Caret and drag, idle onboarding webview, reload retry, desktop defaults that follow `defaultFreeModel` (`a37623d`), and a launch of the release binary.
