import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Folder } from "@coolicons/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Icon } from "@/components/ui/icon";

const REGULAR_FOLDER = "M12 6H19C20.10457 6 21 6.89543 21 8V18C21 19.10457 20.10457 20 19 20H5C3.89543 20 3 19.10457 3 18V6C3 4.89543 3.89543 4 5 4H10L12 6";
const ROUND_FOLDER = "M12 6H17C19.20914 6 21 7.79086 21 10V16C21 18.20914 19.20914 20 17 20H7C4.79086 20 3 18.20914 3 16V6C3 4.89543 3.89543 4 5 4H10L12 6";

async function render(node: React.ReactNode): Promise<{ host: HTMLDivElement; root: Root }> {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
        root.render(node);
    });
    return { host, root };
}

describe("Icon radius", () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(() => {
        if (root && host) act(() => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it("uses the regular Coolicons set by default", async () => {
        ({ host, root } = await render(<Icon icon={Folder} />));
        expect(host.querySelector("path")?.getAttribute("d")).toBe(REGULAR_FOLDER);
    });

    it("can render the round Coolicons set", async () => {
        ({ host, root } = await render(<Icon icon={Folder} radius="round" />));
        await vi.waitFor(() => {
            expect(host?.querySelector("path")?.getAttribute("d")).toBe(ROUND_FOLDER);
        });
    });
});
