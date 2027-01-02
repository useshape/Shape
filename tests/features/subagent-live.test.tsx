import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import { commands } from "@/lib/backend";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SubagentChatView } from "@/features/agent/subagents/view";

afterEach(() => { vi.restoreAllMocks(); });

it("refreshes live thread output without showing another thread's events", async () => {
    mockIPC(() => null, { shouldMockEvents: true });
    const read = vi.spyOn(commands, "getConversation").mockResolvedValue({
        id: "thread-a", history: [{ role: "user", content: "task", timestamp: 1 }],
    } as Awaited<ReturnType<typeof commands.getConversation>>);
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<TooltipProvider><SubagentChatView card={{
        id: "thread-a", title: "Helper", parentId: "parent", status: "running", activity: "Working", updatedAt: 1,
    }} /></TooltipProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    read.mockResolvedValue({ id: "thread-a", history: [
        { role: "user", content: "task", timestamp: 1 },
        { role: "assistant", content: "Live progress", timestamp: 2 },
    ] } as Awaited<ReturnType<typeof commands.getConversation>>);
    const before = read.mock.calls.length;
    await act(async () => { await emit("chat_token", { conversationId: "thread-b", chunk: "not this chat" }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(read).toHaveBeenCalledTimes(before);
    await act(async () => { await emit("chat_token", { conversationId: "thread-a", chunk: "progress" }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(host.textContent).toContain("Live progress");
    await act(async () => root.unmount());
});
