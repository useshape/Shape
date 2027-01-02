import JSON5 from "json5";
import type { McpServerConfig } from "@/lib/settings";

type Entry = Record<string, unknown>;
type ParseResult = { servers: McpServerConfig[]; error?: string };

function record(value: unknown): value is Entry {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function slug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mcp";
}

function field(value: unknown): string {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string" || value.includes("\0")) throw new Error("Expected a text value.");
    return value;
}

function strings(value: unknown): string[] {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new Error("Expected a list of arguments.");
    return value.map(item => typeof item === "number" || typeof item === "boolean" ? String(item) : field(item));
}

function pairs(value: unknown, headers = false): Record<string, string> {
    if (value == null) return {};
    if (!record(value)) throw new Error("Use a key and value for each variable or header.");
    const entries = Object.entries(value).map(([key, raw]) => {
        const text = typeof raw === "number" || typeof raw === "boolean" ? String(raw) : field(raw);
        if (!key.trim() || /[\0\r\n=]/.test(key)) throw new Error("Check the variable or header name.");
        if (headers && (!/^[a-z0-9_-]+$/i.test(key) || /[\r\n]/.test(text))) throw new Error("Check the HTTP header.");
        return [key, text];
    });
    return Object.fromEntries(entries);
}

/** Split a launch command into an executable and literal arguments. No shell evaluation. */
function tokenize(input: string): string[] {
    const text = input.trim().replace(/^\$\s+/, "").replace(/[\\\x60^]\r?\n\s*/g, " ");
    const words: string[] = [];
    let word = "";
    let started = false;
    let quote = "";
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (!quote && /[\r\n;|&<>\x60]/.test(c)) throw new Error("Paste one launch command without shell operators.");
        if (!quote && /\s/.test(c)) {
            if (started) words.push(word);
            word = "";
            started = false;
            continue;
        }
        started = true;
        if (c === "\\" && quote !== "'" && (text[i + 1] === '"' || (!quote && text[i + 1] === " "))) {
            word += text[++i];
        } else if (!quote && (c === "'" || c === '"')) {
            quote = c;
        } else if (c === quote) {
            quote = "";
        } else {
            word += c;
        }
    }
    if (quote) throw new Error("Close the quoted argument.");
    if (started) words.push(word);
    return words;
}

function commandEntry(text: string): Entry {
    const args = tokenize(text);
    const env: Record<string, string> = Object.create(null);
    const headers: Record<string, string> = Object.create(null);
    const variable = (assignment: string) => {
        const at = assignment.indexOf("=");
        if (at <= 0) throw new Error("Expected an environment variable in NAME=value form.");
        env[assignment.slice(0, at)] = assignment.slice(at + 1);
    };
    if (args[0] === "env") args.shift();
    while (/^[\w.-]+=/.test(args[0])) variable(args.shift()!);
    let name: string | undefined;
    if (["claude", "codex", "gemini"].includes(args[0]) && args[1] === "mcp" && args[2] === "add") {
        args.splice(0, 3);
        const launch: string[] = [];
        while (args.length) {
            const arg = args.shift()!;
            if (arg === "--") break;
            if (arg === "--env" || arg === "-e") variable(args.shift() ?? "");
            else if (arg === "--header" || arg === "-H") {
                const header = args.shift() ?? "";
                const index = header.indexOf(":");
                if (index < 1) throw new Error("Use a header name followed by a colon and its value.");
                headers[header.slice(0, index).trim()] = header.slice(index + 1).trim();
            } else if (["--transport", "-t", "--scope", "-s"].includes(arg)) args.shift();
            else if (arg === "--url") launch.push(args.shift() ?? "");
            else if (!name && !arg.startsWith("-")) name = arg;
            else if (!launch.length && arg.startsWith("-")) throw new Error("Paste the server command or JSON configuration.");
            else launch.push(arg);
        }
        args.unshift(...launch);
        if (!name || !args.length) throw new Error("Include a name and a server command or URL.");
        if (/^https?:\/\//i.test(args[0])) return { name, url: args.join(" "), headers, env };
    }
    let command = args.shift() || "";
    const nodeInstall = /^(npm|pnpm|yarn|bun)$/.test(command) && /^(i|install|add)$/.test(args[0]);
    if (command === "uv" && args[0] === "tool" && args[1] === "install") args.shift();
    const pythonInstall = /^(pip3?|pipx|uv)$/.test(command) && args[0] === "install";
    if (nodeInstall || pythonInstall) {
        const packages = args.slice(1).filter(v => !["-g", "--global", "--user"].includes(v));
        if (packages.length !== 1 || packages[0].startsWith("-")) throw new Error("Provide a single MCP package or its launch command.");
        command = nodeInstall ? "npx" : "uvx";
        args.splice(0, args.length, ...(nodeInstall ? ["-y", packages[0]] : packages));
    }
    if (!args.length && /^(npx|npm|uvx|uv|pnpm|bunx|node|python3?|docker)$/.test(command)) {
        throw new Error("Include the package or path to launch.");
    }
    return { name, command, args, env, headers };
}

function commandName(command: string, args: string[]): string {
    const bin = command.split(/[\\/]/).pop()?.replace(/\.(cmd|exe)$/i, "") ?? "";
    const target = /^(npx|bunx|pnpm|yarn|uvx|uv|node|python3?|docker)$/.test(bin)
        ? args.find(arg => !arg.startsWith("-") && !["dlx", "run", "exec"].includes(arg)) : undefined;
    return target?.split(/[\\/]/).pop()?.split("@")[0] || bin;
}

function normalize(cfg: Entry, key?: string): McpServerConfig {
    const url = field(cfg.url ?? cfg.serverUrl ?? cfg.httpUrl ?? cfg.server_url).trim() || undefined;
    const raw = cfg.command ?? cfg.cmd;
    const argv = Array.isArray(raw) ? strings(raw) : [field(raw).trim()];
    const command = argv.shift() ?? "";
    const args = [...argv, ...strings(cfg.args ?? cfg.arguments)];
    const env = pairs(cfg.env ?? cfg.environment);
    const headers = pairs(cfg.headers ?? cfg.http_headers ?? cfg.httpHeaders, true);
    if (Boolean(url) === Boolean(command)) throw new Error("Provide either a server URL or a launch command.");
    if (url && (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url))) throw new Error("Enter a valid HTTP or HTTPS server URL.");
    if (!url && Object.keys(headers).length) throw new Error("Headers require a server URL.");
    const auth = cfg.auth ?? (url && !Object.keys(headers).length && !env.Authorization && !env.AUTHORIZATION ? "oauth" : "none");
    if (auth !== "none" && auth !== "oauth") throw new Error("Choose OAuth or enter authentication headers.");
    if (auth === "oauth" && (!url || Object.keys(headers).some(k => k.toLowerCase() === "authorization"))) {
        throw new Error("OAuth requires an HTTP server without an Authorization header.");
    }
    if ([cfg.disabled, cfg.enabled].some(value => value != null && typeof value !== "boolean")) {
        throw new Error("Enabled and disabled must be true or false.");
    }
    const name = field(cfg.name).trim() || key || field(cfg.id).trim();
    const id = key || slug(name || (url ? new URL(url).hostname.replace(/^www\./, "") : commandName(command, args)));
    if (!id.trim() || /[\0\r\n]/.test(id)) throw new Error("Enter a valid server name.");
    return {
        id, name: name || id, transport: url ? "http" : "stdio",
        command, args, env, url, auth,
        headers: Object.keys(headers).length ? headers : undefined,
        enabled: cfg.disabled !== true && cfg.enabled !== false,
        disabledTools: strings(cfg.disabledTools ?? cfg.disabled_tools),
        oauthClientId: field(cfg.oauthClientId ?? cfg.oauth_client_id).trim() || undefined,
    };
}

