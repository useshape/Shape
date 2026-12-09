import { describe, expect, it } from "vitest";
import { composerSteerQuery } from "@/lib/chat/estimate-tokens";
import { stepWeightedPoint, weightedPointSettled } from "@/features/chat/ui/blocks/browse-frame";
import { expandGroupsForSearch, visitSection } from "@/features/git/ui/manager/git-manager";
import { readStoredGitSection } from "@/features/git/ui/manager/filter-context";
import { filesTabOnPanelOpen, workspacePaneWidth } from "@/features/agent/workspace-pane";

describe("open product bugs", () => {
    it("skips steer packs for talk mode and short drafts", () => {
        expect(composerSteerQuery("rewrite this view", false)).toBe("rewrite this view");
        expect(composerSteerQuery("   short", false)).toBeNull();
        expect(composerSteerQuery("rewrite this view", true)).toBeNull();
    });

    it("moves the browse cursor toward the target and then settles", () => {
        let cursor = { x: 0, y: 0, vx: 0, vy: 0 };
        for (let i = 0; i < 80; i++) cursor = stepWeightedPoint(cursor, 40, 10);
        expect(cursor.x).toBeGreaterThan(39);
        expect(cursor.y).toBeGreaterThan(9);
        expect(weightedPointSettled(cursor, 40, 10)).toBe(true);
    });

    it("remembers a git section and expands groups only while searching", () => {
        expect(visitSection(new Set(["source"]), "source")).toBeNull();
        expect([...(visitSection(new Set(["source"]), "graph") ?? [])]).toEqual(["source", "graph"]);
        expect(expandGroupsForSearch("", ["source", "github"])).toBeNull();
        expect(expandGroupsForSearch("pull", ["source", "github"])).toEqual(["source", "github"]);
        localStorage.removeItem("shape-git-manager-section");
        window.history.replaceState(null, "", "/branch");
        expect(readStoredGitSection()).toBe("branches");
    });

    it("opens the file tree when the panel is shown, and keeps a pane on a narrow window", () => {
        expect(filesTabOnPanelOpen(false, true)).toBe(true);
        expect(filesTabOnPanelOpen(true, true)).toBe(false);
        expect(filesTabOnPanelOpen(true, false)).toBe(false);
        expect(workspacePaneWidth(0, 560, false)).toBe(0);
        expect(workspacePaneWidth(0, 560, true)).toBe(280);
        expect(workspacePaneWidth(400, 560, true)).toBe(400);
    });
});