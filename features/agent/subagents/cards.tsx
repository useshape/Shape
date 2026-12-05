"use client";

import { CheckmarkCircle20Filled } from "@fluentui/react-icons/headless/svg/checkmark-circle";
import { ChevronRight20Regular } from "@fluentui/react-icons/headless/svg/chevron-right";
import { DismissCircle20Filled } from "@fluentui/react-icons/headless/svg/dismiss-circle";
import { Sparkle20Filled } from "@fluentui/react-icons/headless/svg/sparkle";


import { useEffect, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "@/components/ui/icon";

import { cn } from "@/lib/utils";
import { GeneratingIndicator } from "@/features/chat/ui/blocks/generating";
import { FileIcon } from "@/components/ui/file-icon";
import { subagentFileName } from "./store";
import { FileTree } from "./file-tree";
import {
    applySubagentEvent,
    getSubagents,
    subscribeSubagents,
    type SubagentCard,
    type SubagentStatus,
} from "./store";

function statusTone(status: SubagentStatus) {
    if (status === "done") return "text-success";
    if (status === "error") return "text-error";
    return "text-text-muted";
}

function clockLabel(card: SubagentCard): string {
    const at = new Date(card.startedAt ?? card.updatedAt);
    return at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

function Card({ card }: { card: SubagentCard }) {
    const live = card.status === "running" || card.status === "pending";
    const reviewing = live && card.phase === "reviewing" && (card.reads?.length ?? 0) > 0;
    const editing = live && card.phase === "editing";
    const [open, setOpen] = useState(true);

    const openThread = () => {
        void import("./store").then(({ openSubagent }) => openSubagent(card.id));
    };

    return (
        <div className="flex flex-col gap-1 squircle-2xl bg-surface-3 p-2.5 text-left">
            <button
                type="button"
                onClick={openThread}
                className="flex cursor-pointer flex-col gap-1 text-left"
            >
                <span className="flex items-center gap-2">
                    <FileIcon name={subagentFileName(card) || "file"} className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">
                        {card.title.length > 40 ? "Thread" : card.title}
                    </span>
                    {card.status === "done" ? (
                        <Icon icon={CheckmarkCircle20Filled} className={cn("shrink-0", statusTone(card.status))} />
                    ) : card.status === "error" ? (
                        <Icon icon={DismissCircle20Filled} className={cn("shrink-0", statusTone(card.status))} />
                    ) : null}
                </span>
                {editing ? (
                    <GeneratingIndicator label={card.activity || "Editing file"} />
                ) : live && !reviewing ? (
                    <GeneratingIndicator label={card.activity || "Working"} showTimer={false} />
                ) : !reviewing && card.activity ? (
                    <span className="truncate text-sm text-text-muted">{card.activity}</span>
                ) : null}
            </button>

            {reviewing ? (
                <div className="flex flex-col gap-0.5">
                    <button
                        type="button"
                        onClick={() => setOpen((v) => !v)}
                        className="flex w-full items-center gap-2 py-0.5 text-left text-sm font-medium text-text-secondary hover:text-text-primary transition-colors"
                    >
                        <Icon icon={Sparkle20Filled} className="shrink-0 text-text-secondary" />
                        <span className="min-w-0 flex-1 truncate">Reviewing changes...</span>
                        <span className="shrink-0 tabular-nums text-text-muted">{clockLabel(card)}</span>
                        <Icon
                            icon={ChevronRight20Regular}
                            className={cn("shrink-0 opacity-50 transition-transform duration-200", open && "rotate-90")}
                        />
                    </button>
                    {open ? (
                        <div
                            className="pl-1"
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                        >
                            <FileTree files={card.reads ?? []} />
                        </div>
                    ) : null}
                </div>
            ) : null}
            {!reviewing && (card.reads?.length ?? 0) > 0 ? (
                <div
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <FileTree files={card.reads ?? []} />
                </div>
            ) : null}
        </div>
    );
}

export function SubagentCards({ className }: { className?: string }) {
    const cards = useSyncExternalStore(subscribeSubagents, getSubagents, getSubagents);

    useEffect(() => {
        let unlisten: (() => void) | undefined;
        void listen<{
            id?: string;
            title?: string;
            activity?: string;
            status?: string;
        }>("agent-subagent", (event) => {
            applySubagentEvent(event.payload);
        }).then((fn) => {
            unlisten = fn;
        });
        return () => unlisten?.();
    }, []);

    if (cards.length === 0) {
        return (
            <div className={cn("flex flex-col items-start gap-1 px-4 py-6", className)}>
                <p className="text-sm text-text-muted">No agents running</p>
                <p className="text-xs text-text-disabled">
                    The AI can spawn subagents in the background while it keeps working. Shared checkout is the default; worktree isolation is for parallel edits.
                </p>
            </div>
        );
    }

    return (
        <div className={cn("flex flex-col gap-2 overflow-y-auto p-2", className)}>
            <span className="px-1 text-xs font-medium text-text-muted">Agents</span>
            {cards.map((card) => (
                <Card key={card.id} card={card} />
            ))}
        </div>
    );
}
