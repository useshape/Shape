"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, CloseSmall } from "@coolicons/react";
import { cn } from "@/lib/utils";
import { useChatSession } from "../lib/use-chat-session";
import { groupChatMessages } from "../lib/chat-session-utils";
import {
    readComposerDraftText,
    writeComposerDraftText,
} from "../lib/composer-drafts";
import { publishChatCrumb } from "../lib/chat-crumb";
import { ChatTitlebar, resolveChatCrumbTitle } from "./shell/titlebar";
import { ChatInput } from "./composer/input";
import { ChatMessageList } from "./message/list";
import { ChatErrorDialog } from "./blocks/error";
import { ChatEmptyState } from "./shell/empty";
import { Starfield } from "./shell/starfield";
import { isTalkWorkspace, useWorkspaceMode } from "@/lib/ui/workspace-mode";
import { parseMessageForChat, type Chunk } from "./md/renderer";
import { ChatHistoryStepper, useChatTurnActive } from "./shell/history-stepper";
import { useSyncChatGenerating } from "../lib/generating-chats";
import { SubagentChatView } from "@/features/agent/subagents/view";
import {
    closeSubagent,
    extractSubagentsFromText,
    getActiveSubagent,
    getSubagents,
    hasRunningSubagents,
    setSubagentParentConversation,
    subscribeSubagents,
} from "@/features/agent/subagents/store";

function stickyPromptText(content: string): string {
    const cleaned = content
        .replace(/<attached_(?:image|file|asset)\b[^>]*>[\s\S]*?<\/attached_(?:image|file|asset)>\n*/g, "")
        .trim()
        .replace(/\s+/g, " ");
    if (cleaned.length <= 120) return cleaned;
    return `${cleaned.slice(0, 117)}…`;
}

import { ChatSnapshots } from "../lib/snapshots";
import { commands, type ChatMessage } from "@/lib/backend";
import { publishReview } from "@/features/agent/workspace/review-store";
import { EditedFilesCard, type PendingEdit } from "./composer/edits";
import { toTimestampMs } from "@/lib/ui/timestamp";
import { Button } from "@/components/ui/button";
import { notify } from "@/features/notifications";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

const KeptThread = React.memo(function KeptThread({
    messages,
    isLoading,
    activityLabel,
    statusText,
    messagesEndRef,
    handlers,
    surface,
    talkMark,
    talkName,
    conversationId,
    pendingEdits,
}: {
    messages: ChatMessage[];
    isLoading: boolean;
    activityLabel: string | null;
    statusText: string | null;
    messagesEndRef: React.RefObject<HTMLDivElement | null>;
    handlers: React.RefObject<{
        redo: (index: number) => void;
        restore: (index: number) => void;
        fork?: (index: number) => void;
        resolved: (file: string, replacement?: string) => boolean;
        rejectAllEdits?: () => void;
        acceptAllEdits?: () => void;
    }>;
    surface: "code" | "talk";
    talkMark: { shape: "circle" | "square" | "triangle" | "cloud"; color: string } | null;
    talkName: string;
    conversationId?: string | null;
    pendingEdits?: PendingEdit[];
}) {
    const groups = useMemo(() => groupChatMessages(messages), [messages]);
    const edits = pendingEdits ?? [];
    return (
        <ChatMessageList
            messageGroups={groups}
            messages={messages}
            isLoading={isLoading}
            activityLabel={activityLabel}
            statusText={statusText}
            messagesEndRef={messagesEndRef}
            onRedo={(index) => handlers.current.redo(index)}
            onRestore={(index) => handlers.current.restore(index)}
            onFork={handlers.current.fork ? (index) => handlers.current.fork?.(index) : undefined}
            isFileEditResolved={(file, replacement) => handlers.current.resolved(file, replacement)}
            surface={surface}
            talkMark={talkMark}
            talkName={talkName}
            conversationId={conversationId}
            footer={
                edits.length > 0 && !isLoading ? (
                    <EditedFilesCard
                        edits={edits}
                        onRejectAll={() => handlers.current.rejectAllEdits?.()}
                        onAcceptAll={() => handlers.current.acceptAllEdits?.()}
                    />
                ) : null
            }
        />
    );
}, (prev, next) => prev.messages === next.messages && prev.isLoading === next.isLoading && prev.activityLabel === next.activityLabel && prev.statusText === next.statusText && prev.conversationId === next.conversationId && prev.pendingEdits === next.pendingEdits);

