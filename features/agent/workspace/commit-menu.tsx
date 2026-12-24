"use client";

import { commitSelection } from "@/lib/git/commit-selection";
import { GithubMark } from "@/components/ui/github-mark";
import { Archive20Regular } from "@fluentui/react-icons/headless/svg/archive";
import { ArrowDownload20Regular } from "@fluentui/react-icons/headless/svg/arrow-download";
import { ArrowSync20Regular } from "@fluentui/react-icons/headless/svg/arrow-sync";
import { ArrowUpload20Regular } from "@fluentui/react-icons/headless/svg/arrow-upload";
import { Branch20Regular } from "@fluentui/react-icons/headless/svg/branch";
import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { ChevronDown20Regular } from "@fluentui/react-icons/headless/svg/chevron-down";
import { Copy20Regular } from "@fluentui/react-icons/headless/svg/copy";
import { Delete20Regular } from "@fluentui/react-icons/headless/svg/delete";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { History20Regular } from "@fluentui/react-icons/headless/svg/history";
import { MoreHorizontal20Regular } from "@fluentui/react-icons/headless/svg/more-horizontal";
import { Open20Regular } from "@fluentui/react-icons/headless/svg/open";


import { useRef, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { commands, type GitFileParams } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Icon, type IconGlyph } from "@/components/ui/icon";

