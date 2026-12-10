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
import { ToolContextMenu, MoreMenu, ReFactMenu, groupWorkflowRows } from "./workflow-rows";
import { GitStatusBadge, countDiffLines, GitResult, GeneratedMediaStep, GitStageGroup, GitStatusGroup, GitLogGroup, GitBranchesGroup, GitDiffGroup, formatReadTarget, estimateReadTokens, formatTokenCount, ReadGroup } from "./workflow-git";

export function getWorkflowActionConfig(block: Chunk, isActive?: boolean) {
    const inFlight = isActive ?? block.isGenerating;
    switch (block.type) {
        case "think":
        case "thought":
            return {
                label: inFlight ? "Thinking" : "Thought",
                expandable: true,
                content: block.content,
            };
        case "search":
            return {
                label: inFlight ? "Searching" : "Searched",
                query: block.query || block.content,
                expandable: !!block.content && block.content !== block.query,
                content: block.content,
            };
        case "search_result":
            return {
                label: "Searched",
                query: block.query,
                expandable: !!block.content,
                content: block.content,
            };
        case "web_search":
        case "web_result": {
            const hits = (block.content || "")
                .split("---")
                .map((part) => {
                    const urlMatch = part.match(/URL:\s*(.+)/);
                    return urlMatch?.[1]?.trim() || "";
                })
                .filter(Boolean);
            return {
                label: block.type === "web_result" || !block.isGenerating ? "Searched web" : "Searching web",
                query: block.query,
                expandable: !!block.content,
                content: block.content,
                resultUrls: hits.slice(0, 5),
            };
        }
        case "browse_session":
            return {
                label: inFlight ? "Opening" : "Opened",
                query: block.visitTitle || block.visitUrl || "page",
                expandable: false,
            };
        case "web_visit":
            return {
                label: block.isGenerating ? "Visiting" : "Visited",
                query: block.visitHost || block.visitTitle || block.content,
                file: undefined,
                expandable: false,
                faviconUrl: block.visitUrl || block.visitHost,
                onClick: () => {
                    const href = block.visitUrl;
                    if (href) void commands.openUrlExternal(href);
                },
            };
        case "inspect_runtime": {
            const url = (block.query || "").trim();
            let detail = url;
            try {
                if (url) {
                    const parsed = new URL(url);
                    detail = `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
                }
            } catch {
                /* keep raw url */
            }
            const kind = (block.inspectKind || "").trim();
            return {
                label: inFlight ? "Inspecting" : "Inspected",
                query: detail || kind || "runtime",
                expandable: !!block.content?.trim(),
                content: block.content,
                chromiumIcon: true,
            };
        }
        case "plugin_call":
            return {
                label: block.pluginLabel || "Plugin",
                query: block.pluginToolkit,
                expandable: false,
                content: block.content,
            };
        case "generated_svg":
        case "generated_image":
        case "generated_audio":
            return {
                label: block.isGenerating
                    ? `Generating ${block.type === "generated_svg" ? "SVG" : block.type === "generated_audio" ? "audio" : "image"}`
                    : `Generated ${block.type === "generated_svg" ? "SVG" : block.type === "generated_audio" ? "audio" : "image"}`,
                expandable: true,
                content: block.content,
            };
        case "subagent":
        case "subagent_ref":
            return {
                label: "Spawned",
                query: block.query || "agent",
                expandable: false,
                content: block.content,
            };
        case "grep":
            return {
                label: inFlight ? "Grepping" : "Grepped",
                query: block.query || block.content,
                expandable: !!block.content,
                content: block.content,
            };
        case "cat":
            return {
                label: "Read",
                file: block.content,
                expandable: false,
                onClick: () => {
                    if (block.content) {
                        void openProjectFile(block.content);
                    }
                },
            };
        case "ls":
            return {
                label: "Listed",
                query: (block.content || "").trim() === "." ? "project" : (block.content || "").split(/[\\/]/).pop(),
                expandable: false,
            };
        case "create_file":
            return {
                label: "Created",
                file: block.content,
                expandable: false,
            };
        case "mkdir":
            return {
                label: "Created directory",
                file: block.content,
                expandable: false,
            };
        case "delete_file":
            return {
                label: "Deleted",
                file: block.content,
                expandable: false,
            };
        case "rename_file":
            return {
                label: "Renamed",
                query: block.content,
                expandable: false,
            };
        case "rename_chat":
            return {
                label: "Renamed chat",
                query: block.content,
                expandable: false,
            };
        case "edit": {
            const file = block.file || "";
            return {
                label: block.isGenerating ? "Editing" : "Edited",
                file,
                expandable: false,
                original: block.original,
                replacement: block.replacement,
            };
        }
        case "edit_pending": {
            const file = block.file || "";
            const label =
                block.commandStatus === "applied"
                    ? "Edited"
                    : block.commandStatus === "rejected"
                        ? "Rejected edit"
                        : block.commandStatus === "cancelled"
                            ? "Cancelled edit"
                            : "Proposed edit";
            return {
                label,
                file,
                expandable: false,
                original: block.original,
                replacement: block.replacement,
            };
        }
        case "terminal_command":
        case "run":
            return {
                label:
                    block.commandStatus === "pending"
                        ? "Awaiting approval"
                        : block.commandStatus === "background"
                          ? "Running in background"
                          : "Ran",
                query: block.command || block.content,
                expandable: !!block.content && block.content.trim() !== block.command?.trim(),
                content: block.content ? block.content.replace(block.command || "", "").trim() : "",
                commandId: block.commandId,
                commandStatus: block.commandStatus,
                commandReason: block.commandReason,
            };
        case "git_operation": {
            const op = block.gitOp ?? "git";
            const status = block.gitStatus ?? "completed";
            const stagePath = op === "stage" ? parseGitStagePath(block.content) : null;
            const statusLines = op === "status" ? parseGitStatusLines(block.content) : [];
            const logLines = op === "log" ? parseGitLogLines(block.content) : [];
            const branchLines = op === "branches" ? parseGitBranchLines(block.content) : [];
            const diffMeta = op === "diff" ? parseGitDiffMeta(block.content) : null;
            const label =
                status === "running"
                    ? `${op}…`
                    : status === "error"
                        ? `${op} failed`
                        : status === "pending"
                            ? `Awaiting approval`
                            : op === "fetch"
                                ? "Fetched"
                                : op === "status"
                                    ? "Git status"
                                    : op === "log"
                                        ? "Git log"
                                        : op === "diff"
                                            ? "Looked at changes"
                                            : op === "branches"
                                                ? "Branches"
                                                : op === "stage"
                                                    ? "Staged"
                                                    : op === "commit"
                                                        ? "Committed"
                                                        : `Git ${op}`;
            return {
                label,
                file: stagePath ?? diffMeta?.file ?? undefined,
                query:
                    op === "stage" ||
                    op === "status" ||
                    op === "log" ||
                    op === "branches" ||
                    op === "diff"
                        ? undefined
                        : block.content?.trim() || undefined,
                expandable:
                    op !== "stage" &&
                    op !== "status" &&
                    op !== "log" &&
                    op !== "branches" &&
                    op !== "diff" &&
                    Boolean(block.content && block.content.length > 80),
                content: block.content,
                icon: status === "running" ? "refresh" : "git-branch",
                gitStatusLines: statusLines.length > 0 ? statusLines : undefined,
                gitLogLines: logLines.length > 0 ? logLines : undefined,
                gitBranchLines: branchLines.length > 0 ? branchLines : undefined,
                gitDiffMeta: diffMeta?.body || diffMeta?.file ? diffMeta : undefined,
            };
        }
        case "re_view":
            return {
                label: "Inspected",
                query: block.query,
                file: block.file,
                expandable: false,
                content: block.content,
            };
        default:
            return null;
    }
}

export function isRenderableWorkflowBlock(block: Chunk, isActive?: boolean) {
    if (block.type === "browse_session") return true;
    if (block.type === "status") return false;
    if (block.type === "tool_result") return true;
    if ((block.type === "think" || block.type === "thought") && !block.content?.trim() && !isActive) return false;
    return getWorkflowActionConfig(block, isActive) !== null;
}


export function FilePill({ path, onClick }: { path: string; onClick?: () => void }) {
    const fileName = path.split(/[\\/]/).pop() || path;
    const handleOpen = onClick ?? (() => { void openProjectFile(path, fileName); });
    return (
        <span
            role="button"
            tabIndex={0}
            onClick={handleOpen}
            onAuxClick={(e) => {
                if (e.button === 1) handleOpen();
            }}
            onKeyDown={(e) => { if (e.key === "Enter") handleOpen(); }}
            className={cn(
                "inline-flex min-w-0 max-w-[200px] items-center truncate chat-text font-normal text-text-secondary",
                "cursor-pointer hover:text-text-primary",
            )}
        >
            {fileName}
        </span>
    );
}

export function reViewVerb(tool?: string): string {
    switch (tool) {
        case "catalog":
            return "Checked";
        case "identify":
            return "Identified";
        case "strings":
            return "Read";
        case "disassemble":
            return "Disassembled";
        case "functions":
            return "Listed";
        case "callgraph":
            return "Mapped";
        case "extract":
            return "Extracted";
        default:
            return "Inspected";
    }
}

export function ActionItem({
    block,
    isFileEditResolved,
}: {
    block: Chunk;
    isFileEditResolved?: (file: string, replacement?: string) => boolean;
}) {
    const config = getWorkflowActionConfig(block);

    const isThink = block.type === "think" || block.type === "thought";
    const isEdit = block.type === "edit";

    const editStats = React.useMemo(() => {
        if (!isEdit || block.isGenerating) return null;
        return countChangedLines(block.original || "", block.replacement || "");
    }, [isEdit, block.original, block.replacement, block.isGenerating]);

    if (!config) return null;

    if (block.type === "re_view") {
        const file = block.file || "";
        const lines = (block.content || "").split("\n").map((line) => line.trim()).filter(Boolean);
        const verb = reViewVerb(block.command);
        return (
            <ActionLine
                action={verb}
                detail={block.query || file.split(/[\\/]/).pop() || "binary"}
                menu={lines.length > 0 ? <ReFactMenu lines={lines} path={file || undefined} /> : undefined}
            />
        );
    }

    if (block.type === "terminal_command") {
        return <TerminalCommandStep block={block} />;
    }

    if (block.type === "edit_pending" && (block.commandStatus || "pending") === "pending") {
        // Edit approval cards live in TurnWorkflowSummary.
        return (
            <ActionLine
                action="Pending"
                detail={(block.file || "").split(/[\\/]/).pop() || "file"}
            />
        );
    }

    if (block.type === "generated_svg" || block.type === "generated_image" || block.type === "generated_audio") {
        return <GeneratedMediaStep block={block} />;
    }

    if (block.type === "git_operation" && block.gitOp === "status" && config.gitStatusLines?.length) {
        return <GitStatusGroup lines={config.gitStatusLines} />;
    }

    if (block.type === "git_operation" && block.gitOp === "log" && config.gitLogLines?.length) {
        return <GitLogGroup lines={config.gitLogLines} />;
    }

    if (block.type === "git_operation" && block.gitOp === "branches" && config.gitBranchLines?.length) {
        return <GitBranchesGroup lines={config.gitBranchLines} />;
    }

    if (block.type === "git_operation" && block.gitOp === "diff" && config.gitDiffMeta) {
        return (
            <GitDiffGroup
                file={config.gitDiffMeta.file}
                scope={config.gitDiffMeta.scope}
                body={config.gitDiffMeta.body}
            />
        );
    }

    if (block.type === "git_operation" && block.gitOp === "stage" && config.file) {
        return (
            <GitResult label="Staged" detail={config.file.split(/[\\/]/).pop()}>
                <div className="flex min-w-0 items-center gap-2 py-0.5">
                    <FilePill path={config.file} />
                    <GitStatusBadge status="A" />
                </div>
            </GitResult>
        );
    }

    if (block.type === "git_operation") {
        const content = (config.content || "").trim();
        const fileLabel = config.file?.split(/[\\/]/).pop();
        return (
            <GitResult label={config.label} detail={fileLabel}>
                {content ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-sm text-text-secondary">
                        {content}
                    </pre>
                ) : null}
            </GitResult>
        );
    }

    if (block.type === "subagent" || block.type === "subagent_ref") {
        const name = block.query || "agent";
        const id = block.file || name;
        return (
            <ActionLine
                action="Thread"
                detail={name.length > 40 ? `${name.slice(0, 40).trimEnd()}…` : name}
                onClick={() => {
                    void import("@/features/agent/subagents/store").then(({ upsertSubagent }) => {
                        upsertSubagent({
                            id,
                            title: name.length > 40 ? `${name.slice(0, 40).trimEnd()}…` : name,
                            agent: name,
                            activity: "Working…",
                            status: (block.commandStatus as "running" | "done" | "error" | "pending") || "running",
                        });
                        window.dispatchEvent(new CustomEvent("shape-open-subagent", { detail: { id } }));
                    });
                }}
            />
        );
    }

        const useMarkdown =
        isThink
        || block.type === "search_result"
        || block.type === "web_result"
        || block.type === "inspect_runtime"
        || (block.type === "search" && !!config.content && looksLikeProseMarkdown(config.content));

    const editResolved = isEdit && block.file
        ? (isFileEditResolved?.(block.file, block.replacement) ?? false)
        : false;

    const lead = splitActionLabel(isEdit && editResolved ? "Applied" : config.label);
    const queryText = config.query
        ? String(config.query).length > 60
            ? `${String(config.query).slice(0, 60)}…`
            : String(config.query)
        : "";
    const fileLabel = config.file?.split(/[\\/]/).pop() || "";
    const detail = [lead.detail, queryText, fileLabel].filter(Boolean).join(" ");
    const favicons = [
        ...("faviconUrl" in config && config.faviconUrl ? [String(config.faviconUrl)] : []),
        ...("resultUrls" in config && Array.isArray(config.resultUrls) ? config.resultUrls : []),
    ];

    const copyText = config.file || (config.query ? String(config.query) : config.content || "");
    return (
        <ToolContextMenu copy={copyText} path={config.file}>
        <ActionLine
            action={lead.action}
            detail={detail || undefined}
            add={!editResolved ? editStats?.add ?? 0 : 0}
            del={!editResolved ? editStats?.del ?? 0 : 0}
            defaultOpen
            favicons={favicons}
            icon={
                "chromiumIcon" in config && config.chromiumIcon ? (
                    <Icon icon={Globe20Filled} className="text-text-muted" />
                ) : undefined
            }
            onClick={
                !config.expandable && (isEdit || config.onClick)
                    ? () => {
                          if (isEdit && block.file) {
                              openFileEdit(block.file, block.original || "", block.replacement || "", editResolved);
                              return;
                          }
                          config.onClick?.();
                      }
                    : undefined
            }
        >
            {config.expandable && config.content ? (
                <div
                    className={cn(
                        "mb-1 mt-1 chat-text",
                        isThink
                            ? "leading-relaxed text-text-muted"
                            : useMarkdown
                              ? "font-sans"
                              : "overflow-x-auto whitespace-pre-wrap font-mono chat-text text-text-secondary",
                    )}
                >
                    {useMarkdown ? <ChatMarkdown content={config.content || ""} /> : config.content}
                </div>
            ) : null}
        </ActionLine>
        </ToolContextMenu>
    );
}
