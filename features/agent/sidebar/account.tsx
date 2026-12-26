"use client";

import { GitPullRequest, Settings } from "@coolicons/react";
import { openSettingsWindow } from "@/lib/window/open-settings";
import { Button } from "@/components/ui/button";

/** Footer actions when the account control lives in the sidebar header. */
export function AccountRow() {
    return (
        <div className="flex h-10 items-center justify-end gap-1.5 px-2">
            <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => window.dispatchEvent(new Event("shape-open-pull-requests"))}
                className="size-7 shrink-0 rounded-md text-text-muted hover:text-text-primary"
                aria-label="Pull requests"
            >
                <GitPullRequest size={16} />
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => void openSettingsWindow()}
                className="size-7 shrink-0 rounded-md text-text-muted hover:text-text-primary"
                aria-label="Settings"
            >
                <Settings size={16} />
            </Button>
        </div>
    );
}
