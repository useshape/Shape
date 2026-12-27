import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChangesRail } from "@/features/agent/workspace/changes-rail";

const { status } = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/git/repos", () => ({
    discoverGitRepos: async (path: string) => [{ path }],
    pickDefaultRepo: (path: string) => path,
}));
vi.mock("@/lib/backend", () => ({ commands: { gitStatus: status } }));

it("keeps the clean workspace free of filter controls and recovers from a failed or unmatched search", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    status.mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("Cannot read status"))
        .mockResolvedValueOnce([{ path: "src/one.ts", staged: false, status: "M" }]);
    const render = (path: string) => act(async () => root.render(<ChangesRail projectPath={path} />));

    try {
        await render("C:/clean");
        expect(host.textContent).toBe("No file changes.");
        expect(host.querySelector("input")).toBeNull();

        await render("C:/work");
        expect(host.textContent).toContain("Couldn't load file changes.");
        const retry = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Try again")!;
        await act(async () => retry.click());
        expect(host.textContent).toContain("one.ts");

        const input = host.querySelector("input")!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "absent");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(host.textContent).toContain("No files match your filter.");
        const clear = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Clear filter")!;
        await act(async () => clear.click());
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe("");
        expect(host.textContent).toContain("one.ts");
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
