"use client";

import { Add20Regular } from "@fluentui/react-icons/headless/svg/add";
import { ChevronUp24Regular } from "@fluentui/react-icons/headless/svg/chevron-up";
import { Calendar20Regular } from "@fluentui/react-icons/headless/svg/calendar";
import { Chat20Filled } from "@fluentui/react-icons/headless/svg/chat";
import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { ChevronDown20Regular } from "@fluentui/react-icons/headless/svg/chevron-down";
import { Color20Regular } from "@fluentui/react-icons/headless/svg/color";
import { Document20Regular } from "@fluentui/react-icons/headless/svg/document";
import { DocumentText20Regular } from "@fluentui/react-icons/headless/svg/document-text";
import { Eye20Regular } from "@fluentui/react-icons/headless/svg/eye";
import { DocumentEdit24Regular } from "@fluentui/react-icons/headless/svg/document-edit";
import { Shield20Regular } from "@fluentui/react-icons/headless/svg/shield";
import { Image20Regular } from "@fluentui/react-icons/headless/svg/image";




import React from "react";
import { Icon } from "@/components/ui/icon";



import { cn } from "@/lib/utils";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuTrigger,
    DropdownMenuLabel,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
} from "@/components/ui/dropdown";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuShortcut,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { providerIcon } from "@/lib/ui/provider-icon";
import { MentionPicker } from "../mentions";
import { PendingEditsPanel } from "../edits";
import { composerGhost, composerSpell, loadComposerPrompts, rememberComposerPrompt } from "@/lib/chat/composer-complete";
import {
    ComposerTasksStrip,
    type ComposerTaskItem,
} from "../activity";
import { QueuedMessagesPanel, type QueuedMessage } from "../queue";
import { ComposerAttachments, type ComposerAttachment } from "../attachments";
import { composerAcceptAttribute, isAllowedComposerFile } from "../files";
import { MediaLightbox } from "../../blocks/lightbox";
import { formatMentionToken, mentionDisplayLabel, mentionRanges, shortenMentionTokensInText } from "@/lib/chat/mentions";
import {
    SHAPE_CLIP_CODE,
    codeAttachmentFile,
    matchRememberedClip,
    pasteIsLarge,
    pastedTextFile,
    terminalAttachmentFile,
} from "@/features/chat/lib/shape-clip";
import { slashCommandRanges } from "@/lib/chat/workflows";
import { planComposerKeyDown } from "@/lib/chat/composer-keydown";
import { revealComposerCaret, syncComposerOverlayScroll, withCaretPreserved } from "@/lib/chat/composer-scroll";
import { listSkills, subscribeSkills, type Skill } from "@/lib/chat/skills";
import { modelMenuNotice } from "@/lib/catalog/menu";
import { defaultFreeModelId, getVisibleModels, isApiModel, resolveChatModels, sanitizeEnabledModels, type ModelInfo } from "@/lib/settings/models";
import {
    getCatalogDefaultEnabledIds,
    getCatalogModels,
    getCatalogProviderOrder,
    isCatalogModelAllowed,
    useShapeCatalog,
} from "@/lib/catalog/store";
import { commands, useProjectState } from "@/lib/backend";
import { CommitMenu } from "@/features/agent/workspace/commit-menu";
import { updateSettingSection, useSettings, type AutoRunModeSetting } from "@/lib/settings";
import { ChatUsageButton } from "../usage";
import { useShapeAuth } from "@/lib/cloud/store";
import { SearchInput } from "@/components/ui/search";
import { SplitSpinner } from "@/components/ui/split-spinner";
import { composerSteerQuery, estimateSendCredits, samePredictorPacks, type PredictorPacks } from "@/lib/chat/estimate-tokens";
import { loadSteerExtras } from "@/lib/chat/steer-preview";
import { ContextChip, MentionChipIcon, WorkflowChipIcon } from "../../message/context-chip";
import { effortDisplayLabel, effortsForModel, type ReasoningEffort } from "../reasoning-effort";
import { ShapeAutoIcon } from "@/lib/ui/provider-icon";
import { WorkerMark } from "@/features/agent/sidebar/worker-mark";
import { Add20Filled } from "@fluentui/react-icons";

