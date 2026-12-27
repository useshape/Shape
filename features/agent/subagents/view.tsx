"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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

    useEffect(() => {
        if (!card?.id) {
            setHistory(null);
            return;
        }
        let cancelled = false;
        void commands.getConversation(card.id).then((conv) => {
            if (!cancelled) setHistory(conv.history ?? []);
        }).catch(() => {
            if (!cancelled) setHistory(null);
        });
        return () => {
            cancelled = true;
        };
    }, [card?.id, card?.status, card?.updatedAt]);

    useEffect(() => {
        const onRefresh = (event: Event) => {
            const id = (event as CustomEvent<{ id?: string }>).detail?.id;
            if (!id || id !== card?.id) return;
            void commands.getConversation(id).then((conv) => {
                setHistory(conv.history ?? []);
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
                activityLabel={card.status === "running" ? card.activity : null}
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
            {live && !workflow ? <GeneratingIndicator label={card.activity || "Working"} /> : null}
            {workflow ? (
                <div className="min-w-0 chat-text text-text-primary">
                    <MessageRenderer
                        content={workflow}
                        isGenerating={live}
                        skipSubagentSync
                        activityLabel={live ? card.activity : undefined}
                    />
                </div>
            ) : null}
        </div>
    );
}
