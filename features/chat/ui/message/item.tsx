import { TriangleZapIcon, Shuffle, GitBranch, Pencil, Folder, MoreHorizontal } from "@coolicons/react";

import React from "react";
import { cn } from "@/lib/utils";
import { toTimestampMs } from "@/lib/ui/timestamp";
import { MessageRenderer, parseMessageContent } from "../md/renderer";
import { shouldShowUnfinishedStop } from "../../lib/turn-stopped";
import { Icon } from "@/components/ui/icon";


import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuShortcut,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { Tooltip } from "@/components/ui/tooltip";
import {
    formatMessageModelLabel,
    formatMessageUsageRows,
    isAutoModelId,
    isLegacyAutoId,
    type MessageUsageStats,
} from "@/lib/chat/usage-display";
import { parseShapeContinueAction } from "@/lib/chat/continue-action";
import { mentionRanges, mentionDisplayLabel } from "@/lib/chat/mentions";
import { slashCommandRanges } from "@/lib/chat/workflows";
import { useSettings } from "@/lib/settings";
import { useTranslation } from "@/lib/i18n/use-translation";
import { openProjectFile } from "@/lib/window/open-project-file";
import { Button } from "@/components/ui/button";
import { UserMessageCard } from "./bubble";
import { ContextChip, MentionChipIcon, WorkflowChipIcon } from "./context-chip";
import { AgentStatus, formatWorkedFor, GeneratingIndicator } from "../blocks/generating";
import { ShapeAutoIcon, providerIcon } from "@/lib/ui/provider-icon";
import { dashboardUrl } from "@/lib/cloud/api";
import { WorkerMark } from "@/features/agent/sidebar/worker-mark";
import { commands } from "@/lib/backend/commands";
import { parseUserAttachments } from "../../lib/user-attachments";
import * as Sentry from "@sentry/react";
import { redactText } from "@/lib/diagnostics/scrub";
import { MessageAttachmentPill } from "../composer/attachments";
import { GeneratedMediaCard } from "../blocks/generated-media";
import { PhotoStack } from "../blocks/photo-stack";
import { isLooseTalkBubble, talkSegments } from "../../lib/talk-segments";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type ChatMessageItemProps = {
    role: string;
    content: string;
    timestamp: number;
    isGenerating?: boolean;
    activityLabel?: string | null;
    statusText?: string | null;
    /** Override the role label shown in the header (e.g. "Task" for delegated subagent prompts). */
    roleLabel?: string;
    stats?: MessageUsageStats;
    model?: string;
    /** Index of this message in the full message list (for redo/restore). */
    index?: number;
    onRedo?: (index: number) => void;
    onRestore?: (index: number) => void;
    onFork?: (index: number) => void;
    isFileEditResolved?: (file: string, replacement?: string) => boolean;
    fullWidthBubbles?: boolean;
    surface?: "code" | "talk";
    talkMark?: { shape: "circle" | "square" | "triangle" | "cloud"; color: string } | null;
    talkName?: string;
    conversationId?: string | null;
};

