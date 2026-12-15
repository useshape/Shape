import { describe, expect, it } from "vitest";
import { getIconPath } from "@/lib/ui/icons/files";

describe("getIconPath", () => {
    it("uses the Pierre complete colored icons", () => {
        expect(getIconPath("Button.tsx")).toBe("/file-icons/react-color.svg");
        expect(getIconPath("Button.ts")).toBe("/file-icons/lang-typescript-duo-color.svg");
        expect(getIconPath("Button.tsx")).not.toBe(getIconPath("Button.ts"));
    });

    it("maps package.json to the npm icon", () => {
        expect(getIconPath("package.json")).toBe("/file-icons/npm-color.svg");
        expect(getIconPath("package.json")).not.toBe(getIconPath("notes.zzz"));
    });

    it("falls back to the default file icon", () => {
        expect(getIconPath("notes.zzz")).toBe("/file-icons/file-duo.svg");
        expect(getIconPath("notes.zzz")).toBe(getIconPath("other.qqq"));
    });
});
