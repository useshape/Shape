"use client";

import { useMemo } from "react";
import { MultiFileDiff, Virtualizer, type FileContents } from "@pierre/diffs/react";
import { cn } from "@/lib/utils";
import { pierreDiffOptions } from "@/features/editor/ui/diffs/options";

/** Diffs unified view, with the hunk bar that expands hidden lines. */
export function DiffView({
    path,
    originalContent,
    content,
    mode = "unified",
    className,
}: {
    path: string;
    originalContent: string;
    content: string;
    mode?: "split" | "unified";
    fit?: boolean;
    getLanguage?: (path: string) => string;
    className?: string;
}) {
    const name = path.split(/[\\/]/).pop() || path;
    const options = useMemo(
        () => ({ ...pierreDiffOptions, diffStyle: mode === "split" ? "split" as const : "unified" as const }),
        [mode],
    );
    const oldFile = useMemo<FileContents | null>(
        () => (originalContent ? { name, contents: originalContent } : null),
        [name, originalContent],
    );
    const newFile = useMemo<FileContents | null>(
        () => (content ? { name, contents: content } : null),
        [name, content],
    );

    let view = null;
    if (oldFile && newFile) view = <MultiFileDiff oldFile={oldFile} newFile={newFile} options={options} />;
    else if (newFile) view = <MultiFileDiff oldFile={null} newFile={newFile} options={options} />;
    else if (oldFile) view = <MultiFileDiff oldFile={oldFile} newFile={null} options={options} />;

    return (
        <Virtualizer className={cn("h-full min-h-0 overflow-auto bg-panel", className)}>
            {view}
        </Virtualizer>
    );
}

/** @deprecated Use DiffView */
export const SimpleDiffView = DiffView;
