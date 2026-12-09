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

The Tauri release binary `src-tauri/target/release/app.exe` was already running (process 20760, started 9:16 PM UK). At 9:28 PM UK the window title was Shape. It was not on the welcome screen. The open project was **portfolio**, branch **main**, chat title **New chat**. The composer was empty. The model control read **GLM 5.3 Flash Extra High**, not the word Auto. Opening that menu showed Effort and a Model submenu. The submenu lists **Shape Auto**, then Free Models (DeepSeek V4 Flash, GPT-OSS 20B, Qwen3.7 Flash, and others), then paid providers. The selected row stayed GLM 5.3 Flash. This exe was built before `a37623d`, so the menu still has the Shape Auto row that current source drops when the catalog id is `auto`.

No chat was sent. The release UI talks to `https://www.useshape.org`, and the selected model is GLM 5.3 Flash, which is not the free catalog model. A send would be a production model call.

The usage chip read “3% used this month (Auto)”. That is the monthly Auto pool, not the model name.

## Model selection

The picker does not offer a row named Auto. `resolveChatModels` drops ids `auto` and `openrouter/auto`. The website still lists an `auto` catalog row, and `defaultFreeModel()` in `website/lib/catalog/models.ts` is the first `minTier: "free"` model that is not that row. Shape now uses the same rule in `defaultFreeModelId`. Saved `auto` is rewritten to that id when the catalog loads. The cloud may still receive the word `auto` from older Rust call sites; the website maps that word to the same free model. See `LEGACY_CODE_AUDIT.md`.

## What is already fixed

Catalog token isolation, ShellExecuteW links, the fresh-turn tool cap of 24, caret jumps, window-drag IPC, the extra onboarding webview, and a reload that canceled itself. Details are in `BUG_TRACKER.md`.
