import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { providerIcon, providerLabel } from "@/lib/ui/provider-icon";

async function render(node: React.ReactNode): Promise<{ host: HTMLDivElement; root: Root }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(node);
    });
    return { host, root };
}

describe("provider marks", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(() => {
        if (root && host) act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it("uses the Shape mark for Auto, including the legacy openrouter id", async () => {
        expect(providerLabel("auto")).toBe("Shape");
        expect(providerLabel("openrouter/auto")).toBe("Shape");

        const view = await render(<>{providerIcon("auto", 16)}</>);
        root = view.root;
        host = view.host;

        expect(host.querySelector("img")?.getAttribute("src")).toBe("/logos/logo.svg");
    });

    it("keeps a named provider on its own mark", () => {
        expect(providerLabel("deepseek/deepseek-v4-flash")).toBe("DeepSeek");
        expect(providerLabel("anthropic/claude-sonnet-5.5")).toBe("Anthropic");
    });
});
