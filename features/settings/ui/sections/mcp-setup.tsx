"use client";

import { ArrowLeft, Globe, Plus, Trash } from "@coolicons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { commands } from "@/lib/backend";
import { parseMcpPaste } from "@/lib/mcp/parse";
import { addUiMcpServers } from "@/lib/mcp/registry";
import type { McpServerConfig } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { SettingSwitch } from "../shared/controls";

type Pair = [string, string];
type Draft = {
    name: string;
    transport: "stdio" | "http";
    command: string;
    args: string[];
    env: Pair[];
    headers: Pair[];
    url: string;
    auth: "none" | "oauth";
    oauthClientId: string;
    enabled: boolean;
    disabledTools: string[];
};

function toDraft(server?: McpServerConfig): Draft {
    return {
        name: server?.name ?? "",
        transport: server?.transport ?? "stdio",
        command: server?.command ?? "",
        args: server?.args.length ? [...server.args] : [""],
        env: Object.entries(server?.env ?? {}),
        headers: Object.entries(server?.headers ?? {}),
        url: server?.url ?? "",
        auth: server?.transport === "http" ? server.auth : "oauth",
        oauthClientId: server?.oauthClientId ?? "",
        enabled: server?.enabled ?? true,
        disabledTools: server?.disabledTools ?? [],
    };
}

function fromDraft(draft: Draft): { servers: McpServerConfig[]; error?: string } {
    const name = draft.name.trim();
    if (!name) return { servers: [], error: "Enter a server name." };
    const http = draft.transport === "http";
    const entries = (http ? draft.headers : draft.env).filter(([key, value]) => key || value);
    const keys = new Set(entries.map(([key]) => http ? key.toLowerCase() : key));
    if (keys.size < entries.length) return { servers: [], error: "Give each entry a unique key." };
    const fields = http
        ? { url: draft.url, headers: Object.fromEntries(entries), auth: draft.auth, oauthClientId: draft.auth === "oauth" ? draft.oauthClientId : undefined }
        : { command: draft.command, args: draft.args.filter(value => value !== ""), env: Object.fromEntries(entries) };
    return parseMcpPaste(JSON.stringify({ name, ...fields, enabled: draft.enabled, disabledTools: draft.disabledTools }));
}

function Options<T extends string>({ label, options, value, onChange }: {
    label: string;
    options: [T, string][];
    value: T;
    onChange: (value: T) => void;
}) {
    return (
        <div role="group" aria-label={label} className="flex shrink-0 items-center gap-1">
            {options.map(([id, text]) => (
                <button type="button" key={id} aria-pressed={id === value} onClick={() => onChange(id)}
                    className={cn("h-7 rounded-lg px-2.5 text-sm font-medium", id === value
                        ? "bg-surface-3 text-text-primary" : "text-text-muted hover:bg-panel-hover hover:text-text-primary")}>
                    {text}
                </button>
            ))}
        </div>
    );
}

const fieldClass = "h-9 rounded-lg bg-surface-3 px-2.5";
const labelClass = "block space-y-2 py-3 text-sm font-medium text-text-primary";

