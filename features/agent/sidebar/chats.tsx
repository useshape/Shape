"use client";

import { Checkmark } from "@/components/ui/checkmark";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
    Copy,
    Filter,
    FolderOpen,
    GitBranch,
    Inbox,
    Layers,
    Mail,
    MoreHorizontal,
    Pencil,
    Pin,
    Search,
    Trash,
} from "@coolicons/react";
import type { IconComponent } from "@coolicons/react";

import {
    Fragment,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactNode,
} from "react";
import { commands, useProjectState } from "@/lib/backend";
import type { Conversation } from "@/lib/backend/types";
import { RevealName } from "@/components/ui/reveal-name";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { notify } from "@/features/notifications";
import { useChatActivity, useIsChatGenerating } from "@/features/chat/lib/generating-chats";
import { activityState, AgentSnake } from "@/components/ui/agent-snake";
import { useStatusTranslation } from "@/lib/i18n/use-translation";
import { isThreadTabId, NEW_CHAT_TAB_ID } from "@/features/chat/ui/shell/tabs";
import {
    clearChatUnread,
    createCollection,
    getCollections,
    getCollectionsServer,
    getPinnedChatIds,
    getPinnedChatIdsServer,
    getUnreadChatIds,
    getUnreadChatIdsServer,
    isChatPinned,
    markChatUnread,
    setChatPinned,
    subscribeCollections,
    subscribePinnedChats,
    updateCollection,
    CHAT_COLOR_HEX,
    type ChatColor,
    subscribeUnreadChats,
} from "@/lib/sidebar/chat-list-meta";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import {
    applySubagentEvent,
    getSubagents,
    hydrateSubagentsFromConversations,
    resetSubagentsForParent,
    subagentDisplayTitle,
    type SubagentCard,
} from "@/features/agent/subagents/store";
import { listen } from "@tauri-apps/api/event";
import { ScrollArea } from "@/components/ui/scroll";
import { getChatCrumb } from "@/features/chat/lib/chat-crumb";
import { isMockChatId, mockChatIsUnread, mockConversation, mockConversations, useMockChats } from "@/lib/dev/mock-chats";
type ChatSort = "recent" | "oldest" | "name-asc" | "name-desc";
type ChatFilter = "all" | "unread";

const SORT_KEY = "shape-sidebar-chat-sort";
const emptyChats: Conversation[] = [];
let sidebarNamesReady = false;
const FILTER_OPTIONS: { value: ChatFilter; label: string }[] = [
    { value: "all", label: "All sessions" },
    { value: "unread", label: "Unread" },
];

const SORT_OPTIONS: { value: ChatSort; label: string }[] = [
    { value: "recent", label: "Recent" },
    { value: "oldest", label: "Oldest" },
    { value: "name-asc", label: "Name A–Z" },
    { value: "name-desc", label: "Name Z–A" },
];

function loadSort(): ChatSort {
    try {
        const value = window.localStorage.getItem(SORT_KEY);
        if (value === "recent" || value === "oldest" || value === "name-asc" || value === "name-desc") {
            return value;
        }
    } catch {
        /* ignore */
    }
    return "recent";
}

function HeaderIconBtn({
    label,
    onClick,
    active,
    children,
}: {
    label: string;
    onClick?: () => void;
    active?: boolean;
    children: ReactNode;
}) {
    return (
        <Tooltip content={label} side="bottom" delayDuration={80}>
            <button
                type="button"
                aria-label={label}
                aria-pressed={active}
                onClick={onClick}
                className={cn(
                    "flex size-7 items-center justify-center rounded-md text-text-muted",
                    "transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)]",
                    "hover:bg-panel-hover hover:text-text-primary",
                    active && "bg-panel-hover text-text-primary",
                )}
            >
                {children}
            </button>
        </Tooltip>
    );
}

