export const MIN_WORKSPACE_PANE = 280;

/** Width of the right pane. An open pane keeps a minimum even when the chat column is tight. */
export function workspacePaneWidth(dockMax: number, preferred: number, open: boolean): number {
    if (!open) return 0;
    const room = Number.isFinite(dockMax) ? dockMax : 0;
    const want = Number.isFinite(preferred) && preferred > 0 ? preferred : MIN_WORKSPACE_PANE;
    if (room >= MIN_WORKSPACE_PANE) return Math.min(room, Math.max(MIN_WORKSPACE_PANE, want));
    return MIN_WORKSPACE_PANE;
}

/** Opening the closed panel shows the file tree. Closing it does not change the tab. */
export function filesTabOnPanelOpen(wasOpen: boolean, open: boolean): boolean {
    return open && !wasOpen;
}