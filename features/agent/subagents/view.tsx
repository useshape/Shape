"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { commands, type ChatMessage } from "@/lib/backend";
import { groupChatMessages } from "@/features/chat/lib/chat-session-utils";
import { ChatMessageList } from "@/features/chat/ui/message/list";
import { MessageRenderer } from "@/features/chat/ui/md/renderer";
import { GeneratingIndicator } from "@/features/chat/ui/blocks/generating";
import {
    subagentWorkflowContent,
    type SubagentCard,
} from "./store";
export function SubagentChatView({ card }: { card: SubagentCard }) {
    const endRef = useRef<HTMLDivElement>(null);
    const [history, setHistory] = useState<ChatMessage[] | null>(null);
    const [liveActivity, setLiveActivity] = useState<string | null>(null);
    const historyRequest = useRef(0);

    useEffect(() => {
        if (!card?.id) {
            setHistory(null);
            return;
        }
        let cancelled = false;
        const request = ++historyRequest.current;
        void commands.getConversation(card.id).then((conv) => {
            if (!cancelled && request === historyRequest.current) setHistory(conv.history ?? []);
        }).catch(() => {
            if (!cancelled && request === historyRequest.current) setHistory(null);
        });
        return () => {
            cancelled = true;
        };
    }, [card?.id, card?.status, card?.updatedAt]);

    useEffect(() => {
        const id = card.id;
        let disposed = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const unlisten: Array<() => void> = [];
        setLiveActivity(null);
        const refresh = () => {
            if (timer) return;
            timer = setTimeout(() => {
                timer = null;
                const request = ++historyRequest.current;
                void commands.getConversation(id).then((conv) => {
                    if (!disposed && request === historyRequest.current) setHistory(conv.history ?? []);
                }).catch(() => undefined);
            }, 250);
        };
        for (const event of ["chat_started", "chat_token", "chat_status", "chat_complete"]) {
            void listen<{ conversationId?: string; label?: string; statusText?: string }>(event, ({ payload }) => {
                if (payload?.conversationId !== id) return;
                if (event === "chat_status") setLiveActivity(payload.statusText?.trim() || payload.label?.trim() || null);
                refresh();
            }).then((off) => { if (disposed) off(); else unlisten.push(off); }).catch(() => undefined);
        }
        return () => {
            disposed = true;
            if (timer) clearTimeout(timer);
            for (const off of unlisten) off();
        };
    }, [card.id]);

    useEffect(() => {
        const onRefresh = (event: Event) => {
            const id = (event as CustomEvent<{ id?: string }>).detail?.id;
            if (!id || id !== card?.id) return;
            const request = ++historyRequest.current;
            void commands.getConversation(id).then((conv) => {
                if (request === historyRequest.current) setHistory(conv.history ?? []);
            }).catch(() => undefined);
        };
        window.addEventListener("shape-thread-refresh", onRefresh);
        return () => window.removeEventListener("shape-thread-refresh", onRefresh);
    }, [card?.id]);

    const messages = useMemo(() => {
        const visible = (history ?? []).filter((message) => !message.hidden);
        const firstUser = visible.findIndex((message) => message.role === "user");
        const withoutTask = firstUser < 0 ? visible : visible.filter((_, index) => index !== firstUser);
        return withoutTask.map((message) => {
            if (message.role !== "user") return message;
            const content = message.content.replace(/<isolation>[\s\S]*?<\/isolation>/gi, "").trim();
            return content === message.content ? message : { ...message, content };
        }).filter((message) => message.role !== "user" || message.content.trim().length > 0);
    }, [history]);
    const groups = useMemo(() => groupChatMessages(messages), [messages]);

    if (!card) return null;

    if (messages.length > 0) {
        return (
            <div className="mx-auto flex min-h-full w-full min-w-0 max-w-4xl flex-col pb-16 pt-4">
            <ChatMessageList
                messageGroups={groups}
                messages={messages}
                isLoading={card.status === "running" || card.status === "pending"}
                activityLabel={card.status === "running" ? liveActivity || card.activity : null}
                messagesEndRef={endRef}
                onRedo={() => {}}
                onRestore={() => {}}
                isFileEditResolved={() => true}
                hideDates
            />
            </div>
        );
    }

    const live = card.status === "running" || card.status === "pending";
    const workflow = subagentWorkflowContent(card);

    return (
        <div className="mx-auto flex min-h-full w-full min-w-0 max-w-4xl flex-col gap-3 pb-16 pt-8">
            {live && !workflow ? <GeneratingIndicator label={liveActivity || card.activity || "Working"} /> : null}
            {workflow ? (
                <div className="min-w-0 chat-text text-text-primary">
                    <MessageRenderer
                        content={workflow}
                        isGenerating={live}
                        skipSubagentSync
                        activityLabel={live ? liveActivity || card.activity : undefined}
                    />
                </div>
            ) : null}
        </div>
    );
}
