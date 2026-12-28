import { expect, it } from "vitest";
import { parseJsonc } from "@/lib/editor/jsonc";
import { isSuppressedRejection } from "@/lib/editor/benign-errors";

it("preserves trailing-comma-like text inside JSON strings", () => {
    expect(parseJsonc('{"value": ",}", "items": [1, /* comment */],}'))
        .toEqual({ value: ",}", items: [1] });
});

it("does not combine numeric tokens separated by a comment", () => {
    expect(() => parseJsonc('{"value": 1/*comment*/2}')).toThrow();
});

it("handles empty and non-serializable promise rejection reasons", () => {
    expect(isSuppressedRejection(undefined)).toBe(false);
    expect(isSuppressedRejection(() => undefined)).toBe(false);
});
