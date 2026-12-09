"use client";

import { ArrowLeft20Regular } from "@fluentui/react-icons/headless/svg/arrow-left";
import { ArrowSortDown20Regular } from "@fluentui/react-icons/headless/svg/arrow-sort-down";
import { ArrowSync20Filled } from "@fluentui/react-icons/headless/svg/arrow-sync";
import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { Filter20Regular } from "@fluentui/react-icons/headless/svg/filter";



import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/ui/icon";


import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search";
import { FileIcon } from "@/components/ui/file-icon";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { commands, useProjectState } from "@/lib/backend";
import { loginGitHub, useGitHubAuth } from "@/lib/github/store";
import { GitMarkdown } from "@/features/git/ui/github/markdown";
import { notify } from "@/features/notifications";
import { selectPr, usePrUi } from "./store";
import { notePrFiles, prMarkFrom, setSelectedPrMark } from "./file-marks";

type IssueStateFilter = "open" | "closed" | "all";
type PrSort = "updated" | "created";

type PrLabel = { name: string; color: string };

type PrItem = {
    id: string;
    number: number;
    title: string;
    url?: string;
    status: string;
    draft?: boolean;
    author?: string;
    avatar?: string;
    repo: string;
    updated: string;
    body?: string;
    labels: PrLabel[];
    additions?: number;
    deletions?: number;
    headRef?: string;
    baseRef?: string;
    headSha?: string;
    comments?: number;
    ci?: "success" | "pending" | "failure" | "unknown";
};

type PrFile = {
    filename: string;
    status: string;
    additions: number;
    deletions: number;
};

