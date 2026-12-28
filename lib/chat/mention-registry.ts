/** Maps short display tokens → full mention (path, kind, etc.) for resolve-on-send. */
export type RegisteredMention = {
    kind: string;
    path?: string;
    label: string;
    id?: string;
};

const byToken = new Map<string, RegisteredMention>();
const STORAGE_KEY = "shape-mention-registry";
let loaded = false;

function keyOf(token: string): string {
    return token.replace(/^@/, "").replace(/\/$/, "").toLowerCase();
}

function loadRegistry(): void {
    if (loaded) return;
    loaded = true;
    if (typeof sessionStorage === "undefined") return;
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, RegisteredMention>;
        for (const [key, mention] of Object.entries(parsed)) {
            if (key && mention?.kind) byToken.set(key, mention);
        }
    } catch {
        // Ignore a corrupt or unavailable session store.
    }
}

function persistRegistry(): void {
    if (typeof sessionStorage === "undefined") return;
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(byToken)));
    } catch {
        // Ignore quota or private-mode failures.
    }
}

export function registerMentionToken(token: string, mention: RegisteredMention): void {
    loadRegistry();
    const k = keyOf(token);
    if (!k) return;
    byToken.set(k, { ...mention });
    persistRegistry();
}

export function lookupMentionToken(tokenOrPath: string): RegisteredMention | null {
    loadRegistry();
    const k = keyOf(tokenOrPath);
    if (!k) return null;
    return byToken.get(k) ?? null;
}

export function clearMentionRegistry(): void {
    byToken.clear();
    loaded = true;
    if (typeof sessionStorage === "undefined") return;
    try {
        sessionStorage.removeItem(STORAGE_KEY);
    } catch {
        // Ignore a missing session store.
    }
}
