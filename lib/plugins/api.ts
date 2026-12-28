import { ShapeApiError, shapeApiFetch } from "@/lib/cloud/api";
import { getShapeAccessToken } from "@/lib/cloud/store";

export type PluginRow = {
    id: string;
    name: string;
    description: string;
    category: string;
    toolkit: string;
    connected: boolean;
    logo: string | null;
};

export type PluginToolHint = {
    slug: string;
    name: string;
    description: string;
};

type PluginsCache = {
    plugins: PluginRow[];
    configured: boolean;
    at: number;
};

const TTL_MS = 10 * 60 * 1000;
/** Focus and the open plugins page reuse a catalog fetched inside this window. */
export const PLUGINS_FOCUS_REFRESH_MS = 30_000;
/** How often the plugins page re-reads the server while it is open. */
export const PLUGINS_PAGE_REFRESH_MS = 30_000;
let pluginsCache: PluginsCache | null = null;
const toolsCache = new Map<string, { tools: PluginToolHint[]; at: number }>();
const listeners = new Set<() => void>();
let catalogWatchStarted = false;
/** Latest catalog request. Older responses must not replace a newer snapshot. */
let fetchSeq = 0;
let pluginsInflight: Promise<{ plugins: PluginRow[]; configured: boolean }> | null = null;

function emitPlugins() {
    for (const listener of listeners) listener();
}

/** Re-render surfaces that show `connected` after a catalog fetch. */
export function subscribePlugins(listener: () => void): () => void {
    listeners.add(listener);
    watchPluginCatalog();
    return () => {
        listeners.delete(listener);
    };
}

/**
 * Drop the catalog when the window comes back. A plugin linked on the website
 * otherwise stays stale for the cache TTL until something calls `force`.
 */
export function watchPluginCatalog() {
    if (catalogWatchStarted || typeof window === "undefined") return;
    catalogWatchStarted = true;
    const drop = () => {
        if (document.visibilityState === "hidden") return;
        if (!getShapeAccessToken()) return;
        if (pluginsCache && Date.now() - pluginsCache.at < PLUGINS_FOCUS_REFRESH_MS) return;
        invalidatePluginsCache();
        void fetchPlugins({ force: true }).catch(() => {});
    };
    window.addEventListener("focus", drop);
    document.addEventListener("visibilitychange", drop);
}

function tokenOrThrow(): string {
    const token = getShapeAccessToken();
    if (!token) throw new ShapeApiError("Sign in to Shape to use plugins.", 401);
    return token;
}

export function peekPluginsCache(): { plugins: PluginRow[]; configured: boolean } | null {
    if (!pluginsCache) return null;
    return { plugins: pluginsCache.plugins, configured: pluginsCache.configured };
}

export function invalidatePluginsCache(toolkit?: string) {
    pluginsCache = null;
    fetchSeq += 1;
    pluginsInflight = null;
    if (toolkit) toolsCache.delete(toolkit.toLowerCase());
    else toolsCache.clear();
}

export async function fetchPlugins(opts?: { force?: boolean }): Promise<{
    plugins: PluginRow[];
    configured: boolean;
}> {
    const now = Date.now();
    if (!opts?.force && pluginsCache && now - pluginsCache.at < TTL_MS) {
        return { plugins: pluginsCache.plugins, configured: pluginsCache.configured };
    }
    if (pluginsInflight) return pluginsInflight;
    const seq = ++fetchSeq;
    const request = shapeApiFetch<{ plugins: PluginRow[]; configured: boolean }>("/plugins", {
        token: tokenOrThrow(),
    }).then((data) => {
        if (seq !== fetchSeq) return peekPluginsCache() ?? data;
        pluginsCache = { plugins: data.plugins, configured: data.configured, at: Date.now() };
        emitPlugins();
        return data;
    }).finally(() => {
        if (pluginsInflight === request) pluginsInflight = null;
    });
    pluginsInflight = request;
    return request;
}

export async function fetchPluginTools(
    toolkit: string,
    opts?: { force?: boolean },
): Promise<PluginToolHint[]> {
    const key = toolkit.toLowerCase();
    const now = Date.now();
    const hit = toolsCache.get(key);
    if (!opts?.force && hit && now - hit.at < TTL_MS) return hit.tools;
    const data = await shapeApiFetch<{ tools: PluginToolHint[] }>(
        `/plugins/tools?toolkit=${encodeURIComponent(toolkit)}`,
        { token: tokenOrThrow() },
    );
    const tools = data.tools ?? [];
    toolsCache.set(key, { tools, at: now });
    return tools;
}

export async function startPluginConnect(toolkit: string): Promise<{ redirectUrl: string }> {
    return shapeApiFetch("/plugins/connect", {
        method: "POST",
        token: tokenOrThrow(),
        body: JSON.stringify({ toolkit }),
    });
}

export async function disconnectPlugin(toolkit: string): Promise<void> {
    await shapeApiFetch("/plugins/disconnect", {
        method: "POST",
        token: tokenOrThrow(),
        body: JSON.stringify({ toolkit }),
    });
    invalidatePluginsCache(toolkit);
}
