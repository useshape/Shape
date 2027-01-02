"use client";

import { ArrowLeft, ChevronRight, Mcp, Plus } from "@coolicons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { commands } from "@/lib/backend";
import type { McpStatusEntry, McpToolInfo } from "@/lib/backend/types";
import { notify } from "@/features/notifications";
import { fetchComposioSkillHint } from "@/lib/mcp/composio-skill";
import { openMcpConfig } from "@/lib/mcp/config";
import { humanizeToolName } from "@/lib/mcp/oauth";
import {
    listMcpServers,
    removeUiMcpServer,
    syncActiveMcpServers,
    updateUiMcpServer,
    type ListedMcpServer,
} from "@/lib/mcp/registry";
import { SettingCard, SettingRow, SettingSection, SettingSwitch, SETTING_CONTROL_BTN } from "../shared/controls";

function thrownText(err: unknown, fallback: string): string {
    if (typeof err === "string" && err.trim()) return err.trim();
    if (err instanceof Error && err.message.trim()) return err.message.trim();
    if (err && typeof err === "object" && "message" in err) {
        const message = (err as { message?: unknown }).message;
        if (typeof message === "string" && message.trim()) return message.trim();
    }
    return fallback;
}

function statusLabel(status: McpStatusEntry["status"] | undefined): string {
    if (status === "connected") return "Connected";
    if (status === "needs_auth") return "Sign in";
    if (status === "disabled") return "Off";
    if (status === "error") return "Error";
    return "Not connected";
}

function ServerMark({ name, url }: { name: string; url?: string }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    let src: string | null = null;
    try {
        const parsed = url ? new URL(url) : null;
        if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:")) src = `${parsed.origin}/favicon.ico`;
    } catch { /* Local servers have no website icon. */ }
    if (!src || failedUrl === src) {
        return <span title={name} className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-3"><Icon icon={Mcp} /></span>;
    }
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            src={src}
            alt=""
            className="size-9 shrink-0 rounded-lg bg-surface-3 object-contain p-1.5"
            onError={() => setFailedUrl(src)}
        />
    );
}

