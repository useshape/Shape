"use client";

import { Trash } from "@coolicons/react";



import { providerIcon } from "@/lib/ui/provider-icon";
import React, { useState, useEffect, useMemo, useRef, useCallback, useId, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Icon } from "@/components/ui/icon";

import { FileIcon } from "@/components/ui/file-icon";
import {
    closeSubagent,
    extractSubagentsFromText,
    getSubagents,
    openSubagent,
    upsertSubagent,
    subagentDisplayTitle,
    subagentFileName,
    subscribeSubagents,
} from "@/features/agent/subagents/store";
import { useChatStreamOptional } from "@/features/chat/lib/chat-stream-store";
import { getChatCrumb, subscribeChatCrumb } from "@/features/chat/lib/chat-crumb";
import { isThreadConversationId } from "@/features/chat/lib/live-turn-key";
import { parseUserAttachments } from "@/features/chat/lib/user-attachments";
import { commands, useProjectState, type ChatMessage, type Conversation } from "@/lib/backend";
import { FrameworkMark } from "@/features/chat/ui/shell/brand-marks";
import { PROJECT_PRESETS } from "@/features/chat/ui/shell/project-catalog";
import { SearchInput } from "@/components/ui/search";
import { Tooltip } from "@/components/ui/tooltip";
import { notify } from "@/features/notifications";

import { getShortcutForLabel } from "@/lib/ui/shortcuts";
import { SHAPE_MODAL_PANEL_CLASS, SHAPE_OVERLAY_CLASS, SHAPE_OVERLAY_CONTENT_CLASS } from "@/lib/ui/modal-overlay";
import { useOverlayRoot } from "@/lib/ui/overlay-root";
import { cn } from "@/lib/utils";
import { SETTINGS_CATEGORIES } from "@/features/settings/ui/shared/nav";
import { openSettingsWindow } from "@/lib/window/open-settings";
import { isPopoutPath } from "@/lib/window/tauri-window";
import { toTimestampMs } from "@/lib/ui/timestamp";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";

interface EditorAction {
    id: string;
    label: string;
    shortcut: string;
    /** Optional file name used with FileIcon (e.g. `python.py`). */
    icon?: string;
    iconNode?: React.ReactNode;
    /** Optional section header when browsing (Recent Agents, etc.). */
    section?: string;
    /** Right-side muted meta (path, relative time) — preferred over shortcut badges for browse rows. */
    meta?: string;
    path?: string;
    searchMatch?: boolean;
    run: () => unknown;
    palette?: CommandPaletteOpenDetail;
    delete?: () => void;
    model?: string;
    /** Archived chats: still openable, drawn greyed out. */
    muted?: boolean;
    /** Toggle archive for chat rows. */
    archive?: () => void;
    pending?: boolean;
}

const scopes = [
    { name: "current", label: "Messages and subagents in this chat" },
    { name: "global", label: "Chats, project files, actions, and settings" },
    { name: "chats", label: "Chats and subagents across projects" },
    { name: "files", label: "Files in this project" },
    { name: "actions", label: "App actions" },
    { name: "settings", label: "Settings" },
] as const;
const emptyMessages: ChatMessage[] = [];

function parseSearch(input: string, fallback: "files" | "chats" | "global") {
    const command = input.match(/^\/([^\s]*)(\s+)?([\s\S]*)$/);
    if (!command) return { scope: fallback, query: input.trim(), prefix: null };
    const name = command[1].toLowerCase();
    const scope = scopes.find((entry) => entry.name === name);
    return {
        scope: scope?.name ?? "global",
        query: command[3].trim(),
        prefix: command[2] && scope ? null : name,
    };
}

function searchableMessage(message: ChatMessage) {
    if (message.hidden || (message.role !== "user" && message.role !== "assistant")) return "";
    return parseUserAttachments(message.content)
        .text.replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, "")
        .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

interface CommandPaletteOpenDetail {
    mode?: string;
    filter?: string;
    placeholder?: string;
    /** Bias results toward this file when opened from the titlebar omnibar. */
    activeFile?: string;
    actions?: EditorAction[];
}

function isBrowseMode(mode: string): boolean {
    return !mode || mode === "files" || mode === "chats";
}

function formatRelativeAgo(timestamp: number): string {
    const diffMs = Date.now() - toTimestampMs(timestamp);
    if (!Number.isFinite(diffMs) || diffMs < 0) return "—";
    const minutes = Math.floor(diffMs / 60_000);
    const hours = Math.floor(diffMs / 3_600_000);
    const days = Math.floor(diffMs / 86_400_000);
    if (days >= 1) return `${days}d`;
    if (hours >= 1) return `${hours}h`;
    if (minutes < 1) return "now";
    return `${minutes}m`;
}

