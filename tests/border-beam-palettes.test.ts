import { describe, expect, it } from "vitest";
import { colorPalettes, lineBloomColors } from "../features/chat/ui/blocks/border-beam/palettes";

describe("border beam palettes", () => {
    it("keeps the nine colorful border stops", () => {
        expect(colorPalettes.colorful.border).toHaveLength(9);
        expect(colorPalettes.colorful.border[0]?.color).toBe("rgb(255, 50, 100)");
    });

    it("keeps a bloom color for every palette", () => {
        expect(Object.keys(lineBloomColors).sort()).toEqual(Object.keys(colorPalettes).sort());
    });
});
