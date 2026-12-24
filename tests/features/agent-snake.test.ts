import { describe, expect, it } from "vitest";
import { activityState } from "@/components/ui/agent-snake";

const ALLOWED = ["searching", "solving", "listening"] as const;

describe("agent snake", () => {
    it("never leaves the three states the product is allowed to show", () => {
        const labels = [
            "",
            "Searching files",
            "Grepping",
            "Reading app.tsx",
            "Thinking",
            "Planning",
            "Listening",
            "Editing parser",
            "Connecting",
            "Working",
            "Weaving",
            "Spawning a thread",
        ];
        for (const label of labels) {
            expect(ALLOWED, label).toContain(activityState(label));
            expect(ALLOWED, `browse:${label}`).toContain(activityState(label, label ? "https://example.com" : null));
        }
    });
});
