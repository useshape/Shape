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
export { hostnameFromUrl, parseCardJson, decodeXml, dedupeTerminalChunks };
import type { Chunk } from "./renderer-chunk";
export type { Chunk };
import { parseMessageContent } from "./renderer-parse";
export { parseMessageContent };
import { mergeAdjacentTextChunks, parseWebResults, extractWebSearchResults, buildSegments, isSelfTalk, talkProse, TALK_SKIP } from "./renderer-segments";
export { mergeAdjacentTextChunks, parseWebResults, extractWebSearchResults, buildSegments, isSelfTalk, talkProse, TALK_SKIP };
import type { WebSearchResultItem, Segment } from "./renderer-segments";
export type { WebSearchResultItem, Segment };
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
                    key={`access-${index}-${chunk.commandId || "open"}`}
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
