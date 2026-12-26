"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, CloseSmall } from "@coolicons/react";
import { cn } from "@/lib/utils";
import { useChatSession } from "../lib/use-chat-session";
import { groupChatMessages } from "../lib/chat-session-utils";
import { publishChatCrumb } from "../lib/chat-crumb";
import { ChatTitlebar, resolveChatCrumbTitle } from "./shell/titlebar";
import { ChatInput } from "./composer/input";
import { ChatMessageList } from "./message/list";
import { ChatErrorDialog } from "./blocks/error";
import { ChatEmptyState } from "./shell/empty";
import { SphereOrbit } from "./shell/sphere-orbit";
import { isTalkWorkspace, useWorkspaceMode } from "@/lib/ui/workspace-mode";
import { parseMessageForChat, type Chunk } from "./md/renderer";
import type { ComposerTaskItem } from "./composer/activity";
import { ChatHistoryStepper, useChatTurnActive } from "./shell/history-stepper";
import { useSyncChatGenerating } from "../lib/generating-chats";
import { SubagentChatView } from "@/features/agent/subagents/view";
import {
    closeSubagent,
    extractSubagentsFromText,
    getActiveSubagent,
    getSubagents,
    openSubagent,
    setSubagentParentConversation,
    subagentDisplayTitle,
    subscribeSubagents,
    upsertSubagent,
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
                edits.length > 0 ? (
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
    React.useEffect(() => {
        setSubagentParentConversation(session.conversationId);
        return () => setSubagentParentConversation(null);
    }, [session.conversationId]);

    React.useEffect(() => {
        return () => {
            window.speechSynthesis?.cancel();
        };
    }, [session.conversationId, session.activeChatTabId]);

    React.useEffect(() => {
        const onOpen = (e: Event) => {
            const detail = (e as CustomEvent<{ id?: string; parentId?: string }>).detail;
            const id = detail?.id;
            if (!id) return;
            void (async () => {
                openSubagent(id);
                if (detail.parentId && detail.parentId !== session.conversationId && detail.parentId !== session.activeChatTabId) {
                    await session.handleSelectChatTab(detail.parentId);
                    openSubagent(id);
                }
            })();
        };
        const onOpenForParent = (e: Event) => {
            const parentId = (e as CustomEvent<{ parentId?: string }>).detail?.parentId;
            const fromMessages = session.messages
                .map((m) => extractSubagentsFromText(m.content || "", parentId))
                .flat();
            const first = fromMessages[0];
            void (async () => {
                if (parentId && parentId !== session.conversationId && parentId !== session.activeChatTabId) {
                    await session.handleSelectChatTab(parentId);
                }
                if (first) {
                    upsertSubagent({
                        id: first.id,
                        title: first.title,
                        task: first.task,
                        model: first.model,
                        transcript: first.transcript,
                        activity: first.task || "Working…",
                        status: first.status,
                        parentId,
                    });
                    openSubagent(first.id);
                    return;
                }
                const liveFirst = parentId
                    ? getSubagents().find((c) => c.parentId === parentId)
                    : getSubagents()[0];
                if (liveFirst) openSubagent(liveFirst.id);
            })();
        };
        window.addEventListener("shape-open-subagent", onOpen as EventListener);
        window.addEventListener("shape-open-subagents-for", onOpenForParent as EventListener);
        return () => {
            window.removeEventListener("shape-open-subagent", onOpen as EventListener);
            window.removeEventListener("shape-open-subagents-for", onOpenForParent as EventListener);
        };
    }, [session.handleSelectChatTab, session.messages, session.conversationId, session.activeChatTabId]);
    useSyncChatGenerating(session.conversationId ?? session.activeChatTabId, session.isLoading);

    const taskItems = useMemo((): ComposerTaskItem[] => {
        let todos: Chunk | undefined;
        for (let i = session.messages.length - 1; i >= 0; i--) {
            const message = session.messages[i];
            if (message?.role !== "assistant") continue;
            const block = parseMessageForChat(message).find((chunk) => chunk.type === "todos" && chunk.todos?.length);
            if (block) {
                todos = block;
                break;
            }
        }
        if (!todos?.todos?.length) return [];
        return todos.todos
            .filter((item) => item.status !== "cancelled")
            .map((item) => ({
                id: item.id || item.label,
                label: item.label,
                status: item.status === "done"
                    ? "done" as const
                    : item.status === "active" && session.isLoading
                        ? "running" as const
                        : "pending" as const,
            }));
    }, [session.messages, session.isLoading]);

    const panelTodos = useMemo(() => {
        let block: Chunk | undefined;
        for (let i = session.messages.length - 1; i >= 0; i--) {
            const message = session.messages[i];
            if (message?.role !== "assistant") continue;
            const found = parseMessageForChat(message).find((chunk) => chunk.type === "todos" && chunk.todos?.length);
            if (found) {
                block = found;
                break;
            }
        }
        return (block?.todos ?? [])
            .filter((item) => item.status !== "cancelled")
            .map((item) => ({
                id: item.id || item.label,
                label: item.label,
                status: item.status === "active" && !session.isLoading ? "pending" as const : item.status,
                detail: item.detail,
                estimate: item.estimate,
            }));
    }, [session.messages, session.isLoading]);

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

    const extractedSubagents = useMemo(() => {
        const parentId = session.conversationId ?? session.activeChatTabId ?? undefined;
        const seen = new Map<string, ReturnType<typeof extractSubagentsFromText>[number]>();
        for (const m of session.messages) {
            for (const item of extractSubagentsFromText(m.content || "", parentId)) {
                seen.set(item.id, item);
            }
        }
        return [...seen.values()].map((item) => ({
            id: item.id,
            title: item.title,
            activity: item.task || "Working…",
            task: item.task,
            model: item.model,
            transcript: item.transcript,
            status: item.status,
            parentId,
            updatedAt: Date.now(),
        }));
    }, [session.messages, session.conversationId, session.activeChatTabId]);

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

    const activeThread = React.useSyncExternalStore(subscribeSubagents, getActiveSubagent, getActiveSubagent);
    const parentChatId = session.conversationId ?? session.activeChatTabId;
    const viewingThread = activeThread && (!activeThread.parentId || activeThread.parentId === parentChatId)
        ? activeThread
        : null;

    const titlebar = (
        <ChatTitlebar
            title={crumbTitle}
            conversationId={parentChatId}
            recentIds={(session.recentConvs ?? []).map((c) => c.id)}
            timestamp={
                conv?.timestamp
                ?? session.messages.at(-1)?.timestamp
                ?? null
            }
            subagentTitle={viewingThread ? subagentDisplayTitle(viewingThread) : null}
            extractedSubagents={extractedSubagents}
            busy={session.isLoading}
            subagentBusy={viewingThread?.status === "running" || viewingThread?.status === "pending"}
            onCloseSubagent={() => closeSubagent()}
        />
    );

    const turnCount = session.messageGroups.length;
    const [activeTurn, selectTurn] = useChatTurnActive(
        session.scrollContainerRef,
        turnCount,
        { streaming: session.isLoading },
    );

    const isEmpty = session.messages.length === 0 && !session.historyLoading;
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
    const emptyStageRef = React.useRef<HTMLDivElement>(null);
    const emptyStackRef = React.useRef<HTMLDivElement>(null);
    const [emptyTop, setEmptyTop] = React.useState(0);
    const emptyTopMotion = React.useRef(false);

    React.useLayoutEffect(() => {
        if (!emptyStage) {
            emptyTopMotion.current = false;
            return;
        }
        const stage = emptyStageRef.current;
        const stack = emptyStackRef.current;
        if (!stage || !stack) return;

        const place = () => {
            return Math.max(16, Math.round((stage.clientHeight - stack.offsetHeight) / 2));
        };

        setEmptyTop(place());
        const ro = new ResizeObserver(() => {
            setEmptyTop(place());
        });
        ro.observe(stage);
        ro.observe(stack);
        const raf = window.requestAnimationFrame(() => {
            emptyTopMotion.current = true;
        });
        return () => {
            ro.disconnect();
            window.cancelAnimationFrame(raf);
        };
    }, [emptyStage]);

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
    if (!slotIds.includes(activeKey) && (session.historyLoading || viewingThread)) slotIds.push(activeKey);

    const [threadDraft, setThreadDraft] = React.useState("");
    const threadBusy = viewingThread?.status === "running" || viewingThread?.status === "pending";
    const sendToThread = () => {
        const text = threadDraft.trim();
        const thread = viewingThread;
        if (!text || !thread) return;
        setThreadDraft("");
        void commands.messageThread(thread.id, text, session.project_path).then(() => {
            window.dispatchEvent(new CustomEvent("shape-thread-refresh", { detail: { id: thread.id } }));
        }).catch(() => {
            setThreadDraft(text);
        });
    };
    const composerInput = viewingThread ? threadDraft : session.inputValue;
    const composerLoading = viewingThread ? !!threadBusy : session.isLoading;

    const composer = (
        <ChatInput
            inputValue={composerInput}
            isLoading={composerLoading}
            uploadedFiles={session.uploadedFiles}
            onInputChange={viewingThread ? (event) => setThreadDraft(event.target.value) : session.handleInputChange}
            onKeyDown={viewingThread ? (event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    sendToThread();
                }
            } : session.handleKeyDown}
            onSendMessage={() => {
                if (viewingThread) sendToThread();
                else void session.handleSendMessage();
            }}
            onStopMessage={() => {
                if (viewingThread) void commands.stopChatMessage(viewingThread.id);
                else void session.handleStopMessage();
            }}
            setUploadedFiles={session.setUploadedFiles}
            addUploadedFiles={session.addUploadedFiles}
            selectedModel={session.selectedModel}
            setSelectedModel={session.setSelectedModel}
            selectedWorkerModels={session.selectedWorkerModels}
            setSelectedWorkerModels={session.setSelectedWorkerModels}
            talkSurface={talk}
            talkName={talkName}
            talkMark={talkMark}
            activityLabel={session.activityLabel}
            optimizingPrompt={session.optimizingPrompt}
            reasoningEffort={session.reasoningEffort}
            setReasoningEffort={session.setReasoningEffort}
            modelEfforts={session.modelEfforts}
            setModelEffort={session.setModelEffort}
            historyMessages={session.messages}
            pendingEdits={session.pendingEdits}
            onAcceptAllEdits={() => void session.handleAcceptAll()}
            onRejectAllEdits={() => void session.handleRejectAll()}
            onAcceptEdit={(id) => void session.handleAcceptEdit(id)}
            onRejectEdit={(id) => void session.handleRejectEdit(id)}
            taskItems={isEmpty ? [] : taskItems}
            queuedMessages={session.messageQueue}
            onEditQueuedMessage={session.handleEditQueuedMessage}
            onRemoveQueuedMessage={session.handleRemoveQueuedMessage}
            onSendQueuedNow={session.handleSendQueuedNow}
            projectRuleFiles={session.projectRuleFiles}
            onNewChat={() => {
                void session.handleNewChat();
            }}
            variant={embedded || !isEmpty ? "default" : "empty"}
            folderLocked={workspaceModeId === "Code" && !session.project_path}
        />
    );

    const insetX = embedded ? "px-2" : "px-5 md:px-6";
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
                            className={cn("absolute inset-0 z-0 flex flex-col overflow-y-auto overflow-x-clip no-scrollbar select-text", insetX)}
                        >
                            <div className={cn("mx-auto flex min-h-full w-full min-w-0 flex-col", columnWidth, embedded ? "pb-16 pt-5" : "pb-80 pt-12")}>
                                {live && session.historyLoading ? (
                                    <div className="flex flex-1 items-center justify-center gap-2 text-sm text-text-muted">
                                        <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                                        Loading conversation...
                                    </div>
                                ) : live && viewingThread ? (
                                    <SubagentChatView />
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
                    className="pointer-events-none absolute inset-x-0 top-0 z-20 h-20 bg-linear-to-b from-panel to-transparent"
                    aria-hidden
                />
                {turnCount >= 2 && !embedded && !emptyStage ? (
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
                <div
                    ref={emptyStageRef}
                    className="relative flex min-h-0 flex-1 flex-col items-center overflow-hidden"
                >
                    <SphereOrbit bleedTop holeRef={emptyStackRef} query={session.inputValue} className="absolute inset-0 z-0" />
                    <div
                        ref={emptyStackRef}
                        className={cn("relative z-10 flex w-full shrink-0 flex-col items-center gap-4", insetX, columnWidth)}
                        style={{
                            marginTop: emptyTop,
                            transition: emptyTopMotion.current
                                ? "margin-top 920ms cubic-bezier(0.22, 1, 0.36, 1)"
                                : "none",
                        }}
                    >
                        <ChatEmptyState modelId={session.selectedModel} />
                        <div className="w-full">
                            {composer}
                        </div>
                    </div>
                </div>
            ) : (
                <div className={cn("relative z-20 w-full shrink-0 overflow-visible", insetX)}>
                    <div className={cn("relative mx-auto w-full overflow-visible", columnWidth)}>
                        <div
                            className="pointer-events-none absolute inset-x-0 bottom-full h-20 bg-linear-to-t from-panel to-transparent"
                            aria-hidden
                        />
                        {session.scrolledFromBottom && newBelow > 0 && !hideNewBelow ? (
                            <div className="pointer-events-none absolute inset-x-0 bottom-full z-30 mb-3 flex justify-center">
                                <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-border/60 bg-panel px-2 py-1 text-sm text-[#7eb6ff] shadow-sm">
                                    <button
                                        type="button"
                                        className="inline-flex items-center gap-1.5 px-1.5 py-0.5"
                                        onClick={jumpToLatest}
                                    >
                                        <ArrowDown size={14} />
                                        {newBelow} New Message{newBelow === 1 ? "" : "s"}
                                    </button>
                                    <button
                                        type="button"
                                        aria-label="Dismiss new messages"
                                        className="flex size-6 items-center justify-center rounded-full text-text-muted hover:text-text-primary"
                                        onClick={() => setHideNewBelow(true)}
                                    >
                                        <CloseSmall size={14} />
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
        </div>
    );
}
