# Decisions

## Catalog cache stays, but it is per token

The 5 minute memory cache exists because window focus refreshes the account and would otherwise hit `/api/catalog` every time. The bug was that the cache ignored which token produced it. Keying by token fixes account switch and sign-out. Dropping the cache on a tier change covers a plan upgrade that changes tier. A same-tier entitlement change can still lag for 5 minutes. That lag is the cache, not a second bug, and it was left in place.

The on-disk catalog stores the token it was fetched with, not a copy of the secret beyond that key. It is not shown until `refreshShapeCatalog` runs with the same token. Sign-out deletes it. A same-token plan change can still lag for 5 minutes.

## URL opening uses ShellExecuteW on Windows

`open_url_external` does not build a `cmd` command line. Windows calls `ShellExecuteW`. macOS and Linux still pass the URL as one argument to `open` or `xdg-open`. Quotes and control characters are rejected, and the scheme must be `http`, `https`, `mailto`, or `tel`. The editor preview uses the same `isExternalHref` and `hrefForExternalOpen` helpers as chat, so a `//` link is opened as `https://...`.

## A fresh hello does not include `screenshot_desktop`

The tool-schema cap stays 24. `screenshot_desktop` was on every hello because it was a core tool. It is now part of the media pack, so a hello does not ship it. The model loads that pack when a desktop capture is actually needed.

## Gitignored harness tasks are outside the app typecheck

`validation/frontier-harness/.gitignore` ignores `tasks/`. Those trees are eval fixtures (`Bun.build`, incomplete variant sources). They are not a sourcemap leak in the desktop app. `tsconfig.json` excludes `validation/frontier-harness/tasks`. After that, `npx tsc --noEmit` exited 0. This does not change product behavior. `next build` was not re-run.

## Stored catalog waits for its token

`localStorage` catalog records include the token they were fetched with. Nothing is shown at startup. `refreshShapeCatalog` shows a stored catalog only when the loaded token matches. A fetch that finishes after `clearShapeCatalog` does not write the memory cache back.

## Signed-out browser journeys

A signed-out home, settings, and git page are covered by onboarding once auth finishes. The earlier shell e2e passed only while auth was still loading. The shell tests now wait for `Authorize your account`. Signed-in settings and the git empty state were checked with mocked account and catalog responses on `http://localhost:3000`, not production.

## Not verified

Opening a real project, sending a chat, and the Tauri window. The browser target has no Tauri `invoke`, so `set_project_path` throws. The Tauri process was not started.

## Dev server origin

e2e uses `http://127.0.0.1:48921`. Next.js blocked dev resources for that host until `allowedDevOrigins` included `127.0.0.1`. The dev server was restarted after that change. This is development configuration.

## Message details menu

`hasContextWindowData` in the `||` chain never ran for a real stats object, because `|| shownStats` was already true. It only ran for a missing stats value, where it returns false. Removing that clause does not change when the menu opens. The chart inside the menu still calls `hasContextWindowData`.

## Not pushed

Local commits are allowed. Nothing was pushed, and no pull request was opened.
