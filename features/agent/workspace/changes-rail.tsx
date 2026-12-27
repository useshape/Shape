"use client";

import { ChevronDown, ChevronRight } from "@coolicons/react";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { FileIcon } from "@/components/ui/file-icon";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context";
import { countChangedLines } from "@/lib/ui/diff-count";
import { commands, type GitFileParams } from "@/lib/backend";
import { dirname, resolveProjectFilePath } from "@/lib/path/utils";
import { openProjectFile } from "@/lib/window/open-project-file";
import { notify } from "@/features/notifications";
import type { ReviewEdit } from "./review-store";
import { discoverGitRepos, pickDefaultRepo } from "@/lib/git/repos";
import { getReviewSnapshot, subscribeReview } from "./review-store";

const ChangeDiff = dynamic(
    () => import("./change-diff").then((mod) => mod.ChangeDiff),
    { ssr: false },
);
const GitPatch = dynamic(
    () => import("./change-diff").then((mod) => mod.GitPatch),
    { ssr: false },
);

function statusLabel(status: string) {
    if (status === "A" || status === "U" || status === "?") return "Created";
    if (status === "D") return "Deleted";
    return "Modified";
}

type GitChanges = { projectPath: string; repo: string | null; files: GitFileParams[]; failed: boolean; attempt: number };
const noFiles: GitFileParams[] = [];

