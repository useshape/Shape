"use client";

import { commands } from "@/lib/backend";
import type { McpServerConfig } from "@/lib/settings";

export async function getMcpConfigPath(): Promise<string> {
    return commands.getMcpConfigPath();
}

export async function ensureMcpConfigFile(): Promise<string> {
    return commands.ensureMcpConfig();
}

type RawMcpEntry = {
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    headers?: Record<string, string>;
    disabled?: boolean;
    transport?: "stdio" | "http";
    url?: string;
    auth?: "none" | "oauth";
    disabledTools?: string[];
    oauthClientId?: string;
};

export function parseMcpJson(content: string): McpServerConfig[] {
    const parsed = JSON.parse(content) as {
        mcpServers?: Record<string, RawMcpEntry>;
    };

    const servers = parsed.mcpServers ?? {};
    return Object.entries(servers).map(([name, cfg]) => ({
        id: name,
        name,
        transport: cfg.transport ?? (cfg.url ? "http" : "stdio"),
        command: cfg.command ?? "",
        args: cfg.args ?? [],
        env: cfg.env ?? {},
        headers: cfg.headers,
        url: cfg.url,
        auth: cfg.auth ?? (cfg.url && !Object.keys(cfg.headers ?? {}).length ? "oauth" : "none"),
        enabled: cfg.disabled !== true,
        disabledTools: cfg.disabledTools ?? [],
        oauthClientId: cfg.oauthClientId,
    }));
}

export async function loadMcpServersFromFile(): Promise<McpServerConfig[]> {
    await ensureMcpConfigFile();
    try {
        const content = await commands.readMcpConfig();
        return parseMcpJson(content);
    } catch {
        return [];
    }
}

/** Writes mcp.json only. Servers added in Settings must not be passed here. */
export async function saveMcpServers(servers: McpServerConfig[]): Promise<void> {
    await ensureMcpConfigFile();
    const mcpServers: Record<string, RawMcpEntry> = Object.create(null);
    for (const s of servers) {
        mcpServers[s.id] = {
            transport: s.transport,
            command: s.command || undefined,
            args: s.args.length ? s.args : undefined,
            env: Object.keys(s.env).length ? s.env : undefined,
            headers: s.headers,
            url: s.url,
            auth: s.auth,
            disabled: !s.enabled,
            disabledTools: s.disabledTools?.length ? s.disabledTools : undefined,
            oauthClientId: s.oauthClientId || undefined,
        };
    }
    const content = JSON.stringify({ mcpServers }, null, 2);
    await commands.writeMcpConfig(content);
}

export async function openMcpConfig(): Promise<void> {
    const path = await ensureMcpConfigFile();
    await commands.openFile(path, "mcp.json");
    window.dispatchEvent(new CustomEvent("shape-agent-overlay", { detail: null }));
    window.dispatchEvent(
        new CustomEvent("shape-open-workspace-file", { detail: { path } }),
    );
    window.dispatchEvent(
        new CustomEvent("shape-layout-toggle", { detail: { id: "agent-workspace", value: true } }),
    );
}

export async function mergePluginConfig(
    pluginId: string,
    config: { mcpServers?: Record<string, RawMcpEntry> },
): Promise<McpServerConfig[]> {
    await ensureMcpConfigFile();
    const existing = parseMcpJson(await commands.readMcpConfig());
    const incoming = config.mcpServers ?? {};
    const merged = new Map(existing.map((s) => [s.id, s]));
    for (const [id, cfg] of Object.entries(incoming)) {
        merged.set(id, {
            id,
            name: id,
            transport: cfg.transport ?? (cfg.url ? "http" : "stdio"),
            command: cfg.command ?? "",
            args: cfg.args ?? [],
            env: cfg.env ?? {},
            headers: cfg.headers,
            url: cfg.url,
            auth: cfg.auth ?? (cfg.url && !Object.keys(cfg.headers ?? {}).length ? "oauth" : "none"),
            enabled: cfg.disabled !== true,
            disabledTools: cfg.disabledTools ?? [],
            oauthClientId: cfg.oauthClientId,
        });
    }
    const list = Array.from(merged.values());
    await saveMcpServers(list);
    return list;
}
