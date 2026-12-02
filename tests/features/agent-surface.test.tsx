import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/chat/ui/blocks/activity-orb", () => ({
    WaveIn: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { BrowseChatCard } from "@/features/chat/ui/blocks/browse-frame";

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;

async function render(node: React.ReactNode): Promise<{ host: HTMLDivElement; root: Root }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(node);
    });
    return { host, root };
}

describe("browser cards the user can see", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(() => {
        if (root && host) act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it("hides an old browser that has no picture", async () => {
        const view = await render(
            <BrowseChatCard
                url="https://useshape.org"
                title="Shape"
                status="stopped"
                image=""
                mediaId="missing-shot"
                followLive={false}
            />,
        );
        root = view.root;
        host = view.host;
        expect(host.querySelector("[data-beam]")).toBeNull();
        expect(host.textContent?.trim() ?? "").toBe("");
    });

    it("does not spin the gradient after the agent has left the page", async () => {
        const view = await render(
            <BrowseChatCard
                url="https://useshape.org"
                title="Shape"
                status="stopped"
                image="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
                followLive={false}
            />,
        );
        root = view.root;
        host = view.host;
        expect(host.querySelector("img")).not.toBeNull();
        expect(host.querySelector("[data-beam]")).toBeNull();
    });
});
