/**
 * Which chat to open after a folder change.
 * A missing conversation list is not permission to open whatever chat was last on screen.
 */
export function restoredChatId(opts: {
    persistedActiveId: string | null;
    rememberedId: string | null;
    ownedIds: ReadonlySet<string> | null;
    isEphemeral: (id: string) => boolean;
    sameLane: (id: string) => boolean;
}): string | null {
    const allowed = (id: string | null): id is string => {
        if (!id || opts.isEphemeral(id)) return false;
        if (!opts.ownedIds || !opts.ownedIds.has(id)) return false;
        return opts.sameLane(id);
    };
    if (allowed(opts.persistedActiveId)) return opts.persistedActiveId;
    if (allowed(opts.rememberedId)) return opts.rememberedId;
    return null;
}
