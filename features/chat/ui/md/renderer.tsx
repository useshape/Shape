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

function hostnameFromUrl(url: string): string {
    return hostnameOf(url);
}

function parseCardJson<T>(raw: string | undefined): T | null {
    const text = (raw || "").trim();
    if (!text) return null;
    try {
        return JSON.parse(text) as T;
    } catch {
        return null;
    }
}

function decodeXml(value: string): string {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

const TERMINAL_STATUS_RANK: Record<string, number> = {
    pending: 1,
    blocked: 2,
    running: 3,
    background: 3,
    rejected: 4,
    error: 4,
    cancelled: 4,
    failed: 5,
    completed: 5,
};

/** Pending edit lifecycle rank: later states replace the pending card. */
const EDIT_PENDING_STATUS_RANK: Record<string, number> = {
    pending: 1,
    cancelled: 2,
    rejected: 3,
    applied: 4,
};

const PLUGIN_STATUS_RANK: Record<string, number> = {
    pending: 1,
    rejected: 4,
    cancelled: 4,
    error: 4,
    ok: 5,
};

/** Keep one terminal_command / edit_pending block per id (or per command when pending). Prefer higher status. */
export function dedupeTerminalChunks(chunks: Chunk[]): Chunk[] {
    const skip = new Set<number>();

    const rank = (chunk: Chunk) => {
        if (chunk.type === 'edit_pending') return EDIT_PENDING_STATUS_RANK[chunk.commandStatus || ''] ?? 0;
        if (chunk.type === 'plugin_call') return PLUGIN_STATUS_RANK[chunk.commandStatus || ''] ?? 0;
        return TERMINAL_STATUS_RANK[chunk.commandStatus || ''] ?? 0;
    };

    const byId = new Map<string, number>();
    chunks.forEach((chunk, index) => {
        if ((chunk.type !== 'terminal_command' && chunk.type !== 'edit_pending' && chunk.type !== 'plugin_call') || !chunk.commandId) return;
        const key = `${chunk.type}:${chunk.commandId}`;
        const existing = byId.get(key);
        if (existing === undefined) {
            byId.set(key, index);
            return;
        }
        if (rank(chunk) >= rank(chunks[existing])) {
            skip.add(existing);
            byId.set(key, index);
        } else {
            skip.add(index);
        }
    });

    const byPendingCommand = new Map<string, number>();
    chunks.forEach((chunk, index) => {
        if (skip.has(index)) return;
        if (chunk.type !== 'terminal_command' || chunk.commandStatus !== 'pending') return;
        const cmd = chunk.command?.trim();
        if (!cmd) return;
        const existing = byPendingCommand.get(cmd);
        if (existing === undefined) {
            byPendingCommand.set(cmd, index);
            return;
        }
        skip.add(existing);
        byPendingCommand.set(cmd, index);
    });

    return chunks.filter((_, index) => !skip.has(index));
}

export type Chunk = {
    type: 'text' | 'edit' | 'edit_pending' | 'search' | 'grep' | 'status' | 'web_search' | 'think' | 'thought' | 'search_result' | 'web_result' | 'web_visit' | 'inspect_runtime' | 're_view' | 'terminal_command' | 'git_operation' | 'run' | 'ls' | 'cat' | 'create_file' | 'mkdir' | 'delete_file' | 'rename_file' | 'rename_chat' | 'tool_result' | 'plan' | 'plan_saved' | 'todos' | 'attached_image' | 'sent_file' | 'file_chip' | 'access_request' | 'subagent' | 'subagent_ref' | 'design_previews' | 'review_debate' | 'persona_review' | 'question' | 'questions' | 'plugin_call' | 'plugin_connect' | 'generated_svg' | 'generated_image' | 'generated_audio' | 'browse_session' | 'chart' | 'insight_card' | 'place_map' | 'shown_images';
    content?: string;
    file?: string;
    query?: string;
    original?: string;
    replacement?: string;
    isGenerating?: boolean;
    command?: string;
    commandId?: string;
    commandStatus?: string;
    commandReason?: string;
    /** Terminal session id for live output correlation. */
    sessionId?: number;
    /** Exit code once a terminal command finished. */
    exitCode?: number;
    gitOp?: string;
    gitStatus?: string;
    catStartLine?: number;
    catEndLine?: number;
    designPreviews?: DesignPreviewItem[];
    selectedConcept?: string;
    /** Model id used for adversarial review (optional attr on the tag). */
    reviewModel?: string;
    /** Inline plan markdown when the saved file is not on disk yet. */
    planMarkdown?: string;
    todos?: Array<{ id: string; label: string; status: "done" | "active" | "pending" | "cancelled" }>;
    visitUrl?: string;
    visitHost?: string;
    visitTitle?: string;
    inspectKind?: string;
    pluginToolkit?: string;
    pluginSlug?: string;
    pluginLabel?: string;
    mediaPrompt?: string;
    mediaCredits?: string;
    mediaId?: string;
    mediaModel?: string;
    questions?: AgentQuestion[];
    answers?: QuestionAnswers | null;
};

export function parseMessageContent(text: string): Chunk[] {
    text = stripLeakedToolCode(text);
    const chunks: Chunk[] = [];
    let currentIndex = 0;

    const getInnerTagContent = (block: string, tag: string) => {
        const startTag = `<${tag}>`;
        const endTag = `</${tag}>`;
        const start = block.indexOf(startTag);
        if (start === -1) return undefined;
        const end = block.indexOf(endTag, start);
        if (end === -1) return block.slice(start + startTag.length).replace(/^\n|\n$/g, '');
        return block.slice(start + startTag.length, end).replace(/^\n|\n$/g, '');
    };

    const parseEditBlock = (block: string, isGenerating: boolean): Chunk => {
        const fileMatch = block.match(/<edit\s+file="([^"]*)"/);
        const file = fileMatch ? fileMatch[1] : undefined;
        return {
            type: 'edit',
            file,
            original: getInnerTagContent(block, 'original') || '',
            replacement: getInnerTagContent(block, 'replacement') || '',
            isGenerating,
        };
    };

    /** Edit staged for user approval (require-edit-approval mode). */
    const parseEditPendingBlock = (block: string, isGenerating: boolean): Chunk => {
        const idMatch = block.match(/\bid="([^"]*)"/);
        const fileMatch = block.match(/\bfile="([^"]*)"/);
        const statusMatch = block.match(/\bstatus="([^"]*)"/);
        return {
            type: 'edit_pending',
            file: fileMatch ? fileMatch[1] : undefined,
            commandId: idMatch ? idMatch[1] : undefined,
            commandStatus: statusMatch ? statusMatch[1] : 'pending',
            original: getInnerTagContent(block, 'original') || '',
            replacement: getInnerTagContent(block, 'replacement') || '',
            isGenerating,
        };
    };

    const parsePlanSavedBlock = (block: string, innerContent?: string): Chunk => {
        const pathMatch = block.match(/path="([^"]*)"/);
        const titleMatch = block.match(/title="([^"]*)"/);
        const body =
            innerContent?.trim()
            || getInnerTagContent(block, "plan_saved")
            || undefined;
        return {
            type: 'plan_saved',
            file: pathMatch ? pathMatch[1] : undefined,
            content: titleMatch ? titleMatch[1] : 'Implementation Plan',
            planMarkdown: body,
        };
    };

    const parsePlanBlock = (block: string): Chunk => {
        const titleMatch = block.match(/<plan\s+title="([^"]*)"/);
        const title = titleMatch ? titleMatch[1] : 'Plan';
        return {
            type: 'plan',
            content: block,
            file: title,
        };
    };

    const parseTodosBlock = (block: string): Chunk => {
        const titleMatch = block.match(/<todos\s+title="([^"]*)"/);
        const title = titleMatch ? titleMatch[1] : 'Todos';
        const todoMatches = [...block.matchAll(/<todo\s+([^>]*)>([\s\S]*?)<\/todo>/g)];
        const todos = todoMatches.map((m) => {
            const attrs = m[1] ?? '';
            const id = attrs.match(/id="([^"]*)"/)?.[1] ?? '';
            const statusRaw = (attrs.match(/status="([^"]*)"/)?.[1] ?? 'pending').toLowerCase();
            const status: "done" | "active" | "pending" | "cancelled" =
                statusRaw === 'completed' || statusRaw === 'done' || statusRaw === 'complete'
                    ? 'done'
                    : statusRaw === 'in_progress' || statusRaw === 'active'
                        ? 'active'
                        : statusRaw === 'cancelled' || statusRaw === 'canceled'
                            ? 'cancelled'
                            : 'pending';
            return { id, label: (m[2] ?? '').trim(), status };
        });
        return {
            type: 'todos',
            content: title,
            todos,
        };
    };

    const pushOrReplaceTodos = (chunk: Chunk) => {
        const idx = chunks.findIndex((c) => c.type === 'todos');
        if (idx >= 0) chunks[idx] = chunk;
        else chunks.push(chunk);
    };

    const parseSubagentBlock = (tagFull: string, inner: string, isGenerating: boolean): Chunk => {
        const getAttr = (name: string) => {
            const m = tagFull.match(new RegExp(`${name}="([^"]*)"`));
            return m ? m[1] : '';
        };
        return {
            type: 'subagent',
            file: getAttr('id'),
            query: getAttr('agent') || getAttr('name'),
            command: getAttr('model'),
            content: inner.trim(),
            commandStatus: getAttr('status') || (isGenerating ? 'running' : 'done'),
            isGenerating,
        };
    };

    const parseSubagentRefBlock = (tagFull: string, isGenerating: boolean): Chunk => {
        const getAttr = (name: string) => {
            const m = tagFull.match(new RegExp(`${name}="([^"]*)"`));
            return m ? m[1] : '';
        };
        return {
            type: 'subagent_ref',
            file: getAttr('id'),
            query: getAttr('agent'),
            command: getAttr('model'),
            content: getAttr('task'),
            commandStatus: getAttr('status') || (isGenerating ? 'running' : 'done'),
            isGenerating,
        };
    };

    const parseGitOperationBlock = (tagFull: string, content: string, isGenerating: boolean): Chunk => {
        const opMatch = tagFull.match(/op="([^"]+)"/);
        const statusMatch = tagFull.match(/status="([^"]+)"/);
        return {
            type: 'git_operation',
            content,
            gitOp: opMatch ? opMatch[1] : undefined,
            gitStatus: statusMatch ? statusMatch[1] : (isGenerating ? 'running' : 'completed'),
            isGenerating,
        };
    };

    const parseCatBlock = (tagFull: string, content: string, isGenerating: boolean): Chunk => {
        const getAttr = (name: string) => {
            const m = tagFull.match(new RegExp(`${name}="([^"]*)"`));
            return m ? m[1] : undefined;
        };
        const path = getAttr('path') || content.trim();
        const start = getAttr('start') || getAttr('startLine');
        const end = getAttr('end') || getAttr('endLine');
        return {
            type: 'cat',
            content: path,
            catStartLine: start ? Number.parseInt(start, 10) : undefined,
            catEndLine: end ? Number.parseInt(end, 10) : undefined,
            isGenerating,
        };
    };

