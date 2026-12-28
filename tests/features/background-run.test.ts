import { afterEach, expect, it, vi } from "vitest";

const { listen, invoke } = vi.hoisted(() => ({ listen: vi.fn(), invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/backend", () => ({ getProjectPath: () => "/project" }));
vi.mock("@/lib/settings", () => ({ resolveDefaultTerminalShell: () => "bash" }));

import { ensureBackgroundRun, getLastPreviewReadyUrl, stopBackgroundRun } from "@/features/terminal/background-run";

afterEach(async () => {
    await stopBackgroundRun();
    listen.mockReset();
    invoke.mockReset();
});

it("retains a ready event received before the spawn response", async () => {
    let ready!: (event: { payload: { id: number; url: string } }) => void;
    let finishSpawn!: (id: number) => void;
    listen.mockImplementation(async (name: string, callback: typeof ready) => {
        if (name === "preview-ready" && !ready) ready = callback;
        return vi.fn();
    });
    invoke.mockImplementation((command: string) => command === "pty_spawn_run"
        ? new Promise<number>((resolve) => { finishSpawn = resolve; })
        : Promise.resolve());
    const pending = ensureBackgroundRun("npm run dev");
    while (!finishSpawn) await Promise.resolve();
    ready({ payload: { id: 42, url: "http://localhost:3000" } });
    finishSpawn(42);
    await pending;
    expect(getLastPreviewReadyUrl()).toBe("http://localhost:3000");
});

it("cleans up an early listener if spawning fails", async () => {
    const dispose = vi.fn();
    listen.mockResolvedValue(dispose);
    invoke.mockRejectedValue(new Error("spawn failed"));
    await expect(ensureBackgroundRun("npm run dev")).rejects.toThrow("spawn failed");
    expect(dispose).toHaveBeenCalledOnce();
});
