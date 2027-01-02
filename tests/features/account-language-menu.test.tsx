import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getSettings, updateSettingSection } from "@/lib/settings";

vi.mock("@/lib/cloud/store", () => ({ useShapeAuth: () => ({ loggedIn: false }), logoutShape: vi.fn() }));
vi.mock("@/lib/github/store", () => ({ useGitHubAuth: () => ({ loggedIn: false }) }));
vi.mock("@/lib/backend", () => ({ useProjectState: () => ({ project_path: null }), commands: {} }));
vi.mock("@/components/ui/dropdown", async () => {
    const React = await import("react");
    const wrap = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    return {
        DropdownMenu: wrap, DropdownMenuTrigger: wrap, DropdownMenuContent: wrap,
        DropdownMenuSeparator: () => <hr />, DropdownMenuShortcut: wrap,
        DropdownMenuSub: wrap, DropdownMenuSubContent: wrap, DropdownMenuSubTrigger: wrap,
        DropdownMenuItem: ({ children, onSelect }: { children?: React.ReactNode; onSelect?: () => void }) => <button onClick={onSelect}>{children}</button>,
    };
});

afterEach(() => updateSettingSection("appearance", { language: "en", translateDynamicText: false }));

it("lets the account menu select a language and updates its labels", async () => {
    const { AccountMenu } = await import("@/features/agent/sidebar/menu");
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<AccountMenu><button>Account</button></AccountMenu>));
    const spanish = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Español"));
    expect(spanish).toBeDefined();
    await act(async () => spanish?.click());
    expect(getSettings().appearance.language).toBe("es");
    expect(host.textContent).toContain("Configuración");
    expect(getSettings().appearance.translateDynamicText).toBe(false);
    await act(async () => root.unmount());
}, 15000);
