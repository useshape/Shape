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

import { estimateThoughtSeconds, fileName, GroupActionLabel, groupDetail, openSpawnedAgent, SubagentMenu, SubagentRow, SubagentSpawnGroup, editDelta, isLintCommand, lintStatusFromOutput, computeTurnStats, ThoughtScroller, ThoughtStep, WorkflowEditPreview, EditApprovalRow, StepRowAppliedEdit, PluginCallStep, StepRow } from "./turn-steps";

export const HEAVY_WORK = new Set<Chunk["type"]>([
    "edit", "edit_pending", "terminal_command", "git_operation", "run",
    "ls", "cat", "create_file", "mkdir", "delete_file", "rename_file", "rename_chat",
    "tool_result", "plugin_call", "subagent", "subagent_ref", "inspect_runtime", "re_view",
]);

/** A thought, or one or two short lookups, is not enough to open a worked list. */
export function isLightWorkflow(blocks: Chunk[]): boolean {
    const steps = blocks.filter((block) => block.type !== "think" && block.type !== "thought" && block.type !== "status");
    if (steps.length === 0) return true;
    if (steps.some((block) => HEAVY_WORK.has(block.type))) return false;
    const lookups = steps.filter((block) =>
        block.type === "search"
        || block.type === "grep"
        || block.type === "search_result"
        || block.type === "web_search"
        || block.type === "web_result"
        || block.type === "web_visit",
    );
    if (lookups.length !== steps.length || lookups.length > 2) return false;
    return lookups.every((block) => {
        const query = (block.query || block.visitTitle || block.visitHost || block.content || "").trim();
        return !query || isSimpleSearch(query);
    });
}

/** True when this run should paint a row. A short lookup does not get one. */
export function workflowIsVisible(blocks: Chunk[], isActive?: boolean): boolean {
    const visible = blocks.filter((b) => isRenderableWorkflowBlock(b, isActive));
    const pending = visible.some(
        (b) =>
            (b.type === "terminal_command" || b.type === "edit_pending" || b.type === "plugin_call")
            && b.commandStatus === "pending",
    );
    if (visible.length === 0) return false;
    if (!pending && isLightWorkflow(visible)) return false;
    return true;
}

export function turnSummary(blocks: Chunk[], stats: ReturnType<typeof computeTurnStats>, isActive?: boolean, activityLabel?: string | null) {
    const status = [...blocks].reverse().find((b) => b.type === "status" && b.content?.trim());
    if (status?.content?.trim()) return status.content.trim();
    if (isActive && activityLabel?.trim() && !/^(working|thinking)$/i.test(activityLabel.trim())) {
        return activityLabel.trim();
    }
    const parts: string[] = [];
    if (stats.editFileCount > 0) {
        parts.push(`Edited ${stats.editFileCount} file${stats.editFileCount === 1 ? "" : "s"}`);
    }
    if (stats.reads > 0) {
        parts.push(`${parts.length ? "explored" : "Explored"} ${stats.reads} file${stats.reads === 1 ? "" : "s"}`);
    }
    if (stats.searches > 0 && stats.reads === 0) {
        parts.push(`${parts.length ? "searched" : "Searched"} ${stats.searches} time${stats.searches === 1 ? "" : "s"}`);
    }
    if (parts.length > 0) return parts.join(", ");
    return isActive ? "Working" : "Worked";
}

export function turnMarks(blocks: Chunk[]) {
    const urls: string[] = [];
    const toolkits: string[] = [];
    for (const block of blocks) {
        if (block.type === "web_visit" && (block.visitUrl || block.visitHost)) {
            urls.push(block.visitUrl || `https://${block.visitHost}`);
        }
        if (block.type === "inspect_runtime" && block.query) urls.push(block.query);
        if (block.type === "web_search" || block.type === "web_result") {
            for (const hit of parseWebSearchHits(block.content || "")) {
                if (hit.url) urls.push(hit.url);
            }
        }
        if (
            block.type === "plugin_call"
            && block.pluginToolkit
            && block.pluginToolkit !== "plugins"
            && block.pluginSlug !== "plugin_list"
            && block.pluginSlug !== "plugin_search"
            && block.pluginSlug !== "plugin_tools"
        ) {
            toolkits.push(block.pluginToolkit);
        }
    }
    return {
        urls: [...new Set(urls.filter(Boolean))].slice(0, 4),
        toolkits: [...new Set(toolkits.filter(Boolean))].slice(0, 4),
    };
}

