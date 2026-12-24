"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { AgentSnake, activityState } from "@/components/ui/agent-snake";
import { currentThread, openSubagent, subscribeSubagents, subagentDisplayTitle } from "./store";

export const threadHref = /^agent:((?:thread-|sub-run-)[a-z0-9_-]{1,100})$/i;

export function AgentReference({ id, children }: { id: string; children: ReactNode }) {
    const card = useSyncExternalStore(subscribeSubagents, () => currentThread(id), () => undefined);
    if (!card) return <span>{children}</span>;
    const active = card.status === "running" || card.status === "pending";
    return (
        <button
            type="button"
            title={card.status + " · " + card.activity}
            className="inline-flex max-w-full items-center gap-1.5 align-middle text-accent-text hover:underline"
            onClick={(event) => {
                event.stopPropagation();
                openSubagent(id);
            }}
        >
            <AgentSnake size={14} state={active ? activityState(card.activity) : "idle"} />
            <span className="truncate">{subagentDisplayTitle(card)}</span>
            {card.status === "error" || card.status === "cancelled" ? (
                <span className="text-xs text-text-muted">({card.status})</span>
            ) : null}
        </button>
    );
}
