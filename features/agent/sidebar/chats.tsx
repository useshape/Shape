"use client";

import { Checkmark } from "@/components/ui/checkmark";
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
    Share,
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
import { useIsChatGenerating } from "@/features/chat/lib/generating-chats";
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
    closeSubagent,
    getSubagents,
    hydrateSubagentsFromConversations,
    resetSubagentsForParent,
    subagentDisplayTitle,
    type SubagentCard,
} from "@/features/agent/subagents/store";
import { listen } from "@tauri-apps/api/event";
import { ScrollArea } from "@/components/ui/scroll";
import { isMockChatId, mockChatIsUnread, mockConversations, useMockChats } from "@/lib/dev/mock-chats";
type ChatSort = "recent" | "oldest" | "name-asc" | "name-desc";
type ChatFilter = "all" | "unread";

const SORT_KEY = "shape-sidebar-chat-sort";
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
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(title);
    const inputRef = useRef<HTMLInputElement>(null);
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
        closeSubagent();
        clearChatUnread(id);
        window.dispatchEvent(new CustomEvent("shape-chat-active", { detail: { id } }));
        window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id } }));
    };

    const commitRename = () => {
        const next = draft.trim();
        setRenaming(false);
        if (!next || next === title || isMockChatId(id)) {
            setDraft(title);
            return;
        }
        window.dispatchEvent(
            new CustomEvent("shape-chat-rename", { detail: { id, title: next } }),
        );
        window.dispatchEvent(new CustomEvent("shape-chat-refresh"));
    };

    const remove = () => {
        if (isMockChatId(id)) return;
        void (async () => {
            try {
                await commands.stopChatMessage(id);
            } catch {
                /* already idle */
            }
            try {
                await commands.deleteConversation(id);
            } catch {
                /* the row stays if the file could not be updated */
                return;
            }
            window.dispatchEvent(new CustomEvent("shape-chat-close-tab", { detail: { id } }));
            window.dispatchEvent(new CustomEvent("shape-chat-refresh"));
        })();
    };

    const archive = () => {
        if (isMockChatId(id)) return;
        void commands
            .setConversationArchived(id, true)
            .then(() => window.dispatchEvent(new CustomEvent("shape-chat-refresh")))
            .catch(() => {});
        window.dispatchEvent(new CustomEvent("shape-chat-close-tab", { detail: { id } }));
    };

    const startRename = () => {
        setDraft(title);
        setRenaming(true);
    };

    const pinned = isChatPinned(id);
    const copyTranscript = () => {
        void commands.getConversation(id, path || null).then((conversation) => {
            const text = conversation.history
                .filter((message) => message.role === "user" || message.role === "assistant")
                .map((message) => `${message.role === "user" ? "You" : "Shape"}: ${message.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}`)
                .filter((line) => line.length > 6)
                .join("\n\n");
            return navigator.clipboard.writeText(text || title);
        }).catch(() => navigator.clipboard.writeText(title));
    };
    const forkChat = () => {
        if (isMockChatId(id)) return;
        void (async () => {
            try {
                await commands.loadConversation(id, path || null);
                const history = await commands.getChatHistory();
                if (history.length === 0) return;
                const forked = await commands.forkConversation(history.length - 1);
                window.dispatchEvent(new CustomEvent("shape-chat-load", { detail: { id: forked.id } }));
                window.dispatchEvent(new CustomEvent("shape-chat-refresh"));
            } catch {
                /* fork needs the chat loaded */
            }
        })();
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

    const actions: { key: string; label: string; icon: IconComponent; run: () => void; danger?: boolean; sep?: boolean }[] = [
        { key: "pin", label: pinned ? "Unpin" : "Pin", icon: Pin, run: () => setChatPinned(id, !pinned) },
        { key: "rename", label: "Rename", icon: Pencil, run: startRename },
        { key: "share", label: "Share", icon: Share, run: copyTranscript },
        { key: "copy", label: "Copy", icon: Copy, run: copyTranscript },
        { key: "unread", label: "Mark as unread", icon: Mail, sep: true, run: () => markChatUnread(id) },
        ...collections.map((collection) => ({
            key: `section-${collection.id}`,
            label: `Move to ${collection.name}`,
            icon: Layers,
            run: () => moveToSection(collection.id),
        })),
        { key: "section", label: collections.length ? "New section" : "Move to section", icon: Layers, run: () => moveToSection() },
        { key: "fork", label: "Fork", icon: GitBranch, run: forkChat },
        ...(path
            ? [{ key: "reveal", label: "Reveal Folder", icon: FolderOpen, run: () => void commands.revealPath(path).catch(() => {}) }]
            : []),
        { key: "archive", label: "Archive", icon: Inbox, sep: true, run: archive },
        { key: "delete", label: "Delete", icon: Trash, danger: true, run: remove },
    ];

    const menuItems = (
        Item: (props: { onClick?: () => void; className?: string; children?: ReactNode }) => ReactNode,
        Separator: () => ReactNode,
        withIcons = true,
    ) =>
        actions.map((action) => (
            <Fragment key={action.key}>
                {action.sep ? Separator() : null}
                <Item onClick={action.run} className={action.danger ? "text-error" : undefined}>
                    {withIcons ? <action.icon size={16} /> : null}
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
                                onBlur={commitRename}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        commitRename();
                                    }
                                    if (e.key === "Escape") {
                                        e.preventDefault();
                                        setDraft(title);
                                        setRenaming(false);
                                    }
                                }}
                                className="w-full rounded bg-transparent px-0 text-sm text-text-primary outline-none ring-1 ring-border"
                                onClick={(e) => e.stopPropagation()}
                            />
                        ) : (
                            <>
                                <button
                                    type="button"
                                    onClick={(event) => {
                                        if (event.ctrlKey || event.metaKey) {
                                            onToggleSelect?.();
                                            return;
                                        }
                                        openChat();
                                    }}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                >
                                    <span
                                        className={cn(
                                            "grid shrink-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-[var(--ease-out)]",
                                            selecting ? "mr-1 grid-cols-[14px] opacity-100" : "grid-cols-[0px] opacity-0",
                                        )}
                                    >
                                        <span className="overflow-hidden">
                                            <Checkmark
                                                checked={selected}
                                                onCheckedChange={() => onToggleSelect?.()}
                                            />
                                        </span>
                                    </span>
                                    <span className={cn("block min-w-0 flex-1 truncate text-sm text-text-primary", unread ? "font-medium" : "font-normal")}>
                                        <RevealName text={title} appear={fresh} />
                                    </span>
                                </button>
                                <span className="flex shrink-0 items-center gap-1">
                                    {generating ? (
                                        <span className="imsg-typing imsg-typing-sm text-text-muted" aria-hidden>
                                            <span />
                                            <span />
                                            <span />
                                        </span>
                                    ) : null}
                                    {when ? (
                                        <span className="shrink-0 text-xs tabular-nums text-text-muted">{when}</span>
                                    ) : null}
                                </span>
                                <span className="flex shrink-0 items-center">
                                    <span className="grid grid-cols-[0fr] overflow-hidden transition-[grid-template-columns] duration-150 ease-[var(--ease-out)] group-hover/chat:grid-cols-[1fr] group-has-[[data-state=open]]/chat:grid-cols-[1fr]">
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
    const [chats, setChats] = useState<Conversation[]>([]);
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
    const [activeId, setActiveId] = useState<string | null>(null);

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
        let unlisten: (() => void) | undefined;
        void listen("agent-subagent", (event) => {
            applySubagentEvent((event.payload ?? {}) as Parameters<typeof applySubagentEvent>[0]);
        }).then((fn) => {
            unlisten = fn;
        });
        return () => unlisten?.();
    }, []);

    const persistSort = useCallback((next: ChatSort) => {
        setSort(next);
        try {
            window.localStorage.setItem(SORT_KEY, next);
        } catch {
            /* ignore */
        }
    }, []);

    const loadChats = useCallback(async () => {
        if (!project_path) return;
        const requested = project_path;
        try {
            const next = await commands.getConversations(requested);
            if (requested !== project_path) return;
            hydrateSubagentsFromConversations(next);
            setChats(next);
        } catch {
            // A failed list is not an empty sidebar. Wiping it makes every
            // chat look gone, and the next click opens a blank thread.
        }
    }, [project_path]);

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
        void loadChats();
        const onRefresh = () => void loadChats();
        window.addEventListener("shape-chat-refresh", onRefresh);
        window.addEventListener("shape-chats-changed", onRefresh);
        return () => {
            window.removeEventListener("shape-chat-refresh", onRefresh);
            window.removeEventListener("shape-chats-changed", onRefresh);
        };
    }, [loadChats]);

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

    useEffect(() => {
        let cancelled = false;
        void commands
            .getCurrentConversationId()
            .then((id) => {
                if (!cancelled && id) setActiveId(id);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [project_path]);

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
        if (filter === "unread") return visible.filter((c) => unreadIds.has(c.id));
        return visible;
    }, [visible, filter, unreadIds]);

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
        const grouped = collections
            .map((collection) => ({
                name: collection.name,
                chats: filtered.filter((chat) => collection.chatIds.includes(chat.id) && !claimed.has(chat.id)),
            }))
            .filter((section) => section.chats.length > 0);
        for (const section of grouped) {
            for (const chat of section.chats) claimed.add(chat.id);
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
        const dated = order.filter((name) => groups.has(name)).map((name) => ({ name, chats: groups.get(name)! }));
        return [
            ...(pinned.length ? [{ name: "Pinned", chats: pinned }] : []),
            ...grouped,
            ...dated,
        ];
    }, [filtered, pinnedIds, collections]);

    const listTools = (
        <div className="flex items-center">
            <HeaderIconBtn label="Search" onClick={openCommandPalette}>
                <Search size={16} />
            </HeaderIconBtn>
            <DropdownMenu modal={false}>
                <Tooltip content="Filter" side="bottom" delayDuration={80}>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label="Filter"
                            className="flex size-7 items-center justify-center rounded-md text-text-muted transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)] hover:bg-panel-hover hover:text-text-primary data-[state=open]:bg-panel-hover data-[state=open]:text-text-primary"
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
                        {filtered.length === 0 ? (
                            <>
                                <div className="flex items-center justify-between px-2 pb-1 pt-2">
                                    <span className="text-xs text-text-muted">Today</span>
                                    {listTools}
                                </div>
                                <button
                                    type="button"
                                    onClick={onNewChat}
                                    className={cn(
                                        "mt-1 flex h-10 w-full items-center rounded-md px-2.5 text-left text-sm text-text-primary",
                                        activeId ? "hover:bg-panel-hover" : "bg-panel-hover",
                                    )}
                                >
                                    New chat
                                </button>
                            </>
                        ) : (
                            sections.map((section, index) => (
                                <div key={section.name} className="mb-2">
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
