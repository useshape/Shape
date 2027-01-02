"use client";

import { cn } from "@/lib/utils";

export type ContextBreakdown = {
    system?: number;
    rules?: number;
    mode?: number;
    projectContext?: number;
    tools?: number;
    mcpTools?: number;
    conversation?: number;
    summarized?: number;
    estimatedTotal?: number;
    contextLimit?: number;
};

const SEGMENTS: { key: keyof ContextBreakdown; label: string; color: string }[] = [
    { key: "conversation", label: "Messages", color: "bg-sky-500" },
    { key: "tools", label: "System tools", color: "bg-violet-500" },
    { key: "mcpTools", label: "MCP tools", color: "bg-pink-500" },
    { key: "mode", label: "Mode instructions", color: "bg-violet-400" },
    { key: "rules", label: "Rules and skills", color: "bg-amber-400" },
    { key: "system", label: "System prompt", color: "bg-emerald-500" },
    { key: "projectContext", label: "Project context", color: "bg-teal-400" },
    { key: "summarized", label: "Summarized", color: "bg-zinc-400" },
];

function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return n.toLocaleString();
}

function asNumber(v: unknown): number {
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function contextUsage(breakdown?: ContextBreakdown | null, input?: number, output?: number) {
    const raw = breakdown ?? {};
    const limit = asNumber(raw.contextLimit);
    const listed = SEGMENTS.reduce((sum, row) => sum + asNumber(raw[row.key]), 0);
    const used = asNumber(raw.estimatedTotal) || listed || asNumber(input) + asNumber(output);
    const percent = limit > 0 ? Math.min(100, Math.round(used / limit * 100)) : 0;
    return { used, percent, limit };
}

export function hasContextWindowData(breakdown?: ContextBreakdown | null, input?: number, output?: number) {
    return contextUsage(breakdown, input, output).used > 0;
}

export function ContextWindowMenu({
    breakdown,
    inputTokens,
    outputTokens,
}: {
    breakdown?: ContextBreakdown | null;
    inputTokens?: number;
    outputTokens?: number;
}) {
    const raw = breakdown ?? {};
    const { used: windowUsed, percent: pct, limit } = contextUsage(raw, inputTokens, outputTokens);
    const rows = SEGMENTS.map((seg) => ({
        ...seg,
        tokens: asNumber(raw[seg.key]),
    })).filter((s) => s.tokens > 0);

    if (windowUsed <= 0) return null;
    if (rows.length === 0) {
        if (asNumber(raw.estimatedTotal)) {
            rows.push({ key: "conversation", label: "Context used", color: "bg-sky-500", tokens: windowUsed });
        } else {
            if (inputTokens) rows.push({ key: "conversation", label: "Input", color: "bg-sky-500", tokens: inputTokens });
            if (outputTokens) rows.push({ key: "mode", label: "Output", color: "bg-violet-400", tokens: outputTokens });
        }
    }

    const listed = rows.reduce((sum, row) => sum + row.tokens, 0);
    const barDenom = limit > 0 ? limit : Math.max(windowUsed, 1);

    return (
        <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-3">
                <span className="text-md font-medium text-text-primary">Context</span>
                <span className="text-md font-medium text-text-muted">
                    {formatTokens(windowUsed)}
                    {limit > 0 ? ` / ${formatTokens(limit)}` : ""}
                    {limit > 0 ? ` (${pct}%)` : ""}
                </span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-[2px] bg-panel-hover">
                {rows.map((seg) => (
                    <div
                        key={String(seg.key)}
                        className={cn(seg.color, "h-full min-w-px")}
                        style={{ width: `${(seg.tokens / listed) * Math.min(1, windowUsed / barDenom) * 100}%` }}
                        title={`${seg.label}: ${seg.tokens.toLocaleString()}`}
                    />
                ))}
            </div>
            <div className="flex flex-col gap-1">
                {rows.map((seg) => (
                    <div key={String(seg.key)} className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0 text-md! text-text-primary">{seg.label}</span>
                        <span className="text-md font-medium text-text-muted">
                            {formatTokens(seg.tokens)}
                            {listed > 0 ? ` · ${Math.round((seg.tokens / listed) * 100)}%` : ""}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}
