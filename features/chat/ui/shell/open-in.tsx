"use client";

import { ChevronDown, Code, FolderOpen } from "@coolicons/react";

import type { IconModule } from "thesvg";
import cursor from "thesvg/cursor";
import vscode from "thesvg/visual-studio-code";
import zed from "thesvg/zed";

import { useEffect } from "react";
import { Icon } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { commands, useProjectState } from "@/lib/backend";
import { commandErrorText } from "@/lib/backend/command-error";
import { notify } from "@/features/notifications";
import { Button } from "@/components/ui/button";

const OPEN_TARGETS: { id: string; label: string; icon?: IconModule }[] = [
    { id: "cursor", label: "Cursor", icon: cursor },
    { id: "zed", label: "Zed", icon: zed },
    { id: "code", label: "VS Code", icon: vscode },
    { id: "devin", label: "Devin" },
    { id: "explorer", label: "File Explorer" },
];

export function OpenInMenu({ path }: { path?: string | null } = {}) {
    const { project_path } = useProjectState();
    const target = path || project_path;

    const open = async (app: string) => {
        if (!target) {
            notify.error("Open a project first");
            return;
        }
        try {
            await commands.openInApp(app, target);
        } catch (err) {
            const label = OPEN_TARGETS.find((target) => target.id === app)?.label ?? app;
            notify.error(commandErrorText(err, `Couldn't open in ${label}`));
        }
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (t?.closest("textarea, input, [contenteditable='true']")) return;
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            if (e.key.toLowerCase() !== "o") return;
            e.preventDefault();
            void open("cursor");
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [target]);

    return (
        <DropdownMenu>
            <Tooltip content="Open in">
                <DropdownMenuTrigger asChild>
                    <Button
                        aria-label="Open in"
                        variant="outline"
                        size="sm"
                        className="px-1.5 text-sm text-text-muted hover:bg-panel-hover hover:text-text-primary"
                    >
                        <Icon brand={cursor} />
                        <span>Open</span>
                        <Icon icon={ChevronDown} className="opacity-60" />
                    </Button>
                </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="max-h-80 min-w-48 overflow-y-auto">
                {OPEN_TARGETS.map((app) => (
                    <DropdownMenuItem
                        key={app.id}
                        aria-keyshortcuts={app.id === "cursor" ? "Control+O" : undefined}
                        onSelect={() => void open(app.id)}
                    >
                        {app.icon ? <Icon brand={app.icon} /> : <Icon icon={app.id === "explorer" ? FolderOpen : Code} />}
                        <span className="flex-1">{app.label}</span>
                        {app.id === "cursor" ? (
                            <span aria-hidden="true" className="text-xs text-text-muted">Ctrl+O</span>
                        ) : null}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
