"use client";

import { Globe20Filled } from "@fluentui/react-icons/headless/svg/globe";
import { Search20Regular } from "@fluentui/react-icons/headless/svg/search";

import React from "react";
import { Icon } from "@/components/ui/icon";
import { FileIcon } from "@/components/ui/file-icon";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { cn } from "@/lib/utils";
import { commands, getProjectPath } from "@/lib/backend";
import { countChangedLines } from "@/lib/ui/diff-count";
import { ChatPatchDiff } from "./chat-diff";
import { ActionLine, splitActionLabel } from "./action-line";
import { GeneratedMediaCard } from "./generated-media";
import { Chunk } from "../md/renderer";
import { ChatMarkdown } from "../md/view";
import { looksLikeProseMarkdown } from "../md/stream";
import { openProjectFile } from "@/lib/window/open-project-file";
import { resolveProjectFilePath } from "@/lib/path/utils";
import { TerminalCommandStep } from "./terminal-live";

import { WORKFLOW_CHUNK_TYPES, resolvePath, openFileEdit, parseGitStagePath, parseGitStatusLines, parseGitLogLines, parseGitBranchLines, parseGitDiffMeta, sameFilePath, isCoalescableFileEdit, mutationPath, isThinkChunk, taskText, sameRepeatedTask, mergeRepeatedTask, coalesceConsecutiveSameTasks, coalesceConsecutiveSameFileEdits, isSimpleSearch, searchesAreAlike, condenseSearchQueries } from "./workflow-parse";
import type { GitStatusLine, GitLogLine, GitBranchLine, WorkflowRow } from "./workflow-parse";

