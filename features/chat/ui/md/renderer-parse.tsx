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
import { AccessRequestCard } from '../blocks/access-request';
import { ReviewDebatePanel } from '../blocks/debate';
import { GeneratingMediaFrame } from '../blocks/border-glow';
import { PlaceMap, ShownImages } from '../blocks/place-map';
import { InsightCard } from '../blocks/chart';
import { parseQuestionsPayload } from '../blocks/questions';
import { hostnameOf } from '@/lib/ui/favicon';

import { hostnameFromUrl, parseCardJson, decodeXml, dedupeTerminalChunks } from "./renderer-chunk";
import type { Chunk } from "./renderer-chunk";

type ChatMessageContent = { content: string };
const parsedByChatMessage = new WeakMap<ChatMessageContent, { content: string; chunks: Chunk[] }>();
const parsedByText = new Map<string, Chunk[]>();
const PARSED_TEXT_CACHE_LIMIT = 12;
const HUGE_PARSE_CHARS = 4096;

type TagSpec = { type: string; start: string; end: string };
type TagMatch = { type: string; index: number; startTag: string; endTag: string };
type IncrementalParse = {
    raw: string;
    normalized: string;
    resume: number;
    prefixText: string;
    prefixChunks: Chunk[];
    chunks: Chunk[];
};

let lastIncremental: IncrementalParse | null = null;