import { FileIcon } from "@/components/ui/file-icon";
import { Checkmark } from "@/components/ui/checkmark";
import { countChangedLines } from "@/lib/ui/diff-count";
import { Input } from "@/components/ui/input";
import { notify } from "@/features/notifications";
import { GenerateStarButton, splitGeneratedCommit } from "@/features/git/ui/shared/generate-star";
import { QuickPick, type QuickPickItem } from "@/components/ui/quick-pick";
import {
    AzureDevOpsMark,
    BitbucketMark,
    GitHubMark,
    GitLabMark,
    GitUrlMark,
} from "@/features/chat/ui/shell/brand-marks";
import {
    CLONE_PLACEHOLDER,
    toCloneUrl,
    type CloneKind,
} from "@/features/chat/ui/shell/project-pick";
import { discoverGitRepos, invalidateGitRepoCache, pickDefaultRepo } from "@/lib/git/repos";
import { loginGitHub, useGitHubAuth } from "@/lib/github/store";
import { getShapeAccessToken } from "@/lib/cloud/store";
import { getSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import {
    AlertDialog,
    AlertDialogBody,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";

function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path;
}

function githubHttpsUrl(remote: string): string | null {
    const trimmed = remote.trim().replace(/\.git$/, "");
    const ssh = trimmed.match(/^git@github\.com:(.+)$/i);
    if (ssh) return `https://github.com/${ssh[1]}`;
    const https = trimmed.match(/^https?:\/\/github\.com\/(.+)$/i);
    if (https) return `https://github.com/${https[1]}`;
    return null;
}

function isShapeAgentPath(path: string) {
    return path.replace(/\\/g, "/").split("/").includes(".shape");
}

function parentFolder(path: string) {
    const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts.length > 1 ? parts[parts.length - 2]! : "";
}

async function pickDirectory(title: string): Promise<string | null> {
    const { open: pick } = await import("@tauri-apps/plugin-dialog");
    const selected = await pick({ directory: true, multiple: false, title });
    return typeof selected === "string" ? selected : null;
}

function hostMark(node: ReactNode) {
    return <span className="flex size-4 items-center justify-center">{node}</span>;
}

function menuIcon(icon: IconGlyph) {
    return <Icon icon={icon} className="icon-sm text-text-muted" />;
}

function GitSetupPick({
    open,
    onOpenChange,
    projectPath,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectPath: string;
}) {
    const [step, setStep] = useState<"setup" | "clone">("setup");
    const [cloneKind, setCloneKind] = useState<CloneKind>("git");
    const [query, setQuery] = useState("");

    useEffect(() => {
        if (!open) {
            setStep("setup");
            setQuery("");
        }
    }, [open]);

    const close = () => onOpenChange(false);

    const initialize = async () => {
        if (!projectPath) {
            notify.error("Git", "Open a folder first.");
            return;
        }
        try {
            await commands.gitInit(projectPath);
            invalidateGitRepoCache();
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", "Repository initialized.");
            close();
        } catch (err) {
            notify.gitError(err, "Failed to initialize repository");
        }
    };

    const cloneFromUrl = async (repoUrl: string) => {
        const parent = await pickDirectory("Select folder to clone into");
        if (!parent) return;
        notify.info("Git", "Cloning repository…");
        try {
            const clonedPath = await commands.gitClone(repoUrl, parent);
            invalidateGitRepoCache();
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", "Repository cloned.");
            close();
            window.dispatchEvent(new CustomEvent("shape-open-project", { detail: { path: clonedPath } }));
        } catch (err) {
            notify.error("Git", err instanceof Error ? err.message : String(err));
        }
    };

    const setupItems: QuickPickItem[] = [
        {
            id: "init",
            label: "Initialize repository",
            description: projectPath || "Open a folder first",
            icon: Branch20Regular,
        },
        {
            id: "git",
            label: "Git URL",
            description: "Clone from any git remote",
            iconNode: hostMark(<GitUrlMark />),
        },
        {
            id: "github",
            label: "GitHub repository",
            description: "Clone GitHub owner/repo",
            iconNode: hostMark(<GitHubMark />),
        },
        {
            id: "gitlab",
            label: "GitLab repository",
            description: "Clone group/project",
            iconNode: hostMark(<GitLabMark />),
        },
        {
            id: "bitbucket",
            label: "Bitbucket repository",
            description: "Clone workspace/repo",
            iconNode: hostMark(<BitbucketMark />),
        },
        {
            id: "azure",
            label: "Azure DevOps repository",
            description: "Clone org/project/repo",
            iconNode: hostMark(<AzureDevOpsMark />),
        },
    ];

    if (!open) return null;

    if (step === "clone") {
        return (
            <QuickPick
                open={open}
                onOpenChange={(next) => {
                    if (next) return;
                    setStep("setup");
                    setQuery("");
                }}
                title="Clone repository"
                placeholder={CLONE_PLACEHOLDER[cloneKind]}
                query={query}
                onQueryChange={setQuery}
                items={[]}
                emptyText="Press Enter to clone."
                onSelect={() => undefined}
                onSubmitQuery={(value) => {
                    const url = toCloneUrl(cloneKind, value);
                    if (!url) {
                        notify.error("Git", `Use ${CLONE_PLACEHOLDER[cloneKind]}`);
                        return;
                    }
                    void cloneFromUrl(url);
                }}
            />
        );
    }

    const q = query.trim().toLowerCase();
    return (
        <QuickPick
            open={open}
            onOpenChange={onOpenChange}
            title="Set up Git"
            placeholder="Initialize this folder or clone a repository…"
            query={query}
            onQueryChange={setQuery}
            items={setupItems.filter((item) => {
                if (!q) return true;
                return (
                    item.label.toLowerCase().includes(q) ||
                    (item.description ?? "").toLowerCase().includes(q)
                );
            })}
            onSelect={(item) => {
                if (item.id === "init") {
                    void initialize();
                    return;
                }
                setQuery("");
                setCloneKind(item.id as CloneKind);
                setStep("clone");
            }}
        />
    );
}

function statusLetter(status: string) {
    const code = status.trim().replace("?", "U").charAt(0).toUpperCase();
    return code || "M";
}

function parseDiffFileStats(raw: string): Record<string, { plus: number; minus: number }> {
    const stats: Record<string, { plus: number; minus: number }> = {};
    let current: string | null = null;
    for (const line of raw.split("\n")) {
        const gitHeader = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
        if (gitHeader) {
            current = gitHeader[2].replace(/\\/g, "/");
            if (!stats[current]) stats[current] = { plus: 0, minus: 0 };
            continue;
        }
        if (!current) continue;
        if (line.startsWith("+") && !line.startsWith("+++")) stats[current].plus += 1;
        if (line.startsWith("-") && !line.startsWith("---")) stats[current].minus += 1;
    }
    return stats;
}

export function CommitMenu({
    projectPath,
    edits,
    onAcceptAll,
    onRejectAll,
    onAccept,
    onReject,
    label,
    onComposingChange,
}: {
    projectPath: string;
    edits?: { id: string; file: string; original: string; replacement: string }[];
    onAcceptAll?: () => void;
    onRejectAll?: () => void;
    onAccept?: (id: string) => void;
    onReject?: (id: string) => void;
    label?: string;
    onComposingChange?: (open: boolean) => void;
}) {
    const [repo, setRepo] = useState<string | null>(null);
    const [files, setFiles] = useState<GitFileParams[]>([]);
    const [picked, setPicked] = useState<string[]>([]);
    const [stats, setStats] = useState<Record<string, { plus: number; minus: number }>>({});
    const [busy, setBusy] = useState(false);
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [lastMessage, setLastMessage] = useState("");
    const [hasRemote, setHasRemote] = useState(false);
    const [remoteUrl, setRemoteUrl] = useState("");
    const [ahead, setAhead] = useState(0);
    const [behind, setBehind] = useState(0);
    const [branch, setBranch] = useState("");
    const [publishOpen, setPublishOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [composing, setComposing] = useState(false);
    const [setupOpen, setSetupOpen] = useState(false);
    const github = useGitHubAuth();

    const revision = useRef(0);
    const refresh = useCallback(async () => {
        const currentRevision = ++revision.current;
        try {
            const repos = await discoverGitRepos(projectPath);
            const path = pickDefaultRepo(projectPath, repos);
            if (currentRevision !== revision.current) return;
            setRepo(path);
            if (!path) {
                setFiles([]);
                setStats({});
                setLastMessage("");
                setHasRemote(false);
                setRemoteUrl("");
                setAhead(0);
                setBehind(0);
                setBranch("");
                return;
            }
            const list = (await commands.gitStatus(path)).filter((file) => !isShapeAgentPath(file.path));
            if (currentRevision !== revision.current) return;
            setFiles(list);
            if (menuOpen) {
                try {
                    const raw = await commands.gitDiff(path);
                    if (currentRevision !== revision.current) return;
                    setStats(parseDiffFileStats(raw || ""));
                } catch {
                    if (currentRevision !== revision.current) return;
                    setStats({});
                }
            }
            const [log, sync, remote, current, origin] = await Promise.all([
                commands.gitLog(path, 1).catch(() => []),
                commands.gitSyncStatus(path).catch(() => null),
                commands.gitHasRemote(path).catch(() => false),
                commands.gitCurrentBranch(path).catch(() => ""),
                commands.gitRemoteUrl(path).catch(() => ""),
            ]);
            if (currentRevision !== revision.current) return;
            setLastMessage(log[0]?.message?.split("\n")[0] ?? "");
            setHasRemote(remote);
            setRemoteUrl(origin || "");
            setAhead(sync?.ahead ?? 0);
            setBehind(sync?.behind ?? 0);
            setBranch(current || "");
        } catch {
            if (currentRevision !== revision.current) return;
            setRepo(null);
            setFiles([]);
            setStats({});
            setLastMessage("");
            setHasRemote(false);
            setRemoteUrl("");
            setAhead(0);
            setBehind(0);
            setBranch("");
        }
    }, [projectPath, menuOpen]);

    useEffect(() => {
        void refresh();
        const on = () => void refresh();
        window.addEventListener("shape-git-refresh", on);
        return () => window.removeEventListener("shape-git-refresh", on);
    }, [refresh]);

    const rows = useMemo(() => {
        const norm = (path: string) => path.replace(/\\/g, "/");
        const map = new Map<string, { path: string; plus: number; minus: number; git?: GitFileParams; editId?: string }>();
        for (const file of files) {
            if (isShapeAgentPath(file.path)) continue;
            const key = norm(file.path);
            const row = stats[key];
            map.set(key, {
                path: file.path,
                plus: row?.plus ?? 0,
                minus: row?.minus ?? 0,
                git: file,
            });
        }
        for (const edit of edits ?? []) {
            if (isShapeAgentPath(edit.file)) continue;
            const key = norm(edit.file);
            const diff = countChangedLines(edit.original, edit.replacement);
            const existing = map.get(key);
            if (existing) {
                existing.editId = edit.id;
                if (existing.plus === 0 && existing.minus === 0) {
                    existing.plus = diff.add;
                    existing.minus = diff.del;
                }
            } else {
                map.set(key, { path: edit.file, plus: diff.add, minus: diff.del, editId: edit.id });
            }
        }
        return [...map.values()];
    }, [files, stats, edits]);

    const previous = useRef<{ repo: string | null; paths: Set<string> } | null>(null);
    useEffect(() => {
        const prior = previous.current;
        const paths = rows.map(row => row.path);
        previous.current = { repo, paths: new Set(paths) };
        setPicked(current => {
            const keep = new Set(current);
            return paths.filter(path => !prior || prior.repo !== repo || !prior.paths.has(path) || keep.has(path));
        });
    }, [rows, repo]);
    const selection = useMemo(() => new Set(picked), [picked]);

    const totals = useMemo(() => {
        let plus = 0;
        let minus = 0;
        for (const row of rows) {
            if (!selection.has(row.path)) continue;
            plus += row.plus;
            minus += row.minus;
        }
        return { plus, minus };
    }, [rows, selection]);

    const messageBody = () => {
        const head = title.trim();
        const body = description.trim();
        return body ? `${head}\n\n${body}` : head;
    };

    const commitPaths = async (paths: string[], message: string, amend = false, stagedOnly = false) => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        if (!message.trim()) {
            notify.error("Git", "Enter a commit title");
            return;
        }
        let toStage = paths;
        if (toStage.length === 0 && !amend) return;
        const staged = files.filter((file) => file.staged);
        if (!amend && staged.length === 0) {
            const stageAll = await confirm(
                "Nothing is staged. Stage these changes and commit?",
                {
                    title: "Stage and commit",
                    kind: "warning",
                    okLabel: "Stage and commit",
                    cancelLabel: "Cancel",
                },
            );
            if (!stageAll) return;
        }
        if (amend && staged.length === 0 && paths.length > 0) {
            const stageAll = await confirm(
                "Stage these changes into the amended commit?",
                {
                    title: "Amend commit",
                    kind: "info",
                    okLabel: "Stage and amend",
                    cancelLabel: "Message only",
                },
            );
            if (!stageAll) toStage = [];
        }
        if (amend && hasRemote && ahead === 0) {
            const rewrite = await confirm(
                "The latest commit is already on the remote. Amending rewrites that history.",
                {
                    title: "Amend published commit",
                    kind: "warning",
                    okLabel: "Amend",
                    cancelLabel: "Cancel",
                },
            );
            if (!rewrite) return;
        }
        if (getSettings().git.confirmBeforeCommit) {
            const ok = await confirm(
                amend ? `Amend the last commit?\n\n${message}` : `Create this commit?\n\n${message}`,
                {
                    title: amend ? "Amend commit" : "Create commit",
                    kind: "info",
                    okLabel: amend ? "Amend" : "Commit",
                    cancelLabel: "Cancel",
                },
            );
            if (!ok) return;
        }
        setBusy(true);
        try {
            const live = await commands.gitStatus(repo);
            const pending = commitSelection(toStage, live, stagedOnly);
            for (const path of pending) {
                await commands.gitStage(repo, path);
            }
            if (pending.length) commitSelection(toStage, await commands.gitStatus(repo), true);
            if (amend) await commands.gitCommitAmend(repo, message);
            else await commands.gitCommit(repo, message);
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", amend ? "Commit amended" : "Committed");
            setTitle("");
            setDescription("");
            await refresh();
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    const selectedPaths = rows.map((row) => row.path).filter((path) => selection.has(path));

    const commitAll = () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        void commitPaths(selectedPaths, messageBody());
    };

    const amend = () => {
        if (!lastMessage && !title.trim()) {
            notify.error("Git", "Nothing to amend");
            return;
        }
        const message = title.trim() ? messageBody() : lastMessage;
        void commitPaths(selectedPaths, message, true);
    };

    const push = async () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        const ok = await confirm(
            ahead > 0 ? `Push ${ahead} commit${ahead === 1 ? "" : "s"} to the remote?` : "Push to the remote?",
            {
                title: "Push",
                kind: "info",
                okLabel: "Push",
                cancelLabel: "Cancel",
            },
        );
        if (!ok) return;
        setBusy(true);
        try {
            await commands.gitPush(repo);
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", "Pushed");
            await refresh();
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    const stageAll = async () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        setBusy(true);
        try {
            await commands.gitStageAll(repo);
            window.dispatchEvent(new Event("shape-git-refresh"));
            await refresh();
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    const runGit = async (label: string, task: () => Promise<unknown>) => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        setBusy(true);
        try {
            await task();
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", label);
            await refresh();
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    const discardAll = async () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        if (files.length === 0) return;
        const ok = await confirm("Discard every uncommitted change in this repo?", {
            title: "Discard changes",
            kind: "warning",
            okLabel: "Discard",
            cancelLabel: "Cancel",
        });
        if (!ok) return;
        await runGit("Changes discarded", async () => {
            for (const file of files) await commands.gitDiscardChanges(repo, file.path);
        });
    };

    const createBranch = async () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        const name = window.prompt("New branch name");
        if (!name?.trim()) return;
        await runGit(`Switched to ${name.trim()}`, async () => {
            await commands.gitCreateBranch(repo, name.trim());
            await commands.gitSwitchBranch(repo, name.trim());
        });
    };

    const suggest = async () => {
        if (!repo) {
            setMenuOpen(false);
            setSetupOpen(true);
            return;
        }
        const token = getShapeAccessToken();
        if (!token) {
            notify.error("Git", "Sign in to Shape to write a commit message.");
            return;
        }
        setBusy(true);
        try {
            await commands.gitStageAll(repo);
            const parsed = splitGeneratedCommit(await commands.generateCommitMessage(token, repo));
            if (!parsed) {
                notify.error("Git", "Commit generation did not return a message. Try again.");
                return;
            }
            setTitle(parsed.title);
            setDescription(parsed.description);
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    const githubWeb = githubHttpsUrl(remoteUrl);
    const openGithub = (suffix = "") => {
        if (!githubWeb) return;
        void commands.openUrlExternal(suffix ? `${githubWeb}${suffix}` : githubWeb);
    };

    const githubMenu = (
        <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuItem disabled={busy || !lastMessage} onSelect={amend}>
                {menuIcon(History20Regular)}
                Amend last commit
            </DropdownMenuItem>
            <DropdownMenuItem
                disabled={busy || files.every((file) => !file.staged)}
                onSelect={() => {
                    const staged = files.filter((file) => file.staged).map((file) => file.path);
                    void commitPaths(staged, messageBody(), false, true);
                }}
            >
                {menuIcon(Checkmark20Regular)}
                Commit staged
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void stageAll()}>
                {menuIcon(Checkmark20Regular)}
                Stage all
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy || !repo} onSelect={() => void runGit("Unstaged", () => commands.gitUnstageAll(repo!))}>
                {menuIcon(Dismiss20Regular)}
                Unstage all
            </DropdownMenuItem>
            <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void discardAll()}>
                {menuIcon(Delete20Regular)}
                Discard all changes
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void runGit("Fetched", () => commands.gitFetch(repo!))}>
                {menuIcon(ArrowDownload20Regular)}
                Fetch
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void runGit("Pulled", () => commands.gitPull(repo!))}>
                {menuIcon(ArrowDownload20Regular)}
                Pull{behind > 0 ? ` (${behind})` : ""}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void push()}>
                {menuIcon(ArrowUpload20Regular)}
                Push{ahead > 0 ? ` (${ahead})` : ""}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void runGit("Synced", () => commands.gitSync(repo!))}>
                {menuIcon(ArrowSync20Regular)}
                Sync
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void runGit("Stashed", () => commands.gitStashSave(repo!, title.trim() || "WIP", true))}>
                {menuIcon(Archive20Regular)}
                Stash changes
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy || !repo} onSelect={() => void runGit("Stash applied", () => commands.gitStashPop(repo!, 0))}>
                {menuIcon(Archive20Regular)}
                Pop stash
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy || !repo} onSelect={() => void createBranch()}>
                {menuIcon(Branch20Regular)}
                New branch{branch ? ` from ${branch}` : ""}
            </DropdownMenuItem>
            {githubWeb ? (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => openGithub()}>
                        {menuIcon(Open20Regular)}
                        View repository
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openGithub("/issues")}>
                        {menuIcon(Open20Regular)}
                        Issues
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onSelect={() => {
                            openGithub("/pulls");
                            window.dispatchEvent(new CustomEvent("shape-set-active-tab", { detail: "prs" }));
                        }}
                    >
                        {menuIcon(Open20Regular)}
                        Pull requests
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onSelect={() => {
                            void navigator.clipboard.writeText(remoteUrl).then(
                                () => notify.success("Git", "Remote URL copied."),
                                () => notify.error("Git", "Could not copy the remote URL."),
                            );
                        }}
                    >
                        {menuIcon(Copy20Regular)}
                        Copy remote URL
                    </DropdownMenuItem>
                </>
            ) : null}
            {!hasRemote ? (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={!repo || busy} onSelect={() => setPublishOpen(true)}>
                        {menuIcon(ArrowUpload20Regular)}
                        Publish to GitHub
                    </DropdownMenuItem>
                </>
            ) : null}
        </DropdownMenuContent>
    );

    if (label && composing) {
        return (
            <>
            <div className="flex h-10 min-w-0 w-full flex-1 items-center rounded-full border border-border/20 bg-surface-5 p-1">
                <button
                    type="button"
                    aria-label="Cancel commit"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-white/10 hover:text-text-primary"
                    onClick={() => {
                        setComposing(false);
                        onComposingChange?.(false);
                    }}
                >
                    <Icon icon={Dismiss20Regular} className="icon-sm" />
                </button>
                <div className="relative min-w-0 flex-1">
                    <input
                        value={title}
                        placeholder="Message"
                        disabled={busy}
                        onChange={(event) => setTitle(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                commitAll();
                            }
                            if (event.key === "Escape") {
                                setComposing(false);
                                onComposingChange?.(false);
                            }
                        }}
                        className="h-8 w-full bg-transparent px-2 pr-9 text-sm text-text-primary outline-none placeholder:text-text-muted"
                    />
                    <GenerateStarButton
                        placement="inline"
                        loading={busy}
                        disabled={files.length === 0}
                        onClick={() => void suggest()}
                    />
                </div>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 rounded-full bg-white px-3 text-background"
                    disabled={busy || Boolean(repo && !title.trim())}
                    onClick={() => {
                        if (!repo) {
                            setSetupOpen(true);
                            return;
                        }
                        commitAll();
                    }}
                >
                    Commit
                </Button>
            </div>
            <PublishRepoDialog
                open={publishOpen}
                repo={repo}
                githubUser={github.loggedIn ? github.username : null}
                onClose={() => setPublishOpen(false)}
                onPublished={() => {
                    setPublishOpen(false);
                    void refresh();
                }}
            />
            <GitSetupPick open={setupOpen} onOpenChange={setSetupOpen} projectPath={projectPath} />
            </>
        );
    }

    if (label) {
        return (
            <>
            <div className="ml-2 flex items-center gap-1">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label="GitHub options"
                            className="flex size-8 items-center justify-center rounded-full text-text-muted hover:bg-panel-hover hover:text-text-primary"
                        >
                            <Icon icon={MoreHorizontal20Regular} className="icon-sm text-text-muted" />
                        </button>
                    </DropdownMenuTrigger>
                    {githubMenu}
                </DropdownMenu>
                <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    className="h-9 rounded-full bg-white px-3 text-background"
                    onClick={() => {
                        setComposing(true);
                        onComposingChange?.(true);
                    }}
                >
                    <span>{label}</span>
                </Button>
            </div>
            <PublishRepoDialog
                open={publishOpen}
                repo={repo}
                githubUser={github.loggedIn ? github.username : null}
                onClose={() => setPublishOpen(false)}
                onPublished={() => {
                    setPublishOpen(false);
                    void refresh();
                }}
            />
            <GitSetupPick open={setupOpen} onOpenChange={setSetupOpen} projectPath={projectPath} />
            </>
        );
    }

    return (
        <>
        <DropdownMenu
            open={menuOpen}
            onOpenChange={(next) => {
                if (!next) {
                    setMenuOpen(false);
                    return;
                }
                void (async () => {
                    const repos = await discoverGitRepos(projectPath).catch(() => []);
                    setRepo(pickDefaultRepo(projectPath, repos));
                    setMenuOpen(true);
                })();
            }}
        >
            <DropdownMenuTrigger asChild>
                <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        className="group/changes px-1.5 text-sm font-normal text-text-muted hover:bg-panel-hover hover:text-text-primary"
                    >
                        <span>Changes</span>
                        {totals.plus > 0 ? <span className="tabular-nums text-success">+{totals.plus}</span> : null}
                        {totals.minus > 0 ? <span className="tabular-nums text-error">−{totals.minus}</span> : null}
                        <span
                            className="inline-flex w-0 shrink-0 items-center justify-end overflow-hidden opacity-0 transition-[width,opacity] duration-150 group-hover/changes:ml-1 group-hover/changes:w-4 group-hover/changes:opacity-100 group-data-[state=open]/changes:ml-1 group-data-[state=open]/changes:w-4 group-data-[state=open]/changes:opacity-100"
                        >
                            <Icon icon={ChevronDown20Regular} className="icon-md" />
                        </span>
                    </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[370px]">
                <div
                    className="flex flex-col gap-1.5"
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <div className="relative">
                        <Input
                            value={title}
                            placeholder="Message"
                            className="h-11 border-none bg-transparent px-3 pr-11 focus-visible:ring-0"
                            style={{ paddingLeft: 12, paddingRight: 44 }}
                            disabled={busy}
                            onChange={(event) => setTitle(event.target.value)}
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                                    event.preventDefault();
                                    commitAll();
                                }
                            }}
                        />
                        <GenerateStarButton
                            placement="inline"
                            loading={busy}
                            disabled={files.length === 0}
                            onClick={() => void suggest()}
                        />
                    </div>
                    {description ? (
                        <textarea
                            value={description}
                            disabled={busy}
                            rows={2}
                            onChange={(event) => setDescription(event.target.value)}
                            onKeyDown={(event) => event.stopPropagation()}
                            className="w-full resize-none rounded-lg border border-border-subtle px-2 py-1.5 text-sm text-text-primary outline-none"
                        />
                    ) : null}
                    <div className="flex overflow-hidden px-1.5 pb-1.5">
                        <Button
                            variant="default"
                            size="md"
                            className="flex-1"
                            disabled={busy || Boolean(repo && (selectedPaths.length === 0 || !title.trim()))}
                            onClick={() => {
                                if (!repo) {
                                    setMenuOpen(false);
                                    setSetupOpen(true);
                                    return;
                                }
                                commitAll();
                            }}
                        >
                            Commit
                        </Button>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger
                                aria-label="Commit options"
                                disabled={busy}
                                className="bg-panel-hover ml-2"
                            >
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="min-w-52">
                                <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void stageAll()}>
                                    {menuIcon(Checkmark20Regular)}
                                    Stage all
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={busy} onSelect={() => void runGit("Unstaged", () => commands.gitUnstageAll(repo!))}>
                                    {menuIcon(Dismiss20Regular)}
                                    Unstage all
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void discardAll()}>
                                    {menuIcon(Delete20Regular)}
                                    Discard all changes
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem disabled={files.length === 0 || busy} onSelect={() => void runGit("Stashed", () => commands.gitStashSave(repo!, title.trim() || "WIP", true))}>
                                    {menuIcon(Archive20Regular)}
                                    Stash changes
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={busy} onSelect={() => void runGit("Stash applied", () => commands.gitStashPop(repo!, 0))}>
                                    {menuIcon(Archive20Regular)}
                                    Pop stash
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void runGit("Fetched", () => commands.gitFetch(repo!))}>
                                    {menuIcon(ArrowDownload20Regular)}
                                    Fetch
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={!hasRemote || busy} onSelect={() => void runGit("Pulled", () => commands.gitPull(repo!))}>
                                    {menuIcon(ArrowDownload20Regular)}
                                    Pull{behind > 0 ? ` (${behind})` : ""}
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={busy} onSelect={() => void createBranch()}>
                                    {menuIcon(Branch20Regular)}
                                    New branch{branch ? ` from ${branch}` : ""}
                                </DropdownMenuItem>
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </div>
                </div>
                <div className="flex items-center gap-2 px-2 py-1 text-sm text-text-secondary">
                    <span className="flex-1">Changes</span>
                    {(edits?.length ?? 0) > 0 && onRejectAll && onAcceptAll ? (
                        <span className="flex items-center gap-1">
                            <Button variant="ghost" size="sm" onClick={onRejectAll}>Undo</Button>
                            <Button variant="ghost" size="sm" onClick={onAcceptAll}>Keep</Button>
                        </span>
                    ) : null}
                    {rows.length > 0 ? (
                        <Button variant="ghost" size="xs" disabled={busy}
                            onClick={() => setPicked(selectedPaths.length === rows.length ? [] : rows.map(row => row.path))}>
                            {selectedPaths.length === rows.length ? "Clear" : "Select all"} · {selectedPaths.length}/{rows.length}
                        </Button>
                    ) : null}
                </div>
                <div className="max-h-64 overflow-y-auto p-1.5">
                    {rows.length === 0 ? (
                        <div className="px-2 py-2 text-sm text-text-muted">No changes</div>
                    ) : (
                        rows.map((row) => {
                            const name = fileName(row.path);
                            const folder = parentFolder(row.path);
                            const selected = selection.has(row.path);
                            const letter = row.git ? statusLetter(row.git.status) : "M";
                            return (
                                <div
                                    key={row.path}
                                    title={row.path}
                                    className="mb-1 flex items-center gap-3 bg-sidebar py-1 text-sm last:mb-0"
                                >
                                    <button
                                        type="button"
                                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                        onClick={() => setPicked((current) => (
                                            current.includes(row.path)
                                                ? current.filter((path) => path !== row.path)
                                                : [...current, row.path]
                                        ))}
                                    >
                                        <Checkmark checked={selected} onCheckedChange={() => {
                                            setPicked((current) => (
                                                current.includes(row.path)
                                                    ? current.filter((path) => path !== row.path)
                                                    : [...current, row.path]
                                            ));
                                        }} />
                                        <FileIcon name={name} className="size-4 shrink-0" />
                                        <span
                                            className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-text-primary"
                                            style={{
                                                maskImage: "linear-gradient(to right, #000 80%, transparent)",
                                                WebkitMaskImage: "linear-gradient(to right, #000 80%, transparent)",
                                            }}
                                        >
                                            {name}{row.git?.staged ? " · Staged" : ""}
                                        </span>
                                    </button>
                                    <span className="shrink-0 tabular-nums text-sm">
                                        {row.plus > 0 ? <span className="text-success">+{row.plus}</span> : null}
                                        {row.minus > 0 ? <span className="text-error"> −{row.minus}</span> : null}
                                    </span>
                                    <span
                                        className={cn(
                                            "w-4 shrink-0 text-center text-sm",
                                            letter === "A" && "text-success",
                                            letter === "D" && "text-error",
                                            letter !== "A" && letter !== "D" && "text-warning",
                                        )}
                                    >
                                        {letter}
                                    </span>
                                    {row.editId && onAccept ? (
                                        <button type="button" aria-label="Keep" className="text-text-muted hover:text-success" onClick={() => onAccept(row.editId!)}>
                                            <Icon icon={Checkmark20Regular} className="icon-sm" />
                                        </button>
                                    ) : null}
                                    {row.editId && onReject ? (
                                        <button type="button" aria-label="Undo" className="text-text-muted hover:text-error" onClick={() => onReject(row.editId!)}>
                                            <Icon icon={Dismiss20Regular} className="icon-sm" />
                                        </button>
                                    ) : null}
                                </div>
                            );
                        })
                    )}
                </div>
            </DropdownMenuContent>
        </DropdownMenu>
        <PublishRepoDialog
            open={publishOpen}
            repo={repo}
            githubUser={github.loggedIn ? github.username : null}
            onClose={() => setPublishOpen(false)}
            onPublished={() => {
                setPublishOpen(false);
                void refresh();
            }}
        />
        <GitSetupPick open={setupOpen} onOpenChange={setSetupOpen} projectPath={projectPath} />
        </>
    );
}

