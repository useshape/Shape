"use client";

import { createContext, createElement, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/** Visible window shell. Overlays must mount here or they paint on the transparent HWND. */
export function getOverlayRoot(): HTMLElement | undefined {
    if (typeof document === "undefined") return undefined;
    return (
        document.getElementById("shape-overlays")
        ?? document.getElementById("shape-workbench")
        ?? document.getElementById("shape-settings")
        ?? document.getElementById("shape-popout")
        ?? document.body
    );
}

const OverlayRootContext = createContext<HTMLElement | undefined>(undefined);

export function OverlayRootProvider({
    value,
    children,
}: {
    value: HTMLElement | undefined;
    children: ReactNode;
}) {
    return createElement(OverlayRootContext.Provider, { value }, children);
}

export function useOverlayRoot(): HTMLElement | undefined {
    const override = useContext(OverlayRootContext);
    const [node, setNode] = useState<HTMLElement | undefined>(undefined);
    useEffect(() => {
        setNode(getOverlayRoot());
    }, []);
    return override ?? node;
}

export function useDialogFocusReturn() {
    const opener = useRef<{ element: HTMLElement; menuTrigger: HTMLElement | null } | null>(null);
    return {
        capture() {
            const active = document.activeElement;
            const triggerId = active?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
            opener.current = active instanceof HTMLElement && active !== document.body
                ? { element: active, menuTrigger: triggerId ? document.getElementById(triggerId) : null }
                : null;
        },
        restore(event: Event) {
            const origin = opener.current;
            const target = origin?.element.isConnected ? origin.element : origin?.menuTrigger;
            if (event.defaultPrevented || !target?.isConnected) return;
            target.focus({ preventScroll: true });
            if (document.activeElement === target) event.preventDefault();
        },
    };
}
