"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { currentThread, openSubagent, subscribeSubagents, subagentDisplayTitle } from "./store";

export const threadHref = /^agent:([a-z0-9][a-z0-9_-]{0,99})$/i;

export function AgentReference({ id, children }: { id: string; children: ReactNode }) {
    const card = useSyncExternalStore(subscribeSubagents, () => currentThread(id), () => undefined);
    const label = card ? subagentDisplayTitle(card) : children;
    return (
        <button
            type="button"
            title={card ? card.status + " · " + card.activity : undefined}
            className="inline text-info underline-offset-2 hover:underline"
            onClick={(event) => {
                event.stopPropagation();
                if (card) openSubagent(id);
            }}
        >
            {label}
        </button>
    );
}
