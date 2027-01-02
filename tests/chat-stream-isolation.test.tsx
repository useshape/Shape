import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { commands } from "@/lib/backend";
import { ChatStreamProvider, useChatStream } from "@/features/chat/lib/chat-stream-store";
import { resetGeneratingChatsForTests, useChatActivity } from "@/features/chat/lib/generating-chats";
import { liveSessionIds, replaceLiveSessionIds } from "@/features/chat/lib/live-sessions";

vi.mock("@/lib/cloud/store", () => ({ refreshShapeAuth: vi.fn() }));
vi.mock("@/lib/chat/last-turn-usage", () => ({ setLastTurnUsage: vi.fn() }));
vi.mock("@/lib/sidebar/chat-list-meta", () => ({ markChatUnread: vi.fn() }));
vi.mock("@/lib/notifications/desktop", () => ({ showDesktopNotification: vi.fn() }));
vi.mock("@/lib/notifications/complete-sound", () => ({ playCompletionSound: vi.fn() }));

type ProjectStore = {
    currentState: {
        project_path: string | null;
        open_files: [];
        active_file: null;
    };
    subscribers: Set<() => void>;
    initialized: boolean;
};

type Api = {
    setViewingConversation: (id: string | null) => void;
    appendUserOptimistic: (text: string) => void;
    stopLiveTurn: () => void;
    peekSnapshot: (id: string) => { role: string; content: string }[] | null;
};

const projectGlobal = globalThis as typeof globalThis & { __shapeProjectState?: ProjectStore };

function installProject(path: string) {
    projectGlobal.__shapeProjectState = {
        currentState: { project_path: path, open_files: [], active_file: null },
        subscribers: new Set(),
        initialized: true,
    };
}

function switchProject(path: string) {
    const store = projectGlobal.__shapeProjectState;
    if (!store) throw new Error("project store missing");
    store.currentState = { project_path: path, open_files: [], active_file: null };
    for (const listener of [...store.subscribers]) listener();
}

function transcript() {
    return document.querySelector("[data-testid='transcript']")?.textContent ?? "";
}

function activity() {
    return document.querySelector("[data-testid='activity']")?.textContent ?? "";
}

function Probe({ api }: { api: React.MutableRefObject<Api | null> }) {
    const stream = useChatStream();
    const a = useChatActivity("chat-a");
    const b = useChatActivity("chat-b");
    api.current = {
        setViewingConversation: stream.setViewingConversation,
        appendUserOptimistic: stream.appendUserOptimistic,
        stopLiveTurn: stream.stopLiveTurn,
        peekSnapshot: stream.peekSnapshot,
    };
    return (
        <>
            <div data-testid="transcript">{stream.messages.map((message) => message.content).join("\n")}</div>
            <div data-testid="activity">{stream.activityLabel ?? ""}</div>
            <div data-testid="sidebar-a">{a.text}</div>
            <div data-testid="sidebar-b">{b.text}</div>
        </>
    );
}

async function settle() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

async function paint() {
    await act(async () => {
        await new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
        });
    });
}