function PublishRepoDialog({
    open,
    repo,
    githubUser,
    onClose,
    onPublished,
}: {
    open: boolean;
    repo: string | null;
    githubUser: string | null;
    onClose: () => void;
    onPublished: () => void;
}) {
    const [step, setStep] = useState<"provider" | "repository" | "summary">("provider");
    const [name, setName] = useState("");
    const [busy, setBusy] = useState(false);
    const remoteUrl = githubUser && name.trim()
        ? `https://github.com/${githubUser}/${name.trim()}.git`
        : name.trim();

    useEffect(() => {
        if (!open) {
            setStep("provider");
            setName("");
        }
    }, [open]);

    const publish = async () => {
        if (!repo || !remoteUrl.startsWith("http")) return;
        setBusy(true);
        try {
            await commands.gitAddRemote(repo, "origin", remoteUrl);
            await commands.gitPush(repo);
            window.dispatchEvent(new Event("shape-git-refresh"));
            notify.success("Git", "Repository published");
            onPublished();
        } catch (err) {
            notify.gitError(err);
        } finally {
            setBusy(false);
        }
    };

    return (
        <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <AlertDialogContent sizeClassName="max-w-[520px]">
                <AlertDialogHeader>
                    <AlertDialogTitle>Publish repository</AlertDialogTitle>
                    <AlertDialogDescription>
                        Pick where to host it, then point at a repo to push to. Commits stay local until you publish.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogBody>
                    <div className="grid grid-cols-3 gap-2">
                        {(["provider", "repository", "summary"] as const).map((id, index) => (
                            <div
                                key={id}
                                className={cn(
                                    "rounded-lg border px-2 py-1.5 text-xs",
                                    step === id ? "border-accent bg-surface-2 text-text-primary" : "border-border-subtle text-text-muted",
                                )}
                            >
                                <div>Step {index + 1}</div>
                                <div className="capitalize">{id}</div>
                            </div>
                        ))}
                    </div>
                    {step === "provider" ? (
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                className="flex items-center gap-2 rounded-lg border border-accent px-3 py-2 text-left text-sm text-text-primary"
                                onClick={() => {
                                    if (!githubUser) {
                                        void loginGitHub();
                                        return;
                                    }
                                    setStep("repository");
                                }}
                            >
                                <Icon icon={GithubMark} />
                                <span className="flex-1">GitHub</span>
                                {githubUser ? null : <span className="text-xs text-warning">Setup required</span>}
                            </button>
                            {["Azure DevOps", "Bitbucket", "GitLab"].map((label) => (
                                <div key={label} className="flex items-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm text-text-muted">
                                    <span className="flex-1">{label}</span>
                                    <span className="text-xs text-warning">Setup required</span>
                                </div>
                            ))}
                        </div>
                    ) : null}
                    {step === "repository" ? (
                        <Input
                            value={name}
                            placeholder={githubUser ? "Repository name" : "https://github.com/you/repo.git"}
                            onChange={(event) => setName(event.target.value)}
                        />
                    ) : null}
                    {step === "summary" ? (
                        <p className="text-sm text-text-secondary">
                            Push this folder to <span className="text-text-primary">{remoteUrl}</span>
                        </p>
                    ) : null}
                </AlertDialogBody>
                <AlertDialogFooter>
                    <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
                    {step === "provider" ? null : (
                        <Button variant="secondary" size="sm" onClick={() => setStep(step === "summary" ? "repository" : "provider")}>
                            Back
                        </Button>
                    )}
                    {step === "repository" ? (
                        <Button variant="default" size="sm" disabled={!name.trim()} onClick={() => setStep("summary")}>
                            Next
                        </Button>
                    ) : null}
                    {step === "summary" ? (
                        <Button variant="default" size="sm" disabled={busy || !remoteUrl.startsWith("http")} onClick={() => void publish()}>
                            Publish
                        </Button>
                    ) : null}
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
