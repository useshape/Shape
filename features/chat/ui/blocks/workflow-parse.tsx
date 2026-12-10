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

export const WORKFLOW_CHUNK_TYPES = new Set<Chunk["type"]>([
    "search", "grep", "status", "web_search", "web_result", "web_visit", "search_result",
    "inspect_runtime",
    "ls", "cat", "create_file", "mkdir", "delete_file", "rename_file", "rename_chat",
    "think", "thought", "run", "tool_result", "edit", "edit_pending", "terminal_command", "git_operation",
    "plugin_call",
    "subagent",
    "subagent_ref",
    "re_view",
]);

export function resolvePath(filePath: string): string {
    return resolveProjectFilePath(filePath, getProjectPath());
}

export function openFileEdit(file: string, original: string, replacement: string, isResolved?: boolean) {
    // Open a real editor tab (not the lightweight preview-only pane).
    const fileName = file.split(/[\\/]/).pop() || file;
    const resolved = resolvePath(file);
    void openProjectFile(file, fileName).then((ok) => {
        if (!ok) return;
        window.dispatchEvent(
            new CustomEvent("shape-layout-toggle", {
                detail: { id: "agent-workspace", value: true },
            }),
        );
        if (isResolved) {
            window.dispatchEvent(new CustomEvent("shape-dismiss-diff", {
                detail: { path: resolved, rawPath: file },
            }));
            return;
        }
        setTimeout(() => {
            window.dispatchEvent(new CustomEvent("shape-editor-preview-diff", {
                detail: { path: resolved, original, replacement },
            }));
        }, 100);
    });
}

export function parseGitStagePath(content?: string): string | null {
    if (!content?.trim()) return null;
    const trimmed = content.trim();
    const match = trimmed.match(/^Staged\s+(.+)$/i);
    return (match?.[1] ?? trimmed).trim() || null;
}

export type GitStatusLine = { area: "staged" | "unstaged"; status: string; path: string };

export function parseGitStatusLines(content?: string): GitStatusLine[] {
    if (!content?.trim()) return [];
    return content.split("\n").flatMap((line) => {
        const match = line.trim().match(/^\[(\w+)\]\s+(\S+)\s+(.+)$/);
        if (!match) return [];
        const area = match[1].toLowerCase() === "staged" ? "staged" : "unstaged";
        return [{ area, status: match[2], path: match[3] }];
    });
}

export type GitLogLine = { hash: string; date: string; author: string; subject: string };

export function parseGitLogLines(content?: string): GitLogLine[] {
    if (!content?.trim()) return [];
    return content.split("\n").flatMap((line) => {
        const trimmed = line.trim();
        // New structured form
        const structured = trimmed.match(/^\[commit\]\s+([^|]+)\|([^|]*)\|([^|]*)\|(.*)$/);
        if (structured) {
            return [{
                hash: structured[1].trim(),
                date: structured[2].trim(),
                author: structured[3].trim(),
                subject: structured[4].trim(),
            }];
        }
        // Legacy: `abc1234 2024-01-01 — subject (author)`
        const legacy = trimmed.match(/^([0-9a-f]{7,40})\s+(\S+)\s+—\s+(.+?)\s+\(([^)]+)\)\s*$/i);
        if (legacy) {
            return [{
                hash: legacy[1],
                date: legacy[2],
                subject: legacy[3].trim(),
                author: legacy[4].trim(),
            }];
        }
        return [];
    });
}

export type GitBranchLine = { name: string; current: boolean; remote: boolean };

export function parseGitBranchLines(content?: string): GitBranchLine[] {
    if (!content?.trim()) return [];
    return content.split("\n").flatMap((line) => {
        const trimmed = line.trim();
        const match = trimmed.match(/^\[([* r!])\]\s+(.+)$/);
        if (!match) return [];
        const mark = match[1];
        if (mark === "!") return [];
        return [{
            name: match[2].trim(),
            current: mark === "*",
            remote: mark === "r",
        }];
    });
}

export function parseGitDiffMeta(content?: string): { file?: string; scope?: string; body: string } {
    if (!content?.trim()) return { body: "" };
    const lines = content.split("\n");
    const first = lines[0]?.trim() ?? "";
    const fileMatch = first.match(/^\[file\]\s+(.+)$/);
    if (fileMatch) {
        return { file: fileMatch[1].trim(), body: lines.slice(1).join("\n") };
    }
    const scopeMatch = first.match(/^\[scope\]\s+(\w+)$/);
    if (scopeMatch) {
        return { scope: scopeMatch[1], body: lines.slice(1).join("\n") };
    }
    const looksPatched = /^(diff |index |--- |\+\+\+ |@@ )/m.test(content);
    if (!looksPatched && lines.length === 1 && /[\\/.\w-]/.test(first)) {
        return { file: first, body: "" };
    }
    return { body: content };
}

export type WorkflowRow =
    | { kind: "block"; block: Chunk }
    | { kind: "git_stage_group"; paths: string[] }
    | { kind: "read_group"; files: { path: string; start?: number; end?: number }[] }
    | { kind: "search_group"; queries: string[]; count: number }
    | { kind: "web_trail"; blocks: Chunk[] }
    | { kind: "write_group"; paths: string[]; count: number }
    | { kind: "list_group"; count: number }
    | { kind: "subagent_group"; blocks: Chunk[] };