export function ThreadReplies({
    cards,
    color,
    onOpen,
}: {
    cards: SubagentCard[];
    color: ChatColor | null;
    onOpen: (id: string) => void;
}) {
    return (
        <div className="relative z-0">
            {cards.map((card) => (
                <button
                    key={`s-${card.id}`}
                    type="button"
                    onClick={() => onOpen(card.id)}
                    className={cn(
                        "flex h-10 w-full items-center rounded-md px-2 text-left text-sm text-text-muted",
                        color
                            ? "hover:bg-[color-mix(in_oklch,var(--chat-tint)_16%,transparent)] hover:text-text-secondary"
                            : "hover:bg-panel-hover hover:text-text-secondary",
                    )}
                >
                    <span className="block min-w-0 flex-1 truncate">
                        <RevealName text={subagentDisplayTitle(card)} appear={sidebarNamesReady} />
                    </span>
                </button>
            ))}
        </div>
    );
}

function ChatRow({
    id,
    title,
    path,
    active,
    unread,
    when,
    color,
    edge = "none",
    selecting = false,
    selected = false,
    fresh = false,
    onToggleSelect,
}: {
    id: string;
    title: string;
    path: string;
    active: boolean;
    unread: boolean;
    when?: string;
    color: ChatColor | null;
    /** Where this row sits inside a collection stack. */
    edge?: "none" | "only" | "first" | "mid" | "last";
    selecting?: boolean;
    selected?: boolean;
    fresh?: boolean;
    onToggleSelect?: () => void;
}) {
    const generating = useIsChatGenerating(id);
    const activity = useChatActivity(id);
    const translatedActivity = useStatusTranslation(activity.text);
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(title);
    const inputRef = useRef<HTMLInputElement>(null);
    const rowRef = useRef<HTMLButtonElement>(null);
    const renamePending = useRef(false);
    const mutating = useRef(false);
    const [busy, setBusy] = useState(false);
    const collections = useSyncExternalStore(subscribeCollections, getCollections, getCollectionsServer);

    useEffect(() => {
        if (!renaming) setDraft(title);
    }, [title, renaming]);

    useEffect(() => {
        if (!renaming) return;
        inputRef.current?.focus();
        inputRef.current?.select();
    }, [renaming]);

    const openChat = () => {
        clearChatUnread(id);
        window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id, projectPath: path } }));
    };

    const commitRename = (restoreFocus = false) => {
        if (!renamePending.current) return;
        renamePending.current = false;
        const next = draft.trim();
        setRenaming(false);
        if (restoreFocus) requestAnimationFrame(() => rowRef.current?.focus());
        if (!next || next === title || isMockChatId(id)) {
            setDraft(title);
            return;
        }
        window.dispatchEvent(
            new CustomEvent("shape-chat-rename", { detail: { id, title: next } }),
        );
    };

    const mutate = async (action: () => Promise<void>, error: string) => {
        if (isMockChatId(id) || mutating.current) return;
        mutating.current = true;
        setBusy(true);
        try {
            await action();
        } catch {
            notify.error(error, "Try again.");
        } finally {
            mutating.current = false;
            setBusy(false);
        }
    };

    const remove = () => {
        void mutate(async () => {
            try {
                await commands.stopChatMessage(id);
            } catch {
                /* already idle */
            }
            await commands.deleteConversation(id);
            window.dispatchEvent(new CustomEvent("shape-chat-close-tab", { detail: { id } }));
            window.dispatchEvent(new Event("shape-chats-changed"));
        }, "Couldn't delete chat");
    };

    const archive = () => {
        void mutate(async () => {
            await commands.setConversationArchived(id, true);
            window.dispatchEvent(new CustomEvent("shape-chat-close-tab", { detail: { id } }));
            window.dispatchEvent(new Event("shape-chats-changed"));
        }, "Couldn't archive chat");
    };

    const startRename = () => {
        renamePending.current = true;
        setDraft(title);
        setRenaming(true);
    };

    const pinned = isChatPinned(id);
    const copyTranscript = async () => {
        try {
            const conversation = mockConversation(id, path || "") ?? await commands.getConversation(id, path || null);
            const text = conversation.history
                .filter((message) => !message.hidden && (message.role === "user" || message.role === "assistant"))
                .flatMap((message) => {
                    const content = message.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
                    if (!content) return [];
                    return [`${message.role === "user" ? "You" : "Shape"}: ${content}`];
                })
                .join("\n\n");
            if (!text) {
                notify.info("This chat has no transcript yet");
                return;
            }
            await navigator.clipboard.writeText(text);
            notify.success("Transcript copied");
        } catch {
            notify.error("Couldn't copy transcript");
        }
    };
    const forkChat = () => {
        void mutate(async () => {
            const origin = getChatCrumb().id;
            const forked = await commands.forkConversation(undefined, id);
            if (getChatCrumb().id === origin) {
                window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id: forked.id, projectPath: path } }));
            }
            window.dispatchEvent(new Event("shape-chats-changed"));
        }, "Couldn't fork chat");
    };
    const moveToSection = (collectionId?: string) => {
        if (isMockChatId(id)) return;
        if (collectionId) {
            const target = getCollections().find((item) => item.id === collectionId);
            if (target) updateCollection(target.id, { chatIds: [...target.chatIds, id] });
        } else {
            createCollection({ name: "Section", icon: "bookmark", color: "blue", chatIds: [id] });
        }
        window.dispatchEvent(new CustomEvent("shape-chat-refresh"));
    };

    const actions: { key: string; label: string; icon: IconComponent; run: () => void; danger?: boolean; sep?: boolean; disabled?: boolean }[] = [
        { key: "pin", label: pinned ? "Unpin" : "Pin", icon: Pin, run: () => setChatPinned(id, !pinned) },
        { key: "rename", label: "Rename", icon: Pencil, run: startRename, disabled: isMockChatId(id) },
        { key: "copy", label: "Copy Transcript", icon: Copy, run: () => void copyTranscript() },
        { key: "unread", label: "Mark as unread", icon: Mail, sep: true, run: () => markChatUnread(id) },
        ...collections.map((collection) => ({
            key: `section-${collection.id}`,
            label: `Move to ${collection.name}`,
            icon: Layers,
            run: () => moveToSection(collection.id),
        })),
        { key: "section", label: collections.length ? "New section" : "Move to section", icon: Layers, run: () => moveToSection() },
        { key: "fork", label: "Fork", icon: GitBranch, run: forkChat, disabled: busy || generating || isMockChatId(id) },
        ...(path
            ? [{ key: "reveal", label: "Reveal Folder", icon: FolderOpen, run: () => void commands.revealPath(path).catch(() => {}) }]
            : []),
        { key: "archive", label: "Archive", icon: Inbox, sep: true, run: archive, disabled: busy || isMockChatId(id) },
        { key: "delete", label: "Delete", icon: Trash, danger: true, run: remove, disabled: busy || isMockChatId(id) },
    ];

    const menuItems = (
        Item: (props: { onSelect?: () => void; disabled?: boolean; className?: string; children?: ReactNode }) => ReactNode,
        Separator: () => ReactNode,
        withIcons = true,
    ) =>
        actions.map((action) => (
            <Fragment key={action.key}>
                {action.sep ? Separator() : null}
                <Item onSelect={action.run} disabled={action.disabled} className={action.danger ? "text-error" : undefined}>
                    {withIcons ? <Icon icon={action.icon} /> : null}
                    {action.label}
                </Item>
            </Fragment>
        ));

    return (
        <div
            className={cn(
                "flex flex-col overflow-visible",
                color && "bg-[color-mix(in_oklch,var(--chat-tint)_22%,transparent)] text-text-primary",
                color && active && "bg-[color-mix(in_oklch,var(--chat-tint)_30%,transparent)]",
            )}
            style={color ? { ["--chat-tint" as string]: CHAT_COLOR_HEX[color] } : undefined}
        >
            <ContextMenu>
                <ContextMenuTrigger asChild>
                    <div
                        className={cn(
                            "group/chat relative z-10 flex h-10 w-full items-center gap-1 rounded-md pr-2 text-sm",
                            "transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)]",
                            !color && (active ? "bg-panel-hover text-text-primary" : "text-text-primary hover:bg-panel-hover"),
                            color && "bg-[color-mix(in_oklch,var(--chat-tint)_22%,var(--sidebar))] text-text-primary hover:bg-[color-mix(in_oklch,var(--chat-tint)_30%,var(--sidebar))]",
                        )}
                    >
                        {renaming ? (
                            <input
                                ref={inputRef}
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                aria-label="Chat name"
                                onBlur={() => commitRename()}
                                onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        commitRename(true);
                                    }
                                    if (e.key === "Escape") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        renamePending.current = false;
                                        setDraft(title);
                                        setRenaming(false);
                                        requestAnimationFrame(() => rowRef.current?.focus());
                                    }
                                }}
                                className="w-full rounded bg-transparent px-0 text-sm text-text-primary outline-none ring-1 ring-border focus:ring-border-focus"
                                onClick={(e) => e.stopPropagation()}
                            />
                        ) : (
                            <>
                                {selecting ? (
                                    <Checkmark
                                        checked={selected}
                                        aria-label={`Select ${title}`}
                                        onCheckedChange={() => onToggleSelect?.()}
                                        className="ml-2"
                                    />
                                ) : null}
                                <button
                                    ref={rowRef}
                                    type="button"
                                    aria-label={generating ? `${title} — ${translatedActivity}` : title}
                                    aria-current={active || undefined}
                                    onClick={(event) => {
                                        if (event.ctrlKey || event.metaKey) {
                                            onToggleSelect?.();
                                            return;
                                        }
                                        openChat();
                                    }}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                >
                                    {!selecting && generating ? <span className="group/activity ml-2 inline-flex min-w-0 shrink-0 items-center gap-1 text-text-muted">
                                        <AgentSnake state={activityState(`${activity.label} ${activity.text}`)} />
                                        <span className="grid grid-cols-[0fr] transition-[grid-template-columns] duration-150 group-hover/activity:grid-cols-[1fr] group-focus-within/chat:grid-cols-[1fr] motion-reduce:transition-none">
                                            <span className="min-w-0 overflow-hidden"><span className="block max-w-32 truncate whitespace-nowrap text-xs">{translatedActivity}</span></span>
                                        </span>
                                    </span> : selecting ? null : <span aria-hidden />}
                                    <span className={cn("block min-w-0 flex-1 truncate text-sm text-text-primary", unread ? "font-medium" : "font-normal")}>
                                        <RevealName text={title} appear={fresh} />
                                    </span>
                                </button>
                                <span className="flex shrink-0 items-center gap-1">
                                    {when ? (
                                        <span className="shrink-0 text-xs tabular-nums text-text-muted">{when}</span>
                                    ) : null}
                                </span>
                                <span className="flex shrink-0 items-center">
                                    <span className="grid grid-cols-[0fr] overflow-hidden transition-[grid-template-columns] duration-150 ease-[var(--ease-out)] group-hover/chat:grid-cols-[1fr] group-focus-within/chat:grid-cols-[1fr] group-has-[[data-state=open]]/chat:grid-cols-[1fr]">
                                    <span className="flex min-w-0 overflow-hidden">
                                    <DropdownMenu modal={false}>
                                        <Tooltip content="Chat actions" side="bottom">
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                type="button"
                                                aria-label="Chat actions"
                                                className="flex size-6 items-center justify-center rounded-md text-text-muted hover:bg-panel-active hover:text-text-primary"
                                            >
                                                <MoreHorizontal size={14} />
                                            </button>
                                        </DropdownMenuTrigger>
                                        </Tooltip>
                                        <DropdownMenuContent side="bottom" align="end" sideOffset={6} className="min-w-48">
                                            {menuItems(
                                                (props) => <DropdownMenuItem {...props} />,
                                                () => <DropdownMenuSeparator />,
                                            )}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                    </span>
                                    </span>
                                </span>
                            </>
                        )}
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="min-w-48">
                    {menuItems(
                        (props) => <ContextMenuItem {...props} />,
                        () => <ContextMenuSeparator />,
                        false,
                    )}
                </ContextMenuContent>
            </ContextMenu>
        </div>
    );
}