export function formatContextWindow(raw?: string): string {
    const t = (raw ?? "").trim();
    if (!t) return "";
    return t.replace(/([0-9.]+)\s*K\b/i, "$1k").replace(/([0-9.]+)\s*M\b/i, "$1m");
}

export function contextWindowTokens(raw?: string): number | null {
    const t = (raw ?? "").trim();
    const m = t.match(/^([0-9.]+)\s*([KM])$/i);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    return m[2].toUpperCase() === "M" ? Math.round(n * 1_000_000) : Math.round(n * 1000);
}

/** Listed provider USD per 1M tokens, marked up the same way billing turns them into credits. */
export const CREDIT_USD = 0.02;
export const COST_MARKUP = 1.4;
/** A middle-length agent turn. Real spend follows how long the prompt is. */
export const ESTIMATE_INPUT_TOKENS = 25_000;
export const ESTIMATE_OUTPUT_TOKENS = 1_500;

export function estimateCredits(model: ModelInfo): string | null {
    if (model.inputCost <= 0 && model.outputCost <= 0) return null;
    const usd =
        (ESTIMATE_INPUT_TOKENS / 1_000_000) * model.inputCost +
        (ESTIMATE_OUTPUT_TOKENS / 1_000_000) * model.outputCost;
    const credits = (usd * COST_MARKUP) / CREDIT_USD;
    if (!Number.isFinite(credits) || credits <= 0) return null;
    if (credits < 0.1) return credits.toFixed(2);
    if (credits < 10) return credits.toFixed(1);
    return String(Math.round(credits));
}

/**
 * Artificial Analysis Intelligence Index, 0–100.
 * Scores OpenRouter publishes on `benchmarks.artificial_analysis.intelligence_index`
 * are copied from that field (checked 2026-11-21). Where that field is empty, the
 * number is a published Artificial Analysis Intelligence Index for the same model.
 * Models with no published index are omitted on purpose.
 */
const INTELLIGENCE_INDEX: Record<string, number> = {
    "anthropic/claude-opus-5.5": 59.1,
    "anthropic/claude-sonnet-5.5": 54.5,
    "anthropic/claude-haiku-5.5": 36.5,
    "x-ai/grok-4.7": 35.5,
    "qwen/qwen3.8-max-0902": 33.7,
    "deepseek/deepseek-v4.1-flash": 32.6,
    "z-ai/glm-5.3": 31.7,
    "google/gemini-3.8-flash": 30.8,
    "qwen/qwen3.8-flash": 28.6,
    "z-ai/glm-5.3-flash": 27.8,
    "mistralai/mistral-large-4-0": 26.1,
    "openai/gpt-5.6-luna": 23.8,
    "deepseek/deepseek-v4-pro": 20.8,
    "qwen/qwen3.8-27b": 20.1,
    "minimax/minimax-m3": 18.9,
    "meta-llama/llama-4-maverick": 10,
    "mistralai/devstral-2512": 9,
    "mistralai/mistral-small-2603": 4.3,
};

export const QUALITY_STOPS = 10;
/** Left stops stay grey, the middle goes green, the far end is purple. */
export const QUALITY_STOP_COLORS = [
    "#8a8a8a",
    "#8e8e88",
    "#7d9478",
    "#5ea874",
    "#3fbe78",
    "#2fbf86",
    "#2aaa84",
    "#4a8fd4",
    "#6d6eef",
    "#8b5cf6",
];

export function intelligenceFor(id: string): number | undefined {
    const key = id.trim().toLowerCase().replace(/:free$/, "");
    if (INTELLIGENCE_INDEX[key] != null) return INTELLIGENCE_INDEX[key];
    const slug = key.split("/").pop() ?? key;
    const hit = Object.entries(INTELLIGENCE_INDEX).find(([name]) => name === slug || name.endsWith(`/${slug}`));
    return hit?.[1];
}

