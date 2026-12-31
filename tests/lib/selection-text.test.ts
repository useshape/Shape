import { describe, expect, it } from "vitest";
import { lineAt, offsetAt, sliceRange } from "@/lib/editor/selection-text";

describe("selection text", () => {
    const text = "alpha\nbeta\ngamma";

    it("maps line positions onto string offsets", () => {
        expect(offsetAt(text, { line: 0, character: 0 })).toBe(0);
        expect(offsetAt(text, { line: 1, character: 2 })).toBe(8);
        expect(offsetAt(text, { line: 2, character: 5 })).toBe(text.length);
    });

    it("slices a backward or forward range", () => {
        expect(sliceRange(text, {
            start: { line: 0, character: 1 },
            end: { line: 1, character: 2 },
        })).toBe("lpha\nbe");
        expect(sliceRange(text, {
            start: { line: 1, character: 2 },
            end: { line: 0, character: 1 },
        })).toBe("lpha\nbe");
    });

    it("returns the current line for an empty caret", () => {
        expect(lineAt(text, { line: 1, character: 2 })).toEqual({
            text: "beta\n",
            range: {
                start: { line: 1, character: 0 },
                end: { line: 2, character: 0 },
            },
        });
        expect(lineAt(text, { line: 2, character: 0 }).text).toBe("gamma");
    });
});
