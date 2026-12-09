# Next steps

Date: 9 December 2026, 9:15 PM UK. Order is the audit order, not a calendar.

## In progress

1. Editor. The release window’s model menu still shows a Shape Auto row because that exe predates `a37623d`. Current source drops catalog id `auto`. Next check is the editor preview and whether a saved GLM selection stays a concrete id after a rebuild.
2. Dead UI. Nothing was removed. Close Graph / Close Files in the accessibility tree are panel tab buttons, not a leftover screen. A removal still needs a test that behavior stays the same.

## Open

- Chat send to a live model. Not sent from the release window: the API base is production and the selected model was GLM 5.3 Flash.
- `eslint` `set-state-in-effect` in `git-manager.tsx` (lines 241, 256, 262, 308) and `browse-frame.tsx` (line 70). See TEST_RESULTS. Do not silence them without a behavior test.
- Uncommitted until they pass: `tests/lib/project-bridge.test.ts`, `tests/recent-project.e2e.ts`.
- Rust still sends `"auto"` for editor rewrite and for `proxy_model_id` of a legacy selection. That matches the website. Do not delete it until the website stops accepting the word.
- PKCE against a live website login.

## Done this evening

Caret and drag, idle onboarding webview, reload retry, desktop defaults that follow `defaultFreeModel` (`a37623d`), and a launch of the release binary.
