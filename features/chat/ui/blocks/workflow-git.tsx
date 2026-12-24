"use client";

import { FilePill } from "./workflow-actions";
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
import { ToolContextMenu, MoreMenu, ReFactMenu, groupWorkflowRows } from "./workflow-rows";

export function GitStatusBadge({ status }: { status: string }) {
    const letter = status.trim().charAt(0).toUpperCase() || "?";
    const label =
        letter === "A"
            ? "Added"
            : letter === "D"
              ? "Deleted"
              : letter === "M"
                ? "Modified"
                : letter === "R"
                  ? "Renamed"
                  : letter === "?" || letter === "U"
                    ? "Untracked"
                    : letter === "C"
                      ? "Copied"
                      : status.trim() || "Changed";
    const color =
        letter === "A"
            ? "text-success"
            : letter === "D"
              ? "text-error"
              : letter === "M" || letter === "R"
                ? "text-warning"
                : "text-text-muted";
    return (
        <span className={cn("ml-auto shrink-0 text-xs", color)}>{label}</span>
    );
}

export function countDiffLines(body: string): { add: number; del: number } {
    let add = 0;
    let del = 0;
    for (const line of body.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++")) add += 1;
        else if (line.startsWith("-") && !line.startsWith("---")) del += 1;
    }
    return { add, del };
}

export function GitResult({
    label,
    detail,
    add,
    del,
    children,
}: {
    label: string;
    detail?: string;
    add?: number;
    del?: number;
    children?: React.ReactNode;
}) {
    return (
        <div className="flex w-full min-w-0 flex-col gap-0.5 py-0.5">
            <ActionLine action={label} detail={detail} add={add} del={del} />
            {children}
        </div>
    );
}

export function GeneratedMediaStep({ block }: { block: Chunk }) {
    const src = (block.content || "").trim();
    if (!src && !block.mediaId && !block.commandStatus) return null;
    return (
        <GeneratedMediaCard
            mediaId={block.mediaId}
            kind={block.type === "generated_svg" ? "svg" : block.type === "generated_audio" ? "audio" : "image"}
            src={src}
            prompt={block.mediaPrompt || block.query}
            failed={block.commandStatus === "failed"}
        />
    );
}

export function GitStageGroup({ paths }: { paths: string[] }) {
    const unique = [...new Set(paths.filter(Boolean))];

    return (
        <GitResult
            label="Staged"
            detail={`${unique.length} file${unique.length === 1 ? "" : "s"}`}
        >
            <div className="flex flex-col py-0.5">
                {unique.map((path) => (
                    <button
                        key={path}
                        type="button"
                        className="flex w-fit max-w-full items-center gap-2 py-0.5 text-left text-sm text-text-secondary"
                        onClick={() => {
                            const name = path.split(/[\\/]/).pop() || path;
                            void openProjectFile(path, name);
                        }}
                    >
                        <FileIcon name={path.split(/[\\/]/).pop() || path} className="size-4 shrink-0" />
                        <span className="min-w-0 truncate">{path.split(/[\\/]/).pop() || path}</span>
                        <GitStatusBadge status="A" />
                    </button>
                ))}
            </div>
        </GitResult>
    );
}

export function GitStatusGroup({ lines }: { lines: GitStatusLine[] }) {
    const staged = lines.filter((l) => l.area === "staged");
    const unstaged = lines.filter((l) => l.area === "unstaged");
    const total = lines.length;

    return (
        <GitResult
            label="Checked status"
            detail={
                total === 0
                    ? "clean"
                    : `${total} change${total === 1 ? "" : "s"}`
            }
        >
            <div className="flex flex-col">
                {staged.length > 0 ? (
                    <div className="flex flex-col py-0.5">
                        <span className="text-xs text-text-disabled">Staged</span>
                        {staged.map((line) => (
                            <button
                                key={`staged-${line.path}`}
                                type="button"
                                className="flex w-fit max-w-full items-center gap-2 py-0.5 text-left text-sm text-text-secondary"
                                onClick={() => {
                                    const name = line.path.split(/[\\/]/).pop() || line.path;
                                    void openProjectFile(line.path, name);
                                }}
                            >
                                <FileIcon
                                    name={line.path.split(/[\\/]/).pop() || line.path}
                                    className="size-4 shrink-0"
                                />
                                <span className="min-w-0 truncate">
                                    {line.path.split(/[\\/]/).pop() || line.path}
                                </span>
                                <GitStatusBadge status={line.status} />
                            </button>
                        ))}
                    </div>
                ) : null}
                {unstaged.length > 0 ? (
                    <div className="flex flex-col py-0.5">
                        {unstaged.map((line) => (
                            <button
                                key={`unstaged-${line.path}`}
                                type="button"
                                className="flex w-fit max-w-full items-center gap-2 py-0.5 text-left text-sm text-text-secondary"
                                onClick={() => {
                                    const name = line.path.split(/[\\/]/).pop() || line.path;
                                    void openProjectFile(line.path, name);
                                }}
                            >
                                <FileIcon
                                    name={line.path.split(/[\\/]/).pop() || line.path}
                                    className="size-4 shrink-0"
                                />
                                <span className="min-w-0 truncate">
                                    {line.path.split(/[\\/]/).pop() || line.path}
                                </span>
                                <GitStatusBadge status={line.status} />
                            </button>
                        ))}
                    </div>
                ) : null}
                {lines.length === 0 ? (
                    <span className="py-0.5 text-sm text-text-muted">Clean working tree</span>
                ) : null}
            </div>
        </GitResult>
    );
}

