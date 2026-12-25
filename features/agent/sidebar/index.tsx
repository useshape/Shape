"use client";

import { GithubMark } from "@/components/ui/github-mark";
import { Compose20Regular } from "@fluentui/react-icons/headless/svg/compose";
import { Settings24Regular } from "@fluentui/react-icons/headless/svg/settings";
import { PuzzlePiece20Regular } from "@fluentui/react-icons/headless/svg/puzzle-piece";
import { useCallback, useEffect, useRef, useState } from "react";
import { type IconGlyph, Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { loginGitHub, useGitHubAuth } from "@/lib/github/store";
import { openSettingsWindow } from "@/lib/window/open-settings";
import { ChatList } from "./chats";
import { AccountMenuButton } from "./menu";
import { useChromeKind } from "@/lib/ui/chrome-platform";
import { Button } from "@/components/ui/button";
import { ChromeIconButton, SidebarToggleBtn, AGENT_SIDEBAR_BACK_SLOT } from "../chrome";
import type { AgentOverlay } from "../overlay";
export const AGENT_SIDEBAR_NAV_SLOT = "shape-agent-sidebar-nav";

function NavItem({
    label,
    icon,
    onClick,
    collapsed,
    active,
}: {
    label: string;
    icon: IconGlyph;
    onClick: () => void;
    collapsed?: boolean;
    active?: boolean;
}) {
    return (
        <ChromeIconButton
            label={label}
            onClick={onClick}
            collapsed={collapsed}
            active={active}
            side={collapsed ? "right" : "bottom"}
        >
            <Icon icon={icon} />
        </ChromeIconButton>
    );
}

export function AgentSidebar({
    expanded,
    open = true,
    overlay,
    onToggleSidebar,
}: {
    onSearch: () => void;
    expanded: boolean;
    open?: boolean;
    overlay: AgentOverlay;
    onBrowser?: () => void;
    showBrowser?: boolean;
    onToggleSidebar?: () => void;
}) {
    const github = useGitHubAuth();
    const macos = useChromeKind() === "macos";
    const showHostedNav = overlay != null && overlay.type !== "settings";
    const [sideWidth, setSideWidth] = useState(360);
    const [sideResizing, setSideResizing] = useState(false);
    const [sideTabNear, setSideTabNear] = useState(false);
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
            const tab = sideTabRef.current;
            if (tab) {
                const lean = Math.max(-5, Math.min(5, (e.clientX - tab.getBoundingClientRect().left) * 0.12));
                tab.style.transform = `translate(calc(100% + ${lean}px), -50%)`;
            }
            sideWidthRef.current = next;
            paintSidebar(next);
        };
        const onUp = () => {
            if (!sideDragging.current) return;
            sideDragging.current = false;
            setSideResizing(false);
            setSideWidth(sideWidthRef.current);
            if (sideTabRef.current) sideTabRef.current.style.transform = "translate(100%, -50%)";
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
        window.dispatchEvent(new Event("shape-chat-new"));
        window.dispatchEvent(new Event("shape-chat-focus-input"));
    };

    const openPlugins = () => {
        void openSettingsWindow({ category: "agents", section: "plugins" });
    };

    const nav = (
        <nav className={cn("flex shrink-0", expanded ? "flex-row items-center gap-1" : "flex-col items-center gap-1 px-1.5")}>
            <NavItem label="New chat" icon={Compose20Regular} onClick={newChat} collapsed={!expanded} />
            <NavItem label="Plugins" icon={PuzzlePiece20Regular} onClick={openPlugins} collapsed={!expanded} />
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
            onMouseMove={(e) => {
                if (!expanded || !open || sideDragging.current) return;
                const bounds = e.currentTarget.getBoundingClientRect();
                const dist = Math.hypot(e.clientX - bounds.right, e.clientY - (bounds.top + bounds.height / 2));
                const near = dist < 128;
                setSideTabNear((prev) => (prev === near ? prev : near));
            }}
            onMouseLeave={() => {
                if (!sideDragging.current) setSideTabNear(false);
            }}
        >
        <aside
            aria-hidden={!open}
            className={cn(
                "flex h-full w-full flex-col overflow-hidden bg-panel text-text-primary",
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
                        "relative z-20 flex h-titlebar shrink-0 items-center",
                        expanded ? "justify-between pl-2 pr-2" : "justify-center px-1.5",
                    )}
                    data-chrome-leading="true"
                    style={macos && expanded ? { paddingLeft: "var(--traffic-lights-inset)" } : undefined}
                >
                    {expanded ? (
                        <div className="flex min-w-0 items-center gap-1">
                            {showHostedNav ? (
                                <div id={AGENT_SIDEBAR_BACK_SLOT} className="flex min-w-0 items-center" />
                            ) : (
                                nav
                            )}
                        </div>
                    ) : null}
                    <SidebarToggleBtn
                        open={expanded}
                        collapsed={!expanded}
                        onToggle={toggleSidebar}
                    />
                </div>

                {showHostedNav ? (
                    <div
                        id={AGENT_SIDEBAR_NAV_SLOT}
                        className="flex min-h-0 flex-1 flex-col overflow-hidden"
                        data-collapsed={expanded ? "false" : "true"}
                    />
                ) : (
                    <>
                        {expanded ? (
                            <ChatList
                                onNewChat={() => {
                                    window.dispatchEvent(new Event("shape-chat-new"));
                                    window.dispatchEvent(new Event("shape-chat-focus-input"));
                                }}
                            />
                        ) : (
                            <>
                                {nav}
                                <div className="min-h-0 flex-1" />
                            </>
                        )}
                    </>
                )}

                <div
                    className={cn(
                        "mt-auto shrink-0",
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
                            <div className="flex items-center">
                                <AccountMenuButton
                                    side="top"
                                    align="start"
                                    chevron={false}
                                    showName
                                    avatarSize={22}
                                    className="h-10 min-w-0 flex-1 justify-start gap-2 px-1.5"
                                />
                                <ChromeIconButton
                                    label="Settings"
                                    onClick={() => void openSettingsWindow()}
                                    side="top"
                                >
                                    <Icon icon={Settings24Regular} />
                                </ChromeIconButton>
                            </div>
                        </>
                    ) : (
                        <NavItem
                            label="Settings"
                            icon={Settings24Regular}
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
                    className={cn(
                        "absolute top-1/2 right-0 z-40 flex h-11 w-4 cursor-col-resize items-center justify-center",
                        "transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                        sideTabNear || sideResizing ? "opacity-100" : "opacity-0",
                    )}
                    style={{ transform: "translate(100%, -50%)" }}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        sideDragging.current = true;
                        setSideResizing(true);
                        setSideTabNear(true);
                        document.body.style.cursor = "col-resize";
                        document.body.style.userSelect = "none";
                    }}
                >
                    <span
                        className={cn(
                            "block w-[3px] rounded-full bg-text-muted/55 shadow-[0_1px_1px_rgba(0,0,0,0.45)]",
                            "transition-[height,background-color] duration-150",
                            sideResizing ? "h-9 bg-text-primary/80" : "h-7",
                        )}
                    />
                </button>
            ) : null}
        </div>
        </>
    );
}
