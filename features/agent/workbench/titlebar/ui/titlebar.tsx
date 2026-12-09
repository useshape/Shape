"use client";

import { ChevronLeft20Regular } from "@fluentui/react-icons/headless/svg/chevron-left";


import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Icon } from "@/components/ui/icon";

import { useProjectState } from "@/lib/backend";
import { useKeyboardShortcuts } from "@/lib/ui/shortcuts";
import type { TitlebarProps } from "../types";
import { createMenuActionHandler } from "../menu-actions";
import { useWindowControls } from "../hooks/use-window-controls";
import { useRepoHistory } from "../hooks/use-repo-history";
import { useEditorBuffer } from "../hooks/use-editor-buffer";
import { TitlebarMenubar } from "../ui/app-menu";
import { WindowControls } from "../ui/window-controls";
import { TitlebarUpdateButton } from "../ui/update-button";
import { GIT_WINDOW_TITLE_SLOT } from "@/features/git/ui/manager/chrome";
import { CHROME_SYNC_QUIET_MS, createTrailingSync } from "@/lib/ui/chrome-sync";

// logo.svg is 46x56 — width must scale with height to avoid Next Image's
// aspect-ratio warning (and the visual squish into a square icon).
const LOGO_ASPECT_RATIO = 46 / 56;

export default function Titlebar({ onboarding, settings, focus, title, onBack }: TitlebarProps) {
    useKeyboardShortcuts();

    const { active_file, project_path, open_files } = useProjectState();
    const isCompact = Boolean(onboarding || settings);
    const isFocus = Boolean(focus);
    const [windowWidth, setWindowWidth] = useState(1200);

    const { isMaximized, minimize, toggleMaximize, close, closeWindow } = useWindowControls();
    const { repoHistory, clearHistory } = useRepoHistory(project_path);
    const { readLatestContent } = useEditorBuffer();

    const handleMenuClick = useMemo(
        () =>
            createMenuActionHandler({
                projectPath: project_path,
                activeFile: active_file,
                openFiles: open_files,
                readLatestContent,
                closeWindow,
            }),
        [project_path, active_file, open_files, readLatestContent, closeWindow],
    );

    useEffect(() => {
        setWindowWidth(window.innerWidth);
        const trailing = createTrailingSync(CHROME_SYNC_QUIET_MS, () => {
            setWindowWidth(window.innerWidth);
        });
        const onResize = () => trailing.ping();
        window.addEventListener("resize", onResize);
        return () => {
            trailing.cancel();
            window.removeEventListener("resize", onResize);
        };
    }, []);

    useEffect(() => {
        const onSaveAll = () => void handleMenuClick("Save All");
        window.addEventListener("save-all-request", onSaveAll);
        return () => window.removeEventListener("save-all-request", onSaveAll);
    }, [handleMenuClick]);

    return (
        <div
            className="titlebar-container relative flex h-titlebar w-full shrink-0 select-none items-center bg-background text-sm font-normal leading-none text-text-primary transition-[background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
            data-tauri-drag-region
            data-chrome-leading="true"
        >
            <div className="titlebar-left relative z-20 flex shrink-0 items-center" data-no-drag>
                {!isCompact ? (
                    <>
                        <div className="flex shrink-0 items-center">
                            <div className="window-appicon flex h-full w-5 ml-3 shrink-0 items-center justify-center">
                                <Image
                                    src="/logos/logo.svg"
                                    alt="Logo"
                                    width={Math.round(16 * LOGO_ASPECT_RATIO)}
                                    height={16}
                                    className="logo-invert rounded-sm"
                                />
                            </div>
                        </div>
                        {!isFocus ? (
                            <TitlebarMenubar
                                windowWidth={windowWidth}
                                onAction={(label) => void handleMenuClick(label)}
                                repoHistory={repoHistory}
                                onClearHistory={clearHistory}
                            />
                        ) : null}
                    </>
                ) : isCompact ? (
                    <div className="relative z-20 flex h-full shrink-0 items-center">
                        <div className="window-appicon flex h-full w-11 shrink-0 items-center justify-center">
                            <Image
                                src="/logos/logo.svg"
                                alt="Logo"
                                width={Math.round(16 * LOGO_ASPECT_RATIO)}
                                height={16}
                                className="logo-invert rounded-sm"
                            />
                        </div>
                        {title === "Git" ? (
                            <div
                                id={GIT_WINDOW_TITLE_SLOT}
                                className="flex min-w-0 items-center pr-2"
                            />
                        ) : title ? (
                            <span className="pr-2 text-sm font-normal text-text-primary">{title}</span>
                        ) : null}
                    </div>
                ) : title ? (
                    <div className="flex items-center gap-1 px-4 text-sm font-normal text-text-primary">
                        {onBack && (
                            <button
                                type="button"
                                onClick={onBack}
                                className="-ml-2 -mt-0.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded text-text-muted transition-colors hover:bg-panel-hover hover:text-text-primary"
                            >
                                <Icon icon={ChevronLeft20Regular} />
                            </button>
                        )}
                        <span>{title}</span>
                    </div>
                ) : null}
            </div>

            <div className="pointer-events-none min-w-0 flex-1" aria-hidden />

            <div className="titlebar-right relative z-20 flex h-full shrink-0 items-center gap-0.5 px-1" data-no-drag>
                {isFocus ? null : <TitlebarUpdateButton />}
                <WindowControls
                    isMaximized={isMaximized}
                    onMinimize={minimize}
                    onToggleMaximize={() => void toggleMaximize()}
                    onClose={close}
                />
            </div>
        </div>
    );
}
