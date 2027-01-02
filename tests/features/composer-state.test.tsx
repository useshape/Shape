import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentStatus } from "@/features/chat/ui/blocks/generating";
import { contextUsage } from "@/features/chat/ui/message/context-window";
import { applySubagentEvent, getSubagents, hasRunningSubagents, resetSubagents } from "@/features/agent/subagents/store";
import { planComposerKeyDown } from "@/lib/chat/composer-keydown";
import { estimateTokens, estimateSendCredits } from "@/lib/chat/estimate-tokens";
import { activityState } from "@/components/ui/agent-snake";

describe("chat activity and usage", () => {
    it("detects only running descendants for the current parent, even after a direct helper finishes", () => {
        applySubagentEvent({ id: "child", conversationId: "parent", status: "done" });
        applySubagentEvent({ id: "grandchild", conversationId: "child", status: "running" });
        applySubagentEvent({ id: "other", conversationId: "another", status: "running" });
        expect(hasRunningSubagents("parent", getSubagents())).toBe(true);
        expect(hasRunningSubagents("another", getSubagents())).toBe(true);
        expect(hasRunningSubagents("unrelated", getSubagents())).toBe(false);
        applySubagentEvent({ id: "grandchild", conversationId: "child", status: "cancelled" });
        expect(hasRunningSubagents("parent", getSubagents())).toBe(false);
        resetSubagents();
    });
    it("chooses distinct action indicators while leaving thinking as the default", () => {
        expect(activityState("Thinking")).toBe("listening");
        expect(activityState("Searching files")).toBe("searching");
        expect(activityState("Editing file")).toBe("editing");
        expect(activityState("Running tests")).toBe("testing");
        expect(activityState("Running command")).toBe("running");
        expect(activityState("Working")).toBe("solving");
        expect(activityState("Using the latest result")).toBe("solving");
    });
    it("displays only the current chat's active workers alongside the actual wait", () => {
        applySubagentEvent({ id: "1", title: "Reviewer", conversationId: "a", status: "running" });
        applySubagentEvent({ id: "2", title: "Tester", conversationId: "a", status: "pending" });
        applySubagentEvent({ id: "3", title: "Writer", conversationId: "b", status: "running" });
        applySubagentEvent({ id: "4", title: "Planner", conversationId: "a", status: "done" });
        const markup = renderToStaticMarkup(<TooltipProvider>
            <AgentStatus label="Waiting for subagents" statusText="Old progress" conversationId="a" />
        </TooltipProvider>);
        resetSubagents();
        expect(markup).toContain("Waiting for subagents");
        expect(markup).toContain("Open Reviewer");
        expect(markup).toContain("Open Tester");
        expect(markup).not.toMatch(/Old progress|Open Writer|Open Planner/);
    });

    it("uses latest context instead of the cumulative bill", () => {
        expect(contextUsage({ estimatedTotal: 8000, contextLimit: 32000 }, 120000, 3000).percent).toBe(25);
        expect(contextUsage({ system: 250, mode: 750, contextLimit: 2000 }).percent).toBe(50);
    });

    it("reuses the same history estimate across edits", () => {
        const options = { text: "do this", modelId: "model", inputCost: 1, outputCost: 2 };
        const history = "the previous response";
        expect(estimateSendCredits({ ...options, historyTokenEstimate: estimateTokens(history) }))
            .toEqual(estimateSendCredits({ ...options, history }));
    });

    it("keeps plain Enter out of prompt history in Ctrl+Enter mode", () => {
        const input = { key: "Enter", shiftKey: false, mentionOpen: false, slashOpen: false,
            ghost: false, atEnd: true, hasText: true, requireModifier: true };
        expect(planComposerKeyDown(input).rememberPrompt).toBe(false);
        expect(planComposerKeyDown({ ...input, modifierHeld: true }).rememberPrompt).toBe(true);
    });
});
