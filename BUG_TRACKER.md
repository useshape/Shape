# Bug tracker

## Fixed

### Typing froze and the caret jumped, and window drag stuttered

A letter keydown read `selectionStart` and called `setCaret` before the character was in the value. That re-rendered the controlled textarea mid-keystroke, so the caret jumped. Measuring the composer height sets `height: auto`, and WebView2 drops the selection when that happens. The steer preview also stored a new packs object every 500ms even when the flags had not changed, which rendered the composer again.

Dragging the window fired `tauri://resize` every frame. Each event asked the OS if the window was maximized and updated titlebar width, so the drag stuttered.

`tests/lib/input-jitter.test.ts` (5 tests): a letter does not sample the caret, height measurement restores a moved caret, identical steer packs do not count as a change, and a burst of 30 resizes runs one chrome sync. Also `tests/lib/composer-scroll.test.ts`.

### Idle WebView2 stayed up for a window the app no longer uses

Tauri created a second webview at process start for the legacy onboarding window (`visible: false`, `/onboarding/`). That window shares the WebView2 browser process and adds a renderer, which is the extra `msedgewebview2` process in an idle ram-debug line. Debug builds also passed `--site-per-process`, so each origin kept its own renderer. The 10s `ram-debug.log` sampler is unchanged.

`tests/lib/startup-windows.test.ts` expects the configured windows to be `main` only. `browser::webview_debug::tests::debug_inspector_does_not_force_a_renderer_per_site` expects the inspector flags to omit `--site-per-process`.

### Reload stayed blank until the process restarted

`reload_main` posted `CoreWebView2.Reload` and then, because `with_webview` returns before that callback runs, also ran `location.reload()`. The second navigation cancels the first (`WebErrorStatus` 14). The view stays blank, and another reload does the same thing. A failed load also never tried the server again, so a blip that cleared in a few seconds still needed a full restart.

A posted controller reload is the only reload. Connection failures (status 6, 7, 9–13) navigate again every 500ms until 4 seconds, then the reconnect event fires. A canceled navigation is ignored.

`core::webview_recovery::tests` (2) and `core::diagnostics::tests::a_posted_controller_reload_does_not_also_reload_the_script`.

### Settings default was the legacy Auto id

The website’s free model is `defaultFreeModel()`: the first catalog model with `minTier === "free"` whose id is not `auto` or `openrouter/auto`. Shape settings stored `"auto"`, and the settings select only lists real ids, so the control matched nothing. Chat then used the first visible row.

`defaultFreeModelId` uses that same rule. `legacyAutoSettingsPatch` rewrites a saved `auto` default, subagent default, and subagent list when the catalog loads. A catalog that lists `auto` and then `openai/gpt-oss-20b` resolves to `openai/gpt-oss-20b`, not a hardcoded DeepSeek id. `tests/lib/models-keys.test.ts` (15 tests with `tests/usage-display.test.ts` at 9:15 PM UK). The Rust proxy still accepts the word `auto` and the website maps it.

### Desktop export could not build

`/api/orbit-images` fetched Openverse on each request. `output: export` cannot prerender that. The empty-state orbit now calls Openverse from the client. `tests/lib/orbit-images-route.test.ts`.

### Free-usage chip said Auto

The previous release binary named the meter “3% used this month (Auto)”. `freeUsageMeter` says “3% used” and “3% of free usage used”. The rebuilt window’s chip is “3% of free usage used”. `tests/usage-display.test.ts` rejects Auto and “this month” on that chip.

### A rejected refresh token left the session signed in

`refreshShapeAccessToken` caught every failure and returned null, including HTTP 400 and 401. The old access token and refresh token stayed in `localStorage`, so the app still looked signed in. A network error still keeps the session. `sessionAfterRefreshFailure` decides that. `tests/lib/auth-session.test.ts` (2 tests, 9:17 PM UK). The store calls it and clears the token, refresh token, cached profile, and catalog on sign-out.

### Catalog from one account reused for another

`fetchCatalog` kept one in-memory catalog for 5 minutes and returned it for any missing token, and for any other token once `allowedModelIds` was set. A failed refresh did the same. Sign-out called `clearShapeCatalog` but left that memory cache in place, so the next fetch could write the previous account back.

Reproduced by `tests/lib/catalog-cache.test.ts` before the fix (second account received `allowedModelIds: ["alpha"]`, and a signed-out request did not reject).

Fix: the memory cache is keyed by token, and `invalidateCatalogCache` bumps an epoch so a request that finishes after `clearShapeCatalog` does not write the cache back. `tests/lib/catalog-cache.test.ts` covers that in-flight case. A stored catalog is not shown until `refreshShapeCatalog` is called with the same token that was saved with it. A record with no token is ignored. The module no longer paints `localStorage` at startup.

### Auto used the DeepSeek mark

