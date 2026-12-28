"use client";

import { cn } from "@/lib/utils";
import { Check } from "@coolicons/react";
import { Icon } from "@/components/ui/icon";
import { AgentReference } from "@/features/agent/subagents/reference";

export type ProgressStep = {
    id: string;
    label: string;
    done?: boolean;
    active?: boolean;
    assigneeId?: string;
};

/** Task rows. Steps follow the plan; they do not tick themselves. */
export function ProgressTracker({ steps }: { steps: ProgressStep[] }) {
    if (steps.length === 0) return null;

    return (
        <div className="flex flex-col px-3 border border-border squircle-2xl">
            {steps.map((step) => (
                <div key={step.id} className="flex items-center gap-2.5 -my-0.5">
                    <span
                        aria-hidden
                        className={cn(
                            "grid size-3.5 shrink-0 place-items-center squircle-lg border",
                            step.done
                                ? "border-accent bg-accent text-text-primary"
                                : step.active
                                  ? "border-accent-text"
                                  : "border-white/25",
                        )}
                    >
                        {step.done ? (
                            <Icon icon={Check} size={11} />
                        ) : null}
                    </span>
                    <div className="min-w-0 flex-1">
                        <p className={cn("truncate text-sm font-regular leading-5", step.done ? "text-text-muted" : "text-text-primary")}>
                            {step.label}
                        </p>
                        {step.assigneeId ? (
                            <p className="text-xs"><AgentReference id={step.assigneeId} showStatus /></p>
                        ) : null}
                    </div>
                </div>
            ))}
        </div>
    );
}
