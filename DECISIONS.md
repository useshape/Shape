# Decisions

## Catalog cache stays, but it is per token

The 5 minute memory cache exists because window focus refreshes the account and would otherwise hit `/api/catalog` every time. The bug was that the cache ignored which token produced it. Keying by token fixes account switch and sign-out. Dropping the cache on a tier change covers a plan upgrade that changes tier. A same-tier entitlement change can still lag for 5 minutes. That lag is the cache, not a second bug, and it was left in place.

The on-disk catalog is not stored next to the access token. Copying the token into `localStorage` would duplicate a secret. Sign-out already deletes the stored catalog.

## URL opening still uses `cmd /c start` on Windows

The `open` crate does the same thing on Windows: `cmd /c start` with a quoted argument. Switching crates would not close the newline hole. Rejecting control characters, quotes, and non-http(s)/mailto/tel schemes does. OAuth URLs with `&` stay one quoted argument. `tel:` stays allowed because the editor markdown preview already treats it as external.

## Tool-schema cap moved from 24 to 25

The failing test is a budget, plus a ban list of specialist names. `screenshot_desktop` is not on that ban list. Another test in the same file requires it when the media pack is off. The fresh turn was 13589 bytes, under the 14000 byte cap. Raising the count by one matches the list that is already supposed to ship. A 26th tool or a banned name still fails the test.

## Bun fixtures stay in `tsconfig.json`

`next build` fails typecheck only on `validation/frontier-harness/tasks/bun-sourcemap-leak`. Those files are incomplete on purpose (missing modules, a Bun global). Taking them out of `include` would make the build pass without changing the app. That was not done.

## Message details menu

`hasContextWindowData` in the `||` chain never ran for a real stats object, because `|| shownStats` was already true. It only ran for a missing stats value, where it returns false. Removing that clause does not change when the menu opens. The chart inside the menu still calls `hasContextWindowData`.

## Working tree that was already dirty

These edits were uncommitted on `agent/working-standard` before this audit and were kept: browser welcome no longer waits on a desktop project restore, the full stage is not a drag region, the git intro splash is gone, the composer file lists live in one module, and the model menu distinguishes loading from a search miss. The shell e2e covers the welcome, git empty state, and drag region.

## Not pushed

Local commits are allowed. Nothing was pushed, and no pull request was opened.
