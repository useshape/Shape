import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getIndexStatus: vi.fn(),
    updateTurnPolicy: vi.fn(),
}));

vi.mock("@/lib/backend", () => ({
    commands: {
        getIndexStatus: mocks.getIndexStatus,
        updateTurnPolicy: mocks.updateTurnPolicy,
    },
}));

vi.mock("@/lib/window/tauri-window", () => ({ isTauriRuntime: () => false }));

import { AiSettingsPanel } from "@/features/settings/ui/sections/ai";
import { getSettings } from "@/lib/settings";
import { resetSettings } from "../helpers/settings";

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

describe("AI response detail setting", () => {
    let root: Root;
    let host: HTMLDivElement;

    beforeEach(async () => {
        resetSettings();
        mocks.getIndexStatus.mockReset().mockResolvedValue({
            filesIndexed: 0,
            totalFiles: 0,
            chunks: 0,
            vectors: 0,
            lastIndexedAt: null,
            indexing: false,
        });
        mocks.updateTurnPolicy.mockReset().mockResolvedValue(undefined);
        vi.stubGlobal("ResizeObserver", ResizeObserverStub);
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root.render(<AiSettingsPanel settings={getSettings()} page="agent" />);
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    });

    it("shows the saved level and updates both settings and the live turn policy", async () => {
        const title = Array.from(host.querySelectorAll("div")).find(
            (node) => node.childElementCount === 0 && node.textContent?.trim() === "Response detail",
        );
        expect(title).toBeDefined();

        let row = title as HTMLElement;
        while (row && !row.querySelector("button")) row = row.parentElement as HTMLElement;
        const trigger = row?.querySelector("button");
        expect(trigger?.textContent).toContain("Balanced");

        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
        });
        const detailed = Array.from(document.querySelectorAll('[role="menuitemradio"]')).find(
            (node) => node.textContent?.trim() === "Detailed",
        );
        expect(detailed).toBeDefined();

        await act(async () => {
            detailed?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(getSettings().ai.responseDetail).toBe("detailed");
        expect(mocks.updateTurnPolicy).toHaveBeenCalledWith({ responseDetail: "detailed" });
    });
});
