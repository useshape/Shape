import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { ChatMarkdown } from "@/features/chat/ui/md/view";
import { applySubagentEvent, getActiveSubagent, resetSubagents, setSubagentParentConversation, syncSubagentsFromChunks, currentThread } from "@/features/agent/subagents/store";
import { parseUserAttachments, attachmentsToComposer } from "@/features/chat/lib/user-attachments";
import { ChatSnapshots } from "@/features/chat/lib/snapshots";
import { eventToKeyChord, normalizeChord, useKeyboardShortcuts } from "@/lib/ui/shortcuts";

afterEach(() => {
    resetSubagents();
    setSubagentParentConversation(null);
});

it("opens a real thread from assistant markdown and preserves its completed state on replay", async () => {
    const id = "thread-review";
    const conversationId = "chat-review";
    setSubagentParentConversation(conversationId);
    applySubagentEvent({ id, conversationId, title: "Review", status: "running" });
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<ChatMarkdown content="With [the routing helper](agent:thread-review) on navigation." />));
    const button = host.querySelector("button")!;
    expect(button.textContent).toContain("the routing helper");
    expect(button.className).toContain("text-info");
    expect(button.querySelector(".agent-status-mark")?.getAttribute("data-activity")).toBe("idle");
    button.click();
    expect(getActiveSubagent(conversationId)?.id).toBe(id);
    expect(getActiveSubagent("another-chat")).toBeNull();
    await act(async () => applySubagentEvent({ id, status: "done" }));
    syncSubagentsFromChunks([{type:"subagent_ref",file:id,commandStatus:"running"}],true,conversationId);
    expect(currentThread(id)?.status).toBe("done");
    await act(async () => root.unmount());
});

it("restores user attachments without losing text or media references", async () => {
    const parts = parseUserAttachments('<attached_image name="a&amp;b.png" type="image/png">data:image/png;base64,YQ==</attached_image><attached_file name="audio.wav" type="audio/wav" media_id="a-b">[Audio]</attached_file><attached_file name="code.ts" type="text/plain">hello</attached_file>inspect');
    expect(parts.text).toBe("inspect");
    expect(parts.attachments[0].name).toBe("a&b.png");
    const restored = await attachmentsToComposer(parts.attachments);
    expect(restored[0].dataUrl).toBe("data:image/png;base64,YQ==");
    expect(restored[1].mediaId).toBe("a-b");
    expect(restored[2].file.size).toBe(5);
});

it("uses the same modifier order for config and physical keys", () => {
    const key = eventToKeyChord(new KeyboardEvent("keydown", { code: "KeyO", key:"O", altKey:true, shiftKey:true }));
    expect(normalizeChord("Shift+Alt+O")).toBe(key);
});

it("evicts cold snapshots and keeps the most recently updated chat", () => {
    const cache = new ChatSnapshots(2);
    cache.set("a", []).set("b", []).set("a", []).set("c", []);
    expect([...cache.keys()]).toEqual(["a","c"]);
});

it("dispatches New Chat and completes a two-key chord from the composer", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    function Workbench() {
        useKeyboardShortcuts();
        return <textarea data-chat-composer="true" />;
    }
    await act(async () => root.render(<Workbench />));
    const events: string[] = [];
    const record = (event: Event) => events.push(event.type);
    window.addEventListener("shape-chat-new", record);
    window.addEventListener("save-all-request", record);
    try {
        for (const [code, ctrlKey, shiftKey] of [["KeyL", true, true], ["KeyK", true, false], ["KeyS", false, false]] as const) {
            host.firstChild!.dispatchEvent(new KeyboardEvent("keydown", {code, ctrlKey, shiftKey, bubbles:true, cancelable:true}));
        }
        expect(events).toEqual(["shape-chat-new", "save-all-request"]);
    } finally {
        window.removeEventListener("shape-chat-new", record);
        window.removeEventListener("save-all-request", record);
        await act(async () => root.unmount());
        host.remove();
    }
});