function Fields({ values, onChange, label }: {
    values: string[] | Pair[];
    onChange: (index: number, value?: Pair | string) => void;
    label: "argument" | "variable" | "header";
}) {
    return (
        <div className={labelClass}>
            <h3>{label === "argument" ? "Arguments" : label === "variable" ? "Environment variables" : "HTTP headers"}</h3>
            {values.map((value, index) => (
                <div key={index} className="flex items-center gap-2">
                    {typeof value === "string" ? (
                        <Input className={fieldClass} aria-label={`Argument ${index + 1}`} value={value}
                            onChange={event => onChange(index, event.target.value)} />
                    ) : (
                        <>
                            <Input className={fieldClass} placeholder="Name" aria-label={`${label} name ${index + 1}`}
                                value={value[0]} onChange={event => onChange(index, [event.target.value, value[1]])} />
                            <Input className={fieldClass} placeholder="Value" aria-label={`${label} value ${index + 1}`}
                                type="password" autoComplete="off" value={value[1]} onChange={event => onChange(index, [value[0], event.target.value])} />
                        </>
                    )}
                    <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${label} ${index + 1}`}
                        onClick={() => onChange(index)}><Icon icon={Trash} size={14} /></Button>
                </div>
            ))}
            <Button type="button" size="sm" variant="secondary" className="w-full rounded-lg"
                onClick={() => onChange(values.length, label === "argument" ? "" : ["", ""])}>
                <Icon icon={Plus} size={14} /> Add {label}
            </Button>
        </div>
    );
}

function AdvancedFields({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
    function update(key: "env" | "headers" | "args") {
        return (index: number, value?: Pair | string) => {
            const next = [...draft[key]];
            if (value === undefined) next.splice(index, 1);
            else next[index] = value;
            onChange({ [key]: next });
        };
    }
    const http = draft.transport === "http";
    return (
        <div className="divide-y divide-border-subtle">
            <label className={labelClass}>
                <span>Name</span>
                <Input className={fieldClass} placeholder="MCP server name" value={draft.name} onChange={event => onChange({ name: event.target.value })} />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div className="text-sm">
                    <h2 className="font-medium text-text-primary">Type</h2>
                    <p className="mt-0.5 text-text-muted">How Shape connects to this MCP server.</p>
                </div>
                <Options label="Connection type" options={[["stdio", "STDIO"], ["http", "Streamable HTTP"]]}
                    value={draft.transport} onChange={transport => onChange({ transport })} />
            </div>
            {http ? (
                <>
                    <label className={labelClass}>
                        <span>Server URL</span>
                        <Input className={fieldClass} placeholder="https://example.com/mcp" value={draft.url}
                            onChange={event => onChange({ url: event.target.value })} />
                    </label>
                    <div className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm font-medium">
                        Authentication
                        <Options label="Authentication" options={[["oauth", "OAuth"], ["none", "None / headers"]]}
                            value={draft.auth} onChange={auth => onChange({ auth })} />
                    </div>
                    {draft.auth === "oauth" && (
                        <label className={labelClass}>
                            <span>OAuth client ID (optional)</span>
                            <Input className={fieldClass} value={draft.oauthClientId} onChange={event => onChange({ oauthClientId: event.target.value })} />
                        </label>
                    )}
                    <Fields values={draft.headers} label="header" onChange={update("headers")} />
                </>
            ) : (
                <>
                    <label className={labelClass}>
                        <span>Command to launch</span>
                        <Input className={fieldClass} placeholder="npx" value={draft.command}
                            onChange={event => onChange({ command: event.target.value })} />
                    </label>
                    <Fields label="argument" values={draft.args} onChange={update("args")} />
                    <Fields label="variable" values={draft.env} onChange={update("env")} />
                </>
            )}
            <div className="flex items-center justify-between gap-3 py-4 text-sm font-medium">
                Enable server
                <SettingSwitch label="Enable server" checked={draft.enabled} onChange={enabled => onChange({ enabled })} />
            </div>
        </div>
    );
}

export function AddMcpServer({ onBack, onAdded }: {
    onBack: () => void;
    onAdded: (servers: McpServerConfig[]) => Promise<void>;
}) {
    const [mode, setMode] = useState<"simple" | "advanced">("simple");
    const [input, setInput] = useState("");
    const [draft, setDraft] = useState(() => toDraft());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const simple = mode === "simple";
    const parsed = simple ? parseMcpPaste(input) : fromDraft(draft);

    async function add() {
        if (busy) return;
        if (parsed.error || !parsed.servers.length) {
            setError(parsed.error ?? "Check the server configuration.");
            return;
        }
        setBusy(true);
        try {
            await addUiMcpServers(parsed.servers);
            await onAdded(parsed.servers);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Could not add the server.");
            setBusy(false);
        }
    }

    return (
        <div>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onBack} className="mb-5">
                <Icon icon={ArrowLeft} /> Back
            </Button>
            <fieldset className="min-w-0" disabled={busy}>
                <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h1 className="text-xl font-medium text-text-primary">Connect to a custom MCP</h1>
                        <button type="button" className="mt-1 inline-flex items-center gap-1 text-sm text-text-muted hover:text-text-primary"
                            onClick={() => void commands.openUrlExternal("https://modelcontextprotocol.io/docs/learn/architecture")}>
                            Docs <Icon icon={Globe} size={12} />
                        </button>
                    </div>
                    <Options label="Setup mode" options={[["simple", "Simple"], ["advanced", "Advanced"]]}
                        value={mode} onChange={next => { setMode(next); setError(""); }} />
                </div>
                {simple ? (
                    <>
                        <label className={labelClass}>
                            <span>Install command, URL or JSON configuration</span>
                            <Textarea spellCheck={false} className="min-h-32 max-h-72 overflow-y-auto rounded-lg border-input-border bg-surface-3 p-3 font-mono text-sm"
                                placeholder={'npx -y @example/mcp-server\n\n{ "mcpServers": { "docs": { "url": "https://example.com/mcp" } } }'}
                                value={input} onChange={event => {
                                    const text = event.target.value;
                                    setInput(text);
                                    setError("");
                                    const servers = parseMcpPaste(text).servers;
                                    setDraft(toDraft(servers.length === 1 ? servers[0] : undefined));
                                }} />
                        </label>
                        <div className="divide-y divide-border-subtle">
                            {parsed.servers.map(server => (
                                <div key={server.id} className="py-3 text-sm">
                                    <h2 className="font-medium text-text-primary">{server.name}</h2>
                                    <p className="mt-1 break-all font-mono text-xs text-text-muted">
                                        {server.url ?? [server.command, ...server.args].map(value => JSON.stringify(value)).join(" ")}
                                    </p>
                                    <p className="mt-1 text-text-muted">
                                        {server.enabled ? server.auth === "oauth" ? "OAuth sign-in required" : server.url ? "Streamable HTTP" : "STDIO" : "Disabled"}
                                    </p>
                                </div>
                            ))}
                        </div>
                    </>
                ) : (
                    <AdvancedFields draft={draft} onChange={patch => { setDraft({ ...draft, ...patch }); setError(""); }} />
                )}
                {(error || (simple && input.trim() && parsed.error)) && (
                    <p className="mt-2 text-sm text-error" role="alert">{error || parsed.error}</p>
                )}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-4">
                    <p className="max-w-md text-sm text-text-muted">
                        Only add servers you trust. Enabled commands run on your computer. Connection details are saved in local settings.
                    </p>
                    <Button type="button" size="sm" disabled={busy || (simple && !!parsed.error)} onClick={() => void add()}>
                        {busy ? "Adding…" : parsed.servers.length > 1 ? `Add ${parsed.servers.length} servers` : "Add server"}
                    </Button>
                </div>
            </fieldset>
        </div>
    );
}
