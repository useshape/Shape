export function isThreadConversationId(id: string | null | undefined) {
    return Boolean(id && (id.startsWith("thread-") || id.startsWith("sub-run-")));
}

/** A view that is not a real conversation yet. Tokens for the send in progress belong here. */
export function isPlaceholderView(id: string | null | undefined) {
    if (!id) return true;
    return (
        id === "__draft__"
        || id === "__pending__"
        || id === "__new_chat__"
        || id.startsWith("__switching__")
    );
}

/** Whether a live turn should paint into the open thread. A draft only keeps its own pending send. */
export function streamVisibleToView(
    viewingId: string | null | undefined,
    liveConversationId: string | null | undefined,
    key: string,
    pendingKey = "__pending__",
) {
    return (
        viewingId === liveConversationId ||
        (isPlaceholderView(viewingId) && (key === pendingKey || isPlaceholderView(liveConversationId)))
    );
}

/**
 * A pending send belongs to the view that started it.
 * Switching to another draft or another chat must not let that send claim the screen.
 */
export function shouldClaimPending(opts: {
    namedExists: boolean;
    threadStart: boolean;
    pendingOrigin: string | null | undefined;
    viewingId: string | null;
}): boolean {
    if (opts.namedExists || opts.threadStart || !opts.pendingOrigin) return false;
    return opts.viewingId === opts.pendingOrigin;
}

/** Which in-flight turn an event may update. Unscoped events never jump chats. */
export function resolveLiveTurnKey(
    conversationId: string | null | undefined,
    keys: Iterable<string>,
    viewingId: string | null,
    pendingKey = "__pending__",
): string | null {
    const live = new Set(keys);
    const named = conversationId?.trim() || "";
    if (named) {
        if (live.has(named)) return named;
        // A named turn that is not in this map must not be written onto a pending send.
        if (isThreadConversationId(named)) return named;
        return null;
    }
    if (live.size !== 1) return null;
    const only = live.values().next().value as string | undefined;
    if (!only) return null;
    if (only === pendingKey) return only;
    if (viewingId && viewingId === only) return only;
    return null;
}
