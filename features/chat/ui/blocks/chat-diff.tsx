"use client";

import { useMemo } from "react";
import { MultiFileDiff, PatchDiff, type FileContents } from "@pierre/diffs/react";
import { cn } from "@/lib/utils";
import { pierreDiffOptions } from "@/features/editor/ui/diffs/options";

/** Unified edit preview from before/after content. */
export function ChatEditDiff({
    original,
    replacement,
    flush,
    path = "edit",
}: {
    original: string;
    replacement: string;
    flush?: boolean;
    path?: string;
}) {
    const name = path.split(/[\\/]/).pop() || path;
    const oldFile = useMemo<FileContents | null>(
        () => (original ? { name, contents: original } : null),
        [name, original],
    );
    const newFile = useMemo<FileContents | null>(
        () => (replacement ? { name, contents: replacement } : null),
        [name, replacement],
    );
    let view = null;
    if (oldFile && newFile) view = <MultiFileDiff oldFile={oldFile} newFile={newFile} options={pierreDiffOptions} disableWorkerPool />;
    else if (newFile) view = <MultiFileDiff oldFile={null} newFile={newFile} options={pierreDiffOptions} disableWorkerPool />;
    else if (oldFile) view = <MultiFileDiff oldFile={oldFile} newFile={null} options={pierreDiffOptions} disableWorkerPool />;
    if (!view) return null;
    return (
        <div className={cn(!flush && "relative mt-1 mb-1 overflow-hidden squircle-2xl border border-border-subtle", "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden")}>
            {view}
        </div>
    );
}

/** Unified preview for a git/patch body string. */
export function ChatPatchDiff({ body, flush }: { body: string; flush?: boolean }) {
    if (!body.trim()) {
        return <span className="px-1 text-sm text-text-muted">No diff output</span>;
    }
    return (
        <div className={cn(!flush && "relative mt-1 mb-1 overflow-hidden squircle-2xl border border-border-subtle", "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden")}>
            <PatchDiff patch={body} options={pierreDiffOptions} disableWorkerPool />
        </div>
    );
}
