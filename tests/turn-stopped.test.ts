import { describe, expect, it } from "vitest";
import {
    hasUserFacingAssistantText,
    markLastAssistantStopped,
    shouldShowUnfinishedStop,
} from "@/features/chat/lib/turn-stopped";

describe("stopped turn notice", () => {
    it("shows only when the user stopped before any reply text", () => {
        const toolsOnly = "<search query=\"composer\"></search>\n<turn_stopped/>";
        expect(hasUserFacingAssistantText(toolsOnly)).toBe(false);
        expect(shouldShowUnfinishedStop(toolsOnly)).toBe(true);
        expect(shouldShowUnfinishedStop("<search query=\"composer\"></search>")).toBe(false);
        expect(shouldShowUnfinishedStop("The composer uses a compact bar.\n<turn_stopped/>")).toBe(false);
    });

    it("marks the last assistant message when it never replied", () => {
        const marked = markLastAssistantStopped([
            { role: "user", content: "restyle the composer" },
            { role: "assistant", content: "<search query=\"composer\"></search>" },
        ]);
        expect(marked[1]?.content).toContain("<turn_stopped/>");
        const replied = markLastAssistantStopped([
            { role: "assistant", content: "Done." },
        ]);
        expect(replied[0]?.content).toBe("Done.");
    });

    it("shows the same notice when usage or another interrupt cuts the turn", () => {
        const interrupted = markLastAssistantStopped([
            { role: "user", content: "keep going" },
            { role: "assistant", content: "<search query=\"usage\"></search>" },
        ]);
        expect(shouldShowUnfinishedStop(interrupted[1]?.content || "")).toBe(true);
    });
});
