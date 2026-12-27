"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { AgentSnake } from "@/components/ui/agent-snake";
import { currentThread, openSubagent, subscribeSubagents, subagentDisplayTitle } from "./store";

export const threadHref = /^agent:([a-z0-9][a-z0-9_-]{0,99})$/i;

const statusLabels = { running: "Running", pending: "Waiting", done: "Finished", error: "Failed", cancelled: "Stopped" };

export function AgentReference({ id, children, showStatus = false }: { id: string; children?: ReactNode; showStatus?: boolean }) {
    const card = useSyncExternalStore(subscribeSubagents, () => currentThread(id), () => undefined);
    const label = children ?? (card ? subagentDisplayTitle(card) : "Subagent");
    const reference = (
        <>
            <AgentSnake state="idle" size={12} className="mr-1 [--agent-snake-color:currentColor]" />
            {label}
        </>
    );
    if (!card) return <span className="text-info">{reference}</span>;
    return (
        <>
            <button
                type="button"
                title={`${statusLabels[card.status]} · ${card.activity}`}
                className="inline text-info underline-offset-2 hover:underline"
                onClick={(event) => {
                    event.stopPropagation();
                    openSubagent(id);
                }}
            >
                {reference}
            </button>
            {showStatus ? <span className="text-text-muted"> · {statusLabels[card.status]}</span> : null}
        </>
    );
}
