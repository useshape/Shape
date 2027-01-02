"use client";

import { WebviewWindow } from "@/lib/tauri/client-api";
import { isMainTauriWindow, isTauriRuntime } from "@/lib/window/tauri-window";

/** Secondary windows send navigation to the existing workbench. */
export async function openSettingsWindow(options?: {
    category?: string;
    section?: string;
    path?: string;
}) {
    if (typeof window === "undefined") return;
    const params = options?.path ? new URL(options.path, window.location.href).searchParams : null;
    const detail = {
        type: "settings" as const,
        category: options?.category ?? params?.get("category") ?? undefined,
        section: options?.section ?? params?.get("section") ?? undefined,
    };

    if (!isTauriRuntime() || await isMainTauriWindow()) {
        window.dispatchEvent(new CustomEvent("shape-agent-overlay", { detail }));
        return;
    }
    try {
        const main = await WebviewWindow.getByLabel("main");
        if (!main) throw new Error("Open the main window to manage settings.");
        await main.emitTo("main", "shape-open-settings", detail);
        await main.show();
        await main.setFocus();
    } catch (error) {
        const { notify } = await import("@/features/notifications");
        notify.error("Settings", error instanceof Error ? error.message : String(error));
    }
}