export const ModelTooltip = ({ model }: { model: ModelInfo }) => {
    const ctx = formatContextWindow(model.contextWindow);
    const cost = estimateCredits(model);
    const quality = intelligenceFor(model.id);
    const filled = quality == null ? 0 : Math.min(QUALITY_STOPS, Math.ceil((quality / 100) * QUALITY_STOPS));

    return (
        <div className="flex min-w-[220px] max-w-[280px] select-none flex-col gap-1.5 p-3">
            <div className="flex items-center gap-1.5 text-sm font-normal leading-tight text-text-primary">
                {providerIcon(model.id, 16)}
                <span className="min-w-0">{model.name}</span>
            </div>
            {model.description ? (
                <p className="text-xs leading-snug text-text-secondary">{model.description}</p>
            ) : null}
            {quality != null ? (
                <div
                    className="mt-0.5 flex items-center gap-2"
                    aria-label={`Intelligence ${Math.round(quality)}`}
                >
                    <div className="flex min-w-[9rem] flex-1 gap-0.5">
                        {QUALITY_STOP_COLORS.map((color, i) => (
                            <span
                                key={color}
                                className="h-1.5 flex-1 rounded-[2px]"
                                style={{ backgroundColor: i < filled ? color : "rgba(255,255,255,0.12)" }}
                            />
                        ))}
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-text-muted">
                        {Math.round(quality)}
                    </span>
                </div>
            ) : null}
            {ctx ? (
                <p className="text-xs text-text-muted">{ctx} context</p>
            ) : null}
            {cost ? (
                <div className="mt-0.5 pt-2">
                    <div className="flex items-baseline justify-between gap-3">
                        <span className="text-xs text-text-muted">Average</span>
                        <span className="text-xs tabular-nums text-text-primary">{cost}% Usage</span>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

export const ModelItem = ({
    model,
    isSelected,
    onSelect,
    disabled = false,
    disabledReason,
}: {
    model: ModelInfo,
    isSelected: boolean,
    onSelect: (id: string) => void,
    disabled?: boolean,
    disabledReason?: string,
}) => {
    const unavailableTooltip =
        disabledReason ??
        "Direct model selection for this model is limited to paid plans. Upgrade to use.";

    return (
        <Tooltip
            side="right"
            align="start"
            sideOffset={6}
            delayDuration={200}
            className={disabled ? "px-2.5 py-2" : "p-0!"}
            content={
                disabled ? (
                    <span className="text-xs leading-snug text-text-secondary">{unavailableTooltip}</span>
                ) : (
                    <ModelTooltip model={model} />
                )
            }
        >
            <DropdownMenuItem
                onClick={(event) => {
                    if (disabled) {
                        event.preventDefault();
                        return;
                    }
                    onSelect(model.id);
                }}
                onKeyDown={(event) => {
                    if (disabled && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                    }
                }}
                aria-disabled={disabled || undefined}
                className={cn(
                    "flex items-center cursor-pointer w-full",
                    isSelected && "bg-panel-hover",
                    disabled && "opacity-40 cursor-not-allowed",
                )}
            >
                <div className="flex items-center gap-1.5 w-full">
                    {providerIcon(model.id, 16)}
                    <span className="flex-1 font-regular text-sm text-text-primary group-hover:text-text-primary transition-colors">
                        {model.name}
                    </span>
                    {isApiModel(model) ? (
                        <span className="shrink-0 text-sm font-normal text-text-muted">API</span>
                    ) : null}
                    {isSelected && <Icon icon={Checkmark20Regular} className="text-text-primary font-bold" />}
                </div>
            </DropdownMenuItem>
        </Tooltip>
    );
};

/** Same chip as a sent message, laid over the raw token so the caret stays put. */
