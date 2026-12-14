import { describe, expect, it } from "vitest";
import {
    resolveLiveTurnKey,
    shouldClaimPending,
    streamVisibleToView,
} from "@/features/chat/lib/live-turn-key";
import { repoSwitchDecision } from "@/features/chat/lib/live-sessions";
import { restoredChatId } from "@/features/chat/lib/restore-chat";

const PENDING = "__pending__";

/** What the open chat is allowed to show after one stream event. */
function paint(opts: {
    viewing: string;
    liveKeys: string[];
    eventConversation: string | null;
    liveConversation: string | null;
}) {
    const key = resolveLiveTurnKey(opts.eventConversation, opts.liveKeys, opts.viewing, PENDING);
    if (!key) return false;
    return streamVisibleToView(opts.viewing, opts.liveConversation, key, PENDING);
}

describe("chat isolation", () => {
    it("does not paint chat A into chat B when you switch tabs", () => {
        expect(paint({
            viewing: "chat-b",
            liveKeys: ["chat-a", "chat-b"],
            eventConversation: "chat-a",
            liveConversation: "chat-a",
        })).toBe(false);
        expect(paint({
            viewing: "chat-b",
            liveKeys: ["chat-a", "chat-b"],
            eventConversation: "chat-b",
            liveConversation: "chat-b",
        })).toBe(true);
    });

    it("drops an unscoped token when two chats are generating", () => {
        expect(resolveLiveTurnKey(null, ["chat-a", "chat-b"], "chat-b", PENDING)).toBeNull();
    });

    it("does not attach another chat's tokens to the draft you just opened", () => {
        expect(resolveLiveTurnKey("chat-a", [PENDING], "__new_chat__", PENDING)).toBeNull();
        expect(paint({
            viewing: "__new_chat__",
            liveKeys: ["chat-a"],
            eventConversation: "chat-a",
            liveConversation: "chat-a",
        })).toBe(false);
    });

    it("keeps a pending send on the view that started it", () => {
        expect(shouldClaimPending({
            namedExists: false,
            threadStart: false,
            pendingOrigin: "__new_chat__",
            viewingId: "__new_chat__",
        })).toBe(true);
        expect(shouldClaimPending({
            namedExists: false,
            threadStart: false,
            pendingOrigin: "__new_chat__",
            viewingId: "chat-b",
        })).toBe(false);
        expect(shouldClaimPending({
            namedExists: false,
            threadStart: true,
            pendingOrigin: "__new_chat__",
            viewingId: "__new_chat__",
        })).toBe(false);
    });

    it("does not bring the previous folder's chat along", () => {
        const owned = new Set(["chat-in-b"]);
        expect(restoredChatId({
            persistedActiveId: "chat-in-a",
            rememberedId: "chat-in-a",
            ownedIds: owned,
            isEphemeral: () => false,
            sameLane: () => true,
        })).toBeNull();
        expect(restoredChatId({
            persistedActiveId: null,
            rememberedId: "chat-in-a",
            ownedIds: null,
            isEphemeral: () => false,
            sameLane: () => true,
        })).toBeNull();
        expect(restoredChatId({
            persistedActiveId: "chat-in-b",
            rememberedId: "chat-in-a",
            ownedIds: owned,
            isEphemeral: () => false,
            sameLane: () => true,
        })).toBe("chat-in-b");
    });

    it("warns and can stay when a folder change would stop a live chat", () => {
        expect(repoSwitchDecision(0, () => false)).toBe("switch");
        expect(repoSwitchDecision(1, () => false)).toBe("stay");
        expect(repoSwitchDecision(2, () => true)).toBe("switch");
    });
});
