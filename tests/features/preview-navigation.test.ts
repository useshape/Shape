import { afterEach, expect, it, vi } from "vitest";

const { probePreviewUrl, rememberPreviewUrl } = vi.hoisted(() => ({
    probePreviewUrl: vi.fn(),
    rememberPreviewUrl: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/backend", () => ({ commands: { probePreviewUrl, rememberPreviewUrl } }));

import { getPreviewCurrentUrl, navigatePreview, resetPreviewState } from "@/features/preview/store";

afterEach(() => {
    resetPreviewState();
    probePreviewUrl.mockReset();
});

it("ignores an older navigation probe after a newer navigation succeeds", async () => {
    let finishFirst!: (reachable: boolean) => void;
    probePreviewUrl.mockReturnValueOnce(new Promise<boolean>((resolve) => { finishFirst = resolve; }));
    probePreviewUrl.mockResolvedValueOnce(true);
    const first = navigatePreview("localhost:3000/old");
    await navigatePreview("localhost:3000/new");
    finishFirst(true);
    await first;
    expect(getPreviewCurrentUrl()).toBe("http://localhost:3000/new");
});

it("does not restore a pending navigation after reset", async () => {
    let finish!: (reachable: boolean) => void;
    probePreviewUrl.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
    const pending = navigatePreview("localhost:3000");
    resetPreviewState();
    finish(true);
    await pending;
    expect(getPreviewCurrentUrl()).toBeNull();
});
