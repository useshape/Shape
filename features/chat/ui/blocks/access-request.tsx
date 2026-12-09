"use client";

import { useEffect, useState } from "react";
import { Clock20Regular } from "@fluentui/react-icons/headless/svg/clock";
import { Key20Regular } from "@fluentui/react-icons/headless/svg/key";
import { Icon } from "@/components/ui/icon";
import { commands } from "@/lib/backend";
import { Button } from "@/components/ui/button";

const SCOPE_LABEL: Record<string, string> = {
    write: "Write access",
    shell: "Shell access",
    network: "Network access",
    computer: "Computer access",
    browse: "Browser access",
    repo: "Repository access",
    env: "Environment names",
    env_values: "Environment values",
};

function reasonText(content: string): string {
    const prose: string[] = [];
    for (const raw of content.split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        const lower = line.toLowerCase();
        if (lower.startsWith("can:") || lower.startsWith("cant:") || lower.startsWith("can't:")) continue;
        prose.push(line);
    }
    return prose.join(" ");
}

type Decision = "granted" | "denied" | "timed_out";

/** Permission card. The heading is the permission. Can and Can't lists are not shown. */
export function AccessRequestCard({
    id,
    title,
    body,
    scope,
}: {
    id?: string;
    title: string;
    body: string;
    scope: string;
    conversationId?: string | null;
}) {
    const storageKey = `shape-access-${id || title}`;
    const [decision, setDecision] = useState<Decision | null>(() => {
        if (typeof window === "undefined" || !id) return null;
        const saved = sessionStorage.getItem(storageKey);
        return saved === "granted" || saved === "denied" || saved === "timed_out" ? saved : null;
    });
    const heading = SCOPE_LABEL[scope] || title;
    const reason = reasonText(body);

    useEffect(() => {
        if (!id) return;
        let unlisten: (() => void) | undefined;
        let cancelled = false;
        void import("@tauri-apps/api/event")
            .then(async ({ listen }) => {
                const stop = await listen<{ id?: string; granted?: boolean; timedOut?: boolean }>(
                    "agent-access-resolved",
                    (event) => {
                        if (event.payload?.id !== id) return;
                        const next: Decision = event.payload.timedOut
                            ? "timed_out"
                            : event.payload.granted
                              ? "granted"
                              : "denied";
                        setDecision(next);
                        try {
                            sessionStorage.setItem(storageKey, next);
                        } catch {
                            /* ignore */
                        }
                    },
                );
                if (cancelled) stop();
                else unlisten = stop;
            })
            .catch(() => {});
        return () => {
            cancelled = true;
            unlisten?.();
        };
    }, [id, storageKey]);

    const finish = (next: "granted" | "denied") => {
        setDecision(next);
        if (id) {
            try {
                sessionStorage.setItem(storageKey, next);
            } catch {
                /* ignore */
            }
            void commands.resolveAccessRequest(id, next === "granted").catch(() => {});
        }
    };

    const status =
        decision === "granted" ? "Access granted" : decision === "denied" ? "Denied" : decision === "timed_out" ? "Moved on" : null;

    return (
        <div className="my-2 w-170 squircle-2xl border border-border/20 bg-surface-3 p-3 text-text-primary">
            <div className="flex items-start gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center text-text-muted">
                    <Icon icon={Key20Regular} />
                </span>
                <div className="min-w-0">
                    <div className="text-base font-medium">{heading}</div>
                    {reason ? <p className="mt-1 text-sm text-text-muted">{reason}</p> : null}
                </div>
            </div>
            <div className="mt-3 flex items-center gap-3">
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-text-muted">
                    <Icon icon={Clock20Regular} className="shrink-0" />
                    Until this task ends
                </span>
                {status ? (
                    <span className="text-sm text-text-secondary">{status}</span>
                ) : (
                    <>
                        <Button variant="secondary" size="lg" onClick={() => finish("denied")}>
                            Deny
                        </Button>
                        <Button variant="default" size="lg" onClick={() => finish("granted")}>
                            Grant access
                        </Button>
                    </>
                )}
            </div>
        </div>
    );
}
