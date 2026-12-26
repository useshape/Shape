"use client";

import { useMemo } from "react";
import { MultiFileDiff, PatchDiff, type FileContents } from "@pierre/diffs/react";
import { pierreDiffOptions } from "@/features/editor/ui/diffs/options";

export function ChangeDiff({
    path,
    original,
    replacement,
}: {
    path: string;
    original: string;
    replacement: string;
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
    if (oldFile && newFile) {
        return <MultiFileDiff oldFile={oldFile} newFile={newFile} options={pierreDiffOptions} />;
    }
    if (newFile) {
        return <MultiFileDiff oldFile={null} newFile={newFile} options={pierreDiffOptions} />;
    }
    if (oldFile) {
        return <MultiFileDiff oldFile={oldFile} newFile={null} options={pierreDiffOptions} />;
    }
    return null;
}

function splitGitPatches(patch: string): string[] {
    const parts = patch
        .split(/(?=^diff --git )/m)
        .map((part) => part.trim())
        .filter(Boolean);
    return parts.length > 0 ? parts : [patch];
}

export function GitPatch({ patch }: { patch: string }) {
    if (!patch.trim()) {
        return <p className="px-3 py-2 text-sm text-text-muted">No diff for this file</p>;
    }
    const files = splitGitPatches(patch);
    return (
        <div className="flex flex-col gap-3">
            {files.map((filePatch, index) => (
                <PatchDiff key={`${index}:${filePatch.slice(0, 48)}`} patch={filePatch} options={pierreDiffOptions} />
            ))}
        </div>
    );
}
