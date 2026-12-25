"use client";

import React, { useMemo, useState } from "react";
import { FileIcon } from "@/components/ui/file-icon";
import { countChangedLines } from "@/lib/ui/diff-count";
import { Button } from "@/components/ui/button";
import { openFileEdit } from "../blocks/workflow-parse";

function countDiff(original: string, replacement: string): { add: number; del: number } {
    return countChangedLines(original, replacement);
}

export type PendingEdit = {
    id: string;
    file: string;
    original: string;
    replacement: string;
    baseline?: string;
};

export function EditedFilesCard({
    edits,
    onRejectAll,
    onAcceptAll,
}: {
    edits: PendingEdit[];
    onRejectAll: () => void;
    onAcceptAll?: () => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const withStats = useMemo(
        () =>
            edits.map((edit) => ({
                ...edit,
                ...countDiff(edit.baseline ?? edit.original, edit.replacement),
            })),
        [edits],
    );

    if (edits.length === 0) return null;

    const addTotal = withStats.reduce((sum, edit) => sum + edit.add, 0);
    const delTotal = withStats.reduce((sum, edit) => sum + edit.del, 0);
    const visible = expanded ? withStats : withStats.slice(0, 3);
    const hidden = withStats.length - visible.length;

    const viewChanges = () => {
        window.dispatchEvent(new CustomEvent("shape-set-active-tab", { detail: "changes" }));
    };

    return (
        <div className="mt-3 w-full min-w-0 rounded-xl border border-border-subtle bg-surface-2">
            <div className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                    <div className="text-sm text-text-primary">
                        Edited {edits.length} file{edits.length === 1 ? "" : "s"}
                    </div>
                    <div className="text-xs tabular-nums">
                        {addTotal > 0 ? <span className="text-success">+{addTotal}</span> : null}
                        {addTotal > 0 && delTotal > 0 ? " " : null}
                        {delTotal > 0 ? <span className="text-error">-{delTotal}</span> : null}
                    </div>
                </div>
                <Button variant="ghost" size="xs" onClick={onRejectAll}>
                    Undo
                </Button>
                {onAcceptAll ? (
                    <Button variant="ghost" size="xs" onClick={onAcceptAll}>
                        Keep
                    </Button>
                ) : null}
                <Button variant="secondary" size="xs" onClick={viewChanges}>
                    View changes
                </Button>
            </div>
            <div className="border-t border-border-subtle px-1 py-1">
                {visible.map((edit) => {
                    const fileName = edit.file.split(/[\\/]/).pop() || edit.file;
                    return (
                        <button
                            key={edit.id}
                            type="button"
                            onClick={() => openFileEdit(edit.file, edit.baseline ?? edit.original, edit.replacement)}
                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-panel-hover"
                        >
                            <FileIcon name={fileName} className="size-4 shrink-0" />
                            <span className="min-w-0 flex-1 truncate text-text-primary">{fileName}</span>
                            <span className="shrink-0 tabular-nums text-xs">
                                {edit.add > 0 ? <span className="text-success">+{edit.add}</span> : null}
                                {edit.add > 0 && edit.del > 0 ? " " : null}
                                {edit.del > 0 ? <span className="text-error">-{edit.del}</span> : null}
                            </span>
                        </button>
                    );
                })}
                {hidden > 0 ? (
                    <button
                        type="button"
                        onClick={() => setExpanded(true)}
                        className="w-full rounded-lg px-2 py-1.5 text-left text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary"
                    >
                        Show {hidden} more file{hidden === 1 ? "" : "s"}
                    </button>
                ) : null}
            </div>
        </div>
    );
}
