"use client";

import React from "react";
import { listen } from "@tauri-apps/api/event";
import { commands, useProjectState } from "@/lib/backend";
import type { ChatMessage } from "@/lib/backend/types";
import { ChatSnapshots } from "./snapshots";
import { setChatActivity, setChatGenerating } from "./generating-chats";
import { NEW_CHAT_TAB_ID } from "../ui/shell/tabs";
import { upsertTaggedBlockInContent } from "./upsert-stream-blocks";
import { isPlaceholderView, isThreadConversationId, resolveLiveTurnKey, shouldClaimPending, streamVisibleToView } from "./live-turn-key";
import { replaceLiveSessionIds } from "./live-sessions";
import { markLastAssistantStopped } from "./turn-stopped";

function stampLastAssistant(
    messages: ChatMessage[],
    stats: ChatMessage["stats"],
    model?: string,
): ChatMessage[] {
    if (!stats && !model) return messages;
    const updated = [...messages];
    for (let i = updated.length - 1; i >= 0; i--) {
        const msg = updated[i];
        if (!msg || msg.role !== "assistant") continue;
        updated[i] = {
            ...msg,
            stats: stats ?? msg.stats,
            model: model ?? msg.model,
        };
        break;
    }
    return updated;
}

function withFinalAssistant(
    messages: ChatMessage[],
    content: string,
    stats: ChatMessage["stats"],
    model?: string,
): ChatMessage[] {
    const updated = [...messages];
    for (let i = updated.length - 1; i >= 0; i--) {
        const msg = updated[i];
        if (!msg || msg.role !== "assistant") continue;
        updated[i] = {
            ...msg,
            content,
            stats: stats ?? msg.stats,
            model: model ?? msg.model,
        };
        return updated;
    }
    updated.push({
        role: "assistant",
        content,
        timestamp: Date.now(),
        stats,
        model,
    });
    return updated;
}

function isForeignConversation(id?: string | null) {
    return Boolean(id && id.startsWith("mw-worker-"));
}

/** Explicit turn phase driven by Rust events — keeps chrome from lying. */
export type TurnPhase =
    | "idle"
    | "thinking"
    | "tool"
    | "awaiting_approval"
    | "running_command"
    | "editing"
    | "completed"
    | "failed"
    | "cancelled";

export type ChatStreamState = {
    conversationId: string | null;
    isLoading: boolean;
    messages: ChatMessage[];
    activityLabel: string | null;
    statusText: string | null;
    turnPhase: TurnPhase;
    turnId: string | null;
    sendError: string | null;
    /** Older turns were folded into a model-facing summary (Cursor-style). */
    contextSummarized: boolean;
};

type LiveTurn = {
    conversationId: string | null;
    turnId: string | null;
    messages: ChatMessage[];
    activityLabel: string | null;
    statusText?: string | null;
    turnPhase: TurnPhase;
    /** View that started this turn. A later tab must not claim it. */
    originView: string | null;
};

type ChatStreamContextValue = ChatStreamState & {
    setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
    setSendError: React.Dispatch<React.SetStateAction<string | null>>;
    setContextSummarized: React.Dispatch<React.SetStateAction<boolean>>;
    syncFromBackend: () => Promise<void>;
    appendUserOptimistic: (userMsg: string) => void;
    rejectOptimisticSend: (conversationId: string | null) => void;
    /** Keep the generating chat mounted in the background when the view changes. */
    setViewingConversation: (id: string | null) => void;
    /** Restore the in-flight chat without reloading from disk. */
    resumeLiveConversation: (id: string | null) => boolean;
    /** Instantly drop the live-turn spinner so Stop does not wait on the stream. */
    stopLiveTurn: () => void;
    /** Leave a running turn in the background and show an empty draft. */
    startDraftChat: () => void;
    /** Last messages shown for a conversation, so a tab switch can paint before disk. */
    peekSnapshot: (id: string) => ChatMessage[] | null;
    /** Show a comment under the live reply without starting another turn. */
    appendLiveSteer: (userMsg: string) => void;
    /** Drop that comment if the turn had already finished. */
    dropLastSteer: (conversationId: string | null) => void;
};

const defaultState: ChatStreamState = {
    conversationId: null,
    isLoading: false,
    messages: [],
    activityLabel: null,
    statusText: null,
    turnPhase: "idle",
    turnId: null,
    sendError: null,
    contextSummarized: false,
};

const ChatStreamContext = React.createContext<ChatStreamContextValue | null>(null);

function flipTaggedStatus(content: string, tag: string, id: string, status: string): string {
    const re = new RegExp(`<${tag}\\b[^>]*\\bid="${id}"[^>]*>`, "g");
    return content.replace(re, (open) =>
        open.includes("status=")
            ? open.replace(/status="[^"]*"/, `status="${status}"`)
            : open.replace(/>$/, ` status="${status}">`),
    );
}

function clearApprovalInMessages(messages: ChatMessage[], id: string | undefined, approved: boolean, kind: "edit" | "command"): ChatMessage[] {
    if (!id) return messages;
    const next = approved ? (kind === "edit" ? "applied" : "running") : "rejected";
    return messages.map((message) => {
        if (message.role !== "assistant" || !message.content.includes(id)) return message;
        let content = message.content;
        if (kind === "edit") content = flipTaggedStatus(content, "edit_pending", id, next);
        else {
            content = flipTaggedStatus(content, "terminal_command", id, next);
            content = flipTaggedStatus(content, "plugin_call", id, approved ? "ok" : "rejected");
        }
        return content === message.content ? message : { ...message, content };
    });
}