export function TurnWorkflowSummary({
    blocks,
    isActive,
    showHeader = true,
    activityLabel,
    model,
    conversationId,
    children,
}: {
    blocks: Chunk[];
    isActive?: boolean;
    durationMs?: number;
    activityLabel?: string | null;
    model?: string;
    conversationId?: string | null;
    /** When false, only the step pile is shown (for interleaved mid-turn groups). */
    showHeader?: boolean;
    children?: React.ReactNode;
}) {
    const visible = blocks.filter((b) => isRenderableWorkflowBlock(b, isActive));
    const pendingBlocks = visible.filter(
        (b) =>
            (b.type === "terminal_command" || b.type === "edit_pending" || b.type === "plugin_call")
            && b.commandStatus === "pending",
    );
    const [open, setOpen] = useState(() => !!isActive);
    const [prevActive, setPrevActive] = useState(isActive);

    if (isActive !== prevActive) {
        setPrevActive(isActive);
        setOpen(!!isActive);
    }

    if (!workflowIsVisible(blocks, isActive)) {
        return <>{children}</>;
    }

    const coalesced = coalesceConsecutiveSameTasks(coalesceConsecutiveSameFileEdits(visible));
    const stats = computeTurnStats(coalesced);
    const rows = groupWorkflowRows(
        coalesced.filter(
            (b) =>
                !((b.type === "terminal_command" || b.type === "edit_pending" || b.type === "plugin_call")
                    && b.commandStatus === "pending"),
        ),
    );
    const thoughtBlocks = coalesced.filter((b) => b.type === "think" || b.type === "thought");
    const leadThought = thoughtBlocks[0];
    const showLintFooter = stats.lintClean && stats.lintChecks > 0;
    const lintShownInSteps = visible.some((b) => {
        if (b.type !== "terminal_command" && b.type !== "run") return false;
        const cmd = (b.command || b.content || "").trim();
        return isLintCommand(cmd) && lintStatusFromOutput(b.content || "") === "clean";
    });
    const headline = splitActionLabel(turnSummary(blocks, stats, isActive, activityLabel));
    const marks = turnMarks(blocks);

    const pendingApprovalRows = (
        <div className="flex flex-col gap-1 my-1">
            {pendingBlocks.map((b, i) =>
                b.type === "edit_pending" ? (
                    <EditApprovalRow key={b.commandId || `pending-edit-${i}`} block={b} />
                ) : b.type === "plugin_call" ? (
                    <PluginCallStep key={b.commandId || `pending-plugin-${i}`} block={b} />
                ) : (
                    <TerminalCommandStep key={b.commandId || `pending-${i}`} block={b} />
                ),
            )}
        </div>
    );

    let skippedLeadThought = false;
    const steps = rows.map((row, i) => {
        if (row.kind === "subagent_group") {
            return <SubagentSpawnGroup key={`subs-${i}`} blocks={row.blocks} />;
        }
        if (row.kind === "git_stage_group") {
            return <GitStageGroup key={`stage-${i}`} paths={row.paths} />;
        }
        if (row.kind === "read_group") {
            return (
                <GroupActionLabel
                    key={`reads-${i}`}
                    action="Explored"
                    detail={groupDetail(row.files.map((f) => f.path))}
                    path={row.files[0]?.path}
                    items={row.files.map((f) => f.path)}
                    paths={row.files.map((f) => f.path)}
                />
            );
        }
        if (row.kind === "search_group") {
            return (
                <React.Fragment key={`searches-${i}`}>
                    {condenseSearchQueries(row.queries).map((group, n) => (
                        <GroupActionLabel
                            key={`searches-${i}-${n}`}
                            action="Searched"
                            detail={group.label}
                            items={group.items}
                        />
                    ))}
                </React.Fragment>
            );
        }
        if (row.kind === "write_group") {
            return (
                <GroupActionLabel
                    key={`writes-${i}`}
                    action="Edited"
                    detail={groupDetail(row.paths)}
                    path={row.paths[0]}
                    items={row.paths}
                    paths={row.paths}
                />
            );
        }
        if (row.kind === "list_group") {
            return (
                <GroupActionLabel
                    key={`lists-${i}`}
                    action="Listed"
                    detail={row.count > 1 ? `${row.count} folders` : "folders"}
                />
            );
        }
        if (row.kind === "web_trail") {
            return (
                <WebSearchTrail
                    key={`web-${i}`}
                    blocks={row.blocks}
                    isActive={row.blocks.some((b) => b.isGenerating)}
                />
            );
        }
        if (row.kind === "block") {
            const isThought = row.block.type === "think" || row.block.type === "thought";
            if (isThought && !skippedLeadThought && leadThought && row.block.content === leadThought.content) {
                skippedLeadThought = true;
                return null;
            }
            return <StepRow key={i} block={row.block} conversationId={conversationId} />;
        }
        return null;
    });

    return (
        <div className="mb-2 flex flex-col gap-1 select-none">
            {showHeader ? (
                <ActionLine
                    action={headline.action}
                    detail={headline.detail}
                    add={stats.linesAdded}
                    del={stats.linesRemoved}
                    favicons={marks.urls}
                    open={open}
                    onOpenChange={setOpen}
                    extra={
                        marks.toolkits.length > 0 ? (
                            <span className="inline-flex shrink-0 items-center -space-x-1.5">
                                {marks.toolkits.map((toolkit) => (
                                    <span
                                        key={toolkit}
                                        className="inline-flex size-4 items-center justify-center overflow-hidden rounded-full border border-border-subtle bg-panel"
                                    >
                                        <PluginLogo toolkit={toolkit} name={toolkit} size={12} />
                                    </span>
                                ))}
                            </span>
                        ) : null
                    }
                />
            ) : null}
            {showHeader && !open ? null : (
                <>
                    {leadThought?.content?.trim() ? (
                        <ThoughtStep content={leadThought.content} isActive={leadThought.isGenerating} />
                    ) : null}
                    {steps}
                    {showLintFooter && !lintShownInSteps ? (
                        <ActionLine action="Checked" detail="no linter errors" />
                    ) : null}
                </>
            )}

            {pendingBlocks.length > 0 ? pendingApprovalRows : null}

            {children}
        </div>
    );
}
