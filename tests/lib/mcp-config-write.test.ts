import { beforeEach, expect, it, vi } from "vitest";
import { mergePluginConfig, openMcpConfig, saveMcpServers } from "@/lib/mcp/config";

const mocks = vi.hoisted(() => ({
    ensureMcpConfig: vi.fn(), readMcpConfig: vi.fn(), writeMcpConfig: vi.fn(), openFile: vi.fn(),
}));
vi.mock("@/lib/backend", () => ({ commands: mocks }));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.ensureMcpConfig.mockResolvedValue("mcp.json");
    mocks.writeMcpConfig.mockResolvedValue(undefined);
    mocks.openFile.mockResolvedValue(undefined);
});

it("does not overwrite an unreadable config when merging a plugin", async () => {
    mocks.readMcpConfig.mockRejectedValue(new Error("read failed"));
    await expect(mergePluginConfig("plugin", { mcpServers: {} })).rejects.toThrow("read failed");
    expect(mocks.writeMcpConfig).not.toHaveBeenCalled();
});

it("opens an existing config without replacing it on a read error", async () => {
    await openMcpConfig();
    expect(mocks.writeMcpConfig).not.toHaveBeenCalled();
    expect(mocks.openFile).toHaveBeenCalledWith("mcp.json", "mcp.json");
});

it("writes server IDs that match object prototype properties", async () => {
    await saveMcpServers([{
        id: "__proto__", name: "__proto__", transport: "stdio", command: "node",
        args: [], env: {}, enabled: true,
    }]);
    const saved = JSON.parse(mocks.writeMcpConfig.mock.calls[0][0]);
    expect(saved.mcpServers["__proto__"].command).toBe("node");
});
