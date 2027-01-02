"use client";

import { useEffect, useSyncExternalStore } from "react";

const generatingIds = new Set<string>();
type ChatActivity = { label: string; text: string };
const DEFAULT_ACTIVITY: ChatActivity = { label: "Thinking", text: "Thinking" };
const activities = new Map<string, ChatActivity>();
const listeners = new Set<() => void>();
const activityListeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

function emit() {
    snapshot = new Set(generatingIds);
    for (const l of listeners) l();
}

/** Mark a chat tab/conversation as currently generating (or clear it). */
export function setChatGenerating(chatId: string | null | undefined, generating: boolean) {
    if (!chatId) return;
    const before = generatingIds.has(chatId);
    if (generating) generatingIds.add(chatId);
    else {
        generatingIds.delete(chatId);
        if (activities.delete(chatId)) for (const listener of activityListeners) listener();
    }
    if (before !== generatingIds.has(chatId)) {
        emit();
        if (typeof window !== "undefined") {
            window.dispatchEvent(
                new CustomEvent("shape-chat-generating", {
                    detail: { id: chatId, generating },
                }),
            );
        }
    }
}

export function setChatActivity(chatId: string | null | undefined, label: string | null | undefined, statusText?: string | null) {
    if (!chatId || chatId.startsWith("__")) return;
    const clean = (value: string) => value.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[—–]/g, " ").replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
    const phase = clean(label || "") || "Thinking";
    const action = phase === "Waiting for subagents" ? phase : clean(statusText || "") || phase;
    const text = action.length > 64 ? `${action.slice(0, 63).trimEnd()}…` : action;
    const old = activities.get(chatId);
    if (old?.label === phase && old.text === text) return;
    activities.set(chatId, { label: phase, text });
    for (const listener of activityListeners) listener();
}

export function useChatActivity(chatId: string | null | undefined): ChatActivity {
    return useSyncExternalStore(subscribeActivity, () => chatId ? activities.get(chatId) ?? DEFAULT_ACTIVITY : DEFAULT_ACTIVITY, () => DEFAULT_ACTIVITY);
}

export function resetGeneratingChatsForTests() {
    generatingIds.clear();
    activities.clear();
    for (const listener of activityListeners) listener();
    emit();
}

function subscribe(cb: () => void) {
    listeners.add(cb);
    return () => {
        listeners.delete(cb);
    };
}

function subscribeActivity(cb: () => void) {
    activityListeners.add(cb);
    return () => { activityListeners.delete(cb); };
}

function getSnapshot() {
    return snapshot;
}

/** Reactive set of chat IDs that are currently streaming. */
export function useGeneratingChatIds(): ReadonlySet<string> {
    return useSyncExternalStore(
        subscribe,
        getSnapshot,
        () => snapshot,
    );
}

export function useIsChatGenerating(chatId: string | null | undefined): boolean {
    const ids = useGeneratingChatIds();
    if (!chatId) return false;
    return ids.has(chatId);
}

export function isChatGenerating(chatId: string | null | undefined): boolean {
    if (!chatId) return false;
    return generatingIds.has(chatId);
}

export function hasGeneratingChats(): boolean {
    return generatingIds.size > 0;
}

/** Optimistic: mark generating while this chat is streaming. Clears come from chat_complete. */
export function useSyncChatGenerating(
    chatId: string | null | undefined,
    isLoading: boolean,
) {
    useEffect(() => {
        if (!chatId || !isLoading) return;
        setChatGenerating(chatId, true);
    }, [chatId, isLoading]);
}