`providerFromModelId` mapped `auto` and every `openrouter/...` id to DeepSeek. `ModelAvatarStack` says Auto uses the Shape mark, and the message details row already used `ShapeAutoIcon` for those ids.

Reproduced by `tests/lib/provider-icon.test.tsx` (`providerLabel("auto")` was `"DeepSeek"`).

Fix: `auto` and `openrouter/auto` map to `shape`.

### Dockerfile and Makefile were rejected

The allow list contained `dockerfile` and `makefile`, but the filter only looked at the extension. `Dockerfile` has none, so drop and the picker filter rejected it.

Reproduced by `tests/features/composer-files.test.ts` (`isAllowedComposerFile` was false).

Fix: the code allow list also matches the file's base name. The `accept` attribute still cannot name an extensionless file, so the system dialog's filtered view will not highlight `Dockerfile`. Choosing all files, or dropping the file, now keeps it.

### External links

Windows `open_url_external` uses `ShellExecuteW`. It does not build a `cmd` command line. Quotes and control characters are still rejected, and the scheme must be `http`, `https`, `mailto`, or `tel`. `cargo test --lib commands::open` passed those checks (2 tests).

Chat, GitHub markdown, and the editor preview share `classifyHref` / `isExternalHref` / `hrefForExternalOpen`. A protocol-relative `//` link is web, and the editor opens `https:` plus that link. `tests/lib/external-link.test.ts` covers the classifier. Those tests were added with the helper, not run against the old chip.

### Browse cards dropped uppercase image URLs

`usableImage` required a lowercase `http` or `data` prefix.

Reproduced by reading the old predicate: `startsWith("http")` and `startsWith("data:")` are case-sensitive, so `HTTPS://cdn.example.com/shot.png` was rejected. `tests/features/browse-image.test.ts` passes after the change. There was no separate failing run, because the test was added with the fix.

Fix: the scheme check is case-insensitive.

### Fresh hello included `screenshot_desktop`

`a_fresh_code_turn_does_not_ship_specialist_schemas` failed when the turn listed 25 tools. `screenshot_desktop` was a core tool, so it shipped on a hello even with the media pack off. The cap was put back to 24. `screenshot_desktop` is now in the media pack, and the pack guide no longer says it is already listed. `reverse_and_mod_tools_are_not_offered` expects it to be absent when media is off. Those three schema tests passed, then `cargo test --lib` passed 337.

### Typecheck: dead props and a dead menu clause

`search.tsx` passed `markTotal` and `marksFirst` to `ActionLine`, which does not take them. `next build` and `tsc` reported that. The favicon row already uses `favicons`. The props were removed.

`item.tsx` called `hasContextWindowData(shownStats?....)` only after `|| shownStats` in the same `||` chain. For an object, that call is unreachable, and TypeScript narrowed `shownStats` to `never`. The details menu still opens when `shownStats` is set. The unreachable call was removed. The context chart later in the menu still uses `hasContextWindowData`.

## Open

### Project open, chat send, and the Tauri window

On the fresh dev server, a signed-out `/` is the onboarding gate (`Authorize your account`), not the welcome actions. Opening a folder calls `set_project_path`, which throws in the browser because there is no Tauri invoke. A journey that seeded `C:\Users\User\Desktop\shape-monorepo\shape` as a recent folder never reached an open workspace. Chat send was not run. The Tauri window was not started.

Signed-in catalog refresh did run, against mocks, not production. `tests/catalog-session.e2e.ts` passed: the settings page showed `Audit User`, and `shape.catalog.v1` contained `audit-model` and `e2e-audit-token`. The same file opened `/git` while signed in and saw `Open a project in Shape to use Git Manager.`

### Typecheck scope

The Bun errors were gitignored eval fixtures under `validation/frontier-harness/tasks`, not a sourcemap leak in the app. `tsconfig.json` excludes that directory. `npx tsc --noEmit` exited 0 again at 9:28 PM UK. `next build` was still not re-run.

### Same-token catalog lag

A plan change that keeps the same token can still use the 5 minute memory cache. A tier change still drops that cache before refresh.

### Lint

`react-hooks/set-state-in-effect` on `git-manager.tsx` (four) and `browse-frame.tsx` (one) was run again at 9:30 PM UK, with 13 errors and 12 warnings across those files plus `input.tsx`. They were not rewritten. No incorrect state update was reproduced. The release window at 9:28 PM already had project `portfolio` open. Its model control showed GLM 5.3 Flash, and the model submenu still listed Shape Auto because that exe predates the free-model commit.

## Cleanup kept with the same behavior

- Removed the unused `embedded` prop on `GitManager`. The embedded layout still follows `navPortalTarget`.
- Collapsed two identical branches in the worker-model checkbox.
- Dropped the unused re-export of `isImageFile` / `isAudioFile` from `attachments.tsx`, and stopped exporting `isVideoFile`.
- De-duplicated extensions in the composer `accept` string.
