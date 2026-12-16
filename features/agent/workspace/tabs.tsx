"use client";

import { BranchRequest20Regular } from "@fluentui/react-icons/headless/svg/branch-request";
import { Add20Regular } from "@fluentui/react-icons/headless/svg/add";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { fileDisplayName, iconFor } from "./model";
import { useProjectState } from "@/lib/backend";
import {
    getPrMarks,
    loadPrFileMarks,
    markForPath,
    prMarkClass,
    subscribePrMarks,
    type PrMark,
} from "@/features/chat/ui/prs/file-marks";

/** Fade the end of a label when it does not fit. Short labels stay solid. */
function FadingLabel({ text, fill = false }: { text: string; fill?: boolean }) {
    const ref = useRef<HTMLSpanElement>(null);
    const [fade, setFade] = useState(false);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const check = () => setFade(el.scrollWidth > el.clientWidth + 1);
        check();
        const observer = new ResizeObserver(check);
        observer.observe(el);
        return () => observer.disconnect();
    }, [text]);

    return (
        <span
            ref={ref}
            className={cn(
                "block min-w-0 overflow-hidden whitespace-nowrap text-center",
                fill && "w-full",
            )}
            style={fade ? {
                maskImage: "linear-gradient(to right, #000 calc(100% - 1.1rem), transparent)",
                WebkitMaskImage: "linear-gradient(to right, #000 calc(100% - 1.1rem), transparent)",
            } : undefined}
        >
            {text}
        </span>
    );
}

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
                    className={cn(workbenchTabItemClass(isActive, isDragging))}
                >
                    <div className={cn(WORKBENCH_TAB_CONTENT_CLASS, isActive && WORKBENCH_TAB_CONTENT_ACTIVE_CLASS)}>
                    <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                        <span className={cn("flex items-center justify-center", canClose && "group-hover:opacity-0")}>
                            {tab.kind === "browser" && tab.url ? (
                                <Favicon url={tab.url} src={tab.favicon} size={16} />
                            ) : tab.kind === "file" || tab.kind === "diff" ? (
                                <FileIcon name={fileDisplayName(tab.path || tab.title)} className="size-4" />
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
                        <FadingLabel text={tab.title} />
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
    ["files", "Explorer"],
    ["changes", "Changes"],
    ["todos", "Tasks"],
    ["graph", "Commits"],
] as const;

export function NewWorkspaceTabButton({ onNew }: { onNew: (kind: TabKind) => void }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full text-text-muted [--icon-size:14px] hover:bg-panel-hover hover:text-text-primary"
                    aria-label="New tab"
                >
                    <Icon icon={Add20Regular} />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {PANE_KINDS.map(([kind, label]) => (
                    <DropdownMenuItem key={kind} onSelect={() => onNew(kind)}>
                        {label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function DockTabs({
    tabs,
    activeId,
    onSelect,
    onClose,
    query,
    onQuery,
    className,
}: {
    tabs: WorkspaceTab[];
    activeId: string;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
    query: string;
    onQuery: (value: string) => void;
    className?: string;
}) {
    return (
        <div className={cn("flex h-10 min-w-0 flex-1 items-center", className)}>
            <div
                role="tablist"
                className="flex h-10 min-w-0 flex-1 items-center rounded-full border border-border/20 bg-surface-5 p-1"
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
                                aria-label={tab.title}
                                aria-selected={active}
                                onClick={() => onSelect(tab.id)}
                                className={cn(
                                    "group relative flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center rounded-full px-3 text-sm",
                                    active
                                        ? "bg-white/10 text-text-primary"
                                        : "text-text-muted hover:text-text-primary",
                                )}
                            >
                                {tab.kind === "file" || tab.kind === "diff" ? (
                                    <FileIcon name={fileDisplayName(tab.path || tab.title)} className="mr-1.5 size-4 shrink-0" />
                                ) : null}
                                <FadingLabel text={tab.title} fill />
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
                {PANE_KINDS.map(([kind, label]) => (
                    <DropdownMenuItem key={kind} onSelect={() => onNew(kind)}>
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
