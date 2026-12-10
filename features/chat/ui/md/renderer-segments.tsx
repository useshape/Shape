"use client";

import React, { useEffect, useMemo } from "react";
import { stripLeakedToolCode, stripOrphanThinkTags } from "./stream";
import { ChatMarkdown } from "./view";
import { syncSubagentsFromChunks } from "@/features/agent/subagents/store";

import {
    isRenderableWorkflowBlock,
    WORKFLOW_CHUNK_TYPES,
} from '../blocks/workflow';
import { TurnWorkflowSummary, workflowIsVisible } from '../blocks/turn';
import { GeneratingIndicator } from '../blocks/generating';
import { PluginConnectCard } from '../blocks/plugin-connect';
import { PlanningBlock, PlanSavedBlock } from '../blocks/plan';
import type { DesignPreviewItem } from '../blocks/gallery';
import { GeneratedMediaCard } from '../blocks/generated-media';
import { PhotoStack } from '../blocks/photo-stack';
import { SentFileCard } from '../blocks/sent-file';
import { EditedFileChip } from '../blocks/file-chip';
import { AccessRequestCard } from '../blocks/access-request';
import { ReviewDebatePanel } from '../blocks/debate';
import { BrowseChatCard } from '../blocks/browse-frame';
import { GeneratingMediaFrame } from '../blocks/border-glow';
import { PlaceMap, ShownImages } from '../blocks/place-map';
import { InsightCard } from '../blocks/chart';
import { parseQuestionsPayload, QuestionsCard, type AgentQuestion, type QuestionAnswers } from '../blocks/questions';
import { hostnameOf } from '@/lib/ui/favicon';

import { hostnameFromUrl, parseCardJson, decodeXml, dedupeTerminalChunks } from "./renderer-chunk";
import type { Chunk } from "./renderer-chunk";
import { parseMessageContent } from "./renderer-parse";

export function mergeAdjacentTextChunks(chunks: Chunk[]): Chunk[] {
    const merged: Chunk[] = [];
    for (const chunk of chunks) {
        const prev = merged[merged.length - 1];
        if (chunk.type === "text" && prev?.type === "text") {
            prev.content = `${prev.content || ""}${chunk.content || ""}`;
            if (chunk.isGenerating) prev.isGenerating = true;
        } else {
            merged.push({ ...chunk });
        }
    }
    return merged;
}

export type WebSearchResultItem = { title: string; url: string; snippet: string };

export function parseWebResults(blockContent: string): WebSearchResultItem[] {
    const results: WebSearchResultItem[] = [];
    const blocks = blockContent.split('---').filter(Boolean);
    blocks.forEach(block => {
        const titleMatch = block.match(/### (.*)/);
        const urlMatch = block.match(/URL: (.*)/);
        const text = block.replace(/### .*/, '').replace(/URL: .*/, '').trim();
        if (titleMatch || urlMatch) {
            results.push({
                title: titleMatch ? titleMatch[1].trim() : 'Result',
                url: urlMatch ? urlMatch[1].trim() : '',
                snippet: text
            });
        }
    });
    return results;
}

/** Collect unique web search/visit hit URLs from a message for the footer sources menu. */
export function extractWebSearchResults(content: string): WebSearchResultItem[] {
    const chunks = parseMessageContent(content);
    const results: WebSearchResultItem[] = [];
    const seen = new Set<string>();
    for (const item of chunks) {
        if (item.type === "web_visit") {
            const url = item.visitUrl || "";
            const key = url || item.visitHost || "";
            if (!key || seen.has(key)) continue;
            seen.add(key);
            results.push({
                title: item.visitTitle || item.visitHost || "Visited",
                url,
                snippet: item.visitHost ? `Visited ${item.visitHost}` : "Visited page",
            });
            continue;
        }
        if (item.type !== 'web_result' && item.type !== 'web_search') continue;
        if (item.type !== 'web_result') continue;
        for (const hit of parseWebResults(item.content || '')) {
            const key = hit.url || `${hit.title}:${hit.snippet}`;
            if (seen.has(key)) continue;
            seen.add(key);
            results.push(hit);
        }
    }
    return results;
}

/**
 * A message is a chronological sequence of segments. A sentence between
 * tool runs splits the rail, so the line stops and starts again around it.
 */
export type Segment =
    | { kind: 'workflow'; blocks: Chunk[] }
    | { kind: 'chunk'; chunk: Chunk };

export function buildSegments(chunks: Chunk[]): Segment[] {
    const segments: Segment[] = [];
    for (const chunk of chunks) {
        if (WORKFLOW_CHUNK_TYPES.has(chunk.type)) {
            const prev = segments[segments.length - 1];
            if (prev?.kind === 'workflow') {
                prev.blocks.push(chunk);
            } else {
                segments.push({ kind: 'workflow', blocks: [chunk] });
            }
            continue;
        }
        if (chunk.type === 'text' && !(chunk.content || '').trim()) continue;
        const prev = segments[segments.length - 1];
        if (chunk.type === "text" && prev?.kind === "chunk" && prev.chunk.type === "text") {
            prev.chunk.content = `${prev.chunk.content || ""}\n\n${chunk.content || ""}`;
            if (chunk.isGenerating) prev.chunk.isGenerating = true;
            continue;
        }
        segments.push({ kind: 'chunk', chunk });
    }
    return segments;
}

/** Drop tool dumps that leaked into a text. Keep the short reply at the end. */
export function isSelfTalk(line: string): boolean {
    return /nothing (left|more|else) to do|no further action|answer is up above|there(?:'s| is) nothing left/i.test(line);
}

export function talkProse(raw: string): string {
    const source = raw.length > 24_000 ? raw.slice(-24_000) : raw;
    let text = source
        .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]{80,}/gi, " ")
        .replace(/<([a-z][\w:-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
        .replace(/<\/?[a-z][\w:-]*\b[^>]*>/gi, " ")
        .replace(/\[truncated,[^\]]*\]/gi, " ");
    if ((/https?:\/\//i.test(text) || /<web_result/i.test(source)) && text.length > 320) {
        const bits = text
            .split(/\n+/)
            .map((line) => line.replace(/\s+/g, " ").trim())
            .filter((line) => line.length > 1 && line.length < 420 && !isSelfTalk(line) && !/^https?:/i.test(line) && !/^url:?$/i.test(line));
        const spoken = bits.filter((line) => /[.!?]/.test(line));
        if (spoken.length > 0) text = spoken.slice(-3).join("\n\n");
        else if (bits.length > 0) text = bits.slice(-3).join("\n\n");
    } else {
        text = text
            .split("\n")
            .filter((line) => !isSelfTalk(line))
            .join("\n");
    }
    return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const TALK_SKIP = new Set([
    "terminal_command",
    "edit",
    "edit_pending",
    "git_operation",
    "tool_result",
    "run",
    "ls",
    "cat",
    "create_file",
    "mkdir",
    "delete_file",
    "rename_file",
    "search",
    "grep",
    "inspect_runtime",
    "plugin_call",
    "subagent",
    "subagent_ref",
    "plan",
    "plan_saved",
    "think",
    "thought",
    "web_search",
    "web_result",
    "web_visit",
    "search_result",
    "status",
    "shown_images",
    "todos",
]);