export function sameFilePath(a?: string, b?: string): boolean {
    if (!a || !b) return false;
    return a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
}

export function isCoalescableFileEdit(block: Chunk): boolean {
    if (!block.file) return false;
    if (block.type === "edit") return true;
    return block.type === "edit_pending" && block.commandStatus === "applied";
}

export function mutationPath(block: Chunk): string | undefined {
    if (isCoalescableFileEdit(block)) return block.file;
    if (
        block.type === "create_file"
        || block.type === "mkdir"
        || block.type === "delete_file"
        || block.type === "rename_file"
    ) {
        return block.file || block.content;
    }
    return undefined;
}

/** Consecutive edits to the same file become one row; later patch updates original→latest (the +/-). */
export function isThinkChunk(block: Chunk): boolean {
    return block.type === "think" || block.type === "thought";
}

export function taskText(value?: string): string {
    return (value || "").replace(/\s+/g, " ").trim();
}

/** Same kind of step, back to back. A different step in between keeps both. */
export function sameRepeatedTask(a: Chunk, b: Chunk): boolean {
    if (isThinkChunk(a) && isThinkChunk(b)) return true;
    if (a.type !== b.type) return false;
    switch (a.type) {
        case "grep":
        case "search":
        case "search_result":
            return taskText(a.query || a.content) === taskText(b.query || b.content);
        case "run":
        case "terminal_command":
            return taskText(a.command) !== "" && taskText(a.command) === taskText(b.command);
        case "tool_result":
            return taskText(a.content) !== "" && taskText(a.content).slice(0, 80) === taskText(b.content).slice(0, 80);
        case "ls":
        case "status":
            return taskText(a.content) === taskText(b.content);
        default:
            return false;
    }
}

export function mergeRepeatedTask(a: Chunk, b: Chunk): Chunk {
    if (isThinkChunk(a) || isThinkChunk(b)) {
        const parts = [a.content, b.content].map((part) => (part || "").trim()).filter(Boolean);
        return {
            ...a,
            type: "thought",
            content: parts.join("\n\n"),
            isGenerating: Boolean(a.isGenerating || b.isGenerating),
        };
    }
    return { ...b, isGenerating: Boolean(a.isGenerating || b.isGenerating) };
}

/** think, think, think becomes one thought. think, edit, think stays three steps. */
export function coalesceConsecutiveSameTasks(blocks: Chunk[]): Chunk[] {
    const out: Chunk[] = [];
    for (const block of blocks) {
        const prev = out[out.length - 1];
        if (prev && sameRepeatedTask(prev, block)) {
            out[out.length - 1] = mergeRepeatedTask(prev, block);
            continue;
        }
        out.push(block);
    }
    return out;
}

export function coalesceConsecutiveSameFileEdits(blocks: Chunk[]): Chunk[] {
    const out: Chunk[] = [];
    for (const block of blocks) {
        const prev = out[out.length - 1];
        const prevPath = prev ? mutationPath(prev) : undefined;
        const nextPath = mutationPath(block);
        if (prev && prevPath && nextPath && sameFilePath(prevPath, nextPath)) {
            if (isCoalescableFileEdit(prev) && isCoalescableFileEdit(block)) {
                out[out.length - 1] = {
                    ...prev,
                    type: "edit",
                    replacement: block.replacement,
                    isGenerating: block.isGenerating,
                    commandStatus: block.commandStatus,
                };
            } else {
                out[out.length - 1] = block;
            }
            continue;
        }
        out.push(block);
    }
    return out;
}

/** Short lookups like "pricing" or "home". A sentence is not one of these. */
export function isSimpleSearch(query: string): boolean {
    const text = query.trim();
    if (!text || text.length > 24 || /[\n,]/.test(text)) return false;
    return text.split(/\s+/).length <= 3;
}

/** Two simple lookups of about the same length. A short one next to a long one stays split. */
export function searchesAreAlike(a: string, b: string): boolean {
    if (!isSimpleSearch(a) || !isSimpleSearch(b)) return false;
    const left = a.trim().length;
    const right = b.trim().length;
    return Math.max(left, right) / Math.min(left, right) <= 2;
}

/**
 * Join only a run of adjacent, similar, simple searches.
 * Two become "pricing and home". Three or more become "pricing and more".
 */
export function condenseSearchQueries(queries: string[]): { label: string; items: string[] }[] {
    const out: { label: string; items: string[] }[] = [];
    let run: string[] = [];
    const flush = () => {
        if (run.length === 0) return;
        const items = [...run];
        const label = items.length === 1
            ? items[0]!
            : items.length === 2
              ? `${items[0]} and ${items[1]}`
              : `${items[0]} and more`;
        out.push({ label, items });
        run = [];
    };
    for (const raw of queries) {
        const text = raw.trim();
        if (!text) continue;
        if (run.length > 0 && searchesAreAlike(run[run.length - 1]!, text)) {
            run.push(text);
            continue;
        }
        flush();
        run.push(text);
    }
    flush();
    return out;
}