function unescapeXml(s: string): string {
    return s
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&");
}

    const parseDesignPreviewsBlock = (block: string): Chunk => {
        const selectedMatch = block.match(/\bselected="([^"]*)"/);
        const selected = selectedMatch?.[1] ?? "";
        const id = block.match(/<design_previews\b[^>]*\bid="([^"]*)"/)?.[1];
        const status = block.match(/<design_previews\b[^>]*\bstatus="([^"]*)"/)?.[1];
        const previews: DesignPreviewItem[] = [];
        const pushPreview = (attrs: string, inner: string) => {
            const get = (name: string) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
            const kindAttr = get("kind");
            const previewId = get("id");
            const path = get("path");
            const source = unescapeXml(inner).trim() || unescapeXml(get("source")).trim();
            if (!previewId.trim()) return;
            if (!path.trim() && !source) return;
            if (previews.some((p) => p.id === previewId)) return;
            previews.push({
                id: previewId,
                name: get("name"),
                style: get("style"),
                path,
                source: source || undefined,
                width: Number.parseInt(get("width"), 10) || 1280,
                height: Number.parseInt(get("height"), 10) || 800,
                renderMs: Number.parseInt(get("render_ms"), 10) || undefined,
                kind: kindAttr === "html" || kindAttr === "png" || kindAttr === "react" ? kindAttr : undefined,
            });
        };
        const paired = /<design_preview\s+([^>]*)>([\s\S]*?)<\/design_preview>/g;
        let match: RegExpExecArray | null;
        while ((match = paired.exec(block)) !== null) {
            pushPreview(match[1] ?? "", match[2] ?? "");
        }
        const selfClosing = /<design_preview\s+([^>]+)\/>/g;
        while ((match = selfClosing.exec(block)) !== null) {
            pushPreview(match[1] ?? "", "");
        }
        return {
            type: "design_previews",
            designPreviews: previews,
            selectedConcept: selected,
            commandId: id,
            commandStatus: status,
        };
    };

    const parseReviewDebateBlock = (block: string): Chunk => {
        const trimmedBlock = block.trim();
        const open = trimmedBlock.match(/^<review_debate\b[^>]*>/i)?.[0] || "";
        const modelMatch = open.match(/\bmodel="([^"]*)"/i);
        const statusMatch = open.match(/\bstatus="([^"]*)"/i);
        const inner = trimmedBlock
            .replace(/^<review_debate[^>]*>\s*/i, "")
            .replace(/\s*<\/review_debate>$/i, "")
            .trim();
        return {
            type: "review_debate",
            content: inner,
            reviewModel: modelMatch?.[1],
            commandStatus: statusMatch?.[1],
        };
    };

    const parsePersonaReviewBlock = (block: string): Chunk => {
        const open = block.match(/^<persona_review\b[^>]*>/i)?.[0] || "";
        const inner = block
            .replace(/^<persona_review[^>]*>\s*/i, "")
            .replace(/\s*<\/persona_review>$/i, "")
            .trim();
        return {
            type: "persona_review",
            content: inner,
            commandId: open.match(/\bid="([^"]*)"/)?.[1],
            commandStatus: open.match(/\bstatus="([^"]*)"/)?.[1],
            visitUrl: open.match(/\burl="([^"]*)"/)?.[1],
        };
    };

    const parseQuestionBlock = (block: string): Chunk => {
        const id = block.match(/\bid="([^"]*)"/)?.[1];
        const status = block.match(/\bstatus="([^"]*)"/)?.[1];
        const inner = block
            .replace(/^<questions?[^>]*>/i, "")
            .replace(/<\/questions?>\s*$/i, "")
            .trim();
        const { questions, answers } = parseQuestionsPayload(inner);
        return {
            type: "question",
            content: inner,
            commandId: id,
            commandStatus: status,
            questions,
            answers,
        };
    };

    const parsePluginCallBlock = (tagFull: string, content: string, isGenerating: boolean): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        const status = get("status") || "ok";
        return {
            type: "plugin_call",
            content,
            pluginToolkit: get("toolkit") || undefined,
            pluginSlug: get("slug") || undefined,
            pluginLabel: get("label") || undefined,
            commandId: get("id") || undefined,
            commandStatus: status,
            isGenerating,
        };
    };

    const parsePluginConnectBlock = (tagFull: string): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        return {
            type: "plugin_connect",
            pluginToolkit: get("toolkit") || undefined,
            pluginLabel: get("name") || undefined,
        };
    };

    const attr = (tagFull: string, name: string) =>
        tagFull.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? "";

    const parseFileChipBlock = (tagFull: string): Chunk => {
        const extra = Number(attr(tagFull, "extra"));
        const path = decodeXml(attr(tagFull, "path"));
        return {
            type: "file_chip",
            file: decodeXml(attr(tagFull, "name")) || "file",
            content: path || undefined,
            query: Number.isFinite(extra) && extra > 0 ? String(extra) : undefined,
        };
    };

    const parseAccessRequestBlock = (tagFull: string, content: string): Chunk => ({
        type: "access_request",
        visitTitle: decodeXml(attr(tagFull, "title")) || "Grant access for this task?",
        command: attr(tagFull, "scope") || "repo",
        commandId: attr(tagFull, "id") || undefined,
        content,
    });

    const parseSentFileBlock = (tagFull: string, content: string): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        return {
            type: "sent_file",
            file: decodeXml(get("name")) || "File",
            query: get("type") || "application/octet-stream",
            mediaPrompt: decodeXml(get("title")) || undefined,
            content: content.trim(),
        };
    };

    const parseGeneratedMediaBlock = (
        type: "generated_svg" | "generated_image" | "generated_audio",
        tagFull: string,
        content: string,
        isGenerating: boolean,
    ): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        return {
            type,
            content: content.trim(),
            file: decodeXml(get("name")) || undefined,
            mediaPrompt: get("prompt") || undefined,
            mediaCredits: get("credits") || undefined,
            mediaId: get("media_id") || undefined,
            mediaModel: get("model") || get("format") || undefined,
            commandId: get("ordinal") || undefined,
            commandStatus: get("failed") === "1" ? "failed" : undefined,
            query: get("prompt") || undefined,
            isGenerating,
        };
    };

    const parseRichCard = (type: string, tagFull: string, content: string, isGenerating: boolean): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        return {
            type: type as Chunk["type"],
            content,
            visitUrl: decodeXml(get("url")) || undefined,
            visitTitle: decodeXml(get("title")) || undefined,
            commandId: get("id") || undefined,
            commandStatus: get("status") || undefined,
            isGenerating,
        };
    };

    const parseWebVisitBlock = (tagFull: string, isGenerating: boolean): Chunk => {
        const get = (name: string) => tagFull.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
        const url = decodeXml(get("url"));
        const host = decodeXml(get("host")) || hostnameFromUrl(url);
        const title = decodeXml(get("title")) || host;
        return {
            type: "web_visit",
            visitUrl: url,
            visitHost: host,
            visitTitle: title,
            content: host,
            isGenerating,
        };
    };

    const parseInspectRuntimeBlock = (tagFull: string, content: string, isGenerating: boolean): Chunk => {
        const url = tagFull.match(/\burl="([^"]*)"/)?.[1] ?? "";
        const kind = tagFull.match(/\bkind="([^"]*)"/)?.[1] ?? "";
        return {
            type: "inspect_runtime",
            query: url,
            inspectKind: kind,
            content,
            isGenerating,
        };
    };

    const parseReViewBlock = (tagFull: string, content: string): Chunk => {
        const attr = (name: string) => tagFull.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "";
        return {
            type: "re_view",
            command: attr("tool"),
            file: attr("path"),
            query: attr("summary"),
            content,
        };
    };

    while (currentIndex < text.length) {
        const searchTags = [
            { type: 'edit', start: '<edit', end: '</edit>' },
            // Longer tag wins the same-index tie-break against '<edit'.
            { type: 'edit_pending', start: '<edit_pending', end: '</edit_pending>' },
            { type: 'design_previews', start: '<design_previews', end: '</design_previews>' },
            { type: 'review_debate', start: '<review_debate', end: '</review_debate>' },
            { type: 'persona_review', start: '<persona_review', end: '</persona_review>' },
            { type: 'questions', start: '<questions', end: '</questions>' },
            { type: 'question', start: '<question', end: '</question>' },
            { type: 'inspect_runtime', start: '<inspect_runtime', end: '</inspect_runtime>' },
            { type: 're_view', start: '<re_view', end: '</re_view>' },
            { type: 'search_result', start: '<search_result', end: '</search_result>' },
            { type: 'search', start: '<search', end: '</search>' },
            { type: 'grep', start: '<grep', end: '</grep>' },
            { type: 'web_search', start: '<web_search', end: '</web_search>' },
            { type: 'status', start: '<status', end: '</status>' },
            { type: 'think', start: '<think>', end: '</think>' },
            { type: 'think', start: '<think', end: '</think>' },
            { type: 'thought', start: '<thought', end: '</thought>' },
            { type: 'plan', start: '<plan', end: '</plan>' },
            { type: 'plan_saved', start: '<plan_saved', end: '</plan_saved>' },
            { type: 'todos', start: '<todos', end: '</todos>' },
            { type: 'web_result', start: '<web_result', end: '</web_result>' },
            { type: 'place_map', start: '<place_map', end: '</place_map>' },
            { type: 'shown_images', start: '<shown_images', end: '</shown_images>' },
            { type: 'web_visit', start: '<web_visit', end: '</web_visit>' },
            { type: 'generated_svg', start: '<generated_svg', end: '</generated_svg>' },
            { type: 'generated_svg', start: '<recraft_svg', end: '</recraft_svg>' },
            { type: 'generated_image', start: '<generated_image', end: '</generated_image>' },
            { type: 'generated_audio', start: '<generated_audio', end: '</generated_audio>' },
            { type: 'plugin_call', start: '<plugin_call', end: '</plugin_call>' },
            { type: 'plugin_connect', start: '<plugin_connect', end: '</plugin_connect>' },
            { type: 'browse_session', start: '<browse_session', end: '</browse_session>' },
            { type: 'chart', start: '<chart', end: '</chart>' },
            { type: 'insight_card', start: '<insight_card', end: '</insight_card>' },
            { type: 'ls', start: '<ls', end: '</ls>' },
            { type: 'cat', start: '<cat', end: '</cat>' },
            { type: 'run', start: '<run', end: '</run>' },
            { type: 'create_file', start: '<create_file', end: '</create_file>' },
            { type: 'mkdir', start: '<mkdir', end: '</mkdir>' },
            { type: 'delete_file', start: '<delete_file', end: '</delete_file>' },
            { type: 'rename_file', start: '<rename_file', end: '</rename_file>' },
            { type: 'rename_chat', start: '<rename_chat', end: '</rename_chat>' },
            { type: 'subagent_ref', start: '<subagent_ref', end: '/>' },
            { type: 'subagent', start: '<subagent', end: '</subagent>' },
            { type: 'terminal_command', start: '<terminal_command', end: '</terminal_command>' },
            { type: 'git_operation', start: '<git_operation', end: '</git_operation>' },
            // Hidden tool/result scaffolding (Shape UI + cross-model leak grammars).
            // Defense-in-depth with stripLeakedToolCode — never render as prose.
            { type: 'tool_result', start: '<tool_result', end: '</tool_result>' },
            { type: 'tool_result', start: '<terminal_read', end: '</terminal_read>' },
            { type: 'tool_result', start: '<terminal_input', end: '</terminal_input>' },
            { type: 'tool_result', start: '<list_terminals', end: '</list_terminals>' },
            { type: 'tool_result', start: '<tool_code', end: '</tool_code>' },
            { type: 'tool_result', start: '<tool_call', end: '</tool_call>' },
            { type: 'tool_result', start: '<tool_calls', end: '</tool_calls>' },
            { type: 'tool_result', start: '<tool_response', end: '</tool_response>' },
            { type: 'tool_result', start: '<function_call', end: '</function_call>' },
            { type: 'tool_result', start: '<function_calls', end: '</function_calls>' },
            { type: 'tool_result', start: '<function_response', end: '</function_response>' },
            { type: 'tool_result', start: '<minimax:tool_call', end: '</minimax:tool_call>' },
            { type: 'tool_result', start: '<invoke', end: '</invoke>' },
            { type: 'tool_result', start: '<parameter', end: '</parameter>' },
            { type: 'tool_result', start: '<arg_key', end: '</arg_key>' },
            { type: 'tool_result', start: '<arg_value', end: '</arg_value>' },
            { type: 'tool_result', start: '<pre_dispatch_explanation', end: '</pre_dispatch_explanation>' },
            { type: 'tool_result', start: '<tools', end: '</tools>' },
            { type: 'tool_result', start: '<new_path', end: '</new_path>' },
            { type: 'tool_result', start: '<content', end: '</content>' },
            { type: 'tool_result', start: '<analysis', end: '</analysis>' },
            { type: 'tool_result', start: '<file_content', end: '</file_content>' },
            { type: 'attached_image', start: '<attached_image', end: '</attached_image>' },
            { type: 'sent_file', start: '<sent_file', end: '</sent_file>' },
            { type: 'file_chip', start: '<file_chip', end: '</file_chip>' },
            { type: 'access_request', start: '<access_request', end: '</access_request>' },
        ];

        let firstMatch: { type: string, index: number, startTag: string, endTag: string } | null = null;
        for (const tag of searchTags) {
            const index = text.indexOf(tag.start, currentIndex);
            if (index !== -1) {
                if (
                    !firstMatch
                    || index < firstMatch.index
                    || (index === firstMatch.index && tag.start.length > firstMatch.startTag.length)
                ) {
                    firstMatch = { type: tag.type, index, startTag: tag.start, endTag: tag.end };
                }
            }
        }

        if (!firstMatch) {
            let tail = stripOrphanThinkTags(text.slice(currentIndex));
            const dangling = tail.lastIndexOf("<");
            if (dangling >= 0 && !tail.slice(dangling).includes(">")) {
                tail = tail.slice(0, dangling);
            }
            if (tail) chunks.push({ type: 'text', content: tail });
            break;
        }

        if (firstMatch.index > currentIndex) {
            const segment = stripOrphanThinkTags(text.slice(currentIndex, firstMatch.index));
            if (segment) chunks.push({ type: 'text', content: segment });
        }

        const gtIndex = text.indexOf('>', firstMatch.index);
        let contentStartIndex: number;
        let endIndex: number;
        // `<web_visit ... />` / `<plan_saved ... />` style tags must not swallow the rest of the message.
        const isSelfClosing =
            gtIndex !== -1
            && gtIndex > firstMatch.index
            && text[gtIndex - 1] === '/';

        if (gtIndex === -1) {
            contentStartIndex = text.length;
            endIndex = -1;
        } else if (isSelfClosing) {
            contentStartIndex = gtIndex + 1;
            endIndex = -2; // sentinel: empty self-closing tag
        } else {
            contentStartIndex = gtIndex + 1;
            endIndex = text.indexOf(firstMatch.endTag, contentStartIndex);
        }

        if (endIndex === -2) {
            const content = '';
            const tagFull = text.slice(firstMatch.index, gtIndex + 1);
            if (firstMatch.type === 'edit') {
                chunks.push(parseEditBlock(tagFull, false));
            } else if (firstMatch.type === 'edit_pending') {
                chunks.push(parseEditPendingBlock(tagFull, false));
            } else if (firstMatch.type === 'plan') {
                chunks.push(parsePlanBlock(tagFull));
            } else if (firstMatch.type === 'plan_saved') {
                chunks.push(parsePlanSavedBlock(tagFull, content));
            } else if (firstMatch.type === 'todos') {
                pushOrReplaceTodos(parseTodosBlock(tagFull));
            } else if (firstMatch.type === 'terminal_command') {
                const statusMatch = tagFull.match(/status="([^"]+)"/);
                const idMatch = tagFull.match(/id="([^"]+)"/);
                const sessionMatch = tagFull.match(/session="(\d+)"/);
                const exitMatch = tagFull.match(/exit="(-?\d+)"/);
                chunks.push({
                    type: 'terminal_command',
                    content,
                    command: '',
                    commandId: idMatch ? idMatch[1] : undefined,
                    commandStatus: statusMatch ? statusMatch[1] : 'completed',
                    sessionId: sessionMatch ? Number(sessionMatch[1]) : undefined,
                    exitCode: exitMatch ? Number(exitMatch[1]) : undefined,
                });
            } else if (firstMatch.type === 'git_operation') {
                chunks.push(parseGitOperationBlock(tagFull, content, false));
            } else if (firstMatch.type === 'browse_session') {
                const tagFull = text.slice(firstMatch.index, gtIndex === -1 ? text.length : gtIndex + 1);
                chunks.push(parseRichCard(firstMatch.type, tagFull, content, false));
            } else if (firstMatch.type === 'cat') {
                chunks.push(parseCatBlock(tagFull, content, false));
            } else if (firstMatch.type === 'subagent_ref') {
                chunks.push(parseSubagentRefBlock(tagFull, false));
            } else if (firstMatch.type === 'subagent') {
                chunks.push(parseSubagentBlock(tagFull, content, false));
            } else if (firstMatch.type === 'design_previews') {
                chunks.push(parseDesignPreviewsBlock(tagFull));
            } else if (firstMatch.type === 'review_debate') {
                chunks.push(parseReviewDebateBlock(tagFull));
            } else if (firstMatch.type === 'persona_review') {
                chunks.push(parsePersonaReviewBlock(tagFull));
            } else if (firstMatch.type === 'question' || firstMatch.type === 'questions') {
                chunks.push(parseQuestionBlock(tagFull));
            } else if (firstMatch.type === 'run') {
                chunks.push({ type: 'run', content, command: '' });
            } else if (firstMatch.type === 'web_result' || firstMatch.type === 'search_result') {
                const queryMatch = tagFull.match(/query="([^"]+)"/);
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                    query: queryMatch ? queryMatch[1] : undefined,
                });
            } else if (firstMatch.type === 'web_visit') {
                chunks.push(parseWebVisitBlock(tagFull, false));
            } else if (firstMatch.type === 'inspect_runtime') {
                chunks.push(parseInspectRuntimeBlock(tagFull, content, false));
            } else if (firstMatch.type === 're_view') {
                chunks.push(parseReViewBlock(tagFull, content));
            } else if (firstMatch.type === 'plugin_call') {
                chunks.push(parsePluginCallBlock(tagFull, content, false));
            } else if (firstMatch.type === 'plugin_connect') {
                chunks.push(parsePluginConnectBlock(tagFull));
            } else if (firstMatch.type === 'generated_svg' || firstMatch.type === 'generated_image' || firstMatch.type === 'generated_audio') {
                chunks.push(parseGeneratedMediaBlock(firstMatch.type as "generated_svg" | "generated_image" | "generated_audio", tagFull, content, false));
            } else if (firstMatch.type === 'sent_file') {
                chunks.push(parseSentFileBlock(tagFull, content));
            } else if (firstMatch.type === 'file_chip') {
                chunks.push(parseFileChipBlock(tagFull));
            } else if (firstMatch.type === 'access_request') {
                chunks.push(parseAccessRequestBlock(tagFull, content));
            } else {
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                });
            }
            currentIndex = gtIndex + 1;
            continue;
        }

        if (endIndex === -1) {
            const content = text.slice(contentStartIndex);
            const fullTag = text.slice(firstMatch.index);
            if (firstMatch.type === 'edit') {
                chunks.push(parseEditBlock(fullTag, true));
            } else if (firstMatch.type === 'edit_pending') {
                chunks.push(parseEditPendingBlock(fullTag, true));
            } else if (firstMatch.type === 'plan') {
                chunks.push(parsePlanBlock(fullTag));
            } else if (firstMatch.type === 'plan_saved') {
                chunks.push(parsePlanSavedBlock(fullTag, content));
            } else if (firstMatch.type === 'todos') {
                pushOrReplaceTodos(parseTodosBlock(fullTag));
            } else if (firstMatch.type === 'terminal_command') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                const statusMatch = tagFull.match(/status="([^"]+)"/);
                const idMatch = tagFull.match(/id="([^"]+)"/);
                const sessionMatch = tagFull.match(/session="(\d+)"/);
                const exitMatch = tagFull.match(/exit="(-?\d+)"/);
                const lines = content.split('\n').filter(Boolean);
                const cmd = lines[0]?.trim() || '';
                const reasonLine = lines.find(l => l.includes('Awaiting approval:') || l.includes('Blocked:'));
                const reason = reasonLine?.replace(/^.*?(Awaiting approval:|Blocked:)\s*/, '').trim();
                chunks.push({
                    type: 'terminal_command',
                    content,
                    command: cmd,
                    commandId: idMatch ? idMatch[1] : undefined,
                    commandStatus: statusMatch ? statusMatch[1] : 'pending',
                    commandReason: reason,
                    sessionId: sessionMatch ? Number(sessionMatch[1]) : undefined,
                    exitCode: exitMatch ? Number(exitMatch[1]) : undefined,
                    isGenerating: true,
                });
            } else if (firstMatch.type === 'git_operation') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseGitOperationBlock(tagFull, content, true));
            } else if (firstMatch.type === 'cat') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseCatBlock(tagFull, content, true));
            } else if (firstMatch.type === 'subagent_ref') {
                const tagFull = text.slice(firstMatch.index, gtIndex + 1);
                chunks.push(parseSubagentRefBlock(tagFull, true));
            } else if (firstMatch.type === 'subagent') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseSubagentBlock(tagFull, content, true));
            } else if (firstMatch.type === 'design_previews') {
                chunks.push(parseDesignPreviewsBlock(text.slice(firstMatch.index)));
            } else if (firstMatch.type === 'review_debate') {
                chunks.push(parseReviewDebateBlock(text.slice(firstMatch.index)));
            } else if (firstMatch.type === 'persona_review') {
                chunks.push(parsePersonaReviewBlock(text.slice(firstMatch.index)));
            } else if (firstMatch.type === 'question' || firstMatch.type === 'questions') {
                chunks.push(parseQuestionBlock(text.slice(firstMatch.index)));
            } else if (firstMatch.type === 'run') {
                chunks.push({
                    type: 'run',
                    content,
                    command: content.trim(),
                    isGenerating: true,
                });
            } else if (firstMatch.type === 'web_result' || firstMatch.type === 'search_result') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                const queryMatch = tagFull.match(/query="([^"]+)"/);
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                    query: queryMatch ? queryMatch[1] : undefined,
                    isGenerating: true
                });
            } else if (firstMatch.type === 'web_visit') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseWebVisitBlock(tagFull, true));
            } else if (firstMatch.type === 'inspect_runtime') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseInspectRuntimeBlock(tagFull, content, true));
            } else if (firstMatch.type === 're_view') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseReViewBlock(tagFull, content));
            } else if (firstMatch.type === 'browse_session') {
                const tagFull = text.slice(firstMatch.index, gtIndex === -1 ? text.length : gtIndex + 1);
                chunks.push(parseRichCard(firstMatch.type, tagFull, content, true));
            } else if (firstMatch.type === 'plugin_call') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parsePluginCallBlock(tagFull, content, true));
            } else if (firstMatch.type === 'plugin_connect') {
                chunks.push(parsePluginConnectBlock(text.slice(firstMatch.index, contentStartIndex)));
            } else if (firstMatch.type === 'generated_svg' || firstMatch.type === 'generated_image' || firstMatch.type === 'generated_audio') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseGeneratedMediaBlock(firstMatch.type as "generated_svg" | "generated_image" | "generated_audio", tagFull, content, true));
            } else if (firstMatch.type === 'sent_file') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseSentFileBlock(tagFull, content));
            } else if (firstMatch.type === 'file_chip') {
                chunks.push(parseFileChipBlock(text.slice(firstMatch.index, contentStartIndex)));
            } else if (firstMatch.type === 'access_request') {
                chunks.push(parseAccessRequestBlock(text.slice(firstMatch.index, contentStartIndex), content));
            } else {
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                    isGenerating: true,
                    command: firstMatch.type === 'terminal_command' ? content : undefined
                });
            }
            break;
        } else {
            const content = text.slice(contentStartIndex, endIndex);
            const fullBlock = text.slice(firstMatch.index, endIndex + firstMatch.endTag.length);
            if (firstMatch.type === 'edit') {
                chunks.push(parseEditBlock(fullBlock, false));
            } else if (firstMatch.type === 'edit_pending') {
                chunks.push(parseEditPendingBlock(fullBlock, false));
            } else if (firstMatch.type === 'plan') {
                chunks.push(parsePlanBlock(fullBlock));
            } else if (firstMatch.type === 'plan_saved') {
                chunks.push(parsePlanSavedBlock(fullBlock, content));
            } else if (firstMatch.type === 'todos') {
                pushOrReplaceTodos(parseTodosBlock(fullBlock));
            } else if (firstMatch.type === 'terminal_command') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                const statusMatch = tagFull.match(/status="([^"]+)"/);
                const idMatch = tagFull.match(/id="([^"]+)"/);
                const sessionMatch = tagFull.match(/session="(\d+)"/);
                const exitMatch = tagFull.match(/exit="(-?\d+)"/);
                const lines = content.split('\n').filter(Boolean);
                const cmd = lines[0]?.trim() || '';
                const reasonLine = lines.find(l => l.includes('Awaiting approval:') || l.includes('Blocked:'));
                const reason = reasonLine?.replace(/^.*?(Awaiting approval:|Blocked:)\s*/, '').trim();
                chunks.push({
                    type: 'terminal_command',
                    content,
                    command: cmd,
                    commandId: idMatch ? idMatch[1] : undefined,
                    commandStatus: statusMatch ? statusMatch[1] : 'completed',
                    commandReason: reason,
                    sessionId: sessionMatch ? Number(sessionMatch[1]) : undefined,
                    exitCode: exitMatch ? Number(exitMatch[1]) : undefined,
                    isGenerating: false,
                });
            } else if (firstMatch.type === 'git_operation') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseGitOperationBlock(tagFull, content, false));
            } else if (firstMatch.type === 'cat') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseCatBlock(tagFull, content, false));
            } else if (firstMatch.type === 'subagent_ref') {
                const tagFull = text.slice(firstMatch.index, endIndex + firstMatch.endTag.length);
                chunks.push(parseSubagentRefBlock(tagFull, false));
            } else if (firstMatch.type === 'subagent') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseSubagentBlock(tagFull, content, false));
            } else if (firstMatch.type === 'design_previews') {
                chunks.push(parseDesignPreviewsBlock(fullBlock));
            } else if (firstMatch.type === 'review_debate') {
                chunks.push(parseReviewDebateBlock(fullBlock));
            } else if (firstMatch.type === 'persona_review') {
                chunks.push(parsePersonaReviewBlock(fullBlock));
            } else if (firstMatch.type === 'question' || firstMatch.type === 'questions') {
                chunks.push(parseQuestionBlock(fullBlock));
            } else if (firstMatch.type === 'run') {
                chunks.push({
                    type: 'run',
                    content,
                    command: content.trim(),
                    isGenerating: false,
                });
            } else if (firstMatch.type === 'web_result' || firstMatch.type === 'search_result') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                const queryMatch = tagFull.match(/query="([^"]+)"/);
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                    query: queryMatch ? queryMatch[1] : undefined,
                    isGenerating: false
                });
            } else if (firstMatch.type === 'web_visit') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseWebVisitBlock(tagFull, false));
            } else if (firstMatch.type === 'inspect_runtime') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseInspectRuntimeBlock(tagFull, content, false));
            } else if (firstMatch.type === 're_view') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseReViewBlock(tagFull, content));
            } else if (firstMatch.type === 'browse_session') {
                const tagFull = text.slice(firstMatch.index, gtIndex === -1 ? text.length : gtIndex + 1);
                chunks.push(parseRichCard(firstMatch.type, tagFull, content, false));
            } else if (firstMatch.type === 'plugin_call') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parsePluginCallBlock(tagFull, content, false));
            } else if (firstMatch.type === 'plugin_connect') {
                chunks.push(parsePluginConnectBlock(text.slice(firstMatch.index, contentStartIndex)));
            } else if (firstMatch.type === 'generated_svg' || firstMatch.type === 'generated_image' || firstMatch.type === 'generated_audio') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseGeneratedMediaBlock(firstMatch.type as "generated_svg" | "generated_image" | "generated_audio", tagFull, content, false));
            } else if (firstMatch.type === 'sent_file') {
                const tagFull = text.slice(firstMatch.index, contentStartIndex);
                chunks.push(parseSentFileBlock(tagFull, content));
            } else if (firstMatch.type === 'file_chip') {
                chunks.push(parseFileChipBlock(text.slice(firstMatch.index, contentStartIndex)));
            } else if (firstMatch.type === 'access_request') {
                chunks.push(parseAccessRequestBlock(text.slice(firstMatch.index, contentStartIndex), content));
            } else {
                chunks.push({
                    type: firstMatch.type as Chunk['type'],
                    content,
                    isGenerating: false,
                    command: firstMatch.type === 'terminal_command' ? content : undefined
                });
            }
            currentIndex = endIndex + firstMatch.endTag.length;
        }
    }

    return dedupeTerminalChunks(chunks);
}

