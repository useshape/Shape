"use client";

import { useEffect, useState } from "react";
import { commands } from "@/lib/backend";

const BACKUP_POLL_MS = 60000;

export function useGitBranch(projectPath: string | null | undefined) {
    const [branch, setBranch] = useState<{ path: string; name: string } | null>(null);

    useEffect(() => {
        if (!projectPath) return;
        let revision = 0;

        const update = async () => {
            const request = ++revision;
            try {
                const name = await commands.gitCurrentBranch(projectPath);
                if (request === revision) {
                    setBranch((current) => current?.path === projectPath && current.name === name
                        ? current : { path: projectPath, name });
                }
            } catch {
                if (request === revision) setBranch(null);
            }
        };

        void update();
        const onGitRefresh = () => { void update(); };
        window.addEventListener("shape-git-refresh", onGitRefresh);
        const id = setInterval(update, BACKUP_POLL_MS);
        return () => {
            revision++;
            window.removeEventListener("shape-git-refresh", onGitRefresh);
            clearInterval(id);
        };
    }, [projectPath]);

    return branch && branch.path === projectPath ? branch.name : null;
}
