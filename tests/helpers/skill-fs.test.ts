import { expect, it, vi } from "vitest";
import { serveSkillFs } from "./skill-fs";

it("serves and validates paths beneath the filesystem root", async () => {
    const mocks = {
        lsDir: vi.fn(),
        readFileFromDisk: vi.fn(),
        ensurePathWithin: vi.fn(),
        readFileWithin: vi.fn(),
    };
    serveSkillFs(mocks, { "/project/SKILL.md": "contents" });

    await expect(mocks.lsDir("/")).resolves.toEqual([
        { name: "project", path: "/project", is_dir: true },
    ]);
    await expect(mocks.readFileWithin("/project/SKILL.md", "/")).resolves.toBe("contents");
    await expect(mocks.ensurePathWithin("/project/SKILL.md", "/")).resolves.toBeUndefined();
});