export default function Chat({
    className,
    embedded,
    showTitlebar = true,
}: {
    className?: string;
    embedded?: boolean;
    showTitlebar?: boolean;
    /** @deprecated unused in shell */
    onClose?: () => void;
    sidebarSide?: "left" | "right";
    embedWindowControls?: React.ReactNode;
}) {
    const session = useChatSession();
    useEffect(() => {
        if (process.env.NODE_ENV === "production") return;
        const onError = (event: Event) => {
            const detail = (event as CustomEvent<string>).detail;
            session.setSendError(detail || "Something went wrong.");
        };
        window.addEventListener("shape-dev-chat-error", onError);
        return () => window.removeEventListener("shape-dev-chat-error", onError);
    }, [session]);
    const workspaceModeId = useWorkspaceMode();
    const talk = isTalkWorkspace(workspaceModeId);
    const talkMark = null;
    const talkName = "Shape";
    const parentChatId = session.conversationId ?? session.activeChatTabId;
    React.useEffect(() => {
        setSubagentParentConversation(parentChatId);
        return () => setSubagentParentConversation(null);
    }, [parentChatId]);

    React.useEffect(() => {
        return () => {
            window.speechSynthesis?.cancel();
        };
    }, [session.conversationId, session.activeChatTabId]);

    useSyncChatGenerating(session.conversationId ?? session.activeChatTabId, session.isLoading);

    const panelTodos = useMemo(() => {
        let block: Chunk | undefined;
        for (let i = session.messages.length - 1; i >= 0; i--) {
            const message = session.messages[i];
            if (message?.role !== "assistant") continue;
            const found = parseMessageForChat(message).findLast((chunk) => chunk.type === "todos");
            if (found) {
                block = found;
                break;
            }
        }
        return (block?.todos ?? [])
            .filter((item) => item.status !== "cancelled")
            .map((item) => ({ ...item, id: item.id || item.label }));
    }, [session.messages]);

    const reviewHandlers = React.useRef({
        onAcceptAll: session.handleAcceptAll,
        onRejectAll: session.handleRejectAll,
        onAccept: session.handleAcceptEdit,
        onReject: session.handleRejectEdit,
    });
    reviewHandlers.current = {
        onAcceptAll: session.handleAcceptAll,
        onRejectAll: session.handleRejectAll,
        onAccept: session.handleAcceptEdit,
        onReject: session.handleRejectEdit,
    };

    React.useEffect(() => {
        publishReview({
            todos: panelTodos,
            edits: session.pendingEdits,
            onAcceptAll: () => reviewHandlers.current.onAcceptAll(),
            onRejectAll: () => reviewHandlers.current.onRejectAll(),
            onAccept: (id) => reviewHandlers.current.onAccept(id),
            onReject: (id) => reviewHandlers.current.onReject(id),
        });
    }, [panelTodos, session.pendingEdits]);

    React.useEffect(() => {
        return () => {
            publishReview({
                todos: [],
                edits: [],
                onAcceptAll: null,
                onRejectAll: null,
                onAccept: null,
                onReject: null,
            });
        };
    }, []);

    const newChatRef = React.useRef(session.handleNewChat);
    newChatRef.current = session.handleNewChat;
    const restoreRef = React.useRef(session.handleRestore);
    restoreRef.current = session.handleRestore;

    React.useEffect(() => {
        const onNewChat = () => {
            void newChatRef.current();
        };
        const onRestoreLast = () => {
            const msgs = session.messages;
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i]?.role === "user") {
                    void restoreRef.current(i);
                    return;
                }
            }
        };
        window.addEventListener("shape-chat-new", onNewChat);
        window.addEventListener("shape-chat-restore-last", onRestoreLast);
        return () => {
            window.removeEventListener("shape-chat-new", onNewChat);
            window.removeEventListener("shape-chat-restore-last", onRestoreLast);
        };
    }, [session.messages]);

    const liveAssistant = session.messages[session.messages.length - 1];
    const settledMessages = useMemo(
        () => (session.isLoading ? session.messages.slice(0, -1) : session.messages),
        // Freeze settled turns while the live assistant text grows.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [session.isLoading, session.messages.length, session.conversationId, session.isLoading ? 0 : session.messages],
    );
    const extractedSubagents = useMemo(() => {
        if (session.historyLoading) return [];
        const parentId = session.conversationId ?? session.activeChatTabId ?? undefined;
        const seen = new Map<string, ReturnType<typeof extractSubagentsFromText>[number] & { startedAt: number; updatedAt: number }>();
        const ingest = (messages: ChatMessage[]) => {
            for (const m of messages) {
                for (const item of extractSubagentsFromText(m.content || "", parentId)) {
                    seen.set(item.id, {
                        ...item,
                        startedAt: seen.get(item.id)?.startedAt ?? toTimestampMs(m.timestamp),
                        updatedAt: toTimestampMs(m.timestamp),
                    });
                }
            }
        };
        ingest(settledMessages);
        return [...seen.values()].map((item) => ({
            id: item.id,
            title: item.title,
            activity: item.task || "Working…",
            task: item.task,
            model: item.model,
            transcript: item.transcript,
            status: item.status,
            parentId,
            startedAt: item.startedAt,
            updatedAt: item.updatedAt,
        }));
    }, [settledMessages, session.conversationId, session.activeChatTabId, session.historyLoading]);
    const liveExtractedSubagents = useMemo(() => {
        if (session.historyLoading || !session.isLoading || !liveAssistant) return extractedSubagents;
        const parentId = session.conversationId ?? session.activeChatTabId ?? undefined;
        const seen = new Map(extractedSubagents.map((item) => [item.id, item]));
        for (const item of extractSubagentsFromText(liveAssistant.content || "", parentId)) {
            const previous = seen.get(item.id);
            seen.set(item.id, {
                id: item.id,
                title: item.title,
                activity: item.task || "Working…",
                task: item.task,
                model: item.model,
                transcript: item.transcript,
                status: item.status,
                parentId,
                startedAt: previous?.startedAt ?? toTimestampMs(liveAssistant.timestamp),
                updatedAt: toTimestampMs(liveAssistant.timestamp),
            });
        }
        return [...seen.values()];
    }, [extractedSubagents, liveAssistant, session.conversationId, session.activeChatTabId, session.historyLoading, session.isLoading]);

    const activeTab = session.openChatTabs.find((tab) => tab.id === session.activeChatTabId);
    const conv = (session.recentConvs ?? []).find((item) => item.id === session.activeChatTabId);
    const crumbTitle = resolveChatCrumbTitle({
        chatTitle: session.chatTitle,
        tabTitle: activeTab?.title,
        convTitle: conv?.title,
        messages: session.messages,
    });

    React.useEffect(() => {
        publishChatCrumb({
            id: session.conversationId ?? session.activeChatTabId,
            title: crumbTitle,
        });
    }, [crumbTitle, session.conversationId, session.activeChatTabId]);
    React.useEffect(() => () => publishChatCrumb({ id: null, title: "New chat" }), []);

    const viewingThread = React.useSyncExternalStore(
        subscribeSubagents,
        () => getActiveSubagent(parentChatId),
        () => null,
    );
    const subagents = React.useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);
    const [stopHelpersFor, setStopHelpersFor] = useState<string | null>(null);
    const helpersRunning = useMemo(() => hasRunningSubagents(parentChatId, subagents), [parentChatId, subagents]);

    const [searchMatch, setSearchMatch] = useState<{ id: string; index: number } | null>(null);
    React.useEffect(() => {
        const showMatch = (event: Event) => {
            const { id, index } = (event as CustomEvent<{ id: string; index: number }>).detail;
            if (id !== parentChatId || session.historyLoading) return;
            closeSubagent(parentChatId);
            setSearchMatch({ id, index });
        };
        window.addEventListener("shape-chat-search-match", showMatch);
        return () => window.removeEventListener("shape-chat-search-match", showMatch);
    }, [parentChatId, session.historyLoading]);

    React.useEffect(() => {
        if (!searchMatch) return;
        const container = session.scrollContainerRef.current;
        if (searchMatch.id !== parentChatId || !container || viewingThread) {
            setSearchMatch(null);
            return;
        }
        const reveal = () => {
            const match = container.querySelector(`[data-chat-message-index="${searchMatch.index}"]`);
            if (!match) return false;
            match.scrollIntoView({ block: "center" });
            setSearchMatch(null);
            return true;
        };
        if (reveal()) return;
        const observer = new MutationObserver(reveal);
        observer.observe(container, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [parentChatId, searchMatch, session.scrollContainerRef, viewingThread]);

    const titlebar = (
        <ChatTitlebar
            title={crumbTitle}
            conversationId={parentChatId}
            subagentId={viewingThread?.id}
            extractedSubagents={liveExtractedSubagents}
            busy={session.isLoading}
            onCloseSubagent={() => closeSubagent(parentChatId)}
        />
    );

    const turnCount = session.messageGroups.length;
    const [activeTurn, selectTurn] = useChatTurnActive(
        session.scrollContainerRef,
        turnCount,
        { streaming: session.isLoading },
    );

    const isEmpty = session.messages.length === 0 && !session.historyLoading && !session.historyFailed && !viewingThread;
    const emptyStage = isEmpty && !embedded && !talk;
    const seenMessageCount = useRef(session.messages.length);
    const [newBelow, setNewBelow] = useState(0);
    const [hideNewBelow, setHideNewBelow] = useState(false);

    useEffect(() => {
        if (!session.scrolledFromBottom) {
            seenMessageCount.current = session.messages.length;
            setNewBelow(0);
            setHideNewBelow(false);
            return;
        }
        const added = session.messages.length - seenMessageCount.current;
        if (added > 0) {
            setNewBelow((count) => count + added);
            setHideNewBelow(false);
        } else if (session.isLoading) {
            setNewBelow((count) => (count > 0 ? count : 1));
        }
        seenMessageCount.current = session.messages.length;
    }, [session.messages.length, session.scrolledFromBottom, session.isLoading]);

    const jumpToLatest = () => {
        const el = session.scrollContainerRef.current;
        if (el) el.scrollTop = el.scrollHeight;
        seenMessageCount.current = session.messages.length;
        setNewBelow(0);
        setHideNewBelow(false);
    };
    const turnLabels = useMemo(
        () =>
            session.messageGroups.map((group) => {
                const user = group.find((g) => g.msg.role === "user")?.msg;
                return user ? stickyPromptText(user.content) : `Turn`;
            }),
        [session.messageGroups],
    );

    const snaps = React.useRef(new ChatSnapshots(4));
    const dormantEnd = React.useRef<HTMLDivElement>(null);
    const threadHandlers = React.useRef({
        redo: session.handleRedo,
        restore: session.handleRestore,
        fork: session.handleFork,
        resolved: session.isEditResolved,
        rejectAllEdits: () => void session.handleRejectAll(),
        acceptAllEdits: () => void session.handleAcceptAll(),
    });
    threadHandlers.current = {
        redo: session.handleRedo,
        restore: session.handleRestore,
        fork: session.handleFork,
        resolved: session.isEditResolved,
        rejectAllEdits: () => void session.handleRejectAll(),
        acceptAllEdits: () => void session.handleAcceptAll(),
    };
    const activeKey = parentChatId || "__draft__";
    if (session.messages.length > 0 && !session.historyLoading) {
        snaps.current.set(activeKey, session.messages);
    } else {
        snaps.current.delete(activeKey);
    }
    const slotIds = [...snaps.current.keys()];
    if (!slotIds.includes(activeKey) && (session.historyLoading || session.historyFailed || viewingThread)) slotIds.push(activeKey);

    const [threadDrafts, setThreadDrafts] = React.useState<Record<string, string>>({});
    const threadRequests = useRef(new Set<string>());
    const [sendingThreads, setSendingThreads] = React.useState<ReadonlySet<string>>(() => new Set());
    const threadBusy = viewingThread?.status === "running" || viewingThread?.status === "pending";
    const viewingThreadId = viewingThread?.id ?? null;
    const threadDraft = viewingThreadId ? threadDrafts[viewingThreadId] ?? readComposerDraftText(viewingThreadId) : "";
    const updateThreadDraft = (id: string, text: string) => {
        setThreadDrafts((previous) => ({ ...previous, [id]: text }));
        writeComposerDraftText(id, text);
    };
    const sendToThread = () => {
        const text = threadDraft.trim();
        const thread = viewingThread;
        if (!text || !thread || threadRequests.current.has(thread.id)) return;
        threadRequests.current.add(thread.id);
        setSendingThreads(new Set(threadRequests.current));
        updateThreadDraft(thread.id, "");
        void commands.messageThread(thread.id, text, session.project_path).then(() => {
            window.dispatchEvent(new CustomEvent("shape-thread-refresh", { detail: { id: thread.id } }));
        }).catch(() => {
            setThreadDrafts((previous) => {
                if (previous[thread.id]) return previous;
                return { ...previous, [thread.id]: threadDraft };
            });
            if (!readComposerDraftText(thread.id)) writeComposerDraftText(thread.id, threadDraft);
            notify.error("Couldn't send the subagent reply", "Try again.");
        }).finally(() => {
            threadRequests.current.delete(thread.id);
            setSendingThreads(new Set(threadRequests.current));
        });
    };
    const composerInput = viewingThread ? threadDraft : session.inputValue;
    const composerLoading = viewingThread ? !!threadBusy : session.isLoading;
    const composerHistory = useMemo(
        () => session.messages,
        // Freeze history identity while a turn streams so the composer can skip token paints.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [session.isLoading, session.conversationId, session.isLoading ? 0 : session.messages],
    );
    const composerActions = useRef({
        viewingThread,
        sendToThread,
        updateThreadDraft,
        handleInputChange: session.handleInputChange,
        handleKeyDown: session.handleKeyDown,
        handleSendMessage: session.handleSendMessage,
        handleStopMessage: session.handleStopMessage,
        handleAcceptAll: session.handleAcceptAll,
        handleRejectAll: session.handleRejectAll,
        handleAcceptEdit: session.handleAcceptEdit,
        handleRejectEdit: session.handleRejectEdit,
        handleNewChat: session.handleNewChat,
    });
    useLayoutEffect(() => {
        composerActions.current = {
            viewingThread,
            sendToThread,
            updateThreadDraft,
            handleInputChange: session.handleInputChange,
            handleKeyDown: session.handleKeyDown,
            handleSendMessage: session.handleSendMessage,
            handleStopMessage: session.handleStopMessage,
            handleAcceptAll: session.handleAcceptAll,
            handleRejectAll: session.handleRejectAll,
            handleAcceptEdit: session.handleAcceptEdit,
            handleRejectEdit: session.handleRejectEdit,
            handleNewChat: session.handleNewChat,
        };
    });
    const onComposerInputChange = useCallback((event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const thread = composerActions.current.viewingThread;
        if (thread) composerActions.current.updateThreadDraft(thread.id, event.target.value);
        else composerActions.current.handleInputChange(event);
    }, []);
    const onComposerKeyDown = useCallback((event: React.KeyboardEvent) => {
        if (composerActions.current.viewingThread) {
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                composerActions.current.sendToThread();
            }
            return;
        }
        composerActions.current.handleKeyDown(event);
    }, []);
    const onComposerSend = useCallback(() => {
        if (composerActions.current.viewingThread) composerActions.current.sendToThread();
        else void composerActions.current.handleSendMessage();
    }, []);
    const onComposerStop = useCallback(() => {
        const thread = composerActions.current.viewingThread;
        if (thread) void commands.stopChatMessage(thread.id);
        else void composerActions.current.handleStopMessage();
    }, []);
    const onComposerAcceptAll = useCallback(() => {
        void composerActions.current.handleAcceptAll();
    }, []);
    const onComposerRejectAll = useCallback(() => {
        void composerActions.current.handleRejectAll();
    }, []);
    const onComposerAcceptEdit = useCallback((id: string) => {
        void composerActions.current.handleAcceptEdit(id);
    }, []);
    const onComposerRejectEdit = useCallback((id: string) => {
        void composerActions.current.handleRejectEdit(id);
    }, []);
    const onComposerNewChat = useCallback(() => {
        void composerActions.current.handleNewChat();
    }, []);

    const composer = (
        <ChatInput
            inputValue={composerInput}
            isLoading={composerLoading}
            uploadedFiles={viewingThread ? [] : session.uploadedFiles}
            threadReply={!!viewingThread}
            sendPending={viewingThreadId ? sendingThreads.has(viewingThreadId) : !session.draftReady || session.historyLoading || session.historyFailed}
            onInputChange={onComposerInputChange}
            onKeyDown={onComposerKeyDown}
            onSendMessage={onComposerSend}
            onStopMessage={onComposerStop}
            hasRunningSubagents={!viewingThread && helpersRunning}
            onStopSubagents={() => { if (parentChatId) setStopHelpersFor(parentChatId); }}
            setUploadedFiles={session.setUploadedFiles}
            addUploadedFiles={session.addUploadedFiles}
            selectedModel={viewingThread?.model || session.selectedModel}
            setSelectedModel={session.setSelectedModel}
            selectedWorkerModels={session.selectedWorkerModels}
            setSelectedWorkerModels={session.setSelectedWorkerModels}
            talkSurface={talk}
            talkName={talkName}
            talkMark={talkMark}
            reasoningEffort={session.reasoningEffort}
            setReasoningEffort={session.setReasoningEffort}
            modelEfforts={session.modelEfforts}
            setModelEffort={session.setModelEffort}
            historyMessages={composerHistory}
            pendingEdits={session.pendingEdits}
            onAcceptAllEdits={onComposerAcceptAll}
            onRejectAllEdits={onComposerRejectAll}
            onAcceptEdit={onComposerAcceptEdit}
            onRejectEdit={onComposerRejectEdit}
            projectRuleFiles={session.projectRuleFiles}
            onNewChat={onComposerNewChat}
            variant={embedded || !isEmpty ? "default" : "empty"}
            folderLocked={workspaceModeId === "Code" && !session.project_path}
        />
    );

    const sectionPadding = embedded ? "p-2" : "p-4";
    const columnWidth = embedded ? "w-full max-w-none" : "w-full max-w-4xl";

    const chatColumn = (
        <>
            <div className={cn("relative min-h-0 flex-1", emptyStage && "hidden")}>
                {slotIds.map((id) => {
                    const live = id === activeKey;
                    const slotMessages = live ? session.messages : snaps.current.get(id) ?? [];
                    return (
                        <div
                            key={id}
                            hidden={!live}
                            ref={live ? session.scrollContainerRef : undefined}
                            data-chat-scroll={live ? "" : undefined}
                            onScroll={live ? session.handleScroll : undefined}
                            onKeyDown={live ? (e) => {
                                if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
                                const target = e.target as HTMLElement | null;
                                if (target?.closest("textarea, input, [contenteditable='true']")) return;
                                e.preventDefault();
                                const root = e.currentTarget;
                                const range = document.createRange();
                                range.selectNodeContents(root);
                                const sel = window.getSelection();
                                sel?.removeAllRanges();
                                sel?.addRange(range);
                            } : undefined}
                            className={cn("absolute inset-0 z-0 flex flex-col overflow-y-auto overflow-x-clip no-scrollbar select-text", sectionPadding)}
                        >
                            <div className={cn("mx-auto flex min-h-full w-full min-w-0 flex-col", columnWidth)}>
                                {live && session.historyLoading ? (
                                    <div className="flex flex-1 items-center justify-center gap-2 text-sm text-text-muted">
                                        <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                                        Loading conversation...
                                    </div>
                                ) : live && session.historyFailed ? (
                                    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-text-muted">
                                        <span role="status">Couldn't load this chat.</span>
                                        <Button type="button" variant="ghost" size="sm" onClick={() => {
                                            if (parentChatId) void session.handleLoadConversation(parentChatId, { force: true });
                                        }}>Try again</Button>
                                    </div>
                                ) : live && viewingThread ? (
                                    <SubagentChatView key={viewingThread.id} card={viewingThread} />
                                ) : (
                                    <>
                                    <KeptThread
                                        messages={slotMessages}
                                        isLoading={live && session.isLoading}
                                        activityLabel={live ? session.activityLabel : null}
                                        statusText={live ? session.statusText : null}
                                        messagesEndRef={live ? session.messagesEndRef : dormantEnd}
                                        handlers={threadHandlers}
                                        surface={talk ? "talk" : "code"}
                                        talkMark={talkMark}
                                        talkName={talkName}
                                        conversationId={id}
                                        pendingEdits={live && !talk ? session.pendingEdits : undefined}
                                    />
                                    </>
                                )}
                            </div>
                        </div>
                    );
                })}
                <div
                    className="pointer-events-none absolute inset-x-0 top-0 z-20 h-4 bg-linear-to-b from-panel to-transparent"
                    aria-hidden
                />
                {turnCount >= 2 && !embedded && !emptyStage && !viewingThread ? (
                    <div className="pointer-events-none absolute inset-y-0 right-1 z-10 hidden w-9 py-6 md:flex lg:right-3">
                        <div className="pointer-events-auto flex h-full w-full items-stretch justify-end">
                            <ChatHistoryStepper
                                className="h-full"
                                turnCount={turnCount}
                                activeIndex={activeTurn}
                                onSelect={selectTurn}
                                turnLabels={turnLabels}
                            />
                        </div>
                    </div>
                ) : null}
            </div>

            {emptyStage ? (
                <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden">
                    <Starfield />
                    <div
                        className={cn("relative z-10 flex w-full shrink-0 flex-col items-center gap-4", sectionPadding, columnWidth)}
                    >
                        <ChatEmptyState modelId={session.selectedModel} />
                        <div className="w-full">
                            {composer}
                        </div>
                    </div>
                </div>
            ) : (
                <div className={cn("relative z-20 w-full shrink-0 overflow-visible", embedded ? "px-2 pb-2" : "px-4 pb-3")}>
                    <div className={cn("relative mx-auto w-full overflow-visible", columnWidth)}>
                        <div
                            className="pointer-events-none absolute inset-x-0 bottom-full h-4 bg-linear-to-t from-panel to-transparent"
                            aria-hidden
                        />
                        {session.scrolledFromBottom && newBelow > 0 && !hideNewBelow ? (
                            <div className="pointer-events-none absolute inset-x-0 bottom-full z-30 mb-3 flex justify-center">
                                <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-[#1c3252] px-2 py-1 text-sm text-[#b5d5ff] shadow-sm">
                                    <button
                                        type="button"
                                        className="inline-flex items-center gap-1.5 px-1.5 py-0.5"
                                        onClick={jumpToLatest}
                                    >
                                        <ArrowDown size={17} />
                                        {newBelow} New Message{newBelow === 1 ? "" : "s"}
                                    </button>
                                    <button
                                        type="button"
                                        aria-label="Dismiss new messages"
                                        className="flex size-6 items-center justify-center rounded-full text-text-muted hover:text-text-primary"
                                        onClick={() => setHideNewBelow(true)}
                                    >
                                        <CloseSmall size={17} />
                                    </button>
                                </div>
                            </div>
                        ) : null}
                        {composer}
                    </div>
                </div>
            )}
        </>
    );

    return (
        <div className={cn("flex h-full w-full flex-col overflow-hidden font-sans", className)}>
            {embedded || !showTitlebar ? null : titlebar}

            <div
                className={cn(
                    "relative flex min-h-0 flex-1 flex-col",
                    emptyStage ? "overflow-visible" : "overflow-hidden",
                )}
            >
                {chatColumn}
            </div>
            <ChatErrorDialog
                message={session.sendError}
                onDismiss={() => session.setSendError(null)}
                onRetry={() => {
                    session.setSendError(null);
                    void session.handleSendMessage();
                }}
            />
            <AlertDialog open={stopHelpersFor !== null} onOpenChange={(open) => { if (!open) setStopHelpersFor(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Stop subagents?</AlertDialogTitle>
                        <AlertDialogDescription>Running subagents in this chat will be stopped. Their unfinished work may be lost.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep running</AlertDialogCancel>
                        <AlertDialogAction variant="danger" onClick={() => {
                            const id = stopHelpersFor;
                            if (id) void commands.stopChatHelpers(id).catch(() => notify.error("Couldn't stop subagents", "Try again."));
                        }}>Stop subagents</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
