"use client";

import React from "react";
import { listen } from "@tauri-apps/api/event";
import { commands, Conversation, useProjectState } from "@/lib/backend";
import { useChatStream } from "./chat-stream-store";
import { NEW_CHAT_TAB_ID, isEphemeralChatTabId, isThreadTabId, placeThreadTab, type ChatTab } from "../ui/shell/tabs";
import { isMockChatId, mockConversation, mockConversations, useMockChats } from "@/lib/dev/mock-chats";

const RETIRED_UI_TAB_ID = "__demo_chat__";

function dropRetiredTabs(tabs: ChatTab[]): ChatTab[] {
    return tabs.filter((tab) => tab.id !== RETIRED_UI_TAB_ID);
}
import { openChatHistoryMenu } from "../ui/shell/history";
import { parseMessageContent, type Chunk } from "../ui/md/renderer";
import { clearTaskGrantIfSame, peekTaskGrant } from "./task-grant";
import {
    setProposedEdit,
    getProposedEdit,
    clearProposedEdit,
    clearAllProposedEdits,
    setCurrentConversationId,
    markFileResolved,
    isFileResolved,
    getResolvedFiles,
    getResolvedContentHash,
    editContentHash,
    pathsEqual,
} from "./proposed-edits";
import {
    resolveChatFilePath,
    syncProposedEditsFromMessages,
    groupChatMessages,
} from "./chat-session-utils";
import { getSettings } from "@/lib/settings";
import { getVisibleModels, resolveChatModels, sanitizeEnabledModels, subagentModelsForSend } from "@/lib/settings/models";
import { getCatalogDefaultEnabledIds, getCatalogModels, isCatalogModelAllowed, useShapeCatalog } from "@/lib/catalog/store";
import { useShapeAuth } from "@/lib/cloud/store";
import { notify } from "@/features/notifications";
import { captureTelemetry, captureTelemetryError } from "@/lib/telemetry";
import {
    isIncognitoChat,
    purgeIncognitoConversation,
    setIncognitoChat,
} from "@/lib/chat/incognito";
import { messageLengthBucket } from "@/lib/telemetry/sanitize";
import { shouldOptimizePrompt } from "@/lib/chat/estimate-tokens";
import { chatMark, clearNextChat, ensureDraftForCurrentMode, laneFor, lastLaneChat, sealNextChat } from "@/lib/sidebar/chat-lanes";
import { isPlaceholderView } from "./live-turn-key";
import { applySubagentEvent } from "@/features/agent/subagents/store";
import { hasGeneratingChats } from "./generating-chats";
import { getWorkspaceMode, isTalkWorkspace, useWorkspaceMode } from "@/lib/ui/workspace-mode";
import { conversationStorePath } from "@/lib/chat/conversation-store";
import { getSelectedTalkMediaId } from "@/lib/chat/talk-media";
import { buildMessageWithMentions, type SelectionSnapshot } from "@/lib/chat/mentions";
import { buildPlanBuildMessage } from "@/lib/chat/continue-action";
import { listProjectRuleFiles, loadProjectRules } from "@/lib/workspace/rules";
import { isWorkspaceTrusted } from "@/lib/workspace/trust";
import { clearAllDesignPreviewSessions } from "@/lib/agent-preview/store";
import {
    createPendingAttachment,
    processAttachment,
    type ComposerAttachment,
} from "@/features/chat/ui/composer/attachments";
import type { ReasoningEffort } from "../ui/composer/reasoning-effort";
function chatTabsStorageKey(projectPath: string | null | undefined) {
    const norm = (projectPath || "").replace(/\\/g, "/").toLowerCase();
    return `shape-chat-open-tabs:${norm || "__none__"}`;
}

function readPersistedChatTabs(projectPath: string | null | undefined): {
    tabs: ChatTab[];
    activeId: string;
} | null {
    try {
        const raw = localStorage.getItem(chatTabsStorageKey(projectPath));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { tabs?: ChatTab[]; activeId?: string };
        if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
        const tabs = parsed.tabs.filter(
            (t) => t && typeof t.id === "string" && typeof t.title === "string",
        );
        if (tabs.length === 0) return null;
        const activeId =
            typeof parsed.activeId === "string"
            && tabs.some((t) => t.id === parsed.activeId)
                ? parsed.activeId
                : tabs[0]!.id;
        return { tabs, activeId };
    } catch {
        return null;
    }
}

function writePersistedChatTabs(
    projectPath: string | null | undefined,
    tabs: ChatTab[],
    activeId: string,
) {
    try {
        const persistable = tabs.filter(
            (t) => !isEphemeralChatTabId(t.id) || t.id === NEW_CHAT_TAB_ID,
        );
        const nextActive = persistable.some((tab) => tab.id === activeId)
            ? activeId
            : (persistable[0]?.id ?? NEW_CHAT_TAB_ID);
        localStorage.setItem(
            chatTabsStorageKey(projectPath),
            JSON.stringify({ tabs: persistable, activeId: nextActive }),
        );
    } catch {
        /* ignore */
    }
}

const COMPOSER_PREFS_KEY = "shape-composer";

type ComposerPrefs = {
    model?: string;
    effort?: ReasoningEffort;
    efforts?: Record<string, ReasoningEffort>;
    fast?: boolean;
};

function asEffort(value: unknown): ReasoningEffort | undefined {
    const stored = value === "super" ? "max" : value;
    return stored === "low" || stored === "high" || stored === "ultra" || stored === "max" ? stored : undefined;
}

