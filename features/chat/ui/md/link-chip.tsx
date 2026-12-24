"use client";

import React from "react";
import { AgentReference, threadHref } from "@/features/agent/subagents/reference";
import { FileIcon } from "@/components/ui/file-icon";
import { Favicon } from "@/components/ui/favicon";
import { commands } from "@/lib/backend";
import { classifyHref, hrefForExternalOpen } from "@/lib/ui/external-link";
import { openProjectFile } from "@/lib/window/open-project-file";
import { cn } from "@/lib/utils";

export function ChatLinkChip({
    href,
    children,
    className,
}: {
    href?: string;
    children?: React.ReactNode;
    className?: string;
}) {
    const agent = href?.match(threadHref);
    if (agent) return <AgentReference id={agent[1]}>{children}</AgentReference>;
    const kind = classifyHref(href ?? "");
    if (!href || kind === "anchor" || kind === "blocked") {
        return <span className={cn("text-accent-text", className)}>{children}</span>;
    }

    if (kind === "file") {
        const name = href.split(/[\\/]/).pop() || href;
        return (
            <span
                className={cn("chat-link-chip cursor-pointer", className)}
                title={`${href} — click or Ctrl+click to open`}
                onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void openProjectFile(href, name);
                }}
            >
                <span className="chat-link-favicon">
                    <FileIcon name={name} className="h-3 w-3" />
                </span>
                <span className="truncate">{children || name}</span>
            </span>
        );
    }

    const openHref = hrefForExternalOpen(href);
    const isHttp = /^https?:\/\//i.test(openHref);
    return (
        <a
            href={openHref}
            className={cn("chat-link-chip cursor-pointer", className)}
            onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void commands.openUrlExternal(openHref);
            }}
        >
            {isHttp ? (
                <span className="chat-link-favicon">
                    <Favicon url={openHref} size={12} />
                </span>
            ) : null}
            <span className="truncate">{children}</span>
        </a>
    );
}
