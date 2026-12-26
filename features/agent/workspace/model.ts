import { GitBranch, GitPullRequest, FileText, Folder, Globe, UserPlusCorner, ListCheck } from "@coolicons/react";
import type { IconGlyph } from "@/components/ui/icon";

export type TabKind = "graph" | "agents" | "plan" | "file" | "diff" | "files" | "prs" | "browser" | "changes" | "todos";

export type WorkspaceTab = {
    id: string;
    kind: TabKind;
    title: string;
    /** Absolute path for plan / file tabs. */
    path?: string;
    url?: string;
    favicon?: string;
    markdown?: string;
    diff?: {
        id: string;
        path: string;
        status: string;
        staged: boolean;
        repo: string;
        commit?: string;
        parent?: string;
    };
};

export function uid(prefix: string) {
    return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function commitFileDiffTabId(path: string, commit: string) {
    return `diff:c:${commit.slice(0, 12)}:${path.replace(/\\/g, "/")}`;
}

export function fileDisplayName(path: string) {
    const commit = path.match(/^diff:commit:[^:]+:(.+)$/);
    const source = (commit?.[1] ?? path.replace(/^diff:(staged:|unstaged:)/, "")).replace(/\\/g, "/");
    return source.split("/").pop() || source;
}

export const DEFAULT_TABS: WorkspaceTab[] = [
    { id: "files", kind: "files", title: "Explorer" },
    { id: "changes", kind: "changes", title: "Changes" },
    { id: "todos", kind: "todos", title: "Tasks" },
];

export function iconFor(kind: TabKind): IconGlyph {
    switch (kind) {
        case "graph":
            return GitBranch;
        case "agents":
            return UserPlusCorner;
        case "plan":
            return ListCheck;
        case "diff":
            return GitPullRequest;
        case "files":
            return Folder;
        case "prs":
        case "changes":
            return GitPullRequest;
        case "todos":
            return ListCheck;
        case "browser":
            return Globe;
        default:
            return FileText;
    }
}
