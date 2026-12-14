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

export function hostnameFromUrl(url: string): string {
    return hostnameOf(url);
}

export function parseCardJson<T>(raw: string | undefined): T | null {
    const text = (raw || "").trim();
    if (!text) return null;
    try {
        return JSON.parse(text) as T;
    } catch {
        return null;
    }
}

export function decodeXml(value: string): string {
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

    // Several access cards can share one id when the same grant is emitted
    // more than once. Keep the latest body so React keys stay unique.
    const byAccess = new Map<string, number>();
    chunks.forEach((chunk, index) => {
        if (skip.has(index) || chunk.type !== 'access_request' || !chunk.commandId) return;
        const existing = byAccess.get(chunk.commandId);
        if (existing === undefined) {
            byAccess.set(chunk.commandId, index);
            return;
        }
        const prevLen = chunks[existing].content?.length ?? 0;
        const nextLen = chunk.content?.length ?? 0;
        if (nextLen >= prevLen) {
            skip.add(existing);
            byAccess.set(chunk.commandId, index);
        } else {
            skip.add(index);
        }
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
    todos?: Array<{
        id: string;
        label: string;
        status: "done" | "active" | "pending" | "cancelled";
        detail?: string;
        estimate?: string;
    }>;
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
