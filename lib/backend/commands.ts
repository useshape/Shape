import { invoke } from "@tauri-apps/api/core";
import { disabledToolNames } from "@/lib/settings/optional-tools";
import { normalizeWorkspacePath } from "@/lib/workspace/trust";
import { ActivityTotals, BrowserHistoryEntry, BrowserInputEvent, BrowserPickedElement, BrowserTab, BrowserTabsPayload, ChatGenerationState, ChatMessage, CodebaseSearchHit, ContentSearchResult, Conversation, EslintLintResult, FileEntry, FileInfo, FileSearchResult, GitActivityPoint, GitFileParams, GitRepoInfo, GitHubAuthLoginResult, GitHubAuthStatus, GitLogEntry, GitSyncStatus, GitStashEntry, BlameLine, HistoryEntry, IndexStatus, McpServerConfig, McpStatusEntry, McpToolInfo, PackageInfo, OutlineResponse, ProjectState, ProjectStatsSnapshot, ReplaceResult, SearchOptions, TestDiscoveryResult, TestRunSummaryResult, ContentMatch } from "@/lib/backend/types";

type InvokeLogger = (command: string, durationMs: number) => void;

let invokeLogger: InvokeLogger | null = null;
const FILE_CACHE_MAX = 20;
const GIT_CACHE_TTL_MS = 8000;
const fileContentCache = new Map<string, string>();
const gitCache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

export function setInvokeLogger(logger: InvokeLogger | null) {
    invokeLogger = logger;
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    const started = performance.now();
    try {
        return await invoke<T>(command, args);
    } finally {
        const durationMs = performance.now() - started;
        invokeLogger?.(command, durationMs);
    }
}

function rememberFileContent(path: string, content: string) {
    if (fileContentCache.has(path)) {
        fileContentCache.delete(path);
    }
    fileContentCache.set(path, content);
    if (fileContentCache.size > FILE_CACHE_MAX) {
        const oldestKey = fileContentCache.keys().next().value;
        if (oldestKey) fileContentCache.delete(oldestKey);
    }
}

function invalidateGitCacheForPath(path: string) {
    const repo = normalizeWorkspacePath(path);
    for (const command of ["git_status", "git_current_branch", "git_sync_status"]) {
        gitCache.delete(`${command}:${repo}`);
    }
}

async function invokeCachedGit<T>(command: string, path: string) {
    const cacheKey = `${command}:${normalizeWorkspacePath(path)}`;
    const now = Date.now();
    const cached = gitCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
        return cached.value as Promise<T>;
    }
    // Cache the pending read so simultaneous consumers share it and an old
    // completion cannot repopulate an entry invalidated by a branch switch.
    const value = invokeCommand<T>(command, { path });
    gitCache.set(cacheKey, { value, expiresAt: now + GIT_CACHE_TTL_MS });
    try {
        return await value;
    } catch (error) {
        if (gitCache.get(cacheKey)?.value === value) gitCache.delete(cacheKey);
        throw error;
    }
}

