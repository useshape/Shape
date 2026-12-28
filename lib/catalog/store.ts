"use client";

import { useSyncExternalStore } from "react";
import {
  catalogModelsAsModelInfo,
  catalogTokenKey,
  FALLBACK_CATALOG,
  fetchCatalog,
  invalidateCatalogCache,
  isModelAllowedInCatalog,
  type ShapeCatalog,
} from "@/lib/catalog";
import type { ModelInfo } from "@/lib/settings/models";

type CatalogState = {
  catalog: ShapeCatalog | null;
  loading: boolean;
  error: string | null;
};

const STORAGE_KEY = "shape.catalog.v1";
/** Long enough to cover a relaunch, short enough that a plan change is not stuck for a day. */
const SHOW_FOR_MS = 30 * 60 * 1000;

function readStoredCatalog(token: string | null): ShapeCatalog | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; token?: unknown; catalog?: ShapeCatalog };
    if (!parsed.catalog?.models?.length || typeof parsed.savedAt !== "number") return null;
    if (Date.now() - parsed.savedAt > SHOW_FOR_MS) return null;
    const storedToken = typeof parsed.token === "string" ? catalogTokenKey(parsed.token) : null;
    if (storedToken !== token) return null;
    return parsed.catalog;
  } catch {
    return null;
  }
}

function writeStoredCatalog(token: string | null, catalog: ShapeCatalog) {
  try {
    if (typeof localStorage === "undefined" || catalog.models.length === 0) return;
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ savedAt: Date.now(), token, catalog }),
    );
  } catch {
    /* private mode */
  }
}

function clearStoredCatalog() {
  try {
    localStorage?.removeItem(STORAGE_KEY);
  } catch {
    /* private mode */
  }
}

function bootCatalog(): CatalogState {
  if (typeof localStorage === "undefined") return { catalog: null, loading: true, error: null };
  try {
    const token = localStorage.getItem("shape-auth-token");
    const remembered = readStoredCatalog(catalogTokenKey(token));
    if (remembered?.models?.length) return { catalog: remembered, loading: false, error: null };
  } catch {
    /* private mode */
  }
  return { catalog: null, loading: true, error: null };
}

let state: CatalogState = bootCatalog();
let generation = 0;

function retryableCatalogError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return !/\(4\d\d\)/.test(message);
}
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function setState(patch: Partial<CatalogState>) {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return state;
}

export function getShapeCatalog(): ShapeCatalog | null {
  return state.catalog;
}

export function getCatalogModels(): ModelInfo[] {
  return catalogModelsAsModelInfo(state.catalog ?? FALLBACK_CATALOG);
}

export function getCatalogProviderOrder(): readonly string[] {
  return state.catalog?.providerOrder ?? FALLBACK_CATALOG.providerOrder;
}

export function getCatalogDefaultEnabledIds(): string[] {
  return (state.catalog ?? FALLBACK_CATALOG).defaultEnabledModelIds ?? [];
}

export function isCatalogModelAllowed(modelId: string): boolean {
  const catalog = state.catalog ?? FALLBACK_CATALOG;
  return isModelAllowedInCatalog(catalog, modelId);
}

export async function refreshShapeCatalog(
  token?: string | null,
  options?: { fresh?: boolean },
): Promise<ShapeCatalog> {
  const gen = ++generation;
  const tokenKey = catalogTokenKey(token);
  const remembered = readStoredCatalog(tokenKey) ?? (state.catalog?.models?.length ? state.catalog : null);
  setState({
    catalog: remembered,
    loading: !remembered?.models?.length,
    error: null,
  });
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const catalog = await fetchCatalog(token, { fresh: options?.fresh !== false });
      if (gen !== generation) return catalog;
      writeStoredCatalog(tokenKey, catalog);
      setState({ catalog, loading: false, error: null });
      try {
        const { getSettings, updateSettingSection } = await import("@/lib/settings");
        const { sanitizeEnabledModels, legacyAutoSettingsPatch } = await import("@/lib/settings/models");
        const ids = catalog.models.map((m) => m.id);
        const current = getSettings().ai;
        const next = sanitizeEnabledModels(
          current.enabledModels,
          ids,
          catalog.defaultEnabledModelIds ?? [],
        );
        const legacy = legacyAutoSettingsPatch(current, catalog.models);
        const enabledChanged = next.length !== current.enabledModels.length || next.some((id, i) => id !== current.enabledModels[i]);
        if (enabledChanged || legacy) {
          updateSettingSection("ai", {
            ...(enabledChanged ? { enabledModels: next } : {}),
            ...legacy,
          });
        }
      } catch {
        /* settings hydrate is best-effort */
      }
      return catalog;
    } catch (err) {
      last = err;
      if (!retryableCatalogError(err) || attempt === 2 || gen !== generation) break;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  if (gen === generation) {
    const message = last instanceof Error ? last.message : "Failed to load catalog";
    setState({
      loading: false,
      error: state.catalog?.models?.length ? null : message,
    });
  }
  throw last instanceof Error ? last : new Error("Failed to load catalog");
}

const SERVER_CATALOG: CatalogState = { catalog: null, loading: true, error: null };

export function useShapeCatalog() {
  return useSyncExternalStore(subscribe, getSnapshot, () => SERVER_CATALOG);
}

export function clearShapeCatalog() {
  generation += 1;
  invalidateCatalogCache();
  clearStoredCatalog();
  setState({ catalog: FALLBACK_CATALOG, loading: false, error: null });
}
