import { confirm } from "@tauri-apps/plugin-dialog";
import { hasGeneratingChats } from "@/features/chat/lib/generating-chats";
import { liveSessionIds } from "@/features/chat/lib/live-sessions";
import { commands, getProjectSnapshot } from "@/lib/backend";

/** Keep the project, active conversation and draft mounted during checkout. */
export async function switchWorkspaceBranch(repo: string, name: string, canSwitch: () => boolean) {
    const ready = () => canSwitch()
        && !hasGeneratingChats()
        && !liveSessionIds().length
        && !getProjectSnapshot().open_files.some((file) => file.is_dirty);
    if (!ready()) return;

    const files = await commands.gitStatus(repo, true);
    if (files.some((file) => file.status === "C")) {
        throw new Error("Resolve the current Git conflicts before switching branches.");
    }
    if (files.length && !await confirm(
        `Your uncommitted changes will follow you to ${name}. Git will stop if the switch would overwrite them. Your chats and drafts stay open.`,
        { title: "Switch branches?", kind: "warning", okLabel: "Switch branch", cancelLabel: "Cancel" },
    )) return;

    // A turn can start or the project can change while the dialog is open.
    if (!ready()) return;
    await commands.gitSwitchBranch(repo, name);
    window.dispatchEvent(new CustomEvent("shape-git-refresh", { detail: { branchChanged: true } }));
}
