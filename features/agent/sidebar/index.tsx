"use client";

import { GithubMark } from "@/components/ui/github-mark";
import { ArrowLeft, ArrowRight, Blocks, CloudEditCorner, FolderSearchCorner, Mcp, NoteEdit, Settings } from "@coolicons/react";
import type { IconComponent } from "@coolicons/react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n/use-translation";
import { loginGitHub, useGitHubAuth } from "@/lib/github/store";
import { openSettingsWindow } from "@/lib/window/open-settings";
import { ChatList } from "./chats";
import { AccountMenuButton, UpgradeToPlusButton } from "./menu";
import { useChromeKind } from "@/lib/ui/chrome-platform";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { ChromeIconButton, FolderSwitchBtn, SidebarToggleBtn, AGENT_SIDEBAR_BACK_SLOT } from "../chrome";
import { useProjectState } from "@/lib/backend";
import { getRepoName } from "@/lib/workspace/repo-history";
import type { AgentOverlay } from "../overlay";
import {
    chatNavBack,
    chatNavForward,
    ensureChatNav,
    getChatNav,
    subscribeChatNav,
} from "@/features/chat/lib/chat-nav";
export const AGENT_SIDEBAR_NAV_SLOT = "shape-agent-sidebar-nav";

function NavItem({
    label,
    icon: Glyph,
    iconClassName,
    onClick,
    collapsed,
    active,
}: {
    label: string;
    icon: IconComponent;
    iconClassName?: string;
    onClick: () => void;
    collapsed?: boolean;
    active?: boolean;
}) {
    const t = useTranslation();
    label = t(label);
    if (collapsed) {
        return (
            <ChromeIconButton
                label={label}
                onClick={onClick}
                collapsed
                active={active}
                square
                side="right"
            >
                <Glyph size={16} className={iconClassName} />
            </ChromeIconButton>
        );
    }
    return (
        <button
            type="button"
            onClick={onClick}
            className={cn(
                "flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[15px] text-text-secondary",
                "hover:bg-panel-hover hover:text-text-primary",
                active && "bg-panel-hover text-text-primary",
            )}
        >
            <span className="flex size-[17px] shrink-0 items-center justify-center">
                <Glyph size={17} className={iconClassName} />
            </span>
            <span className="min-w-0 truncate">{label}</span>
        </button>
    );
}

function HistoryArrows({ collapsed }: { collapsed?: boolean }) {
    const nav = useSyncExternalStore(subscribeChatNav, getChatNav, getChatNav);
    useEffect(() => {
        ensureChatNav();
    }, []);
    return (
        <div className={cn("flex items-center", collapsed ? "flex-col gap-1" : "gap-0.5")}>
            <Tooltip content="Previous chat" side="bottom">
            <button
                type="button"
                aria-label="Back"
                disabled={!nav.canBack}
                onClick={chatNavBack}
                className="flex size-8 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:pointer-events-none disabled:text-text-disabled"
            >
                <Icon icon={ArrowLeft} />
            </button>
            </Tooltip>
            <Tooltip content="Next chat" side="bottom">
            <button
                type="button"
                aria-label="Forward"
                disabled={!nav.canForward}
                onClick={chatNavForward}
                className="flex size-8 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:pointer-events-none disabled:text-text-disabled"
            >
                <Icon icon={ArrowRight} />
            </button>
            </Tooltip>
        </div>
    );
}