async function resolveOwnerRepo(projectPath: string | null) {
    if (!projectPath) return null;
    try {
        const remote = await commands.gitRemoteUrl(projectPath);
        if (!remote) return null;
        const m =
            remote.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/i) ||
            remote.match(/[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
        if (!m) return null;
        return { owner: m[1]!, repo: m[2]!.replace(/\.git$/, "") };
    } catch {
        return null;
    }
}

function formatRelative(iso: unknown): string {
    if (typeof iso !== "string" || !iso) return "";
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    const mins = Math.round((Date.now() - t) / 60_000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return `${hrs}h ago`;
    return `${Math.round(hrs / 24)}d ago`;
}

function parseJson(raw: unknown) {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
}

function ciFromStatus(state: string | undefined): PrItem["ci"] {
    if (state === "success") return "success";
    if (state === "pending") return "pending";
    if (state === "failure" || state === "error") return "failure";
    return "unknown";
}

export function PullRequestsPanel({ pane = "full" }: { pane?: "list" | "detail" | "full" }) {
    const { project_path } = useProjectState();
    const auth = useGitHubAuth();
    const prUi = usePrUi();
    const [query, setQuery] = useState("");
    const [state, setState] = useState<IssueStateFilter>("open");
    const [sort, setSort] = useState<PrSort>("updated");
    const [items, setItems] = useState<PrItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [repo, setRepo] = useState<{ owner: string; repo: string } | null>(null);
    const selectedId = pane === "list" ? null : prUi.selectedId;
    const [files, setFiles] = useState<PrFile[]>([]);
    const [filesLoading, setFilesLoading] = useState(false);
    const [checkingOut, setCheckingOut] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const resolved = await resolveOwnerRepo(project_path);
            setRepo(resolved);
            if (!resolved) {
                setItems([]);
                setError("Connect a GitHub remote to load pull requests.");
                return;
            }
            if (!auth.loggedIn) {
                setItems([]);
                setError("Sign in with GitHub to load this data.");
                return;
            }
            const raw = await commands.githubApiGet(
                `/repos/${resolved.owner}/${resolved.repo}/pulls?state=${state}&sort=${sort}&direction=desc&per_page=50`,
            );
            const data = parseJson(raw);
            const list = Array.isArray(data) ? data : [];
            const slug = `${resolved.owner}/${resolved.repo}`;
            const mapped: PrItem[] = list.map((row: Record<string, unknown>) => {
                const user =
                    row.user && typeof row.user === "object"
                        ? (row.user as { login?: string; avatar_url?: string })
                        : undefined;
                const head =
                    row.head && typeof row.head === "object"
                        ? (row.head as { ref?: string; sha?: string })
                        : undefined;
                const base =
                    row.base && typeof row.base === "object"
                        ? (row.base as { ref?: string })
                        : undefined;
                const number = typeof row.number === "number" ? row.number : Number(row.number);
                const labels = Array.isArray(row.labels)
                    ? row.labels
                          .map((l) => {
                              if (!l || typeof l !== "object") return null;
                              const label = l as { name?: string; color?: string };
                              if (!label.name) return null;
                              return { name: label.name, color: label.color || "666666" };
                          })
                          .filter((l): l is PrLabel => Boolean(l))
                    : [];
                return {
                    id: String(row.id ?? row.number),
                    number: Number.isFinite(number) ? number : 0,
                    title: String(row.title ?? `#${row.number}`),
                    url: typeof row.html_url === "string" ? row.html_url : undefined,
                    status: String(row.state ?? ""),
                    draft: Boolean(row.draft),
                    author: user?.login,
                    avatar: user?.avatar_url,
                    repo: slug,
                    updated: formatRelative(row.updated_at ?? row.created_at),
                    body: typeof row.body === "string" ? row.body : undefined,
                    labels,
                    comments: typeof row.comments === "number" ? row.comments : undefined,
                    headRef: head?.ref,
                    baseRef: base?.ref,
                    headSha: head?.sha,
                };
            });
            setItems(mapped);
            const lead = mapped.find((item) => item.status === "open" && !item.draft) ?? mapped[0];
            if (lead) {
                setSelectedPrMark(prMarkFrom({ status: lead.status, draft: lead.draft }));
            }

            const withSha = mapped.filter((p) => p.headSha).slice(0, 20);
            void Promise.all(
                withSha.map(async (pr) => {
                    try {
                        const statusRaw = await commands.githubApiGet(
                            `/repos/${resolved.owner}/${resolved.repo}/commits/${pr.headSha}/status`,
                        );
                        const status = parseJson(statusRaw) as { state?: string };
                        return { id: pr.id, ci: ciFromStatus(status.state) };
                    } catch {
                        return { id: pr.id, ci: "unknown" as const };
                    }
                }),
            ).then((results) => {
                setItems((prev) =>
                    prev.map((item) => {
                        const hit = results.find((r) => r.id === item.id);
                        return hit ? { ...item, ci: hit.ci } : item;
                    }),
                );
            });
        } catch (e) {
            setItems([]);
            setError(e instanceof Error ? e.message : "Could not load pull requests.");
        } finally {
            setLoading(false);
        }
    }, [auth.loggedIn, project_path, sort, state]);

    useEffect(() => {
        void load();
    }, [load]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return items;
        const labelQ = q.startsWith("label:") ? q.slice(6).trim() : null;
        return items.filter((item) => {
            if (labelQ) {
                return item.labels.some((l) => l.name.toLowerCase().includes(labelQ));
            }
            return (
                item.title.toLowerCase().includes(q) ||
                item.author?.toLowerCase().includes(q) ||
                `#${item.number}`.includes(q) ||
                item.labels.some((l) => l.name.toLowerCase().includes(q))
            );
        });
    }, [items, query]);

    const selected = filtered.find((i) => i.id === selectedId) ?? items.find((i) => i.id === selectedId) ?? null;

    useEffect(() => {
        if (!selected || !repo) {
            setFiles([]);
            return;
        }
        let cancelled = false;
        setFilesLoading(true);
        void Promise.all([
            commands.githubApiGet(`/repos/${repo.owner}/${repo.repo}/pulls/${selected.number}`),
            commands.githubApiGet(`/repos/${repo.owner}/${repo.repo}/pulls/${selected.number}/files?per_page=100`),
            commands.githubApiGet(`/repos/${repo.owner}/${repo.repo}/pulls/${selected.number}/reviews?per_page=50`),
        ])
            .then(([detailRaw, filesRaw, reviewsRaw]) => {
                if (cancelled) return;
                const detail = parseJson(detailRaw) as Record<string, unknown>;
                const fileList = Array.isArray(parseJson(filesRaw)) ? (parseJson(filesRaw) as Record<string, unknown>[]) : [];
                const reviewList = Array.isArray(parseJson(reviewsRaw))
                    ? (parseJson(reviewsRaw) as Record<string, unknown>[])
                    : [];
                const mappedFiles = fileList.map((row) => ({
                    filename: String(row.filename ?? ""),
                    status: String(row.status ?? ""),
                    additions: Number(row.additions ?? 0),
                    deletions: Number(row.deletions ?? 0),
                }));
                setFiles(mappedFiles);
                const reviewState = reviewList.some((row) => String(row.state ?? "") === "CHANGES_REQUESTED")
                    ? "CHANGES_REQUESTED"
                    : reviewList.some((row) => String(row.state ?? "") === "APPROVED")
                      ? "APPROVED"
                      : "";
                const mark = prMarkFrom({
                    status: selected.status,
                    draft: selected.draft,
                    merged: Boolean(detail.merged_at),
                    review: reviewState,
                });
                setSelectedPrMark(mark);
                notePrFiles(
                    mappedFiles.map((file) => file.filename),
                    mark,
                );
                setItems((prev) =>
                    prev.map((item) =>
                        item.id === selected.id
                            ? {
                                  ...item,
                                  additions: Number(detail.additions ?? item.additions ?? 0),
                                  deletions: Number(detail.deletions ?? item.deletions ?? 0),
                                  comments: Number(detail.comments ?? item.comments ?? 0),
                                  body: typeof detail.body === "string" ? detail.body : item.body,
                              }
                            : item,
                    ),
                );
            })
            .catch(() => {
                if (!cancelled) {
                    setFiles([]);
                }
            })
            .finally(() => {
                if (!cancelled) setFilesLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [selected?.id, selected?.number, repo?.owner, repo?.repo]);

    const checkout = async () => {
        if (!project_path || !selected?.headRef) {
            notify.error("No branch to check out");
            return;
        }
        setCheckingOut(true);
        try {
            await commands.gitFetch(project_path);
            await commands.gitSwitchBranch(project_path, selected.headRef);
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success(`Checked out ${selected.headRef}`);
        } catch (e) {
            notify.error(e instanceof Error ? e.message : "Could not check out branch");
        } finally {
            setCheckingOut(false);
        }
    };

    if (pane === "detail" && !selected) {
        return (
            <div className="flex h-full min-h-0 items-center justify-center bg-panel px-6">
                <p className="text-center text-sm text-text-muted">
                    Select a pull request to see details
                </p>
            </div>
        );
    }

    if (selected && pane !== "list") {
        const branch = [selected.headRef, selected.baseRef].filter(Boolean).join(" → ");
        return (
            <div className="flex h-full min-h-0 flex-col bg-sidebar">
                <div className="flex shrink-0 items-start gap-2 px-4 pb-3 pt-4">
                    {pane === "full" ? (
                        <button
                            type="button"
                            aria-label="Back to list"
                            onClick={() => selectPr(null)}
                            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary"
                        >
                            <Icon icon={ArrowLeft20Regular} />
                        </button>
                    ) : null}
                    <div className="min-w-0 flex-1">
                        <h2 className="text-base font-medium leading-snug text-text-primary">{selected.title}</h2>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
                            <span>#{selected.number}</span>
                            {selected.author ? <span>{selected.author}</span> : null}
                            {branch ? <span className="truncate">{branch}</span> : null}
                            {selected.updated ? <span>{selected.updated}</span> : null}
                            {typeof selected.comments === "number" ? (
                                <span>{selected.comments} comment{selected.comments === 1 ? "" : "s"}</span>
                            ) : null}
                            {selected.draft ? <span>Draft</span> : null}
                        </p>
                    </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1 px-4 pb-3">
                    <Button
                        variant="secondary"
                        size="xs"
                        disabled={checkingOut || !selected.headRef}
                        onClick={() => void checkout()}
                    >
                        {checkingOut ? "Checking out…" : `Check out${selected.headRef ? ` ${selected.headRef}` : ""}`}
                    </Button>
                    {selected.url ? (
                        <Button variant="ghost" size="xs" onClick={() => void commands.openUrlExternal(selected.url!)}>
                            Open on GitHub
                        </Button>
                    ) : null}
                    {selected.url ? (
                        <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                                void navigator.clipboard.writeText(selected.url!);
                                notify.success("Link copied");
                            }}
                        >
                            Copy link
                        </Button>
                    ) : null}
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
                    {selected.body?.trim() ? (
                        <div className="text-sm text-text-secondary">
                            <GitMarkdown content={selected.body} />
                        </div>
                    ) : (
                        <p className="text-sm text-text-muted">No description</p>
                    )}
                    <div className="mt-6">
                        <p className="pb-2 text-xs text-text-muted">
                            {filesLoading ? "Files" : `${files.length} file${files.length === 1 ? "" : "s"}`}
                        </p>
                        {files.length === 0 && !filesLoading ? (
                            <p className="text-sm text-text-muted">No files in this pull request</p>
                        ) : (
                            <ul className="flex flex-col">
                                {files.map((file) => (
                                    <li key={file.filename} className="flex items-center gap-2 py-1.5 text-sm">
                                        <FileIcon name={file.filename} className="size-4 shrink-0" />
                                        <span className="min-w-0 flex-1 truncate text-text-primary">{file.filename}</span>
                                        <span className="shrink-0 tabular-nums text-xs text-success">+{file.additions}</span>
                                        <span className="shrink-0 tabular-nums text-xs text-error">−{file.deletions}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full min-h-0 flex-col bg-panel">
            <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
                <span className="text-sm font-medium text-text-primary">Pull Requests</span>
            </div>
            <div className="flex shrink-0 items-center gap-1 px-3 pb-3">
                <div className="min-w-0 flex-1">
                    <SearchInput
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search pull requests, or label:bug"
                    />
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label="Sort"
                            className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary"
                        >
                            <Icon icon={ArrowSortDown20Regular} />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-36">
                        <DropdownMenuItem onClick={() => setSort("updated")}>Recently updated</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setSort("created")}>Newest</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label="Filters"
                            className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary"
                        >
                            <Icon icon={Filter20Regular} />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-32">
                        {(["open", "closed", "all"] as const).map((value) => (
                            <DropdownMenuItem key={value} onClick={() => setState(value)}>
                                {state === value ? <Icon icon={Checkmark20Regular} /> : <span className="size-4" />}
                                <span className="capitalize">{value}</span>
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
                <button
                    type="button"
                    aria-label="Refresh"
                    onClick={() => void load()}
                    className="flex size-7 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary"
                >
                    <Icon icon={ArrowSync20Filled} />
                </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
                {loading && items.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-text-muted">Loading…</p>
                ) : error && items.length === 0 ? (
                    <div className="flex flex-col gap-2 px-2 py-3">
                        <p className="text-sm text-text-muted">{error}</p>
                        {!auth.loggedIn ? (
                            <Button variant="secondary" size="sm" className="w-fit" onClick={() => void loginGitHub()}>
                                Sign in with GitHub
                            </Button>
                        ) : null}
                    </div>
                ) : filtered.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-text-muted">No pull requests</p>
                ) : (
                    <>
                        <ul className="flex flex-col">
                            {filtered.map((item) => (
                                <li key={item.id}>
                                    <button
                                        type="button"
                                        onClick={() => selectPr(item.id)}
                                        className="flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left hover:bg-panel-hover"
                                    >
                                        <span className="truncate text-sm text-text-primary">{item.title}</span>
                                        <span className="truncate text-xs text-text-muted">
                                            #{item.number}
                                            {item.author ? ` · ${item.author}` : ""}
                                            {item.updated ? ` · ${item.updated}` : ""}
                                            {item.draft ? " · Draft" : ""}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
        </div>
    );
}

export function ChatPullRequestsView({ onClose }: { onClose: () => void }) {
    return (
        <div className="flex h-full min-h-0 flex-col bg-panel">
            <div className="flex justify-end px-3 pt-2">
                <Button variant="ghost" size="xs" onClick={onClose}>
                    Back to chat
                </Button>
            </div>
            <PullRequestsPanel pane="list" />
        </div>
    );
}
