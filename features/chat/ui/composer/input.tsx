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
import { MentionPicker } from "./mentions";
import { PendingEditsPanel } from "./edits";
import { composerGhost, composerSpell, loadComposerPrompts, rememberComposerPrompt } from "@/lib/chat/composer-complete";
import {
    ComposerTasksStrip,
    type ComposerTaskItem,
} from "./activity";
import { QueuedMessagesPanel, type QueuedMessage } from "./queue";
import { ComposerAttachments, isImageFile, isAudioFile, type ComposerAttachment } from "./attachments";
import { MediaLightbox } from "../blocks/lightbox";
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
import { revealComposerCaret, syncComposerOverlayScroll } from "@/lib/chat/composer-scroll";
import { listSkills, subscribeSkills, type Skill } from "@/lib/chat/skills";
import { getVisibleModels, isApiModel, resolveChatModels, sanitizeEnabledModels, type ModelInfo } from "@/lib/settings/models";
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
import { ChatUsageButton } from "./usage";
import { useShapeAuth } from "@/lib/cloud/store";
import { SearchInput } from "@/components/ui/search";
import { SplitSpinner } from "@/components/ui/split-spinner";
import { estimateSendCredits, type PredictorPacks } from "@/lib/chat/estimate-tokens";
import { loadSteerExtras } from "@/lib/chat/steer-preview";
import { ContextChip, MentionChipIcon, WorkflowChipIcon } from "../message/context-chip";
import { effortsForModel, type ReasoningEffort } from "./reasoning-effort";
import { ShapeAutoIcon } from "@/lib/ui/provider-icon";
import { WorkerMark } from "@/features/agent/sidebar/worker-mark";
import { Add20Filled } from "@fluentui/react-icons";
export type { ReasoningEffort };

type ChatInputProps = {
    inputValue: string;
    isLoading: boolean;
    webSearch: string;
    uploadedFiles: ComposerAttachment[];
    onInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
    onSendMessage: () => void;
    onStopMessage: () => void;
    setWebSearch: (s: string) => void;
    setUploadedFiles: React.Dispatch<React.SetStateAction<ComposerAttachment[]>>;
    addUploadedFiles: (files: File[], peaks?: number[][]) => void;
    handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
    selectedModel: string;
    setSelectedModel: (m: string) => void;
    selectedMode?: string;
    setSelectedMode?: (m: string) => void;
    selectedWorkerModels?: string[];
    setSelectedWorkerModels?: (models: string[]) => void;
    multiSelectModels?: boolean;
    hideModeSelect?: boolean;
    reasoningEffort: ReasoningEffort;
    setReasoningEffort: (e: ReasoningEffort) => void;
    modelEfforts?: Record<string, ReasoningEffort>;
    setModelEffort?: (modelId: string, effort: ReasoningEffort) => void;
    /** Earlier messages in this chat. Their text is part of the next request. */
    historyMessages?: { content: string }[];
    pendingEdits?: { id: string; file: string; original: string; replacement: string; baseline?: string }[];
    onAcceptAllEdits?: () => void;
    onRejectAllEdits?: () => void;
    onAcceptEdit?: (id: string) => void;
    onRejectEdit?: (id: string) => void;
    taskItems?: ComposerTaskItem[];
    queuedMessages?: QueuedMessage[];
    onEditQueuedMessage?: (id: string) => void;
    onRemoveQueuedMessage?: (id: string) => void;
    onSendQueuedNow?: (id: string) => void;
    projectRuleFiles?: string[];
    onNewChat?: () => void;
    /** Tighter chrome for empty-chat centered layout */
    variant?: "default" | "empty";
    talkSurface?: boolean;
    talkName?: string;
    talkMark?: { shape: "circle" | "square" | "triangle" | "cloud"; color: string } | null;
    /** Code mode with no folder: composer is a folder-open prompt. */
    folderLocked?: boolean;
};

function formatContextWindow(raw?: string): string {
    const t = (raw ?? "").trim();
    if (!t) return "";
    return t.replace(/([0-9.]+)\s*K\b/i, "$1k").replace(/([0-9.]+)\s*M\b/i, "$1m");
}

function contextWindowTokens(raw?: string): number | null {
    const t = (raw ?? "").trim();
    const m = t.match(/^([0-9.]+)\s*([KM])$/i);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    return m[2].toUpperCase() === "M" ? Math.round(n * 1_000_000) : Math.round(n * 1000);
}

/** Listed provider USD per 1M tokens, marked up the same way billing turns them into credits. */
const CREDIT_USD = 0.02;
const COST_MARKUP = 1.4;
/** A middle-length agent turn. Real spend follows how long the prompt is. */
const ESTIMATE_INPUT_TOKENS = 25_000;
const ESTIMATE_OUTPUT_TOKENS = 1_500;

