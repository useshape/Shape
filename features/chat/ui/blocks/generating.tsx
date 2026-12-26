"use client";

import { useEffect, useState } from "react";
import { activityState, AgentSnake } from "@/components/ui/agent-snake";
import { ShimmerText } from "@/components/ui/shimmer-text";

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
    const words = text.split(/\s+/);
    let clipped = words.slice(0, 10).join(" ");
    if (clipped.length > 64) clipped = clipped.slice(0, 64).trimEnd();
    if (clipped.length < text.length) {
        clipped = clipped.replace(/[.,;:]+$/, "") + "…";
    }
    return clipped;
}

function ElapsedTime({ startedAt }: { startedAt: number }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [startedAt]);
    const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
    return <span className="shrink-0 tabular-nums text-text-disabled">{formatWorkedDuration(elapsed * 1000)}</span>;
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

export function AgentStatus({
    label,
    browsing,
    statusText,
    showTimer,
    startedAt,
}: {
    label?: string | null;
    browsing?: string | null;
    statusText?: string | null;
    showTimer?: boolean;
    startedAt?: number;
}) {
    const text = clipStatusText(label) || (browsing ? "Browsing " + browsing : "Thinking");
    const liveText = clipStatusText(statusText);
    return (
        <div className="flex h-5 w-fit max-w-full min-w-0 items-center gap-1.5 text-sm text-text-muted" role="status">
            <AgentSnake state={activityState(liveText || text, browsing)} />
            {liveText ? (
                <span className="min-w-0 max-w-[32ch] truncate">
                    <ShimmerText label={liveText}>{liveText}</ShimmerText>
                </span>
            ) : (
                <span className="min-w-0 max-w-[32ch] truncate">{text}</span>
            )}
            {showTimer && startedAt != null ? <ElapsedTime startedAt={startedAt} /> : null}
        </div>
    );
}

/** @deprecated Use AgentStatus. Kept so existing call sites share one indicator. */
export function GeneratingIndicator({
    label,
    browsing,
    statusText,
    showTimer,
    startedAt,
}: {
    label?: string;
    browsing?: string | null;
    statusText?: string | null;
    showTimer?: boolean;
    startedAt?: number;
    variantSeed?: string;
    model?: string;
}) {
    return <AgentStatus label={label} browsing={browsing} statusText={statusText} showTimer={showTimer} startedAt={startedAt} />;
}

export function ThinkShimmer({ text }: { text: string }) {
    return <AgentStatus label={text} />;
}
