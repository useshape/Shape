"use client";

import { ContextUsageButton } from "../composer/usage";
import { Filter, PanelBottom } from "@coolicons/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui/icon";
import { AGENT_CHROME_ACTIONS_SLOT, AGENT_TABS_SLOT, ChromeIconButton } from "@/features/agent/chrome";
import {
    getSubagents,
    openSubagent,
    subagentDisplayTitle,
    subscribeSubagents,
    upsertSubagent,
    type SubagentCard,
} from "@/features/agent/subagents/store";
import { cn } from "@/lib/utils";
import { RevealName } from "@/components/ui/reveal-name";
import { parseUserAttachments } from "../../lib/user-attachments";
import { AgentSnake, activityState } from "@/components/ui/agent-snake";
import { SearchInput } from "@/components/ui/search";
import { Tooltip } from "@/components/ui/tooltip";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";

function isGenericChatTitle(title: string | null | undefined): boolean {
    const value = (title || "").trim().toLowerCase();
    return !value || value === "new chat" || value === "chat";
}

function latestRename(messages: { content?: string }[] | undefined): string | null {
    if (!messages) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const match = messages[i]?.content?.match(/<rename_chat>([^<]+)<\/rename_chat>/i);
        const title = match?.[1]?.trim();
        if (title) return title;
    }
    return null;
}

function firstPromptTitle(messages: { role?: string; content?: string }[] | undefined): string | null {
    const user = messages?.find((m) => m.role === "user")?.content || "";
    const line = parseUserAttachments(user).text
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!line) return null;
    return line.length > 48 ? `${line.slice(0, 48).trimEnd()}…` : line;
}

export function resolveChatCrumbTitle(opts: {
    chatTitle: string;
    tabTitle?: string;
    convTitle?: string;
    messages?: { role?: string; content?: string }[];
}): string {
    const renamed = latestRename(opts.messages);
    const picks = [opts.chatTitle, renamed, opts.convTitle, opts.tabTitle, firstPromptTitle(opts.messages)];
    return picks.find((title) => !isGenericChatTitle(title))?.trim() || "New chat";
}

type SubagentFilter = { query: string; sort: "recent" | "updated" };
const defaultFilter: SubagentFilter = { query: "", sort: "recent" };

