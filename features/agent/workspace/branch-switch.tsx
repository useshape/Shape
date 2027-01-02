"use client";

import { Check, GitBranch } from "@coolicons/react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { commands, type GitBranchDetail, useProjectState } from "@/lib/backend";
import { useGitRepos } from "@/lib/git/repos";
import { useGitBranch } from "@/features/agent/workbench/hooks/use-git-branch";
import { useGeneratingChatIds } from "@/features/chat/lib/generating-chats";
import { notify } from "@/features/notifications";
import { switchWorkspaceBranch } from "./switch-branch";

const MAX_VISIBLE = 40;

export const WorkspaceBranchSwitch = memo(function WorkspaceBranchSwitch({
    running = false,
    pendingEdits = false,
}: {
    running?: boolean;
    pendingEdits?: boolean;
}) {
    const { project_path, open_files } = useProjectState();
    const { scmRepoPath, repos, setActiveRepo } = useGitRepos(project_path);
    const branch = useGitBranch(scmRepoPath);
    const generating = useGeneratingChatIds();
    const [branches, setBranches] = useState<GitBranchDetail[] | null>(null);
    const [query, setQuery] = useState("");
    const [menuOpen, setMenuOpen] = useState(false);
    const [switching, setSwitching] = useState(false);
    const blocked = running || generating.size
        ? "Wait for the agent to finish before switching branches."
        : open_files.some((file) => file.is_dirty)
          ? "Save your open files before switching branches."
          : pendingEdits
            ? "Review the pending edits before switching branches."
            : null;

    const readyRepo = useRef<string | null>(null);
    useLayoutEffect(() => {
        readyRepo.current = blocked ? null : scmRepoPath;
        return () => { readyRepo.current = null; };
    }, [blocked, scmRepoPath]);

    useEffect(() => {
        if (!scmRepoPath || !menuOpen || blocked) return;
        let cancelled = false;
        // An empty current branch skips the extra upstream commit count.
        void commands.gitBranchDetails(scmRepoPath, "", true).then((list) => {
            if (!cancelled) setBranches(list);
        }).catch((error) => {
            if (cancelled) return;
            setBranches([]);
            notify.gitError(error);
        });
        return () => { cancelled = true; };
    }, [scmRepoPath, menuOpen, blocked]);

    const matches = useMemo(() => {
        if (!branches) return [];
        const search = query.trim().toLowerCase();
        const local = new Set(branches.filter((item) => !item.isRemote).map((item) => item.name));
        const filtered = branches.filter(({ name, isRemote }) => {
            if (!name.toLowerCase().includes(search)) return false;
            // A remote creates a tracking branch. Don't offer one that already exists.
            return !isRemote || (!local.has(name) && !local.has(name.slice(name.indexOf("/") + 1)));
        });
        const current = filtered.findIndex(({ name }) => name === branch);
        if (current > 0) filtered.unshift(...filtered.splice(current, 1));
        return filtered;
    }, [branches, query, branch]);

    if (!scmRepoPath || !branch) return null;
    const repoName = repos.find((repo) => repo.path === scmRepoPath)?.name;
    const label = repos.length > 1 ? `${repoName} / ${branch}` : branch;
    const switchTo = async (name: string) => {
        if (switching || name === branch) return;
        setSwitching(true);
        try {
            await switchWorkspaceBranch(scmRepoPath, name, () => readyRepo.current === scmRepoPath);
        } catch (err) {
            notify.gitError(err, "Could not switch branches");
        } finally {
            setSwitching(false);
        }
    };

    return (
        <DropdownMenu
            onOpenChange={(open) => {
                setMenuOpen(open);
                setQuery("");
                setBranches(null);
            }}
        >
            <DropdownMenuTrigger asChild disabled={switching}>
                <Button
                    variant="ghost"
                    size="xs"
                    disabled={switching}
                    aria-label={`Switch branch, current branch ${label}`}
                    title={blocked ?? label}
                    className="h-8 min-w-8 max-w-40 px-2 text-sm font-normal text-text-muted hover:bg-transparent hover:text-text-primary"
                >
                    <Icon icon={GitBranch} className="icon-sm shrink-0" />
                    <span className="truncate">{switching ? "Switching…" : branch}</span>
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-64">
                {repos.length > 1 ? (
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            <span className="truncate">{repoName}</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-56">
                            {repos.map((repo) => (
                                <DropdownMenuItem
                                    key={repo.path}
                                    onSelect={() => {
                                        setActiveRepo(repo.path);
                                        window.dispatchEvent(new Event("shape-git-refresh"));
                                    }}
                                >
                                    <span className="flex-1 truncate">{repo.name}</span>
                                    {repo.path === scmRepoPath ? <Icon icon={Check} /> : null}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                ) : null}
                {blocked ? (
                    <DropdownMenuLabel className="text-sm font-normal text-text-muted">{blocked}</DropdownMenuLabel>
                ) : (
                    <>
                        <SearchInput
                            borderless
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key !== "Escape" && e.key !== "ArrowDown") e.stopPropagation();
                            }}
                            placeholder="Search branches"
                            autoFocus
                        />
                        {!matches.length ? (
                            <div role="status" className="px-2 py-3 text-center text-xs text-text-muted">
                                {!branches ? "Loading branches…" : query ? "No matching branches" : "No branches yet"}
                            </div>
                        ) : null}
                        {matches.slice(0, MAX_VISIBLE).map(({ name, isRemote }) => (
                            <DropdownMenuItem key={name} onSelect={() => void switchTo(name)}>
                                <span className="min-w-0 flex-1 truncate">{name}</span>
                                {isRemote ? <span className="text-xs text-text-muted">Track</span> : null}
                                {branch === name ? <Icon icon={Check} className="shrink-0" /> : null}
                            </DropdownMenuItem>
                        ))}
                        {matches.length > MAX_VISIBLE ? (
                            <div className="px-2 py-1.5 text-xs text-text-muted">
                                {matches.length - MAX_VISIBLE} more — type to search
                            </div>
                        ) : null}
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
});
