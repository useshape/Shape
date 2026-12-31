import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "@/features/command-palette/cmd-palette";

const { getConversations, searchProjectFiles, project } = vi.hoisted(() => ({
    getConversations: vi.fn(),
    searchProjectFiles: vi.fn(),
    project: { project_path: "C:/repo", open_files: [{ path: "C:/repo/recent.ts", name: "recent.ts" }] },
}));

vi.mock("@/lib/backend", () => ({
    commands: {
        getConversations,
        searchProjectFiles,
        setActiveFile: vi.fn(),
        deleteConversation: vi.fn(),
        setConversationArchived: vi.fn(),
        revealPath: vi.fn(),
    },
    useProjectState: () => project,
}));
vi.mock("@/features/chat/lib/chat-stream-store", () => ({
    useChatStreamOptional: () => ({ conversationId: null, messages: [] }),
}));

it("offers slash scopes, keeps recent files, and returns keyboard focus on Escape", async () => {
    getConversations.mockResolvedValue([]);
    const host = document.createElement("div");
    const opener = document.createElement("button");
    document.body.append(opener, host);
    const root = createRoot(host);
    const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Search command palette"]')!;
    const key = (name: string) => input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    const fill = (value: string) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
        input().dispatchEvent(new Event("input", { bubbles: true }));
    };

    try {
        opener.focus();
        await act(async () => root.render(<CommandPalette />));
        await act(async () => window.dispatchEvent(new CustomEvent("shape-command-palette")));
        expect(document.activeElement).toBe(input());
        expect(document.body.textContent).toContain("recent.ts");
        await act(async () => fill("/missing"));
        expect(document.body.textContent).toContain("Unknown command.");
        await act(async () => fill("/"));
        expect(document.body.textContent).toContain("/global");
        await act(async () => key("ArrowDown"));
        await act(async () => key("Enter"));
        expect(input().value).toBe("/global ");
        expect(document.body.textContent).toContain("recent.ts");
        expect(searchProjectFiles).not.toHaveBeenCalled();
        await act(async () => key("Escape"));
        await vi.waitFor(() => expect(document.activeElement).toBe(opener));
        expect(input()).toBeNull();
    } finally {
        await act(async () => root.unmount());
        host.remove();
        opener.remove();
    }
});

it("lists a chat once even when its threads and copies are in history", async () => {
    const chat = {
        id: "chat-1",
        title: "Improve App",
        history: [],
        project_path: "C:/repo",
        timestamp: 20,
        kind: "chat",
    };
    getConversations.mockResolvedValue([
        chat,
        { ...chat, timestamp: 10, project_path: "C:/other" },
        { id: "thread-1", title: "Write CSS", history: [], project_path: "C:/repo", timestamp: 19, kind: "thread", parent_id: "chat-1" },
        { id: "thread-2", title: "Lint project", history: [], project_path: "C:/repo", timestamp: 18, kind: "thread", parent_id: "chat-1" },
        { id: "thread-3", title: "Landing CSS", history: [], project_path: "C:/repo", timestamp: 17, kind: "thread", parent_id: "chat-1" },
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const labels = () => Array.from(document.querySelectorAll('[aria-label]')).map((node) => node.getAttribute("aria-label"));

    try {
        await act(async () => root.render(<CommandPalette />));
        await act(async () => window.dispatchEvent(new CustomEvent("shape-command-palette")));
        await vi.waitFor(() => expect(labels()).toContain("Improve App"));
        expect(labels().filter((label) => label === "Improve App")).toHaveLength(1);
        expect(labels()).not.toContain("Write CSS");
        expect(labels()).not.toContain("Lint project");
        expect(labels()).not.toContain("Landing CSS");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
