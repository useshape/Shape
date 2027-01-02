"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import {
    getSubagents, openSubagent, subagentDisplayTitle, subscribeSubagents,
} from "@/features/agent/subagents/store";
import { activityState, AgentSnake } from "@/components/ui/agent-snake";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { useStatusTranslation } from "@/lib/i18n/use-translation";

export function pinnedActivityLabel(label?: string | null): string | null {
    const text = label?.trim() ?? "";
    if (!text || /^(working|thinking|generating)$/i.test(text)) return null;
    return text;
}

export function plainStatusText(label?: string | null): string {
    const text = (label ?? "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[—–]/g, " ")
        .replace(/[\[\]]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return text;
}

export function clipStatusText(label?: string | null): string | null {
    const text = plainStatusText(label);
    if (!text) return null;
    if (text.length <= 64) return text;
    return `${text.slice(0, 63).trimEnd()}…`;
}

function ActiveSubagents({ parentId }: { parentId: string }) {
    const cards = useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);
    const active = cards.filter((card) => card.parentId === parentId &&
        (card.status === "pending" || card.status === "running"));
    if (!active.length) return null;

    return (
        <span className="inline-flex shrink-0 items-center -space-x-1">
            {active.slice(0, 4).map((card) => {
                const title = subagentDisplayTitle(card);
                return (
                    <Tooltip key={card.id} content={title + " · " + card.activity}>
                        <button
                            type="button"
                            className="relative inline-flex size-5 items-center justify-center rounded-full bg-panel ring-1 ring-panel hover:z-10 focus-visible:z-10"
                            aria-label={"Open " + title}
                            onClick={() => openSubagent(card.id)}
                        >
                            <AgentSnake size={16} />
                        </button>
                    </Tooltip>
                );
            })}
            {active.length > 4 ? <span className="pl-1.5 text-xs tabular-nums">+{active.length - 4}</span> : null}
        </span>
    );
}

function ElapsedTime({ startedAt }: { startedAt: number }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [startedAt]);
    const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
    return <span className="inline-flex h-5 shrink-0 items-center font-mono tabular-nums leading-5 text-text-disabled">{formatWorkedDuration(elapsed * 1000)}</span>;
}

export function formatWorkedDuration(ms: number): string {
    const elapsed = Math.max(0, Math.round(ms / 1000));
    if (elapsed < 60) return `${elapsed}s`;
    const minutes = Math.floor(elapsed / 60);
    const seconds = elapsed % 60;
    return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function formatWorkedFor(ms: number): string {
    return `Worked for ${formatWorkedDuration(ms)}`;
}

type AgentStatusProps = {
    label?: string | null;
    browsing?: string | null;
    statusText?: string | null;
    showTimer?: boolean;
    startedAt?: number;
    conversationId?: string | null;
};

export function AgentStatus({
    label, browsing, statusText, showTimer, startedAt, conversationId,
}: AgentStatusProps) {
    const text = clipStatusText(label)
        || plainStatusText(label)
        || (browsing ? "Browsing " + browsing : "Thinking");
    const liveText = clipStatusText(statusText);
    const shown = text === "Waiting for subagents" ? text : liveText || text;
    const translated = useStatusTranslation(shown);
    return (
        <div className="flex h-5 w-fit max-w-full min-w-0 items-center gap-1.5 text-sm leading-5 text-text-muted" role="status">
            <span className="inline-flex size-3 shrink-0 items-center justify-center">
                <AgentSnake state={activityState(`${label ?? ""} ${shown}`, browsing)} />
            </span>
            <span className="inline-flex h-5 min-w-0 max-w-[36ch] items-center truncate leading-5">
                <ShimmerText label={translated}>{translated}</ShimmerText>
            </span>
            {conversationId ? <ActiveSubagents parentId={conversationId} /> : null}
            {showTimer && startedAt != null ? <ElapsedTime startedAt={startedAt} /> : null}
        </div>
    );
}

/** @deprecated Use AgentStatus. Kept so existing call sites share one indicator. */
export function GeneratingIndicator(props: AgentStatusProps & { variantSeed?: string; model?: string }) {
    return <AgentStatus {...props} />;
}

export function ThinkShimmer({ text }: { text: string }) {
    return <AgentStatus label={text} />;
}