function anonymizeReport(text: string): string {
    return redactText(text, 6000)
        .replace(/[A-Za-z]:\\(?:[^\\\s"'<>]+\\)*[^\\\s"'<>]+/g, "[path]")
        .replace(/(?:^|[\s"'`(])\/(?:[\w.-]+\/)+[\w.-]+/g, " [path]")
        .replace(/\b[\w.-]+\.(?:py|ts|tsx|js|jsx|go|rs|txt|json|md|css|html|toml|yml|yaml|svg|png|jpg)\b/g, "[file]");
}

function spokenReply(raw: string): string {
    return raw
        .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]{80,}/gi, " ")
        .replace(/<([a-z][\w:-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<\/?[a-z][\w:-]*\b[^>]*>/gi, " ")
        .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
        .replace(/[*_`#]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function openUsageHistory(turnId?: string | null) {
    const base = `${dashboardUrl()}/settings/usage`;
    const url = turnId ? `${base}/${encodeURIComponent(turnId)}` : base;
    void commands.openUrlExternal(url);
}

function speakMessage(text: string) {
    const plain = spokenReply(text);
    if (!plain || typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(plain.slice(0, 4000)));
}

function MentionRichText({ text }: { text: string }) {
    const workflows = useSettings().ai.workflows ?? [];
    const mentionRs = mentionRanges(text);
    const slashRs = slashCommandRanges(text, workflows);
    const ranges: (
        | { kind: "mention"; start: number; end: number; mention: (typeof mentionRs)[number]["mention"] }
        | { kind: "slash"; start: number; end: number; workflow: (typeof slashRs)[number]["workflow"]; token: string }
    )[] = [
        ...mentionRs.map((r) => ({ kind: "mention" as const, ...r })),
        ...slashRs.map((r) => ({ kind: "slash" as const, ...r })),
    ].sort((a, b) => a.start - b.start);

    const merged: typeof ranges = [];
    for (const r of ranges) {
        const prev = merged[merged.length - 1];
        if (prev && r.start < prev.end) continue;
        merged.push(r);
    }

    /** Color backtick spans and bare paths even when there are no @mentions. */
    const paintPlain = (chunk: string, keyPrefix: string): React.ReactNode[] => {
        const out: React.ReactNode[] = [];
        const re = /(`[^`\n]+`)|((?:[A-Za-z]:)?(?:[\w.-]+[\\/])+[\w.-]+\.\w+)/g;
        let last = 0;
        let m: RegExpExecArray | null;
        let i = 0;
        while ((m = re.exec(chunk)) !== null) {
            if (m.index > last) {
                out.push(
                    <span key={`${keyPrefix}-t-${i}`} className="whitespace-pre-wrap">
                        {chunk.slice(last, m.index)}
                    </span>,
                );
            }
            if (m[1]) {
                const inner = m[1].slice(1, -1);
                out.push(
                    <code
                        key={`${keyPrefix}-c-${i}`}
                        className="rounded bg-panel px-1 py-0.5 font-mono text-[0.9em] text-accent-text"
                    >
                        {inner}
                    </code>,
                );
            } else if (m[2]) {
                const path = m[2];
                const name = path.split(/[\\/]/).pop() || path;
                out.push(
                    <span
                        key={`${keyPrefix}-p-${i}`}
                        role="button"
                        tabIndex={0}
                        title={path}
                        onClick={() => void openProjectFile(path, name)}
                        className="inline cursor-pointer font-mono text-[0.9em] text-accent-text underline-offset-2 hover:underline"
                    >
                        {path}
                    </span>,
                );
            }
            last = m.index + m[0].length;
            i += 1;
        }
        if (last < chunk.length) {
            out.push(
                <span key={`${keyPrefix}-t-end`} className="whitespace-pre-wrap">
                    {chunk.slice(last)}
                </span>,
            );
        }
        return out.length > 0 ? out : [<span key={`${keyPrefix}-all`} className="whitespace-pre-wrap">{chunk}</span>];
    };

    if (merged.length === 0) {
        return <span className="select-text">{paintPlain(text, "root")}</span>;
    }
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    merged.forEach((range, i) => {
        if (range.start > cursor) {
            nodes.push(...paintPlain(text.slice(cursor, range.start), `pre-${i}`));
        }
        if (range.kind === "slash") {
            nodes.push(
                <ContextChip key={`s-${i}`} icon={<WorkflowChipIcon workflow={range.workflow} />}>
                    {range.token}
                </ContextChip>,
            );
        } else {
            const { mention } = range;
            const openable =
                (mention.kind === "file" || mention.kind === "folder") && !!mention.path;
            const label = mentionDisplayLabel(mention);
            nodes.push(
                <ContextChip
                    key={`m-${i}`}
                    icon={<MentionChipIcon mention={mention} />}
                    onClick={
                        openable
                            ? () => {
                                  const path =
                                      mention.kind === "folder" && !mention.path!.endsWith("/")
                                          ? `${mention.path}/`
                                          : mention.path!;
                                  void openProjectFile(path, label);
                              }
                            : undefined
                    }
                >
                    @{label}
                </ContextChip>,
            );
        }
        cursor = range.end;
    });
    if (cursor < text.length) {
        nodes.push(...paintPlain(text.slice(cursor), "end"));
    }
    return <span className="select-text">{nodes}</span>;
}

function selectNodeContents(el: HTMLElement | null) {
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
}

function decodeXmlAttr(value: string): string {
    return value
        .replace(/&quot;/g, "\"")
        .replace(/&lt;/g, "<")
        .replace(/&amp;/g, "&");
}

function parseChatRenamed(content: string): { from: string; rest: string } | null {
    const match = content.match(/^<chat_renamed\b([^>]*)\/>\s*/);
    if (!match) return null;
    const from = decodeXmlAttr(match[1]?.match(/\bfrom="([^"]*)"/)?.[1] ?? "the previous name");
    return { from, rest: content.slice(match[0].length) };
}

function formatSentClock(timestamp: number): string {
    return new Date(toTimestampMs(timestamp)).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
    });
}

function formatSentExact(timestamp: number): string {
    return new Date(toTimestampMs(timestamp)).toLocaleString(undefined, {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });
}

function MessageSentTime({ timestamp }: { timestamp: number }) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    return (
        <Tooltip content={formatSentExact(timestamp)} side="top" delayDuration={200}>
            <time
                dateTime={new Date(toTimestampMs(timestamp)).toISOString()}
                className="pointer-events-none cursor-default px-1 text-sm text-text-muted opacity-0 transition-opacity group-hover/msg:pointer-events-auto group-hover/msg:opacity-100"
            >
                {formatSentClock(timestamp)}
            </time>
        </Tooltip>
    );
}

function parseForkedFrom(content: string): { id: string; title: string; rest: string } | null {
    const match = content.match(/^<forked_from\b([^>]*)\/>\s*/);
    if (!match) return null;
    const attrs = match[1] ?? "";
    const id = attrs.match(/\bid="([^"]*)"/)?.[1] ?? "";
    const title = attrs.match(/\btitle="([^"]*)"/)?.[1] ?? "previous chat";
    return { id, title, rest: content.slice(match[0].length) };
}

function recvTalkRadius(prevText: boolean, nextText: boolean): string {
    if (!prevText && !nextText) return "rounded-[1.15rem]";
    if (!prevText && nextText) return "rounded-[1.15rem] rounded-bl-[0.35rem]";
    if (prevText && nextText) return "rounded-[1.15rem] rounded-tl-[0.35rem] rounded-bl-[0.35rem]";
    return "rounded-[1.15rem] rounded-tl-[0.35rem]";
}

function talkProseVisible(raw: string): boolean {
    const text = raw
        .replace(/<([a-z][\w:-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return text.length > 0;
}

function ChatMessageItemInner({
    role,
    content,
    timestamp,
    isGenerating,
    activityLabel,
    statusText,
    roleLabel: _roleLabel,
    stats,
    model,
    index = -1,
    onRedo,
    onRestore,
    onFork,
    isFileEditResolved,
    surface = "code",
    talkMark = null,
    talkName = "Shape",
    conversationId,
}: ChatMessageItemProps) {
    const t = useTranslation();
    const talk = surface === "talk";
    const [expanded, setExpanded] = React.useState(false);
    const [reportOpen, setReportOpen] = React.useState(false);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [menuStats, setMenuStats] = React.useState(stats);
    const [menuModel, setMenuModel] = React.useState(model);
    const bodyRef = React.useRef<HTMLDivElement>(null);
    const shownStats = menuStats ?? stats;
    const shownModel = menuModel ?? model;
    const hasMenuDetails = Boolean(
        formatMessageModelLabel(shownModel, shownStats)
        || formatMessageUsageRows(shownStats, shownModel).length
        || shownStats
        || shownModel
    );

    React.useEffect(() => {
        setMenuStats(stats);
        setMenuModel(model);
    }, [stats, model]);

    const getCopyText = () => {
        if (role === "user") {
            const parts = parseUserAttachments(content);
            const names = parts.attachments.map((a) => a.name).join(", ");
            if (names && parts.text) return `${parts.text}\n\n[${names}]`;
            if (names) return `[${names}]`;
            return parts.text || content;
        }
        return parseMessageContent(content)
            .filter(c => c.type === "text" && c.content?.trim())
            .map(c => c.content!.trim())
            .join("\n\n");
    };

    const handleCopy = () => {
        const sel = window.getSelection();
        const selected = sel?.toString() ?? "";
        if (selected && bodyRef.current?.contains(sel?.anchorNode ?? null)) {
            void navigator.clipboard.writeText(selected);
            return;
        }
        void navigator.clipboard.writeText(getCopyText());
    };

    const handleSelectAll = () => {
        selectNodeContents(bodyRef.current);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey)) return;
        const key = e.key.toLowerCase();
        if (key === "a") {
            e.preventDefault();
            e.stopPropagation();
            handleSelectAll();
        } else if (key === "c") {
            // Let the browser copy the selection when present; otherwise copy full message.
            const sel = window.getSelection();
            const selected = sel?.toString() ?? "";
            if (!selected || !bodyRef.current?.contains(sel?.anchorNode ?? null)) {
                e.preventDefault();
                e.stopPropagation();
                void navigator.clipboard.writeText(getCopyText());
            }
        }
    };

    const isEditResolved = (filePath: string) => {
        if (isFileEditResolved?.(filePath)) return true;
        return false;
    };

    const isUser = role === "user";

    const userParts = React.useMemo(
        () => (isUser ? parseUserAttachments(content) : null),
        [isUser, content],
    );

    const continueAction = React.useMemo(
        () => (isUser ? parseShapeContinueAction(userParts?.text ?? content) : null),
        [isUser, userParts?.text, content],
    );

    if (
        role === "user"
        && (content.trim().startsWith("<scheduled_followup") || content.trim().startsWith("<subagent_update"))
    ) {
        return null;
    }

    if (role === "user" && userParts) {
        const displayText = continueAction?.action
            ? continueAction.displayText
            : userParts.text;
        const LONG_CHARS = 280;
        const isLong = displayText.length > LONG_CHARS || displayText.split("\n").length > 5;
        return (
            <ContextMenu>
            <ContextMenuTrigger asChild>
            <div
                className="group/msg relative mb-2 flex w-full select-text"
                tabIndex={0}
                onKeyDown={handleKeyDown}
            >
                <div className="group flex w-full min-w-0 items-end justify-end gap-1">
                    <div className="flex w-fit max-w-[min(100%,32rem)] min-w-0 flex-col items-end gap-1.5">
                        {userParts.attachments.some((att) => att.kind === "image" && att.dataUrl) ? (
                            <PhotoStack
                                align="end"
                                photos={userParts.attachments
                                    .filter((att) => att.kind === "image" && att.dataUrl)
                                    .map((att) => ({ src: att.dataUrl!, alt: att.name }))}
                            />
                        ) : null}
                        {displayText.trim() ? (
                        <UserMessageCard className="w-full">
                            <div
                                role={isLong ? "button" : undefined}
                                tabIndex={isLong ? 0 : undefined}
                                onClick={isLong ? () => setExpanded((v) => !v) : undefined}
                                onKeyDown={isLong ? (e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        setExpanded((v) => !v);
                                    }
                                } : undefined}
                                className={cn(isLong && "cursor-pointer")}
                            >
                                <div ref={bodyRef} className="min-w-0 wrap-break-word select-text">
                                    <div className={cn(isLong && !expanded && "chat-message-fade-clamp")}>
                                        <MentionRichText text={displayText} />
                                    </div>
                                </div>
                            </div>
                        </UserMessageCard>
                        ) : null}
                        {userParts.attachments.map((att, i) => {
                            if (att.kind === "image" && att.dataUrl) return null;
                            if (att.kind === "audio" && att.mediaId) {
                                return <GeneratedMediaCard key={att.mediaId} kind="audio" src="" mediaId={att.mediaId} name={att.name} prompt={att.name} />;
                            }
                            return <MessageAttachmentPill key={i} name={att.name} />;
                        })}
                        <div className="flex items-center gap-0.5 select-none opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100">
                            <MessageSentTime timestamp={timestamp} />
                            {index >= 0 && onRestore ? <Tooltip content={t("Restore to this checkpoint")} side="top">
                                <Button variant="ghost" size="icon" aria-label={t("Restore to this checkpoint")} onClick={() => onRestore(index)}>
                                    <Icon icon={Shuffle} className="icon-md" />
                                </Button>
                            </Tooltip> : null}
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={t("Prompt details")}><Icon icon={MoreHorizontal} /></Button></DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-48">
                                    <DropdownMenuLabel>{t("Prompt details")}</DropdownMenuLabel>
                                    {Number.isFinite(timestamp) && timestamp > 0 ? <DropdownMenuItem onSelect={(event) => event.preventDefault()}>Sent {formatSentExact(timestamp)}</DropdownMenuItem> : null}
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>{displayText.length.toLocaleString()} characters</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>{userParts.attachments.length} attachments</DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem onSelect={handleCopy}>{t("Copy prompt")}</DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    </div>
                </div>
            </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem onClick={handleCopy}>
                    {t("Copy")}
                    <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
                </ContextMenuItem>
                {typeof index === "number" && index >= 0 && onRestore ? (
                    <ContextMenuItem onClick={() => onRestore(index)}>
                        {t("Restore checkpoint")}
                    </ContextMenuItem>
                ) : null}
                {typeof index === "number" && index >= 0 && onFork ? (
                    <ContextMenuItem onClick={() => onFork(index)}>
                        {t("Branch chat from here")}
                    </ContextMenuItem>
                ) : null}
                <ContextMenuSeparator />
                <ContextMenuItem onClick={handleSelectAll}>
                    {t("Select All")}
                    <ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
                </ContextMenuItem>
            </ContextMenuContent>
            </ContextMenu>
        );
    }

    const showTypingOnly = Boolean(isGenerating && !content.trim());
    let renderContent = content;
    let forked: ReturnType<typeof parseForkedFrom> = null;
    let renamed: ReturnType<typeof parseChatRenamed> = null;
    if (role === "assistant") {
        for (let i = 0; i < 2; i++) {
            const nextFork = parseForkedFrom(renderContent);
            if (nextFork) {
                forked = nextFork;
                renderContent = nextFork.rest;
                continue;
            }
            const nextRenamed = parseChatRenamed(renderContent);
            if (nextRenamed) {
                renamed = nextRenamed;
                renderContent = nextRenamed.rest;
                continue;
            }
            break;
        }
    }

    return (
        <>
        <ContextMenu>
        <ContextMenuTrigger asChild>
        <div
            className={cn(
                "group/msg group relative z-10 mb-2 flex min-w-0 select-text flex-col items-start gap-1 overflow-visible",
                talk ? "w-fit max-w-[min(100%,38rem)]" : "w-full",
            )}
            tabIndex={0}
            onKeyDown={handleKeyDown}
        >
            <div className="flex min-w-0 w-full flex-col items-start gap-1 overflow-visible">
                <div ref={bodyRef} className="min-w-0 w-full select-text overflow-visible chat-text text-text-primary">
                    {talk ? (
                        <div className="flex max-w-[min(100%,38rem)] items-end gap-2">
                            <span className="mb-1">
                            {talkMark ? (
                                <WorkerMark
                                    shape={talkMark.shape}
                                    color={talkMark.color}
                                    size={32}
                                    live={!!isGenerating}
                                    mood={isGenerating ? (activityLabel ? "working" : "typing") : "idle"}
                                />
                            ) : (
                                <ShapeAutoIcon size={28} className="text-text-muted" />
                            )}
                            </span>
                            <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                                {showTypingOnly || (isGenerating && !talkProseVisible(renderContent)) ? (
                                    <AgentStatus
                                        conversationId={conversationId}
                                        label={activityLabel}
                                        statusText={statusText}
                                        showTimer
                                        startedAt={toTimestampMs(timestamp)}
                                    />
                                ) : (
                                    talkSegments(renderContent).map((bubble, i, all) => {
                                        const loose = isLooseTalkBubble(bubble);
                                        const prevText = i > 0 && !isLooseTalkBubble(all[i - 1]!);
                                        const nextText = i < all.length - 1 && !isLooseTalkBubble(all[i + 1]!);
                                        return (
                                        <div
                                            key={`talk-${i}`}
                                            className={cn(
                                                "w-fit max-w-full",
                                                loose
                                                    ? ""
                                                    : cn(
                                                        "bg-surface-4 px-3.5 py-2",
                                                        recvTalkRadius(prevText, nextText),
                                                        prevText || nextText ? "mb-0.5" : "",
                                                    ),
                                            )}
                                        >
                                            <MessageRenderer
                                                content={bubble}
                                                isGenerating={isGenerating && i === all.length - 1}
                                                activityLabel={i === all.length - 1 ? activityLabel : null}
                                                statusText={i === all.length - 1 ? statusText : null}
                                                isFileEditResolved={isFileEditResolved}
                                                durationMs={stats?.timeMs}
                                                startedAt={toTimestampMs(timestamp)}
                                                surface="talk"
                                                talkName={talkName}
                                                conversationId={conversationId}
                                            />
                                        </div>
                                        );
                                    })
                                )}
                            </div>
                        </div>
                    ) : showTypingOnly ? (
                        <GeneratingIndicator
                            conversationId={conversationId}
                            label={activityLabel || "Thinking"}
                            statusText={statusText}
                            showTimer
                            startedAt={toTimestampMs(timestamp)}
                            model={shownModel}
                        />
                    ) : (
                        <div className="chat-markdown prose-compact w-full min-w-0 max-w-full wrap-break-word select-text overflow-visible">
                            {renamed ? (
                                <div className="mb-2 inline-flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-text-muted">
                                    <Icon icon={Pencil} className="size-3.5 shrink-0" />
                                    <span>Renamed from</span>
                                    <span className="min-w-0 truncate font-medium text-text-secondary">{renamed.from}</span>
                                </div>
                            ) : null}
                            {forked ? (
                                <button
                                    type="button"
                                    className="mb-2 inline-flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-text-muted hover:bg-panel-hover hover:text-text-primary"
                                    onClick={() => {
                                        if (!forked.id) return;
                                        window.dispatchEvent(
                                            new CustomEvent("shape-chat-load", { detail: { id: forked.id } }),
                                        );
                                    }}
                                >
                                    <Icon icon={GitBranch} className="size-3.5 shrink-0" />
                                    <span>Forked from</span>
                                    <Icon icon={Folder} className="size-3.5 shrink-0 text-text-muted" />
                                    <span className="min-w-0 truncate font-medium text-text-secondary">{forked.title}</span>
                                </button>
                            ) : null}
                            <MessageRenderer
                                content={renderContent}
                                isGenerating={isGenerating}
                                activityLabel={activityLabel}
                                statusText={statusText}
                                isFileEditResolved={isFileEditResolved}
                                durationMs={stats?.timeMs}
                                startedAt={toTimestampMs(timestamp)}
                                conversationId={conversationId}
                            />
                        </div>
                    )}
                </div>
            </div>
            {!isGenerating && role === "assistant" && shouldShowUnfinishedStop(content) ? (
                <div className="flex w-full items-center gap-3 py-1 select-none" role="status">
                    <span className="h-px min-w-4 flex-1 bg-border" />
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-sm text-text-muted">
                        <TriangleZapIcon size={16} className="shrink-0" />
                        Agent did not finish responding
                    </span>
                    <span className="h-px min-w-4 flex-1 bg-border" />
                </div>
            ) : null}
            {!isGenerating && role === "assistant" ? (
                <div className="flex w-full items-center justify-between gap-2 select-none">
                    <span className="min-w-0 truncate text-sm tabular-nums text-text-muted">
                        {shownStats?.timeMs != null ? formatWorkedFor(shownStats.timeMs) : null}
                    </span>
                    <DropdownMenu
                    open={menuOpen}
                    onOpenChange={(open) => {
                        setMenuOpen(open);
                        if (!open) return;
                        if (typeof index !== "number" || index < 0) return;
                        void commands.getChatHistory().then((history) => {
                            const msg = history[index];
                            if (!msg || msg.role !== "assistant") return;
                            if (msg.stats) setMenuStats(msg.stats);
                            if (msg.model) setMenuModel(msg.model);
                        }).catch(() => {});
                    }}
                    >
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className={cn(
                                    "transition-opacity",
                                    menuOpen ? "opacity-100" : "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100",
                                )}
                            >
                                <Icon icon={MoreHorizontal} />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" menuClassName="max-h-none" scrollable={false}>
                            {typeof index === "number" ? (
                                <>
                                    <DropdownMenuItem onClick={() => onRedo?.(index)}>
                                        Regenerate
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => void navigator.clipboard.writeText(String(timestamp))}>
                                        Copy message ID
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => openUsageHistory(shownStats?.turnId)}>
                                        View in dashboard
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => speakMessage(content)}>
                                        Read aloud
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => setReportOpen(true)}>
                                        Report message
                                    </DropdownMenuItem>
                                    {hasMenuDetails || timestamp ? <DropdownMenuSeparator /> : null}
                                </>
                            ) : null}
                            {timestamp ? (
                                <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                                    Sent
                                    <DropdownMenuShortcut>
                                        {formatSentExact(timestamp)}
                                    </DropdownMenuShortcut>
                                </DropdownMenuItem>
                            ) : null}
                            {hasMenuDetails ? (
                                <>
                                {formatMessageModelLabel(shownModel, shownStats) ? (
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                                        {!shownModel || isLegacyAutoId(shownModel)
                                            ? <ShapeAutoIcon size={14} />
                                            : providerIcon(shownModel, 14)}
                                        Model
                                        <DropdownMenuShortcut>
                                            {formatMessageModelLabel(shownModel, shownStats)}
                                        </DropdownMenuShortcut>
                                    </DropdownMenuItem>
                                ) : null}
                                {formatMessageUsageRows(shownStats, shownModel).map((row) => (
                                    <DropdownMenuItem key={row.label} onSelect={(event) => event.preventDefault()}>
                                        {row.label}
                                        <DropdownMenuShortcut>{row.value}</DropdownMenuShortcut>
                                    </DropdownMenuItem>
                                ))}
                                {shownStats || shownModel ? (
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                                        Routing
                                        <DropdownMenuShortcut>
                                            {shownStats?.usedAuto || isAutoModelId(shownModel) ? "Free" : "Explicit"}
                                        </DropdownMenuShortcut>
                                    </DropdownMenuItem>
                                ) : null}
                                {shownStats?.reasoningEffort ? (
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                                        Reasoning
                                        <DropdownMenuShortcut>
                                            {shownStats.reasoningEffort.charAt(0).toUpperCase()
                                            + shownStats.reasoningEffort.slice(1)}
                                        </DropdownMenuShortcut>
                                    </DropdownMenuItem>
                                ) : null}
                                {shownStats?.timeMs != null ? (
                                    <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                                        Elapsed
                                        <DropdownMenuShortcut>
                                            {formatWorkedFor(shownStats.timeMs).replace(/^worked for /, "")}
                                        </DropdownMenuShortcut>
                                    </DropdownMenuItem>
                                ) : null}
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            ) : null}
        </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
            <ContextMenuItem onClick={handleCopy}>
                Copy
                <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
            </ContextMenuItem>
            {role === "assistant" && typeof index === "number" && index >= 0 && onRedo ? (
                <ContextMenuItem onClick={() => onRedo(index)}>
                    Regenerate
                </ContextMenuItem>
            ) : null}
            {role === "assistant" ? (
                <ContextMenuItem onClick={() => speakMessage(content)}>
                    Read aloud
                </ContextMenuItem>
            ) : null}
            {role === "assistant" && timestamp ? (
                <ContextMenuItem onClick={() => void navigator.clipboard.writeText(String(timestamp))}>
                    Copy message ID
                </ContextMenuItem>
            ) : null}
            {role === "assistant" ? (
                <ContextMenuItem onClick={() => openUsageHistory(shownStats?.turnId)}>
                    View in dashboard
                </ContextMenuItem>
            ) : null}
            {role === "assistant" ? (
                <ContextMenuItem onClick={() => setReportOpen(true)}>
                    Report message
                </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
            <ContextMenuItem onClick={handleSelectAll}>
                Select All
                <ContextMenuShortcut>Ctrl+A</ContextMenuShortcut>
            </ContextMenuItem>
        </ContextMenuContent>
        </ContextMenu>
        <AlertDialog open={reportOpen} onOpenChange={setReportOpen}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Report this message?</AlertDialogTitle>
                    <AlertDialogDescription>
                        This sends the message, the tool log, and your prompt. File names and paths are removed first.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                        onClick={() => {
                            setReportOpen(false);
                            const tools = (content.match(/<[a-z_]+[\s\S]*?<\/[a-z_]+>/gi) || []).join("\n");
                            void commands.getChatHistory().then((history) => {
                                const prior = [...history.slice(0, typeof index === "number" ? index : history.length)]
                                    .reverse()
                                    .find((msg) => msg.role === "user");
                                Sentry.captureMessage("User reported a chat message", {
                                    level: "info",
                                    extra: {
                                        prompt: anonymizeReport(prior?.content || ""),
                                        message: anonymizeReport(content),
                                        tools: anonymizeReport(tools),
                                    },
                                });
                            }).catch(() => {
                                Sentry.captureMessage("User reported a chat message", {
                                    level: "info",
                                    extra: { message: anonymizeReport(content) },
                                });
                            });
                        }}
                    >
                        Send report
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
        </>
    );
}

/**
 * Memoized: during streaming only the last message's `content` changes, so
 * earlier messages skip re-parsing/re-rendering on every token. Callers must
 * keep handler props referentially stable for this to pay off.
 */
export const ChatMessageItem = React.memo(ChatMessageItemInner);
