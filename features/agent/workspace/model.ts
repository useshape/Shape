import type { IconGlyph } from "@/components/ui/icon";
import { Branch20Regular } from "@fluentui/react-icons/headless/svg/branch";
import { BranchRequest20Regular } from "@fluentui/react-icons/headless/svg/branch-request";
import { DocumentText20Regular } from "@fluentui/react-icons/headless/svg/document-text";
import { Folder20Filled } from "@fluentui/react-icons/headless/svg/folder";
import { Globe20Regular } from "@fluentui/react-icons/headless/svg/globe";
import { PersonAdd20Regular } from "@fluentui/react-icons/headless/svg/person-add";
import { TaskListSquareLtr20Regular } from "@fluentui/react-icons/headless/svg/task-list-square-ltr";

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
            return Branch20Regular;
        case "agents":
            return PersonAdd20Regular;
        case "plan":
            return TaskListSquareLtr20Regular;
        case "diff":
            return BranchRequest20Regular;
        case "files":
            return Folder20Filled;
        case "prs":
        case "changes":
            return BranchRequest20Regular;
        case "todos":
            return TaskListSquareLtr20Regular;
        case "browser":
            return Globe20Regular;
        default:
            return DocumentText20Regular;
    }
}
