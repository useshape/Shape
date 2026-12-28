import { afterEach, expect, it, vi } from "vitest";

const { readFile, lsDir, detectDevCommand, discoverDesignPages } = vi.hoisted(() => ({
    readFile: vi.fn(),
    lsDir: vi.fn().mockResolvedValue([]),
    detectDevCommand: vi.fn().mockResolvedValue(null),
    discoverDesignPages: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/backend", () => ({ commands: { readFile, lsDir } }));
vi.mock("@/lib/cloud/store", () => ({ getShapeAccessToken: () => null }));
vi.mock("@/features/detection/lib/lib", () => ({ detectDevCommand }));
vi.mock("@/features/preview/lib/discover-routes", () => ({ discoverDesignPages }));

import { getProjectWarmSnapshot, warmProjectAnalysis } from "@/features/preview/lib/project-warm";

afterEach(async () => {
    await warmProjectAnalysis(null);
    readFile.mockReset();
});

it("does not let a previous project's analysis replace the current project", async () => {
    let finishFirst!: (text: string) => void;
    readFile.mockReturnValueOnce(new Promise<string>((resolve) => { finishFirst = resolve; }));
    readFile.mockResolvedValueOnce("{}");
    const first = warmProjectAnalysis("/first");
    const second = warmProjectAnalysis("/second");
    expect((await second)?.path).toBe("/second");
    finishFirst("{}");
    expect(await first).toBeNull();
    expect(getProjectWarmSnapshot()?.path).toBe("/second");
});
