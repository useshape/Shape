"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PanelRight20Filled } from "@fluentui/react-icons/headless/svg/panel-right";
import { Icon } from "@/components/ui/icon";
import { ChromeIconButton } from "@/features/agent/chrome";
import { WindowControlsSpacer } from "@/features/agent/workbench/titlebar/ui/window-controls";
import { useChromeKind } from "@/lib/ui/chrome-platform";
import { useProjectState } from "@/lib/backend";
import { EditorViewProvider, EditorSplitProvider } from "@/core/providers/editor";
import { PlanTabView } from "./plan-tab";
import { TaskPanel } from "./task-panel";
import { ChangesRail } from "./changes-rail";
import { getReviewSnapshot, subscribeReview } from "./review-store";
import { FileEditor } from "./editor";
import { FileTree } from "./tree";
import { commitFileDiffTabId, SingleFileDiffEditor, type FileDiffTabInfo } from "./file-diff";
import Graph from "@/features/git/ui/graph/graph";
import { PullRequestsPanel } from "@/features/chat/ui/prs/view";
import { subscribePrUi, getPrUi } from "@/features/chat/ui/prs/store";
import { isBrowserTab } from "@/lib/window/browser-tab";
import { NewWorkspaceTabButton, WorkspaceTabs } from "./tabs";
import { FileBar } from "./file-bar";
import type { CSSProperties } from "react";

const SIDEBAR_SURFACE = {
    "--panel": "var(--sidebar)",
    "--color-panel": "var(--sidebar)",
    "--editor": "var(--sidebar)",
    "--color-editor": "var(--sidebar)",
} as CSSProperties;
import {
    DEFAULT_TABS,
    fileDisplayName,
    uid,
    type TabKind,
    type WorkspaceTab,
} from "./model";

