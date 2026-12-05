"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { notify } from "@/features/notifications";
import { confirmRestoreCheckpoint } from "@/features/chat/ui/shell/checkpoint-restore-dialog";
import { CollectionDialog } from "@/features/agent/sidebar/collection-dialog";
import { updateSettingSection } from "@/lib/settings";

const SAMPLES: { id: string; label: string; run: () => void }[] = [
    {
        id: "palette",
        label: "Command palette",
        run: () => window.dispatchEvent(new CustomEvent("shape-command-palette", { detail: { placeholder: "Search…" } })),
    },
    {
        id: "prs",
        label: "Pull requests",
        run: () => window.dispatchEvent(new Event("shape-open-pull-requests")),
    },
    {
        id: "checkpoint",
        label: "Checkpoint confirm",
        run: () => {
            updateSettingSection("privacy", { skipCheckpointRestoreConfirm: false });
            void confirmRestoreCheckpoint(0);
        },
    },
    {
        id: "error",
        label: "Chat error",
        run: () => window.dispatchEvent(new CustomEvent("shape-dev-chat-error", {
            detail: "The model is busy. Try again in a moment.",
        })),
    },
    {
        id: "toast-info",
        label: "Info toast",
        run: () => notify.info("Index updated", "Search will use the new files."),
    },
    {
        id: "toast-warn",
        label: "Warning toast",
        run: () => notify.warning("Unsaved notes", "One note is still open in the editor."),
    },
    {
        id: "toast-error",
        label: "Error toast",
        run: () => notify.error("Couldn't delete Notes", "The request ended before the note was removed."),
    },
    {
        id: "toast-ok",
        label: "Success toast",
        run: () => notify.success("Notes deleted", "The list no longer includes that note."),
    },
];

/** Dev-only triggers for dialogs and notices that otherwise need a rare path. */
export function DevSurfaces() {
    const [deleting, setDeleting] = useState(false);
    const [collection, setCollection] = useState(false);

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setDeleting(true)}>
                    Delete confirm
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => setCollection(true)}>
                    Collection dialog
                </Button>
                {SAMPLES.map((sample) => (
                    <Button key={sample.id} type="button" variant="secondary" size="sm" onClick={sample.run}>
                        {sample.label}
                    </Button>
                ))}
            </div>
            <AlertDialog open={deleting} onOpenChange={setDeleting}>
                <AlertDialogContent sizeClassName="max-w-[420px]">
                    <AlertDialogHeader>
                        <AlertDialogTitle>Delete “Notes”?</AlertDialogTitle>
                        <AlertDialogDescription>
                            This item will be deleted immediately. You can&apos;t undo this action.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="danger" onClick={() => setDeleting(false)}>
                            Delete
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {collection ? (
                <CollectionDialog chatIds={["mock-chat-notes"]} onClose={() => setCollection(false)} />
            ) : null}
        </div>
    );
}
