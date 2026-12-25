import { describe, expect, it } from "vitest";
import { composerAcceptAttribute, isAllowedComposerFile, zipAttachError } from "@/features/chat/ui/composer/files";

function file(name: string, type = ""): File {
    return new File(["x"], name, { type });
}

describe("composer attachments", () => {
    it("accepts source, images, and audio", () => {
        expect(isAllowedComposerFile(file("main.ts"))).toBe(true);
        expect(isAllowedComposerFile(file("shot.png", "image/png"))).toBe(true);
        expect(isAllowedComposerFile(file("voice.wma"))).toBe(true);
    });

    it("rejects video in the filter and in the picker", () => {
        expect(isAllowedComposerFile(file("clip.mp4", "video/mp4"))).toBe(false);
        expect(composerAcceptAttribute().includes(".mp4")).toBe(false);
    });

    it("lists every audio type the filter allows", () => {
        const accept = composerAcceptAttribute();
        expect(accept.includes(".wma")).toBe(true);
        expect(accept.includes(".flac")).toBe(true);
    });

    it("accepts extensionless project files named in the allow list", () => {
        expect(isAllowedComposerFile(file("Dockerfile"))).toBe(true);
        expect(isAllowedComposerFile(file("Makefile"))).toBe(true);
        expect(isAllowedComposerFile(file("notes.docx"))).toBe(false);
    });

    it("accepts zip archives in the filter and picker", () => {
        expect(isAllowedComposerFile(file("pack.zip", "application/zip"))).toBe(true);
        expect(composerAcceptAttribute().includes(".zip")).toBe(true);
    });

    it("rejects zips over the attach cap", () => {
        const huge = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "huge.zip", {
            type: "application/zip",
        });
        expect(zipAttachError(huge)).toMatch(/20 MB/);
        expect(zipAttachError(file("ok.zip", "application/zip"))).toBeNull();
    });
});
