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

export function statusLineMatchesFormat(label?: string | null): boolean {
    const text = plainStatusText(label).replace(/[.!?]+$/, "");
    if (!text) return false;
    const lower = text.toLowerCase();
    if (
        lower.startsWith("let me")
        || lower.startsWith("now ")
        || lower.startsWith("i'll ")
        || lower.startsWith("i will ")
        || lower.startsWith("let's ")
        || lower.startsWith("based on")
    ) {
        return false;
    }
    const words = text.split(/\s+/).filter((word) => /[a-z0-9]/i.test(word));
    return words.length >= 2 && words.length <= 6 && text.length <= 48;
}

export function clipStatusText(label?: string | null): string | null {
    const text = plainStatusText(label);
    if (!text || !statusLineMatchesFormat(text)) return null;
    return text;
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
        <span aria-label={visible} className="max-w-full truncate">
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
    const text = clipStatusText(label)
        || plainStatusText(label)
        || (browsing ? "Browsing " + browsing : "Thinking");
    const liveText = clipStatusText(statusText);
    return (
        <div className="flex min-h-5 w-fit max-w-full min-w-0 items-center gap-1.5 chat-text text-text-muted" role="status">
            <AgentSnake state={activityState(liveText || text, browsing)} />
            {liveText ? (
                <span className="min-w-0 max-w-[36ch] truncate">
                    <StatusReveal text={liveText} />
                </span>
            ) : (
                <span className="min-w-0 max-w-[36ch] truncate">
                    <StatusReveal text={text} />
                </span>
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
