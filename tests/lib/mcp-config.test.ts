import { describe, expect, it } from "vitest";
import { parseMcpJson } from "@/lib/mcp/config";
import { parseMcpPaste } from "@/lib/mcp/parse";

describe("mcp-config", () => {
    it("parses empty config", () => {
        expect(parseMcpJson('{"mcpServers": {}}')).toEqual([]);
    });

    it("parses server entries", () => {
        const json = JSON.stringify({
            mcpServers: {
                test: {
                    command: "node",
                    args: ["server.js"],
                    env: { FOO: "bar" },
                },
            },
        });
        const servers = parseMcpJson(json);
        expect(servers).toHaveLength(1);
        expect(servers[0]).toMatchObject({
            id: "test",
            name: "test",
            command: "node",
            args: ["server.js"],
            env: { FOO: "bar" },
            enabled: true,
        });
    });

    it("parses a pasted URL into a UI server shape", () => {
        const parsed = parseMcpPaste("https://mcp.example.com/sse");
        expect(parsed.error).toBeUndefined();
        expect(parsed.servers[0]).toMatchObject({
            id: "mcp-example-com",
            transport: "http",
            auth: "oauth",
            url: "https://mcp.example.com/sse",
        });
    });

    it("parses one server object without treating it as mcp.json", () => {
        const parsed = parseMcpPaste(JSON.stringify({
            name: "Local",
            command: "npx",
            args: ["-y", "some-mcp"],
        }));
        expect(parsed.servers[0]).toMatchObject({
            id: "local",
            transport: "stdio",
            command: "npx",
            auth: "none",
        });
    });

    it("marks disabled servers", () => {
        const json = JSON.stringify({
            mcpServers: {
                off: { command: "node", disabled: true },
            },
        });
        expect(parseMcpJson(json)[0]?.enabled).toBe(false);
    });

    it("handles quoted Windows paths, env prefixes and package names", () => {
        const input = String.raw`TOKEN="two words" npx -y @org/server-fs@latest "C:\My Files\docs"`;
        expect(parseMcpPaste(input).servers[0]).toMatchObject({
            id: "server-fs",
            command: "npx",
            args: ["-y", "@org/server-fs@latest", "C:\\My Files\\docs"],
            env: { TOKEN: "two words" },
        });
    });

    it("translates install commands into server launchers without running installers", () => {
        expect(parseMcpPaste("$ npm install -g @org/my-mcp").servers[0]).toMatchObject({
            command: "npx", args: ["-y", "@org/my-mcp"],
        });
        expect(parseMcpPaste("pip install sample-mcp").servers[0]).toMatchObject({
            command: "uvx", args: ["sample-mcp"],
        });
    });

    it("reads common MCP CLI registration commands", () => {
        expect(parseMcpPaste("codex mcp add files --env A=B -- uvx mcp-files").servers[0]).toMatchObject({
            id: "files", command: "uvx", args: ["mcp-files"], env: { A: "B" },
        });
        const http = parseMcpPaste('claude mcp add --transport http docs https://docs.example/mcp -H "X-Key: token"');
        expect(http.servers[0]).toMatchObject({
            id: "docs", url: "https://docs.example/mcp", auth: "none", headers: { "X-Key": "token" },
        });
    });

    it("accepts fenced JSONC, named maps, arrays, and editor configs with headers", () => {
        const input = [
            "```jsonc",
            "{ // VS Code",
            " servers: { docs: { type: 'http', url: 'https://docs.example/mcp', headers: { 'X-Key': 'token' } },",
            " local: { command: 'uvx', args: ['local-mcp'], disabled: true }, }, }",
            "```",
        ].join("\n");
        const parsed = parseMcpPaste(input);
        expect(parsed.servers).toMatchObject([
            { id: "docs", auth: "none", headers: { "X-Key": "token" } },
            { id: "local", enabled: false },
        ]);
        expect(parseMcpPaste('"demo": { "command": "node", "args": ["app.js"] },').servers[0]?.id).toBe("demo");
        expect(parseMcpPaste('[{"name":"demo","command":["node","app.js"]}]').servers[0]).toMatchObject({
            name: "demo", command: "node", args: ["app.js"],
        });
        expect(parseMcpPaste('{"mcp": {"web": {"type":"remote","url":"https://example.org/mcp"}}}').servers[0]?.id).toBe("web");
    });

    it.each([
        'npx -y server && echo hello', "npx server | cat", "npx 'missing",
        'npx server\nnode script', '{"url":"ftp://example.org"}', '{"mcpServers":{"a":null}}',
        '{"command":"node","args":{}}', '{"command":"node","url":"https://example.org"}',
        '{"command":"node","env":{"A":{"B":"C"}}}', '{"servers":{"a":{"command":"ok"},"b":{}}}',
        '{"url":"https://example.org","headers":{"X-Test":"a\\nb"}}',
        '{"command":"node","disabled":"true"}', 'npm install a b', 'https://bad url',
    ])("rejects invalid input without partially importing any server (%s)", (input) => {
        const parsed = parseMcpPaste(input);
        expect(parsed.error).toBeTruthy();
        expect(parsed.servers).toEqual([]);
    });
});