function keepLiveUserNotes(history: ChatMessage[], live: ChatMessage[]): ChatMessage[] {
    const next = [...history];
    for (const message of live) {
        if (message.role !== "user") continue;
        const text = message.content.trim();
        if (!text) continue;
        if (next.some((item) => item.role === "user" && item.content.trim() === text)) continue;
        next.push({ ...message, pendingSteer: false });
    }
    return next;
}

function hasMidTurnNote(messages: ChatMessage[]) {
    let sawAssistant = false;
    for (const message of messages) {
        if (message.role === "assistant" && message.content) sawAssistant = true;
        else if (sawAssistant && message.role === "user") return true;
    }
    return false;
}

function appendAssistantChunk(prev: ChatMessage[], chunk: string): ChatMessage[] {
    let idx = prev.length - 1;
    while (idx >= 0 && prev[idx]?.pendingSteer) idx -= 1;
    const latest = idx >= 0 ? prev[idx] : undefined;
    if (latest && latest.role === "assistant") {
        const updated = [...prev];
        updated[idx] = {
            ...latest,
            content: upsertTaggedBlockInContent(latest.content, chunk),
        };
        return updated;
    }
    const assistant: ChatMessage = { role: "assistant", content: chunk, timestamp: Date.now() / 1000 };
    if (idx === prev.length - 1) return [...prev, assistant];
    const next = [...prev];
    next.splice(idx + 1, 0, assistant);
    return next;
}

function stripTrailingStatusNarration(messages: ChatMessage[], statusText: string): ChatMessage[] {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!message || message.role !== "assistant" || !message.content) continue;
        const content = message.content.trimEnd();
        if (!content.endsWith(statusText)) return messages;
        const next = [...messages];
        next[i] = { ...message, content: content.slice(0, -statusText.length).trimEnd() };
        return next;
    }
    return messages;
}

function phaseFromTool(tool: string | undefined): TurnPhase {
    if (tool === "run_terminal") return "running_command";
    if (tool === "edit_file" || tool === "create_file") return "editing";
    return "tool";
}

function toolActivityLabel(tool: string | undefined): string | null {
    switch (tool) {
        case "read_file":
            return "Reading a file";
        case "edit_file":
        case "apply_patch":
        case "create_file":
            return "Editing a file";
        case "grep":
        case "search_files":
        case "search_codebase":
            return "Searching the project";
        case "list_dir":
            return "Listing files";
        case "run_terminal":
            return "Running a command";
        case "update_todos":
            return "Updating tasks";
        case "report_progress":
            return "Updating progress";
        case "check_done":
            return "Checking the work";
        case "read_lints":
            return "Checking lints";
        default:
            return tool ? "Working" : null;
    }
}

function labelForPhase(phase: TurnPhase, label?: string): string | null {
    switch (phase) {
        case "thinking":
            return label?.trim() || "Thinking";
        case "awaiting_approval":
            return label?.trim() || "Waiting for approval";
        case "running_command":
        case "editing":
        case "tool":
            return label?.trim() || null;
        default:
            return label?.trim() || null;
    }
}

