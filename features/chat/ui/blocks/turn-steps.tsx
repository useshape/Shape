"use client";

import { ChevronRight20Regular } from "@fluentui/react-icons/headless/svg/chevron-right";
import { Edit20Regular } from "@fluentui/react-icons/headless/svg/edit";



import React, { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "@/components/ui/icon";


import { cn } from "@/lib/utils";
import type { Chunk } from "../md/renderer";
import { openProjectFile } from "@/lib/window/open-project-file";
import { commands } from "@/lib/backend/commands";
import { Collapse } from "./collapse";
import { TerminalCommandStep } from "./terminal-live";
import {
    ActionItem,
    GitStageGroup,
    MoreMenu,
    condenseSearchQueries,
    groupWorkflowRows,
    isSimpleSearch,
    coalesceConsecutiveSameFileEdits,
    coalesceConsecutiveSameTasks,
    isRenderableWorkflowBlock,
    parseGitStagePath,
    GeneratedMediaStep,
} from "./workflow";
import { humanizePluginActionName } from "@/lib/plugins/logos";
import { PluginActivityCard } from "./plugin-card";
import { parseWebSearchHits, WebSearchBlock, WebSearchTrail } from "./search";
import { countChangedLines } from "@/lib/ui/diff-count";
import { ChatEditDiff } from "./chat-diff";
import { ActionLine, splitActionLabel } from "./action-line";
import { joinThoughtLines } from "@/lib/chat/thought-text";
import { PluginLogo } from "@/components/ui/plugin-logo";
import { ApprovalCard } from "./approval";
import { humanizeToolName } from "@/lib/mcp/oauth";
import { BrowseChatCard } from "./browse-frame";
import { upsertSubagent } from "@/features/agent/subagents/store";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";

export function estimateThoughtSeconds(content: string): number {
    const words = content.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 12));
}

export function fileName(path: string): string {
    return path.split(/[\\/]/).pop() || path;
}

/** Action word bright; detail muted — no chip / full-line highlight. */
export function GroupActionLabel({
    action,
    detail,
    path,
    items,
    paths,
}: {
    action: string;
    detail?: string | null;
    path?: string;
    items?: string[];
    paths?: string[];
}) {
    const list = items && items.length > 1 ? items : null;
    return (
        <ActionLine
            action={action}
            detail={detail}
            menu={list ? <MoreMenu items={list} paths={paths} /> : undefined}
            onClick={!list && path ? () => void openProjectFile(path) : undefined}
        />
    );
}

export function groupDetail(names: string[]): string | null {
    const unique = [...new Set(names.map(fileName).filter(Boolean))];
    if (unique.length === 0) return null;
    if (unique.length === 1) return unique[0]!;
    return `${unique[0]} and more`;
}

export function openSpawnedAgent(block: Chunk) {
    const name = block.query || "Thread";
    const id = block.file || name;
    upsertSubagent({
        id,
        title: name,
        agent: name,
        model: block.command,
        activity: "Working…",
        task: block.type === "subagent_ref" ? block.content : undefined,
        transcript: block.type === "subagent" ? block.content : undefined,
        status: (block.commandStatus as "running" | "done" | "error" | "pending") || "running",
    });
    window.dispatchEvent(new CustomEvent("shape-open-subagent", { detail: { id } }));
}

function SubagentGrip() {
    return (
        <span aria-hidden className="grid w-3 shrink-0 grid-cols-2 gap-0.5 text-text-muted/70">
            {Array.from({ length: 6 }, (_, i) => (
                <span key={i} className="size-[3px] rounded-full bg-current" />
            ))}
        </span>
    );
}

