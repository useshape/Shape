"use client";

import React from "react";
import { Icon } from "@/components/ui/icon";


import { cn } from "@/lib/utils";
import { commands, useProjectState } from "@/lib/backend";
import { useChatStream } from "@/features/chat/lib/chat-stream-store";
import { displayPlanName, parsePlanMarkdown, type PlanPreview } from "@/lib/plan/preview";
import { freezeActiveSteps } from "@/lib/chat/planning-block";
import { Button } from "@/components/ui/button";
import { ProgressTracker } from "./progress-tracker";
import { CalendarCheckmark24Filled } from "@fluentui/react-icons";

type PlanStep = {
    label: string;
    status: "done" | "active" | "pending" | "cancelled";
};

export function PlanningBlock({ steps, isGenerating }: {
    steps: PlanStep[];
    /** When false, freeze "active" steps so they don't spin after the turn ends. */
    isGenerating?: boolean;
}) {
    const displaySteps = React.useMemo(
        () => freezeActiveSteps(steps, isGenerating),
        [steps, isGenerating],
    );

    if (displaySteps.length === 0) return null;

    return (
        <div className="w-full">
            <ProgressTracker
                steps={displaySteps.map((step, i) => ({
                    id: `${step.label}-${i}`,
                    label: step.label,
                    done: step.status === "done",
                    active: step.status === "active",
                }))}
            />
        </div>
    );
}

function modKeyLabel(): string {
    if (typeof navigator === "undefined") return "Ctrl";
    return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
}

export function PlanSavedBlock({
    title,
    path,
    markdown,
}: {
    title: string;
    path: string;
    markdown?: string;
}) {
    const { project_path } = useProjectState();
    const { isLoading } = useChatStream();
    const [missing, setMissing] = React.useState(false);
    const [checking, setChecking] = React.useState(false);
    const [preview, setPreview] = React.useState<PlanPreview | null>(() =>
        markdown ? parsePlanMarkdown(markdown) : null,
    );

    const applyPlan = (content: string) => {
        setPreview(parsePlanMarkdown(content));
    };

    const resolvePath = (filePath: string) => {
        if (/^[a-zA-Z]:[\\\/]/.test(filePath) || filePath.startsWith("/")) return filePath;
        if (!project_path) return filePath;
        return `${project_path.replace(/\\/g, "/")}/${filePath.replace(/\\/g, "/")}`.replace(/\/+/g, "/");
    };

    const displayTitle = displayPlanName(title, preview?.title);
    const absPath = resolvePath(path);

    React.useEffect(() => {
        window.dispatchEvent(new CustomEvent("shape-open-workspace-plan", {
            detail: { path: absPath, title: displayTitle, markdown },
        }));
    }, [absPath, displayTitle, markdown]);

    React.useEffect(() => {
        let cancelled = false;
        void commands.readFile(absPath).then((content) => {
            if (!cancelled) {
                applyPlan(content);
                setMissing(false);
            }
        }).catch(() => {
            if (!cancelled && markdown) applyPlan(markdown);
        });
        return () => { cancelled = true; };
    }, [absPath, markdown]);

    const ensurePlanFile = async (): Promise<boolean> => {
        try {
            await commands.readFile(absPath);
            setMissing(false);
            return true;
        } catch {
            if (!markdown?.trim()) {
                setMissing(true);
                return false;
            }
            try {
                await commands.createFile(absPath);
            } catch {
                /* may already exist */
            }
            await commands.saveFile(absPath, markdown);
            applyPlan(markdown);
            setMissing(false);
            return true;
        }
    };

    const handleBuild = async () => {
        if (isLoading || checking) return;
        setChecking(true);
        try {
            if (!(await ensurePlanFile())) return;
            window.dispatchEvent(new CustomEvent("shape-build-plan", {
                detail: { path, title },
            }));
        } finally {
            setChecking(false);
        }
    };

    const mod = modKeyLabel();
    const todos = preview?.todos ?? [];
    const buildLabel = missing
        ? "Plan missing"
        : isLoading || checking
          ? "Building…"
          : "Build";

    const todoCount = todos.length;

    return (
        <div className="flex w-full items-center gap-2">
            <button
                type="button"
                onClick={() => {
                    window.dispatchEvent(new CustomEvent("shape-open-workspace-plan", {
                        detail: { path: absPath, title: displayTitle, markdown },
                    }));
                }}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
                <span className="flex size-4 shrink-0 items-center justify-center text-text-muted">
                    <Icon icon={CalendarCheckmark24Filled} className="icon-sm" />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-text-secondary">
                    {displayTitle}
                    {todoCount > 0 ? <span className="text-text-muted"> · {todoCount}</span> : null}
                </span>
            </button>
            <Button
                disabled={isLoading || checking || missing}
                onClick={() => { void handleBuild(); }}
                variant={missing ? "outline" : "default"}
                size="sm"
                className={cn("gap-1", missing && "text-error border-error/40")}
            >
                {buildLabel}
                {!missing ? (
                    <span className="ml-1 inline-flex items-center gap-0.5 font-regular opacity-80">
                        <kbd className="text-xs font-sans">{mod}</kbd>
                        <kbd className="text-sm">↵</kbd>
                    </span>
                ) : null}
            </Button>
        </div>
    );
}