function serverAddress(server: ListedMcpServer) {
    return server.url?.split(/[?#]/)[0] || server.command || "Local server";
}

export function useMcpDirectory() {
    const [servers, setServers] = useState<ListedMcpServer[]>([]);
    const [statuses, setStatuses] = useState<McpStatusEntry[]>([]);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    const generation = useRef(0);

    const refresh = useCallback(async (sync = false) => {
        const current = ++generation.current;
        if (sync) setBusy(true);
        try {
            const listed = await listMcpServers();
            if (generation.current !== current) return;
            setError("");
            setServers(listed);
            const next = sync ? await syncActiveMcpServers() : await commands.getMcpStatus();
            if (generation.current === current) setStatuses(next);
        } catch (err) {
            if (generation.current === current) {
                const message = thrownText(err, "Could not load MCP servers.");
                setError(message);
                if (sync) notify.error(message);
            }
        } finally {
            if (generation.current === current) setBusy(false);
        }
    }, []);

    useEffect(() => {
        let active = true;
        void Promise.resolve().then(() => { if (active) void refresh(); });
        return () => { active = false; };
    }, [refresh]);

    return { servers, statuses, busy, error, refresh };
}

export function McpServerList({
    servers, statuses, busy, error, refresh, query, onOpen, onAdd,
}: ReturnType<typeof useMcpDirectory> & {
    query: string;
    onOpen: (id: string) => void;
    onAdd: () => void;
}) {
    const filtered = servers.filter(server =>
        [server.name, serverAddress(server)].some(value => value.toLowerCase().includes(query)),
    );
    return (
        <div className="divide-y divide-border-subtle">
            {error && <p role="alert" className="flex items-center justify-between gap-2 py-3 text-sm text-error">
                {error}
                <Button variant="outline" size="sm" onClick={() => void refresh(true)}>Retry</Button>
            </p>}
            {filtered.map(server => {
                const status = statuses.find(item => item.id === server.id);
                return (
                    <div key={server.id} className="flex min-h-[4.25rem] items-center gap-3 py-3">
                        <button type="button" onClick={() => onOpen(server.id)}
                            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left hover:bg-panel-hover">
                            <ServerMark name={server.name} url={server.url} />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium text-text-primary">{server.name}</span>
                                <span className="mt-0.5 block truncate text-sm text-text-muted">
                                    {!server.enabled ? "Off" : busy ? "Checking…" : statusLabel(status?.status)}
                                    {" · "}{serverAddress(server)}
                                </span>
                            </span>
                        </button>
                        {server.origin === "file" ? (
                            <Button size="sm" variant="ghost" onClick={() => void openMcpConfig()}>mcp.json</Button>
                        ) : (
                            <SettingSwitch label={server.name} checked={server.enabled} disabled={busy} onChange={enabled => {
                                updateUiMcpServer(server.id, { enabled });
                                void refresh(true);
                            }} />
                        )}
                        <Button size="icon" variant="ghost" aria-label={`Manage ${server.name}`} onClick={() => onOpen(server.id)}>
                            <Icon icon={ChevronRight} />
                        </Button>
                    </div>
                );
            })}
            {!filtered.length && !error && (
                <div className="flex flex-col items-center gap-3 py-10 text-sm text-text-muted">
                    {busy ? "Loading servers…" : query ? "No MCP servers match." : "No MCP servers yet."}
                    {!busy && !query && (
                        <Button variant="outline" size="sm" onClick={onAdd}>
                            <Icon icon={Plus} /> Add MCP server
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

export function ServerDetail({
    server,
    status,
    busy,
    onBack,
    refresh,
}: {
    server: ListedMcpServer;
    status?: McpStatusEntry;
    busy: boolean;
    onBack: () => void;
    refresh: (sync?: boolean) => Promise<void>;
}) {
    const [tools, setTools] = useState<McpToolInfo[]>([]);
    const [guidance, setGuidance] = useState("");
    const [working, setWorking] = useState(false);

    const loadTools = useCallback(() => {
        return commands.getMcpTools().then(all => {
            setTools(all.filter(tool => tool.serverId === server.id));
        }).catch(() => setTools([]));
    }, [server.id]);

    useEffect(() => {
        void loadTools();
        let cancelled = false;
        void fetchComposioSkillHint(server.name).then((body) => {
            if (!cancelled && body) setGuidance(body);
        });
        return () => {
            cancelled = true;
        };
    }, [server.id, server.name, status?.status, loadTools]);

    async function signIn() {
        setWorking(true);
        try {
            await commands.mcpStartOAuth(server.id);
            await refresh();
            notify.success(`${server.name} connected.`);
            await loadTools();
        } catch (err) {
            notify.error(thrownText(err, "Sign-in failed."));
            await refresh();
        } finally {
            setWorking(false);
        }
    }

    async function reconnect() {
        setWorking(true);
        try {
            const next = await commands.restartMcpServer(server.id);
            await refresh();
            if (next.error) notify.error(next.error);
            await loadTools();
        } catch (err) {
            notify.error(err instanceof Error ? err.message : "Could not reconnect.");
        } finally {
            setWorking(false);
        }
    }

    async function remove() {
        try {
            setWorking(true);
            await removeUiMcpServer(server.id);
            await refresh(true);
            notify.success(`${server.name} removed.`);
            onBack();
        } catch (err) {
            notify.error(err instanceof Error ? err.message : "Could not remove that server.");
        } finally {
            setWorking(false);
        }
    }

    function setToolEnabled(name: string, enabled: boolean) {
        const current = server.disabledTools ?? [];
        const disabledTools = enabled ? current.filter((tool) => tool !== name) : [...new Set([...current, name])];
        updateUiMcpServer(server.id, { disabledTools });
        void refresh(true);
    }

    const disabled = new Set(server.disabledTools ?? []);

    return (
        <div className="mx-auto w-full max-w-5xl">
            <Button type="button" onClick={onBack} variant="ghost" size="sm" className="mb-6 w-auto">
                <Icon icon={ArrowLeft} />
                Back
            </Button>
            <div className="flex flex-wrap items-center gap-4">
                <ServerMark name={server.name} url={server.url} />
                <div className="min-w-0 flex-1 basis-48">
                    <div className="flex items-center gap-2">
                        <h1 className="truncate text-2xl font-medium leading-8 text-text-primary">{server.name}</h1>
                        <span className="shrink-0 rounded-md border border-border bg-surface-3 px-1.5 py-0.5 text-xs leading-4 text-text-primary">
                            {statusLabel(status?.status)}
                        </span>
                    </div>
                    <p className="mt-1 truncate text-sm leading-5 text-text-muted">
                        {serverAddress(server)}
                        {server.origin === "file" ? " · mcp.json" : ""}
                    </p>
                    {status?.error ? <p className="mt-2 text-sm text-error">{status.error}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {!server.enabled ? null : status?.status === "needs_auth" ? (
                        <Button size="sm" disabled={busy || working} onClick={() => void signIn()}>
                            {working ? "Waiting for the browser…" : "Sign in"}
                        </Button>
                    ) : (
                        <Button variant="ghost" size="sm" className={SETTING_CONTROL_BTN} disabled={busy || working} onClick={() => void reconnect()}>
                            {working ? "Reconnecting…" : "Reconnect"}
                        </Button>
                    )}
                    {server.origin === "ui" ? (
                        <Button variant="ghost" size="sm" className={SETTING_CONTROL_BTN} disabled={busy || working} onClick={() => void remove()}>
                            Remove
                        </Button>
                    ) : (
                        <Button variant="ghost" size="sm" className={SETTING_CONTROL_BTN} onClick={() => void openMcpConfig()}>
                            Edit mcp.json
                        </Button>
                    )}
                </div>
            </div>

            <div className="mt-8">
                {guidance ? (
                    <SettingSection title="Guidance">
                        <p className="px-3.5 py-3 text-sm text-text-muted">{guidance}</p>
                    </SettingSection>
                ) : null}
                <SettingSection title="Tools">
                    <SettingCard>
                        {tools.length === 0 ? (
                            <div className="px-3.5 py-6 text-center text-sm text-text-muted">
                                {status?.status === "needs_auth"
                                    ? "Sign in to load this server’s tools."
                                    : status?.status === "connected"
                                      ? "This server did not publish tools."
                                      : "Connect the server to load its tools."}
                            </div>
                        ) : (
                            tools.map((tool) => (
                                <SettingRow
                                    key={tool.qualifiedName}
                                    title={humanizeToolName(tool.name)}
                                    description={tool.description}
                                >
                                    {server.origin === "ui" ? (
                                        <SettingSwitch
                                            label={tool.name}
                                            disabled={busy || working}
                                            checked={!disabled.has(tool.name)}
                                            onChange={(on) => setToolEnabled(tool.name, on)}
                                        />
                                    ) : (
                                        <span className="text-xs text-text-muted">{disabled.has(tool.name) ? "Off" : "On"}</span>
                                    )}
                                </SettingRow>
                            ))
                        )}
                    </SettingCard>
                </SettingSection>
            </div>
        </div>
    );
}
