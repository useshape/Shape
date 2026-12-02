import { describe, expect, it } from "vitest";
import { orbState } from "@/features/chat/ui/blocks/activity-orb";

const ALLOWED = ["searching", "solving", "listening"] as const;

describe("thinking orbs", () => {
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
            expect(ALLOWED, label).toContain(orbState(label));
            expect(ALLOWED, `browse:${label}`).toContain(orbState(label, label ? "https://example.com" : null));
        }
    });
});