const SEARCH_TAGS: TagSpec[] = [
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

function normalizeParseInput(text: string): string {
    return stripLeakedToolCode(text.replace(/<turn_stopped\s*\/>/gi, ""));
}

function findFirstTag(text: string, from: number): TagMatch | null {
    let firstMatch: TagMatch | null = null;
    for (const tag of SEARCH_TAGS) {
        const index = text.indexOf(tag.start, from);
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
    return firstMatch;
}

/** Start of the still-growing tail: open tag, dangling `<`, or prose after the last closed block. */
function unstableTailStart(text: string): number {
    let index = 0;
    let stable = 0;
    while (index < text.length) {
        const match = findFirstTag(text, index);
        if (!match) {
            const tail = text.slice(index);
            const dangling = tail.lastIndexOf("<");
            if (dangling >= 0 && !tail.slice(dangling).includes(">")) return index + dangling;
            return stable;
        }
        if (match.index > index) stable = match.index;
        const gtIndex = text.indexOf(">", match.index);
        if (gtIndex === -1) return match.index;
        const selfClosing = gtIndex > match.index && text[gtIndex - 1] === "/";
        if (selfClosing) {
            stable = gtIndex + 1;
            index = stable;
            continue;
        }
        const endIndex = text.indexOf(match.endTag, gtIndex + 1);
        if (endIndex === -1) return match.index;
        stable = endIndex + match.endTag.length;
        index = stable;
    }
    return stable;
}

function mergePrefixTail(prefix: Chunk[], tail: Chunk[]): Chunk[] {
    if (prefix.length === 0) return tail;
    if (tail.length === 0) return prefix;
    const last = prefix[prefix.length - 1];
    const first = tail[0];
    if (last?.type === "text" && first?.type === "text") {
        return [
            ...prefix.slice(0, -1),
            { type: "text", content: `${last.content || ""}${first.content || ""}` },
            ...tail.slice(1),
        ];
    }
    return [...prefix, ...tail];
}

function rememberParsed(text: string, chunks: Chunk[]) {
    if (text.length >= HUGE_PARSE_CHARS) {
        for (const key of parsedByText.keys()) {
            if (key.length >= HUGE_PARSE_CHARS) parsedByText.delete(key);
        }
    }
    parsedByText.set(text, chunks);
    if (parsedByText.size > PARSED_TEXT_CACHE_LIMIT) {
        const oldest = parsedByText.keys().next().value;
        if (oldest !== undefined) parsedByText.delete(oldest);
    }
}

function rememberIncremental(raw: string, normalized: string, chunks: Chunk[]) {
    const resume = unstableTailStart(normalized);
    const prefixText = normalized.slice(0, resume);
    const prefixChunks =
        lastIncremental
        && lastIncremental.resume === resume
        && lastIncremental.prefixText === prefixText
            ? lastIncremental.prefixChunks
            : (resume === 0 ? [] : parseNormalizedBody(prefixText));
    lastIncremental = { raw, normalized, resume, prefixText, prefixChunks, chunks };
}

/** Reuse parsed chunks for unchanged transcript messages across chat consumers. */
export function parseMessageForChat(message: ChatMessageContent): Chunk[] {
    const cached = parsedByChatMessage.get(message);
    if (cached?.content === message.content) return cached.chunks;

    const chunks = parseMessageContent(message.content);
    parsedByChatMessage.set(message, { content: message.content, chunks });
    return chunks;
}

export function parseMessageContent(text: string): Chunk[] {
    const cached = parsedByText.get(text);
    if (cached) return cached;

    const normalized = normalizeParseInput(text);
    let chunks: Chunk[];
    if (
        lastIncremental
        && text.startsWith(lastIncremental.raw)
        && text.length >= lastIncremental.raw.length
        && normalized.startsWith(lastIncremental.normalized)
    ) {
        const resume = lastIncremental.resume;
        const prefixText = normalized.slice(0, resume);
        const prefixChunks =
            prefixText === lastIncremental.prefixText
                ? lastIncremental.prefixChunks
                : (resume === 0 ? [] : parseNormalizedBody(prefixText));
        const tailChunks = parseNormalizedBody(normalized.slice(resume));
        chunks = dedupeTerminalChunks(mergePrefixTail(prefixChunks, tailChunks));
    } else {
        chunks = dedupeTerminalChunks(parseNormalizedBody(normalized));
    }

    rememberIncremental(text, normalized, chunks);
    rememberParsed(text, chunks);
    return chunks;
}

function parseNormalizedBody(text: string): Chunk[] {
    // Older transcripts may have saved the model's outer result wrapper.
    const prose = (raw: string) => stripOrphanThinkTags(raw)
        .replace(/^\s*<result>([\s\S]*?)<\/result>\s*$/i, "$1");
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
            const id = decodeXml(attrs.match(/\bid="([^"]*)"/)?.[1] ?? '');
            const detail = decodeXml(attrs.match(/detail="([^"]*)"/)?.[1] ?? '');
            const estimate = decodeXml(attrs.match(/estimate="([^"]*)"/)?.[1] ?? '');
            const assigneeId = decodeXml(attrs.match(/assignee="([^"]*)"/)?.[1] ?? '');
            const statusRaw = (attrs.match(/status="([^"]*)"/)?.[1] ?? 'pending').toLowerCase();
            const status: "done" | "active" | "pending" | "cancelled" =
                statusRaw === 'completed' || statusRaw === 'done' || statusRaw === 'complete'
                    ? 'done'
                    : statusRaw === 'in_progress' || statusRaw === 'active'
                        ? 'active'
                        : statusRaw === 'cancelled' || statusRaw === 'canceled'
                            ? 'cancelled'
                            : 'pending';
            return {
                id,
                label: (m[2] ?? '').trim(),
                status,
                ...(detail ? { detail } : {}),
                ...(estimate ? { estimate } : {}),
                ...(assigneeId ? { assigneeId } : {}),
            };
        });
        return {
            type: 'todos',
            content: title,
            todos,
        };
    };

    const pushTodos = (chunk: Chunk) => {
        chunks.push(chunk);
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
            subagentMetadataOnly: getAttr('render') === 'metadata',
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
        const firstMatch = findFirstTag(text, currentIndex);

        if (!firstMatch) {
            let tail = prose(text.slice(currentIndex));
            const dangling = tail.lastIndexOf("<");
            if (dangling >= 0 && !tail.slice(dangling).includes(">")) {
                tail = tail.slice(0, dangling);
            }
            if (tail) chunks.push({ type: 'text', content: tail });
            break;
        }

        if (firstMatch.index > currentIndex) {
            const segment = prose(text.slice(currentIndex, firstMatch.index));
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
                pushTodos(parseTodosBlock(tagFull));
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
                pushTodos(parseTodosBlock(fullTag));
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
                pushTodos(parseTodosBlock(fullBlock));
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

    return chunks;
}

/** Merge consecutive plain-text segments so markdown renders as one block. */
