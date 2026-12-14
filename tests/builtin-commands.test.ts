import { describe, expect, it } from "vitest";
import { armDirective, nextDirectivePrompt, parseDurationMs, takeBuiltinDirective, clearDirective } from "@/lib/chat/builtin-commands";

describe("builtin /goal and /loop", () => {
    it("parses a goal and keeps going until goal_done", () => {
        clearDirective();
        const taken = takeBuiltinDirective("/goal ship the login flow");
        expect(taken.directive?.kind).toBe("goal");
        expect(taken.text).toContain("ship the login flow");
        armDirective("chat-1", taken.directive!);
        const again = nextDirectivePrompt("chat-1", "still working");
        expect(again).toContain("<agent_continue>");
        expect(nextDirectivePrompt("chat-1", "Done. <goal_done/>")).toBeNull();
    });

    it("parses loop durations", () => {
        expect(parseDurationMs("5m")).toBe(5 * 60 * 1000);
        expect(parseDurationMs("2h")).toBe(2 * 60 * 60 * 1000);
        clearDirective();
        const taken = takeBuiltinDirective("/loop 5m keep the tests green");
        expect(taken.directive?.kind).toBe("loop");
        expect(taken.directive?.until).toBeGreaterThan(Date.now());
    });
});
