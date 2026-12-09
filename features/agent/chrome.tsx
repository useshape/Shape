"use client";

import { PanelLeft20Filled } from "@fluentui/react-icons/headless/svg/panel-left";
import { PanelRight20Filled } from "@fluentui/react-icons/headless/svg/panel-right";
import { Sparkle20Filled } from "@fluentui/react-icons/headless/svg/sparkle";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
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
            <Icon icon={Sparkle20Filled} />
            Get Plus
        </button>
    );
}

/** Shared top-bar chip. Icon toggles are circles; the breadcrumb is the same surface as a pill. */
function chromeChipClass(shape: "icon" | "pill", collapsed?: boolean) {
    return cn(
        "rounded-full bg-surface-5 border border-border/20",
        shape === "pill" && "pointer-events-auto flex h-12 items-center overflow-hidden px-3",
        shape === "icon" && [
            "flex shrink-0 items-center justify-center text-text-muted press-spring",
            "hover:bg-panel-hover hover:text-text-primary",
            "disabled:pointer-events-none disabled:text-text-disabled",
            collapsed ? "size-9" : "size-12",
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
    side,
    children,
}: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    active?: boolean;
    collapsed?: boolean;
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
                className={cn(chromeChipClass("icon", collapsed), active && "text-text-primary")}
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
    onSidebarHoverStart,
    onSidebarHoverEnd,
}: {
    rightOpen: boolean;
    onToggleRight: () => void;
    canToggleRight?: boolean;
    showRightToggle?: boolean;
    padWindowControls?: boolean;
    sidebarOpen?: boolean;
    onToggleSidebar?: () => void;
    onSidebarHoverStart?: () => void;
    onSidebarHoverEnd?: () => void;
}) {
    const macos = useChromeKind() === "macos";
    const [panelSlot, setPanelSlot] = useState<HTMLElement | null>(null);
    useEffect(() => {
        if (!rightOpen) {
            setPanelSlot(null);
            return;
        }
        const find = () => document.getElementById("shape-workspace-chrome");
        setPanelSlot(find());
        const id = window.setInterval(() => {
            const el = find();
            if (el) {
                setPanelSlot(el);
                window.clearInterval(id);
            }
        }, 40);
        const stop = window.setTimeout(() => window.clearInterval(id), 1500);
        return () => {
            window.clearInterval(id);
            window.clearTimeout(stop);
        };
    }, [rightOpen]);
    const rightToggle = showRightToggle ? (
        <ChromeIconButton
            label={rightOpen ? "Hide panel" : "Show panel"}
            disabled={!canToggleRight}
            active={rightOpen}
            onClick={onToggleRight}
        >
            <Icon icon={PanelRight20Filled} />
        </ChromeIconButton>
    ) : null;
    const sidebarButton = onToggleSidebar && !sidebarOpen ? (
        <ChromeIconButton label="Show sidebar" onClick={onToggleSidebar}>
            <Icon icon={PanelLeft20Filled} />
        </ChromeIconButton>
    ) : null;
    const parkInPanel = Boolean(panelSlot);
    return (
        <div
            className="relative z-30 flex h-titlebar shrink-0 items-stretch overflow-hidden bg-transparent transition-[padding] duration-[420ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
            data-tauri-drag-region
            data-chrome-leading="false"
            style={macos ? { paddingLeft: sidebarOpen ? 0 : "var(--traffic-lights-inset)" } : undefined}
        >
            {onToggleSidebar ? (
                <div
                    data-sidebar-peek-toggle=""
                    className={cn(
                        "relative z-10 flex h-full shrink-0 items-center justify-center overflow-hidden transition-[width,opacity,padding] duration-[420ms] ease-[cubic-bezier(0.16,1,0.3,1)]",
                        sidebarOpen || parkInPanel ? "w-0 p-0 opacity-0" : "w-16 opacity-100",
                    )}
                    data-no-drag
                    onMouseEnter={onSidebarHoverStart}
                    onMouseLeave={onSidebarHoverEnd}
                >
                    {parkInPanel ? null : sidebarButton}
                </div>
            ) : null}
            <div
                id={AGENT_TABS_SLOT}
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-6"
            />

            <div className="relative z-30 ml-auto flex shrink-0 items-center gap-0.5 px-1" data-no-drag>
                <div id={AGENT_CHROME_ACTIONS_SLOT} className="flex items-center gap-0.5" />
                {panelSlot
                    ? createPortal(
                        <div
                            className="flex items-center gap-1"
                            onMouseEnter={onSidebarHoverStart}
                            onMouseLeave={onSidebarHoverEnd}
                        >
                            {sidebarButton}
                            {rightToggle}
                        </div>,
                        panelSlot,
                    )
                    : rightToggle}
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
        >
            <Icon icon={PanelLeft20Filled} />
        </ChromeIconButton>
    );
}
