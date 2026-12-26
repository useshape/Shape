import { parseMessageContent } from "@/features/chat/ui/md/renderer";

export const TURN_STOPPED_MARK = "<turn_stopped/>";

export function isTurnStopped(content: string): boolean {
    return /<turn_stopped\s*\/>/i.test(content);
}

export function stripTurnStopped(content: string): string {
    return content.replace(/<turn_stopped\s*\/>/gi, "");
}

export function hasUserFacingAssistantText(content: string): boolean {
    return parseMessageContent(stripTurnStopped(content)).some(
        (chunk) => chunk.type === "text" && Boolean(chunk.content?.trim()),
    );
}

export function markTurnStopped(content: string): string {
    if (isTurnStopped(content)) return content;
    const trimmed = content.trimEnd();
    return trimmed ? `${trimmed}\n${TURN_STOPPED_MARK}` : TURN_STOPPED_MARK;
}

export function shouldShowUnfinishedStop(content: string): boolean {
    return isTurnStopped(content) && !hasUserFacingAssistantText(content);
}

export function markLastAssistantStopped<T extends { role: string; content: string }>(messages: T[]): T[] {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!message || message.role !== "assistant") continue;
        if (hasUserFacingAssistantText(message.content)) return messages;
        const next = [...messages];
        next[i] = { ...message, content: markTurnStopped(message.content) };
        return next;
    }
    return messages;
}