export function SubagentMenu({ blocks }: { blocks: Chunk[] }) {
    return (
        <ul className="flex flex-col py-0.5">
            {blocks.map((block, index) => {
                const status = block.commandStatus || "running";
                const done = status === "done" || status === "completed";
                const failed = status === "error" || status === "failed" || status === "cancelled";
                const active = !done && !failed;
                const label = (block.query || "Subagent").trim();
                return (
                    <li key={`${block.type}-${block.file || label}-${index}`}>
                        <button
                            type="button"
                            onClick={() => openSpawnedAgent(block)}
                            className="flex w-full items-center gap-2.5 rounded-md py-1 text-left hover:bg-surface-2"
                        >
                            <SubagentGrip />
                            <span
                                aria-hidden
                                className={cn(
                                    "grid size-4 shrink-0 place-items-center rounded-full border",
                                    done
                                        ? "border-accent bg-accent text-white"
                                        : failed
                                          ? "border-error"
                                          : active
                                            ? "border-accent"
                                            : "border-white/30",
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
                            <span className={cn("min-w-0 flex-1 truncate text-sm", done ? "text-text-muted" : "text-text-primary")}>
                                {label}
                            </span>
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

export function SubagentRow({ block }: { block: Chunk }) {
    return <SubagentMenu blocks={[block]} />;
}

export function SubagentSpawnGroup({ blocks }: { blocks: Chunk[] }) {
    return <SubagentMenu blocks={blocks} />;
}

export function editDelta(block: Chunk): { add: number; del: number } {
    return countChangedLines(block.original || "", block.replacement || "");
}

export function isLintCommand(cmd: string): boolean {
    const lower = cmd.toLowerCase();
    return (
        lower.includes("eslint")
        || lower.includes("read_lints")
        || lower.includes("npm run lint")
        || lower.includes("cargo clippy")
        || lower.includes("tsc --noemit")
        || lower.includes("tsc -p")
    );
}

export function lintStatusFromOutput(output: string): "clean" | "errors" | null {
    const trimmed = output.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (
        lower.includes("no linter errors")
        || lower.includes("0 errors")
        || lower.includes("✓ no problems")
        || /no problems found/i.test(trimmed)
    ) {
        return "clean";
    }
    if (lower.includes("error") || lower.includes("✖")) return "errors";
    return null;
}

export function computeTurnStats(blocks: Chunk[]) {
    const readFiles = new Set<string>();
    let searches = 0;
    const editedFiles = new Set<string>();
    let commands = 0;
    let linesAdded = 0;
    let linesRemoved = 0;
    const stagedPaths: string[] = [];
    let lintChecks = 0;
    let lintClean = false;

    for (const block of blocks) {
        switch (block.type) {
            case "cat":
                if (block.content) readFiles.add(block.content);
                break;
            case "search":
            case "grep":
            case "search_result":
            case "web_search":
            case "web_result":
            case "web_visit":
            case "inspect_runtime":
                searches += 1;
                break;
            case "edit":
                if (block.file) {
                    editedFiles.add(block.file);
                    const { add, del } = editDelta(block);
                    linesAdded += add;
                    linesRemoved += del;
                }
                break;
            case "edit_pending":
                if (block.file && block.commandStatus === "applied") {
                    editedFiles.add(block.file);
                    const { add, del } = editDelta(block);
                    linesAdded += add;
                    linesRemoved += del;
                }
                break;
            case "create_file":
            case "mkdir":
            case "delete_file":
            case "rename_file":
                if (block.content) editedFiles.add(block.content);
                break;
            case "terminal_command":
            case "run": {
                commands += 1;
                const cmd = (block.command || block.content || "").trim();
                if (isLintCommand(cmd)) {
                    lintChecks += 1;
                    const status = lintStatusFromOutput(block.content || "");
                    if (status === "clean") lintClean = true;
                }
                break;
            }
            case "git_operation":
                if (block.gitOp === "stage") {
                    const path = parseGitStagePath(block.content);
                    if (path) stagedPaths.push(path);
                }
                break;
            default:
                break;
        }
    }

    return {
        reads: readFiles.size,
        searches,
        editFileCount: editedFiles.size,
        commands,
        linesAdded,
        linesRemoved,
        stagedCount: [...new Set(stagedPaths)].length,
        lintChecks,
        lintClean,
    };
}

export function ThoughtScroller({ children }: { children: React.ReactNode }) {
    return (
        <div className="relative mt-1 max-h-28">
            <div className="max-h-28 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div className="whitespace-pre-wrap py-3 chat-text leading-relaxed text-text-muted">
                    {children}
                </div>
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-5 bg-gradient-to-b from-[var(--panel)] to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-[var(--panel)] to-transparent" />
        </div>
    );
}

export function ThoughtStep({
    content,
    isActive,
}: {
    content: string;
    isActive?: boolean;
}) {
    const trimmed = joinThoughtLines(content).trim();
    if (!trimmed) return null;
    if (isActive) return null;
    // One-line thoughts between tool calls are the think/check flicker. Keep a real pass.
    if (trimmed.length < 80) return null;

    const expandable = trimmed.length >= 80;
    const detail = trimmed.length < 40 ? "briefly" : `${estimateThoughtSeconds(trimmed)}s`;
    return (
        <ActionLine action="Thought" detail={detail}>
            {expandable ? <ThoughtScroller>{trimmed}</ThoughtScroller> : null}
        </ActionLine>
    );
}

export function WorkflowEditPreview({
    original,
    replacement,
    flush,
}: {
    original: string;
    replacement: string;
    flush?: boolean;
}) {
    return <ChatEditDiff original={original} replacement={replacement} flush={flush} />;
}

/**
 * Approval card for a staged file edit (require-edit-approval mode):
 * header with filename and +/− counts, expandable diff preview, Skip / Accept.
 */
export function EditApprovalRow({ block }: { block: Chunk }) {
    const [localStatus, setLocalStatus] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [diffOpen, setDiffOpen] = useState(false);
    const { add, del } = editDelta(block);
    const file = block.file || "";

    const resolve = useCallback(
        (approved: boolean) => {
            if (!block.commandId || isProcessing) return;
            setIsProcessing(true);
            void commands
                .resolveEditApproval(block.commandId, approved)
                .then(() => setLocalStatus(approved ? "applied" : "rejected"))
                .catch(() => { /* backend upsert corrects the card */ })
                .finally(() => setIsProcessing(false));
        },
        [block.commandId, isProcessing],
    );

    // Backend resolution (or another window) flips the card instantly.
    useEffect(() => {
        if (!block.commandId) return;
        let disposed = false;
        const unlistenPromise = listen<{ id?: string; approved?: boolean }>(
            "agent-edit-resolved",
            (event) => {
                if (disposed || event.payload?.id !== block.commandId) return;
                setLocalStatus(event.payload?.approved ? "applied" : "rejected");
            },
        );
        return () => {
            disposed = true;
            void unlistenPromise.then((unlisten) => unlisten()).catch(() => { /* ignore */ });
        };
    }, [block.commandId]);

    const status = localStatus ?? block.commandStatus ?? "pending";
    if (status !== "pending") {
        return (
            <ActionLine
                action={status === "applied" ? "Edited" : "Rejected"}
                detail={fileName(file)}
            />
        );
    }

    return (
        <ApprovalCard
            icon={<Icon icon={Edit20Regular} className="text-text-muted" />}
            title={
                <button
                    type="button"
                    onClick={() => setDiffOpen((v) => !v)}
                    className="group/line flex min-w-0 items-center gap-1.5 text-left chat-text font-normal text-text-muted"
                >
                    <span className="text-text-secondary group-hover/line:text-text-primary">Edit</span>
                    <span className="min-w-0 truncate text-text-muted">{fileName(file)}</span>
                    {add > 0 || del > 0 ? (
                        <span className="flex shrink-0 items-center gap-1 tabular-nums">
                            {add > 0 ? <span className="text-success">+{add}</span> : null}
                            {del > 0 ? <span className="text-error">-{del}</span> : null}
                        </span>
                    ) : null}
                    <Icon
                        icon={ChevronRight20Regular}
                        className={cn(
                            "shrink-0 text-text-muted icon-sm opacity-0 transition-[opacity,transform] duration-[var(--transition-fast)] ease-[var(--ease-out)] group-hover/line:opacity-100",
                            diffOpen && "rotate-90",
                        )}
                    />
                </button>
            }
            isProcessing={isProcessing}
            onSkip={() => resolve(false)}
            onAccept={() => resolve(true)}
            skipLabel="Skip"
            acceptLabel="Accept"
        >
            <Collapse open={diffOpen}>
                <WorkflowEditPreview
                    original={block.original || ""}
                    replacement={block.replacement || ""}
                    flush
                />
            </Collapse>
        </ApprovalCard>
    );
}

/** Applied (previously gated) edit — same presentation as a normal edit row. */
export function StepRowAppliedEdit({ block }: { block: Chunk }) {
    const { add, del } = editDelta(block);
    const file = block.file || "";
    return (
        <ActionLine action="Edited" detail={fileName(file)} add={add} del={del}>
            {add > 0 || del > 0 ? (
                <WorkflowEditPreview
                    original={block.original || ""}
                    replacement={block.replacement || ""}
                />
            ) : null}
        </ActionLine>
    );
}

export function PluginCallStep({ block }: { block: Chunk }) {
    const [localStatus, setLocalStatus] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const status = localStatus ?? block.commandStatus ?? "ok";
    const toolkit = block.pluginToolkit || "";
    const slug = block.pluginSlug || "";
    const label = humanizePluginActionName(slug, block.pluginLabel) || "Plugin";
    const discovery = slug === "plugin_list" || slug === "plugin_search" || slug === "plugin_tools";

    useEffect(() => {
        if (status !== "pending" || !block.commandId) return;
        let disposed = false;
        const unlistenPromise = listen<{ id?: string; approved?: boolean }>(
            "agent-command-resolved",
            (event) => {
                if (disposed || event.payload?.id !== block.commandId) return;
                setLocalStatus(event.payload?.approved ? "ok" : "rejected");
            },
        );
        return () => {
            disposed = true;
            void unlistenPromise.then((unlisten) => unlisten()).catch(() => undefined);
        };
    }, [status, block.commandId]);

    const handleAccept = useCallback(() => {
        if (!block.commandId || isProcessing) return;
        setIsProcessing(true);
        void commands
            .approveTerminalCommand(block.commandId)
            .then(() => setLocalStatus("ok"))
            .catch(() => setLocalStatus("error"))
            .finally(() => setIsProcessing(false));
    }, [block.commandId, isProcessing]);

    const handleReject = useCallback(() => {
        if (!block.commandId || isProcessing) return;
        setIsProcessing(true);
        void commands
            .rejectTerminalCommand(block.commandId)
            .then(() => setLocalStatus("rejected"))
            .catch(() => setLocalStatus("error"))
            .finally(() => setIsProcessing(false));
    }, [block.commandId, isProcessing]);

    if (discovery || status !== "pending") {
        const lead = splitActionLabel(label);
        const failed = status === "error" || status === "rejected" || status === "cancelled";
        return (
            <ActionLine
                action={failed ? "Failed" : lead.action}
                detail={failed ? lead.detail || label : lead.detail}
            />
        );
    }

    return (
        <PluginActivityCard
            toolkit={toolkit}
            slug={slug}
            label={label}
            body={block.content || ""}
            status={status}
            pending={status === "pending"}
            busy={isProcessing}
            onAllow={handleAccept}
            onReject={handleReject}
        />
    );
}

export function StepRow({ block, conversationId }: { block: Chunk; conversationId?: string | null }) {
    if (block.type === "browse_session") {
        let image = "";
        let x: number | undefined;
        let y: number | undefined;
        let consoleLines: string[] | undefined;
        try {
            const parsed = JSON.parse(block.content || "") as {
                image?: string;
                x?: number;
                y?: number;
                console?: string[];
            };
            image = parsed.image || "";
            x = parsed.x;
            y = parsed.y;
            consoleLines = parsed.console;
        } catch {
            image = "";
        }
        return (
            <div className="py-0.5">
                <div className="mt-1.5">
                    <BrowseChatCard
                        url={block.visitUrl}
                        title={block.visitTitle}
                        status={block.commandStatus}
                        image={image}
                        x={x}
                        y={y}
                        consoleLines={consoleLines}
                        followLive={Boolean(block.isGenerating)}
                        conversationId={conversationId}
                    />
                </div>
            </div>
        );
    }

    if (block.type === "think" || block.type === "thought") {
        return <ThoughtStep content={block.content || ""} isActive={block.isGenerating} />;
    }

    if (block.type === "tool_result") {
        const raw = block.content || "";
        const mcp = raw.match(/^\[MCP\s+([^\]]+)\]/i)?.[1]?.trim();
        if (mcp) {
            const label = humanizeToolName(mcp.replace(/^mcp__/i, "").replace(/__/g, " "));
            return <ActionLine action="Called" detail={label} />;
        }
        const summary = raw.replace(/\s+/g, " ").trim().slice(0, 72);
        return (
            <ActionLine
                action="Ran"
                detail={summary ? `${summary}${raw.length > 72 ? "…" : ""}` : "tool"}
                defaultOpen
            >
                {raw.trim() ? (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-sm text-text-secondary">
                        {raw}
                    </pre>
                ) : null}
            </ActionLine>
        );
    }

    if (block.type === "plugin_call") {
        return <PluginCallStep block={block} />;
    }

    if (block.type === "generated_svg" || block.type === "generated_image" || block.type === "generated_audio") {
        return <GeneratedMediaStep block={block} />;
    }

    if (block.type === "cat") {
        const path = block.content || "";
        const fileName = path.split(/[\\/]/).pop() || path;
        return (
            <ActionLine
                action="Read"
                detail={fileName || "file"}
                onClick={() => path && void openProjectFile(path)}
            />
        );
    }

    if (block.type === "subagent" || block.type === "subagent_ref") {
        return <SubagentRow block={block} />;
    }

    if (block.type === "grep") {
        const q = (block.query || block.content || "").trim();
        return <ActionLine action="Grepped" detail={q} />;
    }

    if (block.type === "search" || block.type === "search_result") {
        const q = (block.query || block.content || "").trim();
        return <ActionLine action="Searched" detail={q} />;
    }

    if (block.type === "inspect_runtime") {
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
        if (!detail) detail = (block.inspectKind || "runtime").trim();
        return (
            <ActionLine
                action={block.isGenerating ? "Inspecting" : "Inspected"}
                detail={detail}
            />
        );
    }

    if (block.type === "web_search" || block.type === "web_result") {
        return (
            <WebSearchBlock
                query={(block.query || "").trim()}
                results={parseWebSearchHits(block.content || "")}
                isActive={block.isGenerating}
            />
        );
    }

    if (block.type === "web_visit") {
        const host = block.visitHost || block.visitTitle || block.content || "";
        const url = block.visitUrl || block.visitHost || "";
        return (
            <ActionLine
                action={block.isGenerating ? "Visiting" : "Visited"}
                detail={host}
                favicons={url ? [url] : undefined}
                shimmer={false}
                onClick={block.visitUrl ? () => void commands.openUrlExternal(block.visitUrl!) : undefined}
            />
        );
    }

    if (block.type === "edit" && block.file) {
        const { add, del } = editDelta(block);
        const file = block.file;
        return (
            <ActionLine action="Edited" detail={fileName(file)} add={add} del={del}>
                {add > 0 || del > 0 ? (
                    <WorkflowEditPreview
                        original={block.original || ""}
                        replacement={block.replacement || ""}
                    />
                ) : null}
            </ActionLine>
        );
    }

    if (block.type === "terminal_command" || block.type === "run") {
        const cmd = (block.command || block.content || "").trim();
        const finishedFine =
            !block.commandStatus
            || block.commandStatus === "completed"
            || block.commandStatus === "background";
        if (finishedFine && !block.isGenerating && isLintCommand(cmd)) {
            const status = lintStatusFromOutput(block.content || "");
            if (status === "clean") {
                return <ActionLine action="Checked" detail="no linter errors" />;
            }
            if (status === "errors") {
                return <ActionLine action="Checked" detail="linter errors" />;
            }
        }
        return <TerminalCommandStep block={block} />;
    }

    if (block.type === "edit_pending") {
        const status = block.commandStatus || "pending";
        if (status === "pending") {
            return <EditApprovalRow block={block} />;
        }
        if (status === "applied" && block.file) {
            // Applied edits render like a normal edit row (with the diff).
            return <StepRowAppliedEdit block={block} />;
        }
        return (
            <ActionLine
                action={status === "cancelled" ? "Cancelled" : "Rejected"}
                detail={block.file ? fileName(block.file) : "file"}
            />
        );
    }

    if (block.type === "create_file" || block.type === "mkdir" || block.type === "delete_file" || block.type === "rename_file") {
        const label =
            block.type === "create_file"
                ? "Created"
                : block.type === "mkdir"
                  ? "Created directory"
                  : block.type === "delete_file"
                    ? "Deleted"
                    : "Renamed";
        return (
            <ActionLine
                action={label}
                detail={block.content ? fileName(block.content) : undefined}
            />
        );
    }

    // ls, rename_chat, rich git groups, and anything else ActionItem knows.
    return <ActionItem block={block} />;
}
