"use client";

import { FileIcon } from "@/components/ui/file-icon";
import { openProjectFile } from "@/lib/window/open-project-file";

/** Compact file the agent can drop into a reply after an edit. */
export function EditedFileChip({
    name,
    extra = 0,
    path,
}: {
    name: string;
    extra?: number;
    path?: string;
}) {
    const label = name.split(/[\\/]/).pop() || name;
    return (
        <button
            type="button"
            onClick={() => void openProjectFile(path || name, label)}
            className="my-1 inline-flex max-w-full items-center gap-2 rounded-lg bg-surface-3 py-1.5 pl-2 pr-1.5 text-left text-sm text-text-primary hover:bg-surface-4"
        >
            <FileIcon name={label} className="size-4" />
            <span className="min-w-0 truncate">{label}</span>
            {extra > 0 ? (
                <span className="shrink-0 rounded-md bg-surface-0 px-1.5 py-0.5 text-xs tabular-nums text-text-muted">
                    +{extra}
                </span>
            ) : null}
        </button>
    );
}
