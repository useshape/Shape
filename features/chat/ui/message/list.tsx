"use client";

import React, { useCallback, useLayoutEffect, useRef, useState, type RefObject, ReactNode } from "react";
import { ChatMessageItem } from "./item";
import type { ChatMessage } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { chatDayKey, formatChatStamp } from "@/lib/ui/timestamp";

export const ChatMessageList = React.memo(function ChatMessageList({
    messageGroups,
    messages,
    isLoading,
    activityLabel,
    statusText,
    messagesEndRef,
    onRedo,
    onRestore,
    onFork,
    isFileEditResolved,
    emptyState,
    fullWidthBubbles,
    surface = "code",
    talkMark = null,
    talkName = "Shape",
    conversationId,
    footer = null,
    hideDates = false,
}: {
    messageGroups: { msg: ChatMessage; msgIdx: number }[][];
    messages: ChatMessage[];
    isLoading: boolean;
    activityLabel: string | null;
    statusText?: string | null;
    messagesEndRef: RefObject<HTMLDivElement | null>;
    onRedo: (msgIdx: number) => void;
    onRestore: (msgIdx: number) => void;
    onFork?: (msgIdx: number) => void;
    isFileEditResolved: (file: string, replacement?: string) => boolean;
    emptyState?: ReactNode;
    activeChatTabId?: string;
    /** @deprecated sticky removed */
    stickyTurnIndex?: number;
    fullWidthBubbles?: boolean;
    surface?: "code" | "talk";
    talkMark?: { shape: "circle" | "square" | "triangle" | "cloud"; color: string } | null;
    talkName?: string;
    conversationId?: string | null;
    footer?: ReactNode;
    hideDates?: boolean;
}) {
    const redoRef = useRef(onRedo);
    const restoreRef = useRef(onRestore);
    const forkRef = useRef(onFork);
    const resolvedRef = useRef(isFileEditResolved);
    redoRef.current = onRedo;
    restoreRef.current = onRestore;
    forkRef.current = onFork;
    resolvedRef.current = isFileEditResolved;
    const redo = useCallback((index: number) => redoRef.current(index), []);
    const restore = useCallback((index: number) => restoreRef.current(index), []);
    const fork = useCallback((index: number) => forkRef.current?.(index), []);
    const resolved = useCallback(
        (file: string, replacement?: string) => resolvedRef.current(file, replacement),
        [],
    );
    const [shown, setShown] = useState(8);
    const rootRef = useRef<HTMLDivElement>(null);
    const count = messageGroups.length;
    useLayoutEffect(() => {
        if (shown >= count) return;
        const scroll = rootRef.current?.closest("[data-chat-scroll]");
        if (!(scroll instanceof HTMLElement)) return;
        const distance = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
        if (distance < 280) scroll.scrollTop = scroll.scrollHeight;
    }, [shown, count]);
    useLayoutEffect(() => {
        if (shown >= count) return;
        if (typeof window.requestIdleCallback === "function") {
            const id = window.requestIdleCallback(() => setShown(count), { timeout: 500 });
            return () => window.cancelIdleCallback(id);
        }
        const id = window.setTimeout(() => setShown(count), 48);
        return () => window.clearTimeout(id);
    }, [shown, count]);
    const visible = count > shown ? messageGroups.slice(count - shown) : messageGroups;

    return (
        <div ref={rootRef} className="flex min-h-full w-full min-w-0 flex-col">
            {messages.length === 0 ? (
                <div className="flex min-h-full w-full flex-1 flex-col items-center justify-center">
                    {emptyState ?? null}
                </div>
            ) : (
                <>
                    {visible.map((group, groupIdx) => {
                        const absoluteIdx = count > shown ? count - shown + groupIdx : groupIdx;
                        const stamp = group[0]?.msg.timestamp;
                        const prevStamp = absoluteIdx > 0 ? messageGroups[absoluteIdx - 1]?.[0]?.msg.timestamp : undefined;
                        const showDate = !hideDates && Boolean(stamp) && (absoluteIdx === 0 || (prevStamp != null && chatDayKey(stamp!) !== chatDayKey(prevStamp)));
                        return (
                        <div
                            key={`turn-${group[0]?.msg.timestamp ?? groupIdx}`}
                            data-chat-turn={groupIdx}
                            className={cn(
                                "relative mb-3 flex flex-col gap-2 overflow-visible scroll-mt-4 first:mt-2 [content-visibility:auto] [contain-intrinsic-size:auto_96px] last:[content-visibility:visible]",
                                footer ? "last:mb-2" : "last:mb-10",
                            )}
                        >
                            {showDate ? (
                                <div className="flex justify-center py-2 text-xs text-text-muted">
                                    {formatChatStamp(stamp!)}
                                </div>
                            ) : null}
                            {group.map(({ msg, msgIdx }) => {
                                const isGen =
                                    isLoading
                                    && msg.role === "assistant"
                                    && msgIdx === messages.length - 1;
                                return (
                                    <div
                                        key={`${msg.role}-${msg.timestamp}-${msgIdx}`}
                                        data-chat-message-index={msgIdx}
                                        className="rounded- transition-colors duration-[var(--transition-fast)]"
                                    >
                                        <ChatMessageItem
                                            role={msg.role}
                                            content={msg.content}
                                            timestamp={msg.timestamp}
                                            stats={msg.stats}
                                            model={msg.model}
                                            isGenerating={isGen}
                                            activityLabel={isGen ? activityLabel : null}
                                            statusText={isGen ? statusText : null}
                                            index={msgIdx}
                                            onRedo={redo}
                                            onRestore={restore}
                                            onFork={onFork ? fork : undefined}
                                            isFileEditResolved={resolved}
                                            fullWidthBubbles={fullWidthBubbles}
                                            surface={surface}
                                            talkMark={talkMark}
                                            talkName={talkName}
                                            conversationId={conversationId}
                                        />
                                    </div>
                                );
                            })}
                        </div>
                        );
                    })}
                </>
            )}
            {footer}
            <div ref={messagesEndRef} className="h-28 shrink-0" aria-hidden />
        </div>
    );
});