describe("chat stream isolation", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    const api: React.MutableRefObject<Api | null> = { current: null };
    let history: { role: string; content: string }[] = [];

    beforeEach(async () => {
        history = [];
        replaceLiveSessionIds([]);
        resetGeneratingChatsForTests();
        installProject("C:/repo-a");
        mockIPC((cmd) => {
            if (cmd === "get_chat_history") return history;
            if (cmd === "get_chat_generation_state") return {};
            if (cmd === "get_current_conversation_id") return null;
            if (cmd === "get_project_state") {
                return { project_path: "C:/repo-a", open_files: [], active_file: null };
            }
            return null;
        }, { shouldMockEvents: true });

        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root?.render(
                <ChatStreamProvider>
                    <Probe api={api} />
                </ChatStreamProvider>,
            );
        });
        await settle();
    });

    afterEach(() => {
        act(() => root?.unmount());
        host?.remove();
        root = null;
        host = null;
        replaceLiveSessionIds([]);
        resetGeneratingChatsForTests();
        delete projectGlobal.__shapeProjectState;
    });

    async function startTurn(id: string, user: string, turnId: string) {
        act(() => {
            api.current?.setViewingConversation(id);
            api.current?.appendUserOptimistic(user);
        });
        await act(async () => {
            await emit("chat_started", { conversationId: id, turnId });
        });
    }

    it("shows the parent wait and clears it on the next model call", async () => {
        await startTurn("chat-a", "delegate work", "t-a");
        await act(async () => {
            await emit("chat_status", { conversationId: "chat-a", phase: "model", label: "Waiting for subagents" });
        });
        await paint();
        expect(activity()).toBe("Waiting for subagents");
        await act(async () => {
            await emit("chat_status", { conversationId: "chat-a", phase: "model" });
        });
        await vi.waitFor(() => expect(activity()).toBe("Thinking"));
    });

    it("does not replay a stopped turn when its late events arrive during a follow-up", async () => {
        await startTurn("chat-a", "first question", "old-turn");
        await act(async () => { await emit("chat_token", { conversationId: "chat-a", turnId: "old-turn", chunk: "original answer" }); });
        await paint();
        act(() => { api.current?.stopLiveTurn(); });
        act(() => { api.current?.appendUserOptimistic("is it working?"); });
        await act(async () => {
            await emit("chat_token", { conversationId: "chat-a", turnId: "old-turn", chunk: "late duplicate" });
            await emit("chat_complete", { conversationId: "chat-a", turnId: "old-turn", error: "Cancelled", content: "old answer again" });
            await emit("chat_started", { conversationId: "chat-a", turnId: "new-turn" });
            await emit("chat_token", { conversationId: "chat-a", turnId: "new-turn", chunk: "new answer" });
        });
        await paint();
        expect(transcript()).toContain("first question");
        expect(transcript()).toContain("original answer");
        expect(transcript()).toContain("is it working?");
        expect(transcript()).toContain("new answer");
        expect(transcript()).not.toContain("late duplicate");
        expect(transcript()).not.toContain("old answer again");
        await act(async () => {
            await emit("chat_complete", { conversationId: "chat-a", turnId: "new-turn", content: "new answer" });
            await emit("chat_complete", { conversationId: "chat-a", turnId: "old-turn", error: "Cancelled", content: "old answer again" });
        });
        expect(transcript()).toContain("new answer");
        expect(transcript()).not.toContain("old answer again");
    });

    it("keeps sidebar action text tied to its conversation and clears it on completion", async () => {
        await startTurn("chat-a", "first", "t-a");
        await startTurn("chat-b", "second", "t-b");
        await act(async () => {
            await emit("chat_status", { conversationId: "chat-a", phase: "tool", tool: "read_file", label: "Reading file", statusText: "Inspecting [config](file)" });
            await emit("chat_status", { conversationId: "chat-b", phase: "tool", tool: "shell", label: "Running command", statusText: "Running tests" });
        });
        expect(document.querySelector("[data-testid='sidebar-a']")?.textContent).toBe("Inspecting config");
        expect(document.querySelector("[data-testid='sidebar-b']")?.textContent).toBe("Running tests");
        await act(async () => { await emit("chat_status", { conversationId: "chat-b", statusText: "Checking failures" }); });
        expect(document.querySelector("[data-testid='sidebar-b']")?.textContent).toBe("Checking failures");
        await act(async () => { await emit("chat_complete", { conversationId: "chat-a", turnId: "t-a" }); });
        expect(document.querySelector("[data-testid='sidebar-a']")?.textContent).toBe("Thinking");
        expect(document.querySelector("[data-testid='sidebar-b']")?.textContent).toBe("Checking failures");
    });

    it("holds a reply until after the tab switch, then keeps it on the chat that sent it", async () => {
        await startTurn("chat-a", "from a", "t-a");

        let deliver: (chunk: string) => void = () => {};
        const held = new Promise<string>((resolve) => {
            deliver = resolve;
        });
        void held.then((chunk) => emit("chat_token", {
            conversationId: "chat-a",
            turnId: "t-a",
            chunk,
        }));

        act(() => {
            api.current?.setViewingConversation("chat-b");
            api.current?.appendUserOptimistic("from b");
        });
        await act(async () => {
            deliver("SECRET-FROM-A");
            await held;
            await Promise.resolve();
        });
        await paint();

        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("SECRET-FROM-A");

        act(() => {
            api.current?.setViewingConversation("chat-a");
        });
        expect(transcript()).toContain("SECRET-FROM-A");
        expect(transcript()).toContain("from a");
        expect(transcript()).not.toContain("from b");
    });

    it("does not let a token scheduled before the switch paint into the next chat", async () => {
        await startTurn("chat-a", "from a", "t-a");
        await act(async () => {
            await emit("chat_token", { conversationId: "chat-a", turnId: "t-a", chunk: "SECRET-A" });
            api.current?.setViewingConversation("chat-b");
            api.current?.appendUserOptimistic("from b");
        });
        await paint();

        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("SECRET-A");

        act(() => {
            api.current?.setViewingConversation("chat-a");
        });
        expect(transcript()).toContain("SECRET-A");
        expect(transcript()).not.toContain("from b");
    });

    it("drops an unscoped token and an unscoped status while two chats are generating", async () => {
        await startTurn("chat-a", "from a", "t-a");
        await startTurn("chat-b", "from b", "t-b");
        await act(async () => {
            await emit("chat_status", { phase: "tool", tool: "grep", label: "LEAKED-STATUS" });
            await emit("chat_token", { chunk: "UNSCOPED" });
            await emit("chat_token", { conversationId: "chat-a", turnId: "t-a", chunk: "ONLY-A" });
        });
        await paint();

        expect(activity()).not.toContain("LEAKED-STATUS");
        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("UNSCOPED");
        expect(transcript()).not.toContain("ONLY-A");

        await act(async () => {
            await emit("chat_token", { conversationId: "chat-b", turnId: "t-b", chunk: "ONLY-B" });
            await emit("chat_status", {
                conversationId: "chat-a",
                phase: "tool",
                tool: "grep",
                label: "STATUS-A",
            });
        });
        await paint();
        expect(transcript()).toContain("ONLY-B");
        expect(activity()).not.toContain("STATUS-A");
    });

    it("does not write chat A's finished text or cancelled history into chat B", async () => {
        await startTurn("chat-a", "from a", "t-a");
        await startTurn("chat-b", "from b", "t-b");
        history = [{ role: "user", content: "HISTORY-A" }];
        await act(async () => {
            await emit("chat_complete", {
                conversationId: "chat-a",
                turnId: "t-a",
                content: "FINAL-A",
            });
        });
        await settle();

        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("FINAL-A");
        expect(transcript()).not.toContain("HISTORY-A");
        expect(api.current?.peekSnapshot("chat-a")?.some((message) => message.content === "FINAL-A")).toBe(true);
        expect(api.current?.peekSnapshot("chat-b")?.some((message) => message.content.includes("FINAL-A"))).toBeFalsy();

        history = [{ role: "user", content: "CANCELLED-HISTORY-A" }];
        await act(async () => {
            await emit("chat_complete", {
                conversationId: "chat-a",
                turnId: "t-a-cancel",
                error: "Cancelled",
                content: "PARTIAL-A",
            });
        });
        await settle();
        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("CANCELLED-HISTORY-A");
        expect(transcript()).not.toContain("PARTIAL-A");
    });

    it("does not let a new conversation claim a draft that is no longer on screen", async () => {
        act(() => {
            api.current?.setViewingConversation("__new_chat__");
            api.current?.appendUserOptimistic("draft-only");
        });
        act(() => {
            api.current?.setViewingConversation("chat-b");
            api.current?.appendUserOptimistic("from b");
        });
        await act(async () => {
            await emit("chat_started", { conversationId: "chat-new", turnId: "t-new" });
            await emit("chat_token", { conversationId: "chat-new", turnId: "t-new", chunk: "STOLEN" });
        });
        await paint();

        expect(transcript()).toContain("from b");
        expect(transcript()).not.toContain("draft-only");
        expect(transcript()).not.toContain("STOLEN");
    });

    it("leaves the new draft alone when a background chat finishes", async () => {
        await startTurn("chat-a", "from a", "t-a");
        act(() => {
            api.current?.setViewingConversation("__new_chat__");
        });
        await act(async () => {
            await emit("chat_complete", {
                conversationId: "chat-a",
                turnId: "t-a",
                content: "FINAL-A",
            });
        });

        expect(transcript()).toBe("");
        expect(api.current?.peekSnapshot("chat-a")?.map((message) => message.content))
            .toEqual(["from a", "FINAL-A"]);
    });

    it("keeps a subagent thread off the parent chat, including a thread that starts during a draft", async () => {
        await startTurn("chat-parent", "parent question", "t-parent");
        await act(async () => {
            await emit("chat_started", { conversationId: "thread-child", turnId: "t-child" });
            await emit("chat_token", {
                conversationId: "thread-child",
                turnId: "t-child",
                chunk: "CHILD-SECRET",
            });
        });
        await paint();

        expect(transcript()).toContain("parent question");
        expect(transcript()).not.toContain("CHILD-SECRET");

        act(() => {
            api.current?.setViewingConversation("thread-child");
        });
        expect(transcript()).toContain("CHILD-SECRET");
        expect(transcript()).not.toContain("parent question");

        act(() => {
            api.current?.setViewingConversation("__new_chat__");
            api.current?.appendUserOptimistic("still the parent draft");
        });
        await act(async () => {
            await emit("chat_started", { conversationId: "thread-other", turnId: "t-other" });
            await emit("chat_token", {
                conversationId: "thread-other",
                turnId: "t-other",
                chunk: "OTHER-THREAD",
            });
        });
        await paint();
        expect(transcript()).toContain("still the parent draft");
        expect(transcript()).not.toContain("OTHER-THREAD");
    });

    it("ignores a worker event and a token for a chat that is not the one on screen", async () => {
        await startTurn("chat-b", "from b", "t-b");
        const before = transcript();
        await act(async () => {
            await emit("chat_token", {
                conversationId: "mw-worker-9",
                turnId: "t-worker",
                chunk: "FOREIGN",
            });
            await emit("chat_token", {
                conversationId: "chat-other",
                turnId: "t-other",
                chunk: "OTHER-CHAT",
            });
        });
        await paint();
        expect(transcript()).toBe(before);
        expect(transcript()).not.toContain("FOREIGN");
        expect(transcript()).not.toContain("OTHER-CHAT");
    });

    it("clears the open chat when the folder changes and ignores tokens from the chat that was stopped", async () => {
        await startTurn("chat-a", "from a", "t-a");
        await act(async () => {
            await emit("chat_token", { conversationId: "chat-a", turnId: "t-a", chunk: "SECRET-A" });
        });
        await paint();
        expect(transcript()).toContain("SECRET-A");
        expect(liveSessionIds()).toContain("chat-a");

        act(() => {
            switchProject("C:/repo-b");
        });

        expect(transcript()).not.toContain("SECRET-A");
        expect(transcript()).not.toContain("from a");
        expect(api.current?.peekSnapshot("chat-a")).toBeNull();
        expect(liveSessionIds()).toEqual([]);

        await act(async () => {
            await emit("chat_token", { conversationId: "chat-a", turnId: "t-a", chunk: "SECRET-LATE" });
        });
        await paint();
        expect(transcript()).not.toContain("SECRET-LATE");
        expect(transcript()).not.toContain("SECRET-A");

        act(() => {
            api.current?.setViewingConversation("chat-a");
            api.current?.appendUserOptimistic("again");
        });
        await act(async () => {
            await emit("chat_started", { conversationId: "chat-a", turnId: "t-again" });
            await emit("chat_token", { conversationId: "chat-a", turnId: "t-again", chunk: "AFTER-SEND" });
        });
        await paint();
        expect(transcript()).toContain("again");
        expect(transcript()).toContain("AFTER-SEND");
        expect(transcript()).not.toContain("SECRET-LATE");
        expect(transcript()).not.toContain("SECRET-A");
    });
});

