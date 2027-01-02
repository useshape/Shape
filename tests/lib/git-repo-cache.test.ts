import { beforeEach, expect, it, vi } from "vitest";
import { discoverGitRepos, invalidateGitRepoCache, resolveRepoForFile } from "@/lib/git/repos";

const { discover, resolveFile } = vi.hoisted(() => ({ discover: vi.fn(), resolveFile: vi.fn() }));
vi.mock("@/lib/backend/commands", () => ({
    commands: { gitDiscoverRepos: discover, gitResolveRepoForFile: resolveFile },
}));

beforeEach(() => {
    invalidateGitRepoCache();
    discover.mockReset();
    resolveFile.mockReset();
});

it("shares a single discovery while the composer and source controls mount", async () => {
    const repos = [{ path: "C:/work" }];
    discover.mockResolvedValueOnce(repos);
    const both = await Promise.all([discoverGitRepos("C:/work"), discoverGitRepos("C:\\work")]);
    expect(both).toEqual([repos, repos]);
    expect(discover).toHaveBeenCalledTimes(1);
});

it("does not repopulate an invalidated discovery cache from an older request", async () => {
    let finish!: (repos: { path: string }[]) => void;
    discover.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = discoverGitRepos("C:/work");
    invalidateGitRepoCache();
    finish([{ path: "C:/old" }]);
    await pending;
    discover.mockResolvedValueOnce([{ path: "C:/new" }]);
    expect(await discoverGitRepos("C:/work")).toEqual([{ path: "C:/new" }]);
    expect(discover).toHaveBeenCalledTimes(2);
});

it("does not cache a file resolution completed after invalidation", async () => {
    let finish!: (repo: string | null) => void;
    resolveFile.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = resolveRepoForFile("C:/work", "C:/work/file.ts");
    invalidateGitRepoCache();
    finish("C:/old");
    await pending;
    resolveFile.mockResolvedValueOnce("C:/new");
    expect(await resolveRepoForFile("C:/work", "C:/work/file.ts")).toBe("C:/new");
    expect(resolveFile).toHaveBeenCalledTimes(2);
});