function projectNameFromPath(path?: string | null): string {
    if (!path) return "";
    return path.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "";
}

function openAgentConversation(id: string, projectPath?: string | null) {
    window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id, projectPath } }));
}

function getSettingsPaletteActions(): EditorAction[] {
    return [
        {
            id: "settings:open",
            label: "Open Settings",
            shortcut: shortcut("Settings"),
            meta: "Settings",
            section: "Settings",
            run: () => void openSettingsWindow(),
        },
        ...SETTINGS_CATEGORIES.map((cat) => ({
            id: `settings:${cat.id}`,
            label: cat.label,
            shortcut: "",
            meta: "Settings",
            section: "Settings",
            run: () => {
                void openSettingsWindow({ category: cat.id });
            },
        })),
    ];
}

function shortcut(label: string) {
    return getShortcutForLabel(label) ?? "";
}

function toggleLayout(id: "primary-sidebar") {
    window.dispatchEvent(new CustomEvent("shape-layout-toggle", { detail: { id } }));
}

function fuzzyScore(query: string, text: string): number {
    if (!query.trim()) return 1;
    const q = query.toLowerCase().trim();
    const t = text.toLowerCase();
    if (t === q) return 200;
    if (t.startsWith(q)) return 150;
    if (t.split(/\s+/).some((w) => w.startsWith(q))) return 120;
    if (t.includes(q)) return 80;
    let qi = 0;
    for (let i = 0; i < t.length && qi < q.length; i++) {
        if (t[i] === q[qi]) qi++;
    }
    return qi === q.length ? 40 : 0;
}

function ShortcutBadge({ shortcut }: { shortcut: string }) {
    if (!shortcut) return null;
    const parts = shortcut.split(/\s*\+\s*/);
    return (
        <span className="ml-2 flex shrink-0 items-center gap-0.5">
            {parts.map((part) => (
                <kbd
                    key={part}
                    className="rounded-sm bg-panel-hover text-text-secondary px-1.5 py-0.5 text-xs font-sans"
                >
                    {part}
                </kbd>
            ))}
        </span>
    );
}

