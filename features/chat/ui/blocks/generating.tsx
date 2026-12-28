"use client";

import { useEffect, useRef, useState } from "react";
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
    if (text.length <= 64) return text;
    return `${text.slice(0, 63).trimEnd()}…`;
}

function prefersReducedMotion() {
    return typeof window !== "undefined"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Letter-by-letter swap. The sheen sits on the last word until the line is in. */
function StatusReveal({ text }: { text: string }) {
    const previous = useRef<string | null>(null);
    const [visible, setVisible] = useState(text);
    const [count, setCount] = useState(text.length);
    const [revealing, setRevealing] = useState(false);

    useEffect(() => {
        if (previous.current === null) {
            previous.current = text;
            setVisible(text);
            setCount(text.length);
            setRevealing(false);
            return;
        }
        if (previous.current === text) return;
        previous.current = text;
        if (prefersReducedMotion()) {
            setVisible(text);
            setCount(text.length);
            setRevealing(false);
            return;
        }
        setVisible(text);
        setCount(0);
        setRevealing(true);
    }, [text]);

    useEffect(() => {
        if (!revealing) return;
        if (count >= visible.length) {
            setRevealing(false);
            return;
        }
        const timer = window.setTimeout(() => setCount((n) => n + 1), 26);
        return () => window.clearTimeout(timer);
    }, [revealing, count, visible]);

    if (!revealing) {
        return <ShimmerText label={visible}>{visible}</ShimmerText>;
    }

    const revealed = visible.slice(0, Math.max(count, 0));
    const split = revealed.lastIndexOf(" ");
    const head = split >= 0 ? revealed.slice(0, split + 1) : "";
    const tail = split >= 0 ? revealed.slice(split + 1) : revealed;
    return (
        <span aria-label={visible} className="inline-flex h-5 max-w-full items-center truncate leading-5">
            {head}
            <span className="agent-status-peak">{tail || "\u00a0"}</span>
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
    return <span className="inline-flex h-5 shrink-0 items-center tabular-nums leading-5 text-text-disabled">{formatWorkedDuration(elapsed * 1000)}</span>;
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
    const text = clipStatusText(label)
        || plainStatusText(label)
        || (browsing ? "Browsing " + browsing : "Thinking");
    const liveText = clipStatusText(statusText);
    const shown = liveText || text;
    return (
        <div className="flex h-5 w-fit max-w-full min-w-0 items-center gap-1.5 text-sm leading-5 text-text-muted" role="status">
            <span className="inline-flex size-3 shrink-0 items-center justify-center">
                <AgentSnake state={activityState(shown, browsing)} />
            </span>
            <span className="inline-flex h-5 min-w-0 max-w-[36ch] items-center truncate leading-5">
                <StatusReveal text={shown} />
            </span>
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
