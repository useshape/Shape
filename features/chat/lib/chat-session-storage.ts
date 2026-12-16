"use client";

import { NEW_CHAT_TAB_ID, isEphemeralChatTabId, type ChatTab } from "../ui/shell/tabs";
import type { ReasoningEffort } from "../ui/composer/reasoning-effort";

export const RETIRED_UI_TAB_ID = "__demo_chat__";

export function dropRetiredTabs(tabs: ChatTab[]): ChatTab[] {
    return tabs.filter((tab) => tab.id !== RETIRED_UI_TAB_ID);
}
export function chatTabsStorageKey(projectPath: string | null | undefined) {
    const norm = (projectPath || "").replace(/\\/g, "/").toLowerCase();
    return `shape-chat-open-tabs:${norm || "__none__"}`;
}

/** True when the user moved between two real folders. The first paint often has no path yet. */
export function isChatStoreSwitch(previousKey: string | null, nextKey: string): boolean {
    if (previousKey == null || previousKey === nextKey) return false;
    if (previousKey.endsWith(":__none__")) return false;
    return true;
}

export function readPersistedChatTabs(projectPath: string | null | undefined): {
    tabs: ChatTab[];
    activeId: string;
} | null {
    try {
        const raw = localStorage.getItem(chatTabsStorageKey(projectPath));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { tabs?: ChatTab[]; activeId?: string };
        if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
        const tabs = parsed.tabs.filter(
            (t) => t && typeof t.id === "string" && typeof t.title === "string",
        );
        if (tabs.length === 0) return null;
        const activeId =
            typeof parsed.activeId === "string"
            && tabs.some((t) => t.id === parsed.activeId)
                ? parsed.activeId
                : tabs[0]!.id;
        return { tabs, activeId };
    } catch {
        return null;
    }
}

export function writePersistedChatTabs(
    projectPath: string | null | undefined,
    tabs: ChatTab[],
    activeId: string,
) {
    try {
        const persistable = tabs.filter(
            (t) => !isEphemeralChatTabId(t.id) || t.id === NEW_CHAT_TAB_ID,
        );
        const nextActive = persistable.some((tab) => tab.id === activeId)
            ? activeId
            : (persistable[0]?.id ?? NEW_CHAT_TAB_ID);
        localStorage.setItem(
            chatTabsStorageKey(projectPath),
            JSON.stringify({ tabs: persistable, activeId: nextActive }),
        );
    } catch {
        /* ignore */
    }
}

const COMPOSER_PREFS_KEY = "shape-composer";

type ComposerPrefs = {
    model?: string;
    effort?: ReasoningEffort;
    efforts?: Record<string, ReasoningEffort>;
    fast?: boolean;
};

function asEffort(value: unknown): ReasoningEffort | undefined {
    const stored = value === "super" ? "max" : value;
    return stored === "low" || stored === "high" || stored === "ultra" || stored === "max" ? stored : undefined;
}

export function readComposerPrefs(): ComposerPrefs {
    if (typeof window === "undefined") return {};
    try {
        const raw = localStorage.getItem(COMPOSER_PREFS_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as {
            model?: string;
            effort?: string;
            efforts?: Record<string, string>;
            fast?: boolean;
        };
        const efforts: Record<string, ReasoningEffort> = {};
        if (parsed.efforts && typeof parsed.efforts === "object") {
            for (const [id, value] of Object.entries(parsed.efforts)) {
                const effort = asEffort(value);
                if (effort) efforts[id] = effort;
            }
        }
        const effort = asEffort(parsed.effort);
        if (parsed.model && effort && !efforts[parsed.model]) efforts[parsed.model] = effort;
        return {
            model: typeof parsed.model === "string" ? parsed.model : undefined,
            effort,
            efforts,
            fast: typeof parsed.fast === "boolean" ? parsed.fast : undefined,
        };
    } catch {
        return {};
    }
}

/** Priority routing when credits are healthy. Low balances stay on standard. */
export function priorityTierForCredits(remaining: number, included: number): string | null {
    if (!Number.isFinite(remaining) || remaining <= 0) return null;
    if (included > 0 && remaining / included < 0.2) return null;
    return "priority";
}

export function writeComposerPrefs(prefs: ComposerPrefs) {
    try {
        localStorage.setItem(COMPOSER_PREFS_KEY, JSON.stringify(prefs));
    } catch {
        /* ignore */
    }
}

