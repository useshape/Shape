import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { ActionLine } from "@/features/chat/ui/blocks/action-line";

async function render(node: React.ReactNode): Promise<{ host: HTMLDivElement; root: Root }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(node);
    });
    return { host, root };
}

describe("tool call arrows", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(() => {
        if (root && host) act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it("hides the chevron until the row is hovered", async () => {
        const view = await render(
            <ActionLine action="Read" detail="app.ts">
                <p>body</p>
            </ActionLine>,
        );
        root = view.root;
        host = view.host;
        const chevron = host.querySelector("svg");
        expect(chevron).not.toBeNull();
        expect(chevron?.getAttribute("class") || "").toContain("opacity-0");
        expect(chevron?.getAttribute("class") || "").toContain("group-hover/line:opacity-100");
    });
});