describe("folder switch stops the live chats", () => {
    const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
    let confirm: typeof window.confirm;

    beforeEach(() => {
        calls.length = 0;
        replaceLiveSessionIds([]);
        confirm = window.confirm;
        mockIPC((cmd, args) => {
            if (cmd.startsWith("plugin:")) return null;
            calls.push({ cmd, args: args as Record<string, unknown> | undefined });
            return null;
        });
    });

    afterEach(() => {
        window.confirm = confirm;
        replaceLiveSessionIds([]);
    });

    it("stays on the folder when the warning is declined", async () => {
        replaceLiveSessionIds(["chat-a", "chat-b"]);
        window.confirm = () => false;

        await commands.setProjectPath("C:/repo-b");

        expect(calls.map((call) => call.cmd)).not.toContain("stop_chat_message");
        expect(calls.map((call) => call.cmd)).not.toContain("set_project_path");
        expect(liveSessionIds().sort()).toEqual(["chat-a", "chat-b"]);
    });

    it("stops every live chat before the folder command runs", async () => {
        replaceLiveSessionIds(["chat-a", "chat-b"]);
        window.confirm = (message?: string) => {
            expect(message).toContain("still generating");
            return true;
        };

        await commands.setProjectPath("C:/repo-b");

        const stops = calls.filter((call) => call.cmd === "stop_chat_message");
        expect(stops.map((call) => call.args?.conversationId).sort()).toEqual(["chat-a", "chat-b"]);
        const setAt = calls.findIndex((call) => call.cmd === "set_project_path");
        const lastStop = calls.map((call) => call.cmd).lastIndexOf("stop_chat_message");
        expect(setAt).toBeGreaterThan(lastStop);
        expect(calls[setAt]?.args).toEqual({ path: "C:/repo-b" });
        expect(liveSessionIds()).toEqual([]);
    });

    it("switches without a warning when nothing is generating", async () => {
        let confirmed = false;
        window.confirm = () => {
            confirmed = true;
            return false;
        };

        await commands.setProjectPath("C:/repo-b");

        expect(confirmed).toBe(false);
        expect(calls.map((call) => call.cmd)).toContain("set_project_path");
        expect(calls.map((call) => call.cmd)).not.toContain("stop_chat_message");
    });
});
