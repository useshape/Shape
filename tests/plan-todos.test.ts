import { describe, expect, it } from "vitest";
import { parseMessageContent } from "@/features/chat/ui/md/renderer";
import {
    buildPlanBuildMessage,
    parseShapeContinueAction,
} from "@/lib/chat/continue-action";

describe("parseMessageContent todos", () => {
    it("parses live todo checklist XML", () => {
        const text = `
<todos title="Auth plan">
<todo id="1" status="completed">Add login route</todo>
<todo id="2" status="in_progress">Wire session cookie</todo>
<todo id="3" status="pending">Add tests</todo>
</todos>`;

        const chunks = parseMessageContent(text);
        const block = chunks.find((c) => c.type === "todos");
        expect(block?.content).toBe("Auth plan");
        expect(block?.todos).toEqual([
            { id: "1", label: "Add login route", status: "done" },
            { id: "2", label: "Wire session cookie", status: "active" },
            { id: "3", label: "Add tests", status: "pending" },
        ]);
    });

    it("keeps the detail and estimate for the right panel", () => {
        const text = `<todos title="Auth"><todo id="1" status="in_progress" estimate="20m" detail="Keep the session after refresh.">Wire cookie</todo></todos>`;
        const block = parseMessageContent(text).find((c) => c.type === "todos");
        expect(block?.todos?.[0]).toEqual({
            id: "1",
            label: "Wire cookie",
            status: "active",
            detail: "Keep the session after refresh.",
            estimate: "20m",
        });
    });

    it("keeps each todos update so the chat can show the tool call", () => {
        const text = `
<todos title="Plan">
<todo id="1" status="in_progress">First</todo>
</todos>
Working…
<todos title="Plan">
<todo id="1" status="completed">First</todo>
<todo id="2" status="in_progress">Second</todo>
</todos>`;

        const chunks = parseMessageContent(text);
        const todos = chunks.filter((c) => c.type === "todos");
        expect(todos).toHaveLength(2);
        expect(todos[1]?.todos?.map((t) => t.status)).toEqual(["done", "active"]);
    });
});

describe("buildPlanBuildMessage", () => {
    it("embeds plan_build action and update_todos instructions", () => {
        const msg = buildPlanBuildMessage(".shape/plans/auth.md", "Auth");
        const parsed = parseShapeContinueAction(msg);
        expect(parsed.action).toEqual({
            type: "plan_build",
            path: ".shape/plans/auth.md",
            title: "Auth",
        });
        expect(msg).toContain("update_todos");
        expect(msg).toContain("in_progress");
    });
});