function estimateCredits(model: ModelInfo): string | null {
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

const QUALITY_STOPS = 10;
/** Left stops stay grey, the middle goes green, the far end is purple. */
const QUALITY_STOP_COLORS = [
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

function intelligenceFor(id: string): number | undefined {
    const key = id.trim().toLowerCase().replace(/:free$/, "");
    if (INTELLIGENCE_INDEX[key] != null) return INTELLIGENCE_INDEX[key];
    const slug = key.split("/").pop() ?? key;
    const hit = Object.entries(INTELLIGENCE_INDEX).find(([name]) => name === slug || name.endsWith(`/${slug}`));
    return hit?.[1];
}

const ModelTooltip = ({
    model,
    effort,
    onEffort,
}: {
    model: ModelInfo;
    effort?: ReasoningEffort;
    onEffort?: (effort: ReasoningEffort) => void;
}) => {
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
            {onEffort ? (
                <div className="mt-1 flex flex-wrap gap-1 border-t border-border-subtle pt-2">
                    {effortsForModel(model.id).map((stop) => (
                        <button
                            key={stop.value}
                            type="button"
                            className={cn(
                                "rounded-full px-2 py-0.5 text-xs",
                                effort === stop.value
                                    ? "bg-white text-black"
                                    : "bg-white/8 text-text-secondary hover:text-text-primary",
                            )}
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                onEffort(stop.value);
                            }}
                        >
                            {stop.label}
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
};

const ModelItem = ({
    model,
    isSelected,
    onSelect,
    disabled = false,
    disabledReason,
    effort,
    onEffort,
}: {
    model: ModelInfo,
    isSelected: boolean,
    onSelect: (id: string) => void,
    disabled?: boolean,
    disabledReason?: string,
    effort?: ReasoningEffort,
    onEffort?: (effort: ReasoningEffort) => void,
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
            className={disabled ? "px-2.5 py-2" : "pointer-events-auto p-0!"}
            content={
                disabled ? (
                    <span className="text-xs leading-snug text-text-secondary">{unavailableTooltip}</span>
                ) : (
                    <ModelTooltip model={model} effort={effort} onEffort={onEffort} />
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

// Allowed file extensions for upload
const IMAGE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'tiff', 'tif', 'avif', 'heic', 'heif'
]);

const CODE_EXTENSIONS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'java', 'c', 'cpp', 'h', 'hpp',
    'css', 'scss', 'less', 'html', 'xml', 'svg', 'json', 'toml', 'yaml', 'yml',
    'md', 'mdx', 'sh', 'bat', 'ps1', 'rb', 'php', 'swift', 'kt', 'kts', 'dart',
    'lua', 'r', 'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'makefile',
    'gitignore', 'env', 'ini', 'cfg', 'conf', 'txt', 'log', 'csv', 'lock'
]);

/** Binary assets the agent can write into the project (fonts, icons, etc.). */
const ASSET_EXTENSIONS = new Set([
    'ttf', 'otf', 'woff', 'woff2', 'eot',
    'ico', 'icns',
    'pdf',
]);

const VIDEO_EXTENSIONS = new Set([
    'mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v', 'wmv', 'flv', 'mpeg', 'mpg',
]);

function getFileExtension(name: string): string {
    const parts = name.split('.');
    return parts.length > 1 ? parts.pop()!.toLowerCase() : '';
}

function isCodeFile(file: File): boolean {
    return CODE_EXTENSIONS.has(getFileExtension(file.name));
}

function isAssetFile(file: File): boolean {
    return ASSET_EXTENSIONS.has(getFileExtension(file.name));
}

function isVideoFile(file: File): boolean {
    if (file.type.startsWith("video/")) return true;
    return VIDEO_EXTENSIONS.has(getFileExtension(file.name));
}

function isAllowedFile(file: File): boolean {
    if (isVideoFile(file)) return false;
    return isImageFile(file) || isCodeFile(file) || isAudioFile(file) || isAssetFile(file);
}

/** Same chip as a sent message, laid over the raw token so the caret stays put. */
function ComposerMirrorChip({ raw, icon, label }: { raw: string; icon: React.ReactNode; label: string }) {
    return (
        <span className="relative inline">
            <span className="invisible">{raw}</span>
            <span className="absolute top-1/2 left-0 -translate-y-1/2">
                <ContextChip icon={icon} className="mx-0 my-0">
                    {label}
                </ContextChip>
            </span>
        </span>
    );
}

const COMPOSER_HINTS = [
    "Ask a task. @ for files. / for a workflow.",
    "Escape stops the current turn.",
    "Queue a follow-up while the agent is working.",
    "Drop a screenshot to redesign",
    "Paste a stack trace to debug",
] as const;

function SlideChevron({ group }: { group: "model" | "effort" }) {
    return (
        <span
            className={cn(
                "inline-flex w-0 shrink-0 items-center justify-end overflow-hidden opacity-0 transition-[width,opacity] duration-150",
                group === "model"
                    ? "group-hover/model:ml-1 group-hover/model:w-5 group-hover/model:opacity-100 group-data-[state=open]/model:ml-1 group-data-[state=open]/model:w-5 group-data-[state=open]/model:opacity-100"
                    : "group-hover/effort:ml-1 group-hover/effort:w-5 group-hover/effort:opacity-100 group-data-[state=open]/effort:ml-1 group-data-[state=open]/effort:w-5 group-data-[state=open]/effort:opacity-100",
            )}
        >
            <Icon
                icon={ChevronDown20Regular}
                className="size-4"
                style={{ width: 16, height: 16, minWidth: 16, minHeight: 16 }}
            />
        </span>
    );
}

function RotatingComposerHint({ paused }: { paused: boolean }) {
    const [index, setIndex] = React.useState(0);
    const [phase, setPhase] = React.useState<"in" | "out" | "enter">("in");
    const indexRef = React.useRef(0);

    React.useEffect(() => {
        if (paused) {
            setPhase("in");
            return;
        }
        let exitTimer: ReturnType<typeof setTimeout> | undefined;
        let enterTimer: ReturnType<typeof setTimeout> | undefined;
        const hold = window.setInterval(() => {
            setPhase("out");
            exitTimer = setTimeout(() => {
                indexRef.current = (indexRef.current + 1) % COMPOSER_HINTS.length;
                setIndex(indexRef.current);
                setPhase("enter");
                enterTimer = setTimeout(() => setPhase("in"), 30);
            }, 320);
        }, 8000);
        return () => {
            window.clearInterval(hold);
            if (exitTimer) clearTimeout(exitTimer);
            if (enterTimer) clearTimeout(enterTimer);
        };
    }, [paused]);

    return (
        <div className="t-composer-hint pl-3" aria-hidden>
            <span className="text-sm text-text-muted" data-phase={phase}>
                {COMPOSER_HINTS[index]}
            </span>
        </div>
    );
}

function EdgeFadeRow({ children, className }: { children: React.ReactNode; className?: string }) {
    const ref = React.useRef<HTMLDivElement>(null);
    const [edges, setEdges] = React.useState({ left: false, right: false });
    React.useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const measure = () => {
            const max = el.scrollWidth - el.clientWidth;
            setEdges({ left: el.scrollLeft > 2, right: max - el.scrollLeft > 2 });
        };
        const onWheel = (event: WheelEvent) => {
            const max = el.scrollWidth - el.clientWidth;
            if (max <= 1) return;
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
                ? 48
                : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
                  ? el.clientWidth
                  : 1;
            const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            const delta = raw * unit;
            if (delta === 0) return;
            const next = Math.max(0, Math.min(max, el.scrollLeft + delta));
            if (next === el.scrollLeft) return;
            event.preventDefault();
            el.scrollLeft = next;
        };
        measure();
        el.addEventListener("scroll", measure, { passive: true });
        el.addEventListener("wheel", onWheel, { capture: true, passive: false });
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => {
            el.removeEventListener("scroll", measure);
            el.removeEventListener("wheel", onWheel, true);
            observer.disconnect();
        };
    }, []);
    const mask = edges.left || edges.right
        ? `linear-gradient(to right, ${edges.left ? "transparent" : "#000"} 0, #000 24px, #000 calc(100% - 24px), ${edges.right ? "transparent" : "#000"} 100%)`
        : undefined;
    return (
        <div
            ref={ref}
            className={cn(
                "no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto px-1 [&>*]:shrink-0",
                className,
            )}
            style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        >
            {children}
        </div>
    );
}

export function ChatInput({
    inputValue,
    isLoading,
    uploadedFiles,
    onInputChange,
    onKeyDown,
    onSendMessage,
    onStopMessage,
    setUploadedFiles,
    addUploadedFiles,
    selectedModel,
    setSelectedModel,
    selectedWorkerModels = [],
    setSelectedWorkerModels,
    multiSelectModels = false,
    hideModeSelect: _hideModeSelect = false,
    reasoningEffort,
    setReasoningEffort,
    modelEfforts,
    setModelEffort,
    historyMessages = [],
    pendingEdits = [],
    onAcceptAllEdits,
    onRejectAllEdits,
    onAcceptEdit,
    onRejectEdit,
    taskItems = [],
    queuedMessages = [],
    onEditQueuedMessage,
    onRemoveQueuedMessage,
    onSendQueuedNow,
    projectRuleFiles = [],
    onNewChat,
    variant = "default",
    talkSurface = false,
    talkName = "Shape",
    talkMark = null,
    folderLocked = false,
    activityLabel = null,
    optimizingPrompt = false,
}: Omit<ChatInputProps, "webSearch" | "setWebSearch" | "handleFileUpload"> & {
    activityLabel?: string | null;
    optimizingPrompt?: boolean;
}) {

    const settings = useSettings();
    const shapeAuth = useShapeAuth();
    const { project_path } = useProjectState();
    const { catalog } = useShapeCatalog();
    const allModels = resolveChatModels(getCatalogModels());
    const textareaRef = React.useRef<HTMLTextAreaElement>(null);
    const mentionOverlayRef = React.useRef<HTMLDivElement>(null);
    const composerBoxRef = React.useRef<HTMLDivElement>(null);
    const [mentionOpen, setMentionOpen] = React.useState(false);
    const [mentionQuery, setMentionQuery] = React.useState("");
    const [mentionCaret, setMentionCaret] = React.useState(0);
    const [slashOpen, setSlashOpen] = React.useState(false);
    const [slashQuery, setSlashQuery] = React.useState("");
    const handleInputChangeWithMentions = React.useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const raw = e.target.value;
        const caretRaw = e.target.selectionStart ?? raw.length;
        const shortened = shortenMentionTokensInText(raw);
        const delta = raw.length - shortened.length;
        const caret = Math.max(0, caretRaw - (delta > 0 && caretRaw > shortened.length ? delta : 0));
        // If we collapsed a long path token, rewrite value + restore caret near the edit.
        if (shortened !== raw) {
            onInputChange({ target: { value: shortened } } as React.ChangeEvent<HTMLTextAreaElement>);
            requestAnimationFrame(() => {
                const el = textareaRef.current;
                if (!el) return;
                const pos = Math.min(caret, shortened.length);
                el.setSelectionRange(pos, pos);
            });
        } else {
            onInputChange(e);
        }
        const val = shortened;
        const caretNow = shortened !== raw ? Math.min(caret, shortened.length) : caretRaw;
        const before = val.slice(0, caretNow);
        // Allow hostnames / paths after @ (sites, files). Anchor menu at the `@`, not caret end.
        const atMatch = before.match(/@([\w./:-]*)$/);
        const slashMatch = before.match(/(?:^|\s)(\/[^\s]*)$/);
        if (atMatch) {
            const atStart = caretNow - atMatch[0].length;
            setMentionOpen(true);
            setMentionQuery(atMatch[1] ?? "");
            setMentionCaret(atStart);
            setSlashOpen(false);
            setSlashQuery("");
        } else if (slashMatch) {
            setSlashOpen(true);
            setSlashQuery((slashMatch[1] ?? "/").replace(/^\//, ""));
            setMentionOpen(false);
            setMentionQuery("");
        } else {
            setMentionOpen(false);
            setMentionQuery("");
            setSlashOpen(false);
            setSlashQuery("");
        }
    }, [onInputChange]);

    // Collapse any long path mentions already in the composer (e.g. pasted / leftover).
    React.useEffect(() => {
        const shortened = shortenMentionTokensInText(inputValue);
        if (shortened !== inputValue) {
            onInputChange({ target: { value: shortened } } as React.ChangeEvent<HTMLTextAreaElement>);
        }
    }, [inputValue, onInputChange]);

    const insertMention = React.useCallback((token: string) => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const val = inputValue;
        const caret = textarea.selectionStart ?? val.length;
        const before = val.slice(0, caret);
        const after = val.slice(caret);
        const atIndex = before.lastIndexOf("@");
        if (atIndex === -1) return;
        const next = `${before.slice(0, atIndex)}${token}${after}`;
        onInputChange({ target: { value: next } } as React.ChangeEvent<HTMLTextAreaElement>);
        setMentionOpen(false);
        setMentionQuery("");
        setSlashOpen(false);
        requestAnimationFrame(() => textarea.focus());
    }, [inputValue, onInputChange]);

    const appendToken = React.useCallback((token: string) => {
        const textarea = textareaRef.current;
        const val = inputValue;
        const caret = textarea?.selectionStart ?? val.length;
        const before = val.slice(0, caret);
        const after = val.slice(caret);
        const pad = before.length > 0 && !/\s$/.test(before) ? " " : "";
        const next = `${before}${pad}${token} ${after.replace(/^\s/, "")}`;
        onInputChange({ target: { value: next } } as React.ChangeEvent<HTMLTextAreaElement>);
        requestAnimationFrame(() => textarea?.focus());
    }, [inputValue, onInputChange]);

    const insertSlash = React.useCallback((token: string) => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const val = inputValue;
        const caret = textarea.selectionStart ?? val.length;
        const before = val.slice(0, caret);
        const after = val.slice(caret);
        const slashIndex = before.lastIndexOf("/");
        if (slashIndex === -1) return;
        const next = `${before.slice(0, slashIndex)}${token}${after}`;
        onInputChange({ target: { value: next } } as React.ChangeEvent<HTMLTextAreaElement>);
        setSlashOpen(false);
        setSlashQuery("");
        requestAnimationFrame(() => textarea.focus());
    }, [inputValue, onInputChange]);

    const [composerTall, setComposerTall] = React.useState(false);
    const [prompts, setPrompts] = React.useState<string[]>(() => loadComposerPrompts());
    const [caret, setCaret] = React.useState(0);

    const rememberPrompt = React.useCallback((text: string) => {
        rememberComposerPrompt(text);
        setPrompts(loadComposerPrompts());
    }, []);

    const spell = composerSpell(inputValue, caret);
    const ghost = spell ? "" : composerGhost(inputValue, caret, prompts);
    const ghostText = spell?.word ?? ghost;
    const ghostBase = spell ? inputValue.slice(0, spell.start) : inputValue;

    const onComposerKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if ((mentionOpen || slashOpen) && (e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Escape")) {
            e.preventDefault();
            return;
        }
        const el = e.currentTarget;
        const atEnd = el.selectionStart === el.selectionEnd && el.selectionStart === inputValue.length;
        if ((ghost || spell) && atEnd && !mentionOpen && !slashOpen && (e.key === "Tab" || e.key === "ArrowRight")) {
            e.preventDefault();
            const next = spell ? inputValue.slice(0, spell.start) + spell.word : inputValue + ghost;
            onInputChange({ target: { value: next } } as React.ChangeEvent<HTMLTextAreaElement>);
            setCaret(next.length);
            requestAnimationFrame(() => {
                el.focus();
                el.setSelectionRange(next.length, next.length);
            });
            return;
        }
        if (e.key === "Enter" && !e.shiftKey && inputValue.trim()) {
            rememberPrompt(inputValue);
        }
        setCaret(el.selectionStart ?? inputValue.length);
        onKeyDown(e);
    }, [mentionOpen, slashOpen, onKeyDown, ghost, spell, inputValue, onInputChange, rememberPrompt]);

    React.useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const max = 220;
        textarea.style.paddingTop = "0px";
        textarea.style.paddingBottom = "0px";
        textarea.style.lineHeight = "24px";
        textarea.style.height = "auto";
        const content = textarea.scrollHeight;
        const tall = inputValue.includes("\n") || content > 28;
        const next = Math.min(Math.max(content, 24), max);
        textarea.style.height = `${next}px`;
        textarea.style.overflowY = content > max ? "auto" : "hidden";
        textarea.style.overflowX = "hidden";
        setComposerTall(tall);
        revealComposerCaret(textarea);
        syncComposerOverlayScroll(textarea, mentionOverlayRef.current);
    }, [inputValue]);

    React.useEffect(() => {
        const onFocusInput = () => textareaRef.current?.focus();
        window.addEventListener("shape-chat-focus-input", onFocusInput);
        return () => window.removeEventListener("shape-chat-focus-input", onFocusInput);
    }, []);

    React.useEffect(() => {
        if (!isLoading) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            if (mentionOpen || slashOpen) return;
            const t = e.target as HTMLElement | null;
            if (t?.closest(".cm-editor, [role='dialog']")) return;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA") && t !== textareaRef.current) {
                return;
            }
            e.preventDefault();
            onStopMessage();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [isLoading, mentionOpen, slashOpen, onStopMessage]);

    // Files stay files. Huge text, terminal copies, and editor selections become attachments.
    const handlePaste = React.useCallback((e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;

        const filesToAdd: File[] = [];
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file && isAllowedFile(file)) {
                    filesToAdd.push(file);
                }
            }
        }

        if (filesToAdd.length > 0) {
            e.preventDefault();
            addUploadedFiles(filesToAdd);
            return;
        }

        const text = e.clipboardData.getData("text/plain");
        if (!text) return;
        const remembered = matchRememberedClip(text);
        if (e.clipboardData.types.includes("application/x-shape-terminal") || remembered?.kind === "terminal") {
            e.preventDefault();
            addUploadedFiles([terminalAttachmentFile(text, remembered?.label)]);
            return;
        }
        if (e.clipboardData.types.includes(SHAPE_CLIP_CODE) || remembered?.kind === "code") {
            e.preventDefault();
            const raw = e.clipboardData.getData(SHAPE_CLIP_CODE);
            let path = remembered?.label || "selection.ts";
            try {
                const parsed = JSON.parse(raw) as { path?: string };
                if (parsed?.path) path = parsed.path;
            } catch {
                /* plain text is enough */
            }
            addUploadedFiles([codeAttachmentFile(text, path)]);
            return;
        }
        if (pasteIsLarge(text)) {
            e.preventDefault();
            addUploadedFiles([pastedTextFile(text)]);
        }
    }, [addUploadedFiles]);

    const [dragOver, setDragOver] = React.useState(false);
    const dragDepth = React.useRef(0);

    const handleDrop = React.useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current = 0;
        setDragOver(false);
        const codePayload = e.dataTransfer.getData(SHAPE_CLIP_CODE);
        if (codePayload) {
            try {
                const parsed = JSON.parse(codePayload) as { path?: string; text?: string };
                if (parsed.text) {
                    addUploadedFiles([codeAttachmentFile(parsed.text, parsed.path || "selection.ts")]);
                    return;
                }
            } catch {
                /* fall through to files */
            }
        }
        const files = Array.from(e.dataTransfer.files).filter(isAllowedFile);
        if (files.length > 0) {
            addUploadedFiles(files);
        }
    }, [addUploadedFiles]);

    const handleDragEnter = React.useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current += 1;
        const types = e.dataTransfer.types;
        if (types.includes("Files") || types.includes(SHAPE_CLIP_CODE)) setDragOver(true);
    }, []);

    const handleDragLeave = React.useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragOver(false);
    }, []);

    const handleDragOver = React.useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
    }, []);

    // Filter file uploads to only allowed types
    const handleFilteredFileUpload = React.useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) {
            const allowed = Array.from(e.target.files).filter(isAllowedFile);
            if (allowed.length > 0) {
                addUploadedFiles(allowed);
            }
        }
        // Reset input so same file can be re-selected
        e.target.value = "";
    }, [addUploadedFiles]);

    const [modelQuery, setModelQuery] = React.useState("");
    const enabled = sanitizeEnabledModels(
        settings.ai.enabledModels,
        allModels.map((m) => m.id),
        getCatalogDefaultEnabledIds(),
    );
    const MODELS = getVisibleModels(allModels, enabled);
    const freeModel = allModels.find((model) => model.minTier === "free" || model.provider === "Free Models");
    const modelInfo = MODELS.find((m) => m.id === selectedModel) ?? freeModel ?? allModels[0] ?? {
        id: selectedModel,
        name: selectedModel && selectedModel !== "auto" ? selectedModel.split("/").at(-1) || "Model" : "Auto",
        description: "",
        provider: "",
        inputCost: 0,
        cachedInputCost: 0,
        outputCost: 0,
        contextWindow: "",
        releaseDate: "",
    };
    const workerExtra = multiSelectModels
        ? selectedWorkerModels.filter((id) => id && id !== selectedModel)
        : [];
    const tightening = optimizingPrompt || activityLabel === "Tightening the prompt";
    const [steerPacks, setSteerPacks] = React.useState<PredictorPacks | null>(null);
    React.useEffect(() => {
        if (talkSurface) {
            setSteerPacks(null);
            return;
        }
        const text = inputValue.trim();
        if (text.length < 8) {
            setSteerPacks(null);
            return;
        }
        let cancelled = false;
        const timer = window.setTimeout(() => {
            void loadSteerExtras(text, "agent").then((packs) => {
                if (!cancelled) setSteerPacks(packs);
            });
        }, 500);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [inputValue, talkSurface]);
    const sendEstimate = React.useMemo(() => {
        if (!inputValue.trim() && uploadedFiles.length === 0) return null;
        const images = uploadedFiles.filter((file) => file.kind === "image").length;
        const fileBytes = uploadedFiles
            .filter((file) => file.kind !== "image")
            .reduce((sum, file) => sum + (file.size || 0), 0);
        const included =
            modelInfo.minTier === "free"
            || modelInfo.provider === "Free Models"
            || selectedModel === "auto"
            || selectedModel === "openrouter/auto";
        if (included) return "Included";
        return estimateSendCredits({
            text: inputValue,
            history: historyMessages.map((message) => message.content).join("\n"),
            modelId: modelInfo.id,
            inputCost: modelInfo.inputCost,
            outputCost: modelInfo.outputCost,
            imageCount: images,
            fileBytes,
            reasoningEffort,
            talk: talkSurface,
            extraPacks: steerPacks,
        }).label;
    }, [inputValue, historyMessages, uploadedFiles, selectedModel, modelInfo.id, modelInfo.minTier, modelInfo.provider, modelInfo.inputCost, modelInfo.outputCost, reasoningEffort, talkSurface, steerPacks]);
    const modelNameBase = modelInfo.name;
    const modelName =
        multiSelectModels && workerExtra.length > 0
            ? `${modelNameBase} +${workerExtra.length}`
            : modelNameBase;
    const providerOrder = React.useMemo(() => {
        const seen = new Set<string>();
        const order: string[] = [];
        for (const p of getCatalogProviderOrder()) {
            if (seen.has(p)) continue;
            seen.add(p);
            order.push(p);
        }
        for (const m of allModels) {
            if (seen.has(m.provider)) continue;
            seen.add(m.provider);
            order.push(m.provider);
        }
        return order;
    }, [allModels]);
    const modelSearch = modelQuery.trim().toLowerCase();
    const modelMatches = (m: { id: string; name: string; provider: string }) => {
        if (!modelSearch) return true;
        return (
            m.name.toLowerCase().includes(modelSearch) ||
            m.id.toLowerCase().includes(modelSearch) ||
            m.provider.toLowerCase().includes(modelSearch)
        );
    };
    const needsSignIn = !shapeAuth.isLoading && !shapeAuth.loggedIn;

    const [skills, setSkills] = React.useState<Skill[]>(() => listSkills());
    React.useEffect(() => subscribeSkills(() => setSkills(listSkills())), []);

    React.useEffect(() => {
        if (!freeModel) return;
        if (selectedModel === "auto" || selectedModel === "openrouter/auto" || !allModels.some((m) => m.id === selectedModel)) {
            setSelectedModel(freeModel.id);
        }
    }, [allModels, selectedModel, setSelectedModel]);

    // Build the accept string for the file input
    const acceptString = [
        ...Array.from(IMAGE_EXTENSIONS).map((ext) => `.${ext}`),
        ...Array.from(CODE_EXTENSIONS).map((ext) => `.${ext}`),
        ...Array.from(ASSET_EXTENSIONS).map((ext) => `.${ext}`),
        ".mp3",
        ".wav",
        ".m4a",
        ".ogg",
        ".flac",
        ".aac",
    ].join(",");

    const [mediaViewer, setMediaViewer] = React.useState<{
        src?: string;
        title?: string;
        kind: "image" | "html";
    } | null>(null);

    React.useEffect(() => {
        const onOpen = (e: Event) => {
            const detail = (e as CustomEvent<{ src: string; title?: string; kind?: "image" | "html" }>).detail;
            if (!detail?.src) return;
            setMediaViewer({
                src: detail.src,
                title: detail.title,
                kind: detail.kind || "image",
            });
        };
        window.addEventListener("shape-open-media", onOpen as EventListener);
        return () => {
            window.removeEventListener("shape-open-media", onOpen as EventListener);
        };
    }, []);

    const hasQueue = queuedMessages.length > 0 && Boolean(onEditQueuedMessage && onRemoveQueuedMessage);
    const hasTasks = taskItems.length > 0;

    const sendDisabled =
        needsSignIn ||
        folderLocked ||
        uploadedFiles.some((a) => a.status === "processing") ||
        (!isLoading && !inputValue.trim() && uploadedFiles.length === 0);

    const openFolder = () => {
        window.dispatchEvent(new Event("shape-open-project-pick"));
    };

    const runMode = settings.ai.autoRunMode;
    const setRunMode = (next: AutoRunModeSetting) => {
        updateSettingSection("ai", {
            autoRunMode: next,
            requireEditApproval: next !== "always",
            autonomy: "custom",
        });
        void commands.updateTurnPolicy({
            autoRunMode: next,
            requireEditApproval: next !== "always",
        });
    };

    const sendActive =
        (inputValue.trim() || isLoading || uploadedFiles.length > 0) &&
        !uploadedFiles.some((a) => a.status === "processing");

    return (
        <div
            className={cn(
                "relative shrink-0 overflow-visible",
                talkSurface ? "w-full px-0 pb-5 pt-0" : variant === "empty" ? "w-full px-0 pb-0 pt-0" : "px-0 pb-3 pt-0",
            )}
        >
            <div className="relative z-10 flex w-full flex-col gap-1.5">
                <div
                    ref={composerBoxRef}
                    className={cn(
                        "relative flex w-full flex-col transition-colors p-1.5 border border-border",
                        "bg-surface-4",
                        !composerTall && uploadedFiles.length === 0 ? "rounded-full" : "rounded-[22px]",
                        dragOver && "bg-surface-3/80",
                        (needsSignIn || folderLocked) && "cursor-default",
                        folderLocked && "opacity-70",
                    )}
                    onDrop={needsSignIn || folderLocked ? undefined : handleDrop}
                    onDragEnter={needsSignIn || folderLocked ? undefined : handleDragEnter}
                    onDragLeave={needsSignIn || folderLocked ? undefined : handleDragLeave}
                    onDragOver={needsSignIn || folderLocked ? undefined : handleDragOver}
                >
                    {folderLocked ? (
                        <button
                            type="button"
                            className="absolute inset-0 z-30 cursor-pointer rounded-[inherit]"
                            aria-label="Open a folder to start coding"
                            onClick={openFolder}
                        />
                    ) : null}
                    {dragOver ? (
                        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] border-2 border-border-subtle bg-surface-3/95">
                            <p className="text-sm font-regular text-text-primary">Drop files to attach</p>
                        </div>
                    ) : null}
                    <MentionPicker
                        open={mentionOpen || slashOpen}
                        query={slashOpen ? slashQuery : mentionQuery}
                        mode={slashOpen ? "slash" : "mention"}
                        workflows={settings.ai.workflows ?? []}
                        onPick={slashOpen ? insertSlash : insertMention}
                        onClose={() => {
                            setMentionOpen(false);
                            setSlashOpen(false);
                        }}
                        anchorRef={textareaRef}
                        boxRef={composerBoxRef}
                        caretIndex={mentionCaret}
                    />
                    <ComposerAttachments
                        attachments={uploadedFiles}
                        onRemove={(id) =>
                            setUploadedFiles((prev) => prev.filter((a) => a.id !== id))
                        }
                    />
                    <div className="relative flex flex-col gap-0.5 px-0.5 pb-0.5">
                        <div className={cn("flex min-w-0 gap-1", composerTall ? "items-end" : "h-9 items-center")}>
                        <input
                            type="file"
                            id="chat-media-upload"
                            className="hidden"
                            multiple
                            accept={acceptString}
                            onChange={handleFilteredFileUpload}
                        />
                        <input
                            type="file"
                            id="chat-folder-upload"
                            className="hidden"
                            multiple
                            {...{ webkitdirectory: "", directory: "" }}
                            onChange={handleFilteredFileUpload}
                        />
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    className={cn(
                                        "inline-flex size-9 shrink-0 items-center justify-center p-0",
                                        "text-text-muted hover:text-text-primary",
                                        "rounded-full bg-panel-hover hover:bg-panel-active",
                                    )}
                                    aria-label="Add"
                                    disabled={needsSignIn}
                                >
                                    <Icon icon={Add20Filled} />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start" className="w-66">
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <Icon icon={Shield20Regular} />
                                        Permission
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent className="w-52">
                                        {([
                                            ["ask", "Ask every time"],
                                            ["auto", "Auto"],
                                            ["always", "Run everything"],
                                        ] as const).map(([id, label]) => (
                                            <DropdownMenuItem key={id} onClick={() => setRunMode(id)}>
                                                <span className="min-w-0 flex-1">{label}</span>
                                                {runMode === id ? <Icon icon={Checkmark20Regular} /> : null}
                                            </DropdownMenuItem>
                                        ))}
                                        <DropdownMenuItem
                                            onClick={() => {
                                                void import("@/lib/window/open-settings").then(({ openSettingsWindow }) =>
                                                    openSettingsWindow({ category: "ai" }),
                                                );
                                            }}
                                        >
                                            Global setting
                                        </DropdownMenuItem>
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                                <DropdownMenuItem
                                    onClick={() => document.getElementById("chat-media-upload")?.click()}
                                >
                                    Upload photos & files
                                </DropdownMenuItem>
                                {talkSurface ? null : (
                                <DropdownMenuItem
                                    onClick={() => document.getElementById("chat-folder-upload")?.click()}
                                >
                                    Attach folder
                                </DropdownMenuItem>
                                )}
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <Icon icon={DocumentEdit24Regular} />
                                        Skills
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent className="w-56">
                                        {skills.length === 0 ? (
                                            <DropdownMenuItem disabled>No skills yet</DropdownMenuItem>
                                        ) : (
                                            skills.map((skill) => (
                                                <DropdownMenuItem
                                                    key={skill.id}
                                                    onClick={() =>
                                                        appendToken(
                                                            formatMentionToken({
                                                                kind: "skill",
                                                                id: skill.id,
                                                                path: skill.id,
                                                                label: skill.name,
                                                            }),
                                                        )
                                                    }
                                                >
                                                    <Icon icon={DocumentText20Regular} />
                                                    <span className="min-w-0 flex-1 truncate">{skill.name}</span>
                                                </DropdownMenuItem>
                                            ))
                                        )}
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <div className="relative min-w-0 flex-1">
                        <div className={cn("relative", !composerTall && "flex h-6 items-center")}>
                        {folderLocked && !inputValue ? (
                            <div className="pointer-events-none absolute inset-0 z-0 flex items-center pl-3 text-sm font-normal leading-6 text-text-muted">
                                Open a folder to start coding.
                            </div>
                        ) : !needsSignIn && !inputValue ? (
                            talkSurface ? (
                                <div className="pointer-events-none absolute inset-0 z-0 flex items-center pl-3 text-sm font-normal leading-6 text-text-muted">
                                    Message {talkName}
                                </div>
                            ) : (
                            <RotatingComposerHint paused={false} />
                            )
                        ) : needsSignIn && !inputValue ? (
                            <div className="pointer-events-none absolute inset-0 z-0 flex items-center pl-3 text-sm font-normal leading-6 text-text-muted">
                                Sign in to use the chat
                            </div>
                        ) : null}
                        <div
                            ref={mentionOverlayRef}
                            aria-hidden
                            className={cn(
                                "pointer-events-none absolute inset-0 z-0 overflow-hidden pl-3 text-sm font-normal leading-6 whitespace-pre-wrap break-words",
                                tightening ? "agent-progress-loading-text" : "text-text-primary",
                            )}
                        >
                            {(() => {
                                const mentionRs = mentionRanges(inputValue);
                                const slashRs = slashCommandRanges(inputValue, settings.ai.workflows ?? []);
                                const ranges = [
                                    ...mentionRs.map((r) => ({ kind: "mention" as const, ...r })),
                                    ...slashRs.map((r) => ({ kind: "slash" as const, ...r })),
                                ].sort((a, b) => a.start - b.start);
                                const merged: typeof ranges = [];
                                for (const r of ranges) {
                                    const prev = merged[merged.length - 1];
                                    if (prev && r.start < prev.end) continue;
                                    merged.push(r);
                                }
                                const ghostNode = ghostText ? (
                                    <span className="text-text-muted opacity-40">{ghostText}</span>
                                ) : null;
                                const painted = ghostBase;
                                if (merged.length === 0) {
                                    return (
                                        <>
                                            {painted || "\u00a0"}
                                            {ghostNode}
                                        </>
                                    );
                                }
                                const nodes: React.ReactNode[] = [];
                                let cursor = 0;
                                merged.forEach((range, i) => {
                                    if (range.start > cursor) {
                                        nodes.push(inputValue.slice(cursor, range.start));
                                    }
                                    const raw = inputValue.slice(range.start, range.end);
                                    nodes.push(
                                        range.kind === "slash" ? (
                                            <ComposerMirrorChip
                                                key={`slash-${i}`}
                                                raw={raw}
                                                icon={<WorkflowChipIcon workflow={range.workflow} />}
                                                label={range.token}
                                            />
                                        ) : (
                                            <ComposerMirrorChip
                                                key={`mention-${i}`}
                                                raw={raw}
                                                icon={<MentionChipIcon mention={range.mention} />}
                                                label={`@${mentionDisplayLabel(range.mention)}`}
                                            />
                                        ),
                                    );
                                    cursor = range.end;
                                });
                                if (cursor < inputValue.length) {
                                    nodes.push(inputValue.slice(cursor));
                                }
                                nodes.push(ghostNode);
                                return nodes;
                            })()}
                        </div>
                        <ContextMenu>
                            <ContextMenuTrigger asChild>
                                <textarea
                                    data-chat-composer="true"
                                    ref={textareaRef}
                                    value={inputValue}
                                    onChange={(e) => {
                                        setCaret(e.target.selectionStart ?? e.target.value.length);
                                        handleInputChangeWithMentions(e);
                                    }}
                                    onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? inputValue.length)}
                                    onKeyDown={onComposerKeyDown}
                                    onPaste={handlePaste}
                                    onSelect={(e) => {
                                        const el = e.currentTarget;
                                        const caretPos = el.selectionStart ?? 0;
                                        setCaret(caretPos);
                                        if (!mentionOpen && !slashOpen) return;
                                        const before = el.value.slice(0, caretPos);
                                        const atMatch = before.match(/@([\w./:-]*)$/);
                                        const slashMatch = before.match(/(?:^|\s)(\/[^\s]*)$/);
                                        if (atMatch) {
                                            setMentionCaret(caretPos - atMatch[0].length);
                                            setMentionQuery(atMatch[1] ?? "");
                                            setMentionOpen(true);
                                            setSlashOpen(false);
                                        } else if (slashMatch) {
                                            setSlashQuery((slashMatch[1] ?? "/").replace(/^\//, ""));
                                            setSlashOpen(true);
                                            setMentionOpen(false);
                                        } else {
                                            setMentionOpen(false);
                                            setSlashOpen(false);
                                        }
                                    }}
                                    onScroll={(e) => {
                                        syncComposerOverlayScroll(e.currentTarget, mentionOverlayRef.current);
                                    }}
                                    placeholder=""
                                    readOnly={folderLocked || tightening}
                                    aria-label={
                                        folderLocked
                                            ? "Open a folder to start coding"
                                            : needsSignIn
                                            ? "Sign in to use the chat"
                                            : COMPOSER_HINTS[0]
                                    }
                                    rows={1}
                                    className="no-scrollbar relative z-[1] box-border block w-full resize-none overflow-x-hidden border-0 bg-transparent p-0 pl-3 text-sm font-normal leading-6 text-transparent outline-none selection:bg-accent/30 whitespace-pre-wrap break-words"
                                    style={{ caretColor: tightening ? "transparent" : "var(--text-primary)" }}
                                />
                            </ContextMenuTrigger>
                            <ContextMenuContent onCloseAutoFocus={(e) => e.preventDefault()}>
                                <ContextMenuItem onClick={() => document.execCommand("cut")}>
                                    Cut
                                    <ContextMenuShortcut>Ctrl+X</ContextMenuShortcut>
                                </ContextMenuItem>
                                <ContextMenuItem onClick={() => document.execCommand("copy")}>
                                    Copy
                                    <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
                                </ContextMenuItem>
                                <ContextMenuItem
                                    onClick={() => {
                                        void navigator.clipboard.readText().then((text) => {
                                            const el = textareaRef.current;
                                            if (!el || needsSignIn) return;
                                            const start = el.selectionStart;
                                            const end = el.selectionEnd;
                                            const next =
                                                inputValue.slice(0, start) + text + inputValue.slice(end);
                                            onInputChange({
                                                target: { value: next },
                                            } as React.ChangeEvent<HTMLTextAreaElement>);
                                            requestAnimationFrame(() => {
                                                el.focus();
                                                const pos = start + text.length;
                                                el.setSelectionRange(pos, pos);
                                            });
                                        });
                                    }}
                                >
                                    Paste
                                    <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
                                </ContextMenuItem>
                                <ContextMenuSeparator />
                                <ContextMenuItem
                                    onClick={() => {
                                        const el = textareaRef.current;
                                        if (!el) return;
                                        el.focus();
                                        el.select();
                                    }}
                                >
                                    Select All
                                    <ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
                                </ContextMenuItem>
                                <ContextMenuSeparator />
                                <ContextMenuItem
                                    onClick={() => document.getElementById("chat-media-upload")?.click()}
                                >
                                    Upload photos & files
                                </ContextMenuItem>
                                {inputValue ? (
                                    <ContextMenuItem
                                        onClick={() =>
                                            onInputChange({
                                                target: { value: "" },
                                            } as React.ChangeEvent<HTMLTextAreaElement>)
                                        }
                                    >
                                        Clear
                                    </ContextMenuItem>
                                ) : null}
                            </ContextMenuContent>
                        </ContextMenu>
                        </div>
                        </div>
                        {(() => {
                            const sendButton = (
                        <button
                            type="button"
                            onClick={() => {
                                if (inputValue.trim()) rememberPrompt(inputValue);
                                if (isLoading && inputValue.trim()) {
                                    onSendMessage();
                                } else if (isLoading) {
                                    onStopMessage();
                                } else {
                                    onSendMessage();
                                }
                            }}
                            disabled={sendDisabled || tightening}
                            className={cn(
                                "flex size-8 shrink-0 items-center justify-center rounded-full text-white transition-all disabled:opacity-40",
                                sendActive ? "bg-accent hover:opacity-90" : "bg-panel-hover text-text-muted",
                            )}
                            aria-label={
                                tightening
                                    ? "Tightening the prompt"
                                    : isLoading && inputValue.trim()
                                    ? "Queue message"
                                    : isLoading
                                      ? "Stop"
                                      : "Send"
                            }
                        >
                            {tightening ? (
                                <SplitSpinner size={16} />
                            ) : isLoading && !inputValue.trim() ? (
                                <span role="status" aria-label="Generating" className="imsg-typing imsg-typing-sm text-text-primary">
                                    <span />
                                    <span />
                                    <span />
                                </span>
                            ) : (
                                <Icon icon={ChevronUp24Regular} />
                            )}
                        </button>
                            );
                            const estimated = !sendEstimate || isLoading ? sendButton : (
                                <Tooltip content={sendEstimate} side="top">
                                    {sendButton}
                                </Tooltip>
                            );
                            return (
                                <div className="flex shrink-0 items-center gap-1">
                                    <ChatUsageButton compact />
                                    {estimated}
                                </div>
                            );
                        })()}
                        </div>
                    </div>
                </div>
                {talkSurface ? null : (
                        <EdgeFadeRow className="order-first justify-between">
                        <div className="flex min-w-0 items-center gap-1.5">
                            {project_path && variant !== "empty" ? (
                                <CommitMenu
                                    projectPath={project_path}
                                    edits={pendingEdits}
                                    onAcceptAll={onAcceptAllEdits}
                                    onRejectAll={onRejectAllEdits}
                                    onAccept={onAcceptEdit}
                                    onReject={onRejectEdit}
                                />
                            ) : null}
                            {pendingEdits.length > 0 && !project_path ? (
                                <PendingEditsPanel
                                    edits={pendingEdits}
                                    onAcceptAll={onAcceptAllEdits ?? (() => {})}
                                    onRejectAll={onRejectAllEdits ?? (() => {})}
                                    onAccept={onAcceptEdit}
                                    onReject={onRejectEdit}
                                />
                            ) : null}
                            {hasQueue ? (
                                <QueuedMessagesPanel
                                    items={queuedMessages}
                                    onEdit={onEditQueuedMessage ?? (() => {})}
                                    onRemove={onRemoveQueuedMessage ?? (() => {})}
                                    onSendNow={onSendQueuedNow}
                                />
                            ) : null}
                            {hasTasks ? <ComposerTasksStrip items={taskItems} /> : null}
                            {projectRuleFiles.length > 0 ? (
                                <Tooltip content={projectRuleFiles.join("\n")}>
                                    <span className="flex h-6 min-w-0 max-w-56 items-center gap-1.5 rounded-md px-1.5 text-sm text-text-secondary">
                                        <Icon icon={Document20Regular} />
                                        <span className="truncate">
                                            {projectRuleFiles
                                                .map((name) => name.split(/[\\/]/).pop() || name)
                                                .join(", ")}
                                        </span>
                                    </span>
                                </Tooltip>
                            ) : null}
                        </div>
                        <div className="flex shrink-0 items-center">
                        <DropdownMenu
                            onOpenChange={(open) => {
                                if (!open) setModelQuery("");
                            }}
                        >
                            <Tooltip
                                side="top"
                                delayDuration={280}
                                className="pointer-events-auto p-0!"
                                content={
                                    <ModelTooltip
                                        model={modelInfo}
                                        effort={reasoningEffort}
                                        onEffort={setReasoningEffort}
                                    />
                                }
                            >
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    className="group/model h-8 max-w-[260px] px-2 font-normal text-text-muted hover:text-text-primary hover:bg-transparent"
                                    aria-label={modelName}
                                >
                                    <div className="flex min-w-0 items-center gap-1.5 text-sm">
                                        {providerIcon(modelInfo.id, 16)}
                                        <span className="min-w-0 truncate">{modelName}</span>
                                        <SlideChevron group="model" />
                                    </div>
                                </Button>
                            </DropdownMenuTrigger>
                            </Tooltip>
                            <DropdownMenuContent align="end" className="w-70">
                                        <SearchInput
                                            borderless
                                            placeholder="Search models"
                                            autoFocus
                                            value={modelQuery}
                                            onChange={(e) => setModelQuery(e.target.value)}
                                            onKeyDown={(e) => e.stopPropagation()}
                                            onKeyUp={(e) => e.stopPropagation()}
                                            onPointerDown={(e) => e.stopPropagation()}
                                        />
                                        <div className="custom-scrollbar max-h-[280px] overflow-y-auto">
                                            {multiSelectModels ? (
                                                <div className="px-2.5 py-1.5 text-xs text-text-muted">
                                                    Orchestrator uses the primary model. Extra picks become the worker pool.
                                                </div>
                                            ) : null}
                                            {providerOrder.map((provider) => {
                                                const providerModels = MODELS.filter(
                                                    (m) => m.provider === provider && modelMatches(m),
                                                );
                                                if (providerModels.length === 0) return null;
                                                return (
                                                    <div key={provider}>
                                                        <DropdownMenuLabel className="text-xs font-regular text-text-muted">
                                                            {provider}
                                                        </DropdownMenuLabel>
                                                        {providerModels.map((m) => {
                                                            const allowed =
                                                                Boolean(shapeAuth.loggedIn && !shapeAuth.offline) &&
                                                                (isCatalogModelAllowed(m.id) || isApiModel(m));
                                                            if (multiSelectModels) {
                                                                const inPool =
                                                                    selectedModel === m.id
                                                                    || selectedWorkerModels.includes(m.id);
                                                                return (
                                                                    <DropdownMenuCheckboxItem
                                                                        key={m.id}
                                                                        checked={inPool}
                                                                        disabled={!allowed}
                                                                        onCheckedChange={(checked) => {
                                                                            if (!allowed) return;
                                                                            if (checked) {
                                                                                if (selectedModel === "auto" || !selectedWorkerModels.length) {
                                                                                    if (selectedModel !== m.id) {
                                                                                        setSelectedWorkerModels?.(
                                                                                            [...selectedWorkerModels.filter((id) => id !== m.id), m.id],
                                                                                        );
                                                                                    }
                                                                                } else if (selectedModel !== m.id) {
                                                                                    setSelectedWorkerModels?.(
                                                                                        [...selectedWorkerModels.filter((id) => id !== m.id), m.id],
                                                                                    );
                                                                                }
                                                                            } else if (selectedModel === m.id) {
                                                                                const [next, ...rest] = selectedWorkerModels;
                                                                                if (next) {
                                                                                    setSelectedModel(next);
                                                                                    setSelectedWorkerModels?.(rest);
                                                                                }
                                                                            } else {
                                                                                setSelectedWorkerModels?.(
                                                                                    selectedWorkerModels.filter((id) => id !== m.id),
                                                                                );
                                                                            }
                                                                        }}
                                                                    >
                                                                        <span className="flex min-w-0 items-center gap-1.5">
                                                                            {providerIcon(m.id, 18)}
                                                                            <span className="truncate">{m.name}</span>
                                                                        </span>
                                                                    </DropdownMenuCheckboxItem>
                                                                );
                                                            }
                                                            return (
                                                                <ModelItem
                                                                    key={m.id}
                                                                    model={m}
                                                                    isSelected={selectedModel === m.id}
                                                                    onSelect={setSelectedModel}
                                                                    disabled={!allowed}
                                                                    disabledReason="This model is not available on your plan. Upgrade on the website or keep a free model selected."
                                                                    effort={modelEfforts?.[m.id] ?? (m.id === selectedModel ? reasoningEffort : "low")}
                                                                    onEffort={(value) => {
                                                                        if (setModelEffort) setModelEffort(m.id, value);
                                                                        else if (m.id === selectedModel) setReasoningEffort(value);
                                                                    }}
                                                                />
                                                            );
                                                        })}
                                                    </div>
                                                );
                                            })}
                                            {!MODELS.some(modelMatches) ? (
                                                <div className="px-2.5 py-3 text-sm text-text-muted">
                                                    No models match
                                                </div>
                                            ) : null}
                                        </div>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        </div>
                        </EdgeFadeRow>
                        )}
                {talkSurface ? (
                    <div className="order-last flex items-center justify-center gap-2 px-2 pb-1 pt-3 text-center text-xs text-text-muted">
                        {talkMark ? (
                            <WorkerMark
                                shape={talkMark.shape}
                                color={talkMark.color}
                                size={16}
                                live
                                mood={inputValue.trim() ? "typing" : "idle"}
                            />
                        ) : (
                            <ShapeAutoIcon size={16} className="text-text-muted" />
                        )}
                        <span>You are chatting to {talkName}</span>
                    </div>
                ) : null}
            </div>
            <MediaLightbox
                open={!!mediaViewer}
                onClose={() => setMediaViewer(null)}
                src={mediaViewer?.src}
                title={mediaViewer?.title}
                kind={mediaViewer?.kind || "image"}
            />
        </div>
    );
}


