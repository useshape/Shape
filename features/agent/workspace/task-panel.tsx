"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { getReviewSnapshot, subscribeReview, type ReviewTodo } from "./review-store";

function Grip() {
    return (
        <span aria-hidden className="grid w-3 shrink-0 grid-cols-2 gap-0.5 py-1 text-text-muted/70">
            {Array.from({ length: 6 }, (_, i) => (
                <span key={i} className="size-[3px] rounded-full bg-current" />
            ))}
        </span>
    );
}

function Mark({ todo }: { todo: ReviewTodo }) {
    const done = todo.status === "done";
    const active = todo.status === "active";
    return (
        <span
            aria-hidden
            className={cn(
                "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
                done ? "border-accent bg-accent text-white" : active ? "border-accent" : "border-white/30",
            )}
        >
            {done ? (
                <svg viewBox="0 0 24 24" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.5 12.5l3.5 3.5 7.5-8" />
                </svg>
            ) : active ? (
                <span className="size-1.5 rounded-full bg-accent" />
            ) : null}
        </span>
    );
}

/** Detailed checklist for the right panel. The chat card stays labels only. */
export function TaskPanel() {
    const { todos } = useSyncExternalStore(subscribeReview, getReviewSnapshot, getReviewSnapshot);
    if (todos.length === 0) {
        return <p className="px-4 py-3 text-sm text-text-muted">No tasks</p>;
    }

    return (
        <ul className="flex flex-col px-3 py-2">
            {todos.map((todo) => (
                <li key={todo.id} className="flex items-start gap-2.5 py-1.5">
                    <Grip />
                    <Mark todo={todo} />
                    <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                            <span className={cn(
                                "min-w-0 truncate text-sm",
                                todo.status === "done" ? "text-text-muted" : "text-text-primary",
                            )}>
                                {todo.label}
                            </span>
                            {todo.estimate ? (
                                <span className="shrink-0 tabular-nums text-xs text-text-muted">{todo.estimate}</span>
                            ) : null}
                        </div>
                        {todo.detail ? (
                            <p className="mt-0.5 text-sm leading-5 text-text-muted">{todo.detail}</p>
                        ) : null}
                    </div>
                </li>
            ))}
        </ul>
    );
}
