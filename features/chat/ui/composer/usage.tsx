"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { useChatStreamOptional } from "@/features/chat/lib/chat-stream-store";
import { ContextWindowMenu, contextUsage } from "@/features/chat/ui/message/context-window";

export function UsageRing({
    percent,
    size = 20,
    className,
    title,
    warn = false,
}: {
    percent: number;
    size?: number;
    className?: string;
    title?: string;
    warn?: boolean;
}) {
    const clamped = Math.max(0, Math.min(100, percent));
    const stroke = 1.75;
    const radius = (size - stroke) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (clamped / 100) * circumference;

    return (
        <svg
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            className={cn("shrink-0 -rotate-90", className)}
            aria-hidden={title ? undefined : true}
            role={title ? "img" : undefined}
        >
            {title ? <title>{title}</title> : null}
            <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth={stroke}
                className="text-border-secondary"
            />
            <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={offset}
                className={cn(
                    "motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300",
                    warn || clamped >= 90 ? "text-warning" : "text-accent",
                )}
            />
        </svg>
    );
}

export function ContextUsageButton() {
    const { messages } = useChatStreamOptional();
    const stats = useMemo(() => {
        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (message?.role !== "assistant" || !message.stats) continue;
            return message.stats;
        }
        return null;
    }, [messages]);
    const breakdown = stats?.contextBreakdown;
    const { used, percent, limit } = contextUsage(breakdown, stats?.inputTokens, stats?.outputTokens);
    if (!used) return null;
    const label = limit > 0 ? percent + "% of context used" : "Context usage";

    return (
        <Tooltip
            side="bottom"
            content={
                <ContextWindowMenu
                    breakdown={breakdown}
                    inputTokens={stats?.inputTokens}
                    outputTokens={stats?.outputTokens}
                />
            }
            className="w-72 max-w-[min(320px,calc(100vw-24px))] p-3"
        >
            <span
                tabIndex={0}
                role="img"
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover focus-visible:bg-panel-hover"
                aria-label={label}
            >
                <UsageRing percent={percent} size={18} warn={percent >= 90} />
            </span>
        </Tooltip>
    );
}