/** Merge consecutive plain-text segments so markdown renders as one block. */
function mergeAdjacentTextChunks(chunks: Chunk[]): Chunk[] {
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
type Segment =
    | { kind: 'workflow'; blocks: Chunk[] }
    | { kind: 'chunk'; chunk: Chunk };

function buildSegments(chunks: Chunk[]): Segment[] {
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
function isSelfTalk(line: string): boolean {
    return /nothing (left|more|else) to do|no further action|answer is up above|there(?:'s| is) nothing left/i.test(line);
}

function talkProse(raw: string): string {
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

const TALK_SKIP = new Set([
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

export function MessageRenderer({
    content,
    isGenerating,
    activityLabel,
    isFileEditResolved,
    durationMs,
    skipSubagentSync = true,
    surface = "code",
    talkName = "Shape",
    conversationId,
}: {
    content: string;
    isGenerating?: boolean;
    activityLabel?: string | null;
    isFileEditResolved?: (file: string, replacement?: string) => boolean;
    durationMs?: number;
    skipSubagentSync?: boolean;
    surface?: "code" | "talk";
    talkName?: string;
    conversationId?: string | null;
}) {
    const chunks = useMemo(() => {
        const parsed = parseMessageContent(content);
        if (isGenerating) return parsed;
        return parsed.map((c) => (c.isGenerating ? { ...c, isGenerating: false } : c));
    }, [content, isGenerating]);

    useEffect(() => {
        if (skipSubagentSync) return;
        syncSubagentsFromChunks(chunks, Boolean(isGenerating));
    }, [chunks, isGenerating, skipSubagentSync]); // terminal cards refuse a later running tag inside the store

    const contentChunks = useMemo(() => {
        const merged = mergeAdjacentTextChunks(chunks);
        // A running persona review is superseded by the final block with the same id.
        return merged.filter(
            (c, i) =>
                c.type !== 'persona_review'
                || !merged.some((o, j) => j > i && o.type === 'persona_review' && o.commandId === c.commandId),
        );
    }, [chunks]);
    const browsing = contentChunks.some((c) => c.type === "browse_session");

    // Chronological segments so mid-turn prose sits between tool groups (Cursor-style).
    const segments = useMemo(
        () =>
            buildSegments(
                contentChunks.filter((c) => {
                    if (surface === "talk") {
                        if (TALK_SKIP.has(c.type) || WORKFLOW_CHUNK_TYPES.has(c.type)) return false;
                        return true;
                    }
                    if (browsing && (c.type === "think" || c.type === "thought")) return false;
                    if (WORKFLOW_CHUNK_TYPES.has(c.type)) {
                        return isRenderableWorkflowBlock(c, isGenerating);
                    }
                    return true;
                }),
            ),
        [contentChunks, isGenerating, browsing, surface],
    );

    const workflowSegments = segments.filter((s): s is Extract<Segment, { kind: "workflow" }> => s.kind === "workflow");
    const firstWorkflowIndex = segments.findIndex((s) => s.kind === "workflow");
    const lastWorkflowIndex = (() => {
        for (let i = segments.length - 1; i >= 0; i--) {
            if (segments[i]?.kind === "workflow") return i;
        }
        return -1;
    })();

    const lastBrowseIndex = (() => {
        for (let i = segments.length - 1; i >= 0; i--) {
            const segment = segments[i];
            if (segment?.kind === "chunk" && segment.chunk.type === "browse_session") return i;
        }
        return -1;
    })();

    const hasPendingApproval =
        workflowSegments.some((s) =>
            s.blocks.some(
                (b) =>
                    (b.type === 'terminal_command' || b.type === 'edit_pending' || b.type === 'plugin_call')
                    && b.commandStatus === 'pending',
            ),
        )
        || contentChunks.some((b) => b.type === 'question' && b.commandStatus === 'pending')
        || contentChunks.some((b) => b.type === 'design_previews' && b.commandStatus === 'pending');
    const mediaOnly =
        !!isGenerating
        && contentChunks.some((c) =>
            (c.type === "generated_image" || c.type === "generated_svg" || c.type === "generated_audio")
            && !c.content?.trim()
            && !c.mediaId
            && c.commandStatus !== "failed",
        )
        && !contentChunks.some((c) => c.type === "text" && (c.content || "").trim());
    const pendingMedia = (() => {
        if (!isGenerating) return null;
        const pending = contentChunks.find((chunk) =>
            (chunk.type === "generated_image" || chunk.type === "generated_svg" || chunk.type === "generated_audio")
            && !chunk.content?.trim()
            && !chunk.mediaId
            && chunk.commandStatus !== "failed",
        );
        if (!pending) return null;
        if (pending.type === "generated_svg") return "Generate svg";
        if (pending.type === "generated_audio") return "Generate audio";
        return "Generate image";
    })();
    const showStatusLine = !!isGenerating && (!mediaOnly || Boolean(pendingMedia));
    const browseHost = (() => {
        if (!isGenerating) return null;
        const block = [...contentChunks].reverse().find((chunk) => chunk.type === "browse_session");
        if (!block) return null;
        const raw = (block.visitUrl || block.visitHost || "").trim();
        if (!raw) return "the page";
        try {
            return new URL(raw).host.replace(/^www\./, "") || "the page";
        } catch {
            return raw.replace(/^https?:\/\//, "").split("/")[0] || "the page";
        }
    })();
    const approvalPhrase = !hasPendingApproval
        ? null
        : contentChunks.some((b) => b.type === 'question' && b.commandStatus === 'pending')
          ? "Waiting for your answers"
          : contentChunks.some((b) => b.type === 'design_previews' && b.commandStatus === 'pending')
            ? "Waiting for you to pick a design"
            : "Waiting for approval";
    const liveLabel = activityLabel?.trim() || "";
    const specificLabel = /\b(image|picture|photo|svg|audio)\b/i.test(liveLabel) ? liveLabel : null;
    const statusPhrase = approvalPhrase ?? pendingMedia ?? specificLabel;

    // Text keys follow prose order, not the segment index. A tool block
    // inserted ahead of an existing paragraph must not remount it — a remount
    // restarts the typewriter at the first few characters and the rest stays
    // missing until the turn settles.
    let textOrdinal = 0;
    const renderedSegments = segments.map((segment, index) => {
        const isLastSegment = index === segments.length - 1;

        if (segment.kind === 'workflow') {
            const isFirst = index === firstWorkflowIndex;
            const isLastWf = index === lastWorkflowIndex;
            const active = !!isGenerating && isLastWf;
            if (!workflowIsVisible(segment.blocks, active)) return null;
            return (
                <div key={`wf-${index}`} className="my-1.5 w-full min-w-0 overflow-visible contain-layout">
                    <TurnWorkflowSummary
                        blocks={segment.blocks}
                        isActive={active}
                        durationMs={isFirst ? durationMs : undefined}
                        activityLabel={isLastWf ? activityLabel : null}
                        conversationId={conversationId}
                    />
                </div>
            );
        }

        const chunk = segment.chunk;
        if (chunk.type === 'text') {
            const text = chunk.content;
            if (!text?.trim()) return null;
            const shown = surface === "talk" ? talkProse(text) : text;
            if (!shown.trim()) return null;
            const textKey = `text-${textOrdinal}`;
            textOrdinal += 1;
            return (
                <div
                    key={textKey}
                    className={
                        surface === "talk"
                            ? "mb-0 w-fit max-w-full min-w-0 overflow-visible text-sm font-normal leading-[var(--conversation-line-height)] text-text-primary prose-compact chat-markdown"
                            : "mb-2 w-full min-w-0 overflow-visible text-sm font-normal leading-[var(--conversation-line-height)] text-text-primary prose-compact chat-markdown"
                    }
                >
                    <ChatMarkdown
                        content={shown}
                        isGenerating={isGenerating}
                        isLast={isLastSegment}
                        plain={surface === "talk"}
                    />
                </div>
            );
        }
        if (chunk.type === 'plan_saved') {
            const title = chunk.content || 'Implementation Plan';
            const path = chunk.file || '';
            return (
                <PlanSavedBlock
                    key={`plan-saved-${index}`}
                    title={title}
                    path={path}
                    markdown={chunk.planMarkdown}
                />
            );
        }
        if (chunk.type === 'plan') {
            const blockContent = chunk.content || '';
            const stepMatches = [...blockContent.matchAll(/<step\s+status="([^"]*)">([\s\S]*?)<\/step>/g)];
            const steps = stepMatches.map((m) => ({
                status: m[1] as "done" | "active" | "pending" | "cancelled",
                label: m[2].trim(),
            }));
            return (
                <PlanningBlock
                    key={`plan-${index}`}
                    steps={steps}
                    isGenerating={isGenerating}
                />
            );
        }
        if (chunk.type === 'todos' && chunk.todos?.length) {
            const steps = chunk.todos.map((t) => ({
                status: t.status,
                label: t.label,
            }));
            return (
                <PlanningBlock
                    key={`todos-${index}`}
                    steps={steps}
                    isGenerating={isGenerating}
                />
            );
        }
        if (chunk.type === 'place_map') {
            return <PlaceMap key={`map-${index}`} content={chunk.content} />;
        }
        if (chunk.type === 'shown_images') {
            return <ShownImages key={`photos-${index}`} content={chunk.content} />;
        }
        if (chunk.type === 'chart') return null;
        if (chunk.type === 'insight_card') {
            return <InsightCard key={`insight-${index}`} content={chunk.content} />;
        }
        if (chunk.type === 'browse_session') {
            if (index !== lastBrowseIndex) return null;
            let image = "";
            let x: number | undefined;
            let y: number | undefined;
            let consoleLines: string[] | undefined;
            const parsed = parseCardJson<{ image?: string; media_id?: string; x?: number; y?: number; console?: string[] }>(chunk.content);
            if (parsed) {
                image = parsed.image || "";
                x = parsed.x;
                y = parsed.y;
                consoleLines = parsed.console;
            }
            return (
                <BrowseChatCard
                    key={`browse-${index}`}
                    url={chunk.visitUrl}
                    title={chunk.visitTitle}
                    status={chunk.commandStatus}
                    image={image}
                    mediaId={parsed?.media_id}
                    x={x}
                    y={y}
                    consoleLines={consoleLines}
                    followLive={index === lastBrowseIndex}
                    conversationId={conversationId}
                />
            );
        }
        if (chunk.type === 'plugin_connect') {
            if (!chunk.pluginToolkit) return null;
            return (
                <PluginConnectCard
                    key={`plugin-connect-${index}`}
                    toolkit={chunk.pluginToolkit}
                    name={chunk.pluginLabel}
                    botName={talkName}
                />
            );
        }
        if (chunk.type === 'file_chip') {
            const extra = Number(chunk.query);
            return (
                <EditedFileChip
                    key={`chip-${index}`}
                    name={chunk.file || "file"}
                    path={chunk.content}
                    extra={Number.isFinite(extra) ? extra : 0}
                />
            );
        }
        if (chunk.type === 'access_request') {
            return (
                <AccessRequestCard
                    key={`access-${chunk.commandId || index}`}
                    id={chunk.commandId}
                    title={chunk.visitTitle || "Grant access for this task?"}
                    body={chunk.content || ""}
                    scope={chunk.command || "repo"}
                    conversationId={conversationId}
                />
            );
        }
        if (chunk.type === 'sent_file') {
            return (
                <SentFileCard
                    key={`file-${index}`}
                    name={chunk.file || "File"}
                    title={chunk.mediaPrompt}
                    mime={chunk.query || ""}
                    src={chunk.content || ""}
                />
            );
        }
        if (chunk.type === 'attached_image') {
            const previous = segments[index - 1];
            if (previous?.kind === "chunk" && previous.chunk.type === "attached_image") return null;
            const group = [];
            for (let cursor = index; cursor < segments.length; cursor++) {
                const next = segments[cursor];
                if (next?.kind !== "chunk" || next.chunk.type !== "attached_image") break;
                const src = next.chunk.content?.trim() || "";
                if (src) group.push({ src, alt: next.chunk.file || "" });
            }
            if (group.length === 0) return null;
            return <PhotoStack key={`attached-${index}`} photos={group} align="start" />;
        }
        if (chunk.type === 'design_previews') {
            const n = chunk.designPreviews?.length ?? 0;
            if (n === 0) return null;
            const names = (chunk.designPreviews || [])
                .map((p) => p.name)
                .filter(Boolean)
                .join(" · ");
            return (
                <p key={`design-previews-${index}`} className="my-1 text-sm text-text-muted">
                    {names || `${n} design concept${n === 1 ? "" : "s"}`}
                </p>
            );
        }
        if (chunk.type === 'generated_image') {
            const previous = segments[index - 1];
            if (previous?.kind === "chunk" && previous.chunk.type === "generated_image") return null;
            const group = [];
            for (let cursor = index; cursor < segments.length; cursor++) {
                const next = segments[cursor];
                if (next?.kind !== "chunk" || next.chunk.type !== "generated_image") break;
                group.push(next.chunk);
            }
            const ready = group.filter((item) => (item.content?.trim() || item.mediaId) && item.commandStatus !== "failed");
            const pending = !!isGenerating && group.some((item) => !item.content?.trim() && !item.mediaId && item.commandStatus !== "failed");
            if (ready.length === 0 && !pending) return null;
            return (
                <div key={`photos-${index}`} className="flex flex-col">
                    {pending ? <GeneratingMediaFrame /> : null}
                    {ready.map((item, offset) => (
                        <GeneratedMediaCard
                            key={`media-${index + offset}`}
                            kind="image"
                            src={item.content}
                            mediaId={item.mediaId}
                            name={item.file}
                            prompt={item.mediaPrompt || item.query}
                            failed={false}
                        />
                    ))}
                </div>
            );
        }
        if (chunk.type === 'generated_svg' || chunk.type === 'generated_audio') {
            if (chunk.commandStatus === "failed" || (!chunk.content?.trim() && !chunk.mediaId)) {
                return chunk.isGenerating && chunk.commandStatus !== "failed"
                    ? <GeneratingMediaFrame key={`media-${index}`} />
                    : null;
            }
            const kind = chunk.type === "generated_svg" ? "svg" : "audio";
            return (
                <GeneratedMediaCard
                    key={`media-${index}`}
                    kind={kind}
                    src={chunk.content}
                    mediaId={chunk.mediaId}
                    name={chunk.file}
                    prompt={chunk.mediaPrompt || chunk.query}
                    failed={false}
                />
            );
        }
        if (chunk.type === 'review_debate') {
            return (
                <ReviewDebatePanel
                    key={`review-debate-${index}`}
                    content={chunk.content || ''}
                    model={chunk.reviewModel}
                    status={chunk.commandStatus}
                />
            );
        }
        if (chunk.type === 'persona_review') {
            return null;
        }
        if (chunk.type === 'question') {
            const questions = chunk.questions || [];
            if (questions.length === 0) return null;
            return (
                <QuestionsCard
                    key={`ask-${chunk.commandId || index}`}
                    askId={chunk.commandId}
                    status={chunk.commandStatus}
                    questions={questions}
                    answers={chunk.answers}
                />
            );
        }
        return null;
    });

    return (
        <div className="flex w-fit max-w-full min-w-0 flex-col items-start gap-2 overflow-visible">
            {renderedSegments}
            {showStatusLine ? (
                <div className="mt-1">
                    <GeneratingIndicator label={statusPhrase ?? undefined} browsing={browseHost} />
                </div>
            ) : null}
        </div>
    );
}

export { ChatMarkdown as StreamingMarkdown } from "./view";
