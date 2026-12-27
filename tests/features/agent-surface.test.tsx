import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { MessageRenderer } from "@/features/chat/ui/md/renderer";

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

describe("browse stays off the chat surface", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(() => {
        if (root && host) act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it("does not show a live browser preview card", async () => {
        const view = await render(
            <MessageRenderer
                content={'<browse_session id="live" status="controlling" url="https://useshape.org" title="Shape">{"image":"data:image/png;base64,abc"}</browse_session>'}
                skipSubagentSync
            />,
        );
        root = view.root;
        host = view.host;
        expect(host.querySelector("img")).toBeNull();
        expect(host.textContent || "").not.toContain("useshape.org");
        expect(host.innerHTML).not.toContain("browse_session");
    });

    it("does not show a project svg that was only read", async () => {
        const view = await render(
            <MessageRenderer
                content={'<generated_image media_id="fav-1" name="favicon.svg"></generated_image>'}
                skipSubagentSync
            />,
        );
        root = view.root;
        host = view.host;
        expect(host.querySelector("img")).toBeNull();
        expect(host.innerHTML).not.toContain("favicon.svg");
    });
});
