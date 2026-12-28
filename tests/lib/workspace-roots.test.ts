import { beforeEach, expect, it } from "vitest";
import { getWorkspaceRoots, setExtraWorkspaceFolders } from "@/lib/workspace/folders";
import { loadLastProject, saveLastProject } from "@/lib/workspace/last-project";

beforeEach(() => localStorage.clear());

it("preserves filesystem roots in workspace folders and the last project", () => {
    setExtraWorkspaceFolders(["C:\\", "/"]);
    expect(getWorkspaceRoots(null)).toEqual(["C:/", "/"]);
    saveLastProject("C:\\");
    expect(loadLastProject()).toBe("C:\\");
    saveLastProject("/");
    expect(loadLastProject()).toBe("/");
});
