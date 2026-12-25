"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { ChevronDown20Regular } from "@fluentui/react-icons/headless/svg/chevron-down";
import { ChevronRight20Regular } from "@fluentui/react-icons/headless/svg/chevron-right";
import { Icon } from "@/components/ui/icon";
import { FileIcon } from "@/components/ui/file-icon";
import { Checkmark } from "@/components/ui/checkmark";
import { countChangedLines } from "@/lib/ui/diff-count";
import { commands, type GitFileParams } from "@/lib/backend";
import type { ReviewEdit } from "./review-store";
import { discoverGitRepos, pickDefaultRepo } from "@/lib/git/repos";
import { notify } from "@/features/notifications";
import { getReviewSnapshot, subscribeReview } from "./review-store";

const ChangeDiff = dynamic(
    () => import("./change-diff").then((mod) => mod.ChangeDiff),
    { ssr: false },
);
const GitPatch = dynamic(
    () => import("./change-diff").then((mod) => mod.GitPatch),
    { ssr: false },
);

function sameFile(a: string, b: string) {
    const left = a.replace(/\\/g, "/").toLowerCase();
    const right = b.replace(/\\/g, "/").toLowerCase();
    return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

function statusLabel(status: string) {
    if (status === "A" || status === "U" || status === "?") return "Created";
    if (status === "D") return "Deleted";
    return "Modified";
}

/** Git changes for the open folder, with stage controls on the page. */
export function ChangesRail({ projectPath }: { projectPath: string }) {
    const review = useSyncExternalStore(subscribeReview, getReviewSnapshot, getReviewSnapshot);
    const edits = review.edits;
    const [repo, setRepo] = useState<string | null>(null);
    const [files, setFiles] = useState<GitFileParams[]>([]);
    const [query, setQuery] = useState("");
    const [openKey, setOpenKey] = useState<string | null>(null);
    const [patch, setPatch] = useState("");
    const [patchKey, setPatchKey] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        try {
            const repos = await discoverGitRepos(projectPath);
            const path = pickDefaultRepo(projectPath, repos);
            setRepo(path);
            if (!path) {
                setFiles([]);
                return;
            }
            setFiles(await commands.gitStatus(path));
        } catch {
            setRepo(null);
            setFiles([]);
        }
    }, [projectPath]);

    useEffect(() => {
        void refresh();
        const on = () => void refresh();
        window.addEventListener("shape-git-refresh", on);
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") void refresh();
        }, 2000);
        return () => {
            window.removeEventListener("shape-git-refresh", on);
            window.clearInterval(timer);
        };
    }, [refresh]);

    const rows = useMemo(() => {
        const needle = query.trim().toLowerCase();
        const seen = new Set<string>();
        const list: {
            path: string;
            file: GitFileParams | null;
            edit: ReviewEdit | undefined;
            add: number;
            del: number;
            status: string;
            staged: boolean;
        }[] = files.flatMap((file) => {
            const path = file.path.replace(/\\/g, "/");
            if (path.split("/").includes(".shape")) return [];
            seen.add(path);
            const edit = edits.find((item) => sameFile(item.file, path));
            const counts = edit ? countChangedLines(edit.original, edit.replacement) : { add: 0, del: 0 };
            return [{ path, file, edit, ...counts, status: statusLabel(file.status), staged: file.staged }];
        });
        for (const edit of edits) {
            const path = edit.file.replace(/\\/g, "/");
            if (path.split("/").includes(".shape")) continue;
            if (seen.has(path) || [...seen].some((item) => sameFile(item, path))) continue;
            const counts = countChangedLines(edit.original, edit.replacement);
            list.push({
                path,
                file: null,
                edit,
                ...counts,
                status: !edit.original ? "Created" : !edit.replacement ? "Deleted" : "Modified",
                staged: false,
            });
        }
        return needle ? list.filter((row) => row.path.toLowerCase().includes(needle)) : list;
    }, [files, edits, query]);

    const added = rows.reduce((sum, row) => sum + row.add, 0);
    const reviewIds = edits.map((edit) => edit.id);

    useEffect(() => {
        if (!openKey || !repo) return;
        const split = openKey.lastIndexOf(":");
        const path = split >= 0 ? openKey.slice(0, split) : openKey;
        let cancelled = false;
        void commands.gitFileDiff(repo, path).then((text) => {
            if (!cancelled) {
                setPatch(text);
                setPatchKey(openKey);
            }
        }).catch(() => {
            if (!cancelled) {
                setPatch("");
                setPatchKey(openKey);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [openKey, repo, files]);

    const toggleStage = async (row: (typeof rows)[number]) => {
        if (!repo || !row.file) return;
        const path = row.file.path;
        const nextStaged = !row.staged;
        setFiles((current) =>
            current.map((file) =>
                file.path === path && file.staged === row.staged ? { ...file, staged: nextStaged } : file,
            ),
        );
        try {
            if (row.staged) await commands.gitUnstage(repo, path);
            else await commands.gitStage(repo, path);
            window.dispatchEvent(new Event("shape-git-refresh"));
        } catch (err) {
            setFiles((current) =>
                current.map((file) =>
                    file.path === path && file.staged === nextStaged ? { ...file, staged: row.staged } : file,
                ),
            );
            notify.gitError(err);
        }
    };

    return (
        <div className="flex h-full min-h-0 flex-col bg-panel">
            <div className="flex shrink-0 items-center gap-2 px-3 py-2">
                <span className="text-sm text-text-primary">Files</span>
                {added > 0 ? <span className="tabular-nums text-sm text-success">+{added}</span> : null}
                {reviewIds.length > 0 ? (
                    <div className="ml-auto flex items-center gap-1">
                        <button
                            type="button"
                            className="rounded-md px-2 py-1 text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary"
                            onClick={() => getReviewSnapshot().onRejectAll?.()}
                        >
                            Undo
                        </button>
                        <button
                            type="button"
                            className="rounded-md px-2 py-1 text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary"
                            onClick={() => getReviewSnapshot().onAcceptAll?.()}
                        >
                            Keep
                        </button>
                    </div>
                ) : null}
            </div>
            <div className="px-3 pb-2">
                <div className="flex h-9 items-center rounded-full border border-border/20 bg-surface-5 px-3">
                    <input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Filter files"
                        aria-label="Filter files"
                        className="h-8 min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
                    />
                </div>
            </div>
            {rows.length > 0 ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {rows.map((row) => {
                        const key = `${row.path}:${row.staged}`;
                        const open = openKey === key;
                        const name = row.path.split("/").pop() || row.path;
                        return (
                            <section key={key}>
                                <div className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm hover:bg-panel-hover">
                                    <Checkmark
                                        checked={row.staged}
                                        disabled={!row.file}
                                        onCheckedChange={() => void toggleStage(row)}
                                    />
                                    <button
                                        type="button"
                                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                        onClick={() => setOpenKey((current) => (current === key ? null : key))}
                                    >
                                        <Icon
                                            icon={open ? ChevronDown20Regular : ChevronRight20Regular}
                                            className="icon-sm shrink-0 text-text-muted"
                                        />
                                        <FileIcon name={name} className="size-4 shrink-0" />
                                        <span className="truncate text-text-primary">{name}</span>
                                        {row.path !== name ? (
                                            <span className="min-w-0 truncate text-xs text-text-muted">{row.path}</span>
                                        ) : null}
                                    </button>
                                    {row.add > 0 ? <span className="shrink-0 tabular-nums text-success">+{row.add}</span> : null}
                                    {row.del > 0 ? <span className="shrink-0 tabular-nums text-error">-{row.del}</span> : null}
                                    <span className="shrink-0 text-text-muted">{row.status}</span>
                                    {row.edit ? (
                                        <>
                                            <button
                                                type="button"
                                                className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-text-muted hover:bg-panel-hover hover:text-text-primary"
                                                onClick={() => getReviewSnapshot().onReject?.(row.edit!.id)}
                                            >
                                                Undo
                                            </button>
                                            <button
                                                type="button"
                                                className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-text-muted hover:bg-panel-hover hover:text-text-primary"
                                                onClick={() => getReviewSnapshot().onAccept?.(row.edit!.id)}
                                            >
                                                Keep
                                            </button>
                                        </>
                                    ) : null}
                                </div>
                                {open ? (
                                    <div className="border-t border-border-subtle">
                                        {patchKey === key && patch.trim() ? (
                                            <GitPatch patch={patch} />
                                        ) : row.edit ? (
                                            <ChangeDiff
                                                path={row.path}
                                                original={row.edit.original}
                                                replacement={row.edit.replacement}
                                            />
                                        ) : patchKey === key ? (
                                            <GitPatch patch={patch} />
                                        ) : (
                                            <p className="px-3 py-2 text-sm text-text-muted">Loading diff…</p>
                                        )}
                                    </div>
                                ) : null}
                            </section>
                        );
                    })}
                </div>
            ) : (
                <p className="px-4 py-3 text-sm text-text-muted">No file changes</p>
            )}
        </div>
    );
}
