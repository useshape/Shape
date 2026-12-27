"use client";

import React from "react";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { useSettings } from "@/lib/settings";
import { isTauriRuntime, toggleDevTools } from "@/lib/window/tauri-window";

async function toggleFullscreen() {
    if (!isTauriRuntime()) return;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const isFs = await win.isFullscreen();
    await win.setFullscreen(!isFs);
}

function resetLayout() {
    window.dispatchEvent(new Event("shape-layout-reset"));
}

export function GlobalContextMenu({ children, workspace = false }: { children: React.ReactNode; workspace?: boolean }) {
    const settings = useSettings();
    const showDevTools = settings.developer?.enableDevTools === true;

    return (
        <ContextMenu>
            <ContextMenuTrigger id="global-context-menu" className="flex flex-col h-full w-full">
                {children}
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuItem onClick={() => window.location.reload()}>
                    Reload Window
                </ContextMenuItem>
                <ContextMenuItem onClick={() => void toggleFullscreen()}>
                    Toggle Fullscreen
                </ContextMenuItem>
                {workspace ? (
                    <ContextMenuItem onClick={resetLayout}>
                        Reset Layout
                    </ContextMenuItem>
                ) : null}
                {showDevTools ? (
                    <>
                        <ContextMenuSeparator />
                        <ContextMenuItem onClick={() => void toggleDevTools()}>
                            Developer Tools
                        </ContextMenuItem>
                    </>
                ) : null}
            </ContextMenuContent>
        </ContextMenu>
    );
}