function fromConfig(input: unknown): McpServerConfig[] {
    if (Array.isArray(input)) {
        if (input.every(item => typeof item === "string") && input.length) return [normalize({ command: input })];
        return input.flatMap(fromConfig);
    }
    if (!record(input)) throw new Error("Paste a JSON server object or a list of servers.");
    const wrapped = input.mcpServers ?? input.mcp_servers ?? input.servers ?? input["mcp.servers"];
    if (wrapped === undefined && ["url", "httpUrl", "serverUrl", "server_url", "command", "cmd"].some(k => k in input && !record(input[k]))) {
        return [normalize(input)];
    }
    if (Array.isArray(wrapped)) return fromConfig(wrapped);
    if (!wrapped && record(input.mcp) && !("url" in input.mcp || "command" in input.mcp)) return fromConfig(input.mcp);
    const servers = wrapped ?? input;
    if (!record(servers)) throw new Error("Expected named server configurations.");
    return Object.entries(servers).map(([id, value]) => {
        if (typeof value === "string" && /^https?:\/\//i.test(value)) return normalize({ url: value }, id);
        if (!record(value)) throw new Error("Check the server configuration.");
        return normalize(value, id);
    });
}

export function parseMcpPaste(input: string): ParseResult {
    const text = input.trim().replace(/^\x60{3}[\w-]*\s*\r?\n([\s\S]*?)\r?\n?\x60{3}$/, "$1").trim();
    try {
        if (!text) throw new Error("Paste a command, server URL or JSON config.");
        if (/^https?:\/\//i.test(text)) return { servers: [normalize({ url: text })] };
        const fragment = /^(?:["'][^"']+["']|\w+)\s*:\s*\{/.test(text);
        if (fragment || /^[{[]|^\/[/*]/.test(text)) {
            const servers = fromConfig(JSON5.parse(fragment ? "{" + text + "}" : text));
            if (!servers.length) throw new Error("No servers in this config.");
            if (new Set(servers.map(server => server.id)).size !== servers.length) throw new Error("Give each server a different name.");
            return { servers };
        }
        return { servers: [normalize(commandEntry(text))] };
    } catch (err) {
        const error = err instanceof SyntaxError ? "Check the JSON syntax." : err instanceof Error ? err.message : "Check the server details.";
        return { servers: [], error };
    }
}
