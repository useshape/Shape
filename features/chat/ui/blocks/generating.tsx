"use client";

import { activityState, AgentSnake } from "@/components/ui/agent-snake";

export function pinnedActivityLabel(label?: string | null): string | null {
    const text = label?.trim() ?? "";
    if (!text || /^(working|thinking)$/i.test(text)) return null;
    return text;
}

export function AgentStatus({ label, browsing }: { label?: string | null; browsing?: string | null }) {
    const text = pinnedActivityLabel(label) ?? (browsing ? "Browsing " + browsing : "Thinking");
    return (
        <div className="flex h-5 items-center gap-1.5 text-sm text-text-muted" role="status">
            <AgentSnake state={activityState(text, browsing)} />
            <span className="truncate">{text}</span>
        </div>
    );
}

/** @deprecated Use AgentStatus. Kept so existing call sites share one indicator. */
export function GeneratingIndicator({
    label,
    browsing,
}: {
    label?: string;
    browsing?: string | null;
    showTimer?: boolean;
    variantSeed?: string;
    model?: string;
}) {
    return <AgentStatus label={label} browsing={browsing} />;
}

export function ThinkShimmer({ text }: { text: string }) {
    return <AgentStatus label={text} />;
}