export function ChatStreamProvider({ children }: { children: React.ReactNode }) {
    const [isLoading, setIsLoading] = React.useState(defaultState.isLoading);
    const [messages, setMessages] = React.useState<ChatMessage[]>(defaultState.messages);
    const [activityLabel, setActivityLabel] = React.useState<string | null>(null);
    const [statusText, setStatusText] = React.useState<string | null>(null);
    const [turnPhase, setTurnPhase] = React.useState<TurnPhase>("idle");
    const [turnId, setTurnId] = React.useState<string | null>(null);
    const [sendError, setSendError] = React.useState<string | null>(null);
    const [contextSummarized, setContextSummarized] = React.useState(false);
    const viewingIdRef = React.useRef<string | null>(null);
    /** Which chat the current `messages` state belongs to. A switch updates the view before React replaces the list. */
    const displayedForRef = React.useRef<string | null>(null);
    const snapshotsRef = React.useRef(new ChatSnapshots(8));
    const liveTurnsRef = React.useRef<Map<string, LiveTurn>>(new Map());
    const messagesRef = React.useRef<ChatMessage[]>(messages);
    const turnIdRef = React.useRef<string | null>(null);
    const stoppedTurnIdsRef = React.useRef(new Set<string>());
    const ignoredIdsRef = React.useRef<Set<string>>(new Set());
    const PENDING_KEY = "__pending__";
    const projectPath = useProjectState().project_path ?? "";
    const projectEpoch = React.useRef(projectPath);
    React.useEffect(() => {
        const previous = projectEpoch.current;
        if (previous === projectPath) return;
        projectEpoch.current = projectPath;
        // The first paint often has no folder yet. That is not a project change.
        if (!previous || !projectPath) return;
        for (const id of liveTurnsRef.current.keys()) {
            ignoredIdsRef.current.add(id);
            setChatGenerating(id, false);
        }
        liveTurnsRef.current.clear();
        snapshotsRef.current.clear();
        replaceLiveSessionIds([]);
        viewingIdRef.current = "__draft__";
        displayedForRef.current = null;
        turnIdRef.current = null;
        setMessages([]);
        setIsLoading(false);
        setTurnId(null);
        setActivityLabel(null);
        setStatusText(null);
        setTurnPhase("idle");
    }, [projectPath]);

    const publishLive = React.useCallback(() => {
        replaceLiveSessionIds(liveTurnsRef.current.keys());
    }, []);

    React.useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    React.useEffect(() => {
        turnIdRef.current = turnId;
    }, [turnId]);

    const liveForView = React.useCallback(() => {
        const id = viewingIdRef.current;
        if (id) return liveTurnsRef.current.get(id) ?? null;
        return liveTurnsRef.current.get(PENDING_KEY) ?? null;
    }, []);

    const applyLive = React.useCallback((live: LiveTurn) => {
        turnIdRef.current = live.turnId;
        setMessages(live.messages);
        setIsLoading(true);
        setTurnId(live.turnId);
        setActivityLabel(live.activityLabel);
        setStatusText(live.statusText ?? null);
        setTurnPhase(live.turnPhase);
    }, []);

    const setViewingConversation = React.useCallback((id: string | null) => {
        const previous = viewingIdRef.current;
        if (
            previous
            && previous !== id
            && !previous.startsWith("__")
            && displayedForRef.current === previous
            && messagesRef.current.length > 0
        ) {
            snapshotsRef.current.set(previous, messagesRef.current);
        }
        viewingIdRef.current = id;
        if (previous !== id) setSendError(null);
        const live = id
            ? liveTurnsRef.current.get(id) ?? null
            : liveTurnsRef.current.get(PENDING_KEY) ?? null;
        if (live) {
            displayedForRef.current = id;
            applyLive(live);
            return;
        }
        displayedForRef.current = null;
        setMessages([]);
        turnIdRef.current = null;
        setIsLoading(false);
        setTurnId(null);
        setActivityLabel(null);
        setStatusText(null);
        setTurnPhase("idle");
    }, [applyLive]);

    React.useEffect(() => {
        messagesRef.current = messages;
        const viewing = viewingIdRef.current;
        if (!viewing || viewing.startsWith("__") || messages.length === 0) return;
        // A switch moves the view id before the new transcript arrives. Do not
        // write the previous chat's messages into the chat now on screen.
        if (displayedForRef.current && displayedForRef.current !== viewing) return;
        displayedForRef.current = viewing;
        snapshotsRef.current.set(viewing, messages);
    }, [messages]);

    const peekSnapshot = React.useCallback((id: string) => {
        return snapshotsRef.current.get(id) ?? null;
    }, []);

    const resumeLiveConversation = React.useCallback((id: string | null) => {
        if (!id) return false;
        const live = liveTurnsRef.current.get(id);
        // An empty live turn is not the chat. Resuming it skips history and
        // leaves the empty page up.
        if (!live || live.messages.length === 0) return false;
        if (viewingIdRef.current !== id) setSendError(null);
        viewingIdRef.current = id;
        displayedForRef.current = id;
        applyLive(live);
        return true;
    }, [applyLive]);

    const syncFromBackend = React.useCallback(async () => {
        try {
            const requestedView = viewingIdRef.current;
            const [history, gen, convId] = await Promise.all([
                commands.getChatHistory(),
                commands.getChatGenerationState(),
                commands.getCurrentConversationId().catch(() => null),
            ]);
            if (viewingIdRef.current !== requestedView) return;
            if (requestedView && requestedView !== "__draft__" && convId !== requestedView) return;
            viewingIdRef.current = convId ?? null;

            const generatingIds = [
                ...(gen.conversationIds ?? []),
                ...(gen.conversationId ? [gen.conversationId] : []),
            ].filter((id, index, all) => all.indexOf(id) === index);
            for (const liveId of generatingIds) {
                if (ignoredIdsRef.current.has(liveId)) continue;
                const existing = liveTurnsRef.current.get(liveId);
                const reported = gen.conversationId === liveId;
                liveTurnsRef.current.set(liveId, {
                    conversationId: liveId,
                    turnId: existing?.turnId ?? (reported ? gen.turnId ?? null : null),
                    messages: existing?.messages ?? (viewingIdRef.current === liveId ? history : []),
                    activityLabel: existing?.activityLabel ?? (reported ? gen.activityLabel ?? "Thinking" : "Thinking"),
                    statusText: existing?.statusText ?? null,
                    turnPhase: existing?.turnPhase ?? "thinking",
                    originView: existing?.originView ?? liveId,
                });
                setChatGenerating(liveId, true);
                setChatActivity(liveId, existing?.activityLabel ?? (reported ? gen.activityLabel : null), existing?.statusText);
            }

            const shown = liveForView();
            if (shown) {
                applyLive(shown);
                return;
            }
            if (
                requestedView
                && (liveTurnsRef.current.has(requestedView) || liveTurnsRef.current.has(PENDING_KEY))
            ) {
                return;
            }

            setMessages(history);
            setIsLoading(false);
            turnIdRef.current = null;
            setTurnId(null);
            setActivityLabel(null);
            setStatusText(null);
            setTurnPhase("idle");
        } catch (err) {
            console.error("Failed to sync chat stream:", err);
        }
    }, [applyLive, liveForView]);

    const startDraftChat = React.useCallback(() => {
        const previous = viewingIdRef.current;
        if (
            previous
            && !previous.startsWith("__")
            && displayedForRef.current === previous
            && messagesRef.current.length > 0
        ) {
            snapshotsRef.current.set(previous, messagesRef.current);
        }
        viewingIdRef.current = "__draft__";
        displayedForRef.current = "__draft__";
        turnIdRef.current = null;
        setIsLoading(false);
        setMessages([]);
        setSendError(null);
        setActivityLabel(null);
        setStatusText(null);
        setTurnPhase("idle");
        setTurnId(null);
    }, []);

    const stopLiveTurn = React.useCallback(() => {
        const id = viewingIdRef.current;
        const stoppedId = (id ? liveTurnsRef.current.get(id)?.turnId : null) ?? turnIdRef.current;
        if (stoppedId) {
            stoppedTurnIdsRef.current.add(stoppedId);
            if (stoppedTurnIdsRef.current.size > 128) stoppedTurnIdsRef.current.delete(stoppedTurnIdsRef.current.values().next().value!);
        }
        if (id) {
            ignoredIdsRef.current.add(id);
            liveTurnsRef.current.delete(id);
        } else {
            liveTurnsRef.current.delete(PENDING_KEY);
        }
        publishLive();
        turnIdRef.current = null;
        setIsLoading(false);
        setActivityLabel(null);
        setStatusText(null);
        setTurnPhase("cancelled");
        setTurnId(null);
        setMessages((prev) => {
            const stopped = markLastAssistantStopped(prev);
            messagesRef.current = stopped;
            if (id && !isPlaceholderView(id)) snapshotsRef.current.set(id, stopped);
            return stopped;
        });
    }, [publishLive]);

    const appendUserOptimistic = React.useCallback((userMsg: string) => {
        const optimisticTs = Date.now() / 1000;
        const id = viewingIdRef.current;
        const unbound = isPlaceholderView(id);
        const key = unbound ? PENDING_KEY : id || PENDING_KEY;
        const onScreen = !unbound && displayedForRef.current === id ? messagesRef.current : null;
        const base = liveTurnsRef.current.get(key)?.messages
            ?? onScreen
            ?? (id && !unbound ? snapshotsRef.current.get(id) : undefined)
            ?? [];
        const next = [
            ...base,
            { role: "user" as const, content: userMsg, timestamp: optimisticTs },
            { role: "assistant" as const, content: "", timestamp: optimisticTs + 0.001 },
        ];
        displayedForRef.current = id;
        ignoredIdsRef.current.delete(key);
        liveTurnsRef.current.set(key, {
            conversationId: unbound ? null : viewingIdRef.current,
            turnId: null,
            messages: next,
            activityLabel: "Thinking",
            statusText: null,
            turnPhase: "thinking",
            originView: id,
        });
        publishLive();
        setMessages(next);
        setIsLoading(true);
        setTurnPhase("thinking");
        setActivityLabel("Thinking");
        setStatusText(null);
    }, []);

    const rejectOptimisticSend = React.useCallback((id: string | null) => {
        const key = isPlaceholderView(id) ? PENDING_KEY : id!;
        const turn = liveTurnsRef.current.get(key);
        if (!turn || turn.turnId) return;
        liveTurnsRef.current.delete(key);
        const previous = turn.messages.slice(0, -2);
        if (id && key !== PENDING_KEY) snapshotsRef.current.set(id, previous);
        publishLive();
        if (viewingIdRef.current !== turn.originView) return;
        setMessages(previous);
        setIsLoading(false);
        setTurnPhase("failed");
        setActivityLabel(null);
        setStatusText(null);
    }, [publishLive]);

    const appendLiveSteer = React.useCallback((userMsg: string) => {
        const text = userMsg.trim();
        if (!text) return;
        const id = viewingIdRef.current;
        const unbound = isPlaceholderView(id);
        const key = unbound ? PENDING_KEY : id || PENDING_KEY;
        const live = liveTurnsRef.current.get(key);
        const base = live?.messages ?? messagesRef.current;
        const next = [
            ...base,
            { role: "user" as const, content: text, timestamp: Date.now() / 1000, pendingSteer: true },
        ];
        if (live) live.messages = next;
        else {
            liveTurnsRef.current.set(key, {
                conversationId: unbound ? null : id,
                turnId: turnIdRef.current,
                messages: next,
                activityLabel: "Thinking",
                statusText: null,
                turnPhase: "thinking",
                originView: id,
            });
        }
        setMessages(next);
    }, []);

    const dropLastSteer = React.useCallback((id: string | null) => {
        const trim = (list: ChatMessage[]) =>
            list.length > 0 && list[list.length - 1]?.pendingSteer ? list.slice(0, -1) : list;
        const key = !id || isPlaceholderView(id) ? PENDING_KEY : id;
        const live = liveTurnsRef.current.get(key);
        if (live) live.messages = trim(live.messages);
        if (viewingIdRef.current === id) setMessages((prev) => trim(prev));
    }, []);

    React.useEffect(() => {
        let disposed = false;
        const unlisteners: (() => void)[] = [];
        const register = (promise: Promise<() => void>) => {
            void promise.then((fn) => {
                if (disposed) fn();
                else unlisteners.push(fn);
            });
        };

        const finishedTurns = new Set<string>();

        const resolveLiveKey = (conversationId?: string | null) =>
            resolveLiveTurnKey(conversationId, liveTurnsRef.current.keys(), viewingIdRef.current, PENDING_KEY);

        let paintTimer = 0;
        let paintRaf = 0;
        let lastPaint = 0;
        const MIN_PAINT_MS = 32;
        const cancelPaint = () => {
            if (paintTimer) {
                window.clearTimeout(paintTimer);
                paintTimer = 0;
            }
            if (paintRaf) {
                window.cancelAnimationFrame(paintRaf);
                paintRaf = 0;
            }
        };
        const paintLive = () => {
            paintTimer = 0;
            paintRaf = 0;
            lastPaint = performance.now();
            const live = liveForView();
            if (!live) return;
            displayedForRef.current = viewingIdRef.current;
            setMessages(live.messages);
            setIsLoading(true);
            setActivityLabel(live.activityLabel);
            setStatusText(live.statusText ?? null);
            setTurnPhase(live.turnPhase);
            setTurnId(live.turnId);
        };
        const schedulePaint = () => {
            if (paintTimer || paintRaf) return;
            const wait = Math.max(0, MIN_PAINT_MS - (performance.now() - lastPaint));
            const armFrame = () => {
                paintTimer = 0;
                paintRaf = window.requestAnimationFrame(paintLive);
            };
            if (wait === 0) armFrame();
            else paintTimer = window.setTimeout(armFrame, wait);
        };
        const patchLive = (conversationId: string | null | undefined, update: (live: LiveTurn) => void) => {
            const key = resolveLiveKey(conversationId);
            if (!key || ignoredIdsRef.current.has(key)) return;
            const live = liveTurnsRef.current.get(key);
            if (!live) return;
            update(live);
            setChatActivity(live.conversationId ?? key, live.activityLabel, live.statusText);
            const shown = streamVisibleToView(
                viewingIdRef.current,
                live.conversationId,
                key,
                PENDING_KEY,
            );
            if (
                shown
                && live.conversationId
                && isPlaceholderView(viewingIdRef.current)
                && !isThreadConversationId(live.conversationId)
            ) {
                viewingIdRef.current = live.conversationId;
            }
            if (!shown) return;
            schedulePaint();
        };

        register(
            listen<{
                turnId?: string;
                conversationId?: string;
                model?: string;
                usedAuto?: boolean;
            }>("chat_started", (event) => {
                const tid = event.payload?.turnId ?? null;
                if (tid && stoppedTurnIdsRef.current.has(tid)) return;
                const convId = event.payload?.conversationId ?? null;
                if (isForeignConversation(convId)) return;
                const startedModel = event.payload?.model;
                const usedAuto = event.payload?.usedAuto;
                if (convId) {
                    setChatGenerating(convId, true);
                    setChatGenerating(NEW_CHAT_TAB_ID, false);
                    ignoredIdsRef.current.delete(convId);
                }
                const pending = liveTurnsRef.current.get(PENDING_KEY);
                const named = convId ? liveTurnsRef.current.get(convId) : undefined;
                const viewing = viewingIdRef.current;
                const viewLive = viewing && viewing !== convId
                    ? liveTurnsRef.current.get(viewing)
                    : undefined;
                const threadStart = isThreadConversationId(convId);
                const claimPending = shouldClaimPending({
                    namedExists: !!named,
                    threadStart,
                    pendingOrigin: pending?.originView,
                    viewingId: viewing,
                });
                const existing = threadStart ? named : named ?? (claimPending ? pending : undefined) ?? (viewing === convId ? viewLive : undefined);
                const viewingThis = viewing === convId || claimPending;
                const screenIsThisChat = claimPending || displayedForRef.current === convId;
                let snapshot = existing?.messages
                    ?? (convId ? snapshotsRef.current.get(convId) : undefined)
                    ?? (viewingThis && screenIsThisChat ? messagesRef.current : [])
                    ?? [];
                if (startedModel) {
                    const latest = snapshot[snapshot.length - 1];
                    if (latest?.role === "assistant") {
                        snapshot = [
                            ...snapshot.slice(0, -1),
                            {
                                ...latest,
                                model: startedModel,
                                stats: {
                                    ...latest.stats,
                                    usedAuto: usedAuto ?? latest.stats?.usedAuto,
                                },
                            },
                        ];
                    }
                }
                const key = convId || PENDING_KEY;
                if (claimPending) {
                    liveTurnsRef.current.delete(PENDING_KEY);
                    if (viewing && viewing !== key) liveTurnsRef.current.delete(viewing);
                }
                liveTurnsRef.current.set(key, {
                    conversationId: convId,
                    turnId: tid,
                    messages: snapshot,
                    activityLabel: "Thinking",
                    statusText: null,
                    turnPhase: "thinking",
                    originView: existing?.originView ?? (claimPending ? viewing : convId),
                });
                replaceLiveSessionIds(liveTurnsRef.current.keys());
                const stayOnThisTurn = viewingIdRef.current === convId || claimPending;
                if (stayOnThisTurn) {
                    cancelPaint();
                    lastPaint = -Infinity;
                    if (convId) viewingIdRef.current = convId;
                    turnIdRef.current = tid;
                    setIsLoading(true);
                    setSendError(null);
                    setTurnId(tid);
                    setTurnPhase("thinking");
                    setActivityLabel("Thinking");
                    setStatusText(null);
                    setMessages(snapshot);
                }
            }),
        );

        register(
            listen<string | { chunk?: string; turnId?: string; conversationId?: string }>(
                "chat_token",
                (event) => {
                    const raw = event.payload;
                    const chunk =
                        typeof raw === "string" ? raw : typeof raw?.chunk === "string" ? raw.chunk : "";
                    if (!chunk) return;
                    const meta = typeof raw === "string" ? undefined : raw;
                    if (isForeignConversation(meta?.conversationId)) return;
                    if (meta?.turnId && (finishedTurns.has(meta.turnId) || stoppedTurnIdsRef.current.has(meta.turnId))) return;
                    const convId = meta?.conversationId ?? null;
                    if (!convId) {
                        patchLive(null, (live) => {
                            if (meta?.turnId) live.turnId = meta.turnId;
                            live.messages = appendAssistantChunk(live.messages, chunk);
                        });
                        return;
                    }
                    if (ignoredIdsRef.current.has(convId)) return;
                    const activeTurn = liveTurnsRef.current.get(convId)?.turnId;
                    if (activeTurn && meta?.turnId && activeTurn !== meta.turnId) return;
                    const key = convId;
                    if (!liveTurnsRef.current.has(key)) {
                        const pending = liveTurnsRef.current.get(PENDING_KEY);
                        const claim = shouldClaimPending({
                            namedExists: false,
                            threadStart: isThreadConversationId(key),
                            pendingOrigin: pending?.originView,
                            viewingId: viewingIdRef.current,
                        });
                        if (pending && claim) {
                            liveTurnsRef.current.delete(PENDING_KEY);
                            pending.conversationId = convId;
                            pending.turnId = meta?.turnId ?? pending.turnId;
                            liveTurnsRef.current.set(key, pending);
                            viewingIdRef.current = convId;
                        } else {
                            liveTurnsRef.current.set(key, {
                                conversationId: convId,
                                turnId: meta?.turnId ?? null,
                                messages: displayedForRef.current === convId
                                    ? messagesRef.current
                                    : (snapshotsRef.current.get(convId) ?? []),
                                activityLabel: "Thinking",
                                statusText: null,
                                turnPhase: "thinking",
                                originView: convId,
                            });
                        }
                        replaceLiveSessionIds(liveTurnsRef.current.keys());
                    }
                    patchLive(convId, (live) => {
                        if (meta?.turnId) live.turnId = meta.turnId;
                        live.messages = appendAssistantChunk(live.messages, chunk);
                    });
                },
            ),
        );

        register(
            listen<{
                stats?: {
                    timeMs?: number;
                    cost?: number;
                    tokens?: number;
                    inputTokens?: number;
                    outputTokens?: number;
                    creditsCharged?: number;
                    usedAuto?: boolean;
                    autoPercent?: number;
                    reasoningEffort?: string;
                    mode?: string;
                    latencyMs?: number;
                    contextBreakdown?: Record<string, number> | null;
                    turnId?: string;
                };
                model?: string;
                error?: string;
                conversationId?: string;
                turnId?: string;
                content?: string;
            }>("chat_complete", (event) => {
                const { stats, model, error, conversationId, content, turnId } =
                    event.payload ?? {};
                if (isForeignConversation(conversationId)) return;
                const completedKey = conversationId || resolveLiveKey(null);
                if (!completedKey) return;
                const completedTurn = liveTurnsRef.current.get(completedKey);
                if (turnId && stoppedTurnIdsRef.current.has(turnId)) return;
                if (turnId && completedTurn?.turnId && turnId !== completedTurn.turnId) return;
                const viewing = viewingIdRef.current;
                const shown = completedKey === PENDING_KEY
                    ? Boolean(completedTurn && completedTurn.originView === viewing)
                    : completedKey === viewing;
                if (turnId) {
                    finishedTurns.add(turnId);
                    if (finishedTurns.size > 128) finishedTurns.delete(finishedTurns.values().next().value!);
                }
                if (!error && stats) {
                    void import("@/lib/cloud/store").then(({ refreshShapeAuth }) => {
                        void refreshShapeAuth();
                    });
                }
                if (shown && !error && stats) {
                    void import("@/lib/chat/last-turn-usage").then(({ setLastTurnUsage }) => {
                        if (viewingIdRef.current !== viewing) return;
                        setLastTurnUsage({
                            tokens: stats.tokens ?? ((stats.inputTokens ?? 0) + (stats.outputTokens ?? 0)),
                            inputTokens: stats.inputTokens,
                            creditsCharged: stats.creditsCharged ?? 0,
                            usedAuto: stats.usedAuto,
                        });
                    });
                }
                if (conversationId) {
                    setChatGenerating(conversationId, false);
                    if (error !== "Cancelled") ignoredIdsRef.current.delete(conversationId);
                    const base = completedTurn?.messages ?? snapshotsRef.current.get(conversationId) ?? [];
                    const stamped = stats ? { ...stats, turnId: stats.turnId ?? turnId ?? undefined } : stats;
                    if (typeof content === "string" && content.length > 0 && !hasMidTurnNote(base)) {
                        snapshotsRef.current.set(
                            conversationId,
                            withFinalAssistant(base, content, stamped, model),
                        );
                    } else if (base.length > 0) {
                        snapshotsRef.current.set(conversationId, stampLastAssistant(base, stamped, model));
                    }
                }
                liveTurnsRef.current.delete(completedKey);
                replaceLiveSessionIds(liveTurnsRef.current.keys());
                if (shown || completedKey === PENDING_KEY) setChatGenerating(NEW_CHAT_TAB_ID, false);
                if (isThreadConversationId(conversationId) && viewing !== conversationId) return;
                if (!shown) {
                    if (conversationId) {
                        void import("@/lib/sidebar/chat-list-meta").then(({ markChatUnread }) => {
                            markChatUnread(conversationId);
                        });
                    }
                    if (!error) {
                        void import("@/lib/notifications/desktop").then(({ showDesktopNotification }) =>
                            showDesktopNotification("generationComplete", "Shape", "Generation finished"),
                        );
                        void import("@/lib/notifications/complete-sound").then(({ playCompletionSound }) =>
                            playCompletionSound(),
                        );
                    }
                    return;
                }
                turnIdRef.current = null;
                setIsLoading(false);
                setActivityLabel(null);
                setStatusText(null);
                setTurnPhase(
                    error === "Cancelled" ? "cancelled" : error ? "failed" : "completed",
                );
                setTurnId(null);
                if (error && error !== "Cancelled") {
                    setSendError(error);
                } else if (!error) {
                    void import("@/lib/notifications/desktop").then(({ showDesktopNotification }) =>
                        showDesktopNotification("generationComplete", "Shape", "Generation finished"),
                    );
                    void import("@/lib/notifications/complete-sound").then(({ playCompletionSound }) =>
                        playCompletionSound(),
                    );
                }
                // Cancelled turns are persisted server-side — resync so Stop
                // doesn't leave a wiped/empty assistant bubble. The stop event
                // carries the menu stats; keep them if history was saved first.
                if (error) {
                    void (async () => {
                        const history = conversationId
                            ? await commands.getConversation(conversationId).then((chat) => chat.history).catch(() => null)
                            : null;
                        if (viewingIdRef.current !== viewing || liveTurnsRef.current.has(completedKey)) return;
                        setMessages((prev) => {
                            const base = history && history.some((m) => m.role === "assistant") ? keepLiveUserNotes(history, prev) : prev;
                            const stamped = stampLastAssistant(base, stats, model);
                            if (typeof content === "string" && content.includes("<turn_stopped")) {
                                const latest = stamped[stamped.length - 1];
                                if (latest?.role === "assistant") {
                                    const next = [...stamped];
                                    next[next.length - 1] = { ...latest, content };
                                    return markLastAssistantStopped(next);
                                }
                            }
                            return markLastAssistantStopped(stamped);
                        });
                        setIsLoading(false);
                        setActivityLabel(null);
                        setStatusText(null);
                    })();
                    return;
                }
                setMessages((prev) => {
                    const snap = conversationId ? snapshotsRef.current.get(conversationId) : undefined;
                    const base = prev.some((message) => message.role === "assistant") ? prev : (snap ?? prev);
                    if (hasMidTurnNote(base)) return stampLastAssistant(base, stats, model);
                    const latest = base[base.length - 1];
                    if (!latest || latest.role !== "assistant") {
                        if (typeof content === "string" && content.length > 0) {
                            return [
                                ...base,
                                {
                                    role: "assistant" as const,
                                    content,
                                    timestamp: Date.now() / 1000,
                                    stats: stats ?? undefined,
                                    model,
                                },
                            ];
                        }
                        return base;
                    }
                    const updated = [...base];
                    updated[updated.length - 1] = {
                        ...latest,
                        content: typeof content === "string" && content.length > 0 ? content : latest.content,
                        stats: stats ?? latest.stats,
                        model: model ?? latest.model,
                    };
                    const priorUser = base
                        .slice(0, -1)
                        .reverse()
                        .find((message) => message.role === "user");
                    if (
                        !error &&
                        (priorUser?.content?.includes("Selected design concept") ||
                            priorUser?.content?.includes('<shape_action type="design_selected"'))
                    ) {
                        void commands.cleanupDesignSandbox();
                    }
                    return updated;
                });
            }),
        );

        // Approval alerts: OS notification only when unfocused. Focused window
        // already has in-chat approval cards — no sticky in-app toasts.
        const notifiedApprovalIds = new Set<string>();
        const notifyApprovalOsOnly = (id: string | undefined, title: string, body: string) => {
            const key = id?.trim() || `${title}:${body}`;
            if (notifiedApprovalIds.has(key)) return;
            notifiedApprovalIds.add(key);
            void import("@/lib/notifications/desktop").then(({ showDesktopNotification }) =>
                showDesktopNotification("approvalRequired", title, body),
            );
        };

        register(
            listen<{
                id?: string;
                command?: string;
                reason?: string;
                safety?: string;
            }>("agent-command-pending", (event) => {
                const cmd = event.payload?.command?.trim() || "Command";
                const reason = event.payload?.reason?.trim();
                patchLive(undefined, (live) => {
                    live.turnPhase = "awaiting_approval";
                    live.activityLabel = "Waiting for approval";
                });
                notifyApprovalOsOnly(
                    event.payload?.id,
                    "Approval required",
                    reason ? `${cmd}: ${reason}` : cmd,
                );
            }),
        );

        register(
            listen<{
                id?: string;
                file?: string;
                reason?: string;
            }>("agent-edit-pending", (event) => {
                const file = event.payload?.file?.trim() || "file";
                const reason = event.payload?.reason?.trim();
                patchLive(undefined, (live) => {
                    live.turnPhase = "awaiting_approval";
                    live.activityLabel = "Waiting for edit approval";
                });
                notifyApprovalOsOnly(
                    event.payload?.id,
                    "Edit approval required",
                    reason ? `${file}: ${reason}` : file,
                );
            }),
        );

        register(
            listen<{ id?: string }>("agent-ask-pending", () => {
                patchLive(undefined, (live) => {
                    live.turnPhase = "awaiting_approval";
                    live.activityLabel = "Waiting for your answers";
                });
            }),
        );

        // Clear sticky approval labels once the user resolves the gate.
        register(
            listen<{ id?: string; approved?: boolean }>("agent-command-resolved", (event) => {
                patchLive(undefined, (live) => {
                    live.turnPhase = "running_command";
                    live.activityLabel = event.payload?.approved === false ? "Working" : "Running command";
                    live.messages = clearApprovalInMessages(live.messages, event.payload?.id, event.payload?.approved !== false, "command");
                });
            }),
        );
        register(
            listen<{ id?: string; approved?: boolean }>("agent-edit-resolved", (event) => {
                patchLive(undefined, (live) => {
                    live.turnPhase = "editing";
                    live.activityLabel = event.payload?.approved === false ? "Working" : "Editing file";
                    live.messages = clearApprovalInMessages(live.messages, event.payload?.id, event.payload?.approved !== false, "edit");
                });
            }),
        );

        register(
            listen<{ conversationId?: string }>("chat_steer_taken", (event) => {
                const id = resolveLiveKey(event.payload?.conversationId);
                if (!id) return;
                const clear = (list: ChatMessage[]) =>
                    list.map((message) => (message.pendingSteer ? { ...message, pendingSteer: false } : message));
                const live = liveTurnsRef.current.get(id);
                if (live) live.messages = clear(live.messages);
                if (live && streamVisibleToView(viewingIdRef.current, live.conversationId, id, PENDING_KEY)) {
                    setMessages((prev) => clear(prev));
                }
            }),
        );

        register(
            listen<{ phase?: string; tool?: string; label?: string; statusText?: string | null; conversationId?: string }>("chat_status", (event) => {
                const { phase, tool, label, statusText: nextStatusText, conversationId } = event.payload ?? {};
                let nextPhase: TurnPhase | null = null;
                let nextLabel: string | null = null;
                if (phase === "approval") {
                    nextPhase = "awaiting_approval";
                    nextLabel = label?.trim() || "Waiting for approval";
                } else if (phase === "model") {
                    nextPhase = "thinking";
                    nextLabel = label?.trim() || "Thinking";
                } else if (phase === "tool") {
                    nextPhase = phaseFromTool(tool);
                    nextLabel = labelForPhase(nextPhase, label) || toolActivityLabel(tool);
                } else if (label?.trim()) {
                    nextLabel = label.trim();
                }
                if (!nextPhase && !nextLabel && nextStatusText === undefined) return;
                patchLive(conversationId, (live) => {
                    if (nextPhase) live.turnPhase = nextPhase;
                    if (nextLabel) live.activityLabel = nextLabel;
                    if (nextLabel === "Waiting for subagents" || nextStatusText === null) {
                        live.statusText = null;
                    } else if (typeof nextStatusText === "string") {
                        const trimmed = nextStatusText.trim();
                        live.statusText = trimmed || null;
                        if (trimmed) live.messages = stripTrailingStatusNarration(live.messages, trimmed);
                    }
                });
            }),
        );

        register(
            listen<{ conversationId?: string }>("chat_context_summarized", (event) => {
                const convId = event.payload?.conversationId ?? null;
                patchLive(convId, (liveTurn) => {
                    liveTurn.activityLabel = "Summarizing context";
                });
                if (!convId || viewingIdRef.current === convId) setContextSummarized(true);
            }),
        );

        const releaseClosedChat = (id: string) => {
            if (!id) return;
            ignoredIdsRef.current.add(id);
            liveTurnsRef.current.delete(id);
            snapshotsRef.current.delete(id);
            setChatGenerating(id, false);
            cancelPaint();
            void Promise.resolve(commands.stopChatMessage(id)).catch(() => {});
            if (viewingIdRef.current !== id) return;
            turnIdRef.current = null;
            setIsLoading(false);
            setActivityLabel(null);
            setStatusText(null);
            setTurnPhase("cancelled");
            setTurnId(null);
        };
        const onChatTabClosed = (event: Event) => {
            const id = (event as CustomEvent<{ id?: string }>).detail?.id;
            if (id) releaseClosedChat(id);
        };
        window.addEventListener("shape-chat-tab-closed", onChatTabClosed);

        void syncFromBackend();

        return () => {
            disposed = true;
            window.removeEventListener("shape-chat-tab-closed", onChatTabClosed);
            cancelPaint();
            unlisteners.forEach((fn) => fn());
        };
    }, [syncFromBackend]);

    const value: ChatStreamContextValue = {
        conversationId: viewingIdRef.current,
        isLoading,
        messages,
        activityLabel,
        statusText,
        turnPhase,
        turnId,
        sendError,
        contextSummarized,
        setMessages,
        setSendError,
        setContextSummarized,
        syncFromBackend,
        appendUserOptimistic,
        rejectOptimisticSend,
        setViewingConversation,
        resumeLiveConversation,
        stopLiveTurn,
        startDraftChat,
        peekSnapshot,
        appendLiveSteer,
        dropLastSteer,
    };

    return (
        <ChatStreamContext.Provider value={value}>{children}</ChatStreamContext.Provider>
    );
}

export function useChatStream() {
    const ctx = React.useContext(ChatStreamContext);
    if (!ctx) {
        throw new Error("useChatStream must be used within ChatStreamProvider");
    }
    return ctx;
}

/** Safe variant for editor surfaces that may render outside ChatStreamProvider (e.g. popout). */
export function useChatStreamOptional(): ChatStreamState {
    const ctx = React.useContext(ChatStreamContext);
    return ctx ?? defaultState;
}
