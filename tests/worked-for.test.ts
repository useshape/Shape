import { describe, expect, it } from "vitest";
import { formatWorkedFor } from "@/features/chat/ui/blocks/generating";

describe("worked for duration", () => {
    it("formats seconds and minutes the way the turn footer shows them", () => {
        expect(formatWorkedFor(8_000)).toBe("Worked for 8s");
        expect(formatWorkedFor(152_000)).toBe("Worked for 2m 32s");
        expect(formatWorkedFor(120_000)).toBe("Worked for 2m");
    });
});
