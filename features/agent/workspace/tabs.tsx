"use client";

import { BranchRequest20Regular } from "@fluentui/react-icons/headless/svg/branch-request";
import { Add20Regular } from "@fluentui/react-icons/headless/svg/add";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { arrayMove, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { DragEndEvent } from "@dnd-kit/core";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Icon } from "@/components/ui/icon";
import { Favicon } from "@/components/ui/favicon";

import { FileIcon } from "@/components/ui/file-icon";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { TabBarShell } from "@/features/editor/ui/tabs/tab-bar-shell";
import {
    WORKBENCH_TAB_ACTION_BUTTON_CLASS,
    WORKBENCH_TAB_CONTENT_ACTIVE_CLASS,
    WORKBENCH_TAB_CONTENT_CLASS,
    workbenchTabItemClass,
} from "@/features/editor/ui/tabs/workbench-tab-styles";
import { cn } from "@/lib/utils";
import type { TabKind, WorkspaceTab } from "./model";
import { iconFor } from "./model";
import { useProjectState } from "@/lib/backend";
import {
    getPrMarks,
    loadPrFileMarks,
    markForPath,
    prMarkClass,
    subscribePrMarks,
    type PrMark,
} from "@/features/chat/ui/prs/file-marks";

function useTabPrMark(tab: WorkspaceTab): PrMark | null {
    const marks = useSyncExternalStore(subscribePrMarks, getPrMarks, getPrMarks);
    if (tab.kind === "file" || tab.kind === "diff") {
        return markForPath(tab.path || tab.diff?.path, marks.files);
    }
    if (tab.kind === "prs") return marks.selected;
    return null;
}

function SortableWorkspaceTab({
    tab,
    isActive,
    canClose,
    onSelect,
    onClose,
    onCloseOthers,
    onCloseToRight,
}: {
    tab: WorkspaceTab;
    isActive: boolean;
    canClose: boolean;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    onCloseOthers: (id: string) => void;
    onCloseToRight: (id: string) => void;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: tab.id });

    const prMark = useTabPrMark(tab);
    const style = {
        transform: transform
            ? CSS.Translate.toString({
                  x: transform.x,
                  y: 0,
                  scaleX: 1,
                  scaleY: 1,
              })
            : undefined,
        transition,
        zIndex: isDragging ? 20 : 1,
    };

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div
                    ref={setNodeRef}
                    style={style}
                    {...attributes}
                    {...listeners}
                    onClick={() => onSelect(tab.id)}
                    className={cn(workbenchTabItemClass(isActive, isDragging), "max-w-44")}
                >
                    <div className={cn(WORKBENCH_TAB_CONTENT_CLASS, isActive && WORKBENCH_TAB_CONTENT_ACTIVE_CLASS)}>
                    <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                        <span className={cn("flex items-center justify-center", canClose && "group-hover:opacity-0")}>
                            {tab.kind === "browser" && tab.url ? (
                                <Favicon url={tab.url} src={tab.favicon} size={16} />
                            ) : tab.kind === "file" || tab.kind === "diff" ? (
                                <FileIcon name={tab.title} className="size-4" />
                            ) : (
                                <Icon icon={iconFor(tab.kind)} className="text-text-muted" />
                            )}
                        </span>
                        {canClose ? (
                            <button
                                type="button"
                                aria-label={`Close ${tab.title}`}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onClose(tab.id);
                                }}
                                className="absolute inset-0 flex items-center justify-center text-text-muted opacity-0 hover:text-text-primary group-hover:opacity-100"
                            >
                                <Icon icon={Dismiss20Regular} className="icon-sm" />
                            </button>
                        ) : null}
                    </div>
                        <span className="min-w-0 truncate text-sm">{tab.title}</span>
                        {prMark ? (
                            <Icon
                                icon={BranchRequest20Regular}
                                className={cn("ml-auto size-3.5 shrink-0", prMarkClass(prMark))}
                                aria-label={`Pull request ${prMark}`}
                            />
                        ) : null}
                    </div>
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-44">
                <ContextMenuItem onClick={() => onSelect(tab.id)}>Open</ContextMenuItem>
                {tab.path ? (
                    <>
                        <ContextMenuItem
                            onClick={() => {
                                void navigator.clipboard.writeText(tab.path!);
                            }}
                        >
                            Copy Path
                        </ContextMenuItem>
                        <ContextMenuItem
                            onClick={() => {
                                void import("@/lib/backend").then(({ commands }) =>
                                    commands.revealPath(tab.path!).catch(() => {}),
                                );
                            }}
                        >
                            Reveal in Explorer
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                    </>
                ) : null}
                {canClose ? (
                    <ContextMenuItem onClick={() => onClose(tab.id)}>Close</ContextMenuItem>
                ) : null}
                <ContextMenuItem
                    onClick={() => onCloseOthers(tab.id)}
                >
                    Close Others
                </ContextMenuItem>
                <ContextMenuItem
                    onClick={() => onCloseToRight(tab.id)}
                >
                    Close to the Right
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

const PANE_KINDS = [
    ["files", "Files"],
    ["graph", "Graph"],
    ["prs", "Pull requests"],
] as const;

function TabGlyph({ tab }: { tab: WorkspaceTab }) {
    if (tab.kind === "browser" && tab.url) return <Favicon url={tab.url} src={tab.favicon} size={16} />;
    if (tab.kind === "file" || tab.kind === "diff") return <FileIcon name={tab.title} className="size-4" />;
    return <Icon icon={iconFor(tab.kind)} className="text-text-muted" />;
}

