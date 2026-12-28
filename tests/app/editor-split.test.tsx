import React, { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const setActiveFile = vi.fn();
vi.mock("@/lib/backend", () => ({
    commands: { setActiveFile: (...args: unknown[]) => setActiveFile(...args) },
    useProjectState: () => ({
        active_file: "middle",
        open_files: [{ path: "first" }, { path: "middle" }, { path: "last" }],
    }),
}));

import { EditorSplitProvider, useEditorSplit } from "@/core/providers/editor/split-context";

function Controls() {
    const split = useEditorSplit();
    return (
        <>
            <button onClick={split.splitRight}>Split</button>
            <button onClick={() => split.setGroupActiveFile("left", "first")}>Select</button>
            <span>{split.getGroupActiveFile("left")}</span>
        </>
    );
}

it("chooses the adjacent tab and sends selection once in strict mode", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<StrictMode><EditorSplitProvider><Controls /></EditorSplitProvider></StrictMode>));
        await act(async () => container.querySelectorAll("button")[0].click());
        expect(container.querySelector("span")?.textContent).toBe("last");
        expect(setActiveFile).toHaveBeenCalledTimes(1);
        setActiveFile.mockClear();
        await act(async () => container.querySelectorAll("button")[1].click());
        expect(setActiveFile).toHaveBeenCalledTimes(1);
        expect(setActiveFile).toHaveBeenCalledWith("first");
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
