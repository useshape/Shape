/** Conversation ids with a turn still running. Folder changes read this before they switch. */

const live = new Set<string>();

export function replaceLiveSessionIds(ids: Iterable<string>) {
    live.clear();
    for (const id of ids) {
        if (!id || id.startsWith("__")) continue;
        live.add(id);
    }
}

export function liveSessionIds(): string[] {
    return [...live];
}

export const REPO_SWITCH_WARNING =
    "A chat is still generating. Switching folders will stop it so that chat cannot keep writing in the new folder.";

/** Stay when the user declines. Otherwise stop every live chat, then switch. */
export function repoSwitchDecision(
    liveCount: number,
    confirm: (message: string) => boolean,
): "switch" | "stay" {
    if (liveCount <= 0) return "switch";
    return confirm(REPO_SWITCH_WARNING) ? "switch" : "stay";
}
