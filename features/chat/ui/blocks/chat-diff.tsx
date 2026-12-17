"use client";

import { useMemo, type ReactNode } from "react";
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
    if (oldFile && newFile) view = <MultiFileDiff oldFile={oldFile} newFile={newFile} options={pierreDiffOptions} />;
    else if (newFile) view = <MultiFileDiff oldFile={null} newFile={newFile} options={pierreDiffOptions} />;
    else if (oldFile) view = <MultiFileDiff oldFile={oldFile} newFile={null} options={pierreDiffOptions} />;
    if (!view) return null;
    return (
        <DiffFrame flush={flush}>{view}</DiffFrame>
    );
}

/** Unified preview for a git/patch body string. */
export function ChatPatchDiff({ body, flush }: { body: string; flush?: boolean }) {
    if (!body.trim()) {
        return <span className="px-1 text-sm text-text-muted">No diff output</span>;
    }
    return (
        <DiffFrame flush={flush}>
            <PatchDiff patch={body} options={pierreDiffOptions} />
        </DiffFrame>
    );
}

/** Cap a long diff and fade the bottom. The frame is the full column, so a wide file cannot shrink the preview. */
function DiffFrame({ flush, children }: { flush?: boolean; children: ReactNode }) {
    return (
        <div
            className={cn(
                "relative w-full min-w-0 max-w-full max-h-64 overflow-hidden",
                !flush && "mt-1 mb-1 squircle-2xl border border-border-subtle",
            )}
        >
            <div className="w-full min-w-0 max-w-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {children}
            </div>
            <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-panel to-transparent"
            />
        </div>
    );
}
