"use client";

import { useCallback, useEffect, useState } from "react";

import { useProjectState } from "@/lib/backend";
import { openProject } from "@/features/agent";
import {
    WelcomeCloneDialog,
    WelcomeSshDialog,
} from "./welcome-dialogs";
import { WelcomeScreen, useRecentFolders } from "./welcome-screen";
import { loginGitHub } from "@/lib/github/store";
import { isTauriRuntime } from "@/lib/window/tauri-window";

/**
 * Agent window home — welcome when idle.
 * Project open is owned by Main's ProjectOpenHost (always mounted).
 */
export default function Home() {
    const { project_path } = useProjectState();
    const [cloneOpen, setCloneOpen] = useState(false);
    const [sshOpen, setSshOpen] = useState(false);
    const recentFolders = useRecentFolders();
    // Browser has no project to restore. The desktop app holds the welcome
    // screen for a moment so a reopened folder does not flash past.
    const [restoringProject, setRestoringProject] = useState(false);

    useEffect(() => {
        if (project_path || !isTauriRuntime()) {
            setRestoringProject(false);
            return;
        }
        setRestoringProject(true);
        const t = window.setTimeout(() => setRestoringProject(false), 800);
        return () => window.clearTimeout(t);
    }, [project_path]);

    const handleOpen = useCallback((path: string) => {
        void openProject(path);
    }, []);

    const dialogs = (
        <>
            <WelcomeCloneDialog
                open={cloneOpen}
                onOpenChange={setCloneOpen}
                recentFolders={recentFolders}
                onCloned={handleOpen}
            />
            <WelcomeSshDialog open={sshOpen} onOpenChange={setSshOpen} />
        </>
    );

    if (restoringProject && !project_path) {
        return (
            <div className="flex h-full items-center justify-center bg-editor text-sm text-text-muted">
                Opening project…
            </div>
        );
    }

    // Keep mounted (dialogs) while project open so welcome dialogs still work.
    if (project_path) {
        return dialogs;
    }

    return (
        <>
            <WelcomeScreen
                recentFolders={recentFolders}
                onOpenProject={handleOpen}
                onPickFolder={() => window.dispatchEvent(new Event("shape-open-project-pick"))}
                onClone={() => setCloneOpen(true)}
                onSsh={() => setSshOpen(true)}
                onConnectGitHub={() => void loginGitHub()}
            />
            {dialogs}
        </>
    );
}
