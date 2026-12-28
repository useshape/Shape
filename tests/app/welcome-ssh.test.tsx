import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/ui/quick-pick", () => ({
    QuickPick: ({ onSubmitQuery }: { onSubmitQuery: (value: string) => void }) => (
        <button onClick={() => onSubmitQuery("user@example.com:2222")}>Connect</button>
    ),
}));

import { WelcomeSshDialog } from "@/app/welcome-dialogs";

afterEach(() => {
    document.body.innerHTML = "";
});

it("passes a requested SSH port as an option", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const listener = vi.fn();
    window.addEventListener("shape-terminal-run", listener);
    try {
        await act(async () => {
            root.render(<WelcomeSshDialog open onOpenChange={() => {}} />);
        });
        await act(async () => {
            container.querySelector("button")!.click();
        });
        expect(listener).toHaveBeenCalledOnce();
        expect((listener.mock.calls[0][0] as CustomEvent).detail.command).toBe("ssh -p 2222 user@example.com");
    } finally {
        window.removeEventListener("shape-terminal-run", listener);
        await act(async () => root.unmount());
    }
});