function DockTabs({
    tabs,
    activeId,
    onSelect,
    onClose,
    onNew,
    query,
    onQuery,
    className,
}: {
    tabs: WorkspaceTab[];
    activeId: string;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    onNew: (kind: TabKind) => void;
    query: string;
    onQuery: (value: string) => void;
    className?: string;
}) {
    return (
        <div className={cn("flex h-12 min-w-0 flex-1 items-center gap-1.5", className)}>
            <div
                role="tablist"
                className="flex h-12 min-w-0 flex-1 items-center rounded-full border border-border/20 bg-surface-5 p-1"
            >
                {tabs.length === 0 ? (
                    <input
                        value={query}
                        onChange={(event) => onQuery(event.target.value)}
                        placeholder="Search"
                        aria-label="Search"
                        className="h-full min-w-0 flex-1 bg-transparent px-3 text-sm text-text-primary outline-none placeholder:text-text-muted"
                    />
                ) : (
                    tabs.map((tab) => {
                        const active = tab.id === activeId;
                        return (
                            <div
                                key={tab.id}
                                role="tab"
                                aria-selected={active}
                                onClick={() => onSelect(tab.id)}
                                className={cn(
                                    "group relative flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 pr-8 text-sm",
                                    active
                                        ? "bg-white/10 text-text-primary"
                                        : "text-text-muted hover:text-text-primary",
                                )}
                            >
                                <TabGlyph tab={tab} />
                                <span className="min-w-0 truncate">{tab.title}</span>
                                <button
                                    type="button"
                                    aria-label={`Close ${tab.title}`}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        onClose(tab.id);
                                    }}
                                    className="absolute right-2 top-1/2 flex -translate-y-1/2 text-text-muted opacity-0 hover:text-text-primary group-hover:opacity-100"
                                >
                                    <Icon icon={Dismiss20Regular} className="icon-sm" />
                                </button>
                            </div>
                        );
                    })
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button type="button" className={cn(WORKBENCH_TAB_ACTION_BUTTON_CLASS, "size-10 shrink-0 rounded-full")} aria-label="New tab">
                            <Icon icon={Add20Regular} />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        {PANE_KINDS.map(([kind, label]) => (
                            <DropdownMenuItem key={kind} onSelect={() => onNew(kind)}>
                                <Icon icon={iconFor(kind)} className="size-4" />
                                {label}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    );
}

export function WorkspaceTabs({
    tabs,
    activeId,
    onSelect,
    onClose,
    onNew,
    onReorder,
    query = "",
    onQuery,
    className,
    fade,
    dock = false,
}: {
    tabs: WorkspaceTab[];
    activeId: string;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    onNew: (kind: TabKind) => void;
    onReorder: (next: WorkspaceTab[]) => void;
    query?: string;
    onQuery?: (value: string) => void;
    className?: string;
    fade?: boolean;
    dock?: boolean;
}) {
    const { project_path } = useProjectState();
    useEffect(() => {
        if (project_path) loadPrFileMarks(project_path);
    }, [project_path]);

    const uniqueTabs = useMemo(() => {
        const seen = new Set<string>();
        return tabs.filter((tab) => {
            if (seen.has(tab.id)) return false;
            seen.add(tab.id);
            return true;
        });
    }, [tabs]);

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            const { active, over } = event;
            if (!over || active.id === over.id) return;
            const oldIndex = uniqueTabs.findIndex((t) => t.id === active.id);
            const newIndex = uniqueTabs.findIndex((t) => t.id === over.id);
            if (oldIndex < 0 || newIndex < 0) return;
            onReorder(arrayMove(uniqueTabs, oldIndex, newIndex));
        },
        [onReorder, uniqueTabs],
    );

    if (dock) {
        return (
            <DockTabs
                tabs={uniqueTabs}
                activeId={activeId}
                onSelect={onSelect}
                onClose={onClose}
                onNew={onNew}
                query={query}
                onQuery={onQuery ?? (() => {})}
                className={className}
            />
        );
    }

    const newMenu = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={WORKBENCH_TAB_ACTION_BUTTON_CLASS}
                    aria-label="New tab"
                    data-no-drag
                >
                    <Icon icon={Add20Regular} />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {(
                    [
                        ["files", "Files"],
                        ["graph", "Graph"],
                        ["prs", "Pull requests"],
                    ] as const
                ).map(([kind, label]) => (
                    <DropdownMenuItem key={kind} onSelect={() => onNew(kind)}>
                        <Icon icon={iconFor(kind)} className="size-4" />
                        {label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );

    return (
        <TabBarShell
            dndId="agent-workspace-tabs"
            itemIds={uniqueTabs.map((t) => t.id)}
            onDragEnd={handleDragEnd}
            actions={newMenu}
            fade={fade}
            className={cn("h-titlebar bg-panel px-1", className)}
        >
            {uniqueTabs.map((tab) => (
                <SortableWorkspaceTab
                    key={tab.id}
                    tab={tab}
                    isActive={tab.id === activeId}
                    canClose={uniqueTabs.length > 1}
                    onSelect={onSelect}
                    onClose={onClose}
                    onCloseOthers={(id) => {
                        uniqueTabs.filter((t) => t.id !== id).forEach((t) => onClose(t.id));
                    }}
                    onCloseToRight={(id) => {
                        const idx = uniqueTabs.findIndex((t) => t.id === id);
                        uniqueTabs.slice(idx + 1).forEach((t) => onClose(t.id));
                    }}
                />
            ))}
        </TabBarShell>
    );
}
