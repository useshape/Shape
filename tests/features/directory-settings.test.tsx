import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectorySettingsView } from "@/features/settings/ui/sections/directory";
import { getSettings, updateSettingSection } from "@/lib/settings";
import { addUiMcpServers } from "@/lib/mcp/registry";
import { resetSettings } from "../helpers/settings";

const mocks = vi.hoisted(() => ({
    updateTurnPolicy: vi.fn(async () => {}),
    ensureMcpConfig: vi.fn(async () => "mcp.json"),
    readMcpConfig: vi.fn(async () => "{}"),
    getMcpStatus: vi.fn(async () => []),
    getMcpTools: vi.fn(async () => []),
    syncMcpServers: vi.fn(async () => []),
}));

vi.mock("@/lib/backend", () => ({ commands: mocks }));
vi.mock("@/features/notifications", () => ({ notify: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/mcp/composio-skill", () => ({ fetchComposioSkillHint: vi.fn(async () => undefined) }));

describe("settings directory", () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(async () => {
        vi.clearAllMocks();
        resetSettings();
        updateSettingSection("ai", { mcpServers: [], disabledTools: [] });
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root.render(<DirectorySettingsView />));
    });
    afterEach(() => {
        act(() => root.unmount());
        host.remove();
    });

    async function press(label: string) {
        const buttons = Array.from(host.querySelectorAll("button"));
        const node = buttons.find(button => button.getAttribute("aria-label") === label)
            ?? buttons.find(button => button.textContent?.trim().startsWith(label));
        expect(node, label).toBeDefined();
        await act(async () => node!.click());
    }

    async function fill(element: HTMLInputElement | HTMLTextAreaElement, text: string) {
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!;
        await act(async () => {
            descriptor.set!.call(element, text);
            element.dispatchEvent(new Event("input", { bubbles: true }));
        });
    }

    async function addServer() {
        await press("MCPs");
        await press("Add MCP server");
        expect(host.textContent).toContain("Connect to a custom MCP");
        expect(document.querySelector('[role="alertdialog"],[role="dialog"]')).toBeNull();
    }

    it("updates optional tools locally and for the current turn", async () => {
        await press("Subagents");
        expect(getSettings().ai.disabledTools).toContain("subagents");
        expect(mocks.updateTurnPolicy).toHaveBeenCalledWith({ disabledTools: ["subagents"] });
        await press("Subagents");
        expect(getSettings().ai.disabledTools).not.toContain("subagents");
    });

    it("previews pasted commands inline and carries them into the advanced form", async () => {
        await addServer();
        await fill(host.querySelector("textarea")!, "npx -y @demo/server-files");
        expect(mocks.syncMcpServers).not.toHaveBeenCalled();
        await press("Advanced");
        expect(host.querySelector<HTMLInputElement>('[aria-label="Argument 2"]')?.value).toBe("@demo/server-files");
        await press("Add variable");
        await fill(host.querySelector<HTMLInputElement>('[aria-label="variable name 1"]')!, "USER_NAME");
        await fill(host.querySelector<HTMLInputElement>('[aria-label="variable value 1"]')!, "demo");
        await press("Add server");
        expect(mocks.syncMcpServers).toHaveBeenCalledOnce();
        expect(getSettings().ai.mcpServers).toMatchObject([{
            id: "server-files", command: "npx", args: ["-y", "@demo/server-files"], env: { USER_NAME: "demo" },
        }]);
        await press("Back");
        await press("server-files");
        expect(getSettings().ai.mcpServers[0].enabled).toBe(false);
    });

    it("saves HTTP headers without starting OAuth when direct authentication is selected", async () => {
        await addServer();
        await press("Advanced");
        await press("Streamable HTTP");
        await press("None / headers");
        await fill(host.querySelector<HTMLInputElement>('[placeholder="MCP server name"]')!, "Docs");
        await fill(host.querySelector<HTMLInputElement>('[placeholder="https://example.com/mcp"]')!, "https://example.org/mcp");
        await press("Add header");
        await fill(host.querySelector<HTMLInputElement>('[aria-label="header name 1"]')!, "X-Test");
        await fill(host.querySelector<HTMLInputElement>('[aria-label="header value 1"]')!, "sample");
        await press("Add server");
        expect(mocks.syncMcpServers).toHaveBeenCalledWith([
            expect.objectContaining({ transport: "http", auth: "none", headers: { "X-Test": "sample" } }),
        ]);
    });

    it("imports multiple servers in a single sync and never overwrites a duplicate", async () => {
        await addServer();
        const value = JSON.stringify({ servers: { one: { command: "first" }, two: { command: "second" } } });
        await fill(host.querySelector("textarea")!, value);
        await press("Add 2 servers");
        expect(mocks.syncMcpServers).toHaveBeenCalledOnce();
        expect(getSettings().ai.mcpServers.map(server => server.id)).toEqual(["one", "two"]);
        expect(host.textContent).toContain("first");
        expect(host.textContent).toContain("second");
        const [one] = getSettings().ai.mcpServers;
        await expect(addUiMcpServers([{ ...one, id: "three" }, one])).rejects.toThrow("already added");
        expect(getSettings().ai.mcpServers).toHaveLength(2);
    });
});