export function ToolContextMenu({
    children,
    copy,
    path,
}: {
    children: React.ReactNode;
    copy: string;
    path?: string;
}) {
    if (!copy && !path) return <>{children}</>;
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div className="min-w-0">{children}</div>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-44">
                {path ? (
                    <ContextMenuItem onClick={() => void openProjectFile(path)}>
                        Open
                    </ContextMenuItem>
                ) : null}
                <ContextMenuItem onClick={() => void navigator.clipboard.writeText(path || copy)}>
                    {path ? "Copy path" : "Copy"}
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** Menu body for a grouped tool call. The whole row is the trigger. */
export function MoreMenu({ items, paths }: { items: string[]; paths?: string[] }) {
    return (
        <DropdownMenuContent align="start" sideOffset={6} className="min-w-56 max-w-80">
            {items.map((item, index) => {
                const path = paths?.[index] || (item.includes("/") || item.includes("\\") ? item : undefined);
                const label = path ? path.split(/[\\/]/).pop() || path : item;
                return (
                    <DropdownMenuItem
                        key={`${item}-${index}`}
                        title={path || item}
                        onSelect={() => {
                            if (path) void openProjectFile(path);
                        }}
                    >
                        {path ? (
                            <FileIcon name={label} className="size-4 shrink-0" />
                        ) : (
                            <Icon icon={Search20Regular} className="icon-sm shrink-0" />
                        )}
                        <span className="min-w-0 truncate">{label}</span>
                    </DropdownMenuItem>
                );
            })}
        </DropdownMenuContent>
    );
}

/** Facts from a binary inspection. The row is the trigger, same as a file group. */
export function ReFactMenu({ lines, path }: { lines: string[]; path?: string }) {
    const fileName = path ? path.split(/[\\/]/).pop() || path : "";
    return (
        <DropdownMenuContent align="start" sideOffset={6} className="max-h-80 min-w-64 max-w-[28rem] overflow-y-auto">
            {path ? (
                <DropdownMenuItem title={path} onSelect={() => void openProjectFile(path)}>
                    <FileIcon name={fileName} className="size-4 shrink-0" />
                    <span className="min-w-0 truncate">{fileName}</span>
                </DropdownMenuItem>
            ) : null}
            {lines.slice(0, 40).map((line, index) => {
                const tab = line.indexOf("\t");
                const label = tab === -1 ? line : line.slice(0, tab);
                const value = tab === -1 ? "" : line.slice(tab + 1);
                return (
                    <DropdownMenuItem key={`${label}-${index}`} title={value || label}>
                        <span className="shrink-0 text-text-muted">{label}</span>
                        {value ? <span className="min-w-0 truncate font-mono">{value}</span> : null}
                    </DropdownMenuItem>
                );
            })}
        </DropdownMenuContent>
    );
}

export function groupWorkflowRows(blocks: Chunk[]): WorkflowRow[] {
    const rows: WorkflowRow[] = [];
    let stagePaths: string[] = [];
    let readFiles: { path: string; start?: number; end?: number }[] = [];
    let searchQueries: string[] = [];
    let webBlocks: Chunk[] = [];
    let writePaths: string[] = [];
    let writeCount = 0;
    let listCount = 0;
    let subagents: Chunk[] = [];

    const flushStages = () => {
        if (stagePaths.length === 0) return;
        rows.push({ kind: "git_stage_group", paths: [...stagePaths] });
        stagePaths = [];
    };
    const flushReads = () => {
        if (readFiles.length === 0) return;
        rows.push({ kind: "read_group", files: [...readFiles] });
        readFiles = [];
    };
    const flushSearches = () => {
        if (searchQueries.length === 0) return;
        rows.push({
            kind: "search_group",
            queries: [...searchQueries],
            count: searchQueries.length,
        });
        searchQueries = [];
    };
    const flushWeb = () => {
        if (webBlocks.length === 0) return;
        rows.push({ kind: "web_trail", blocks: [...webBlocks] });
        webBlocks = [];
    };
    const flushWrites = () => {
        if (writeCount === 0) return;
        rows.push({ kind: "write_group", paths: [...writePaths], count: writeCount });
        writePaths = [];
        writeCount = 0;
    };
    const flushLists = () => {
        if (listCount === 0) return;
        rows.push({ kind: "list_group", count: listCount });
        listCount = 0;
    };
    const flushSubs = () => {
        if (subagents.length === 0) return;
        if (subagents.length === 1) rows.push({ kind: "block", block: subagents[0] });
        else rows.push({ kind: "subagent_group", blocks: [...subagents] });
        subagents = [];
    };
    const flushAll = () => {
        flushStages();
        flushReads();
        flushSearches();
        flushWeb();
        flushWrites();
        flushLists();
        flushSubs();
    };

    for (const block of coalesceConsecutiveSameTasks(coalesceConsecutiveSameFileEdits(blocks))) {
        if (block.type === "subagent" || block.type === "subagent_ref") {
            flushStages();
            flushReads();
            flushSearches();
            flushWeb();
            flushWrites();
            flushLists();
            subagents.push(block);
            continue;
        }
        flushSubs();
        if (block.type === "git_operation" && block.gitOp === "stage") {
            flushReads();
            flushSearches();
            flushWeb();
            flushWrites();
            flushLists();
            const path = parseGitStagePath(block.content);
            if (path) {
                stagePaths.push(path);
                continue;
            }
        }
        if (block.type === "cat" && block.content) {
            flushStages();
            flushSearches();
            flushWeb();
            flushWrites();
            flushLists();
            readFiles.push({
                path: block.content,
                start: block.catStartLine,
                end: block.catEndLine,
            });
            continue;
        }
        if (block.type === "web_search" || block.type === "web_result" || block.type === "web_visit") {
            flushStages();
            flushReads();
            flushSearches();
            flushWrites();
            flushLists();
            webBlocks.push(block);
            continue;
        }
        if (
            (block.type === "search" || block.type === "grep" || block.type === "search_result")
            && !block.isGenerating
        ) {
            flushStages();
            flushReads();
            flushWeb();
            flushWrites();
            flushLists();
            const q = (block.query || block.content || "").trim();
            if (q) searchQueries.push(q);
            continue;
        }
        const pendingApproval =
            (block.type === "edit_pending" || block.type === "terminal_command")
            && (block.commandStatus || "pending") === "pending";
        if (pendingApproval) {
            flushAll();
            rows.push({ kind: "block", block });
            continue;
        }

        if (isCoalescableFileEdit(block)) {
            flushAll();
            rows.push({ kind: "block", block });
            continue;
        }
        if (block.type === "ls") {
            flushStages();
            flushReads();
            flushSearches();
            flushWeb();
            flushWrites();
            listCount += 1;
            continue;
        }
        flushAll();
        rows.push({ kind: "block", block });
    }
    flushAll();
    return rows;
}
