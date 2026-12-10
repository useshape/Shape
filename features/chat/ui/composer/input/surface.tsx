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

import { ModelItem } from "./model-picker";
import { ComposerMirrorChip, COMPOSER_HINTS, SlideChevron, RotatingComposerHint, EdgeFadeRow } from "./chrome";

type SurfaceProps = {
    setUploadedFiles: React.Dispatch<React.SetStateAction<ComposerAttachment[]>>;
    skills: { id: string; name: string }[];
    projectRuleFiles: string[];
    providerOrder: string[];
    MODELS: ModelInfo[];
    selectedWorkerModels: string[];
    setSelectedWorkerModels?: (models: string[]) => void;
    project_path: string | null;
    [key: string]: any;
};

export function ComposerSurface(props: SurfaceProps) {
    const { inputValue, isLoading, uploadedFiles, onInputChange, onKeyDown, onSendMessage, onStopMessage, setUploadedFiles, selectedModel, setSelectedModel, selectedWorkerModels, setSelectedWorkerModels, multiSelectModels, reasoningEffort, setReasoningEffort, pendingEdits, onAcceptAllEdits, onRejectAllEdits, onAcceptEdit, onRejectEdit, taskItems, queuedMessages, onEditQueuedMessage, onRemoveQueuedMessage, onSendQueuedNow, projectRuleFiles, variant, talkSurface, talkName, talkMark, folderLocked, settings, shapeAuth, catalogState, textareaRef, mentionOverlayRef, composerBoxRef, mentionOpen, setMentionOpen, mentionQuery, setMentionQuery, mentionCaret, setMentionCaret, slashOpen, setSlashOpen, slashQuery, setSlashQuery, handleInputChangeWithMentions, insertMention, appendToken, insertSlash, composerTall, setCaret, rememberPrompt, ghost, ghostText, ghostBase, onComposerKeyDown, handlePaste, dragOver, handleDrop, handleDragEnter, handleDragLeave, handleDragOver, handleFilteredFileUpload, modelQuery, setModelQuery, MODELS, modelInfo, tightening, sendEstimate, modelName, providerOrder, modelMatches, needsSignIn, skills, acceptString, mediaViewer, setMediaViewer, hasQueue, hasTasks, sendDisabled, openFolder, runMode, setRunMode, sendActive, project_path } = props;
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
                                    <ChatUsageButton compact modelId={selectedModel} />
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
                                                                                if (selectedModel !== m.id) {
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
                                                                />
                                                            );
                                                        })}
                                                    </div>
                                                );
                                            })}
                                            {(() => {
                                                const notice = modelMenuNotice({
                                                    matching: MODELS.filter(modelMatches).length,
                                                    query: modelQuery,
                                                    loading: catalogState.loading && MODELS.length === 0,
                                                    failed: Boolean(catalogState.error) && MODELS.length === 0,
                                                });
                                                return notice ? (
                                                    <div className="px-2.5 py-3 text-sm text-text-muted">
                                                        {notice}
                                                    </div>
                                                ) : null;
                                            })()}
                                        </div>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    disabled={needsSignIn}
                                    className="group/effort h-8 px-2 font-normal text-text-muted hover:bg-transparent hover:text-text-primary"
                                    aria-label="Reasoning"
                                >
                                    <span className="text-sm">{effortDisplayLabel(reasoningEffort)}</span>
                                    <SlideChevron group="effort" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                                {effortsForModel(selectedModel).map((stop) => (
                                    <DropdownMenuItem
                                        key={stop.value}
                                        disabled={needsSignIn}
                                        onClick={() => setReasoningEffort(stop.value)}
                                        className={reasoningEffort === stop.value ? "bg-panel-hover" : undefined}
                                    >
                                        <span className="min-w-0 flex-1">{stop.label}</span>
                                    </DropdownMenuItem>
                                ))}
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
