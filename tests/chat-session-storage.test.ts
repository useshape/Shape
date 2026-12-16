import { describe, expect, it } from "vitest";
import {
    chatTabsStorageKey,
    dropRetiredTabs,
    isChatStoreSwitch,
    priorityTierForCredits,
    readPersistedChatTabs,
    writePersistedChatTabs,
} from "../features/chat/lib/chat-session-storage";

describe("chat session storage", () => {
    it("keeps a healthy balance on the priority tier", () => {
        expect(priorityTierForCredits(0, 100)).toBeNull();
        expect(priorityTierForCredits(Number.NaN, 100)).toBeNull();
        expect(priorityTierForCredits(10, 100)).toBeNull();
        expect(priorityTierForCredits(50, 100)).toBe("priority");
        expect(priorityTierForCredits(40, 0)).toBe("priority");
    });

    it("keys open tabs by the project path and drops the retired demo tab", () => {
        expect(chatTabsStorageKey("C:\\Work\\Shape")).toBe("shape-chat-open-tabs:c:/work/shape");
        expect(chatTabsStorageKey(null)).toBe("shape-chat-open-tabs:__none__");
        expect(isChatStoreSwitch(null, chatTabsStorageKey("C:\\Work\\Shape"))).toBe(false);
        expect(isChatStoreSwitch(chatTabsStorageKey(null), chatTabsStorageKey("C:\\Work\\Shape"))).toBe(false);
        expect(isChatStoreSwitch(chatTabsStorageKey("C:\\A"), chatTabsStorageKey("C:\\B"))).toBe(true);
        expect(isChatStoreSwitch(chatTabsStorageKey("C:\\A"), chatTabsStorageKey(null))).toBe(true);
        expect(
            dropRetiredTabs([
                { id: "__demo_chat__", title: "Demo" },
                { id: "keep", title: "Keep" },
            ]),
        ).toEqual([{ id: "keep", title: "Keep" }]);
    });

    it("round-trips the open tab strip for one project", () => {
        writePersistedChatTabs("C:\\Work\\Shape", [
            { id: "__new_chat__", title: "New Chat" },
            { id: "chat-1", title: "First" },
        ], "chat-1");
        expect(readPersistedChatTabs("c:/work/shape")).toEqual({
            tabs: [
                { id: "__new_chat__", title: "New Chat" },
                { id: "chat-1", title: "First" },
            ],
            activeId: "chat-1",
        });
    });
});