function chatAge(timestamp: number | undefined): { bucket: string; label: string } {
    const ms = !timestamp ? Date.now() : timestamp < 1e12 ? timestamp * 1000 : timestamp;
    const hours = Math.max(0, (Date.now() - ms) / 36e5);
    const days = hours / 24;
    if (hours < 24) return { bucket: "Today", label: `${Math.max(1, Math.round(hours))}h` };
    if (days < 2) return { bucket: "Yesterday", label: "1d" };
    if (days < 7) return { bucket: "Last 7 Days", label: `${Math.round(days)}d` };
    if (days < 30) return { bucket: "Last 30 Days", label: `${Math.round(days)}d` };
    return { bucket: "Older", label: `${Math.max(1, Math.round(days / 30))}mo` };
}

function SessionRow({
    chat,
    projectPath,
    activeId,
    unread,
    when,
    color,
    edge = "none",
    selecting,
    selected,
    fresh = false,
    onToggleSelect,
}: {
    chat: Conversation;
    projectPath: string;
    activeId: string | null;
    unread: boolean;
    when: string;
    color: ChatColor | null;
    edge?: "none" | "only" | "first" | "mid" | "last";
    selecting: boolean;
    selected: boolean;
    fresh?: boolean;
    onToggleSelect: () => void;
}) {
    return (
        <ChatRow
            id={chat.id}
            title={chat.title?.trim() || "Untitled"}
            path={chat.project_path || projectPath}
            active={chat.id === activeId}
            unread={unread}
            when={when}
            color={color}
            edge={edge}
            selecting={selecting}
            selected={selected}
            fresh={fresh}
            onToggleSelect={onToggleSelect}
        />
    );
}

