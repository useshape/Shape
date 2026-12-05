"use client";

import { useState } from "react";
import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { Clock20Regular } from "@fluentui/react-icons/headless/svg/clock";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { Key20Regular } from "@fluentui/react-icons/headless/svg/key";
import { Icon } from "@/components/ui/icon";
import { commands } from "@/lib/backend";
import { grantTaskAccess, policyForScope } from "@/features/chat/lib/task-grant";
import { cn } from "@/lib/utils";

const CHIP = /(`[^`]+`|[\w.@+-]+(?:\/[\w.@+-]+)+|\bpnpm\b|\bnpm\b|\byarn\b|\bcargo\b)/g;

function LineText({ text }: { text: string }) {
    const parts = text.split(CHIP);
    return (
        <>
            {parts.map((part, index) => {
                if (!part) return null;
                const chip = part.startsWith("`") || part.includes("/") || /^(pnpm|npm|yarn|cargo|go)$/.test(part);
                if (!chip) return <span key={index}>{part}</span>;
                const label = part.replace(/^`|`$/g, "");
                return (
                    <span key={index} className="mx-0.5 rounded-md bg-surface-0 px-1.5 py-0.5 text-text-secondary">
                        {label}
                    </span>
                );
            })}
        </>
    );
}

export function parseAccessBody(content: string): { body: string; can: string[]; cant: string[] } {
    const can: string[] = [];
    const cant: string[] = [];
    const prose: string[] = [];
    for (const raw of content.split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        const lower = line.toLowerCase();
        if (lower.startsWith("can:")) can.push(line.slice(4).trim());
        else if (lower.startsWith("cant:") || lower.startsWith("can't:")) {
            cant.push(line.slice(line.indexOf(":") + 1).trim());
        } else prose.push(line);
    }
    return { body: prose.join(" "), can, cant };
}

/** Permission card the agent shows when settings block the next step. */
export function AccessRequestCard({
    id,
    title,
    body,
    can,
    cant,
    scope,
    conversationId,
}: {
    id?: string;
    title: string;
    body: string;
    can: string[];
    cant: string[];
    scope: string;
    conversationId?: string | null;
}) {
    const storageKey = `shape-access-${id || title}`;
    const [decision, setDecision] = useState<"granted" | "denied" | null>(() => {
        if (typeof window === "undefined" || !id) return null;
        const saved = sessionStorage.getItem(storageKey);
        return saved === "granted" || saved === "denied" ? saved : null;
    });

    const finish = (next: "granted" | "denied") => {
        setDecision(next);
        if (id) {
            try {
                sessionStorage.setItem(storageKey, next);
            } catch {
                /* ignore */
            }
        }
        if (next === "granted") {
            const patch = policyForScope(scope);
            if (conversationId) grantTaskAccess(conversationId, scope);
            void commands.updateTurnPolicy(patch).catch(() => {});
        }
    };

    return (
        <div className="my-2 max-w-xl rounded-2xl border border-border-subtle bg-surface-2 p-4 text-text-primary">
            <div className="flex items-start gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-4 text-text-secondary">
                    <Icon icon={Key20Regular} />
                </span>
                <div className="min-w-0">
                    <div className="text-base font-medium">{title}</div>
                    {body ? <p className="mt-1 text-sm text-text-muted">{body}</p> : null}
                </div>
            </div>
            <div className="mt-3 rounded-xl bg-surface-3 px-3 py-2.5 text-sm">
                {can.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                        <div className="text-text-muted">Can</div>
                        {can.map((line) => (
                            <div key={line} className="flex items-start gap-2">
                                <Icon icon={Checkmark20Regular} className="mt-0.5 shrink-0 text-success" />
                                <span>
                                    <LineText text={line} />
                                </span>
                            </div>
                        ))}
                    </div>
                ) : null}
                {cant.length > 0 ? (
                    <div className={cn("flex flex-col gap-1.5", can.length > 0 && "mt-3")}>
                        <div className="text-text-muted">Can&apos;t</div>
                        {cant.map((line) => (
                            <div key={line} className="flex items-start gap-2 text-text-secondary">
                                <Icon icon={Dismiss20Regular} className="mt-0.5 shrink-0 text-text-muted" />
                                <span>
                                    <LineText text={line} />
                                </span>
                            </div>
                        ))}
                    </div>
                ) : null}
            </div>
            <div className="mt-3 flex items-center gap-3">
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-text-muted">
                    <Icon icon={Clock20Regular} className="shrink-0" />
                    Until this task ends
                </span>
                {decision ? (
                    <span className="text-sm text-text-secondary">
                        {decision === "granted" ? "Access granted" : "Denied"}
                    </span>
                ) : (
                    <>
                        <button
                            type="button"
                            className="text-sm text-text-secondary hover:text-text-primary"
                            onClick={() => finish("denied")}
                        >
                            Deny
                        </button>
                        <button
                            type="button"
                            className="rounded-full bg-white px-3 py-1.5 text-sm font-medium text-black hover:bg-white/90"
                            onClick={() => finish("granted")}
                        >
                            Grant access
                        </button>
                    </>
                )}
            </div>
        </div>
    );
}
