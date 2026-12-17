import { describe, expect, it } from "vitest";
import { pinnedActivityLabel } from "@/features/chat/ui/blocks/generating";

describe("pinned activity label", () => {
    it("keeps a setup or tool step on screen", () => {
        expect(pinnedActivityLabel("Setting up")).toBe("Setting up");
        expect(pinnedActivityLabel("Reading the project")).toBe("Reading the project");
        expect(pinnedActivityLabel("Model didn't respond — retrying")).toBe(
            "Model didn't respond — retrying",
        );
    });

    it("lets a generic thinking state rotate", () => {
        expect(pinnedActivityLabel("Thinking")).toBeNull();
        expect(pinnedActivityLabel("Working")).toBeNull();
        expect(pinnedActivityLabel("  ")).toBeNull();
        expect(pinnedActivityLabel(null)).toBeNull();
    });
});
