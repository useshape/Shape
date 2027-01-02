"use client";

import React, { useEffect, useLayoutEffect } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useKeyboardShortcuts } from "@/lib/ui/shortcuts";
import { LoadingProvider } from "@/features/loading/context";
import { NotificationProvider } from "@/components/ui/notification";
import { GlobalContextMenu } from "@/core/providers/menu";
import { initSettings, useSettings } from "@/lib/settings";
import { hadShapeAuthSession, useShapeAuth } from "@/lib/cloud/store";
import { installBenignErrorFilters } from "@/lib/editor/benign-errors";
import { isMainTauriWindow, isTauriRuntime } from "@/lib/window/tauri-window";
import { FilterProvider } from "@/features/git/ui/manager/filter-context";
import { SuppressNativeTooltips } from "@/components/ui/suppress-native-tooltips";
import Onboarding from "@/features/onboarding/ui/view";
import { WebviewReconnect } from "@/components/layout/webview-reconnect";
import { applyChromeDataset, useChromeKind } from "@/lib/ui/chrome-platform";
import { useOverflowFade } from "@/components/ui/overflow-fade";

const Main = dynamic(() => import("@/components/layout/main"), { ssr: false });
const Titlebar = dynamic(
    () => import("@/features/agent/workbench").then((mod) => mod.Titlebar),
    { ssr: false },
);
const ChatStreamProvider = dynamic(
    () => import("@/features/chat/lib/chat-stream-store").then((mod) => mod.ChatStreamProvider),
    { ssr: false },
);
const LoginPromptDialog = dynamic(
    () => import("@/features/agent/workbench/ui/login-prompt-dialog").then((mod) => mod.LoginPromptDialog),
    { ssr: false },
);
const CheckpointRestoreDialog = dynamic(
    () => import("@/features/chat/ui/shell/checkpoint-restore-dialog").then((mod) => mod.CheckpointRestoreDialog),
    { ssr: false },
);
const UpdateBootstrap = dynamic(
    () => import("@/features/agent/workbench/update-bootstrap").then((mod) => mod.UpdateBootstrap),
    { ssr: false },
);
const CommandPaletteBridge = dynamic(
    () => import("@/features/agent/palette").then((mod) => mod.CommandPaletteBridge),
    { ssr: false },
);
const PromoCardHost = dynamic(
    () => import("@/features/promo/host").then((mod) => mod.PromoCardHost),
    { ssr: false },
);
function pathMatches(pathname: string | null, base: string) {
    if (!pathname) return false;
    return pathname === base || pathname === `${base}/` || pathname.startsWith(`${base}/`);
}

export default function ClientLayout({ children }: { children: React.ReactNode }) {
    return <WorkspaceClientLayout>{children}</WorkspaceClientLayout>;
}

