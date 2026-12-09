/** Quiet period after the last resize before asking the OS if the window is maximized. */
export const CHROME_SYNC_QUIET_MS = 150;

/**
 * Window drag emits a resize on every frame. One trailing call keeps the
 * titlebar from doing IPC and a React render while the window is moving.
 */
export function createTrailingSync(delayMs: number, run: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
        ping() {
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = undefined;
                run();
            }, delayMs);
        },
        cancel() {
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
        },
    };
}
