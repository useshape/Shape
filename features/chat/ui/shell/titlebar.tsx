"use client";

import { PanelBottom } from "@coolicons/react";




import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui/icon";


import { getRepoName } from "@/lib/workspace/repo-history";
import { useProjectState } from "@/lib/backend";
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

function chatSubagents(parentId: string | null, extra: SubagentCard[]): SubagentCard[] {
    const live = getSubagents();
    const map = new Map<string, SubagentCard>();
    for (const card of live) {
        if (!parentId || !card.parentId || card.parentId === parentId) {
            map.set(card.id, card);
        }
    }
    for (const card of extra) {
        if (!map.has(card.id)) map.set(card.id, card);
    }
    return [...map.values()];
}

export function ChatTitlebar({
    title,
    conversationId,
    subagentTitle,
    onCloseSubagent,
    extractedSubagents = [],
    busy = false,
    subagentBusy = false,
}: {
    title: string;
    conversationId: string | null;
    recentIds: string[];
    timestamp?: number | null;
    onSelect?: (id: string) => void;
    subagentTitle?: string | null;
    onCloseSubagent?: () => void;
    extractedSubagents?: SubagentCard[];
    busy?: boolean;
    subagentBusy?: boolean;
}) {
    const { project_path } = useProjectState();
    const repo = project_path ? getRepoName(project_path) : null;
    const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
    const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
    const [terminalOpen, setTerminalOpen] = useState(false);
    useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);
    const subagents = chatSubagents(conversationId, extractedSubagents);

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
        <ChromeIconButton
            label={terminalOpen ? "Hide terminal" : "Show terminal"}
            active={terminalOpen}
            onClick={toggleTerminal}
        >
            <Icon icon={PanelBottom} />
        </ChromeIconButton>
    );

    const openListedThread = (card: SubagentCard) => {
        const parent = card.parentId || conversationId || undefined;
        upsertSubagent({
            id: card.id,
            title: card.title,
            activity: card.activity || card.task || "Done",
            status: card.status,
            parentId: parent,
            task: card.task,
            model: card.model,
            transcript: card.transcript,
        });
        openSubagent(card.id);
        window.dispatchEvent(new CustomEvent("shape-open-subagent", {
            detail: { id: card.id, parentId: parent },
        }));
    };

    const tabClass = (current: boolean) =>
        cn(
            "flex h-8 w-auto max-w-[220px] shrink-0 items-center gap-1.5 overflow-hidden rounded-lg px-2.5 text-left text-sm hover:bg-panel-hover",
            current ? "text-text-primary" : "text-text-muted hover:text-text-secondary",
        );

    const crumb = (
        <>
            <div className="pointer-events-auto flex min-w-0 max-w-full items-center gap-1 overflow-hidden pl-1">
                {repo ? (
                    <button
                        type="button"
                        className={tabClass(false)}
                        onClick={() => window.dispatchEvent(new Event("shape-open-project-pick"))}
                    >
                        <span className="truncate">{repo}</span>
                    </button>
                ) : null}
                <button
                    type="button"
                    className={tabClass(!subagentTitle)}
                    onClick={() => onCloseSubagent?.()}
                >
                    {busy && !subagentTitle ? <AgentSnake state={activityState("Working")} className="shrink-0" /> : null}
                    <RevealName text={title} className="truncate" />
                </button>
                {subagents.map((card) => {
                    const active = Boolean(subagentTitle && (card.title === subagentTitle || subagentDisplayTitle(card) === subagentTitle));
                    const running = card.status === "running" || card.status === "pending";
                    return (
                        <button
                            key={card.id}
                            type="button"
                            className={tabClass(active)}
                            onClick={() => openListedThread(card)}
                        >
                            {running || (active && subagentBusy) ? (
                                <AgentSnake state={activityState(card.activity || "Working")} className="shrink-0" />
                            ) : null}
                            <RevealName text={subagentDisplayTitle(card)} appear={active} className="truncate" />
                        </button>
                    );
                })}
            </div>
            {actionsSlot && actionsSlot.isConnected ? createPortal(actions, actionsSlot) : null}
        </>
    );

    if (!tabsSlot || !tabsSlot.isConnected) return null;
    return createPortal(crumb, tabsSlot);
}
