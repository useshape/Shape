"use client";

import { Folder, PanelLeft, PanelRight, Sparkle } from "@coolicons/react";

import { type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";

import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { useShapeAuth } from "@/lib/cloud/store";
import { dashboardUrl } from "@/lib/cloud/api";
import { commands } from "@/lib/backend/commands";
import { WindowControlsSpacer } from "@/features/agent/workbench/titlebar/ui/window-controls";
import { useChromeKind } from "@/lib/ui/chrome-platform";
export const AGENT_TABS_SLOT = "shape-agent-tabs";
export const AGENT_CHROME_ACTIONS_SLOT = "shape-agent-chrome-actions";
export const AGENT_SIDEBAR_BACK_SLOT = "shape-agent-sidebar-back";
export const AGENT_SIDEBAR_HISTORY_SLOT = "shape-agent-sidebar-history";

export function GetPlusButton({ className }: { className?: string }) {
    const auth = useShapeAuth();
    if (!auth.loggedIn || auth.offline || auth.tier !== "free") return null;
    return (
        <button
            type="button"
            className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-[#3a3148] px-2.5 text-sm font-medium text-[#c084fc] transition-colors hover:bg-[#463a58] hover:text-[#d8b4fe]",
                className,
            )}
            onClick={() =>
                void commands.openUrlExternal(`${dashboardUrl()}/settings/billing`)
            }
        >
            <Icon icon={Sparkle} />
            Get Plus
        </button>
    );
}

function chromeChipClass(shape: "icon" | "pill", collapsed?: boolean) {
    return cn(
        "bg-transparent",
        shape === "pill" && "pointer-events-auto flex h-8 items-center overflow-hidden",
        shape === "icon" && [
            "flex shrink-0 items-center justify-center rounded-md text-text-muted press-spring",
            "hover:bg-panel-hover hover:text-text-primary",
            "disabled:pointer-events-none disabled:text-text-disabled",
            collapsed ? "size-8 [--icon-size:14px]" : "size-8 [--icon-size:16px]",
        ],
    );
}

export function ChromePill({ className, children }: { className?: string; children: ReactNode }) {
    return (
        <div className={cn(chromeChipClass("pill"), className)} data-no-drag>
            {children}
        </div>
    );
}

export function ChromeIconButton({
    label,
    onClick,
    disabled,
    active,
    collapsed,
    plain,
    square,
    side,
    children,
}: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    active?: boolean;
    collapsed?: boolean;
    /** Icon only, so it can sit inside a shared rounded group. */
    plain?: boolean;
    square?: boolean;
    side?: "top" | "right" | "bottom" | "left";
    children: ReactNode;
}) {
    return (
        <Tooltip content={label} side={side ?? (collapsed ? "right" : "bottom")} delayDuration={80}>
            <button
                type="button"
                aria-label={label}
                aria-pressed={active}
                disabled={disabled}
                onClick={onClick}
                className={cn(
                    plain
                        ? "flex size-8 shrink-0 items-center justify-center text-text-muted press-spring [--icon-size:14px] hover:bg-panel-hover hover:text-text-primary disabled:pointer-events-none disabled:text-text-disabled"
                        : chromeChipClass("icon", collapsed),
                    "rounded-md",
                    active && "text-text-primary",
                )}
            >
                {children}
            </button>
        </Tooltip>
    );
}

export function AgentChrome({
    rightOpen,
    onToggleRight,
    canToggleRight = true,
    showRightToggle = true,
    padWindowControls = false,
    sidebarOpen = true,
    onToggleSidebar,
}: {
    rightOpen: boolean;
    onToggleRight: () => void;
    canToggleRight?: boolean;
    showRightToggle?: boolean;
    padWindowControls?: boolean;
    sidebarOpen?: boolean;
    onToggleSidebar?: () => void;
}) {
    const macos = useChromeKind() === "macos";
    const rightToggle = showRightToggle && !rightOpen ? (
        <ChromeIconButton
            label={rightOpen ? "Hide panel" : "Show panel"}
            disabled={!canToggleRight}
            active={rightOpen}
            onClick={onToggleRight}
        >
            <Icon icon={PanelRight} />
        </ChromeIconButton>
    ) : null;
    const sidebarButton = onToggleSidebar && !sidebarOpen ? (
        <ChromeIconButton label="Show sidebar" onClick={onToggleSidebar}>
            <Icon icon={PanelLeft} />
        </ChromeIconButton>
    ) : null;
    return (
        <div
            className="relative z-30 flex h-titlebar shrink-0 items-stretch overflow-hidden bg-transparent"
            data-tauri-drag-region
            data-chrome-leading="false"
            style={macos ? { paddingLeft: sidebarOpen ? 0 : "var(--traffic-lights-inset)" } : undefined}
        >
            <div
                className={cn(
                    "relative z-10 flex h-full min-w-0 flex-1 items-center gap-1",
                    sidebarOpen ? "pl-3" : "pl-2",
                )}
            >
                {onToggleSidebar && !sidebarOpen ? (
                    <div className="shrink-0" data-no-drag>
                        {sidebarButton}
                    </div>
                ) : null}
                <div
                    id={AGENT_TABS_SLOT}
                    data-tauri-drag-region
                    className="flex min-w-0 flex-1 items-center justify-start overflow-hidden"
                />
            </div>

            <div className="relative z-30 ml-auto flex shrink-0 items-center gap-2 px-1" data-no-drag>
                <div id={AGENT_CHROME_ACTIONS_SLOT} className="flex items-center gap-2" />
                {rightToggle}
                {padWindowControls && !macos ? <WindowControlsSpacer /> : null}
            </div>
        </div>
    );
}

export function SidebarToggleBtn({
    open,
    onToggle,
    collapsed,
}: {
    open: boolean;
    onToggle: () => void;
    collapsed?: boolean;
}) {
    return (
        <ChromeIconButton
            label={open ? "Hide sidebar" : "Show sidebar"}
            onClick={onToggle}
            collapsed={collapsed}
            square
        >
            <PanelLeft size={16} />
        </ChromeIconButton>
    );
}

export function FolderSwitchBtn({
    folder,
    collapsed,
}: {
    folder?: string | null;
    collapsed?: boolean;
}) {
    const label = folder?.trim() || "Open folder";
    return (
        <ChromeIconButton
            label={label}
            onClick={() => window.dispatchEvent(new Event("shape-open-project-pick"))}
            collapsed={collapsed}
            square
        >
            <Folder size={16} />
        </ChromeIconButton>
    );
}
