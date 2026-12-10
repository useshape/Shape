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
import { ComposerAttachments, type ComposerAttachment } from "./attachments";
import { composerAcceptAttribute, isAllowedComposerFile } from "./files";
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
import { ChatUsageButton } from "./usage";
import { useShapeAuth } from "@/lib/cloud/store";
import { SearchInput } from "@/components/ui/search";
import { SplitSpinner } from "@/components/ui/split-spinner";
import { composerSteerQuery, estimateSendCredits, samePredictorPacks, type PredictorPacks } from "@/lib/chat/estimate-tokens";
import { loadSteerExtras } from "@/lib/chat/steer-preview";
import { ContextChip, MentionChipIcon, WorkflowChipIcon } from "../message/context-chip";
import { effortDisplayLabel, effortsForModel, type ReasoningEffort } from "./reasoning-effort";
import { ShapeAutoIcon } from "@/lib/ui/provider-icon";
import { WorkerMark } from "@/features/agent/sidebar/worker-mark";
import { Add20Filled } from "@fluentui/react-icons";

import { ComposerSurface } from "./input/surface";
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
    const catalogState = useShapeCatalog();
    const { catalog } = catalogState;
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
        const el = e.currentTarget;
        const atEnd = el.selectionStart === el.selectionEnd && el.selectionStart === inputValue.length;
        const plan = planComposerKeyDown({
            key: e.key,
            shiftKey: e.shiftKey,
            mentionOpen,
            slashOpen,
            ghost: Boolean(ghost || spell),
            atEnd,
            hasText: Boolean(inputValue.trim()),
        });
        if (plan.preventDefault) e.preventDefault();
        if (plan.acceptGhost) {
            const next = spell ? inputValue.slice(0, spell.start) + spell.word : inputValue + ghost;
            onInputChange({ target: { value: next } } as React.ChangeEvent<HTMLTextAreaElement>);
            setCaret(next.length);
            requestAnimationFrame(() => {
                el.focus();
                el.setSelectionRange(next.length, next.length);
            });
            return;
        }
        if (plan.preventDefault) return;
        if (plan.rememberPrompt) rememberPrompt(inputValue);
        if (plan.sampleCaret) setCaret(el.selectionStart ?? inputValue.length);
        onKeyDown(e);
    }, [mentionOpen, slashOpen, onKeyDown, ghost, spell, inputValue, onInputChange, rememberPrompt]);

    React.useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const max = 220;
        const content = withCaretPreserved(textarea, () => {
            textarea.style.paddingTop = "0px";
            textarea.style.paddingBottom = "0px";
            textarea.style.lineHeight = "24px";
            textarea.style.height = "auto";
            const measured = textarea.scrollHeight;
            const next = Math.min(Math.max(measured, 24), max);
            textarea.style.height = `${next}px`;
            textarea.style.overflowY = measured > max ? "auto" : "hidden";
            textarea.style.overflowX = "hidden";
            return measured;
        });
        const tall = inputValue.includes("\n") || content > 28;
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
                if (file && isAllowedComposerFile(file)) {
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
        const files = Array.from(e.dataTransfer.files).filter(isAllowedComposerFile);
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
            const allowed = Array.from(e.target.files).filter(isAllowedComposerFile);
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
    const freeId = defaultFreeModelId(getCatalogModels());
    const freeModel = allModels.find((model) => model.id === freeId);
    const modelInfo = MODELS.find((m) => m.id === selectedModel) ?? freeModel ?? allModels[0] ?? {
        id: selectedModel,
        name: selectedModel && selectedModel !== "auto" && selectedModel !== "openrouter/auto" ? selectedModel.split("/").at(-1) || "Model" : "Model",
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
    const steerQuery = composerSteerQuery(inputValue, talkSurface);
    const [steerPacks, setSteerPacks] = React.useState<PredictorPacks | null>(null);
    const [steerFor, setSteerFor] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!steerQuery) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            void loadSteerExtras(steerQuery, "agent").then((packs) => {
                if (cancelled) return;
                setSteerFor(steerQuery);
                setSteerPacks((prev) => (samePredictorPacks(prev, packs) ? prev : packs));
            });
        }, 500);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [steerQuery]);
    const visibleSteerPacks = steerQuery && steerFor === steerQuery ? steerPacks : null;
    const sendEstimate = (() => {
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
            extraPacks: visibleSteerPacks,
        }).label;
    })();
    const modelNameBase = modelInfo.name;
    const modelName =
        multiSelectModels && workerExtra.length > 0
            ? `${modelNameBase} +${workerExtra.length}`
            : modelNameBase;
    const providerOrder = (() => {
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
    })();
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
        if (!freeId) return;
        if (selectedModel === "auto" || selectedModel === "openrouter/auto" || !allModels.some((m) => m.id === selectedModel)) {
            setSelectedModel(freeId);
        }
    }, [allModels, freeId, selectedModel, setSelectedModel]);

    const acceptString = composerAcceptAttribute();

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
        <ComposerSurface
            inputValue={inputValue}
            isLoading={isLoading}
            uploadedFiles={uploadedFiles}
            onInputChange={onInputChange}
            onKeyDown={onKeyDown}
            onSendMessage={onSendMessage}
            onStopMessage={onStopMessage}
            setUploadedFiles={setUploadedFiles}
            selectedModel={selectedModel}
            setSelectedModel={setSelectedModel}
            selectedWorkerModels={selectedWorkerModels}
            setSelectedWorkerModels={setSelectedWorkerModels}
            multiSelectModels={multiSelectModels}
            reasoningEffort={reasoningEffort}
            setReasoningEffort={setReasoningEffort}
            pendingEdits={pendingEdits}
            onAcceptAllEdits={onAcceptAllEdits}
            onRejectAllEdits={onRejectAllEdits}
            onAcceptEdit={onAcceptEdit}
            onRejectEdit={onRejectEdit}
            taskItems={taskItems}
            queuedMessages={queuedMessages}
            onEditQueuedMessage={onEditQueuedMessage}
            onRemoveQueuedMessage={onRemoveQueuedMessage}
            onSendQueuedNow={onSendQueuedNow}
            projectRuleFiles={projectRuleFiles}
            variant={variant}
            talkSurface={talkSurface}
            talkName={talkName}
            talkMark={talkMark}
            folderLocked={folderLocked}
            settings={settings}
            shapeAuth={shapeAuth}
            catalogState={catalogState}
            textareaRef={textareaRef}
            mentionOverlayRef={mentionOverlayRef}
            composerBoxRef={composerBoxRef}
            mentionOpen={mentionOpen}
            setMentionOpen={setMentionOpen}
            mentionQuery={mentionQuery}
            setMentionQuery={setMentionQuery}
            mentionCaret={mentionCaret}
            setMentionCaret={setMentionCaret}
            slashOpen={slashOpen}
            setSlashOpen={setSlashOpen}
            slashQuery={slashQuery}
            setSlashQuery={setSlashQuery}
            handleInputChangeWithMentions={handleInputChangeWithMentions}
            insertMention={insertMention}
            appendToken={appendToken}
            insertSlash={insertSlash}
            composerTall={composerTall}
            setCaret={setCaret}
            rememberPrompt={rememberPrompt}
            ghost={ghost}
            ghostText={ghostText}
            ghostBase={ghostBase}
            onComposerKeyDown={onComposerKeyDown}
            handlePaste={handlePaste}
            dragOver={dragOver}
            handleDrop={handleDrop}
            handleDragEnter={handleDragEnter}
            handleDragLeave={handleDragLeave}
            handleDragOver={handleDragOver}
            handleFilteredFileUpload={handleFilteredFileUpload}
            modelQuery={modelQuery}
            setModelQuery={setModelQuery}
            MODELS={MODELS}
            modelInfo={modelInfo}
            tightening={tightening}
            sendEstimate={sendEstimate}
            modelName={modelName}
            providerOrder={providerOrder}
            modelMatches={modelMatches}
            needsSignIn={needsSignIn}
            skills={skills}
            acceptString={acceptString}
            mediaViewer={mediaViewer}
            setMediaViewer={setMediaViewer}
            hasQueue={hasQueue}
            hasTasks={hasTasks}
            sendDisabled={sendDisabled}
            openFolder={openFolder}
            runMode={runMode}
            setRunMode={setRunMode}
            sendActive={sendActive}
            project_path={project_path}
        />
    );
}