export function CommandPalette() {
    const overlayRoot = useOverlayRoot();
    const resultsId = useId();
    const { project_path: projectPath, open_files: openFiles } = useProjectState();
    const [open, setOpen] = useState(false);
    const openRef = useRef(false);
    const returnFocus = useRef<{ element: HTMLElement | null; menuTrigger: HTMLElement | null } | null>(null);
    const afterClose = useRef<(() => unknown) | null>(null);
    const [input, setInput] = useState("");
    const [actions, setActions] = useState<EditorAction[]>([]);
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [chatsState, setChatsState] = useState<"loading" | "ready" | "error">("loading");
    const [chatsRevision, setChatsRevision] = useState(0);
    const [fileResults, setFileResults] = useState<{ key: string; actions: EditorAction[]; failed?: boolean } | null>(null);
    const [filesRevision, setFilesRevision] = useState(0);
    const [selection, setSelection] = useState<{ key: string; id: string } | null>(null);
    const pendingChats = useRef(new Set<string>());
    const [busyChats, setBusyChats] = useState<ReadonlySet<string>>(() => new Set());
    const [mode, setMode] = useState("");
    const [placeholder, setPlaceholder] = useState<string>();
    const [activeFileBias, setActiveFileBias] = useState<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const [chatInputs, setChatInputs] = useState(() => new Map<string | null, string>());
    const { id: chatId, title: chatTitle } = useSyncExternalStore(subscribeChatCrumb, getChatCrumb, getChatCrumb);
    const stream = useChatStreamOptional();
    const messages = stream.conversationId === chatId ? stream.messages : emptyMessages;
    const live = useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);

    const browse = isBrowseMode(mode);
    const value = mode ? input : chatInputs.get(chatId) ?? "";
    const { scope, query, prefix } = browse
        ? parseSearch(value, mode === "files" || mode === "chats" ? mode : "global")
        : { scope: "global", query: value.trim(), prefix: null };
    const changeInput = useCallback((next: string) => {
        if (!mode) setChatInputs((previous) => new Map(previous).set(chatId, next));
        setInput(next);
        setSelection(null);
    }, [chatId, mode]);
    const loadChats = open && browse && (scope === "global" || scope === "chats") && prefix === null;
    const loadFiles = Boolean(open && browse && projectPath && query && (scope === "global" || scope === "files") && prefix === null);
    const fileKey = JSON.stringify([projectPath, query, filesRevision]);
    const selectionKey = JSON.stringify([chatId, projectPath, value, mode]);

    const openPalette = useCallback((detail?: CommandPaletteOpenDetail) => {
        if (!openRef.current) {
            if (returnFocus.current) return;
            const element = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            const triggerId = element?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
            returnFocus.current = { element, menuTrigger: triggerId ? document.getElementById(triggerId) : null };
        }
        const openMode = detail?.mode || (detail?.actions ? "picker" : detail?.filter === "agents" ? "chats" : "");
        const initial = openMode === "files" || openMode === "chats" ? `/${openMode} ` : detail?.filter ?? "";
        setMode(openMode);
        setActiveFileBias(detail?.activeFile || null);
        setPlaceholder(detail?.placeholder);
        setSelection(null);
        setInput(initial);
        setActions(detail?.actions ?? (isBrowseMode(openMode) ? getAppCommands() : []));
        openRef.current = true;
        setOpen(true);
        inputRef.current?.focus({ preventScroll: true });
    }, []);

    useEffect(() => {
        const handleOpen = (e: Event) => openPalette((e as CustomEvent<CommandPaletteOpenDetail>).detail);
        const chatsChanged = () => setChatsRevision((revision) => revision + 1);
        window.addEventListener("shape-command-palette", handleOpen);
        window.addEventListener("shape-chats-changed", chatsChanged);

        const handleKeyDown = (e: KeyboardEvent) => {
            const isPaletteChord =
                ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") ||
                e.key === "F1";
            if (isPaletteChord && !e.defaultPrevented && !e.repeat && !e.isComposing) {
                e.preventDefault();
                openPalette();
            }
        };
        window.addEventListener("keydown", handleKeyDown);

        return () => {
            window.removeEventListener("shape-command-palette", handleOpen);
            window.removeEventListener("shape-chats-changed", chatsChanged);
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [openPalette]);

    const closePalette = useCallback((run?: () => unknown) => {
        if (!openRef.current) return;
        openRef.current = false;
        afterClose.current = run ?? null;
        setOpen(false);
        setSelection(null);
        setFileResults(null);
    }, []);

    useEffect(() => {
        if (!loadChats) return;
        let cancelled = false;
        setChatsState("loading");
        void commands.getConversations(undefined, true).then((rows) => {
            if (cancelled) return;
            setConversations(rows);
            setChatsState("ready");
        }).catch(() => {
            if (!cancelled) setChatsState("error");
        });
        return () => { cancelled = true; };
    }, [loadChats, chatsRevision]);

    useEffect(() => {
        if (!loadFiles) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            void commands.searchProjectFiles(query, 80).then((results) => {
                if (cancelled) return;
                const actions = results.map((file) => ({
                    id: `file:${file.path}`,
                    label: file.name,
                    shortcut: "",
                    meta: file.relative_path,
                    path: file.path,
                    section: "Files",
                    icon: file.name,
                    run: () => commands.openFile(file.path, file.name),
                }));
                setFileResults({ key: fileKey, actions });
            }).catch(() => {
                if (!cancelled) setFileResults({ key: fileKey, actions: [], failed: true });
            });
        }, 140);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [loadFiles, query, fileKey]);

    const updateChat = useCallback(async (conv: Conversation, operation: "archive" | "delete") => {
        if (pendingChats.current.has(conv.id)) return;
        pendingChats.current.add(conv.id);
        setBusyChats(new Set(pendingChats.current));
        try {
            if (operation === "delete") {
                await commands.deleteConversation(conv.id);
                setConversations((prev) => prev.filter((item) => item.id !== conv.id));
                window.dispatchEvent(new CustomEvent("shape-chat-close-tab", { detail: { id: conv.id } }));
            } else {
                await commands.setConversationArchived(conv.id, !conv.archived);
                setConversations((prev) => prev.map((item) => item.id === conv.id ? { ...item, archived: !conv.archived } : item));
            }
            window.dispatchEvent(new Event("shape-chats-changed"));
        } catch {
            const verb = operation === "archive" && conv.archived ? "unarchive" : operation;
            notify.error(`Couldn't ${verb} chat`);
        } finally {
            pendingChats.current.delete(conv.id);
            setBusyChats(new Set(pendingChats.current));
        }
    }, []);

    const settingsCommands = useMemo(() => getSettingsPaletteActions(), []);

    const filtered = useMemo<EditorAction[]>(() => {
        if (!open) return [];
        if (prefix !== null) {
            return scopes.filter((entry) => entry.name.startsWith(prefix)).map((entry) => ({
                id: `scope:${entry.name}`,
                label: `/${entry.name}`,
                shortcut: "",
                meta: entry.label,
                run: () => {
                    changeInput(`/${entry.name} ${query}`);
                    inputRef.current?.focus();
                },
            }));
        }

        const needle = query.toLowerCase();
        const matchesHistory = (history: ChatMessage[]) => Boolean(needle) && history.some(
            (message) => searchableMessage(message).toLowerCase().includes(needle),
        );
        const rank = (pool: EditorAction[]): EditorAction[] => {
            if (!query) return pool;
            return pool
                .map((action) => ({
                    action,
                    score: Math.max(
                        fuzzyScore(query, action.label),
                        fuzzyScore(query, action.meta || "") * 0.7,
                        action.searchMatch || action.path ? 60 : 0,
                    ),
                }))
                .filter((entry) => entry.score > 0)
                .sort((a, b) => b.score - a.score)
                .map((entry) => entry.action);
        };
        if (!browse) return rank(actions);
        const chats = new Map<string, Conversation>();
        const threads = new Map<string, Conversation[]>();
        for (const conv of conversations) {
            if (conv.kind === "thread" || isThreadConversationId(conv.id)) {
                if (conv.parent_id) {
                    const group = threads.get(conv.parent_id) ?? [];
                    group.push(conv);
                    threads.set(conv.parent_id, group);
                }
            } else if (!chats.has(conv.id)) {
                chats.set(conv.id, conv);
            }
        }

        const agents: EditorAction[] = [];
        const addSubagents = (id: string, history: ChatMessage[], folder?: string) => {
            const children = new Map(
                history.flatMap((message) => extractSubagentsFromText(message.content, id))
                    .map((child) => [child.id, child]),
            );
            const matchingThreads = new Set<string>();
            for (const thread of threads.get(id) ?? []) {
                if (!children.has(thread.id)) children.set(thread.id, {
                    id: thread.id,
                    title: thread.title || "Thread",
                    task: "",
                    model: thread.history?.findLast((message) => message.model)?.model,
                    status: "done",
                });
                if (matchesHistory(thread.history ?? [])) matchingThreads.add(thread.id);
            }
            for (const child of live) {
                if (child.parentId === id) {
                    children.set(child.id, { ...child, task: child.task ?? child.activity });
                } else {
                    children.delete(child.id);
                }
            }
            for (const child of children.values()) {
                const title = subagentDisplayTitle(child);
                const childMatches = Boolean(query) && (
                    matchingThreads.has(child.id)
                    || fuzzyScore(query, title) > 0
                    || fuzzyScore(query, child.task || "") > 0
                );
                if (scope !== "current" && !childMatches) continue;
                const section = scope === "current" ? "Subagents" : "Threads";
                agents.push({
                    id: `agent:${id}:sub:${child.id}`,
                    label: title,
                    shortcut: "",
                    section,
                    meta: child.task,
                    model: child.model,
                    icon: subagentFileName(child) || "file",
                    searchMatch: matchingThreads.has(child.id),
                    run: () => {
                        if (!getSubagents().some((card) => card.id === child.id)) {
                            upsertSubagent({ ...child, parentId: id, activity: child.task || "Done" });
                        }
                        openSubagent(child.id);
                        if (id !== chatId) openAgentConversation(id, folder);
                    },
                });
            }
        };

        if (scope === "current") {
            if (!chatId) return [];
            addSubagents(chatId, messages);
            const matches: EditorAction[] = [];
            for (let index = messages.length - 1; index >= 0; index--) {
                const message = messages[index];
                const content = searchableMessage(message);
                const match = content.toLowerCase().indexOf(needle);
                if (!content || match < 0) continue;
                const start = Math.max(0, match - 45);
                const end = Math.min(content.length, Math.max(match + query.length, start + 110));
                matches.push({
                    id: `message:${chatId}:${index}`,
                    label: `${start ? "…" : ""}${content.slice(start, end)}${end < content.length ? "…" : ""}`,
                    shortcut: "",
                    meta: message.role === "user" ? "You" : "Assistant",
                    section: "Recent Messages",
                    run: () => window.dispatchEvent(new CustomEvent("shape-chat-search-match", {
                        detail: { id: chatId, index },
                    })),
                });
                if (!query && matches.length >= 8) break;
            }
            return [...matches, ...rank(agents)];
        }

        if (scope === "global" || scope === "chats") {
            const rows = [...chats.values()].slice(0, query ? undefined : 20);
            for (const conv of rows) {
                const project = projectNameFromPath(conv.project_path);
                const relative = formatRelativeAgo(conv.timestamp);
                const meta = [conv.archived ? "Archived" : "", project, relative].filter(Boolean).join(" · ");
                const history = conv.id === chatId && messages.length ? messages : conv.history ?? [];
                const pending = busyChats.has(conv.id);
                agents.push({
                    id: `agent:${conv.id}`,
                    label: conv.title || "Untitled",
                    shortcut: "",
                    meta,
                    section: "Recent Chats",
                    model: history.findLast((message) => message.model)?.model,
                    muted: Boolean(conv.archived),
                    pending,
                    archive: () => void updateChat(conv, "archive"),
                    run: () => {
                        if (conv.id === chatId) closeSubagent(chatId);
                        else openAgentConversation(conv.id, conv.project_path);
                    },
                    delete: () => void updateChat(conv, "delete"),
                    searchMatch: matchesHistory(history),
                });
                addSubagents(conv.id, history, conv.project_path);
            }
            if (chatId && !rows.some((conv) => conv.id === chatId)) {
                if (messages.length > 0) {
                    agents.unshift({
                        id: `agent:${chatId}`,
                        label: chatTitle,
                        shortcut: "",
                        section: "Recent Chats",
                        searchMatch: matchesHistory(messages),
                        run: () => closeSubagent(chatId),
                    });
                }
                addSubagents(chatId, messages);
            }
        }

        let files: EditorAction[] = [];
        if (scope === "global" || scope === "files") {
            files = query
                ? fileResults?.key === fileKey ? fileResults.actions : []
                : openFiles.slice(-12).reverse().map((file) => ({
                    id: `file:${file.path}`,
                    label: file.name,
                    shortcut: "",
                    meta: file.path.replace(/\\/g, "/"),
                    path: file.path,
                    section: "Recent Files",
                    icon: file.name,
                    run: () => commands.setActiveFile(file.path),
                }));
        }
        const fileList = activeFileBias
            ? [...files].sort((a, b) => Number(b.path === activeFileBias) - Number(a.path === activeFileBias))
            : files;
        const actionList = actions.map((action) => ({ ...action, section: action.section || "Actions" }));
        if (scope === "chats") return rank(agents);
        if (scope === "files") return fileList;
        if (scope === "settings") return rank(settingsCommands);
        if (scope === "actions") return rank(actionList);
        return rank([
            ...agents,
            ...(query ? fileList : fileList.slice(0, 8)),
            ...(query ? actionList : actionList.slice(0, 48)),
            ...settingsCommands,
        ]);
    }, [open, browse, prefix, query, scope, chatId, chatTitle, messages, live, conversations, actions, settingsCommands, fileResults, fileKey, openFiles, activeFileBias, changeInput, busyChats, updateChat]);

    const selectableActions = filtered.filter((action) => !action.pending);
    const selectedAction = (selection?.key === selectionKey
        ? selectableActions.find((action) => action.id === selection.id)
        : undefined) ?? selectableActions[0];
    const selectedIndex = selectedAction ? filtered.indexOf(selectedAction) : -1;

    useEffect(() => {
        if (!listRef.current) return;
        const item = listRef.current.querySelector(`[data-palette-index="${selectedIndex}"]`) as HTMLElement | null;
        item?.scrollIntoView?.({ block: "nearest" });
    }, [selectedIndex]);

    const runAction = useCallback((action: EditorAction) => {
        if (action.pending) return;
        if (action.palette) {
            openPalette(action.palette);
            return;
        }
        if (action.id.startsWith("scope:")) {
            action.run();
            return;
        }
        closePalette(action.run);
    }, [closePalette, openPalette]);

    const onInputKeyDown = (e: React.KeyboardEvent) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const index = selectedAction ? selectableActions.indexOf(selectedAction) : 0;
            const next = selectableActions[Math.max(0, Math.min(selectableActions.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))];
            if (next) setSelection({ key: selectionKey, id: next.id });
        } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.repeat) return;
            if (mode === "goto_line") {
                const position = query.match(/^(\d+)(?:\s*[:,]\s*(\d+)|\s+(\d+))?$/);
                if (!position) return;
                const line = Number(position[1]);
                const column = Number(position[2] ?? position[3] ?? 1);
                if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return;
                closePalette(() => window.dispatchEvent(new CustomEvent("shape-editor-action", {
                    detail: { action: "jumpToPosition", line, column },
                })));
                return;
            }
            if (selectedAction) runAction(selectedAction);
        }
    };

    // Group for section headers when query empty in browse
    const showSections = browse && prefix === null && !query.trim();
    const fileError = loadFiles && fileResults?.key === fileKey && fileResults.failed;
    const chatError = loadChats && chatsState === "error";
    const isLoading = loadChats && chatsState === "loading" || loadFiles && fileResults?.key !== fileKey;
    let lastSection = "";

    return (
        <Dialog.Root open={open} onOpenChange={(next) => { if (!next) closePalette(); }}>
            <Dialog.Portal container={overlayRoot}>
                <Dialog.Overlay className={SHAPE_OVERLAY_CLASS} />
                <Dialog.Content
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        inputRef.current?.focus({ preventScroll: true });
                    }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        const restore = returnFocus.current;
                        const run = afterClose.current;
                        returnFocus.current = null;
                        afterClose.current = null;
                        const target = restore?.element?.isConnected ? restore.element : restore?.menuTrigger;
                        if (target?.isConnected) target.focus({ preventScroll: true });
                        if (run) void Promise.resolve().then(run).catch(() => notify.error("Couldn't run that action"));
                    }}
                    className={cn(
                    SHAPE_OVERLAY_CONTENT_CLASS,
                    SHAPE_MODAL_PANEL_CLASS,
                    "absolute top-[12%] left-1/2 z-50 -translate-x-1/2 flex squircle-2xl! w-[min(600px,calc(100%-2rem))] max-h-[80dvh] flex-col overflow-hidden focus:outline-none",
                )}>
                    <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
                    <Dialog.Description className="sr-only">Search chats, files, actions, and settings. Type / for search scopes.</Dialog.Description>
                    <div className="px-1">
                        <SearchInput
                            borderless
                            stickyFade={false}
                            ref={inputRef}
                            placeholder={placeholder ?? (mode === "language_mode" ? "Search languages…" : "Search or type / for scopes")}
                            aria-label="Search command palette"
                            aria-controls={resultsId}
                            aria-activedescendant={selectedIndex >= 0 ? `${resultsId}-${selectedIndex}` : undefined}
                            value={value}
                            onChange={(event) => changeInput(event.target.value)}
                            onKeyDown={onInputKeyDown}
                            className="h-11"
                        />
                    </div>

                    <div
                        ref={listRef}
                        id={resultsId}
                        aria-busy={isLoading}
                        className="max-h-[420px] min-h-0 flex-1 overflow-x-hidden overflow-y-auto custom-scrollbar py-1"
                    >
                        {chatError || fileError ? (
                            <div className="flex items-center justify-center gap-2 px-3 py-2 text-sm text-text-muted" role="status">
                                {chatError && fileError ? "Couldn't load chats or files." : chatError ? "Couldn't load chats." : "Couldn't load files."}
                                <button type="button" className="rounded px-2 py-1 text-text-primary hover:bg-panel-hover" onClick={() => {
                                    inputRef.current?.focus();
                                    if (chatError) {
                                        setChatsState("loading");
                                        setChatsRevision((value) => value + 1);
                                    }
                                    if (fileError) setFilesRevision((value) => value + 1);
                                }}>Try again</button>
                            </div>
                        ) : null}
                        {filtered.length === 0 && !chatError && !fileError && (
                            <div className="px-4 py-6 text-center text-sm text-text-muted" role="status">
                                {mode === "goto_line"
                                    ? "Line number, optional column (e.g. 42:10)"
                                    : prefix !== null
                                      ? "Unknown command. Type / to see available scopes."
                                      : scope === "current" && !chatId
                                        ? "Open a chat to search it."
                                        : scope === "current" && !query
                                        ? "Type a query after /current to search this chat."
                                        : scope === "files" && !projectPath
                                          ? "Open a folder to search files."
                                          : isLoading
                                            ? "Searching…"
                                            : scope === "files" && !query
                                              ? "No recent files. Type a filename to search."
                                              : "No matching results"}
                            </div>
                        )}
                        {filtered.map((action, idx) => {
                            const section = showSections ? action.section : undefined;
                            const showHeader = Boolean(section && section !== lastSection);
                            if (section) lastSection = section;
                            return (
                                <React.Fragment key={action.id}>
                                    {showHeader ? (
                                        <div className="px-3 pb-1 pt-2 text-sm font-medium text-text-muted">
                                            {section}
                                        </div>
                                    ) : null}
                                    <ContextMenu>
                                    <ContextMenuTrigger asChild>
                                    <div
                                        id={`${resultsId}-${idx}`}
                                        data-palette-index={idx}
                                        role="button"
                                        aria-label={action.label}
                                        tabIndex={0}
                                        className={cn(
                                            "relative mx-1 flex min-w-0 cursor-pointer items-center justify-between rounded-md px-3 py-1.5 text-left",
                                            idx === selectedIndex
                                                ? "bg-panel-hover text-text-primary"
                                                : "text-text-secondary hover:bg-panel-hover",
                                            action.muted && "text-text-disabled [&_img]:opacity-50 [&_svg]:opacity-50",
                                        )}
                                        aria-disabled={action.pending || undefined}
                                        onMouseEnter={() => { if (!action.pending) setSelection({ key: selectionKey, id: action.id }); }}
                                        onFocus={() => { if (!action.pending) setSelection({ key: selectionKey, id: action.id }); }}
                                        onClick={() => runAction(action)}
                                        onKeyDown={(event) => {
                                            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                                                event.preventDefault();
                                                runAction(action);
                                            }
                                        }}
                                    >
                                        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                            {action.id.startsWith("file:") ? (
                                                <FileIcon name={action.icon || action.label} className="h-4 w-4 shrink-0 opacity-70" />
                                            ) : null}
                                            {browse && action.id.includes(":sub:") ? (
                                                <FileIcon name={action.icon || "file"} className="h-4 w-4 shrink-0" />
                                            ) : browse && action.id.startsWith("agent:") ? (
                                                <span className="flex size-4 shrink-0 items-center justify-center">
                                                    {providerIcon(action.model || "auto", 14)}
                                                </span>
                                            ) : null}
                                            {action.iconNode ? (
                                                <span className="flex size-4 shrink-0 items-center justify-center">{action.iconNode}</span>
                                            ) : null}
                                            {!browse && action.icon ? (
                                                <FileIcon name={action.icon} className="h-4 w-4 shrink-0 opacity-70" />
                                            ) : null}
                                            <span className="min-w-0 truncate text-sm">{action.label}</span>
                                        </div>
                                        <div className="flex min-w-0 items-center">
                                            {action.meta ? (
                                                <span className="ml-2 max-w-[220px] truncate text-xs text-text-muted">
                                                    {action.meta}
                                                </span>
                                            ) : (
                                                <ShortcutBadge shortcut={action.shortcut} />
                                            )}
                                            {action.delete ? (
                                                <Tooltip content="Delete chat">
                                                    <button
                                                        type="button"
                                                        disabled={action.pending}
                                                        onClick={(event) => { event.stopPropagation(); action.delete?.(); }}
                                                        className="ml-2 shrink-0 rounded p-1 text-text-muted transition-colors hover:bg-error/10 hover:text-error"
                                                        aria-label={`Delete ${action.label}`}
                                                    >
                                                        <Icon icon={Trash} />
                                                    </button>
                                                </Tooltip>
                                            ) : null}
                                        </div>
                                    </div>
                                    </ContextMenuTrigger>
                                    <ContextMenuContent className="min-w-40">
                                        <ContextMenuItem disabled={action.pending} onSelect={() => runAction(action)}>Open</ContextMenuItem>
                                        {action.id.startsWith("file:") ? (
                                            <>
                                                <ContextMenuItem onClick={() => {
                                                    if (action.path) void commands.revealPath(action.path).catch(() => notify.error("Couldn't reveal file", action.label));
                                                }}>
                                                    Reveal in Explorer
                                                </ContextMenuItem>
                                                <ContextMenuItem onClick={() => {
                                                    if (action.path) void navigator.clipboard.writeText(action.path).catch(() => notify.error("Couldn't copy path", action.label));
                                                }}>
                                                    Copy Path
                                                </ContextMenuItem>
                                            </>
                                        ) : null}
                                        {action.archive || action.delete ? <ContextMenuSeparator /> : null}
                                        {action.archive ? (
                                            <ContextMenuItem disabled={action.pending} onSelect={() => action.archive?.()}>
                                                {action.muted ? "Unarchive" : "Archive"}
                                            </ContextMenuItem>
                                        ) : null}
                                        {action.delete ? (
                                            <ContextMenuItem
                                                className="text-error"
                                                disabled={action.pending}
                                                onSelect={() => action.delete?.()}
                                            >
                                                Delete
                                            </ContextMenuItem>
                                        ) : null}
                                    </ContextMenuContent>
                                    </ContextMenu>
                                </React.Fragment>
                            );
                        })}
                    </div>

                    {browse ? (
                        <div className="flex shrink-0 items-center gap-4 border-t border-border px-2 py-1.5 text-sm text-text-muted">
                            <span className="flex items-center gap-1">
                                <kbd className="text-xs bg-panel-hover text-text-secondary rounded-sm px-1.5 py-0.5">↑↓</kbd> <span>Select</span>
                            </span>
                            <span>
                                <kbd className="text-xs bg-panel-hover text-text-secondary rounded-sm px-1.5 py-0.5">⏎</kbd> <span>Open</span>
                            </span>
                            <span>
                                <kbd className="text-xs bg-panel-hover text-text-secondary rounded-sm px-1.5 py-0.5">/</kbd>
                                {" Search scopes"}
                            </span>
                            <span className="ml-auto">
                                <kbd className="text-xs bg-panel-hover text-text-secondary rounded-sm px-1.5 py-0.5">Esc</kbd>
                                {" Close"}
                            </span>
                        </div>
                    ) : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

/** App-level workbench commands for the command palette. */
function getAppCommands(): EditorAction[] {
    const commands: EditorAction[] = [
        {
            id: "app.file.goToFile",
            label: "Go to File...",
            shortcut: shortcut("Go to File"),
            palette: { mode: "files" },
            run: () => {},
        },
        {
            id: "app.file.recentFiles",
            label: "Recent Files",
            shortcut: shortcut("Recent Files"),
            palette: { mode: "files", placeholder: "Recent files…" },
            run: () => {},
        },
        {
            id: "app.view.togglePrimarySidebar",
            label: "View: Toggle Primary Sidebar",
            shortcut: "",
            run: () => toggleLayout("primary-sidebar"),
        },
        {
            id: "app.view.terminal",
            label: "View: Show Terminal",
            shortcut: shortcut("Terminal"),
            run: () => window.dispatchEvent(new CustomEvent("shape-terminal-shortcut", { detail: { action: "open" } })),
        },
        {
            id: "app.view.newTerminal",
            label: "Terminal: New Terminal",
            shortcut: shortcut("New Terminal"),
            run: () => {
                window.dispatchEvent(new CustomEvent("shape-layout-toggle", { detail: { id: "panel", value: true } }));
                window.dispatchEvent(new CustomEvent("shape-terminal-shortcut", { detail: { action: "new" } }));
            },
        },
        {
            id: "app.view.splitTerminal",
            label: "Terminal: Split Terminal",
            shortcut: "",
            run: () => {
                window.dispatchEvent(new CustomEvent("shape-layout-toggle", { detail: { id: "panel", value: true } }));
                window.dispatchEvent(new CustomEvent("shape-terminal-shortcut", { detail: { action: "split" } }));
            },
        },
        {
            id: "app.developer.toggleDevTools",
            label: "Developer: Toggle Developer Tools",
            shortcut: "",
            run: () => {
                void import("@/lib/settings").then(({ getSettings, updateSettingSection }) => {
                    const enabled = getSettings().developer?.enableDevTools === true;
                    if (!enabled) {
                        updateSettingSection("developer", { enableDevTools: true });
                    }
                    void import("@/lib/window/tauri-window").then(({ toggleDevTools }) => {
                        void toggleDevTools();
                    });
                });
            },
        },
        {
            id: "app.view.chatHistory",
            label: "Chat: Show History",
            shortcut: "",
            palette: { mode: "chats" },
            run: () => {},
        },
        {
            id: "app.editor.wordWrap",
            label: "Editor: Toggle Word Wrap",
            shortcut: "Alt+Z",
            run: () =>
                window.dispatchEvent(
                    new CustomEvent("shape-editor-action", { detail: { action: "toggleWordWrap" } })
                ),
        },
        {
            id: "app.editor.selectAll",
            label: "Select All",
            shortcut: "Ctrl+A",
            run: () =>
                window.dispatchEvent(
                    new CustomEvent("shape-editor-action", { detail: { action: "selectAll" } })
                ),
        },
        {
            id: "app.file.openFolder",
            label: "File: Open Folder",
            shortcut: shortcut("Open Folder"),
            run: () => window.dispatchEvent(new Event("shape-open-project-pick")),
        },
        {
            id: "app.file.newProject",
            label: "File: New Project…",
            shortcut: "",
            run: () =>
                window.dispatchEvent(
                    new CustomEvent("shape-new-project", { detail: { step: "sources" } }),
                ),
        },
        {
            id: "app.file.save",
            label: "File: Save",
            shortcut: shortcut("Save"),
            run: () => window.dispatchEvent(new Event("save-request")),
        },
        {
            id: "app.file.saveAll",
            label: "File: Save All",
            shortcut: shortcut("Save All"),
            run: () => window.dispatchEvent(new Event("save-all-request")),
        },
        {
            id: "app.file.closeFolder",
            label: "File: Close Folder",
            shortcut: shortcut("Close Folder"),
            run: () => {
                void import("@/lib/workspace/last-project").then(({ saveLastProject }) => saveLastProject(null));
                void import("@/lib/backend").then(({ commands }) => commands.setProjectPath(null));
            },
        },
        ...PROJECT_PRESETS.map((preset) => ({
            id: `app.file.scaffold.${preset.id}`,
            label: `File: Create ${preset.label} Project`,
            shortcut: "",
            section: "New Project",
            iconNode: (
                <FrameworkMark
                    slug={preset.icon.slug}
                    color={preset.icon.color}
                    invert={preset.icon.invert}
                    size={16}
                />
            ),
            run: () =>
                window.dispatchEvent(
                    new CustomEvent("shape-scaffold-project", { detail: { kind: preset.id } }),
                ),
        })),
    ];
    return commands;
}
