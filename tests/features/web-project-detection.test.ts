import { expect, it, vi } from "vitest";

const { lsDir } = vi.hoisted(() => ({ lsDir: vi.fn() }));
vi.mock("@/lib/backend", () => ({ commands: { lsDir } }));

import { isWebProject } from "@/features/detection/lib/lib";

it.each(["web", "client", "site"])("detects a frontend nested under %s", async (folder) => {
    lsDir.mockImplementation(async (path: string) => path === "/project"
        ? [{ name: folder, path: `/project/${folder}`, is_dir: true }]
        : [{ name: "package.json", path: `/project/${folder}/package.json`, is_dir: false }]);
    expect(await isWebProject("/project")).toBe(true);
});
