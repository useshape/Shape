# Integration audit

Date: 9 December 2026, 9:15 PM UK.

## Website

Desktop auth and the model list come from `NEXT_PUBLIC_SHAPE_WEBSITE_URL` (local `.env` points at `http://localhost:3000`). Production origin in code is `https://www.useshape.org`.

| Call | Contract |
|---|---|
| `GET /api/catalog` | Models, `freeTierModelIds`, `defaultEnabledModelIds`, `allowedModelIds`. Timeout 8s. |
| `GET /api/account` | Profile and tier. e2e mocks this on localhost:3000. A glob against the app origin does not intercept it. |
| `POST /agent/steer` | Composer credit preview. Same packs must not re-render the textarea. |
| OAuth | PKCE. `shape://auth` and `/auth/callback` focus the main window (`src-tauri/src/lib.rs`). Tokens live in `localStorage` keys `shape-auth-token` and `shape-auth-profile`. |

Catalog memory is keyed by token for 5 minutes. Sign-out bumps an epoch so an in-flight fetch cannot write the previous account back.

## Tauri

`invoke` throws in a normal browser because `__TAURI_INTERNALS__` is missing. `initializeStateBridge` still calls `get_project_state` and `listen`, and those errors are only logged. Project open, git actions, and chat send need the desktop shell.

Windows links use `ShellExecuteW` (`commands::open`). The allow list is `http`, `https`, `mailto`, and `tel`.

## Release window

The rebuilt release binary (process 17880, 9:51 PM UK) was signed in and had portfolio open. It called production `/api/client/compat` and showed a block: the reported client version was 0.0.1, while the exe file version is 1.0.5-nightly. No chat was sent. Orbit images now request `https://api.openverse.org` from the page. The CSP `connect-src` already allows `https:`.

## Not exercised against a live website

No production token was used. Catalog e2e used a mocked account. Chat send was not called. OAuth was not completed in a browser against the local website in this pass.