export function AgentSidebar({
    expanded,
    open = true,
    overlay,
    navRef,
    onToggleSidebar,
}: {
    onSearch: () => void;
    expanded: boolean;
    open?: boolean;
    overlay: AgentOverlay;
    navRef?: (node: HTMLDivElement | null) => void;
    onBrowser?: () => void;
    showBrowser?: boolean;
    onToggleSidebar?: () => void;
}) {
    const github = useGitHubAuth();
    const macos = useChromeKind() === "macos";
    const { project_path } = useProjectState();
    const folderName = project_path ? getRepoName(project_path) : null;
    const showHostedNav = overlay != null;
    const [sideWidth, setSideWidth] = useState(360);
    const [, setSideResizing] = useState(false);
    const sideWidthRef = useRef(360);
    const sideDragging = useRef(false);
    const sideRef = useRef<HTMLDivElement>(null);
    const sideInnerRef = useRef<HTMLDivElement>(null);
    const sideTabRef = useRef<HTMLButtonElement>(null);

    const paintSidebar = useCallback((px: number) => {
        const shell = sideRef.current;
        const inner = sideInnerRef.current;
        if (shell) {
            shell.style.transition = "none";
            shell.style.width = `${px}px`;
            shell.style.flexBasis = `${px}px`;
        }
        if (inner) inner.style.width = `${px}px`;
    }, []);

    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            if (!sideDragging.current) return;
            const shell = sideRef.current;
            const left = shell?.getBoundingClientRect().left ?? 0;
            const max = Math.max(220, Math.min(480, Math.round(window.innerWidth * 0.42)));
            const next = Math.max(200, Math.min(max, Math.round(e.clientX - left)));
            sideWidthRef.current = next;
            paintSidebar(next);
        };
        const onUp = () => {
            if (!sideDragging.current) return;
            sideDragging.current = false;
            setSideResizing(false);
            setSideWidth(sideWidthRef.current);
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
        };
    }, [paintSidebar]);

    const toggleSidebar = () => {
        if (onToggleSidebar) {
            onToggleSidebar();
            return;
        }
        window.dispatchEvent(
            new CustomEvent("shape-layout-toggle", {
                detail: { id: "primary-sidebar" },
            }),
        );
    };

    const newChat = () => {
        if (!project_path) {
            window.dispatchEvent(new Event("shape-open-project-pick"));
            return;
        }
        window.dispatchEvent(new Event("shape-chat-new"));
        window.dispatchEvent(new Event("shape-chat-focus-input"));
    };

    const openPlugins = () => {
        void openSettingsWindow({ category: "agents", section: "plugins" });
    };

    const openExplorer = () => {
        if (!project_path) {
            window.dispatchEvent(new Event("shape-open-project-pick"));
            return;
        }
        window.dispatchEvent(new CustomEvent("shape-layout-toggle", { detail: { id: "files-mode" } }));
    };

    const openChanges = () => {
        if (!project_path) {
            window.dispatchEvent(new Event("shape-open-project-pick"));
            return;
        }
        window.dispatchEvent(new CustomEvent("shape-set-active-tab", { detail: "changes" }));
    };

    const nav = (
        <nav className={cn("flex shrink-0", expanded ? "flex-col gap-0.5 px-1.5" : "flex-col items-center gap-1 px-1.5")}>
            <NavItem label="New chat" icon={NoteEdit} onClick={newChat} collapsed={!expanded} />
            <NavItem label="Plugins" icon={Blocks} onClick={openPlugins} collapsed={!expanded} />
            <NavItem label="MCP" icon={Mcp} onClick={() => void openSettingsWindow({ category: "agents", section: "mcp" })} collapsed={!expanded} />
            <NavItem label="Explorer" icon={FolderSearchCorner} onClick={openExplorer} collapsed={!expanded} />
            <NavItem label="Changes" icon={CloudEditCorner} iconClassName="translate-x-px" onClick={openChanges} collapsed={!expanded} />
        </nav>
    );

    return (
        <>
        <div
            ref={sideRef}
            className="relative z-20 h-full shrink-0"
            style={{
                width: !open ? 0 : !expanded ? 48 : sideWidth,
                minWidth: 0,
                flexBasis: !open ? 0 : !expanded ? 48 : sideWidth,
                transition: "none",
            }}
        >
        <aside
            aria-hidden={!open}
            inert={!open}
            className={cn(
                "flex h-full w-full flex-col overflow-hidden bg-sidebar text-text-primary",
                !expanded && open && "w-12",
            )}
        >
            <div
                ref={(node) => {
                    sideInnerRef.current = node;
                }}
                className={cn(
                    "relative flex h-full min-h-0 flex-col overflow-hidden",
                    !open && "pointer-events-none",
                )}
                style={{ width: !expanded ? 48 : sideWidth }}
            >
                <div
                    className={cn(
                        "relative z-20 flex shrink-0 items-center",
                        expanded ? "h-titlebar justify-between pl-3 pr-1.5" : "flex-col justify-center gap-0.5 px-1 py-1",
                    )}
                    data-chrome-leading="true"
                    style={macos && expanded ? { paddingLeft: "calc(var(--traffic-lights-inset) + 6px)" } : undefined}
                >
                    {expanded ? (
                        <div className="flex min-w-0 items-center gap-1">
                            {showHostedNav ? (
                                <div id={AGENT_SIDEBAR_BACK_SLOT} className="flex min-w-0 items-center" />
                            ) : (
                                <HistoryArrows />
                            )}
                        </div>
                    ) : null}
                    {overlay?.type === "settings" ? null : <div className={cn("flex items-center", expanded ? "gap-0.5" : "flex-col gap-0.5")}>
                        <FolderSwitchBtn folder={folderName} collapsed={!expanded} />
                        <SidebarToggleBtn
                            open={expanded}
                            collapsed={!expanded}
                            onToggle={toggleSidebar}
                        />
                    </div>}
                </div>

                {showHostedNav ? (
                    <div
                        ref={navRef}
                        id={AGENT_SIDEBAR_NAV_SLOT}
                        className="flex min-h-0 flex-1 flex-col overflow-hidden"
                        data-collapsed={expanded ? "false" : "true"}
                    />
                ) : (
                    <>
                        {expanded ? (
                            <>
                                {nav}
                                <ChatList
                                    onNewChat={() => {
                                        window.dispatchEvent(new Event("shape-chat-new"));
                                        window.dispatchEvent(new Event("shape-chat-focus-input"));
                                    }}
                                />
                            </>
                        ) : (
                            <>
                                <HistoryArrows collapsed />
                                {nav}
                                <div className="min-h-0 flex-1" />
                            </>
                        )}
                    </>
                )}

                <div
                    className={cn(
                        "mt-auto shrink-0",
                        showHostedNav && "hidden",
                        expanded ? "px-1 pb-1" : "flex flex-col items-center gap-1 px-1 pb-2",
                    )}
                >
                    {expanded ? (
                        <>
                            {!showHostedNav && !github.loggedIn ? (
                                <Button
                                    type="button"
                                    onClick={() => void loginGitHub()}
                                    className="mb-1 w-full justify-start rounded-md px-3"
                                    variant="ghost"
                                    size="md"
                                >
                                    <Icon icon={GithubMark} />
                                    Connect GitHub
                                </Button>
                            ) : null}
                            <div className="flex flex-col gap-1 px-1 pb-1">
                                <div className="flex items-center">
                                    <AccountMenuButton
                                        side="top"
                                        align="start"
                                        showName
                                        avatarSize={22}
                                        className="h-10 min-w-0 flex-1 justify-start gap-2 px-1.5"
                                    />
                                    <ChromeIconButton
                                        label="Settings"
                                        onClick={() => void openSettingsWindow()}
                                        side="top"
                                        square
                                    >
                                        <Settings size={16} />
                                    </ChromeIconButton>
                                </div>
                                <UpgradeToPlusButton />
                            </div>
                        </>
                    ) : (
                        <NavItem
                            label="Settings"
                            icon={Settings}
                            onClick={() => void openSettingsWindow()}
                            collapsed
                        />
                    )}
                </div>
            </div>
        </aside>
            {expanded && open ? (
                <button
                    ref={sideTabRef}
                    type="button"
                    aria-label="Resize sidebar"
                    className="absolute inset-y-0 right-0 z-40 w-1.5 cursor-col-resize"
                    onMouseDown={(e) => {
                        e.preventDefault();
                        sideDragging.current = true;
                        setSideResizing(true);
                        document.body.style.cursor = "col-resize";
                        document.body.style.userSelect = "none";
                    }}
                />
            ) : null}
        </div>
        </>
    );
}
