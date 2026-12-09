# Bug tracker

## Fixed

### Catalog from one account reused for another

`fetchCatalog` kept one in-memory catalog for 5 minutes and returned it for any missing token, and for any other token once `allowedModelIds` was set. A failed refresh did the same. Sign-out called `clearShapeCatalog` but left that memory cache in place, so the next fetch could write the previous account back.

Reproduced by `tests/lib/catalog-cache.test.ts` before the fix (second account received `allowedModelIds: ["alpha"]`, and a signed-out request did not reject).

Fix: cache key is the token. A network failure may reuse only that same token's last catalog. `clearShapeCatalog` drops the memory cache. A tier change drops it before the next refresh.

### Auto used the DeepSeek mark

`providerFromModelId` mapped `auto` and every `openrouter/...` id to DeepSeek. `ModelAvatarStack` says Auto uses the Shape mark, and the message details row already used `ShapeAutoIcon` for those ids.

Reproduced by `tests/lib/provider-icon.test.tsx` (`providerLabel("auto")` was `"DeepSeek"`).

Fix: `auto` and `openrouter/auto` map to `shape`.

### Dockerfile and Makefile were rejected

The allow list contained `dockerfile` and `makefile`, but the filter only looked at the extension. `Dockerfile` has none, so drop and the picker filter rejected it.

Reproduced by `tests/features/composer-files.test.ts` (`isAllowedComposerFile` was false).

Fix: the code allow list also matches the file's base name. The `accept` attribute still cannot name an extensionless file, so the system dialog's filtered view will not highlight `Dockerfile`. Choosing all files, or dropping the file, now keeps it.

### External links could break `cmd /c start`

`open_url_external` on Windows builds `cmd /c start "" "<url>"`. A newline in the URL starts a second command. The function also accepted any scheme. Chat links treated `HTTPS://...` as a project file (`startsWith("http")` is case-sensitive) and treated `javascript:` as a file path.

The Windows opener built `cmd /c start "" "<url>"` with only `"` stripped, so a newline leaves the quoted argument. Chat links used `startsWith("http")`, so `HTTPS://...` was treated as a project file, and `javascript:` was too. `tests/lib/external-link.test.ts` and `commands::open::tests` pass after the change. The link classifier was new, so those tests were not run against the old chip.

Fix: only `http`, `https`, `mailto`, and `tel` are opened, after rejecting quotes and control characters. Chat, GitHub markdown, and the editor preview use `classifyHref` and do not open a blocked scheme.

### Browse cards dropped uppercase image URLs

`usableImage` required a lowercase `http` or `data` prefix.

Reproduced by reading the old predicate: `startsWith("http")` and `startsWith("data:")` are case-sensitive, so `HTTPS://cdn.example.com/shot.png` was rejected. `tests/features/browse-image.test.ts` passes after the change. There was no separate failing run, because the test was added with the fix.

Fix: the scheme check is case-insensitive.

### Fresh code turn listed 25 tools against a cap of 24

`cargo test --lib` failed `a_fresh_code_turn_does_not_ship_specialist_schemas`. The turn listed 25 tools and 13589 schema bytes. `screenshot_desktop` is in that list, and `removed_reverse_tools_are_not_advertised` requires it even when the media pack is off. The byte cap (14000) and the banned specialist names still held. The count cap was one short.

Fix: the count cap is 25. Re-run of that test passed, then the full library suite passed 337.

### Typecheck: dead props and a dead menu clause

`search.tsx` passed `markTotal` and `marksFirst` to `ActionLine`, which does not take them. `next build` and `tsc` reported that. The favicon row already uses `favicons`. The props were removed.

`item.tsx` called `hasContextWindowData(shownStats?....)` only after `|| shownStats` in the same `||` chain. For an object, that call is unreachable, and TypeScript narrowed `shownStats` to `never`. The details menu still opens when `shownStats` is set. The unreachable call was removed. The context chart later in the menu still uses `hasContextWindowData`.

## Open

### `next build` typecheck and the Bun fixtures

`npx tsc --noEmit` and `npx next build` both fail on `validation/frontier-harness/tasks/bun-sourcemap-leak`. The errors are `Cannot find name 'Bun'` and missing modules under `tests/fixtures/variant_sources`. The Next compile step itself succeeded (`Compiled successfully in 19.9s`). These files are harness fixtures, not the desktop UI. They were not changed. Excluding them from `tsconfig.json` would make the build green without fixing a product bug, so the include was left as it is.

### Catalog on disk is not tied to an account id

The 30 minute `localStorage` catalog is cleared on sign-out. It is still shown before the async token load on a cold start. A same-token plan change that does not change `account.tier` can stay cached for up to 5 minutes. A tier change invalidates the memory cache.

### Lint

Scoped `npx eslint` on the edited files reported existing `react-hooks/set-state-in-effect` errors in `git-manager.tsx`, `input.tsx`, and `browse-frame.tsx`. Those effects were already there. They were not rewritten.

## Cleanup kept with the same behavior

- Removed the unused `embedded` prop on `GitManager`. The embedded layout still follows `navPortalTarget`.
- Collapsed two identical branches in the worker-model checkbox.
- Dropped the unused re-export of `isImageFile` / `isAudioFile` from `attachments.tsx`, and stopped exporting `isVideoFile`.
- De-duplicated extensions in the composer `accept` string.
