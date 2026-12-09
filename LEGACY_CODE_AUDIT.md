# Legacy code audit

Date: 9 December 2026, 9:15 PM UK.

## Free model versus the word Auto

The website catalog still contains a model row `id: "auto"` (`website/lib/catalog/models.ts`). Billing treats that word, `openrouter/auto`, and every `minTier: "free"` model as the Auto token pool (`isAutoModel` / `usesAutoTokenPool`). `resolveProxyModel("auto")` returns `defaultFreeModel()`, which skips the `auto` row and returns the first real free id.

Shape’s Rust harness still maps the legacy word to `MODEL_FAST` (`deepseek/deepseek-v4-flash`) for local tool choice, and `proxy_model_id` still sends `"auto"` so the website picks the backend (`src-tauri/src/agent/model_router.rs`). `editor_rewrite_model()` still returns `"auto"` on purpose. Those paths were not deleted.

What was wrong on the desktop: settings defaulted to the string `"auto"`, and the settings select only lists real catalog ids, so the control did not match a model. Chat then fell through to the first visible row, which is only the free model when the catalog happens to sort that way.

`defaultFreeModelId` / `resolveDefaultModel` / `legacyAutoSettingsPatch` in `lib/settings/models.ts` follow the website rule. A catalog whose first real free model is `openai/gpt-oss-20b` resolves `auto` to that id, not to a hardcoded DeepSeek slug. `tests/lib/models-keys.test.ts`.

## Other legacy pieces

- The onboarding Tauri window was a second WebView2 created at launch. It is no longer in `tauri.conf.json`. `client-layout.tsx` still closes that label if an old build left it open.
- `freeTierModelIds` from `/api/catalog` still appends `"auto"` and `"openrouter/auto"` after the real free ids (`website/lib/catalog/index.ts`). Desktop code must not treat the first entry of that array as the only free model.
- Shell setting `"auto"`, package manager `"auto"`, and auto-run mode `"auto"` are real modes, not the model id. Leave them.

## What the rebuilt window showed (9:51 PM UK)

`npx tauri build --no-bundle` produced `src-tauri/target/release/app.exe` (file version 1.0.5-nightly). Process 17880. The model menu no longer lists Shape Auto. The selected control is still **GLM 5.3 Flash**. The first Free Models row is **DeepSeek V4 Flash**. The usage chip reads **3% of free usage used**.

The same window showed “Shape 0.0.1 is no longer supported” from `/api/client/compat`. The file version on the exe is not 0.0.1. That mismatch is still open. The file editor was not the front surface.

## Not removed

No dead screen was deleted in this pass. A removal needs a test that behavior stays the same.