export function AgentWorkspace({
    projectPath,
    expanded,
    onExpand,
    onToggle,
}: {
    projectPath: string;
    expanded: boolean;
    onExpand: () => void;
    onToggle?: () => void;
}) {
    const { active_file } = useProjectState();
    const review = useSyncExternalStore(subscribeReview, getReviewSnapshot, getReviewSnapshot);
    const macos = useChromeKind() === "macos";
    const [tabs, setTabs] = useState<WorkspaceTab[]>(DEFAULT_TABS);
    const [activeId, setActiveId] = useState("graph");
    const [barQuery, setBarQuery] = useState("");

    // Tab mutations read the latest list synchronously so a new tab and its
    // active id always agree (state updaters run twice in dev and must be pure).
    const tabsRef = useRef(tabs);
    const activeIdRef = useRef(activeId);
    const onExpandRef = useRef(onExpand);
    useEffect(() => {
        onExpandRef.current = onExpand;
    }, [onExpand]);

    const active = tabs.find((t) => t.id === activeId) ?? tabs[0];

    const commitTabs = useCallback((next: WorkspaceTab[], activate: string) => {
        tabsRef.current = next;
        activeIdRef.current = activate;
        setTabs(next);
        setActiveId(activate);
    }, []);

    const addTab = useCallback((kind: TabKind, opts?: { expand?: boolean }) => {
        if (kind === "plan" || kind === "file" || kind === "diff" || kind === "agents") return;
        const title =
            kind === "files"
                ? "Explorer"
                : kind === "changes"
                  ? "Changes"
                  : kind === "todos"
                    ? "Tasks"
                : kind === "graph"
                  ? "Commits"
                  : kind === "prs"
                    ? "Pull requests"
                    : kind === "browser"
                      ? "New tab"
                      : kind;
        const prev = tabsRef.current;
        const existing = prev.find((t) => t.kind === kind);
        if (existing) commitTabs(prev, existing.id);
        else commitTabs([...prev, { id: kind, kind, title }], kind);
        if (opts?.expand) onExpandRef.current();
    }, [commitTabs]);

    const closeTab = useCallback((id: string) => {
        const prev = tabsRef.current;
        const next = prev.filter((tab) => tab.id !== id);
        if (next.length === 0) {
            commitTabs([], "");
            return;
        }
        const activate = activeIdRef.current === id ? next[next.length - 1].id : activeIdRef.current;
        commitTabs(next, activate);
    }, [commitTabs]);

    const openFile = useCallback(
        (path: string) => {
            onExpandRef.current();
            const prev = tabsRef.current;
            const existing = prev.find((t) => t.kind === "file" && t.path === path);
            if (existing) {
                commitTabs(prev, existing.id);
                return;
            }
            const tab: WorkspaceTab = {
                id: uid("file"),
                kind: "file",
                title: fileDisplayName(path),
                path,
            };
            commitTabs([...prev, tab], tab.id);
        },
        [commitTabs],
    );

    const openDiff = useCallback(
        (info: FileDiffTabInfo) => {
            onExpandRef.current();
            const prev = tabsRef.current;
            const existing = prev.find((t) => t.kind === "diff" && t.id === info.id);
            if (existing) {
                commitTabs(
                    prev.map((t) => (t.id === existing.id ? { ...t, diff: info } : t)),
                    existing.id,
                );
                return;
            }
            const tab: WorkspaceTab = {
                id: info.id,
                kind: "diff",
                title: info.commit
                    ? `${fileDisplayName(info.path)} (${info.commit.slice(0, 7)})`
                    : fileDisplayName(info.path),
                path: info.path,
                diff: info,
            };
            commitTabs([...prev, tab], tab.id);
        },
        [commitTabs],
    );

    const openPlan = useCallback(
        (path: string, title: string, markdown?: string) => {
            onExpandRef.current();
            const prev = tabsRef.current;
            const existing = prev.find((t) => t.kind === "plan" && t.path === path);
            if (existing) {
                commitTabs(
                    prev.map((t) =>
                        t.id === existing.id ? { ...t, markdown: markdown ?? t.markdown } : t,
                    ),
                    existing.id,
                );
                return;
            }
            const tab: WorkspaceTab = {
                id: uid("plan"),
                kind: "plan",
                title: title || "Plan",
                path,
                markdown,
            };
            commitTabs([...prev, tab], tab.id);
        },
        [commitTabs],
    );

    useEffect(() => {
        const onTab = (e: Event) => {
            const tabId = (e as CustomEvent<string>).detail?.toLowerCase();
            if (!tabId) return;
            if (tabId === "preview" || tabId === "browser") {
                addTab("files", { expand: true });
            }
            if (tabId === "graph" || tabId === "git") {
                addTab("graph", { expand: true });
            }
            if (tabId === "prs" || tabId === "pulls" || tabId === "pull-requests") {
                addTab("prs", { expand: true });
            }
            if (tabId === "files" || tabId === "explorer") {
                addTab("files", { expand: true });
            }
            if (tabId === "changes") {
                addTab("changes", { expand: true });
            }
            if (tabId === "todos") {
                addTab("todos", { expand: true });
            }
        };
        const onOpenPlan = (e: Event) => {
            const detail = (e as CustomEvent<{ path?: string; title?: string; markdown?: string }>).detail;
            if (!detail?.path && !detail?.markdown) return;
            openPlan(
                detail.path || "plan.md",
                detail.title || detail.path?.split(/[\\/]/).pop() || "Plan",
                detail.markdown,
            );
        };
        const onOpenFile = (e: Event) => {
            const path = (e as CustomEvent<{ path?: string }>).detail?.path;
            if (!path) return;
            if (isBrowserTab(path)) {
                addTab("files", { expand: true });
                return;
            }
            openFile(path);
        };
        const onOpenDiff = (e: Event) => {
            const tab = (e as CustomEvent<FileDiffTabInfo>).detail;
            if (!tab?.id || !tab.path) return;
            openDiff(tab);
        };
        window.addEventListener("shape-set-active-tab", onTab as EventListener);
        window.addEventListener("shape-open-workspace-plan", onOpenPlan as EventListener);
        window.addEventListener("shape-open-workspace-file", onOpenFile as EventListener);
        window.addEventListener("shape-open-file-diff", onOpenDiff as EventListener);
        let stopRustTab: (() => void) | undefined;
        let stopPlan: (() => void) | undefined;
        void import("@tauri-apps/api/event").then(({ listen }) => {
            void listen<string>("shape-set-active-tab", (event) => {
                window.dispatchEvent(new CustomEvent("shape-set-active-tab", { detail: event.payload }));
            }).then((stop) => {
                stopRustTab = stop;
            });
            void listen<{ path?: string; title?: string }>("shape-plan-saved", (event) => {
                const path = event.payload?.path;
                if (!path) return;
                openPlan(path, event.payload?.title || "Plan");
            }).then((stop) => {
                stopPlan = stop;
            });
        });
        return () => {
            stopRustTab?.();
            stopPlan?.();
            window.removeEventListener("shape-set-active-tab", onTab as EventListener);
            window.removeEventListener("shape-open-workspace-plan", onOpenPlan as EventListener);
            window.removeEventListener("shape-open-workspace-file", onOpenFile as EventListener);
            window.removeEventListener("shape-open-file-diff", onOpenDiff as EventListener);
        };
    }, [addTab, openDiff, openFile, openPlan]);

    // Only react to the backend changing the active file, never to re-renders,
    // otherwise a freshly opened plan gets replaced by the previous file.
    useEffect(() => {
        if (!active_file) return;
        if (isBrowserTab(active_file)) {
            addTab("files", { expand: true });
            return;
        }
        if (active_file.startsWith("shape://")) return;
        const commit = active_file.match(/^diff:commit:([^:]+):(.+)$/);
        if (commit) {
            const rel = commit[2].replace(/\\/g, "/");
            openDiff({
                id: commitFileDiffTabId(rel, commit[1]),
                path: rel,
                status: "M",
                staged: false,
                repo: projectPath,
                commit: commit[1],
            });
            return;
        }
        if (active_file.startsWith("diff:")) return;
        openFile(active_file);
    }, [active_file, addTab, openDiff, openFile, projectPath]);

    useEffect(() => {
        const openDetail = () => {
            if (!getPrUi().selectedId) return;
            addTab("prs", { expand: true });
        };
        openDetail();
        return subscribePrUi(openDetail);
    }, [addTab]);

    useEffect(() => {
        if (review.todos.length > 0 && !tabsRef.current.some((tab) => tab.kind === "todos")) {
            addTab("todos", { expand: true });
        }
        if (review.edits.length > 0 && !tabsRef.current.some((tab) => tab.kind === "changes")) {
            addTab("changes", { expand: true });
        }
    }, [review.todos.length, review.edits.length, addTab]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (t?.closest("textarea, input, [contenteditable='true']")) return;
            if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
            if (e.key.toLowerCase() === "g" && !e.shiftKey) {
                e.preventDefault();
                addTab("files", { expand: true });
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [addTab]);

    if (!expanded) {
        return null;
    }

    return (
        <aside className="relative z-10 flex h-full w-full min-w-0 flex-col overflow-hidden">
            <div className="flex h-titlebar shrink-0 items-center gap-1.5 px-2">
                <WorkspaceTabs
                    dock
                    className="min-w-0 flex-1"
                    tabs={tabs}
                    activeId={active?.id ?? ""}
                    query={barQuery}
                    onQuery={setBarQuery}
                    onSelect={(id) => {
                        activeIdRef.current = id;
                        setActiveId(id);
                    }}
                    onClose={closeTab}
                    onNew={(kind) => addTab(kind, { expand: true })}
                    onReorder={(next) => commitTabs(next, activeIdRef.current)}
                />
                <div className="ml-auto flex h-10 shrink-0 items-center rounded-full border border-border/20 bg-surface-5 p-1">
                    <NewWorkspaceTabButton onNew={(kind) => addTab(kind, { expand: true })} />
                    {onToggle ? (
                        <ChromeIconButton plain label="Hide panel" onClick={onToggle}>
                            <Icon icon={PanelRight20Filled} />
                        </ChromeIconButton>
                    ) : null}
                </div>
                {macos ? null : <WindowControlsSpacer />}
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <div className="relative min-h-0 flex-1 overflow-hidden">
                    {tabs.length === 0 ? (
                        <FileTree
                            projectPath={projectPath}
                            activePath={active_file}
                            onOpenFile={openFile}
                            query={barQuery}
                            onQuery={setBarQuery}
                            hideFilter
                        />
                    ) : active?.kind === "graph" ? (
                        <Graph hideHeader surface="panel" active />
                    ) : active?.kind === "changes" ? (
                        <div className="h-full min-h-0 overflow-y-auto bg-sidebar" style={SIDEBAR_SURFACE}>
                            <ChangesRail projectPath={projectPath} />
                        </div>
                    ) : active?.kind === "todos" ? (
                        <div className="h-full min-h-0 overflow-y-auto bg-sidebar" style={SIDEBAR_SURFACE}>
                            <TaskPanel />
                        </div>
                    ) : active?.kind === "files" ? (
                        <FileTree
                            projectPath={projectPath}
                            activePath={active_file}
                            onOpenFile={openFile}
                        />
                    ) : active?.kind === "prs" ? (
                        <div className="h-full min-h-0 bg-sidebar" style={SIDEBAR_SURFACE}>
                            <PullRequestsPanel pane="full" />
                        </div>
                    ) : active?.kind === "plan" && (active.path || active.markdown) ? (
                        <div className="h-full min-h-0 bg-sidebar" style={SIDEBAR_SURFACE}>
                            <PlanTabView path={active.path || ""} markdown={active.markdown} />
                        </div>
                    ) : active?.kind === "file" && active.path ? (
                        <EditorViewProvider>
                            <EditorSplitProvider>
                                <div className="flex h-full min-h-0 flex-col">
                                    <FileBar path={active.path} />
                                    <div className="min-h-0 min-w-0 flex-1 bg-sidebar" style={SIDEBAR_SURFACE}>
                                        <FileEditor path={active.path} />
                                    </div>
                                </div>
                            </EditorSplitProvider>
                        </EditorViewProvider>
                    ) : active?.kind === "diff" && active.diff ? (
                        <div className="h-full min-h-0 bg-sidebar" style={SIDEBAR_SURFACE}>
                            <SingleFileDiffEditor tab={active.diff} />
                        </div>
                    ) : null}
                </div>
            </div>
        </aside>
    );
}
