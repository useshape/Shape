# Full application audit

Date: 9 December 2026, 9:15 PM UK. Scope: `C:\Users\User\Desktop\shape-monorepo\shape` only. Branch: `cursor/overnight-audit-0a97`.

Shape is a Tauri 2 desktop app. The UI is Next.js 16 (React 19) on port 48921 in dev. The agent, filesystem, git, and terminal live in `src-tauri`. The website at `website/` owns accounts, billing, and `/api/catalog`. This audit does not change the website.

## Surfaces

| Route | Role |
|---|---|
| `/` | Welcome when no project is open. Chat when `project_path` is set. |
| `/onboarding` | In-app authorize screen. The old second window for this route was removed. |
| `/settings` | Settings. Signed-out visitors see the authorize screen instead. |
| `/git` | Source control. Empty state when no project is open. |
| `/branch` | Branch window. |
| `/popout` | Editor popout. |

Feature folders: `features/agent`, `features/chat`, `features/editor`, `features/git`, `features/settings`, `features/preview`, `features/onboarding`.

## Journeys checked

Signed-out `/`, `/settings`, and `/git` show “Authorize your account” after auth finishes (`tests/shell.e2e.ts`). A signed-in catalog refresh and the git empty state passed against mocked `http://localhost:3000` (`tests/catalog-session.e2e.ts`, 8:21 PM). A recent folder can be listed from `shape:repo-history`. Tapping it in the browser does not open a workspace, because `set_project_path` needs the Tauri bridge (`tests/lib/project-bridge.test.ts` is local and not yet committed).

The Tauri release binary `src-tauri/target/release/app.exe` was started at 9:16 PM UK (process 20760). The window was not driven. No project was opened in it, and no model call was made.

## Model selection

The picker does not offer a row named Auto. `resolveChatModels` drops ids `auto` and `openrouter/auto`. The website still lists an `auto` catalog row, and `defaultFreeModel()` in `website/lib/catalog/models.ts` is the first `minTier: "free"` model that is not that row. Shape now uses the same rule in `defaultFreeModelId`. Saved `auto` is rewritten to that id when the catalog loads. The cloud may still receive the word `auto` from older Rust call sites; the website maps that word to the same free model. See `LEGACY_CODE_AUDIT.md`.

## What is already fixed

Catalog token isolation, ShellExecuteW links, the fresh-turn tool cap of 24, caret jumps, window-drag IPC, the extra onboarding webview, and a reload that canceled itself. Details are in `BUG_TRACKER.md`.
