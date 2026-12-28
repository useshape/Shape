import { describe, expect, it } from "vitest";
import { parseMessageContent, parseMessageForChat } from "@/features/chat/ui/md/renderer";
import type { ChatMessage } from "@/lib/backend/types";

type MessageParser = (message: ChatMessage) => ReturnType<typeof parseMessageContent>;

function makeMessages() {
    const body = [
        "Reviewed the module and checked the call sites. The implementation keeps existing behavior and records the relevant files.",
        '<search query="workspace">features/chat/lib/use-chat-session.ts features/chat/ui/chat.tsx</search>',
        '<terminal_command status="completed" id="run-tests">npm test</terminal_command>',
        "The checks passed. I also traced the fallback path and confirmed that errors remain visible to the user.",
    ].join("\n");
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 80; i += 1) {
        messages.push({ role: "user", content: `Review iteration ${i}`, timestamp: i * 2 });
        messages.push({
            role: "assistant",
            content: `${body}\n${body}\n${body}\n${body}`,
            timestamp: i * 2 + 1,
        });
    }
    return messages;
}

function simulateStream(parseMessage: MessageParser, updates = 125) {
    let messages = makeMessages();
    let parsedChunks = 0;
    for (let update = 0; update < updates; update += 1) {
        const last = messages[messages.length - 1]!;
        messages = [
            ...messages.slice(0, -1),
            { ...last, content: `${last.content} streamed text ${update}.` },
        ];

        // Match the production paths: pending edits scans all assistant messages,
        // then each todos consumer walks back until it finds a block (none here).
        for (const message of messages) {
            if (message.role === "assistant") parsedChunks += parseMessage(message).length;
        }
        for (let consumer = 0; consumer < 2; consumer += 1) {
            for (let i = messages.length - 1; i >= 0; i -= 1) {
                const message = messages[i]!;
                if (message.role !== "assistant") continue;
                const todos = parseMessage(message).find((chunk) => chunk.type === "todos" && chunk.todos?.length);
                if (todos) break;
            }
        }
    }
    return parsedChunks;
}

function percentile(values: number[], p: number) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.ceil((p / 100) * sorted.length) - 1]!;
}

function measure(parseMessage: MessageParser, samples = 7) {
    simulateStream(parseMessage, 12);
    const durations: number[] = [];
    for (let sample = 0; sample < samples; sample += 1) {
        const start = performance.now();
        simulateStream(parseMessage);
        durations.push(performance.now() - start);
    }
    return {
        samples,
        medianMs: Number(percentile(durations, 50).toFixed(2)),
        p95Ms: durations.length >= 100 ? Number(percentile(durations, 95).toFixed(2)) : null,
        durationsMs: durations.map((duration) => Number(duration.toFixed(2))),
    };
}

describe("chat transcript parse cache", () => {
    it("reports repeated transcript parse cost when explicitly requested", () => {
        if (process.env.SHAPE_CHAT_PARSE_BENCH !== "1") return;

        const uncached = measure((message) => parseMessageContent(message.content));
        const cached = measure(parseMessageForChat);

        process.stdout.write(`${JSON.stringify({
            workload: {
                assistantMessages: 80,
                charsPerMessage: makeMessages()[1]?.content.length,
                streamedUpdates: 125,
                nominalCadenceHz: 12.5,
                samples: 7,
            },
            uncached,
            cached,
        })}\n`);
    }, 120_000);

    it("reuses chunks for unchanged messages and invalidates edited or streamed content", () => {
        const message: ChatMessage = {
            role: "assistant",
            content: '<todos title="Plan"><todo id="one" status="pending">First</todo></todos>',
            timestamp: 1,
        };

        const first = parseMessageForChat(message);
        expect(parseMessageForChat(message)).toBe(first);
        expect(first).toEqual(parseMessageContent(message.content));
        expect(first.find((chunk) => chunk.type === "todos")?.todos?.[0]?.status).toBe("pending");

        message.content = '<todos title="Plan"><todo id="one" status="completed">First</todo></todos>';
        const edited = parseMessageForChat(message);
        expect(edited).not.toBe(first);
        expect(edited).toEqual(parseMessageContent(message.content));
        expect(edited.find((chunk) => chunk.type === "todos")?.todos?.[0]?.status).toBe("done");

        const streamed = { ...message, content: `${message.content}\nCompleted.` };
        const streamedChunks = parseMessageForChat(streamed);
        expect(streamedChunks).not.toBe(edited);
        expect(parseMessageForChat(streamed)).toBe(streamedChunks);
        expect(streamedChunks).toEqual(parseMessageContent(streamed.content));
    });

    it("matches a cold parse when a live transcript grows through closed and open blocks", () => {
        const steps = [
            "Looking at the repo.",
            "Looking at the repo.\n<think>Check",
            "Looking at the repo.\n<think>Check the layout</think>\n",
            "Looking at the repo.\n<think>Check the layout</think>\n<search query=\"chat\">ui</search>\n",
            "Looking at the repo.\n<think>Check the layout</think>\n<search query=\"chat\">ui</search>\nThe list is memoized.",
            "Looking at the repo.\n<think>Check the layout</think>\n<search query=\"chat\">ui</search>\nThe list is memoized.\n<think>Still working",
            "Looking at the repo.\n<think>Check the layout</think>\n<search query=\"chat\">ui</search>\nThe list is memoized.\n<think>Still working</think>\nDone.",
        ];
        const finalText = steps[steps.length - 1]!;

        parseMessageContent("cold-parse-seed");
        const cold = parseMessageContent(finalText);

        parseMessageContent("stream-parse-seed");
        let streamed = parseMessageContent(steps[0]!);
        for (const step of steps) streamed = parseMessageContent(step);

        expect(streamed).toEqual(cold);
        expect(streamed.some((chunk) => chunk.type === "think")).toBe(true);
        expect(streamed.some((chunk) => chunk.type === "search")).toBe(true);
        expect(streamed.at(-1)?.content).toContain("Done.");
    });

    it("falls back to a full parse when a tagged block is rewritten in place", () => {
        const pending = '<terminal_command status="pending" id="cmd-1">npm test';
        const completed = '<terminal_command status="completed" id="cmd-1">npm test</terminal_command>';
        parseMessageContent(pending);
        const rewritten = parseMessageContent(completed);
        parseMessageContent("rewrite-seed");
        expect(rewritten).toEqual(parseMessageContent(completed));
        expect(rewritten.find((chunk) => chunk.type === "terminal_command")?.commandStatus).toBe("completed");
    });
});
