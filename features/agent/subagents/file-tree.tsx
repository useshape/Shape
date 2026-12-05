"use client";

import { FileIcon } from "@/components/ui/file-icon";
import { openProjectFile } from "@/lib/window/open-project-file";
import { cn } from "@/lib/utils";

export type TreeFile = {
    path: string;
    start?: number;
    end?: number;
    size?: string;
};

type Node = {
    name: string;
    path: string;
    dir: boolean;
    size?: string;
    children: Node[];
};

function sizeLabel(file: TreeFile): string | undefined {
    if (file.size) return file.size;
    if (file.start && file.end && file.end >= file.start) {
        const bytes = (file.end - file.start + 1) * 48;
        if (bytes < 1024) return `${bytes} B`;
        const kb = bytes / 1024;
        return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
    }
    return undefined;
}

function buildTree(files: TreeFile[]): Node[] {
    const roots: Node[] = [];
    const ensure = (list: Node[], name: string, path: string, dir: boolean): Node => {
        let node = list.find((item) => item.name === name && item.dir === dir);
        if (!node) {
            node = { name, path, dir, children: [] };
            list.push(node);
        }
        return node;
    };
    for (const file of files) {
        const parts = file.path.replace(/\\/g, "/").split("/").filter(Boolean);
        if (parts.length === 0) continue;
        let list = roots;
        let acc = "";
        parts.forEach((part, index) => {
            acc = acc ? `${acc}/${part}` : part;
            const dir = index < parts.length - 1;
            const node = ensure(list, part, acc, dir);
            if (!dir) node.size = sizeLabel(file);
            list = node.children;
        });
    }
    const sort = (nodes: Node[]) => {
        nodes.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
        nodes.forEach((node) => sort(node.children));
    };
    sort(roots);
    return roots;
}

function Branch({ nodes }: { nodes: Node[] }) {
    return (
        <ul className="file-tree">
            {nodes.map((node) => (
                <li key={node.path}>
                    {node.dir ? (
                        <span className="file-tree-row">
                            <FileIcon name={node.name} isDir className="size-4" />
                            <span className="min-w-0 flex-1 truncate">{node.name}</span>
                        </span>
                    ) : (
                        <button
                            type="button"
                            className="file-tree-row w-full text-left hover:text-text-primary"
                            onClick={() => void openProjectFile(node.path, node.name)}
                        >
                            <FileIcon name={node.name} className="size-4" />
                            <span className="min-w-0 flex-1 truncate">{node.name}</span>
                            {node.size ? (
                                <span className="shrink-0 tabular-nums text-text-disabled">{node.size}</span>
                            ) : null}
                        </button>
                    )}
                    {node.children.length > 0 ? <Branch nodes={node.children} /> : null}
                </li>
            ))}
        </ul>
    );
}

/** Curved folder tree for the files a subagent read or changed. */
export function FileTree({
    files,
    className,
}: {
    files: TreeFile[];
    className?: string;
}) {
    const nodes = buildTree(files.filter((file) => file.path));
    if (nodes.length === 0) return null;
    return (
        <div className={cn("file-tree-root py-1 text-sm text-text-secondary", className)}>
            <Branch nodes={nodes} />
        </div>
    );
}
