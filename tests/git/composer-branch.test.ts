import { mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commands } from "@/lib/backend";
import { switchWorkspaceBranch } from "@/features/agent/workspace/switch-branch";
import { setChatGenerating, resetGeneratingChatsForTests } from "@/features/chat/lib/generating-chats";
import { readComposerDraftText, writeComposerDraftText } from "@/features/chat/lib/composer-drafts";

const { confirm, project } = vi.hoisted(() => ({
    confirm: vi.fn(),
    project: { open_files: [] as { is_dirty: boolean }[] },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm }));
vi.mock("@/lib/backend/project-state", () => ({ getProjectSnapshot: () => project }));

describe("composer branch selection", () => {
    afterEach(() => {
        confirm.mockReset();
        project.open_files = [];
        resetGeneratingChatsForTests();
    });

    it("changes only the checkout, preserves drafts and invalidates affected file contents", async () => {
        const invoked: string[] = [];
        mockIPC((cmd) => {
            invoked.push(cmd);
            if (cmd === "git_status") return [];
        });
        const refresh = vi.fn();
        window.addEventListener("shape-git-refresh", refresh, { once: true });
        writeComposerDraftText("conversation-a", "in progress");
        commands.primeFileCache("C:\\repo\\notes", "old");
        commands.primeFileCache("C:\\repo-two\\notes", "other");
        await switchWorkspaceBranch("C:/repo", "feature", () => true);
        expect(invoked).toEqual(["git_status", "git_switch_branch"]);
        expect(refresh).toHaveBeenCalledOnce();
        expect(readComposerDraftText("conversation-a")).toBe("in progress");
        expect(commands.getCachedFileContent("C:\\repo\\notes")).toBeUndefined();
        expect(commands.getCachedFileContent("C:\\repo-two\\notes")).toBe("other");
    });

    it("checks fresh Git status and respects cancellation and background runs starting during confirmation", async () => {
        let dirty = false;
        const switched = vi.fn();
        mockIPC((cmd) => {
            if (cmd === "git_status") return dirty ? [{ status: "M" }] : [];
            if (cmd === "git_switch_branch") switched();
        });
        await commands.gitStatus("C:/repo");
        dirty = true;
        confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
            setChatGenerating("background", true);
            return true;
        });
        await switchWorkspaceBranch("C:/repo", "feature", () => true);
        await switchWorkspaceBranch("C:/repo", "feature", () => true);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(switched).not.toHaveBeenCalled();
    });

    it("shares simultaneous branch reads but never caches an old result after switching", async () => {
        let finish!: (branch: string) => void;
        const pending = new Promise<string>((resolve) => { finish = resolve; });
        const read = vi.fn().mockReturnValueOnce(pending).mockResolvedValue("feature");
        mockIPC((cmd) => cmd === "git_current_branch" ? read() : undefined);
        const first = commands.gitCurrentBranch("C:\\repo");
        const second = commands.gitCurrentBranch("C:/repo");
        await commands.gitSwitchBranch("C:/repo", "feature");
        finish("main");
        expect(await Promise.all([first, second])).toEqual(["main", "main"]);
        expect(await commands.gitCurrentBranch("C:\\repo")).toBe("feature");
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("stops for an unsaved buffer, unresolved conflicts or failed Git status", async () => {
        let failed = false;
        const calls: string[] = [];
        mockIPC((cmd) => {
            calls.push(cmd);
            if (cmd === "git_status" && failed) throw new Error("could not read status");
            return [{ status: "C" }];
        });
        const run = () => switchWorkspaceBranch("C:/repo", "feature", () => true);
        project.open_files = [{ is_dirty: true }];
        await run();
        expect(calls).toEqual([]);
        project.open_files = [];
        await expect(run()).rejects.toThrow("conflicts");
        failed = true;
        await expect(run()).rejects.toThrow("could not read status");
        expect(calls).toEqual(["git_status", "git_status"]);
    });
});