export function GitLogGroup({ lines }: { lines: GitLogLine[] }) {
    return (
        <GitResult label="Viewed log" detail={`${lines.length} commit${lines.length === 1 ? "" : "s"}`}>
            <div className="flex flex-col gap-0.5">
                {lines.map((line) => (
                    <div
                        key={`${line.hash}-${line.subject}`}
                        className="flex flex-col gap-0.5 rounded-lg px-2 py-1.5 hover:bg-panel-hover/60"
                    >
                        <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 font-mono text-xs text-text-secondary">{line.hash}</span>
                            {line.author ? (
                                <span className="shrink-0 text-xs text-text-disabled">{line.author}</span>
                            ) : null}
                            {line.date ? (
                                <span className="ml-auto shrink-0 text-xs text-text-disabled">{line.date}</span>
                            ) : null}
                        </div>
                        <span className="text-sm text-text-primary leading-snug">{line.subject}</span>
                    </div>
                ))}
            </div>
        </GitResult>
    );
}

export function GitBranchesGroup({ lines }: { lines: GitBranchLine[] }) {
    const current = lines.find((l) => l.current);

    return (
        <GitResult label="Branches" detail={current?.name}>
            <div className="flex flex-col gap-0.5">
                {lines.map((line) => (
                    <div
                        key={line.name}
                        className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-panel-hover/60"
                    >
                        <span
                            className={cn(
                                "h-1.5 w-1.5 shrink-0 rounded-full",
                                line.current ? "bg-success" : "bg-text-disabled/40",
                            )}
                        />
                        <span
                            className={cn(
                                "min-w-0 truncate text-sm",
                                line.current ? "text-text-primary" : "text-text-secondary",
                                line.remote && "text-text-muted",
                            )}
                        >
                            {line.name}
                        </span>
                        {line.current ? (
                            <span className="ml-auto shrink-0 text-xs text-text-disabled">current</span>
                        ) : null}
                    </div>
                ))}
            </div>
        </GitResult>
    );
}

export function GitDiffGroup({
    file,
    scope,
    body,
}: {
    file?: string;
    scope?: string;
    body: string;
}) {
    const { add, del } = countDiffLines(body);
    const fileName = file?.split(/[\\/]/).pop();
    const label = file
        ? "Looked at changes"
        : scope === "staged"
          ? "Looked at staged changes"
          : "Looked at changes";

    return (
        <GitResult label={label} detail={fileName} add={add} del={del}>
            <div className="flex flex-col">
                {file ? <FilePill path={file} /> : null}
                {body.trim() ? <ChatPatchDiff body={body} /> : null}
            </div>
        </GitResult>
    );
}

export function formatReadTarget(file: {
    path: string;
    start?: number;
    end?: number;
}): string {
    const range =
        file.start && file.end
            ? `:${file.start}-${file.end}`
            : file.start
              ? `:${file.start}`
              : "";
    return `${file.path}${range}`;
}

export function estimateReadTokens(files: { path: string; start?: number; end?: number }[]): number {
    return files.reduce((sum, file) => {
        if (file.start && file.end && file.end >= file.start) {
            return sum + Math.max(400, (file.end - file.start + 1) * 40);
        }
        return sum + 2400;
    }, 0);
}

export function formatTokenCount(tokens: number): string {
    if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
    return String(tokens);
}

export function ReadGroup({
    files,
    tokens,
}: {
    files: { path: string; start?: number; end?: number }[];
    tokens?: number;
}) {
    const unique = files.filter((f) => f.path);
    const tokenCount = tokens ?? estimateReadTokens(unique);
    return (
        <div className="flex flex-col gap-0.5 py-0.5">
            {unique.map((file, i) => (
                <ToolContextMenu key={`${file.path}-${i}`} copy={file.path} path={file.path}>
                    <ActionLine
                        action="Read"
                        detail={formatReadTarget(file)}
                        title={file.path}
                        onClick={() => void openProjectFile(file.path)}
                    />
                </ToolContextMenu>
            ))}
            {unique.length > 0 ? (
                <div className="py-0.5 chat-text text-text-muted">
                    {unique.length} file{unique.length === 1 ? "" : "s"} read
                    {" · "}
                    {formatTokenCount(tokenCount)} tokens
                </div>
            ) : null}
        </div>
    );
}
