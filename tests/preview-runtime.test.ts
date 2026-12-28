import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-dom/client", () => ({
    createRoot: () => ({ render: () => {} }),
}));

import { mountPreview } from "@/runtime/entry";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
});

describe("preview runtime readiness", () => {
    it("notifies the parent when Tauri is unavailable", async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="root"><div class="flex"></div></div>';
        const postMessage = vi.fn();
        vi.spyOn(window, "parent", "get").mockReturnValue({ postMessage } as unknown as Window);
        vi.spyOn(window, "getComputedStyle").mockReturnValue({ display: "flex" } as CSSStyleDeclaration);
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
            callback(0);
            return 1;
        });

        const ready = mountPreview("function App() { return null; }");
        await vi.advanceTimersByTimeAsync(120);
        await ready;

        expect(postMessage).toHaveBeenCalledWith({ type: "shape-preview-ready" }, "*");
    });
});