function WorkspaceClientLayout({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const auth = useShapeAuth();
    const chrome = useChromeKind();
    const language = useSettings().appearance.language;
    useEffect(() => { document.documentElement.lang = language; }, [language]);
    useOverflowFade();
    useLayoutEffect(() => {
        applyChromeDataset(document.documentElement, chrome);
    }, [chrome]);
    // Prod static export uses trailing slashes (`/settings/`); match both forms.
    const isOnboarding = pathMatches(pathname, "/onboarding");
    const isSettings = pathMatches(pathname, "/settings");
    const isBranch = pathMatches(pathname, "/branch") || pathMatches(pathname, "/git");

    const isPopout = pathMatches(pathname, "/popout");

    useEffect(() => {
        const bootstrap = async () => {
            await initSettings();
            void import("@/lib/cloud/store").then(({ initShapeAuth }) => initShapeAuth());

            const isMain = !isTauriRuntime() || await isMainTauriWindow();
            if (!isMain) return;
            void import("@/lib/telemetry").then(({ initTelemetry, captureTelemetry }) => {
                initTelemetry();
                void captureTelemetry("agent_launched");
            });
            void import("@/lib/diagnostics/watchdog").then(({ startDiagnosticsWatchdog }) => {
                startDiagnosticsWatchdog();
            });
        };

        void bootstrap();
    }, []);

    useEffect(() => {
        if (!auth.loggedIn) return;
        let cancelled = false;
        void (async () => {
            try {
                const { initGitHubAuth } = await import("@/lib/github/store");
                if (cancelled) return;
                initGitHubAuth();

                const isMain = !isTauriRuntime() || await isMainTauriWindow();
                if (!isMain || cancelled) return;

                const { syncActiveMcpServers } = await import("@/lib/mcp/registry");
                if (cancelled) return;
                await initSettings();
                if (!cancelled) await syncActiveMcpServers();
            } catch {
                /* ignore */
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [auth.loggedIn]);

    // Re-ensure benign error filters (idempotent; instrumentation-client runs earlier).
    useEffect(() => {
        installBenignErrorFilters();
    }, []);

    useEffect(() => {
        if (isOnboarding || isSettings || isBranch || isPopout) return;
        let unlisten: (() => void) | undefined;
        let cancelled = false;

        if (!isTauriRuntime()) return;

        void (async () => {
            try {
                const { getCurrentWindow } = await import("@tauri-apps/api/window");
                const { confirm } = await import("@tauri-apps/plugin-dialog");
                const win = getCurrentWindow();
                if (win.label !== "main") return;

                unlisten = await win.onCloseRequested(async (event) => {
                    const { hasGeneratingChats } = await import("@/features/chat/lib/generating-chats");
                    if (hasGeneratingChats()) {
                        event.preventDefault();
                        await win.hide();
                        return;
                    }
                    const { getProjectSnapshot, commands } = await import("@/lib/backend");
                    const dirty = getProjectSnapshot().open_files.filter((f) => f.is_dirty);
                    if (dirty.length === 0) return;

                    event.preventDefault();
                    const save = await confirm(
                        dirty.length === 1
                            ? `Save changes to ${dirty[0].name || dirty[0].path} before closing?`
                            : `Save changes to ${dirty.length} files before closing?`,
                        {
                            title: "Unsaved changes",
                            kind: "warning",
                            okLabel: "Save",
                            cancelLabel: "Don't save",
                        },
                    );

                    if (save) {
                        window.dispatchEvent(new Event("save-all-request"));
                        // Give save-all a moment; then close.
                        await new Promise((r) => setTimeout(r, 400));
                    } else {
                        const { clearDirtyBuffer } = await import("@/lib/workspace/dirty-buffers");
                        for (const f of dirty) {
                            clearDirtyBuffer(f.path);
                            void commands.markFileDirty(f.path, false);
                        }
                    }
                    if (!cancelled) await win.destroy();
                });
            } catch {
                /* browser / non-tauri */
            }
        })();

        return () => {
            cancelled = true;
            unlisten?.();
        };
    }, [isOnboarding, isSettings, isBranch, isPopout]);

    // Block the native WebView context menu without breaking Radix menus.
    // Must be bubble phase: Radix opens on the target first; capture+preventDefault
    // made Radix skip open (it ignores events that are already defaultPrevented).
    useEffect(() => {
        const blockNative = (e: Event) => {
            e.preventDefault();
        };
        window.addEventListener("contextmenu", blockNative, false);
        return () => window.removeEventListener("contextmenu", blockNative, false);
    }, []);

    useEffect(() => {
        if (isOnboarding) return;

        const init = async () => {
            if (!isTauriRuntime()) return;
            const { getCurrentWindow, getAllWindows } = await import("@tauri-apps/api/window");

            try {
                const currentWindow = getCurrentWindow();
                if (currentWindow.label !== "main") return;

                // Prefer in-app onboarding — close the legacy onboarding webview if present.
                const windows = await getAllWindows();
                const onboarding = windows.find((w: { label: string | Promise<string> }) => w.label === "onboarding");
                if (onboarding) {
                    try {
                        await onboarding.close();
                    } catch {
                        /* ignore */
                    }
                }

                const { initSettings } = await import("@/lib/settings");
                await initSettings();
                await currentWindow.show();
            } catch (e) {
                console.error("Failed to manage window flow:", e);
            }
        };
        void init();
    }, [isOnboarding]);

    if (isOnboarding) {
        return (
            <div className="w-full h-screen flex flex-col font-sans text-text-primary text-sm overflow-hidden">
                <main className="flex-1 overflow-hidden min-h-0">
                    {children}
                </main>
            </div>
        );
    }

    if (isPopout) {
        return (
            <LoadingProvider>
                <NotificationProvider>
                    <SuppressNativeTooltips />
                    <GlobalContextMenu>
                        <div
                            id="shape-popout"
                            className="relative flex h-screen w-full flex-col overflow-hidden bg-titlebar font-sans text-sm text-text-primary select-none"
                        >
                            <RequireShapeLogin>
                                <>
                                    <Titlebar focus />
                                    <main className="min-h-0 flex-1 overflow-hidden bg-editor">
                                        {children}
                                    </main>
                                    <CommandPaletteBridge />
                                </>
                            </RequireShapeLogin>
                            <div id="shape-overlays" />
                        </div>
                    </GlobalContextMenu>
                </NotificationProvider>
            </LoadingProvider>
        );
    }

    if (isSettings || isBranch) {
        const windowTitle = isBranch ? "Git" : "Settings";
        const body = (
            <div id="shape-settings" className="relative flex h-screen w-full flex-col overflow-hidden bg-background font-sans text-sm text-text-primary select-none">
                <RequireShapeLogin>
                    <>
                        <Titlebar settings title={windowTitle} />
                        <main className="min-h-0 flex-1 overflow-hidden bg-background">
                            {children}
                        </main>
                    </>
                </RequireShapeLogin>
                <div id="shape-overlays" />
            </div>
        );
        return (
            <LoadingProvider>
                <NotificationProvider>
                    <SuppressNativeTooltips />
                    <GlobalContextMenu>
                        {isBranch ? <FilterProvider>{body}</FilterProvider> : body}
                    </GlobalContextMenu>
                </NotificationProvider>
            </LoadingProvider>
        );
    }

    return (
        <LoadingProvider>
            <NotificationProvider>
                <SuppressNativeTooltips />
                <GlobalContextMenu workspace>
                    <Content>{children}</Content>
                </GlobalContextMenu>
            </NotificationProvider>
        </LoadingProvider>
    );
}

function RequireShapeLogin({ children }: { children: React.ReactNode }) {
    const auth = useShapeAuth();
    const hasAuthenticated = auth.loggedIn || hadShapeAuthSession();

    if (auth.loggedIn || auth.isLoading) return children;
    if (hasAuthenticated) {
        return (
            <>
                <div className="absolute inset-0 invisible" aria-hidden="true">
                    {children}
                </div>
                <div className="absolute inset-0 z-[80] bg-background">
                    <Onboarding />
                </div>
            </>
        );
    }
    return (
        <div className="absolute inset-0 z-[80] bg-background">
            <Onboarding />
        </div>
    );
}

function Content({ children }: { children: React.ReactNode }) {
    const auth = useShapeAuth();
    const hasAuthenticated = auth.loggedIn || hadShapeAuthSession();
    const needsLogin = !auth.loggedIn && !auth.isLoading;

    if (needsLogin && !hasAuthenticated) {
        return (
            <div
                id="shape-workbench"
                className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-background select-none"
            >
                <Onboarding />
                <WebviewReconnect />
                <div id="shape-overlays" />
            </div>
        );
    }

    return (
        <ChatStreamProvider>
            <AuthenticatedContent needsLogin={needsLogin}>{children}</AuthenticatedContent>
        </ChatStreamProvider>
    );
}

function AuthenticatedContent({
    children,
    needsLogin,
}: {
    children: React.ReactNode;
    needsLogin: boolean;
}) {
    useKeyboardShortcuts();

    return (
        <div
            id="shape-workbench"
            className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-background select-none"
        >
            <div
                className={`relative z-10 flex min-h-0 w-full flex-1 flex-col ${needsLogin ? "invisible" : ""}`}
                aria-hidden={needsLogin}
            >
                <Main>{children}</Main>
                <LoginPromptDialog />
                <CheckpointRestoreDialog />
                <UpdateBootstrap />
                <CommandPaletteBridge />
                <PromoCardHost />
            </div>
            <WebviewReconnect />
            {needsLogin ? (
                <div className="absolute inset-0 z-[80] bg-background">
                    <Onboarding />
                </div>
            ) : null}
            <div id="shape-overlays" />
        </div>
    );
}
