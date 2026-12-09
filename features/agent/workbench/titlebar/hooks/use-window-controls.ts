"use client";

import { useEffect, useState } from "react";
import type { Window } from "@tauri-apps/api/window";
import { CHROME_SYNC_QUIET_MS, createTrailingSync } from "@/lib/ui/chrome-sync";
import { isTauriRuntime } from "@/lib/window/tauri-window";

/**
 * Close behavior:
 * - Main → close secondary windows, then quit the app.
 * - Other secondary windows → close that window only.
 */
async function closeAppOrWindow(appWindow: Window) {
    try {
        if (appWindow.label === "main") {
            const { getAllWindows } = await import("@tauri-apps/api/window");
            const windows = await getAllWindows();
            await Promise.all(
                windows
                    .filter((w) => w.label !== "main")
                    .map((w) => w.close().catch(() => undefined)),
            );
            const { exit } = await import("@tauri-apps/plugin-process");
            await exit(0);
            return;
        }
    } catch {
        // Fall through to close current window.
    }
    await appWindow.close();
}

export function useWindowControls() {
    const [isMaximized, setIsMaximized] = useState(false);
    const [appWindow, setAppWindow] = useState<Window | null>(null);

    useEffect(() => {
        if (!isTauriRuntime()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        let syncLater = () => {};
        const trailing = createTrailingSync(CHROME_SYNC_QUIET_MS, () => {
            syncLater();
        });

        void import("@tauri-apps/api/window").then(async (module) => {
            const win = module.getCurrentWindow();
            if (disposed) return;
            setAppWindow(win);
            const syncChrome = async () => {
                const maximized = await win.isMaximized();
                const fullscreen = await win.isFullscreen().catch(() => false);
                if (disposed) return;
                setIsMaximized(maximized);
                document.documentElement.toggleAttribute(
                    "data-window-maximized",
                    maximized || fullscreen,
                );
            };
            syncLater = () => {
                void syncChrome();
            };
            await syncChrome();
            if (disposed) return;
            const stop = await win.listen("tauri://resize", () => {
                trailing.ping();
            });
            if (disposed) {
                stop();
                return;
            }
            unlisten = stop;
        });

        return () => {
            disposed = true;
            trailing.cancel();
            unlisten?.();
        };
    }, []);

    return {
        isMaximized,
        minimize: () => void appWindow?.minimize(),
        toggleMaximize: async () => {
            if (!appWindow) return;
            const maximized = await appWindow.isMaximized();
            if (maximized) await appWindow.unmaximize();
            else await appWindow.maximize();
            setIsMaximized(!maximized);
        },
        close: () => {
            if (appWindow) void closeAppOrWindow(appWindow);
        },
        closeWindow: () => {
            if (appWindow) void closeAppOrWindow(appWindow);
        },
    };
}
