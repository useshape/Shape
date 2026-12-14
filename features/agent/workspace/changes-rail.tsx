"use client";

import { useMemo, useSyncExternalStore } from "react";
import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { Icon } from "@/components/ui/icon";
import { countChangedLines } from "@/lib/ui/diff-count";
import { openProjectFile } from "@/lib/window/open-project-file";
import { resolveProjectFilePath } from "@/lib/path/utils";
import { getProjectPath } from "@/lib/backend";
import { CommitMenu } from "./commit-menu";
import { getReviewSnapshot, subscribeReview } from "./review-store";

/** Agent edits and the git changes control, in the right panel. */
export function ChangesRail({ projectPath }: { projectPath: string }) {
    const review = useSyncExternalStore(subscribeReview, getReviewSnapshot, getReviewSnapshot);
    const edits = review.edits;
    const rows = useMemo(
        () => edits.map((edit) => ({ ...edit, ...countChangedLines(edit.original, edit.replacement) })),
        [edits],
    );
    if (rows.length === 0) {
        return (
            <div className="flex justify-end px-2 py-1">
                <CommitMenu
                    projectPath={projectPath}
                    edits={edits}
                    onAcceptAll={() => getReviewSnapshot().onAcceptAll?.()}
                    onRejectAll={() => getReviewSnapshot().onRejectAll?.()}
                    onAccept={(id) => getReviewSnapshot().onAccept?.(id)}
                    onReject={(id) => getReviewSnapshot().onReject?.(id)}
                />
            </div>
        );
    }

    return (
        <div className="shrink-0 border-b border-border-subtle">
            <div className="flex items-center justify-between gap-2 px-2 py-1">
                <span className="px-1 text-sm text-text-muted">
                    {rows.length > 0 ? `${rows.length} file${rows.length === 1 ? "" : "s"}` : "Changes"}
                </span>
                <CommitMenu
                    projectPath={projectPath}
                    edits={edits}
                    onAcceptAll={() => getReviewSnapshot().onAcceptAll?.()}
                    onRejectAll={() => getReviewSnapshot().onRejectAll?.()}
                    onAccept={(id) => getReviewSnapshot().onAccept?.(id)}
                    onReject={(id) => getReviewSnapshot().onReject?.(id)}
                />
            </div>
            {rows.length > 0 ? (
                <ul className="max-h-40 overflow-y-auto px-1 pb-1">
                    {rows.map((edit) => {
                        const fileName = edit.file.split(/[\\/]/).pop() || edit.file;
                        return (
                            <li key={edit.id}>
                                <button
                                    type="button"
                                    className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-panel-hover"
                                    onClick={() => {
                                        const resolved = resolveProjectFilePath(edit.file, getProjectPath());
                                        void openProjectFile(edit.file, fileName).then((ok) => {
                                            if (!ok) return;
                                            window.setTimeout(() => {
                                                window.dispatchEvent(new CustomEvent("shape-editor-preview-diff", {
                                                    detail: {
                                                        path: resolved,
                                                        original: edit.original,
                                                        replacement: edit.replacement,
                                                    },
                                                }));
                                            }, 150);
                                        });
                                    }}
                                >
                                    <span className="min-w-0 flex-1 truncate text-text-primary">{fileName}</span>
                                    <span className="shrink-0 tabular-nums text-xs">
                                        {edit.add > 0 ? <span className="text-success">+{edit.add}</span> : null}
                                        {edit.del > 0 ? <span className="text-error"> -{edit.del}</span> : null}
                                    </span>
                                    {review.onAccept ? (
                                        <span
                                            role="button"
                                            className="text-text-muted hover:text-success"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                getReviewSnapshot().onAccept?.(edit.id);
                                            }}
                                        >
                                            <Icon icon={Checkmark20Regular} />
                                        </span>
                                    ) : null}
                                    {review.onReject ? (
                                        <span
                                            role="button"
                                            className="text-text-muted hover:text-error"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                getReviewSnapshot().onReject?.(edit.id);
                                            }}
                                        >
                                            <Icon icon={Dismiss20Regular} />
                                        </span>
                                    ) : null}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </div>
    );
}