export function ChatList({
    onNewChat,
}: {
    onNewChat: () => void;
    /** @deprecated unified Sessions list — ignored */
    listKind?: "chat";
}) {
    const { project_path } = useProjectState();
    const mockOn = useMockChats();
    const [chatList, setChatList] = useState<{ path: string; chats: Conversation[]; failed: boolean } | null>(null);
    const [retry, setRetry] = useState(0);
    const currentList = chatList?.path === project_path ? chatList : null;
    const chats = currentList?.chats ?? emptyChats;
    const seenChatIds = useRef<Set<string> | null>(null);
    const freshChatIds = useRef(new Set<string>());
    if (seenChatIds.current) {
        for (const chat of chats) {
            if (!seenChatIds.current.has(chat.id)) freshChatIds.current.add(chat.id);
        }
    }
    const [sort, setSort] = useState<ChatSort>("recent");
    const [filter, setFilter] = useState<ChatFilter>("all");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [activeId, setActiveId] = useState(() => getChatCrumb().id);

    const unreadIds = useSyncExternalStore(
        subscribeUnreadChats,
        getUnreadChatIds,
        getUnreadChatIdsServer,
    );
    const pinnedIds = useSyncExternalStore(
        subscribePinnedChats,
        getPinnedChatIds,
        getPinnedChatIdsServer,
    );
    const collections = useSyncExternalStore(subscribeCollections, getCollections, getCollectionsServer);
    useEffect(() => {
        setSort(loadSort());
        sidebarNamesReady = true;
    }, []);

    useEffect(() => {
        seenChatIds.current = new Set(chats.map((chat) => chat.id));
    }, [chats]);

    useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | undefined;
        void listen("agent-subagent", (event) => {
            applySubagentEvent((event.payload ?? {}) as Parameters<typeof applySubagentEvent>[0]);
        }).then((fn) => {
            if (disposed) fn();
            else unlisten = fn;
        }).catch(() => {});
        return () => {
            disposed = true;
            unlisten?.();
        };
    }, []);

    const persistSort = useCallback((next: ChatSort) => {
        setSort(next);
        try {
            window.localStorage.setItem(SORT_KEY, next);
        } catch {
            /* ignore */
        }
    }, []);

    useEffect(() => {
        if (!mockOn) {
            const parents = new Set(
                getSubagents()
                    .map((card) => card.parentId)
                    .filter((id): id is string => !!id && isMockChatId(id)),
            );
            for (const id of parents) resetSubagentsForParent(id);
            return;
        }
        hydrateSubagentsFromConversations(mockConversations(project_path || ""));
    }, [mockOn, project_path]);

    useEffect(() => {
        if (!project_path || mockOn) return;
        let request = 0;
        const loadChats = async () => {
            const attempt = ++request;
            try {
                const chats = await commands.getConversations(project_path);
                if (attempt !== request) return;
                hydrateSubagentsFromConversations(chats);
                setChatList({ path: project_path, chats, failed: false });
            } catch {
                if (attempt !== request) return;
                setChatList((previous) => ({
                    path: project_path,
                    chats: previous?.path === project_path ? previous.chats : emptyChats,
                    failed: true,
                }));
            }
        };
        void loadChats();
        const onRefresh = () => void loadChats();
        window.addEventListener("shape-chat-refresh", onRefresh);
        window.addEventListener("shape-chats-changed", onRefresh);
        return () => {
            request++;
            window.removeEventListener("shape-chat-refresh", onRefresh);
            window.removeEventListener("shape-chats-changed", onRefresh);
        };
    }, [project_path, mockOn, retry]);

    useEffect(() => {
        const onActive = (e: Event) => {
            const id = (e as CustomEvent<{ id?: string }>).detail?.id;
            const next = id && id !== NEW_CHAT_TAB_ID ? id : null;
            setActiveId(next);
            if (next) clearChatUnread(next);
        };
        window.addEventListener("shape-chat-active", onActive as EventListener);
        return () => window.removeEventListener("shape-chat-active", onActive as EventListener);
    }, []);

    useEffect(() => {
        const onGenerating = (e: Event) => {
            const detail = (e as CustomEvent<{ id?: string; generating?: boolean }>).detail;
            const id = detail?.id;
            if (!id || detail?.generating) return;
            if (id !== activeId) markChatUnread(id);
        };
        window.addEventListener("shape-chat-generating", onGenerating as EventListener);
        return () => window.removeEventListener("shape-chat-generating", onGenerating as EventListener);
    }, [activeId]);

    const source = mockOn ? mockConversations(project_path || "") : chats;

    const visible = useMemo(() => {
        const live = source.filter((c) => !c.archived && c.kind !== "thread" && !isThreadTabId(c.id));
        const sorted = [...live];
        sorted.sort((a, b) => {
            if (sort === "name-asc") {
                return (a.title || "").localeCompare(b.title || "", undefined, {
                    sensitivity: "base",
                });
            }
            if (sort === "name-desc") {
                return (b.title || "").localeCompare(a.title || "", undefined, {
                    sensitivity: "base",
                });
            }
            const delta = (a.timestamp || 0) - (b.timestamp || 0);
            return sort === "oldest" ? delta : -delta;
        });
        return sorted;
    }, [source, sort]);

    const filtered = useMemo(() => {
        if (filter === "unread") return visible.filter((c) => mockOn ? mockChatIsUnread(c.id) : unreadIds.has(c.id));
        return visible;
    }, [visible, filter, unreadIds, mockOn]);

    const selected = new Set(selectedIds);
    const toggleSelect = (id: string) => {
        setSelectedIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
    };

    const rowProps = (chat: Conversation) => ({
        chat,
        projectPath: project_path || "",
        activeId,
        unread: mockOn ? mockChatIsUnread(chat.id) : unreadIds.has(chat.id),
        when: chatAge(chat.timestamp).label,
        color: null as ChatColor | null,
        edge: "none" as const,
        selecting: selectedIds.length > 0,
        selected: selected.has(chat.id),
        fresh: mockOn ? false : freshChatIds.current.has(chat.id),
        onToggleSelect: () => toggleSelect(chat.id),
    });

    const openCommandPalette = () => {
        window.dispatchEvent(
            new CustomEvent("shape-command-palette", {
                detail: { placeholder: "Search…" },
            }),
        );
    };

    const sections = useMemo(() => {
        const claimed = new Set<string>();
        const pinned = filtered.filter((chat) => pinnedIds.has(chat.id));
        for (const chat of pinned) claimed.add(chat.id);
        const grouped = [];
        for (const collection of collections) {
            const chats = filtered.filter((chat) => collection.chatIds.includes(chat.id) && !claimed.has(chat.id));
            if (!chats.length) continue;
            grouped.push({ id: collection.id, name: collection.name, chats });
            for (const chat of chats) claimed.add(chat.id);
        }
        const order = ["Today", "Yesterday", "Last 7 Days", "Last 30 Days", "Older"];
        const groups = new Map<string, typeof filtered>();
        for (const chat of filtered) {
            if (claimed.has(chat.id)) continue;
            const bucket = chatAge(chat.timestamp).bucket;
            const list = groups.get(bucket) ?? [];
            list.push(chat);
            groups.set(bucket, list);
        }
        const dated = (sort === "oldest" ? [...order].reverse() : order)
            .filter((name) => groups.has(name)).map((name) => ({ id: name, name, chats: groups.get(name)! }));
        const others = filtered.filter((chat) => !claimed.has(chat.id));
        return [
            ...(pinned.length ? [{ id: "pinned", name: "Pinned", chats: pinned }] : []),
            ...grouped,
            ...(sort.startsWith("name-") ? others.length ? [{ id: "sessions", name: "Sessions", chats: others }] : [] : dated),
        ];
    }, [filtered, pinnedIds, collections, sort]);

    const listTools = (
        <div className="flex items-center">
            <HeaderIconBtn label="Search" onClick={openCommandPalette}>
                <Search size={16} />
            </HeaderIconBtn>
            <DropdownMenu modal={false}>
                <Tooltip content="Filter chats" side="bottom" delayDuration={80}>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label="Filter chats"
                            className={cn("flex size-7 items-center justify-center rounded-md text-text-muted transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)] hover:bg-panel-hover hover:text-text-primary data-[state=open]:bg-panel-hover data-[state=open]:text-text-primary", filter !== "all" && "text-text-primary")}
                        >
                            <Filter size={16} />
                        </button>
                    </DropdownMenuTrigger>
                </Tooltip>
                <DropdownMenuContent align="end" className="min-w-40">
                    <DropdownMenuLabel>Show</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                        value={filter}
                        onValueChange={(value) => setFilter(value as ChatFilter)}
                    >
                        {FILTER_OPTIONS.map((opt) => (
                            <DropdownMenuRadioItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Sort</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                        value={sort}
                        onValueChange={(value) => persistSort(value as ChatSort)}
                    >
                        {SORT_OPTIONS.map((opt) => (
                            <DropdownMenuRadioItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );

    return (
        <div className="group/sessions relative flex min-h-0 flex-1 flex-col">
            <ScrollArea fadeFrom="from-sidebar" className="min-h-0 flex-1 px-1.5 pb-2 pt-1">
                {!project_path && !mockOn ? (
                    <button
                        type="button"
                        onClick={() => window.dispatchEvent(new Event("shape-new-project"))}
                        className="mt-1 flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-muted hover:bg-panel-hover hover:text-text-secondary"
                    >
                        <FolderOpen size={16} />
                        New project
                    </button>
                ) : (
                    <div className="relative flex flex-col">
                        {!mockOn && currentList?.failed ? (
                            <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-text-muted">
                                <span role="status">Couldn't load chats.</span>
                                <Button type="button" variant="ghost" size="sm" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
                            </div>
                        ) : null}
                        {filtered.length === 0 ? (
                            <>
                                <div className="flex items-center justify-between px-2 pb-1 pt-2">
                                    <span className="text-xs text-text-muted">{filter === "unread" ? "Unread" : "Sessions"}</span>
                                    {listTools}
                                </div>
                                {(!mockOn && !currentList) ? (
                                    <p className="px-2 py-2 text-sm text-text-muted" role="status">Loading chats…</p>
                                ) : currentList?.failed && !mockOn ? null : filter === "unread" ? (
                                    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-text-muted">
                                        <span role="status">No unread chats.</span>
                                        <Button type="button" variant="ghost" size="sm" onClick={() => setFilter("all")}>Show all</Button>
                                    </div>
                                ) : <button
                                    type="button"
                                    onClick={onNewChat}
                                    className={cn(
                                        "mt-1 flex h-10 w-full items-center rounded-md px-2.5 text-left text-sm text-text-primary",
                                        activeId ? "hover:bg-panel-hover" : "bg-panel-hover",
                                    )}
                                >
                                    New chat
                                </button>}
                            </>
                        ) : (
                            sections.map((section, index) => (
                                <div key={section.id} className="mb-2">
                                    <div className="flex items-center justify-between px-2 pb-1 pt-2">
                                        <span className="text-xs text-text-muted">{section.name}</span>
                                        {index === 0 ? listTools : null}
                                    </div>
                                    {section.chats.map((chat) => (
                                        <SessionRow key={chat.id} {...rowProps(chat)} />
                                    ))}
                                </div>
                            ))
                        )}
                    </div>
                )}
            </ScrollArea>
        </div>
    );
}
