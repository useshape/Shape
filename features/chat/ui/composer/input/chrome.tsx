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

import { formatContextWindow, contextWindowTokens, CREDIT_USD, COST_MARKUP, ESTIMATE_INPUT_TOKENS, ESTIMATE_OUTPUT_TOKENS, estimateCredits, QUALITY_STOPS, QUALITY_STOP_COLORS, intelligenceFor, ModelTooltip, ModelItem } from "./model-picker";

export function ComposerMirrorChip({ raw, icon, label }: { raw: string; icon: React.ReactNode; label: string }) {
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

export const COMPOSER_HINTS = [
    "Ask a task. @ for files. / for a workflow.",
    "Escape stops the current turn.",
    "Queue a follow-up while the agent is working.",
    "Drop a screenshot to redesign",
    "Paste a stack trace to debug",
] as const;

export function SlideChevron({ group }: { group: "model" | "effort" }) {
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

export function RotatingComposerHint({ paused }: { paused: boolean }) {
    const [index, setIndex] = React.useState(0);
    const [phase, setPhase] = React.useState<"in" | "out" | "enter">("in");
    const indexRef = React.useRef(0);

    React.useEffect(() => {
        if (paused) return;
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
            <span className="text-sm text-text-muted" data-phase={paused ? "in" : phase}>
                {COMPOSER_HINTS[index]}
            </span>
        </div>
    );
}

export function EdgeFadeRow({ children, className }: { children: React.ReactNode; className?: string }) {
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
