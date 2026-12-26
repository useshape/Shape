import { afterEach, describe, expect, it, vi } from "vitest";
import { mockChatsEnabled, mockConversation, mockConversations, setMockChats } from "@/lib/dev/mock-chats";

describe("mock chats", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        window.localStorage.clear();
    });

    it("stays off in production", () => {
        vi.stubEnv("NODE_ENV", "production");
        setMockChats(true);
        expect(mockChatsEnabled()).toBe(false);
        expect(mockConversations("/repo")).toEqual([]);
        expect(mockConversation("mock-chat-tips")).toBeNull();
    });

    it("injects sample sessions without writing them anywhere else", () => {
        vi.stubEnv("NODE_ENV", "development");
        setMockChats(true);
        const chats = mockConversations("/repo/shape");
        expect(chats.length).toBeGreaterThan(4);
        expect(new Set(chats.map((chat) => chat.title)).size).toBe(chats.length);
        const open = mockConversation("mock-chat-tips", "/repo/shape");
        expect(open?.history.length).toBeGreaterThan(1);
        expect(open?.history.some((message) => message.role === "user")).toBe(true);
        expect(open?.history.some((message) => message.content.includes("<edit"))).toBe(true);
        expect(open?.project_path).toBe("/repo/shape");
        const notes = mockConversation("mock-chat-notes", "/repo/shape");
        const notesText = notes?.history.map((message) => message.content).join("\n") ?? "";
        expect(notesText).toContain("<edit file=\"src/notes/delete.tsx\">");
        expect(notesText).toContain("<edit file=\"src/notes/list.tsx\">");
        expect(notesText).not.toContain("<file_chip");
        const blocks = mockConversation("mock-chat-blocks", "/repo/shape");
        const blocksText = blocks?.history.map((message) => message.content).join("\n") ?? "";
        expect(blocksText).toContain("<edit file=\"src/notes/empty.tsx\">");
        expect(blocksText).not.toContain("<file_chip");
    });
});