export function ChatTitlebar({
    title,
    conversationId,
    subagentId,
    onCloseSubagent,
    extractedSubagents = [],
    busy = false,
}: {
    title: string;
    conversationId: string | null;
    subagentId?: string;
    onCloseSubagent?: () => void;
    extractedSubagents?: SubagentCard[];
    busy?: boolean;
}) {
    const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
    const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
    const [terminalOpen, setTerminalOpen] = useState(false);
    const [filters, setFilters] = useState<Record<string, SubagentFilter>>({});
    const tabsRef = useRef<HTMLDivElement>(null);
    const filterButtonRef = useRef<HTMLButtonElement>(null);
    const lastPositions = useRef<{ parentId: string | null; positions: Map<string, number> } | null>(null);
    const cards = useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);
    const filter = (conversationId && filters[conversationId]) || defaultFilter;
    const updateFilter = (next: Partial<SubagentFilter>) => {
        if (conversationId) setFilters((all) => ({ ...all, [conversationId]: { ...filter, ...next } }));
    };
    const scoped = new Map<string, SubagentCard>();
    if (conversationId) {
        for (const card of extractedSubagents) {
            if (card.parentId === conversationId) scoped.set(card.id, card);
        }
        for (const card of cards) {
            if (card.parentId === conversationId) scoped.set(card.id, card);
            else scoped.delete(card.id);
        }
    }
    const needle = filter.query.trim().toLowerCase();
    const subagents = [...scoped.values()]
        .filter((card) => [subagentDisplayTitle(card), card.title, card.task, card.activity, card.model]
            .some((field) => field?.toLowerCase().includes(needle)))
        .sort((a, b) => (filter.sort === "updated"
            ? b.updatedAt - a.updatedAt
            : (b.finishedAt ?? b.startedAt ?? b.updatedAt) - (a.finishedAt ?? a.startedAt ?? a.updatedAt))
            || (b.finishedAt ?? 0) - (a.finishedAt ?? 0));

    useLayoutEffect(() => {
        const previous = lastPositions.current;
        const positions = new Map<string, number>();
        const animate = previous?.parentId === conversationId
            && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        for (const tab of tabsRef.current?.querySelectorAll<HTMLButtonElement>("[data-subagent-id]") ?? []) {
            const id = tab.dataset.subagentId!;
            const left = tab.offsetLeft;
            positions.set(id, left);
            const old = animate ? previous?.positions.get(id) : undefined;
            if (old !== undefined && old !== left && tab.animate) {
                tab.getAnimations?.().forEach((animation) => animation.cancel());
                tab.animate(
                    [{ transform: `translateX(${old - left}px)` }, { transform: "translateX(0)" }],
                    { duration: 220, easing: "ease-out" },
                );
            }
        }
        lastPositions.current = { parentId: conversationId, positions };
    });

    useEffect(() => {
        const find = () => {
            const actions = document.getElementById(AGENT_CHROME_ACTIONS_SLOT);
            const tabs = document.getElementById(AGENT_TABS_SLOT);
            setActionsSlot(actions && actions.isConnected ? actions : null);
            setTabsSlot(tabs && tabs.isConnected ? tabs : null);
        };
        find();
        const timer = window.setInterval(find, 200);
        const stop = window.setTimeout(() => window.clearInterval(timer), 4000);
        return () => {
            window.clearInterval(timer);
            window.clearTimeout(stop);
        };
    }, []);

    useEffect(() => {
        try {
            setTerminalOpen(localStorage.getItem("shape-agent-terminal-open") === "true");
        } catch {
            /* ignore */
        }
        const onOpen = (e: Event) => {
            const open = (e as CustomEvent<{ open?: boolean }>).detail?.open;
            if (typeof open === "boolean") setTerminalOpen(open);
        };
        window.addEventListener("shape-terminal-open", onOpen as EventListener);
        return () => window.removeEventListener("shape-terminal-open", onOpen as EventListener);
    }, []);

    const toggleTerminal = () => {
        window.dispatchEvent(
            new CustomEvent("shape-layout-toggle", {
                detail: { id: "terminal", value: !terminalOpen },
            }),
        );
    };

    const actions = (
        <>
            {scoped.size > 0 ? (
                <DropdownMenu key={conversationId} modal={false}>
                    <Tooltip content="Filter subagents" side="bottom">
                        <DropdownMenuTrigger asChild>
                            <button
                                ref={filterButtonRef}
                                type="button"
                                aria-label="Filter subagents"
                                className={cn(
                                    "flex size-8 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary data-[state=open]:bg-panel-hover",
                                    (needle || filter.sort !== "recent") && "text-text-primary",
                                )}
                            >
                                <Icon icon={Filter} />
                            </button>
                        </DropdownMenuTrigger>
                    </Tooltip>
                    <DropdownMenuContent align="end">
                        <SearchInput
                            borderless
                            value={filter.query}
                            onChange={(event) => updateFilter({ query: event.target.value })}
                            placeholder="Search subagents"
                            onKeyDown={(event) => {
                                if (event.key.length === 1 || event.key === "ArrowLeft" || event.key === "ArrowRight") {
                                    event.stopPropagation();
                                }
                            }}
                            className="shape-menu__search"
                            autoFocus
                        />
                        <DropdownMenuLabel>Sort</DropdownMenuLabel>
                        <DropdownMenuRadioGroup value={filter.sort} onValueChange={(value) => updateFilter({ sort: value as SubagentFilter["sort"] })}>
                            <DropdownMenuRadioItem value="recent">Most recent</DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value="updated">Newest update</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
            {!subagentId ? <ContextUsageButton /> : null}
            <ChromeIconButton
                label={terminalOpen ? "Hide terminal" : "Show terminal"}
                active={terminalOpen}
                onClick={toggleTerminal}
            >
                <Icon icon={PanelBottom} />
            </ChromeIconButton>
        </>
    );

    const openListedThread = (card: SubagentCard) => {
        if (!cards.some((entry) => entry.id === card.id)) upsertSubagent(card);
        openSubagent(card.id);
    };

    const tabClass = (current: boolean) =>
        cn(
            "flex h-8 w-auto max-w-[220px] shrink-0 items-center gap-1.5 overflow-hidden rounded-lg px-2.5 text-left text-sm hover:bg-panel-hover",
            current ? "text-text-primary" : "text-text-muted hover:text-text-secondary",
        );

    const crumb = (
        <>
            <div
                ref={tabsRef}
                className="no-scrollbar pointer-events-auto relative flex min-w-0 w-full items-center gap-1 overflow-x-auto [&>*]:shrink-0"
            >
                <button
                    type="button"
                    className={tabClass(!subagentId)}
                    aria-label={title}
                    aria-current={!subagentId}
                    onClick={() => onCloseSubagent?.()}
                >
                    {busy && !subagentId ? <AgentSnake state={activityState("Working")} className="shrink-0" /> : null}
                    <RevealName text={title} className="truncate" />
                </button>
                {subagents.map((card) => {
                    const active = card.id === subagentId;
                    const running = card.status === "running" || card.status === "pending";
                    return (
                        <button
                            key={card.id}
                            data-subagent-id={card.id}
                            type="button"
                            className={tabClass(active)}
                            aria-label={subagentDisplayTitle(card)}
                            aria-current={active}
                            onClick={() => openListedThread(card)}
                        >
                            {running ? (
                                <AgentSnake state={activityState(card.activity || "Working")} className="shrink-0" />
                            ) : null}
                            <RevealName text={subagentDisplayTitle(card)} appear={active} className="truncate" />
                        </button>
                    );
                })}
                {scoped.size > 0 && subagents.length === 0 ? (
                    <>
                        <span className="px-2 text-sm text-text-muted" role="status">No matching subagents</span>
                        <button type="button" className={tabClass(false)} onClick={() => {
                            updateFilter({ query: "" });
                            filterButtonRef.current?.focus();
                        }}>
                            Clear filter
                        </button>
                    </>
                ) : null}
            </div>
            {actionsSlot && actionsSlot.isConnected ? createPortal(actions, actionsSlot) : null}
        </>
    );

    if (!tabsSlot || !tabsSlot.isConnected) return null;
    return createPortal(crumb, tabsSlot);
}
