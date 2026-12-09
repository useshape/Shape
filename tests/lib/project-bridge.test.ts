import { describe, expect, it } from "vitest";
import { commands, getProjectPath } from "@/lib/backend";
import { openProject, projectPathsEqual } from "@/features/agent/lib/open-project";

describe("opening a folder without Tauri", () => {
    it("does not call invoke, and the workspace path stays as it was", async () => {
        const internals = "__TAURI_INTERNALS__";
        const host = window as unknown as Record<string, unknown>;
        const previous = host[internals];
        delete host[internals];
        const target = "C:\\Users\\User\\Desktop\\shape-monorepo\\shape";
        try {
            const before = getProjectPath();
            await expect(commands.setProjectPath(target)).resolves.toBeUndefined();
            expect(getProjectPath()).toBe(before);
            const opened = await openProject(target);
            if (before && projectPathsEqual(before, target)) {
                expect(opened).toBe(true);
            } else {
                expect(opened).toBe(false);
                expect(getProjectPath()).toBe(before);
            }
        } finally {
            if (previous !== undefined) host[internals] = previous;
        }
    });
});