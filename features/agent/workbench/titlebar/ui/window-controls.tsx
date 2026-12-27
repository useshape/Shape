"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { TRAFFIC_LIGHTS_INSET, WINDOWS_CONTROLS_WIDTH, useChromeKind } from "@/lib/ui/chrome-platform";
import { TrafficLights } from "./traffic-lights";
import { Icon } from "@/components/ui/icon";

function WindowGlyph({ children }: { children: ReactNode }) {
    return <Icon size={10}><svg viewBox="0 0 10 10">{children}</svg></Icon>;
}

export function IconMinimize() {
    return (
        <WindowGlyph>
            <path d="M0 5H10" stroke="currentColor" strokeWidth="1" fill="none" />
        </WindowGlyph>
    );
}

export function IconMaximize() {
    return (
        <WindowGlyph>
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" fill="none" />
        </WindowGlyph>
    );
}

export function IconRestore() {
    return (
        <WindowGlyph>
            <path d="M2.5 2.5V0.5H9.5V7.5H7.5" stroke="currentColor" strokeWidth="1" fill="none" />
            <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" strokeWidth="1" fill="none" />
        </WindowGlyph>
    );
}

export function IconClose() {
    return (
        <WindowGlyph>
            <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1" fill="none" />
        </WindowGlyph>
    );
}

const CONTROLS_WIDTH = WINDOWS_CONTROLS_WIDTH;

function WindowControlButtons({
    isMaximized,
    onMinimize,
    onToggleMaximize,
    onClose,
}: {
    isMaximized: boolean;
    onMinimize: () => void;
    onToggleMaximize: () => void;
    onClose: () => void;
}) {
    return (
        <>
            <button
                type="button"
                aria-label="Minimize"
                className="control-button flex h-full w-[46px] cursor-default items-center justify-center transition-colors hover:bg-panel-hover active:bg-panel-active"
                onClick={onMinimize}
            >
                <IconMinimize />
            </button>
            <button
                type="button"
                aria-label={isMaximized ? "Restore" : "Maximize"}
                className="control-button flex h-full w-[46px] cursor-default items-center justify-center transition-colors hover:bg-panel-hover active:bg-panel-active"
                onClick={onToggleMaximize}
            >
                {isMaximized ? <IconRestore /> : <IconMaximize />}
            </button>
            <button
                type="button"
                aria-label="Close"
                className="control-button close-button flex h-full w-[46px] cursor-default items-center justify-center transition-colors hover:bg-[#e81123] hover:text-white active:bg-[#b00d1b]"
                onClick={onClose}
            >
                <IconClose />
            </button>
        </>
    );
}

export function WindowControlsSpacer({ side = "trailing" }: { side?: "leading" | "trailing" }) {
    const chrome = useChromeKind();
    const width =
        side === "leading"
            ? chrome === "macos"
                ? TRAFFIC_LIGHTS_INSET
                : 0
            : chrome === "macos"
              ? 0
              : CONTROLS_WIDTH;
    return (
        <div
            className="h-full shrink-0"
            style={{ width }}
            aria-hidden
        />
    );
}

export function WindowControls({
    isMaximized,
    onMinimize,
    onToggleMaximize,
    onClose,
    surface = "panel",
    spacer = true,
    floating = true,
}: {
    isMaximized: boolean;
    onMinimize: () => void;
    onToggleMaximize: () => void;
    onClose: () => void;
    /** Match the panel the controls sit on. */
    surface?: "chrome" | "panel" | "sidebar";
    spacer?: boolean;
    floating?: boolean;
}) {
    const chrome = useChromeKind();
    const [host, setHost] = useState<HTMLElement | null>(null);
    useEffect(() => {
        setHost(document.body);
    }, []);

    if (chrome === "macos") {
        return (
            <>
                {spacer ? <WindowControlsSpacer side="trailing" /> : null}
                <TrafficLights
                    isMaximized={isMaximized}
                    onMinimize={onMinimize}
                    onToggleMaximize={onToggleMaximize}
                    onClose={onClose}
                />
            </>
        );
    }

    const buttons = (
        <WindowControlButtons
            isMaximized={isMaximized}
            onMinimize={onMinimize}
            onToggleMaximize={onToggleMaximize}
            onClose={onClose}
        />
    );

    const bg =
        surface === "sidebar" ? "bg-transparent" : surface === "chrome" ? "bg-transparent" : "bg-transparent";

    /** Same layer as Radix overlays (document.body) so blur cannot cover these. */
    const floatingEl = floating ? (
        <div
            className={cn(
                "titlebar-window-controls pointer-events-auto fixed top-0 right-0 isolate z-titlebar-controls flex h-titlebar shrink-0 items-stretch",
                bg,
            )}
            data-no-drag
        >
            {buttons}
        </div>
    ) : null;

    return (
        <>
            {spacer ? <WindowControlsSpacer /> : null}
            {floatingEl ? (host ? createPortal(floatingEl, host) : floatingEl) : null}
        </>
    );
}