export function ChangesRail({ projectPath }: { projectPath: string }) {
    const review = useSyncExternalStore(subscribeReview, getReviewSnapshot, getReviewSnapshot);
    const edits = review.edits;
    const [status, setStatus] = useState<GitChanges | null>(null);
    const [statusRetry, setStatusRetry] = useState(0);
    const [query, setQuery] = useState("");
    const filterRef = useRef<HTMLInputElement>(null);
    const [openKey, setOpenKey] = useState<string | null>(null);
    const [diff, setDiff] = useState<{ key: string; patch: string | null } | null>(null);
    const [diffRetry, setDiffRetry] = useState(0);
    const [reviewBusy, setReviewBusy] = useState(false);
    const reviewing = useRef(false);

    const changes = status?.projectPath === projectPath ? status : null;
    const repo = changes?.repo ?? null;
    const files = changes?.files ?? noFiles;
    const clearFilter = () => {
        setQuery("");
        filterRef.current?.focus();
    };
    const runReview = async (action: () => void | Promise<void>) => {
        if (reviewing.current) return;
        reviewing.current = true;
        setReviewBusy(true);
        try {
            await action();
        } catch {
            notify.error("Couldn't update the review", "Try again.");
        } finally {
            reviewing.current = false;
            setReviewBusy(false);
        }
    };

    useEffect(() => {
        let cancelled = false;
        let running = false;
        const refresh = async () => {
            if (running) return;
            running = true;
            try {
                const repos = await discoverGitRepos(projectPath);
                if (cancelled) return;
                const repo = pickDefaultRepo(projectPath, repos);
                const files = repo ? await commands.gitStatus(repo) : noFiles;
                if (!cancelled) setStatus({ projectPath, repo, files, failed: false, attempt: statusRetry });
            } catch {
                if (!cancelled) setStatus((current) => ({
                    projectPath,
                    repo: current?.projectPath === projectPath ? current.repo : null,
                    files: current?.projectPath === projectPath ? current.files : noFiles,
                    failed: true,
                    attempt: statusRetry,
                }));
            } finally {
                running = false;
            }
        };
        const onRefresh = () => void refresh();
        onRefresh();
        window.addEventListener("shape-git-refresh", onRefresh);
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") onRefresh();
        }, 2000);
        return () => {
            cancelled = true;
            window.removeEventListener("shape-git-refresh", onRefresh);
            window.clearInterval(timer);
        };
    }, [projectPath, statusRetry]);

    const rows = useMemo(() => {
        const seen = new Set<string>();
        const pathKey = (path: string, root: string) => resolveProjectFilePath(path, root).toLowerCase();
        const editsByPath = new Map(edits.map((edit) => [pathKey(edit.file, projectPath), edit]));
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
            const key = pathKey(path, repo ?? projectPath);
            seen.add(key);
            const edit = editsByPath.get(key);
            const counts = edit ? countChangedLines(edit.original, edit.replacement) : { add: 0, del: 0 };
            return [{ path, file, edit, ...counts, status: statusLabel(file.status), staged: file.staged }];
        });
        for (const edit of edits) {
            const path = edit.file.replace(/\\/g, "/");
            if (path.split("/").includes(".shape")) continue;
            if (seen.has(pathKey(path, projectPath))) continue;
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
        return list;
    }, [files, edits, repo, projectPath]);

    const needle = query.trim().toLowerCase();
    const filteredRows = needle ? rows.filter((row) => row.path.toLowerCase().includes(needle)) : rows;
    const added = filteredRows.reduce((sum, row) => sum + row.add, 0);
    const hasReview = rows.some((row) => row.edit);
    const openPath = rows.find((row) => row.file && `${row.path}:${row.staged}` === openKey)?.path;
    const diffKey = JSON.stringify([projectPath, repo, openKey, diffRetry]);

    useEffect(() => {
        if (!openPath || !repo) return;
        let cancelled = false;
        let running = false;
        const fetchDiff = async () => {
            if (running) return;
            running = true;
            try {
                const patch = await commands.gitFileDiff(repo, openPath);
                if (!cancelled) setDiff({ key: diffKey, patch });
            } catch {
                if (!cancelled) setDiff({ key: diffKey, patch: null });
            } finally {
                running = false;
            }
        };
        const refresh = () => void fetchDiff();
        refresh();
        window.addEventListener("shape-git-refresh", refresh);
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") refresh();
        }, 2000);
        return () => {
            cancelled = true;
            window.removeEventListener("shape-git-refresh", refresh);
            window.clearInterval(timer);
        };
    }, [diffKey, openPath, repo]);

    const statusError = changes?.failed ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
            <span role="status">Couldn't load file changes.</span>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={changes.attempt !== statusRetry}
                onClick={() => setStatusRetry((value) => value + 1)}
            >
                {changes.attempt !== statusRetry ? "Retrying…" : "Try again"}
            </Button>
        </div>
    ) : null;

    if (rows.length === 0) {
        return (
            <div className="grid h-full place-items-center bg-panel p-4 text-sm text-text-muted">
                {statusError ?? <span role="status">{changes ? "No file changes." : "Loading file changes…"}</span>}
            </div>
        );
    }

    return (
        <div className="flex h-full min-h-0 flex-col bg-panel">
            <div className="flex shrink-0 items-center gap-2 px-3 py-2">
                <span className="text-sm text-text-primary">Files</span>
                {added > 0 ? <span className="tabular-nums text-sm text-success">+{added}</span> : null}
                {hasReview && (review.onRejectAll || review.onAcceptAll) ? (
                    <div className="ml-auto flex items-center gap-1">
                        <button
                            type="button"
                            className="rounded-md px-2 py-1 text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:opacity-50"
                            disabled={reviewBusy || !review.onRejectAll}
                            onClick={() => void runReview(() => review.onRejectAll?.())}
                        >
                            Undo
                        </button>
                        <button
                            type="button"
                            className="rounded-md px-2 py-1 text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:opacity-50"
                            disabled={reviewBusy || !review.onAcceptAll}
                            onClick={() => void runReview(() => review.onAcceptAll?.())}
                        >
                            Keep
                        </button>
                    </div>
                ) : null}
            </div>
            <div className="px-3 pb-2">
                <div className="flex h-9 items-center rounded-full border border-border/20 bg-surface-5 px-3 focus-within:border-border-focus">
                    <input
                        ref={filterRef}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key !== "Escape" || !query) return;
                            event.preventDefault();
                            event.stopPropagation();
                            clearFilter();
                        }}
                        placeholder="Filter files"
                        aria-label="Filter files"
                        className="h-8 min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
                    />
                </div>
            </div>
            {statusError ? <div className="px-3 pb-2 text-sm text-text-muted">{statusError}</div> : null}
            {filteredRows.length > 0 ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {filteredRows.map((row) => {
                        const key = `${row.path}:${row.staged}`;
                        const open = openKey === key;
                        const name = row.path.split("/").pop() || row.path;
                        const absolutePath = resolveProjectFilePath(row.path, (row.file && repo) || projectPath);
                        const deleted = row.status === "Deleted";
                        const patch = open && diff?.key === diffKey ? diff.patch : undefined;
                        const editId = row.edit?.id;
                        return (
                            <section key={key}>
                                <ContextMenu>
                                    <ContextMenuTrigger asChild>
                                        <div className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm hover:bg-panel-hover">
                                            <button
                                                type="button"
                                                aria-expanded={open}
                                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                                onClick={() => setOpenKey((current) => (current === key ? null : key))}
                                            >
                                                <Icon
                                                    icon={open ? ChevronDown : ChevronRight}
                                                    className="icon-sm shrink-0 text-text-muted"
                                                />
                                                <FileIcon name={name} className="size-4 shrink-0" />
                                                <span className="min-w-0 truncate text-text-primary">{name}</span>
                                                {row.path !== name ? (
                                                    <span className="min-w-0 truncate text-xs text-text-muted">{row.path}</span>
                                                ) : null}
                                            </button>
                                            {row.add > 0 ? <span className="shrink-0 tabular-nums text-success">+{row.add}</span> : null}
                                            {row.del > 0 ? <span className="shrink-0 tabular-nums text-error">-{row.del}</span> : null}
                                            <span className="shrink-0 text-text-muted">{row.status}</span>
                                            {editId ? (
                                                <>
                                                    <button
                                                        type="button"
                                                        className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:opacity-50"
                                                        disabled={reviewBusy || !review.onReject}
                                                        aria-label={`Undo edits to ${name}`}
                                                        onClick={() => void runReview(() => review.onReject?.(editId))}
                                                    >
                                                        Undo
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:opacity-50"
                                                        disabled={reviewBusy || !review.onAccept}
                                                        aria-label={`Keep edits to ${name}`}
                                                        onClick={() => void runReview(() => review.onAccept?.(editId))}
                                                    >
                                                        Keep
                                                    </button>
                                                </>
                                            ) : null}
                                        </div>
                                    </ContextMenuTrigger>
                                    <ContextMenuContent>
                                        <ContextMenuItem onClick={() => setOpenKey(open ? null : key)}>
                                            {open ? "Collapse Changes" : "Open Changes"}
                                        </ContextMenuItem>
                                        {!deleted ? (
                                            <ContextMenuItem onClick={() => void openProjectFile(absolutePath)}>Open File</ContextMenuItem>
                                        ) : null}
                                        <ContextMenuItem onClick={() => {
                                            void commands.revealPath(deleted ? dirname(absolutePath) : absolutePath)
                                                .catch(() => notify.error("Couldn't reveal file", absolutePath));
                                        }}>
                                            {deleted ? "Reveal Parent Folder" : "Reveal in Explorer"}
                                        </ContextMenuItem>
                                        <ContextMenuItem onClick={() => {
                                            void navigator.clipboard.writeText(absolutePath)
                                                .catch(() => notify.error("Couldn't copy path", absolutePath));
                                        }}>
                                            Copy Path
                                        </ContextMenuItem>
                                    </ContextMenuContent>
                                </ContextMenu>
                                {open ? (
                                    <div className="border-t border-border-subtle">
                                        {patch?.trim() ? (
                                            <GitPatch patch={patch} />
                                        ) : row.edit ? (
                                            <ChangeDiff
                                                path={row.path}
                                                original={row.edit.original}
                                                replacement={row.edit.replacement}
                                            />
                                        ) : patch === null ? (
                                            <div className="flex items-center gap-2 px-3 py-2 text-sm text-text-muted">
                                                Couldn't load diff.
                                                <button
                                                    type="button"
                                                    className="rounded-md px-2 py-1 text-text-primary hover:bg-panel-hover"
                                                    onClick={() => setDiffRetry((value) => value + 1)}
                                                >
                                                    Try again
                                                </button>
                                            </div>
                                        ) : patch !== undefined ? (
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
                <div className="flex flex-wrap items-center gap-x-2 px-4 py-3 text-sm text-text-muted">
                    <span role="status">No files match your filter.</span>
                    <Button type="button" variant="ghost" size="sm" onClick={clearFilter}>Clear filter</Button>
                </div>
            )}
        </div>
    );
}