function readComposerPrefs(): ComposerPrefs {
    if (typeof window === "undefined") return {};
    try {
        const raw = localStorage.getItem(COMPOSER_PREFS_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as {
            model?: string;
            effort?: string;
            efforts?: Record<string, string>;
            fast?: boolean;
        };
        const efforts: Record<string, ReasoningEffort> = {};
        if (parsed.efforts && typeof parsed.efforts === "object") {
            for (const [id, value] of Object.entries(parsed.efforts)) {
                const effort = asEffort(value);
                if (effort) efforts[id] = effort;
            }
        }
        const effort = asEffort(parsed.effort);
        if (parsed.model && effort && !efforts[parsed.model]) efforts[parsed.model] = effort;
        return {
            model: typeof parsed.model === "string" ? parsed.model : undefined,
            effort,
            efforts,
            fast: typeof parsed.fast === "boolean" ? parsed.fast : undefined,
        };
    } catch {
        return {};
    }
}

/** Priority routing when credits are healthy. Low balances stay on standard. */
function priorityTierForCredits(remaining: number, included: number): string | null {
    if (!Number.isFinite(remaining) || remaining <= 0) return null;
    if (included > 0 && remaining / included < 0.2) return null;
    return "priority";
}

/** Free usage first. The selected model only after that allowance is gone and paid credits remain. */
function goldfishModelForSend(
    selected: string,
    freeUsedPercent: number | null | undefined,
    creditsRemaining: number | null | undefined,
): string {
    const freeLeft = typeof freeUsedPercent === "number" && freeUsedPercent < 100;
    const paidLeft = typeof creditsRemaining === "number" && creditsRemaining > 0;
    if (freeLeft || !paidLeft || !selected || selected === "auto" || selected === "openrouter/auto") {
        return "auto";
    }
    return selected;
}

function writeComposerPrefs(prefs: ComposerPrefs) {
    try {
        localStorage.setItem(COMPOSER_PREFS_KEY, JSON.stringify(prefs));
    } catch {
        /* ignore */
    }
}

export function useChatSession() {
    const [uploadedFiles, setUploadedFiles] = React.useState<ComposerAttachment[]>([]);

    const addUploadedFiles = React.useCallback((files: File[], peaks?: number[][]) => {
        if (files.length === 0) return;
        const pending = files.map((file, index) => createPendingAttachment(file, peaks?.[index]));
        setUploadedFiles((prev) => [...prev, ...pending]);
        for (const att of pending) {
            void processAttachment(att).then((ready) => {
                setUploadedFiles((prev) => prev.map((a) => (a.id === ready.id ? ready : a)));
            });
        }
    }, []);
    const uploadedFilesRef = React.useRef(uploadedFiles);
    uploadedFilesRef.current = uploadedFiles;
    const [optimizingPrompt, setOptimizingPrompt] = React.useState(false);
    const [inputValue, setInputValue] = React.useState(() => {
        try {
            return localStorage.getItem("shape-chat-input") || "";
        } catch {
            return "";
        }
    });
    const [messageQueue, setMessageQueue] = React.useState<{ id: string; content: string }[]>([]);
    const [historyLoading, setHistoryLoading] = React.useState(false);
    const messageQueueRef = React.useRef(messageQueue);
    messageQueueRef.current = messageQueue;
    const [projectRuleFiles, setProjectRuleFiles] = React.useState<string[]>([]);
    const editingQueueIdRef = React.useRef<string | null>(null);
    const {
        messages,
        setMessages,
        isLoading,
        activityLabel,
        sendError,
        setSendError,
        contextSummarized,
        setContextSummarized,
        syncFromBackend,
        appendUserOptimistic,
        setViewingConversation,
        resumeLiveConversation,
        stopLiveTurn,
        startDraftChat,
        peekSnapshot,
    } = useChatStream();
    const [recentConvs, setRecentConvs] = React.useState<Conversation[]>([]);
    const [chatTitle, setChatTitle] = React.useState<string>("New Chat");
    const [openChatTabs, setOpenChatTabs] = React.useState<ChatTab[]>(() =>
        dropRetiredTabs([{ id: NEW_CHAT_TAB_ID, title: "New Chat" }]),
    );
    const [activeChatTabId, setActiveChatTabId] = React.useState<string>(NEW_CHAT_TAB_ID);
    const [selectedModel, setSelectedModel] = React.useState(
        () => readComposerPrefs().model || "auto",
    );
    const [modelEfforts, setModelEfforts] = React.useState<Record<string, ReasoningEffort>>(
        () => readComposerPrefs().efforts ?? {},
    );
    const [selectedWorkerModels, setSelectedWorkerModels] = React.useState<string[]>([]);
    const selectedModelRef = React.useRef(selectedModel);
    selectedModelRef.current = selectedModel;
    const appliedDefaultModelRef = React.useRef(Boolean(readComposerPrefs().model));
    const [selectedMode, setSelectedMode] = React.useState("Code");
    const selectedModeRef = React.useRef(selectedMode);
    selectedModeRef.current = selectedMode;
    const reasoningEffort = modelEfforts[selectedModel] ?? "low";
    const setReasoningEffort = React.useCallback((effort: ReasoningEffort) => {
        const id = selectedModelRef.current;
        setModelEfforts((prev) => ({ ...prev, [id]: effort }));
    }, []);
    const setModelEffort = React.useCallback((modelId: string, effort: ReasoningEffort) => {
        setModelEfforts((prev) => ({ ...prev, [modelId]: effort }));
    }, []);
    const [fastMode, setFastMode] = React.useState(() => readComposerPrefs().fast ?? true);
    const tabsHydratedForRef = React.useRef<string | null>(null);
    const seenStoreRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        setSelectedMode((mode) =>
            mode === "Debug" || mode === "Security"
                ? "Review"
                : mode === "Design" || mode === "Visual"
                  ? "Code"
                  : mode,
        );
    }, []);
    const [conversationId, setConversationId] = React.useState<string | null>(null);

    const syncOpenTabs = React.useCallback((
        convId: string | null,
        title: string,
        opts?: { activate?: boolean; parentId?: string },
    ) => {
        if (convId && isThreadTabId(convId)) return;
        const activate = opts?.activate !== false;
        if (!convId) {
            if (activate) setActiveChatTabId(NEW_CHAT_TAB_ID);
            setOpenChatTabs((prev) => {
                const hasDraft = prev.some((tab) => tab.id === NEW_CHAT_TAB_ID);
                if (hasDraft) {
                    return prev.map((tab) =>
                        tab.id === NEW_CHAT_TAB_ID ? { ...tab, title: title || "New Chat" } : tab,
                    );
                }
                return [{ id: NEW_CHAT_TAB_ID, title: title || "New Chat" }, ...prev];
            });
            return;
        }

        if (activate) setActiveChatTabId(convId);
        setOpenChatTabs((prev) => {
            const withoutDraft = prev.filter((tab) => tab.id !== NEW_CHAT_TAB_ID);
            const existing = withoutDraft.find((tab) => tab.id === convId);
            if (existing) {
                return withoutDraft.map((tab) =>
                    tab.id === convId
                        ? {
                            ...tab,
                            title: title || tab.title,
                            parentId: opts?.parentId ?? tab.parentId,
                        }
                        : tab,
                );
            }
            const nextTab: ChatTab = {
                id: convId,
                title: title || (isThreadTabId(convId) ? "Thread" : "Chat"),
                parentId: opts?.parentId,
            };
            if (opts?.parentId || isThreadTabId(convId)) {
                return placeThreadTab(withoutDraft, nextTab);
            }
            return [...withoutDraft, nextTab];
        });
    }, []);

    const [resolvedFiles, setResolvedFiles] = React.useState<Set<string>>(() => new Set());
    /** Bumped on every Keep/Undo so pendingEdits recomputes after localStorage resolve. */
    const [resolveRevision, setResolveRevision] = React.useState(0);

    const { project_path } = useProjectState();
    const workspaceModeId = useWorkspaceMode();
    const storePath = conversationStorePath(workspaceModeId, project_path);
    const shapeAuth = useShapeAuth();
    const { catalog } = useShapeCatalog();
    const [tabsReady, setTabsReady] = React.useState(false);

    // Restore open chat tabs per repo so switching projects keeps your session strip.
    React.useEffect(() => {
        let cancelled = false;
        setTabsReady(false);
        const key = chatTabsStorageKey(storePath);
        const switching = seenStoreRef.current !== null && seenStoreRef.current !== key;
        // A second run for the same project must not replace the open strip
        // with the last disk snapshot. That drops tabs that were just opened
        // and leaves the active one on the empty draft.
        if (!switching && tabsHydratedForRef.current === key) {
            setTabsReady(true);
            return () => {
                cancelled = true;
            };
        }
        seenStoreRef.current = key;
        // The write effect still sees the previous tabs on this commit. Leave
        // the ref empty until this project's tabs are loaded, or those tabs
        // get saved under the new project.
        tabsHydratedForRef.current = null;
        if (switching) {
            setOpenChatTabs(dropRetiredTabs([{ id: NEW_CHAT_TAB_ID, title: "New Chat" }]));
            setActiveChatTabId(NEW_CHAT_TAB_ID);
            setRecentConvs([]);
            setMessages([]);
            startDraftChat();
            setConversationId(null);
            conversationIdRef.current = null;
        }

        void (async () => {
            if (switching) {
                try {
                    await commands.parkChat(storePath ?? undefined);
                } catch {
                    /* the view is already a draft; load still proceeds */
                }
                if (cancelled) return;
            }
            const mode = getWorkspaceMode();
            const laneFallback = "Code" as const;
            const persisted = readPersistedChatTabs(storePath);
            let ownedIds: Set<string> | null = null;
            try {
                const convs = isTalkWorkspace(mode)
                    ? await commands.getConversations(undefined, true)
                    : await commands.getConversations(storePath ?? undefined);
                ownedIds = new Set(convs.map((conv) => conv.id));
            } catch {
                ownedIds = null;
            }
            const belongsHere = (id: string) =>
                isEphemeralChatTabId(id) || ownedIds === null || ownedIds.has(id);
            const remembered = lastLaneChat(mode);
            let loadedId: string | null = null;
            if (persisted) {
                const tabs = dropRetiredTabs(
                    persisted.tabs.filter((t) => !isThreadTabId(t.id) && belongsHere(t.id)),
                );
                if (!tabs.some((t) => t.id === NEW_CHAT_TAB_ID)) {
                    tabs.unshift({ id: NEW_CHAT_TAB_ID, title: "New Chat" });
                }
                const activeId = isThreadTabId(persisted.activeId) || persisted.activeId === RETIRED_UI_TAB_ID
                    ? NEW_CHAT_TAB_ID
                    : persisted.activeId;
                setOpenChatTabs(tabs);
                setActiveChatTabId(activeId);
                if (
                    activeId !== NEW_CHAT_TAB_ID
                    && !isEphemeralChatTabId(activeId)
                    && laneFor(activeId, laneFallback) === mode
                ) {
                    loadedId = activeId;
                }
            } else {
                setOpenChatTabs(dropRetiredTabs([{ id: NEW_CHAT_TAB_ID, title: "New Chat" }]));
                setActiveChatTabId(NEW_CHAT_TAB_ID);
            }
            if (
                !loadedId
                && remembered
                && belongsHere(remembered)
                && laneFor(remembered, laneFallback) === mode
            ) {
                loadedId = remembered;
            }
            if (loadedId) {
                try {
                    if (!resumeLiveConversation(loadedId)) {
                        await commands.loadConversation(loadedId, storePath ?? undefined);
                    }
                    if (!cancelled) {
                        setConversationId(loadedId);
                        setCurrentConversationId(loadedId);
                        setViewingConversation(loadedId);
                        clearAllDesignPreviewSessions();
                        setContextSummarized(false);
                    }
                } catch {
                    // Keep the strip. One failed load is not a reason to drop every tab.
                }
            } else if (switching) {
                try {
                    await commands.newChat(storePath ?? undefined);
                    const id = await commands.getCurrentConversationId();
                    if (!cancelled && id) {
                        setConversationId(id);
                        setCurrentConversationId(id);
                        setViewingConversation(id);
                        setMessages([]);
                    }
                } catch {
                    /* draft stays empty */
                }
            }
            if (!cancelled) {
                tabsHydratedForRef.current = key;
                setTabsReady(true);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [storePath, setContextSummarized, setMessages, startDraftChat, resumeLiveConversation, setViewingConversation]);

    React.useEffect(() => {
        let cancelled = false;
        if (!project_path || !isWorkspaceTrusted(project_path)) {
            setProjectRuleFiles([]);
            return;
        }
        void listProjectRuleFiles(project_path).then((names) => {
            if (!cancelled) setProjectRuleFiles(names);
        });
        return () => {
            cancelled = true;
        };
    }, [project_path]);

    React.useEffect(() => {
        if (!tabsReady || tabsHydratedForRef.current !== chatTabsStorageKey(storePath)) return;
        writePersistedChatTabs(storePath, openChatTabs, activeChatTabId);
    }, [tabsReady, storePath, openChatTabs, activeChatTabId]);

    React.useEffect(() => {
        window.dispatchEvent(
            new CustomEvent("shape-chat-active", { detail: { id: activeChatTabId } }),
        );
    }, [activeChatTabId]);

    React.useEffect(() => {
        const models = [
            ...new Set(
                messages
                    .filter((m) => m.role === "assistant" && m.model)
                    .map((m) => m.model as string)
                    .slice(-4),
            ),
        ];
        setOpenChatTabs((prev) =>
            prev.map((tab) => {
                if (tab.id !== activeChatTabId) return tab;
                const same =
                    (tab.models?.length ?? 0) === models.length
                    && (tab.models ?? []).every((m, i) => m === models[i]);
                return same ? tab : { ...tab, models };
            }),
        );
    }, [messages, activeChatTabId]);

    // Latest editor selection, kept live by editor-view.tsx so an `@selection`
    // mention in the message always resolves against what's selected right now.
    const selectionContextRef = React.useRef<SelectionSnapshot | null>(null);
    React.useEffect(() => {
        const handleSelection = (e: Event) => {
            const detail = (e as CustomEvent<SelectionSnapshot | null>).detail;
            selectionContextRef.current = detail ?? null;
        };
        window.addEventListener("shape-editor-selection", handleSelection as EventListener);
        return () => window.removeEventListener("shape-editor-selection", handleSelection as EventListener);
    }, []);

    const isEditResolved = React.useCallback(
        (editFile: string, replacement?: string) => {
            if (conversationId) {
                return isFileResolved(conversationId, editFile, replacement);
            }
            // Before a conversation id exists, fall back to the session Set.
            if (replacement !== undefined) return false;
            for (const r of resolvedFiles) {
                if (pathsEqual(r, editFile)) return true;
            }
            return false;
        },
        [resolvedFiles, conversationId],
    );

    const markEditResolved = React.useCallback(
        async (file: string, status: "applied" | "rejected", replacement?: string) => {
            const n = file.replace(/\\/g, "/").toLowerCase();
            setResolvedFiles((prev) => {
                const s = new Set(prev);
                s.add(n);
                return s;
            });
            let convId = conversationId;
            if (!convId) {
                convId = await commands.getCurrentConversationId();
                if (convId) {
                    setConversationId(convId);
                    setCurrentConversationId(convId);
                }
            }
            if (convId) {
                markFileResolved(convId, file, status, replacement);
            }
            setResolveRevision((v) => v + 1);
        },
        [conversationId],
    );

    const pendingEdits = React.useMemo(() => {
        type Pending = {
            id: string;
            file: string;
            baseline: string;
            original: string;
            replacement: string;
        };

        type Step = { id: string; file: string; original: string; replacement: string };
        const stepsByFile = new Map<string, Step[]>();

        const isReviewableEdit = (c: Chunk): c is Chunk & { file: string } => {
            if (!c.file) return false;
            if (c.type === "edit") return true;
            // Applied edits under require-edit-approval land as edit_pending status=applied.
            if (c.type === "edit_pending" && (c.commandStatus === "applied" || c.commandStatus === "approved")) {
                return true;
            }
            return false;
        };

        messages.forEach((m, msgIdx) => {
            if (m.role !== "assistant") return;
            const chunks = parseMessageContent(m.content);
            const editsInMsg = chunks.filter(isReviewableEdit);

            editsInMsg.forEach((e, editIdx) => {
                const list = stepsByFile.get(e.file) || [];
                list.push({
                    id: `msg-${msgIdx}-${editIdx}-${e.file}`,
                    file: e.file,
                    original: e.original || "",
                    replacement: e.replacement || "",
                });
                stepsByFile.set(e.file, list);
            });
        });

        const edits: Pending[] = [];
        stepsByFile.forEach((steps, file) => {
            // Session Set covers the no-conversationId fallback and immediate Keep/Undo.
            if (!conversationId) {
                const n = file.replace(/\\/g, "/").toLowerCase();
                if ([...resolvedFiles].some((r) => pathsEqual(r, n))) return;
            }

            const resolvedHash = getResolvedContentHash(conversationId, file);
            let startIdx = 0;
            if (resolvedHash) {
                let lastResolved = -1;
                for (let i = 0; i < steps.length; i++) {
                    if (editContentHash(steps[i].replacement) === resolvedHash) {
                        lastResolved = i;
                    }
                }
                if (lastResolved >= 0) {
                    if (lastResolved === steps.length - 1) return;
                    startIdx = lastResolved + 1;
                } else if (isFileResolved(conversationId, file, steps[steps.length - 1]?.replacement)) {
                    return;
                } else if (isFileResolved(conversationId, file)) {
                    startIdx = Math.max(0, steps.length - 1);
                }
            } else if (isFileResolved(conversationId, file, steps[steps.length - 1]?.replacement)) {
                return;
            } else if (isFileResolved(conversationId, file)) {
                return;
            }

            const chain = steps.slice(startIdx);
            if (chain.length === 0) return;
            const latest = chain[chain.length - 1];
            edits.push({
                id: latest.id,
                file,
                baseline: chain[0].original,
                original: latest.original,
                replacement: latest.replacement,
            });
        });

        return edits;
        // resolveRevision forces recompute after Keep/Undo writes localStorage.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [messages, conversationId, resolvedFiles, resolveRevision]);

    React.useEffect(() => {
        pendingEdits.forEach((edit) => {
            if (conversationId && isFileResolved(conversationId, edit.file, edit.replacement)) {
                clearProposedEdit(edit.file);
                return;
            }
            if (!conversationId && [...resolvedFiles].some((r) => pathsEqual(r, edit.file))) {
                clearProposedEdit(edit.file);
                return;
            }
            const existing = getProposedEdit(edit.file);
            if (
                !existing
                || existing.original !== edit.original
                || existing.replacement !== edit.replacement
                || existing.baseline !== edit.baseline
            ) {
                setProposedEdit(edit.file, {
                    original: edit.original,
                    replacement: edit.replacement,
                    baseline: edit.baseline,
                    id: edit.id,
                });
            }
        });
    }, [pendingEdits, conversationId, resolvedFiles]);

    const handleAcceptAll = async () => {
        for (const edit of pendingEdits) {
            await markEditResolved(edit.file, "applied", edit.replacement);
            const resolved = resolveChatFilePath(edit.file, project_path);
            window.dispatchEvent(
                new CustomEvent("shape-dismiss-diff", {
                    detail: { path: resolved, rawPath: edit.file },
                }),
            );
        }
    };

    const handleRejectAll = async () => {
        const failures: string[] = [];
        for (const edit of pendingEdits) {
            const resolved = resolveChatFilePath(edit.file, project_path);
            try {
                await commands.applyFileEdit(resolved, "", edit.baseline);
            } catch (e) {
                console.error("Failed to revert edit for", edit.file, e);
                failures.push(edit.file.split(/[\\/]/).pop() || edit.file);
            }
            await markEditResolved(edit.file, "rejected", edit.replacement);
            window.dispatchEvent(
                new CustomEvent("shape-dismiss-diff", {
                    detail: { path: resolved, rawPath: edit.file },
                }),
            );
        }
        if (failures.length > 0) {
            notify.error(
                "Undo failed",
                `Could not restore ${failures.length === 1 ? failures[0] : `${failures.length} files`}.`,
            );
        }
    };

    const handleAcceptEdit = async (editId: string) => {
        const edit = pendingEdits.find((e) => e.id === editId);
        if (!edit) return;
        await markEditResolved(edit.file, "applied", edit.replacement);
        const resolved = resolveChatFilePath(edit.file, project_path);
        window.dispatchEvent(
            new CustomEvent("shape-dismiss-diff", {
                detail: { path: resolved, rawPath: edit.file },
            }),
        );
    };

    const handleRejectEdit = async (editId: string) => {
        const idx = pendingEdits.findIndex((e) => e.id === editId);
        if (idx < 0) return;
        const batch = pendingEdits.slice(idx);
        const first = batch[0];
        if (!first) return;
        const failures: string[] = [];
        for (const edit of batch) {
            const resolved = resolveChatFilePath(edit.file, project_path);
            try {
                await commands.applyFileEdit(resolved, "", edit.baseline);
            } catch (e) {
                console.error("Failed to revert edit for", edit.file, e);
                failures.push(edit.file.split(/[\\/]/).pop() || edit.file);
            }
            await markEditResolved(edit.file, "rejected", edit.replacement);
            window.dispatchEvent(
                new CustomEvent("shape-dismiss-diff", {
                    detail: { path: resolved, rawPath: edit.file },
                }),
            );
        }
        if (failures.length > 0) {
            notify.error(
                "Undo failed",
                `Could not restore ${failures.length === 1 ? failures[0] : `${failures.length} files`}.`,
            );
        }
        const later = batch.length - 1;
        const notice =
            later > 0
                ? `The user rejected the pending edit to \`${first.file}\` and dropped ${later} later pending edit${later === 1 ? "" : "s"} in this batch. Redo from that file.`
                : `The user rejected the pending edit to \`${first.file}\`. Redo that change if it is still needed.`;
        if (isLoadingRef.current) {
            setMessageQueue((prev) => [
                { id: `q-reject-${Date.now()}`, content: notice },
                ...prev,
            ]);
        } else {
            void handleSendMessageRef.current(notice);
        }
    };

    const prevPendingCountRef = React.useRef(0);
    React.useEffect(() => {
        if (!getSettings().ai.autoApplyEdits) {
            prevPendingCountRef.current = pendingEdits.length;
            return;
        }
        if (pendingEdits.length > prevPendingCountRef.current) {
            const newEdits = pendingEdits.slice(prevPendingCountRef.current);
            for (const edit of newEdits) {
                void handleAcceptEdit(edit.id);
            }
        }
        prevPendingCountRef.current = pendingEdits.length;
    }, [pendingEdits, handleAcceptEdit]);

    const isLoadingRef = React.useRef(false);
    React.useEffect(() => {
        isLoadingRef.current = isLoading;
        if (isLoading) return;
        const cid = conversationId;
        if (!cid) return;
        const queued = pendingResumeRef.current.get(cid);
        if (!queued) return;
        pendingResumeRef.current.delete(cid);
        void handleSendMessageRef.current(queued).then((ok) => {
            if (!ok) pendingResumeRef.current.set(cid, queued);
        });
    }, [isLoading, conversationId]);

    const activeChatTabIdRef = React.useRef(activeChatTabId);
    React.useEffect(() => {
        activeChatTabIdRef.current = activeChatTabId;
    }, [activeChatTabId]);

    const conversationIdRef = React.useRef(conversationId);
    const pendingResumeRef = React.useRef(new Map<string, string>());
    const tabsReadyRef = React.useRef(false);
    tabsReadyRef.current = tabsReady;

    const refreshMetadata = React.useCallback(async () => {
        if (isMockChatId(conversationIdRef.current) && mockConversation(conversationIdRef.current)) return;
        try {
            const convs = isTalkWorkspace(workspaceModeId)
                ? await commands.getConversations(undefined, true)
                : await commands.getConversations(storePath ?? undefined);
            const title = await commands.getChatTitle();
            const convId = await commands.getCurrentConversationId();
            if (isMockChatId(conversationIdRef.current)) return;
            const viewing = conversationIdRef.current;
            const viewingElsewhere = Boolean(
                viewing && !isPlaceholderView(viewing) && convId && viewing !== convId,
            );
            setRecentConvs(convs);
            if (viewingElsewhere) return;
            setChatTitle(title);
            setConversationId(convId);
            setCurrentConversationId(convId);
            syncOpenTabs(convId, title, { activate: !viewing || viewing === convId });
        } catch (err) {
            console.error("Failed to refresh chat metadata:", err);
        }
    }, [storePath, workspaceModeId, syncOpenTabs]);

    React.useEffect(() => {
        conversationIdRef.current = conversationId;
    }, [conversationId]);

    React.useEffect(() => {
        if (!conversationId) return;
        const title = sealNextChat(conversationId);
        if (!title) return;
        void commands.renameConversation(conversationId, title).then(() => {
            setChatTitle(title);
            window.dispatchEvent(new CustomEvent("shape-chats-changed"));
        }).catch(() => {});
    }, [conversationId]);

    const refreshHistory = React.useCallback(
        async (reloadConversation = false) => {
            const viewingMock = conversationIdRef.current;
            if (isMockChatId(viewingMock) && mockConversation(viewingMock)) return;
            if (isLoadingRef.current && !reloadConversation) {
                await refreshMetadata();
                return;
            }
            const viewAtStart = conversationIdRef.current;
            try {
                const convs = isTalkWorkspace(workspaceModeId)
                    ? await commands.getConversations(undefined, true)
                    : await commands.getConversations(storePath ?? undefined);
                const title = await commands.getChatTitle();
                const convId = await commands.getCurrentConversationId();
                if (isMockChatId(conversationIdRef.current)) return;
                if (!isPlaceholderView(viewAtStart) && conversationIdRef.current !== viewAtStart) return;
                if (!isPlaceholderView(viewAtStart) && viewAtStart && convId !== viewAtStart) return;

                setRecentConvs(convs);
                setChatTitle(title);
                setConversationId(convId);
                setCurrentConversationId(convId);
                const viewing = conversationIdRef.current;
                syncOpenTabs(convId, title, { activate: !viewing || viewing === convId });

                await syncFromBackend();
                const currentHistory = await commands.getChatHistory();
                syncProposedEditsFromMessages(currentHistory, convId);

                if (convId) {
                    const persisted = getResolvedFiles(convId);
                    setResolvedFiles(new Set(Object.keys(persisted)));
                }
            } catch (err) {
                console.error("Failed to load chat history:", err);
            }
        },
        [storePath, workspaceModeId, refreshMetadata, syncFromBackend, syncOpenTabs],
    );

    React.useEffect(() => {
        if (!tabsReady) return;
        void refreshHistory();
    }, [tabsReady, refreshHistory]);

    React.useEffect(() => {
        if (project_path) {
            void captureTelemetry("project_opened");
        }
    }, [project_path]);

    React.useEffect(() => {
        void syncFromBackend();
    }, [syncFromBackend]);

    React.useEffect(() => {
        const handleRefresh = () => refreshHistory(true);
        window.addEventListener("shape-chat-refresh", handleRefresh);
        return () => window.removeEventListener("shape-chat-refresh", handleRefresh);
    }, [refreshHistory]);

    React.useEffect(() => {
        const handleEditorEditAction = (e: Event) => {
            const custom = e as CustomEvent<{
                path: string;
                action: "applied" | "rejected";
                replacement?: string;
            }>;
            if (!custom.detail) return;
            const { path, action } = custom.detail;
            const proposed = getProposedEdit(path);
            const replacement = custom.detail.replacement ?? proposed?.replacement;
            const n = path.replace(/\\/g, "/").toLowerCase();
            setResolvedFiles((prev) => {
                const s = new Set(prev);
                s.add(n);
                return s;
            });
            const convId = conversationIdRef.current;
            if (convId) {
                markFileResolved(convId, path, action, replacement);
            }
            clearProposedEdit(path);
        };
        window.addEventListener("shape-editor-edit-action", handleEditorEditAction as EventListener);
        return () =>
            window.removeEventListener("shape-editor-edit-action", handleEditorEditAction as EventListener);
    }, []);

    const inputValueRef = React.useRef(inputValue);
    React.useEffect(() => {
        inputValueRef.current = inputValue;
    }, [inputValue]);

    React.useEffect(() => {
        const persist = () => {
            try {
                localStorage.setItem("shape-chat-input", inputValueRef.current);
            } catch {
                /* ignore */
            }
        };
        // Keep draft durable across blur / close even if last keystroke missed storage.
        window.addEventListener("pagehide", persist);
        window.addEventListener("beforeunload", persist);
        const onVis = () => {
            if (document.visibilityState === "hidden") persist();
        };
        document.addEventListener("visibilitychange", onVis);
        return () => {
            window.removeEventListener("pagehide", persist);
            window.removeEventListener("beforeunload", persist);
            document.removeEventListener("visibilitychange", onVis);
        };
    }, []);

    // Cycle Chat Mode via global keybinding registry (see config/keybindings.json).
    React.useEffect(() => {
        const onCycle = () => {
            setSelectedMode((prev) => {
                if (prev === "Code") return "Ask";
                return "Code";
            });
        };
        window.addEventListener("shape-chat-cycle-mode", onCycle);
        return () => window.removeEventListener("shape-chat-cycle-mode", onCycle);
    }, []);

    React.useEffect(() => {
        const onCycleChat = (event: Event) => {
            const dir = (event as CustomEvent<{ dir?: number }>).detail?.dir ?? 1;
            const ids = recentConvs.map((row) => row.id).filter(Boolean);
            if (ids.length < 2) return;
            const current = conversationIdRef.current;
            const index = Math.max(0, ids.indexOf(current || ""));
            const next = ids[(index + (dir < 0 ? -1 : 1) + ids.length) % ids.length];
            if (!next || next === current) return;
            window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id: next } }));
        };
        window.addEventListener("shape-chat-cycle", onCycleChat as EventListener);
        return () => window.removeEventListener("shape-chat-cycle", onCycleChat as EventListener);
    }, [recentConvs]);

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value;
        setInputValue(val);
        const editingId = editingQueueIdRef.current;
        if (editingId) {
            setMessageQueue((prev) =>
                prev.map((m) => (m.id === editingId ? { ...m, content: val } : m)),
            );
        }
        try {
            localStorage.setItem("shape-chat-input", val);
        } catch {
            /* ignore */
        }
        if (sendError) setSendError(null);
    };

    const handleSendMessageRef = React.useRef<(overrideContent?: string) => Promise<boolean>>(async () => false);
    const handleNewChatRef = React.useRef<() => Promise<void>>(async () => {});
    const sendingInFlightRef = React.useRef(false);
    const skipQueueDrainRef = React.useRef(false);
    const forceSendRef = React.useRef(false);
    const stoppedChatsRef = React.useRef<Set<string>>(new Set());
    const followupTimersRef = React.useRef<Map<string, number>>(new Map());

    const handleSendMessage = async (overrideContent?: string): Promise<boolean> => {
        if (!tabsReadyRef.current) return false;
        if (getWorkspaceMode() === "Code" && !project_path) {
            window.dispatchEvent(new Event("shape-open-project-pick"));
            return false;
        }
        const messageContent = typeof overrideContent === "string" ? overrideContent : inputValue;
        const fromQueue = typeof overrideContent === "string";

        if (!fromQueue && isLoading) {
            if (!messageContent.trim() && uploadedFiles.length === 0) return false;
            if (uploadedFiles.length > 0) return false;
            const editingId = editingQueueIdRef.current;
            if (editingId) {
                setMessageQueue((prev) =>
                    prev.map((m) =>
                        m.id === editingId ? { ...m, content: messageContent.trim() } : m,
                    ),
                );
                setInputValue("");
                editingQueueIdRef.current = null;
                try {
                    localStorage.removeItem("shape-chat-input");
                } catch {
                    /* ignore */
                }
                return true;
            }
            const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            setMessageQueue((prev) => [...prev, { id, content: messageContent.trim() }]);
            setInputValue("");
            try {
                localStorage.removeItem("shape-chat-input");
            } catch {
                /* ignore */
            }
            return true;
        }

        if (
            (!messageContent.trim() && uploadedFiles.length === 0) ||
            (!forceSendRef.current && (isLoading || sendingInFlightRef.current))
        ) {
            return false;
        }
        if (isMockChatId(conversationIdRef.current)) return false;
        sendingInFlightRef.current = true;
        const systemResume =
            fromQueue
            && (messageContent.includes("<subagent_update>") || messageContent.includes("<scheduled_followup>"));
        const liveChatId = conversationIdRef.current;
        if (systemResume && liveChatId && stoppedChatsRef.current.has(liveChatId)) {
            sendingInFlightRef.current = false;
            return false;
        }
        if (!systemResume && liveChatId) stoppedChatsRef.current.delete(liveChatId);
        const clearDraft = () => {
            if (fromQueue || systemResume) return;
            setInputValue("");
            editingQueueIdRef.current = null;
            try {
                localStorage.removeItem("shape-chat-input");
            } catch {
                /* ignore */
            }
        };

        const waitForAttachments = async () => {
            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
                const files = uploadedFilesRef.current;
                if (!files.some((a) => a.status === "processing")) return files;
                await new Promise((r) => setTimeout(r, 40));
            }
            return uploadedFilesRef.current;
        };
        const readyFiles = await waitForAttachments();

        let userMsg = messageContent;
        const attachmentBlocks: string[] = [];
        for (const att of readyFiles) {
            if (att.status !== "ready") continue;
                const ext = att.name.split(".").pop()?.toLowerCase() || "";
                const CODE_LIKE_EXT = new Set([
                    "ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "cpp", "h", "hpp",
                    "css", "scss", "less", "html", "xml", "svg", "json", "toml", "yaml", "yml",
                    "md", "mdx", "sh", "bat", "ps1", "rb", "php", "swift", "kt", "kts", "dart",
                    "lua", "r", "sql", "graphql", "gql", "proto", "txt", "log", "csv", "lock",
                    "env", "ini", "cfg", "conf",
                ]);
                const BINARY_ASSET_EXT = new Set([
                    "ttf", "otf", "woff", "woff2", "eot", "ico", "icns", "pdf",
                ]);

                if (att.kind === "image" && att.dataUrl) {
                    attachmentBlocks.push(
                        `<attached_image name="${att.name}" type="${att.mimeType}" size="${att.size}">${att.dataUrl}</attached_image>`,
                    );
                } else if (att.kind === "audio") {
                    attachmentBlocks.push(
                        `<attached_file name="${att.name}" type="${att.mimeType || "audio"}" size="${att.size}">\n[Audio file attached — playback in UI; transcription not available in this turn.]\n</attached_file>`,
                    );
                } else {
                    const isTextLike =
                        att.mimeType.startsWith("text/") ||
                        CODE_LIKE_EXT.has(ext) ||
                        ["svg", "json", "xml", "md", "mdx"].includes(ext);

                    if (isTextLike) {
                        const text = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(reader.result as string);
                            reader.onerror = reject;
                            reader.readAsText(att.file);
                        });

                        const maxChars = 80000;
                        const content =
                            text.length > maxChars
                                ? text.slice(0, maxChars) + `\n... [truncated, ${text.length} chars total]`
                                : text;

                        attachmentBlocks.push(
                            `<attached_file name="${att.name}" type="${att.mimeType || "text/plain"}" size="${att.size}">\n${content}\n</attached_file>`,
                        );
                    } else if (BINARY_ASSET_EXT.has(ext) || att.mimeType.startsWith("font/")) {
                        // Usable binary — instruct the agent to write/use the file, not just describe it.
                        const dataUrl = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(reader.result as string);
                            reader.onerror = reject;
                            reader.readAsDataURL(att.file);
                        });
                        const maxBytes = 2_500_000;
                        if (att.size <= maxBytes) {
                            attachmentBlocks.push(
                                `<attached_asset name="${att.name}" type="${att.mimeType || "application/octet-stream"}" size="${att.size}" usable="true">\n` +
                                    `When the user asks to use this file (e.g. apply a font, add an icon), write it into the project from this data URL and wire it up — do not only describe it.\n` +
                                    `${dataUrl}\n` +
                                    `</attached_asset>`,
                            );
                        } else {
                            attachmentBlocks.push(
                                `<attached_file name="${att.name}" type="${att.mimeType || "application/octet-stream"}" size="${att.size}">\n[Binary asset too large to inline (${att.size} bytes). Ask the user for a path in the repo, or copy it locally.]\n</attached_file>`,
                            );
                        }
                    }
                }
            }

            if (attachmentBlocks.length > 0) {
                userMsg = `${attachmentBlocks.join("\n\n")}\n\n${userMsg}`;
            }

        setSendError(null);
        appendUserOptimistic(userMsg);
        setUploadedFiles([]);

        try {
            if (!shapeAuth.loggedIn || !shapeAuth.accessToken) {
                setSendError("Sign in to Shape to chat.");
                setMessages((prev) => {
                    const last = prev[prev.length - 1];
                    if (last?.role === "assistant" && !last.content.trim()) {
                        return prev.slice(0, -1);
                    }
                    return prev;
                });
                return false;
            }

            const token = shapeAuth.accessToken ?? undefined;

            const attachmentKinds = [
                ...new Set(
                    readyFiles.map((f) => {
                        if (f.kind === "image") return "image";
                        if (f.kind === "audio") return "audio";
                        if (f.mimeType.startsWith("text/")) return "text";
                        return "file";
                    }),
                ),
            ];

            if (!isIncognitoChat()) void captureTelemetry("chat_message_sent", {
                mode: selectedMode,
                model: selectedModel,
                message_length_bucket: messageLengthBucket(userMsg.length),
                attachment_count: readyFiles.length,
                attachment_kinds: attachmentKinds,
            });

            const settings = getSettings();
            const expandedMessage = await buildMessageWithMentions(
                userMsg,
                project_path ?? null,
                selectionContextRef.current,
            );
            try {
                const { mentionRanges } = await import("@/lib/chat/mentions");
                const { trySelectPendingDesignConcept } = await import("@/lib/agent-preview/store");
                for (const range of mentionRanges(userMsg)) {
                    if (range.mention.kind === "design") {
                        const id = range.mention.id || range.mention.path || range.mention.label;
                        if (id) await trySelectPendingDesignConcept(id);
                    }
                }
            } catch {
                /* pick already resolved or none pending */
            }
            const projectRules = isWorkspaceTrusted(project_path)
                ? await loadProjectRules(project_path ?? null)
                : "";
            const mergedRules = [settings.ai.customRules, projectRules].filter(Boolean).join("\n\n") || undefined;
            const { applyWorkflows, matchWorkflows, workflowAllowKeys } = await import("@/lib/chat/workflows");
            const messageWithWorkflows = applyWorkflows(expandedMessage, settings.ai.workflows);
            const pluginAutoAllow = matchWorkflows(userMsg, settings.ai.workflows).flatMap(workflowAllowKeys);

            const catalogModels = getCatalogModels();
            const subagentSend = subagentModelsForSend(settings.ai.subagentModels, catalogModels, {
                creditsRemaining: shapeAuth.creditsRemaining,
                modelAllowed: isCatalogModelAllowed,
                defaultModel: settings.ai.subagentDefaultModel,
            });

            const workspace = getWorkspaceMode();
            const talkSend = isTalkWorkspace(workspace);
            const selected = selectedModelRef.current;
            const included = catalogModels.find((model) => model.minTier === "free" || model.provider === "Free Models");
            const modelToSend = selected && selected !== "auto" && selected !== "openrouter/auto"
                ? selected
                : included?.id || selected || "";
            const sendConversationId = conversationIdRef.current;
            const mark = sendConversationId && !isPlaceholderView(sendConversationId)
                ? chatMark(sendConversationId)
                : null;
            const loop = (window as unknown as { __shapeLoopWorker?: { name: string; job?: string } }).__shapeLoopWorker;
            if (loop) delete (window as unknown as { __shapeLoopWorker?: unknown }).__shapeLoopWorker;
            const talkName =
                loop?.name
                || (isTalkWorkspace(workspace) ? chatTitle : undefined);
            const tighten = !fromQueue && !systemResume && shouldOptimizePrompt(userMsg, settings.ai.promptOptimizeEnabled);
            let unlistenStatus: (() => void) | undefined;
            let sawTighten = false;
            if (tighten) {
                setOptimizingPrompt(true);
                unlistenStatus = await listen<{ phase?: string; label?: string }>("chat_status", (event) => {
                    if (event.payload?.label === "Tightening the prompt") {
                        sawTighten = true;
                        return;
                    }
                    if (sawTighten && event.payload?.phase === "model") {
                        sawTighten = false;
                        setOptimizingPrompt(false);
                        clearDraft();
                    }
                });
            } else if (!systemResume) {
                clearDraft();
            }
            let sent = false;
            const taskGrant = peekTaskGrant(conversationIdRef.current);
            try {
            await commands.sendChatMessage(
                messageWithWorkflows,
                modelToSend,
                isTalkWorkspace(workspace) ? "Agent" : "Code",
                mergedRules,
                token,
                undefined,
                settings.ai.reviewAdversarialEnabled,
                {
                    autoRunMode: taskGrant?.autoRunMode ?? settings.ai.autoRunMode,
                    requireEditApproval: taskGrant?.requireEditApproval ?? settings.ai.requireEditApproval,
                    protectDestructiveGit: settings.ai.protectDestructiveGit,
                    pluginApprovalDefault: settings.ai.pluginApprovalDefault ?? "ask",
                    pluginApprovals: settings.ai.pluginApprovals,
                    pluginDisabledActions: settings.ai.pluginDisabledActions,
                    pluginAutoAllow,
                    computerUse: taskGrant?.computerUse ?? settings.ai.computerUse,
                    shellAutomation: taskGrant?.shellAutomation ?? settings.ai.shellAutomation,
                    browseEnabled: taskGrant?.browseEnabled ?? settings.ai.browseEnabled,
                    reverseEnabled: settings.ai.reverseEnabled,
                    networkCommands: taskGrant?.networkCommands ?? settings.ai.networkCommands,
                    commandTimeoutSec: settings.ai.commandTimeoutSec,
                    allowCapabilityUpgrade: settings.ai.allowCapabilityUpgrade,
                    maxContextLines: settings.ai.maxContextLines,
                },
                talkSend ? "low" : reasoningEffort,
                priorityTierForCredits(shapeAuth.creditsRemaining, shapeAuth.creditsIncluded),
                userMsg,
                undefined,
                undefined,
                subagentSend.models,
                subagentSend.defaultModel,
                workspace,
                talkName,
                loop?.job || mark?.taught || mark?.job || undefined,
                getSelectedTalkMediaId(),
                settings.ai.goldfishEnabled,
                goldfishModelForSend(
                    modelToSend,
                    shapeAuth.freeAutoPercent,
                    shapeAuth.creditsRemaining,
                ),
                settings.ai.promptOptimizeEnabled,
                sendConversationId && !isPlaceholderView(sendConversationId) ? sendConversationId : null,
            );
            sent = true;
            await refreshMetadata();
            return true;
            } finally {
                if (sent) clearTaskGrantIfSame(conversationIdRef.current, taskGrant);
                unlistenStatus?.();
                setOptimizingPrompt(false);
                if (sent && tighten) {
                    setInputValue((current) => {
                        if (current !== messageContent) return current;
                        try {
                            localStorage.removeItem("shape-chat-input");
                        } catch {
                            /* ignore */
                        }
                        return "";
                    });
                }
            }
        } catch (err) {
            console.error("Failed to send message:", err);
            if (!isIncognitoChat()) void captureTelemetryError(err, {
                feature: "chat_send",
                mode: selectedMode,
                model: selectedModel,
            });
            const errMsg = err instanceof Error ? err.message : String(err);
            setSendError(errMsg);
            setMessages((prev) => {
                if (prev.length < 1) return prev;
                const last = prev[prev.length - 1];
                if (last?.role === "assistant" && !last.content.trim()) {
                    return prev.slice(0, -1);
                }
                return prev;
            });
            return false;
        } finally {
            sendingInFlightRef.current = false;
        }
    };

    React.useEffect(() => {
        handleSendMessageRef.current = handleSendMessage;
    });

    React.useEffect(() => {
        const onRetry = (event: Event) => {
            const detail = (event as CustomEvent<{ prompt?: string; model?: string; mediaId?: string }>).detail;
            if (!detail?.prompt) return;
            const model = detail.model ? ` model ${detail.model}` : "";
            const id = detail.mediaId ? ` media_id=${detail.mediaId}` : "";
            void handleSendMessageRef.current(
                `Retry the failed image with the same prompt${model}.${id} Prompt: ${detail.prompt}`,
            );
        };
        const onLoop = (event: Event) => {
            const detail = (event as CustomEvent<{ name?: string; job?: string }>).detail;
            if (!detail?.name) return;
            (window as unknown as { __shapeLoopWorker?: { name: string; job?: string } }).__shapeLoopWorker = {
                name: detail.name,
                job: detail.job,
            };
        };
        const onFlush = () => {
            void commands.flushChatHistory().catch(() => {});
        };
        const onSendText = (event: Event) => {
            const detail = (event as CustomEvent<{ text?: string; conversationId?: string }>).detail;
            const text = detail?.text;
            if (!text?.trim()) return;
            const conversationId = detail?.conversationId;
            void (async () => {
                if (conversationId && conversationId !== conversationIdRef.current) {
                    await loadConversationRef.current(conversationId);
                }
                await handleSendMessageRef.current(text);
            })();
        };
        window.addEventListener("shape-retry-image", onRetry as EventListener);
        window.addEventListener("shape-loop-worker", onLoop as EventListener);
        window.addEventListener("shape-chat-send-text", onSendText as EventListener);
        window.addEventListener("beforeunload", onFlush);
        return () => {
            window.removeEventListener("shape-retry-image", onRetry as EventListener);
            window.removeEventListener("shape-loop-worker", onLoop as EventListener);
            window.removeEventListener("shape-chat-send-text", onSendText as EventListener);
            window.removeEventListener("beforeunload", onFlush);
            onFlush();
        };
    }, []);

    React.useEffect(() => {
        if (isLoading) return;
        if (skipQueueDrainRef.current) {
            skipQueueDrainRef.current = false;
            return;
        }
        const q = messageQueueRef.current;
        if (q.length === 0) return;
        const [next, ...rest] = q;
        setMessageQueue(rest);
        void handleSendMessageRef.current(next.content);
    }, [isLoading]);

    const handleEditQueuedMessage = React.useCallback((id: string) => {
        setMessageQueue((prev) => {
            const item = prev.find((m) => m.id === id);
            if (item) {
                setInputValue(item.content);
                editingQueueIdRef.current = id;
                try {
                    localStorage.setItem("shape-chat-input", item.content);
                } catch {
                    /* ignore */
                }
            }
            return prev;
        });
    }, []);

    const handleRemoveQueuedMessage = React.useCallback((id: string) => {
        if (editingQueueIdRef.current === id) {
            editingQueueIdRef.current = null;
            setInputValue("");
            try {
                localStorage.removeItem("shape-chat-input");
            } catch {
                /* ignore */
            }
        }
        setMessageQueue((prev) => prev.filter((m) => m.id !== id));
    }, []);

    const handleUpdateQueuedMessage = React.useCallback((id: string, content: string) => {
        setMessageQueue((prev) =>
            prev.map((m) => (m.id === id ? { ...m, content: content.trim() } : m)),
        );
    }, []);

    React.useEffect(() => {
        const handleBuildPlan = (e: Event) => {
            const custom = e as CustomEvent<{ path: string; title?: string }>;
            if (!custom.detail?.path) return;
            if (isLoadingRef.current) return;
            setSelectedMode("Code");
            void handleSendMessageRef.current(
                buildPlanBuildMessage(custom.detail.path, custom.detail.title),
            );
        };
        window.addEventListener("shape-build-plan", handleBuildPlan);
        return () => window.removeEventListener("shape-build-plan", handleBuildPlan);
    }, []);

    React.useEffect(() => {
        const handleInsertPrompt = (e: Event) => {
            const detail = (e as CustomEvent<{ prompt?: string; send?: boolean }>).detail;
            if (!detail?.prompt) return;
            setInputValue(detail.prompt);
            try {
                localStorage.setItem("shape-chat-input", detail.prompt);
            } catch {
                /* ignore */
            }
            window.dispatchEvent(
                new CustomEvent("shape-layout-toggle", { detail: { id: "secondary-sidebar", value: true } }),
            );
            if (detail.send) {
                void handleSendMessageRef.current(detail.prompt);
            }
        };
        window.addEventListener("shape-chat-insert-prompt", handleInsertPrompt as EventListener);
        return () =>
            window.removeEventListener("shape-chat-insert-prompt", handleInsertPrompt as EventListener);
    }, []);

    const messagesRef = React.useRef(messages);
    React.useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    const messagesEndRef = React.useRef<HTMLDivElement>(null);
    const scrollContainerRef = React.useRef<HTMLDivElement>(null);
    const [scrolledFromTop, setScrolledFromTop] = React.useState(false);
    const [scrolledFromBottom, setScrolledFromBottom] = React.useState(false);
    const isNearBottomRef = React.useRef(true);

    const handleRestore = React.useCallback(
        async (msgIdx: number) => {
            try {
                const msg = messagesRef.current[msgIdx];
                if (!msg || msg.role !== "user") return;

                const { confirmRestoreCheckpoint } = await import(
                    "@/features/chat/ui/shell/checkpoint-restore-dialog"
                );
                if (!(await confirmRestoreCheckpoint(msgIdx))) return;

                // Reverting the sole user turn empties the thread — drop the chat,
                // but keep the restored message in the composer on home.
                const soleUserTurn =
                    msgIdx === 0
                    && messagesRef.current.filter((m) => m.role === "user").length === 1;
                if (soleUserTurn) {
                    const {
                        parseUserAttachments,
                        attachmentsToComposer,
                    } = await import("@/features/chat/lib/user-attachments");
                    const parsed = parseUserAttachments(msg.content);
                    const files = await attachmentsToComposer(parsed.attachments);

                    await commands.restoreCheckpoint(msgIdx);
                    clearAllDesignPreviewSessions();
                    const convId = conversationIdRef.current;
                    if (convId) {
                        try {
                            await commands.deleteConversation(convId);
                        } catch {
                            /* draft / already gone */
                        }
                    }
                    await handleNewChatRef.current();
                    setInputValue(parsed.text);
                    setUploadedFiles(files);
                    try {
                        localStorage.setItem("shape-chat-input", parsed.text);
                    } catch {
                        /* ignore */
                    }
                    return;
                }

                const {
                    parseUserAttachments,
                    attachmentsToComposer,
                } = await import("@/features/chat/lib/user-attachments");
                const parsed = parseUserAttachments(msg.content);

                await commands.restoreCheckpoint(msgIdx);
                clearAllDesignPreviewSessions();
                setInputValue(parsed.text);
                setUploadedFiles(await attachmentsToComposer(parsed.attachments));
                try {
                    localStorage.setItem("shape-chat-input", parsed.text);
                } catch {
                    /* ignore */
                }
                await refreshHistory();
                setTimeout(() => {
                    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
                }, 100);
            } catch (err) {
                console.error("Failed to restore checkpoint:", err);
            }
        },
        [refreshHistory],
    );

    const handleRedo = React.useCallback(
        async (msgIdx: number) => {
            try {
                const msgs = messagesRef.current;
                let userMsgIdx = -1;
                for (let i = msgIdx; i >= 0; i--) {
                    if (msgs[i].role === "user") {
                        userMsgIdx = i;
                        break;
                    }
                }

                if (userMsgIdx === -1) return;

                const userContent = msgs[userMsgIdx].content;
                // restore_checkpoint cancels any in-flight turn; wait until the
                // slot is free so the resent message is not silently dropped.
                await commands.restoreCheckpoint(userMsgIdx);
                clearAllDesignPreviewSessions();
                for (let i = 0; i < 40; i++) {
                    const gen = await commands.getChatGenerationState();
                    if (!gen.isGenerating) break;
                    await new Promise((r) => setTimeout(r, 50));
                }
                await refreshHistory();
                await handleSendMessageRef.current(userContent);
            } catch (err) {
                console.error("Failed to redo message:", err);
            }
        },
        [refreshHistory],
    );

    const handleForkChat = React.useCallback(
        async (msgIdx: number) => {
            try {
                const res = await commands.forkConversation(msgIdx);
                const history = await commands.getChatHistory();
                setMessages(history);
                setConversationId(res.id);
                setCurrentConversationId(res.id);
                setChatTitle(res.title);
                setViewingConversation(res.id);
                syncOpenTabs(res.id, res.title);
                await refreshHistory(true);
            } catch (err) {
                console.error("Failed to fork chat:", err);
            }
        },
        [refreshHistory, setMessages, setConversationId, setCurrentConversationId, setChatTitle, setViewingConversation, syncOpenTabs],
    );

    React.useEffect(() => {
        const onFork = (event: Event) => {
            const id = (event as CustomEvent<{ id?: string }>).detail?.id;
            if (id && id !== conversationIdRef.current) return;
            const msgs = messagesRef.current;
            let idx = -1;
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i]?.role === "user") {
                    idx = i;
                    break;
                }
            }
            if (idx < 0) return;
            void handleForkChat(idx);
        };
        window.addEventListener("shape-chat-fork", onFork);
        return () => window.removeEventListener("shape-chat-fork", onFork);
    }, [handleForkChat]);

    React.useEffect(() => {
        writeComposerPrefs({
            model: selectedModel,
            effort: reasoningEffort,
            efforts: modelEfforts,
            fast: fastMode,
        });
    }, [selectedModel, reasoningEffort, modelEfforts, fastMode]);

    React.useEffect(() => {
        if (!catalog) return;
        const ai = getSettings().ai;
        const keyed = resolveChatModels(getCatalogModels());
        const enabled = sanitizeEnabledModels(
            ai.enabledModels,
            keyed.map((m) => m.id),
            getCatalogDefaultEnabledIds(),
        );
        const visible = getVisibleModels(keyed, enabled);
        const current = selectedModelRef.current;
        if (keyed.some((m) => m.id === current)) return;
        if (!appliedDefaultModelRef.current && visible.some((m) => m.id === ai.defaultModel)) {
            appliedDefaultModelRef.current = true;
            setSelectedModel(ai.defaultModel);
            return;
        }
        appliedDefaultModelRef.current = true;
        if (visible.some((m) => m.id === ai.defaultModel)) {
            setSelectedModel(ai.defaultModel);
        } else if (visible.length > 0) {
            setSelectedModel(visible[0]!.id);
        }
    }, [catalog]);

    React.useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | undefined;
        void import("@tauri-apps/api/event").then(({ listen }) => {
            void listen<{ path?: string }>("shape-design-preview-close", (event) => {
                const path = event.payload?.path;
                if (!path) return;
                void commands.closeFile(path).catch(() => { /* already closed */ });
            }).then((fn) => {
                if (disposed) fn();
                else unlisten = fn;
            });
        });
        return () => {
            disposed = true;
            unlisten?.();
        };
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

        register(
            listen<{ conversationId?: string; message?: string }>("parent_resume", (event) => {
                const cid = event.payload?.conversationId?.trim();
                const message = event.payload?.message;
                if (!cid || !message || stoppedChatsRef.current.has(cid)) return;
                pendingResumeRef.current.set(cid, message);
                if (conversationIdRef.current !== cid) return;
                if (isLoadingRef.current) return;
                pendingResumeRef.current.delete(cid);
                void handleSendMessageRef.current(message).then((ok) => {
                    if (!ok) pendingResumeRef.current.set(cid, message);
                });
            }),
        );

        register(
            listen<{ conversationId?: string | null; seconds?: number; reason?: string }>("chat_followup", (event) => {
                const cid = event.payload?.conversationId?.trim();
                const seconds = Math.max(20, Math.min(900, Number(event.payload?.seconds) || 60));
                const reason = (event.payload?.reason || "Continue the earlier request.").trim();
                if (!cid || stoppedChatsRef.current.has(cid)) return;
                const previous = followupTimersRef.current.get(cid);
                if (previous) window.clearTimeout(previous);
                const timer = window.setTimeout(() => {
                    void (async () => {
                        const followup = `<scheduled_followup>${reason}</scheduled_followup>`;
                        if (conversationIdRef.current !== cid) {
                            pendingResumeRef.current.set(cid, followup);
                            return;
                        }
                        if (isLoadingRef.current) return;
                        if (stoppedChatsRef.current.has(cid)) return;
                        await handleSendMessageRef.current(followup);
                    })();
                }, seconds * 1000);
                followupTimersRef.current.set(cid, timer);
            }),
        );

        register(
            listen<{
                id?: string;
                title?: string;
                conversationId?: string;
                threadId?: string;
                status?: string;
            }>("agent-subagent", (event) => {
                applySubagentEvent((event.payload ?? {}) as Parameters<typeof applySubagentEvent>[0]);
            }),
        );

        register(
            listen<{ title?: string; conversationId?: string }>("chat_title", (event) => {
                const title = event.payload?.title?.trim();
                const convId = event.payload?.conversationId?.trim();
                if (!title || !convId) return;
                const current = conversationIdRef.current;
                syncOpenTabs(convId, title, { activate: !current || current === convId });
                window.dispatchEvent(new CustomEvent("shape-chats-changed"));
                // Never steal a background chat's id/title onto an idle New Chat draft.
                if (current && current !== convId) return;
                if (!current && !isLoadingRef.current) return;
                setChatTitle(title);
                setConversationId(convId);
                setCurrentConversationId(convId);
            }),
        );

        return () => {
            disposed = true;
            unlisteners.forEach((fn) => fn());
        };
    }, [syncOpenTabs]);

    const handleNewChat = async () => {
        try {
            ensureDraftForCurrentMode();
            conversationIdRef.current = `__switching__${Date.now()}`;
            // Do not stop background generation; only the Stop button cancels.
            startDraftChat();
            const mode = getWorkspaceMode();
            const store = conversationStorePath(mode, project_path);
            await commands.newChat(store);
            const convId = await commands.getCurrentConversationId();
            if (convId) conversationIdRef.current = convId;
            const seededTitle = convId ? sealNextChat(convId) : null;
            if (convId && seededTitle) {
                await commands.renameConversation(convId, seededTitle).catch(() => {});
            }
            if (convId) setViewingConversation(convId);
            if (!isIncognitoChat()) void captureTelemetry("chat_new");
            clearAllDesignPreviewSessions();
            setSendError(null);
            if (!isLoadingRef.current) {
                setMessages([]);
                setContextSummarized(false);
            }
            void import("@/features/agent/subagents/store").then(({ resetSubagentsForParent }) => {
                resetSubagentsForParent(conversationIdRef.current);
            });
            const title = seededTitle || "New Chat";
            setChatTitle(title);
            setConversationId(convId);
            setCurrentConversationId(convId);
            setResolvedFiles(new Set());
            clearAllProposedEdits();
            if (convId) {
                setOpenChatTabs((prev) => {
                    const others = prev.filter((tab) => tab.id !== NEW_CHAT_TAB_ID && tab.id !== convId);
                    return dropRetiredTabs([{ id: convId, title }, ...others]);
                });
                setActiveChatTabId(convId);
            } else {
                setOpenChatTabs((prev) => {
                    const others = prev.filter((tab) => tab.id !== NEW_CHAT_TAB_ID);
                    return dropRetiredTabs([{ id: NEW_CHAT_TAB_ID, title: "New Chat" }, ...others]);
                });
                setActiveChatTabId(NEW_CHAT_TAB_ID);
            }
            if (!isLoadingRef.current && !hasGeneratingChats()) await refreshHistory(true);
        } catch (err) {
            console.error("Failed to start new chat:", err);
        }
    };

    React.useEffect(() => {
        handleNewChatRef.current = handleNewChat;
    });

    const loadConversationRef = React.useRef<
        (id: string, options?: { force?: boolean }) => Promise<void>
    >(async () => {});

    const handleReorderChatTabs = (next: ChatTab[]) => {
        setOpenChatTabs(dropRetiredTabs(next));
    };

    const handleSelectChatTab = async (tabId: string) => {
        if (tabId === activeChatTabId) return;
        setSendError(null);
        if (tabId === RETIRED_UI_TAB_ID || tabId === NEW_CHAT_TAB_ID) {
            await handleNewChat();
            return;
        }
        await loadConversationRef.current(tabId);
    };

    const handleCloseChatTab = async (tabId: string) => {
        if (tabId === RETIRED_UI_TAB_ID) return;
        if (isIncognitoChat() && tabId === conversationIdRef.current) {
            await purgeIncognitoConversation(tabId);
            await setIncognitoChat(false);
        }
        const childIds = isThreadTabId(tabId)
            ? []
            : openChatTabs.filter((tab) => tab.parentId === tabId).map((tab) => tab.id);
        try {
            await commands.stopChatMessage(tabId);
            for (const child of childIds) {
                await commands.stopChatMessage(child);
            }
        } catch {
            /* already idle */
        }
        const remaining = openChatTabs.filter((tab) => tab.id !== tabId && !childIds.includes(tab.id));
        if (remaining.length === 0) {
            conversationIdRef.current = null;
            setOpenChatTabs(dropRetiredTabs([{ id: NEW_CHAT_TAB_ID, title: "New Chat" }]));
            setActiveChatTabId(NEW_CHAT_TAB_ID);
            setMessages([]);
            setConversationId(null);
            setChatTitle("New Chat");
            startDraftChat();
            window.dispatchEvent(
                new CustomEvent("shape-layout-toggle", {
                    detail: { id: "secondary-sidebar", value: false },
                }),
            );
            try {
                const store = conversationStorePath(getWorkspaceMode(), project_path);
                await commands.newChat(store);
                const id = await commands.getCurrentConversationId();
                if (id) {
                    conversationIdRef.current = id;
                    setConversationId(id);
                    setCurrentConversationId(id);
                    setViewingConversation(id);
                    setOpenChatTabs(dropRetiredTabs([{ id, title: "New Chat" }]));
                    setActiveChatTabId(id);
                }
            } catch {
                /* the draft stays empty until the next send */
            }
            return;
        }
        setOpenChatTabs(dropRetiredTabs(remaining));
        if (tabId === activeChatTabId) {
            const next = remaining[remaining.length - 1];
            await handleSelectChatTab(next.id);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage();
        }
    };

    const handleScroll = React.useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        const threshold = 150;
        isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
        setScrolledFromTop(el.scrollTop > 4);
        setScrolledFromBottom(!isNearBottomRef.current);
    }, []);

    const scrollInstantRef = React.useRef(false);

    React.useEffect(() => {
        const instant = scrollInstantRef.current;
        scrollInstantRef.current = false;
        if (isNearBottomRef.current || instant) {
            messagesEndRef.current?.scrollIntoView({
                behavior: instant || isLoading ? "auto" : "smooth",
            });
        }
        // Keep top-fade in sync after programmatic scroll (scroll events can lag).
        const el = scrollContainerRef.current;
        if (el) {
            setScrolledFromTop(el.scrollTop > 4);
            setScrolledFromBottom(
                el.scrollHeight - el.scrollTop - el.clientHeight >= 150,
            );
        }
    }, [messages, isLoading]);

    const handleLoadConversation = React.useCallback(
        async (id: string, options?: { force?: boolean }) => {
            const sample = mockConversation(id, project_path || "");
            if (sample) {
                clearNextChat();
                conversationIdRef.current = id;
                setConversationId(id);
                setCurrentConversationId(id);
                setViewingConversation(id);
                setChatTitle(sample.title);
                syncOpenTabs(id, sample.title);
                scrollInstantRef.current = true;
                isNearBottomRef.current = true;
                setMessages(sample.history);
                setHistoryLoading(false);
                return;
            }
            clearNextChat();
            const isSameConversation = id === conversationIdRef.current;
            const hasVisibleMessages = messagesRef.current.length > 0;
            if (!options?.force && resumeLiveConversation(id)) {
                setConversationId(id);
                setCurrentConversationId(id);
                const liveConv = recentConvs.find((c) => c.id === id);
                const liveTitle = liveConv?.title?.trim() || "Chat";
                setChatTitle(liveTitle);
                syncOpenTabs(id, liveTitle);
                return;
            }
            const cached = peekSnapshot(id);
            if (!options?.force && cached && cached.length > 0) {
                conversationIdRef.current = id;
                setConversationId(id);
                setCurrentConversationId(id);
                setViewingConversation(id);
                const knownTitle = recentConvs.find((c) => c.id === id)?.title?.trim() || "Chat";
                setChatTitle(knownTitle);
                syncOpenTabs(id, knownTitle);
                scrollInstantRef.current = true;
                isNearBottomRef.current = true;
                setMessages(cached);
                setHistoryLoading(false);
                const projectForFocus = recentConvs.find((c) => c.id === id)?.project_path ?? project_path;
                void commands.focusConversation(id, projectForFocus).catch(() => {});
                return;
            }
            if (!options?.force && isSameConversation && hasVisibleMessages) {
                return;
            }

            setHistoryLoading(true);
            setMessages([]);
            const known = recentConvs.find((c) => c.id === id) ?? null;
            const knownTitle = known?.title?.trim() || "Chat";
            conversationIdRef.current = id;
            setConversationId(id);
            setCurrentConversationId(id);
            setViewingConversation(id);
            setChatTitle(knownTitle);
            syncOpenTabs(id, knownTitle);
            scrollInstantRef.current = true;
            isNearBottomRef.current = true;
            const projectForFocus = known?.project_path ?? project_path;

            try {
                await commands.focusConversation(id, projectForFocus);
                if (conversationIdRef.current !== id) {
                    return;
                }
                clearAllDesignPreviewSessions();
                setContextSummarized(false);
                const history = await commands.getChatHistory(40);
                if (conversationIdRef.current !== id) {
                    return;
                }
                scrollInstantRef.current = true;
                setMessages(history);
                setHistoryLoading(false);
                const queued = pendingResumeRef.current.get(id);
                if (queued && !isLoadingRef.current) {
                    pendingResumeRef.current.delete(id);
                    void handleSendMessageRef.current(queued);
                }
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (!message.includes("Conversation not found")) {
                    console.error("Failed to load conversation:", err);
                }
                await refreshMetadata();
            } finally {
                if (conversationIdRef.current === id) setHistoryLoading(false);
            }
        },
        [recentConvs, project_path, refreshMetadata, setMessages, setContextSummarized, resumeLiveConversation, setViewingConversation, syncOpenTabs, peekSnapshot],
    );

    loadConversationRef.current = handleLoadConversation;

    React.useEffect(() => {
        const onLoad = (e: Event) => {
            const id = (e as CustomEvent<{ id?: string }>).detail?.id;
            if (!id || (id === conversationIdRef.current && messagesRef.current.length > 0)) return;
            if (id === RETIRED_UI_TAB_ID) return;
            void handleLoadConversation(id);
        };
        const onReload = (event: Event) => {
            const detail = (event as CustomEvent<{ id?: string | null; path?: string | null }>).detail;
            if (detail?.path) return;
            const id = detail?.id || conversationIdRef.current;
            if (!id || id === NEW_CHAT_TAB_ID) return;
            if (detail?.id && detail.id !== conversationIdRef.current) return;
            void handleLoadConversation(id, { force: true });
        };
        window.addEventListener("shape-chat-load", onLoad as EventListener);
        window.addEventListener("shape-reload-view", onReload as EventListener);
        return () => {
            window.removeEventListener("shape-chat-load", onLoad as EventListener);
            window.removeEventListener("shape-reload-view", onReload as EventListener);
        };
    }, [handleLoadConversation]);

    const mockChatsOn = useMockChats();
    const mockChatsOnRef = React.useRef(mockChatsOn);
    React.useEffect(() => {
        if (mockChatsOnRef.current === mockChatsOn) return;
        mockChatsOnRef.current = mockChatsOn;
        if (mockChatsOn) {
            const first = mockConversations(project_path || "")[0];
            if (!first) return;
            window.dispatchEvent(new CustomEvent("shape-chat-active", { detail: { id: first.id } }));
            window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id: first.id } }));
            return;
        }
        const id = conversationIdRef.current;
        if (!isMockChatId(id)) return;
        void commands.getCurrentConversationId().then((real) => {
            if (real) void handleLoadConversation(real, { force: true });
            else void handleNewChatRef.current();
        }).catch(() => {});
    }, [mockChatsOn, project_path, handleLoadConversation]);

    React.useEffect(() => {
        const onRename = (e: Event) => {
            const detail = (e as CustomEvent<{ id?: string; title?: string }>).detail;
            const id = detail?.id?.trim();
            const title = detail?.title?.trim();
            if (!id || !title) return;
            void commands.renameConversation(id, title).then(() => {
                syncOpenTabs(id, title);
                if (conversationIdRef.current === id) setChatTitle(title);
                window.dispatchEvent(new CustomEvent("shape-chats-changed"));
            }).catch((err) => {
                console.error("Failed to rename chat:", err);
            });
        };
        window.addEventListener("shape-chat-rename", onRename as EventListener);
        return () => window.removeEventListener("shape-chat-rename", onRename as EventListener);
    }, [syncOpenTabs]);

    const handleViewAllHistory = React.useCallback(() => {
        openChatHistoryMenu();
    }, []);

    const stoppingRef = React.useRef(false);

    React.useEffect(() => {
        if (!isLoading) {
            stoppingRef.current = false;
        }
    }, [isLoading]);

    const handleStopMessage = async () => {
        if (stoppingRef.current) return;
        stoppingRef.current = true;
        stopLiveTurn();
        skipQueueDrainRef.current = true;
        try {
            const convId = conversationIdRef.current;
            if (convId) {
                stoppedChatsRef.current.add(convId);
                const timer = followupTimersRef.current.get(convId);
                if (timer) {
                    window.clearTimeout(timer);
                    followupTimersRef.current.delete(convId);
                }
            }
            await commands.stopChatMessage(convId);
            if (convId) {
                const { setChatGenerating } = await import("@/features/chat/lib/generating-chats");
                setChatGenerating(convId, false);
            }
            if (!isIncognitoChat()) void captureTelemetry("chat_stopped", {
                mode: selectedMode,
                model: selectedModel,
            });
        } catch (e) {
            console.error("Failed to stop:", e);
            stoppingRef.current = false;
        }
    };

    const handleSendQueuedNow = async (id: string) => {
        const item = messageQueueRef.current.find((m) => m.id === id);
        if (!item) return;
        setMessageQueue((prev) => prev.filter((m) => m.id !== id));
        skipQueueDrainRef.current = true;
        forceSendRef.current = true;
        if (isLoadingRef.current) {
            await handleStopMessage();
        }
        try {
            await handleSendMessageRef.current(item.content);
        } finally {
            forceSendRef.current = false;
            skipQueueDrainRef.current = false;
        }
    };

    const messageGroups = groupChatMessages(messages);

    return {
        messages,
        historyLoading,
        isLoading,
        activityLabel,
        optimizingPrompt,
        sendError,
        setSendError,
        contextSummarized,
        inputValue,
        setInputValue,
        uploadedFiles,
        setUploadedFiles,
        addUploadedFiles,
        selectedModel,
        setSelectedModel,
        selectedWorkerModels,
        setSelectedWorkerModels,
        selectedMode,
        setSelectedMode,
        reasoningEffort,
        setReasoningEffort,
        modelEfforts,
        setModelEffort,
        fastMode,
        setFastMode,
        chatTitle,
        conversationId,
        recentConvs,
        pendingEdits,
        project_path,
        openChatTabs,
        activeChatTabId,
        messagesEndRef,
        scrollContainerRef,
        handleScroll,
        scrolledFromTop,
        scrolledFromBottom,
        isEditResolved,
        handleAcceptAll,
        handleRejectAll,
        handleAcceptEdit,
        handleRejectEdit,
        handleInputChange,
        handleSendMessage,
        handleKeyDown,
        handleNewChat,
        handleSelectChatTab,
        handleCloseChatTab,
        handleReorderChatTabs,
        handleLoadConversation,
        handleFork: handleForkChat,
        handleViewAllHistory,
        handleRedo,
        handleRestore,
        handleStopMessage,
        messageGroups,
        refreshHistory,
        messageQueue,
        handleEditQueuedMessage,
        handleRemoveQueuedMessage,
        handleSendQueuedNow,
        handleUpdateQueuedMessage,
        projectRuleFiles,
    };
}
