import { describe, expect, it } from "vitest";
import { clipStatusText, pinnedActivityLabel } from "@/features/chat/ui/blocks/generating";

describe("pinned activity label", () => {
    it("keeps a setup or tool step on screen", () => {
        expect(pinnedActivityLabel("Setting up")).toBe("Setting up");
        expect(pinnedActivityLabel("Reading the project")).toBe("Reading the project");
        expect(pinnedActivityLabel("Model didn't respond, retrying")).toBe(
            "Model didn't respond, retrying",
        );
    });

    it("lets a generic thinking state rotate", () => {
        expect(pinnedActivityLabel("Thinking")).toBeNull();
        expect(pinnedActivityLabel("Working")).toBeNull();
        expect(pinnedActivityLabel("Generating")).toBeNull();
        expect(pinnedActivityLabel("  ")).toBeNull();
        expect(pinnedActivityLabel(null)).toBeNull();
    });

    it("shows the live progress line instead of falling back to Thinking", () => {
        expect(clipStatusText("Searching files for the auth store.")).toBe(
            "Searching files for the auth store.",
        );
        expect(clipStatusText("Checking the sidebar layout.")).toBe(
            "Checking the sidebar layout.",
        );
        expect(clipStatusText("Let me look at how the composer is currently styled before changing anything.")).toBe(
            "Let me look at how the composer is currently styled before chan…",
        );
        expect(clipStatusText("Now let me look at how the ProjectLayout sidebar is built.")).toBe(
            "Now let me look at how the ProjectLayout sidebar is built.",
        );
        expect(clipStatusText("Started the helper — [Marketing page + SEO](agent:thread-1)")).toBe(
            "Started the helper Marketing page + SEO",
        );
    });
});
