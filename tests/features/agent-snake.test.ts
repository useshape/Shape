import { describe, expect, it } from "vitest";
import { activityState } from "@/components/ui/agent-snake";

const ALLOWED = ["searching", "solving", "listening", "editing", "testing", "running"] as const;

describe("agent snake", () => {
    it("uses a supported animation for each activity and browsing state", () => {
        const labels = [
            "",
            "Searching files",
            "Grepping",
            "Reading app.tsx",
            "Thinking",
            "Planning",
            "Listening",
            "Editing parser",
            "Running tests",
            "Running command",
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