export const commands = {
    invalidateFileCache: (path: string) => {
        fileContentCache.delete(path);
    },
    getCachedFileContent: (path: string): string | undefined => fileContentCache.get(path),
    lsDir: (path: string) => invokeCommand<FileEntry[]>("ls_dir", { path }),
    homeDir: () => invokeCommand<string | null>("home_dir"),
    createFile: (path: string) => invokeCommand("create_file", { path }),
    createDir: (path: string) => invokeCommand("create_dir", { path }),
    deletePath: (path: string) => invokeCommand("delete_path", { path }),
    trashPath: (path: string) => invokeCommand("trash_path", { path }),
    renamePath: (oldPath: string, newPath: string) => invokeCommand("rename_path", { oldPath, newPath }),
    copyPath: (oldPath: string, newPath: string) => invokeCommand("copy_path", { oldPath, newPath }),
    revealPath: (path: string) => invokeCommand("reveal_path", { path }),
    openInApp: (app: string, path: string) => invokeCommand("open_in_app", { app, path }),
    setProjectPath: async (path: string | null) => {
        if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
            return;
        }
        const { liveSessionIds, replaceLiveSessionIds, repoSwitchDecision } = await import(
            "@/features/chat/lib/live-sessions"
        );
        const live = liveSessionIds();
        if (repoSwitchDecision(live.length, (message) => window.confirm(message)) === "stay") {
            return;
        }
        if (live.length > 0) {
            await Promise.all(
                live.map((id) =>
                    invokeCommand("stop_chat_message", { conversationId: id }).catch(() => undefined),
                ),
            );
            replaceLiveSessionIds([]);
        }
        return invokeCommand("set_project_path", { path });
    },
    openFile: (path: string, name: string) => invokeCommand("open_file", { path, name }),
    closeFile: (path: string) => invokeCommand("close_file", { path }),
    closeAllFiles: () => invokeCommand("close_all_files"),
    closeOtherFiles: async (path: string) => {
        const state = await commands.getProjectState();
        for (const file of state.open_files) {
            if (file.path !== path) {
                await commands.closeFile(file.path);
            }
        }
    },
    setActiveFile: (path: string) => invokeCommand("set_active_file", { path }),
    pinFile: (path: string, pinned: boolean) => invokeCommand("pin_file", { path, pinned }),
    closeToRight: (path: string) => invokeCommand("close_to_right", { path }),
    closeSaved: () => invokeCommand("close_saved"),
    readFile: async (path: string) => {
        const cached = fileContentCache.get(path);
        if (cached !== undefined) return cached;
        const content = await invokeCommand<string>("read_file", { path });
        rememberFileContent(path, content);
        return content;
    },
    readFileFromDisk: async (path: string) => {
        fileContentCache.delete(path);
        const content = await invokeCommand<string>("read_file", { path });
        rememberFileContent(path, content);
        return content;
    },
    /** Read `path` only when it canonicalizes inside `root`. Skill scans use this. */
    readFileWithin: async (path: string, root: string) => {
        fileContentCache.delete(path);
        return invokeCommand<string>("read_file_within", { path, root });
    },
    /** Reject a skill root whose canonical path leaves `root` (project symlink). */
    ensurePathWithin: (path: string, root: string) =>
        invokeCommand<void>("ensure_path_within", { path, root }),
    primeFileCache: (path: string, content: string) => {
        rememberFileContent(path, content);
    },
    readFileBytes: (path: string) =>
        invokeCommand<number[]>("read_file_bytes", { path }),
    saveFile: async (path: string, content: string) => {
        await invokeCommand<void>("save_file", { path, content });
        rememberFileContent(path, content);
    },
    saveFileBytes: (path: string, bytes: number[]) =>
        invokeCommand<void>("save_file_bytes", { path, bytes }),
    markFileDirty: (path: string, dirty: boolean) => invokeCommand("mark_file_dirty", { path, dirty }),
    reorderFiles: (files: FileInfo[]) => invokeCommand("reorder_files", { files }),
    getRustDeps: (projectPath: string) => invokeCommand<[string, string][]>("get_rust_deps", { projectPath }),
    getProjectState: () => invokeCommand<ProjectState>("get_project_state"),
    openUrlExternal: (url: string) => invokeCommand("open_url_external", { url }),
    pinToTaskbar: () => invokeCommand<void>("pin_to_taskbar"),
    agentBrowseStop: () => invokeCommand<void>("agent_browse_stop"),
    agentBrowsePointer: (kind: "click" | "move", x: number, y: number) =>
        invokeCommand<void>("agent_browse_pointer", { kind, x, y }),
    browserTabs: () => invokeCommand<BrowserTabsPayload>("browser_tabs"),
    browserOpenTab: (url?: string, activate = true) =>
        invokeCommand<BrowserTab>("browser_open_tab", { url: url ?? null, activate }),
    browserCloseTab: (id: string) => invokeCommand<void>("browser_close_tab", { id }),
    browserActivateTab: (id: string) => invokeCommand<void>("browser_activate_tab", { id }),
    browserNavigate: (id: string, url: string) =>
        invokeCommand<void>("browser_navigate", { id, url }),
    browserBack: (id: string) => invokeCommand<void>("browser_back", { id }),
    browserForward: (id: string) => invokeCommand<void>("browser_forward", { id }),
    browserReload: (id: string, hard = false) =>
        invokeCommand<void>("browser_reload", { id, hard }),
    browserInput: (id: string, event: BrowserInputEvent) =>
        invokeCommand<void>("browser_input", { id, event }),
    browserPick: (id: string, x: number, y: number, commit = false) =>
        invokeCommand<BrowserPickedElement | null>("browser_pick", { id, x, y, commit }),
    browserScreenshot: (id: string) => invokeCommand<string>("browser_screenshot", { id }),
    browserClear: (kind: "history" | "cookies" | "cache") =>
        invokeCommand<void>("browser_clear", { kind }),
    browserHistory: (query?: string, limit?: number) =>
        invokeCommand<BrowserHistoryEntry[]>("browser_history", {
            query: query ?? null,
            limit: limit ?? null,
        }),
    browserSurfaceOpen: (url?: string) =>
        invokeCommand<{ id: string; url: string; title: string; canBack: boolean; canForward: boolean }>(
            "browser_surface_open",
            { url: url ?? null },
        ),
    browserSurfaceClose: (id: string) => invokeCommand<void>("browser_surface_close", { id }),
    browserSurfaceActivate: (id: string) => invokeCommand<void>("browser_surface_activate", { id }),
    browserSurfaceNavigate: (id: string, url: string) =>
        invokeCommand<void>("browser_surface_navigate", { id, url }),
    browserSurfaceBack: (id: string) => invokeCommand<void>("browser_surface_back", { id }),
    browserSurfaceForward: (id: string) => invokeCommand<void>("browser_surface_forward", { id }),
    browserSurfaceReload: (id: string, hard = false) =>
        invokeCommand<void>("browser_surface_reload", { id, hard }),
    browserSurfaceBounds: (x: number, y: number, w: number, h: number, shown: boolean) =>
        invokeCommand<void>("browser_surface_bounds", { x, y, w, h, shown }),
    browserSurfaceHide: () => invokeCommand<void>("browser_surface_hide"),
    browserSurfaceDevtools: (url: string) => invokeCommand<string>("browser_surface_devtools", { url }),
    browserSurfaceScheme: (scheme: "system" | "light" | "dark") =>
        invokeCommand<void>("browser_surface_scheme", { scheme }),
    browserSurfacePick: (id: string, on: boolean) =>
        invokeCommand<void>("browser_surface_pick", { id, on }),
    showDesktopNotification: (title: string, body: string) =>
        invokeCommand<void>("show_desktop_notification", { title, body }),
    newWindow: () => invokeCommand("spawn_new_window"),
    isFreshWindow: () => invokeCommand<boolean>("is_fresh_window"),
    handleShortcut: (shortcut: string) => invokeCommand("handle_shortcut", { shortcut }),
    gitStatus: (path: string, fresh = false) => fresh
        ? invokeCommand<GitFileParams[]>("git_status", { path })
        : invokeCachedGit<GitFileParams[]>("git_status", path),
    gitDiscoverRepos: (workspaceRoot: string) =>
        invokeCommand<GitRepoInfo[]>("git_discover_repos", { workspaceRoot }),
    gitResolveRepoForFile: (workspaceRoot: string, filePath: string) =>
        invokeCommand<string | null>("git_resolve_repo_for_file", { workspaceRoot, filePath }),
    gitStage: async (repoPath: string, filePath: string) => {
        const result = await invokeCommand("git_stage", { repoPath, filePath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitStageAll: async (repoPath: string) => {
        const result = await invokeCommand("git_stage_all", { repoPath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitUnstage: async (repoPath: string, filePath: string) => {
        const result = await invokeCommand("git_unstage", { repoPath, filePath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitUnstageAll: async (repoPath: string) => {
        const result = await invokeCommand("git_unstage_all", { repoPath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDiscardChanges: async (repoPath: string, filePath: string) => {
        const result = await invokeCommand("git_discard_changes", { repoPath, filePath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitListHunks: (repoPath: string, filePath: string, staged: boolean) =>
        invokeCommand<import("./types").GitHunkList>("git_list_hunks", { repoPath, filePath, staged }),
    gitStageHunk: async (
        repoPath: string,
        filePath: string,
        hunkIndex: number,
        lineIndices?: number[] | null,
    ) => {
        const result = await invokeCommand("git_stage_hunk", {
            repoPath,
            filePath,
            hunkIndex,
            lineIndices: lineIndices ?? null,
        });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitUnstageHunk: async (
        repoPath: string,
        filePath: string,
        hunkIndex: number,
        lineIndices?: number[] | null,
    ) => {
        const result = await invokeCommand("git_unstage_hunk", {
            repoPath,
            filePath,
            hunkIndex,
            lineIndices: lineIndices ?? null,
        });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitRestoreHunk: async (
        repoPath: string,
        filePath: string,
        hunkIndex: number,
        lineIndices?: number[] | null,
    ) => {
        const result = await invokeCommand("git_restore_hunk", {
            repoPath,
            filePath,
            hunkIndex,
            lineIndices: lineIndices ?? null,
        });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    setGitCommitAttribution: (enabled: boolean) =>
        invokeCommand<void>("set_git_commit_attribution", { enabled }),
    gitCommit: async (repoPath: string, message: string) => {
        const result = await invokeCommand("git_commit", { repoPath, message });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitCommitAmend: async (repoPath: string, message: string) => {
        const result = await invokeCommand("git_commit_amend", { repoPath, message });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDiff: (repoPath: string) => invokeCommand<string>("git_diff", { repoPath }),
    gitFileDiff: (repoPath: string, filePath: string) => invokeCommand<string>("git_file_diff", { repoPath, filePath }),
    gitBranches: (path: string) => invokeCommand<string[]>("git_branches", { path }),
    gitInit: async (path: string) => {
        const result = await invokeCommand("git_init", { path });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitBranchDetails: (path: string, currentBranch: string, allRefs = false) =>
        invokeCommand<import("./types").GitBranchDetail[]>("git_branch_details", {
            path,
            currentBranch,
            allRefs,
        }),
    gitBranchGraph: (path: string, allRefs = true) =>
        invokeCommand<import("./types").GitBranchGraph>("git_branch_graph", { path, allRefs }),
    gitSetUpstream: async (repoPath: string, branch: string, upstream: string) => {
        const result = await invokeCommand("git_set_upstream", { repoPath, branch, upstream });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDiffBranches: (repoPath: string, base: string, compare: string) =>
        invokeCommand<string>("git_diff_branches", { repoPath, base, compare }),
    gitRemoteBranches: (path: string) => invokeCommand<string[]>("git_remote_branches", { path }),
    gitRenameBranch: async (repoPath: string, oldName: string, newName: string) => {
        const result = await invokeCommand("git_rename_branch", { repoPath, oldName, newName });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitCreateBranch: async (repoPath: string, branchName: string) => {
        const result = await invokeCommand("git_create_branch", { repoPath, branchName });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDeleteBranch: async (repoPath: string, branchName: string) => {
        const result = await invokeCommand("git_delete_branch", { repoPath, branchName });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitSwitchBranch: async (repoPath: string, branchName: string) => {
        const result = await invokeCommand("git_switch_branch", { repoPath, branchName });
        invalidateGitCacheForPath(repoPath);
        const prefix = normalizeWorkspacePath(repoPath) + "/";
        for (const path of fileContentCache.keys()) {
            if (normalizeWorkspacePath(path).startsWith(prefix)) fileContentCache.delete(path);
        }
        window.dispatchEvent(new CustomEvent("shape-branch-changed", { detail: { prefix } }));
        return result;
    },
    gitCurrentBranch: (path: string) =>
        invokeCachedGit<string>("git_current_branch", path),
    gitLog: (path: string, limit = 50) =>
        invokeCommand<GitLogEntry[]>("git_log", { path, limit }),
    gitLogStreamStart: (path: string, callerId: string, allRefs = false) =>
        invokeCommand<void>("git_log_stream_start", { path, callerId, allRefs }),
    gitLogStreamNext: (callerId: string, limit: number = 200) =>
        invokeCommand<GitLogEntry[]>("git_log_stream_next", { callerId, limit }),
    gitLogStreamStop: (callerId: string) =>
        invokeCommand<void>("git_log_stream_stop", { callerId }),
    gitActivityTimeline: (
        path: string,
        opts?: { allRefs?: boolean; rev?: string | null; author?: string | null },
    ) =>
        invokeCommand<GitActivityPoint[]>("git_activity_timeline", {
            path,
            allRefs: opts?.allRefs ?? true,
            rev: opts?.rev ?? null,
            author: opts?.author ?? null,
        }),
    gitSyncStatus: (path: string) =>
        invokeCachedGit<GitSyncStatus>("git_sync_status", path),
    gitSync: async (path: string) => {
        const result = await invokeCommand("git_sync", { path });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitPull: async (path: string) => {
        const result = await invokeCommand("git_pull", { path });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitPush: async (path: string) => {
        const result = await invokeCommand("git_push", { path });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitFetch: async (path: string) => {
        const result = await invokeCommand("git_fetch", { path });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitListTags: (repoPath: string) =>
        invokeCommand<{ name: string; hash: string; date: string; message: string }[]>(
            "git_list_tags",
            { repoPath },
        ),
    gitReset: async (repoPath: string, hash: string, mode: "soft" | "mixed" | "hard") => {
        const result = await invokeCommand("git_reset", { repoPath, hash, mode });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitCreateTag: async (repoPath: string, name: string, hash: string, message?: string | null) => {
        const result = await invokeCommand("git_create_tag", {
            repoPath,
            name,
            hash,
            message: message ?? null,
        });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDeleteTag: async (repoPath: string, name: string) => {
        const result = await invokeCommand("git_delete_tag", { repoPath, name });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitDiffNameStatus: (repoPath: string, base: string, compare: string) =>
        invokeCommand<GitFileParams[]>("git_diff_name_status", { repoPath, base, compare }),
    gitGetFileAtRef: (repoPath: string, rev: string, filePath: string) =>
        invokeCommand<string>("git_get_file_at_ref", { repoPath, rev, filePath }),
    gitMergeAbort: async (repoPath: string) => {
        const result = await invokeCommand("git_merge_abort", { repoPath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitRebaseAbort: async (repoPath: string) => {
        const result = await invokeCommand("git_rebase_abort", { repoPath });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitInProgress: (repoPath: string) =>
        invokeCommand<{ merge: boolean; rebase: boolean }>("git_in_progress", { repoPath }),
    gitHasRemote: (path: string) => invokeCommand<boolean>("git_has_remote", { path }),
    gitRemoteUrl: (path: string) => invokeCommand<string>("git_remote_url", { path }),
    gitListRemotes: (path: string) => invokeCommand<{ name: string; url: string }[]>("git_list_remotes", { path }),
    gitAddRemote: async (path: string, name: string, url: string) => {
        const result = await invokeCommand("git_add_remote", { path, name, url });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitRemoveRemote: async (path: string, name: string) => {
        const result = await invokeCommand("git_remove_remote", { path, name });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitSetRemoteUrl: async (path: string, name: string, url: string) => {
        const result = await invokeCommand("git_set_remote_url", { path, name, url });
        invalidateGitCacheForPath(path);
        return result;
    },
    gitCommitFiles: (repoPath: string, hash: string) =>
        invokeCommand<GitFileParams[]>("git_commit_files", { repoPath, hash }),
    gitGetItemContent: (repoPath: string, filePath: string, staged: boolean) =>
        invokeCommand<string>("git_get_item_content", { repoPath, filePath, staged }),
    gitGetCommitFileContent: (repoPath: string, filePath: string, hash: string) =>
        invokeCommand<[string, string]>("git_get_commit_file_content", { repoPath, filePath, hash }),
    gitOpenDiff: (path: string, name: string, staged: boolean) =>
        invokeCommand<void>("git_open_diff", { path, name, staged }),
    gitOpenCommitDiff: (path: string, name: string, hash: string) =>
        invokeCommand<void>("git_open_commit_diff", { path, name, hash }),
    gitCherryPick: async (repoPath: string, hash: string) => {
        const result = await invokeCommand("git_cherry_pick", { repoPath, hash });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitRevertCommit: async (repoPath: string, hash: string) => {
        const result = await invokeCommand("git_revert_commit", { repoPath, hash });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitCreateBranchFromCommit: async (repoPath: string, branchName: string, hash: string) => {
        const result = await invokeCommand("git_create_branch_from_commit", { repoPath, branchName, hash });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitCheckoutCommit: async (repoPath: string, hash: string) => {
        const result = await invokeCommand("git_checkout_commit", { repoPath, hash });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitBlameFile: (repoPath: string, filePath: string) =>
        invokeCommand<BlameLine[]>("git_blame_file", { repoPath, filePath }),
    gitStashList: (repoPath: string) =>
        invokeCommand<GitStashEntry[]>("git_stash_list", { repoPath }),
    gitStashSave: async (repoPath: string, message: string, includeUntracked: boolean) => {
        const result = await invokeCommand("git_stash_save", { repoPath, message, includeUntracked });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitStashApply: async (repoPath: string, index: number) => {
        const result = await invokeCommand("git_stash_apply", { repoPath, index });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitStashPop: async (repoPath: string, index: number) => {
        const result = await invokeCommand("git_stash_pop", { repoPath, index });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitStashDrop: async (repoPath: string, index: number) => {
        const result = await invokeCommand("git_stash_drop", { repoPath, index });
        invalidateGitCacheForPath(repoPath);
        return result;
    },
    gitStashShow: (repoPath: string, index: number) =>
        invokeCommand<string>("git_stash_show", { repoPath, index }),
    getPackageInfo: (projectPath: string, packageManager?: string | null) =>
        invokeCommand<PackageInfo>("get_package_info", { projectPath, packageManager: packageManager ?? null }),
    npmInstall: (projectPath: string, packageName: string, dev: boolean, packageManager?: string | null) =>
        invokeCommand("npm_install", { projectPath, packageName, dev, packageManager: packageManager ?? null }),
    npmUninstall: (projectPath: string, packageName: string, packageManager?: string | null) =>
        invokeCommand("npm_uninstall", { projectPath, packageName, packageManager: packageManager ?? null }),
    npmUpdate: (projectPath: string, packageName?: string, packageManager?: string | null) =>
        invokeCommand("npm_update", { projectPath, packageName: packageName ?? null, packageManager: packageManager ?? null }),
    runInstallAll: (projectPath: string, packageManager?: string | null) =>
        invokeCommand("run_install_all", { projectPath, packageManager: packageManager ?? null }),
    getOutline: (filePath: string, content: string, extension: string, version: number) =>
        invokeCommand<OutlineResponse>("get_outline", { filePath, content, extension, version }),
    searchProjectFiles: (query: string, limit?: number) =>
        invokeCommand<FileSearchResult[]>("search_project_files", { query, limit }),
    searchContent: (query: string, options: SearchOptions) =>
        invokeCommand<ContentSearchResult[]>("search_content", { query, options }),
    replaceContent: (
        query: string,
        replacement: string,
        options: SearchOptions,
        singleMatch?: ContentMatch | null,
        singleFilePath?: string | null,
    ) =>
        invokeCommand<ReplaceResult>("replace_content", {
            query,
            replacement,
            options,
            singleMatch: singleMatch ?? null,
            singleFilePath: singleFilePath ?? null,
        }),
    // Chat
    sendChatMessage: (
        message: string,
        model?: string,
        mode?: string,
        customRules?: string,
        accessToken?: string,
        designOptions?: {
            visualPreviews: boolean;
            multipleConcepts: boolean;
            hideCodeUntilChosen: boolean;
            useProjectTokens: boolean;
            responsiveFrames: boolean;
            accessibilityPass: boolean;
        },
        reviewAdversarialEnabled?: boolean,
        executionPolicy?: {
            autoRunMode?: string;
            requireEditApproval?: boolean;
            protectDestructiveGit?: boolean;
            pluginApprovalDefault?: string;
            pluginApprovals?: Record<string, string>;
            pluginDisabledActions?: Record<string, string[]>;
            pluginAutoAllow?: string[];
            computerUse?: boolean;
            shellAutomation?: boolean;
            browseEnabled?: boolean;
            webSearchEnabled?: boolean;
            reverseEnabled?: boolean;
            networkCommands?: string;
            commandTimeoutSec?: number;
            allowCapabilityUpgrade?: boolean;
            maxContextLines?: number;
            disabledTools?: string[];
            confirmDoneEnabled?: boolean;
            responseDetail?: "concise" | "balanced" | "detailed";
            swarmMode?: boolean;
            megaCook?: boolean;
        },
        reasoningEffort?: string,
        serviceTier?: string | null,
        displayMessage?: string | null,
        models?: string[],
        conversationKind?: "chat" | "multiwork",
        /** Models subagents may use (user settings). Never inherit the parent chat model. */
        subagentModels?: string[],
        subagentDefaultModel?: string,
        workspaceMode?: string,
        workerName?: string | null,
        workerJob?: string | null,
        selectedMediaId?: string | null,
        goldfishEnabled?: boolean,
        goldfishModel?: string | null,
        promptOptimize?: boolean,
        conversationId?: string | null,
        contextWindow?: string,
    ) =>
        invokeCommand<string>("send_chat_message", {
            message,
            model,
            mode,
            customRules: customRules ?? null,
            accessToken: accessToken ?? null,
            designOptions: designOptions ?? null,
            reviewAdversarialEnabled: reviewAdversarialEnabled ?? null,
            autoRunMode: executionPolicy?.autoRunMode ?? null,
            requireEditApproval: executionPolicy?.requireEditApproval ?? null,
            protectDestructiveGit: executionPolicy?.protectDestructiveGit ?? null,
            pluginApprovalDefault: executionPolicy?.pluginApprovalDefault ?? null,
            pluginApprovals: executionPolicy?.pluginApprovals ?? null,
            pluginDisabledActions: executionPolicy?.pluginDisabledActions ?? null,
            pluginAutoAllow: executionPolicy?.pluginAutoAllow ?? null,
            computerUse: executionPolicy?.computerUse ?? null,
            shellAutomation: executionPolicy?.shellAutomation ?? null,
            browseEnabled: executionPolicy?.browseEnabled ?? null,
            webSearchEnabled: executionPolicy?.webSearchEnabled ?? null,
            reverseEnabled: executionPolicy?.reverseEnabled ?? null,
            networkCommands: executionPolicy?.networkCommands ?? null,
            commandTimeoutSec: executionPolicy?.commandTimeoutSec ?? null,
            allowCapabilityUpgrade: executionPolicy?.allowCapabilityUpgrade ?? null,
            maxContextLines: executionPolicy?.maxContextLines ?? null,
            disabledTools: executionPolicy?.disabledTools
                ? disabledToolNames(executionPolicy.disabledTools)
                : null,
            confirmDoneEnabled: executionPolicy?.confirmDoneEnabled ?? null,
            responseDetail: executionPolicy?.responseDetail ?? null,
            swarmMode: executionPolicy?.swarmMode ?? null,
            megaCook: executionPolicy?.megaCook ?? null,
            reasoningEffort: reasoningEffort ?? null,
            serviceTier: serviceTier ?? null,
            displayMessage: displayMessage ?? null,
            models: models ?? null,
            conversationKind: conversationKind ?? null,
            subagentModels: subagentModels ?? null,
            subagentDefaultModel: subagentDefaultModel ?? null,
            workspaceMode: workspaceMode ?? null,
            workerName: workerName ?? null,
            workerJob: workerJob ?? null,
            selectedMediaId: selectedMediaId ?? null,
            goldfishEnabled: goldfishEnabled ?? null,
            goldfishModel: goldfishModel ?? null,
            promptOptimize: promptOptimize ?? null,
            conversationId: conversationId ?? null,
            contextWindow: contextWindow ?? null,
        }),
    captureHtmlPreview: (options: {
        html: string;
        width: number;
        height: number;
        projectPath?: string;
        useProjectTokens?: boolean;
    }) =>
        invokeCommand<{
            pngPath: string;
            width: number;
            height: number;
            renderMs: number;
        }>("capture_html_preview", {
            html: options.html,
            width: options.width,
            height: options.height,
            projectPath: options.projectPath ?? null,
            useProjectTokens: options.useProjectTokens ?? true,
        }),
    capturePagePreview: (url: string, width?: number, height?: number) =>
        invokeCommand<{
            pngPath: string;
            width: number;
            height: number;
            renderMs: number;
        }>("capture_page_preview", {
            url,
            width: width ?? null,
            height: height ?? null,
        }),
    rememberPreviewUrl: (url: string) =>
        invokeCommand<void>("remember_preview_url_cmd", { url }),
    messageThread: (id: string, text: string, projectPath?: string | null) =>
        invokeCommand<string>("message_thread", {
            id,
            text,
            projectPath: projectPath ?? null,
            accessToken:
                typeof window === "undefined" ? null : window.localStorage.getItem("shape-auth-token"),
        }),
    resolveAccessRequest: (id: string, granted: boolean) =>
        invokeCommand<void>("resolve_access_request", { id, granted }),
    updateTurnPolicy: (policy: {
        autoRunMode?: string;
        requireEditApproval?: boolean;
        protectDestructiveGit?: boolean;
        computerUse?: boolean;
        shellAutomation?: boolean;
        browseEnabled?: boolean;
        webSearchEnabled?: boolean;
        reverseEnabled?: boolean;
        networkCommands?: string;
        commandTimeoutSec?: number;
        allowCapabilityUpgrade?: boolean;
        maxContextLines?: number;
        resumeExistingTurn?: boolean;
        disabledTools?: string[];
        confirmDoneEnabled?: boolean;
        responseDetail?: "concise" | "balanced" | "detailed";
        swarmMode?: boolean;
        megaCook?: boolean;
    }) =>
        invokeCommand<void>("update_turn_policy", {
            autoRunMode: policy.autoRunMode ?? null,
            requireEditApproval: policy.requireEditApproval ?? null,
            protectDestructiveGit: policy.protectDestructiveGit ?? null,
            computerUse: policy.computerUse ?? null,
            shellAutomation: policy.shellAutomation ?? null,
            browseEnabled: policy.browseEnabled ?? null,
            webSearchEnabled: policy.webSearchEnabled ?? null,
            reverseEnabled: policy.reverseEnabled ?? null,
            networkCommands: policy.networkCommands ?? null,
            commandTimeoutSec: policy.commandTimeoutSec ?? null,
            allowCapabilityUpgrade: policy.allowCapabilityUpgrade ?? null,
            maxContextLines: policy.maxContextLines ?? null,
            resumeExistingTurn: policy.resumeExistingTurn ?? null,
            swarmMode: policy.swarmMode ?? null,
            megaCook: policy.megaCook ?? null,
            disabledTools: policy.disabledTools ? disabledToolNames(policy.disabledTools) : null,
            confirmDoneEnabled: policy.confirmDoneEnabled ?? null,
            responseDetail: policy.responseDetail ?? null,
        }),
    setOpenAtLogin: (enabled: boolean) => invokeCommand<boolean>("set_open_at_login", { enabled }),
    cleanupDesignSandbox: (sessionId?: string) =>
        invokeCommand<void>("cleanup_design_sandbox", {
            sessionId: sessionId ?? null,
        }),
    startDesignProxy: (targetUrl: string, bridgeScript: string) =>
        invokeCommand<{ port: number; src: string }>("start_design_proxy", { targetUrl, bridgeScript }),
    stopDesignProxy: () => invokeCommand<void>("stop_design_proxy"),
    probePreviewUrl: (url: string) => invokeCommand<boolean>("probe_preview_url", { url }),
    registerDesignBridge: (script: string) =>
        invokeCommand<void>("register_design_bridge", { script }),
    designModeLog: (level: string, message: string) =>
        invokeCommand<void>("design_mode_log", { level, message }),
    inspectDesignProject: (projectPath: string) =>
        invokeCommand<{
            framework: "react-vite" | "next" | "astro" | "remix" | "unsupported";
            projectRoot: string;
            supported: boolean;
        }>("inspect_design_project", { projectPath }),
    listDesignAssets: (projectPath: string) =>
        invokeCommand<Array<{
            path: string;
            name: string;
            bytes: number;
            kind: "image" | "font" | "video" | "vector" | "style" | "component" | "code";
        }>>("list_design_assets", { projectPath }),
    resolveDesignElement: (
        projectPath: string,
        query: {
            tag: string;
            id?: string | null;
            classes?: string[];
            text?: string | null;
            routeSource?: string | null;
            sourceFile?: string | null;
            sourceLine?: number | null;
            sourceColumn?: number | null;
        },
    ) =>
        invokeCommand<Array<{
            file: string;
            tag: string;
            openingStart: number;
            openingEnd: number;
            nodeStart: number;
            nodeEnd: number;
            line: number;
            confidence: number;
        }>>("resolve_design_element", { projectPath, query }),
    applyDesignSourcePatch: (patch: {
        projectPath: string;
        target: {
            file: string;
            tag: string;
            openingStart: number;
            openingEnd: number;
            nodeStart: number;
            nodeEnd: number;
            line: number;
            confidence: number;
        };
        styles?: Record<string, string>;
        text?: string | null;
        attributes?: Record<string, string>;
        operation?: "delete" | "duplicate" | null;
        content?: string | null;
    }) =>
        invokeCommand<{ file: string; changed: boolean; line: number }>(
            "apply_design_source_patch",
            { patch },
        ),
    undoDesignSourcePatch: () =>
        invokeCommand<{ changed: boolean; file: string | null; content: string | null }>(
            "undo_design_source_patch",
        ),
    redoDesignSourcePatch: () =>
        invokeCommand<{ changed: boolean; file: string | null; content: string | null }>(
            "redo_design_source_patch",
        ),
    stopChatHelpers: (conversationId: string) => invokeCommand<number>("stop_chat_helpers", { conversationId }),
    stopChatMessage: (conversationId?: string | null) =>
        invokeCommand<void>("stop_chat_message", { conversationId: conversationId ?? null }),
    steerLiveTurn: (message: string, conversationId?: string | null) =>
        invokeCommand<void>("steer_live_turn", {
            message,
            conversationId: conversationId ?? null,
        }),
    storeAudioAttachment: (dataUrl: string, name: string) =>
        invokeCommand<string>("store_audio_attachment", { dataUrl, name }),
    storeFileAttachment: (dataUrl: string, name: string) =>
        invokeCommand<{ id: string; path: string }>("store_file_attachment", { dataUrl, name }),
    readMedia: (id: string) =>
        invokeCommand<{
            bytes: number[];
            mime?: string;
            name?: string;
            prompt?: string | null;
            kind?: string;
            path?: string;
        }>("read_media", { id }),
    flushChatHistory: () => invokeCommand<void>("flush_chat_history"),
    getChatHistory: (limit?: number) =>
        invokeCommand<ChatMessage[]>("get_chat_history", limit == null ? {} : { limit }),
    getChatGenerationState: () =>
        invokeCommand<ChatGenerationState>("get_chat_generation_state"),
    getChatTitle: () => invokeCommand<string>("get_chat_title"),
    getCurrentConversationId: () => invokeCommand<string | null>("get_current_conversation_id"),
    getConversations: (projectPath?: string, all?: boolean) =>
        invokeCommand<Conversation[]>("get_conversations", {
            projectPath: projectPath ?? null,
            all: all ?? null,
        }),
    getConversation: (id: string, projectPath?: string | null) =>
        invokeCommand<Conversation>("get_conversation", { id, projectPath: projectPath ?? null }),
    clearChatHistory: () => invokeCommand<void>("clear_chat_history"),
    clearShapeLocalData: () => invokeCommand<string[]>("clear_shape_local_data"),
    newChat: (storePath?: string | null) =>
        invokeCommand<void>("new_chat", { storePath: storePath ?? null }),
    parkChat: (storePath?: string | null) =>
        invokeCommand<void>("park_chat", { storePath: storePath ?? null }),
    focusConversation: (id: string, projectPath?: string | null) =>
        invokeCommand<void>("focus_conversation", { id, projectPath: projectPath ?? null }),
    setChatIncognito: (enabled: boolean) =>
        invokeCommand<void>("set_chat_incognito", { enabled }),
    getChatIncognito: () => invokeCommand<boolean>("get_chat_incognito"),
    loadConversation: (id: string, projectPath?: string | null) =>
        invokeCommand<void>("load_conversation", { id, projectPath: projectPath ?? null }),
    deleteConversation: (id: string) => invokeCommand<void>("delete_conversation", { id }),
    setConversationArchived: (id: string, archived: boolean) =>
        invokeCommand<void>("set_conversation_archived", { id, archived }),
    renameConversation: (id: string, title: string) =>
        invokeCommand<void>("rename_conversation", { id, title }),
    applyFileEdit: (path: string, original: string, replacement: string) =>
        invokeCommand<void>("apply_file_edit", { path, original, replacement }),
    generateCommitMessage: (accessToken?: string, repoPath?: string | null) =>
        invokeCommand<string>("generate_commit_message", {
            accessToken: accessToken ?? null,
            repoPath: repoPath ?? null,
        }),
    rewriteOpenFile: (accessToken: string, path: string, instruction: string) =>
        invokeCommand<string>("rewrite_open_file", { accessToken, path, instruction }),
    rewriteText: (accessToken: string, prompt: string) =>
        invokeCommand<string>("rewrite_text", { accessToken, prompt }),
    walkthroughPullRequest: (
        owner: string,
        repo: string,
        number: number,
        accessToken?: string,
    ) =>
        invokeCommand<string>("walkthrough_pull_request", {
            owner,
            repo,
            number,
            accessToken: accessToken ?? null,
        }),
    summarizePullRequest: (
        owner: string,
        repo: string,
        number: number,
        accessToken?: string,
    ) =>
        invokeCommand<string>("summarize_pull_request", {
            owner,
            repo,
            number,
            accessToken: accessToken ?? null,
        }),
    reviewPullRequest: (
        owner: string,
        repo: string,
        number: number,
        accessToken?: string,
    ) =>
        invokeCommand<string>("review_pull_request", {
            owner,
            repo,
            number,
            accessToken: accessToken ?? null,
        }),
    draftPullRequest: (
        base: string,
        compare: string,
        opts?: { repoPath?: string | null; accessToken?: string },
    ) =>
        invokeCommand<string>("draft_pull_request", {
            base,
            compare,
            repoPath: opts?.repoPath ?? null,
            accessToken: opts?.accessToken ?? null,
        }),
    summarizeIssue: (
        owner: string,
        repo: string,
        number: number,
        accessToken?: string,
    ) =>
        invokeCommand<string>("summarize_issue", {
            owner,
            repo,
            number,
            accessToken: accessToken ?? null,
        }),
    summarizeRelease: (
        owner: string,
        repo: string,
        releaseId: number,
        mode?: "summarize" | "upgrade" | "announce",
        accessToken?: string,
    ) =>
        invokeCommand<string>("summarize_release", {
            owner,
            repo,
            releaseId,
            mode: mode ?? null,
            accessToken: accessToken ?? null,
        }),
    explainCiLog: (logText: string, context?: string | null, accessToken?: string) =>
        invokeCommand<string>("explain_ci_log", {
            logText,
            context: context ?? null,
            accessToken: accessToken ?? null,
        }),
    explainGitChanges: (
        kind: "commit" | "working" | "branch" | "conflict",
        opts?: {
            hash?: string | null;
            base?: string | null;
            compare?: string | null;
            repoPath?: string | null;
            accessToken?: string;
        },
    ) =>
        invokeCommand<string>("explain_git_changes", {
            kind,
            hash: opts?.hash ?? null,
            base: opts?.base ?? null,
            compare: opts?.compare ?? null,
            repoPath: opts?.repoPath ?? null,
            accessToken: opts?.accessToken ?? null,
        }),
    restoreCheckpoint: (index: number) => invokeCommand<void>("restore_checkpoint", { index }),
    // Codebase index
    indexProject: (projectPath?: string, accessToken?: string) =>
        invokeCommand<boolean>("index_project", {
            projectPath: projectPath ?? null,
            accessToken: accessToken ?? null,
        }),
    searchCodebase: (query: string, topK?: number, projectPath?: string) =>
        invokeCommand<CodebaseSearchHit[]>("search_codebase", {
            query,
            topK: topK ?? null,
            projectPath: projectPath ?? null,
        }),
    getIndexStatus: (projectPath?: string) =>
        invokeCommand<IndexStatus>("get_index_status", { projectPath: projectPath ?? null }),
    // MCP
    getMcpConfigPath: () => invokeCommand<string>("get_mcp_config_path"),
    ensureMcpConfig: () => invokeCommand<string>("ensure_mcp_config"),
    readMcpConfig: () => invokeCommand<string>("read_mcp_config"),
    writeMcpConfig: (content: string) => invokeCommand<void>("write_mcp_config", { content }),
    syncMcpServers: (servers: McpServerConfig[]) =>
        invokeCommand<McpStatusEntry[]>("sync_mcp_servers", { servers }),
    getMcpStatus: () => invokeCommand<McpStatusEntry[]>("get_mcp_status"),
    getMcpTools: () => invokeCommand<McpToolInfo[]>("get_mcp_tools"),
    restartMcpServer: (id: string) => invokeCommand<McpStatusEntry>("restart_mcp_server", { id }),
    mcpStartOAuth: (id: string) => invokeCommand<string>("mcp_start_oauth", { id }),
    mcpCompleteOAuth: (callbackUrl: string) =>
        invokeCommand<string>("mcp_complete_oauth", { callbackUrl }),
    mcpClearOAuth: (id: string) => invokeCommand<void>("mcp_clear_oauth", { id }),
    callMcpTool: (qualifiedName: string, args: Record<string, unknown>) =>
        invokeCommand<string>("call_mcp_tool", { qualifiedName, arguments: args }),
    // Terminal command approval
    approveTerminalCommand: (id: string) => invokeCommand<string>("approve_terminal_command", { id }),
    rejectTerminalCommand: (id: string) => invokeCommand<void>("reject_terminal_command", { id }),
    // Edit approval (when "require edit approval" is enabled)
    resolveEditApproval: (id: string, approved: boolean) =>
        invokeCommand<void>("resolve_edit_approval", { id, approved }),
    answerAskUser: (id: string, answers: string, skipped?: boolean) =>
        invokeCommand<void>("answer_ask_user", { id, answers, skipped: skipped ?? false }),
    selectDesignPreview: (id: string, conceptId?: string, skipped?: boolean, tweaks?: string) =>
        invokeCommand<void>("select_design_preview", {
            id,
            skipped: skipped ?? false,
            ...(conceptId ? { concept_id: conceptId } : {}),
            ...(tweaks ? { tweaks } : {}),
        }),
    forkConversation: (messageIndex?: number, conversationId?: string) =>
        invokeCommand<{ id: string; title: string }>("fork_conversation", {
            messageIndex,
            conversationId,
        }),
    setMessageFeedback: (index: number, feedback?: "up" | "down" | null, conversationId?: string | null) =>
        invokeCommand<void>("set_message_feedback", {
            index,
            feedback: feedback ?? null,
            conversationId: conversationId ?? null,
        }),
    setIndexEmbeddings: (enabled: boolean) =>
        invokeCommand<void>("set_index_embeddings", { enabled }),
    setChatMemoryEnabled: (enabled: boolean) =>
        invokeCommand<void>("set_chat_memory_enabled", { enabled }),
    setDiagnostics: (path: string, diagnostics: unknown[]) => invokeCommand<void>("set_diagnostics", { path, diagnostics }),
    ptyReleaseAgent: (id: number) =>
        invokeCommand<void>("pty_release_agent", { id }),
    ptyAvailableShells: () =>
        invokeCommand<import("./types").TerminalShellProfile[]>("pty_available_shells"),
    saveColorToHistory: (color: string) => invokeCommand<void>("save_color_to_history", { color }),
    getColorHistory: () => invokeCommand<string[]>("get_color_history"),
    eslintLintFile: (projectPath: string, filePath: string, content: string, applyFix?: boolean) =>
        invokeCommand<EslintLintResult>("eslint_lint_file", {
            projectPath,
            filePath,
            content,
            applyFix: applyFix ?? false,
        }),
    prettierFormatFile: (projectPath: string, filePath: string, content: string) =>
        invokeCommand<string>("prettier_format_file", { projectPath, filePath, content }),
    discoverTests: (projectPath: string) =>
        invokeCommand<TestDiscoveryResult>("discover_tests", { projectPath }),
    runTests: (projectPath: string, framework: string, pattern?: string | null) =>
        invokeCommand<TestRunSummaryResult>("run_tests", { projectPath, framework, pattern: pattern ?? null }),
    getFileHistory: (filePath: string) =>
        invokeCommand<HistoryEntry[]>("get_file_history_command", { filePath }),
    restoreHistoryVersion: (filePath: string, versionId: string) =>
        invokeCommand<string>("restore_history_version_command", { filePath, versionId }),
    githubAuthStatus: () => invokeCommand<GitHubAuthStatus>("github_auth_status"),
    githubAuthLogin: () => invokeCommand<GitHubAuthLoginResult>("github_auth_login"),
    githubAuthLogout: (username?: string | null) =>
        invokeCommand<void>("github_auth_logout", { username: username ?? null }),
    githubAuthEnsureGitHelper: () => invokeCommand<void>("github_auth_ensure_git_helper"),
    githubApiGet: (path: string) => invokeCommand<string>("github_api_get", { path }),
    githubApiRequest: (method: string, path: string, body?: string | null) =>
        invokeCommand<string>("github_api_request", {
            method,
            path,
            body: body ?? null,
        }),
    githubActionsLogs: (
        repo: string,
        runId: number,
        jobId?: number | null,
        failedOnly?: boolean | null,
    ) =>
        invokeCommand<string>("github_actions_logs", {
            repo,
            runId,
            jobId: jobId ?? null,
            failedOnly: failedOnly ?? null,
        }),
    githubActionsDownloadArtifact: (repo: string, artifactId: number, destPath: string) =>
        invokeCommand<void>("github_actions_download_artifact", {
            repo,
            artifactId,
            destPath,
        }),
    githubActionsWorkflowYaml: (repo: string, workflow: string) =>
        invokeCommand<string>("github_actions_workflow_yaml", { repo, workflow }),
    githubActionsWorkflowDispatch: (
        repo: string,
        workflow: string,
        gitRef: string,
        inputsJson?: string | null,
    ) =>
        invokeCommand<string>("github_actions_workflow_dispatch", {
            repo,
            workflow,
            gitRef,
            inputsJson: inputsJson ?? null,
        }),
    getDeviceId: () => invokeCommand<string>("get_device_id"),
    setWorkspaceTrusted: (path: string, trusted: boolean) =>
        invokeCommand<void>("set_workspace_trusted", { path, trusted }),
    isWorkspaceTrusted: (path: string) =>
        invokeCommand<boolean>("is_workspace_trusted", { path }),
    gitClone: (url: string, parentDir: string) =>
        invokeCommand<string>("git_clone", { url, parentDir }),
    scaffoldWebProject: (kind: string, directory: string) =>
        invokeCommand<string>("scaffold_web_project", { kind, directory }),
    // Project statistics (local)
    getProjectStats: (projectPath?: string) =>
        invokeCommand<ProjectStatsSnapshot>("get_project_stats", {
            projectPath: projectPath ?? null,
        }),
    scanProjectLoc: (projectPath?: string) =>
        invokeCommand<ProjectStatsSnapshot>("scan_project_loc", {
            projectPath: projectPath ?? null,
        }),
    setStatsCustomIgnore: (ignore: string[], projectPath?: string) =>
        invokeCommand<ProjectStatsSnapshot>("set_stats_custom_ignore", {
            ignore,
            projectPath: projectPath ?? null,
        }),
    recordProjectActivity: (
        delta: { codingMs?: number; aiGeneratingMs?: number; focusedMs?: number },
        projectPath?: string,
    ) =>
        invokeCommand<ActivityTotals>("record_project_activity", {
            delta,
            projectPath: projectPath ?? null,
        }),
    diagnosticsHeartbeat: (telemetryEnabled: boolean, sentryDsn: string) =>
        invokeCommand<void>("diagnostics_heartbeat", { telemetryEnabled, sentryDsn }),
    diagnosticsNote: (source: string, message: string) =>
        invokeCommand<void>("diagnostics_note", { source, message }),
};
