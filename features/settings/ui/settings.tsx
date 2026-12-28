"use client";

import { CloseSmall } from "@coolicons/react";

import React, { useMemo, useRef, useState, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { useSearchParams } from "next/navigation";
import {
    useSettings,
    updateSettingSection,
    updateSettings,
    DEFAULT_SETTINGS,
    type ShapeSettings,
} from "@/lib/settings";
import { commands, useProjectState } from "@/lib/backend";
import type { PackageDep, PackageInfo } from "@/lib/backend/types";
import { resolvePackageManager } from "@/lib/workspace/package-manager";
import { notify } from "@/features/notifications";
import { Tooltip } from "@/components/ui/tooltip";
import { useDialogFocusReturn, useOverlayRoot } from "@/lib/ui/overlay-root";
import { SHAPE_PACKAGE_VERSION, resolveShapeClientVersion } from "@/lib/app/client-version";
import { appRoute } from "@/lib/window/app-route";
import { listen, WebviewWindow } from "@/lib/tauri/client-api";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SearchInput } from "@/components/ui/search";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
    SettingRow,
    SettingSection,
    SettingCard,
    SettingSelect,
    SettingSwitch,
    SettingNumberSelect,
    FontFamilySelect,
    TERMINAL_FONT_PRESETS,
    FONT_SIZE_PRESETS,
    SCROLLBACK_PRESETS,
    AUTO_FETCH_INTERVAL_PRESETS,
} from "./shared/controls";
import { AiSettingsPanel } from "./sections/ai";
import { AccountSettingsPanel, GitHubAccountSection, UsageSettingsPanel } from "./sections/account";
import { applyTelemetryPreference } from "@/lib/telemetry";
import { setMockChats, useMockChats } from "@/lib/dev/mock-chats";
import { DevSurfaces } from "./sections/dev-surfaces";
import { nativeChromeKind, setChromePreview, useChromePreviewOverride } from "@/lib/ui/chrome-platform";
import { clearRepoHistory } from "@/lib/workspace/repo-history";
import { SHAPE_API_BASE } from "@/lib/cloud/api";
import {
    checkForAppUpdates,
    downloadAndInstallUpdate,
    getUpdateStatus,
    relaunchToApplyUpdate,
    subscribeUpdateStatus,
} from "@/lib/window/updater";
import { HostedSidebarBack } from "@/features/agent/sidebar/hosted-nav";
import { Icon } from "@/components/ui/icon";
import { ShortcutSettings } from "./sections/shortcuts";
import { SETTINGS_NAV, allSettingsLeaves, type SettingsNavLeaf } from "./shared/nav";
import { PluginsSettingsView } from "./sections/plugins";
import { McpSettingsView } from "./sections/mcp";
import { Skeleton } from "@/features/git/ui/shared/skeletons";
import { useRouter } from "next/navigation";
import { useShapeAuth } from "@/lib/cloud/store";
import { useRuntimeFlag } from "@/lib/runtime/store";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogBody,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
    REPORT_CATEGORIES,
    chatsInCurrentProject,
    submitProblemReport,
    type ReportCategory,
} from "@/lib/feedback/report";

function TerminalSettings({ settings }: { settings: ShapeSettings }) {
    const t = settings.terminal;
    const chromePreview = useChromePreviewOverride();
    const native = nativeChromeKind();
    return (
        <SettingSection id="settings-terminal" title="Integrated Terminal">
            {process.env.NODE_ENV !== "production" ? (
                <SettingRow title="Window chrome" description="Preview Windows or macOS titlebar controls.">
                    <SettingSelect
                        value={chromePreview}
                        options={[
                            { value: "auto", label: `Auto (${native === "macos" ? "macOS" : "Windows"})` },
                            { value: "windows", label: "Windows" },
                            { value: "macos", label: "macOS" },
                        ]}
                        onChange={(v) => {
                            if (v === "windows" || v === "macos" || v === "auto") {
                                setChromePreview(v);
                            }
                        }}
                    />
                </SettingRow>
            ) : null}
            <SettingRow title="Default Shell">
                <SettingSelect
                    value={t.defaultShell}
                    options={[
                        { value: "auto", label: "Auto Detect" },
                        { value: "powershell", label: "PowerShell" },
                        { value: "cmd", label: "Command Prompt" },
                        { value: "git-bash", label: "Git Bash" },
                        { value: "zsh", label: "zsh" },
                        { value: "bash", label: "bash" },
                    ]}
                    onChange={(v) => updateSettingSection("terminal", { defaultShell: v })}
                />
            </SettingRow>
            <SettingRow title="Font Family">
                <FontFamilySelect
                    value={t.fontFamily}
                    presets={TERMINAL_FONT_PRESETS}
                    onChange={(v) => updateSettingSection("terminal", { fontFamily: v })}
                />
            </SettingRow>
            <SettingRow title="Font Size">
                <SettingNumberSelect
                    value={t.fontSize}
                    options={FONT_SIZE_PRESETS}
                    onChange={(v) => updateSettingSection("terminal", { fontSize: v })}
                />
            </SettingRow>
            <SettingRow title="Scrollback Lines">
                <SettingNumberSelect
                    value={t.scrollback}
                    options={SCROLLBACK_PRESETS}
                    formatLabel={(n) => n.toLocaleString()}
                    onChange={(v) => updateSettingSection("terminal", { scrollback: v })}
                />
            </SettingRow>
        </SettingSection>
    );
}

function GitSettings({ settings }: { settings: ShapeSettings }) {
    const g = settings.git;
    return (
        <>
        <GitHubAccountSection />
        <SettingSection id="settings-git" title="GitHub">
            <SettingCard>
            <SettingRow title="Auto fetch">
                <SettingSwitch checked={g.autoFetch} onChange={(v) => updateSettingSection("git", { autoFetch: v })} />
            </SettingRow>
            {g.autoFetch ? (
                <SettingRow title="Fetch interval">
                    <SettingNumberSelect
                        value={g.autoFetchInterval}
                        options={AUTO_FETCH_INTERVAL_PRESETS}
                        formatLabel={(n) => (n >= 60 ? `${n / 60} min` : `${n}s`)}
                        onChange={(v) => updateSettingSection("git", { autoFetchInterval: v })}
                    />
                </SettingRow>
            ) : null}
            <SettingRow title="Confirm before commit">
                <SettingSwitch checked={g.confirmBeforeCommit} onChange={(v) => updateSettingSection("git", { confirmBeforeCommit: v })} />
            </SettingRow>
            </SettingCard>
            <SettingCard>
            <SettingRow title="Pull requests">
                <span className="text-sm text-text-muted">GitHub</span>
            </SettingRow>
            <SettingRow title="Commit attribution">
                <SettingSwitch checked={g.commitAttribution !== false} onChange={(v) => updateSettingSection("git", { commitAttribution: v })} />
            </SettingRow>
            <SettingRow title="Pull request attribution">
                <SettingSwitch checked={g.prAttribution !== false} onChange={(v) => updateSettingSection("git", { prAttribution: v })} />
            </SettingRow>
            </SettingCard>
            <SettingCard>
            <SettingRow title="Show every branch">
                <SettingSwitch checked={g.graphShowAllBranches} onChange={(v) => updateSettingSection("git", { graphShowAllBranches: v })} />
            </SettingRow>
            <SettingRow title="Author avatars">
                <SettingSwitch checked={g.graphAvatars} onChange={(v) => updateSettingSection("git", { graphAvatars: v })} />
            </SettingRow>
            <SettingRow title="Inline blame">
                <SettingSwitch checked={g.blame.enabled} onChange={(v) => updateSettingSection("git", { blame: { enabled: v } })} />
            </SettingRow>
            </SettingCard>
        </SettingSection>
        </>
    );
}

function AiSettings({
    settings,
    page,
}: {
    settings: ShapeSettings;
    page: "models" | "rules" | "context" | "subagents" | "access" | "agent";
}) {
    return <AiSettingsPanel settings={settings} page={page} />;
}

function LintSettings({ settings }: { settings: ShapeSettings }) {
    const eslint = settings.eslint;
    const prettier = settings.prettier;
    return (
        <>
            <SettingSection id="settings-tools-lint" title="ESLint">
                <SettingRow title="Enable ESLint">
                    <SettingSwitch checked={eslint.enable} onChange={(v) => updateSettingSection("eslint", { enable: v })} />
                </SettingRow>
                <SettingRow title="Fix On Save">
                    <SettingSwitch checked={eslint.fixOnSave} onChange={(v) => updateSettingSection("eslint", { fixOnSave: v })} />
                </SettingRow>
            </SettingSection>
            <SettingSection title="Prettier">
                <SettingRow title="Enable Prettier">
                    <SettingSwitch checked={prettier.enable} onChange={(v) => updateSettingSection("prettier", { enable: v })} />
                </SettingRow>
            </SettingSection>
        </>
    );
}

function LspSettings({ settings }: { settings: ShapeSettings }) {
    const lsp = settings.lsp;
    return (
        <>
            <SettingSection id="settings-languages" title="Language servers">
                <SettingCard>
                <SettingRow title="TypeScript / JavaScript">
                    <SettingSwitch checked={lsp.typescript} onChange={(v) => updateSettingSection("lsp", { typescript: v })} />
                </SettingRow>
                <SettingRow title="HTML">
                    <SettingSwitch checked={lsp.html} onChange={(v) => updateSettingSection("lsp", { html: v })} />
                </SettingRow>
                <SettingRow title="CSS / SCSS / Less">
                    <SettingSwitch checked={lsp.css} onChange={(v) => updateSettingSection("lsp", { css: v })} />
                </SettingRow>
                <SettingRow title="JSON">
                    <SettingSwitch checked={lsp.json} onChange={(v) => updateSettingSection("lsp", { json: v })} />
                </SettingRow>
                <SettingRow title="Tailwind CSS">
                    <SettingSwitch checked={lsp.tailwindcss} onChange={(v) => updateSettingSection("lsp", { tailwindcss: v })} />
                </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection title="Editor Assistance">
                <SettingRow title="Emmet">
                    <SettingSwitch checked={lsp.emmet} onChange={(v) => updateSettingSection("lsp", { emmet: v })} />
                </SettingRow>
            </SettingSection>
        </>
    );
}

function NodeSettings({ settings }: { settings: ShapeSettings }) {
    const node = settings.node;
    const { project_path } = useProjectState();
    const [info, setInfo] = useState<PackageInfo | null>(null);
    const [loading, setLoading] = useState(() => Boolean(project_path));
    const [installName, setInstallName] = useState("");

    const pm = resolvePackageManager(project_path);

    const loadPackages = useCallback(async () => {
        if (!project_path) {
            setInfo(null);
            setLoading(false);
            return;
        }
        setLoading(true);
        try {
            const data = await commands.getPackageInfo(project_path, pm);
            setInfo(data);
        } catch {
            setInfo(null);
        } finally {
            setLoading(false);
        }
    }, [project_path, pm]);

    useEffect(() => {
        void loadPackages();
    }, [loadPackages]);

    const allDeps: PackageDep[] = [
        ...(info?.dependencies ?? []),
        ...(info?.dev_dependencies ?? []),
    ];

    return (
        <>
            <SettingSection id="settings-node" title="Node.js">
                <SettingRow title="Coding assistance for Node.js">
                    <SettingSwitch
                        checked={node.codingAssistance}
                        onChange={(v) => {
                            updateSettingSection("node", { codingAssistance: v });
                            updateSettingSection("lsp", { typescript: v });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Package manager">
                    <SettingSelect
                        value={node.packageManager}
                        options={[
                            { value: "auto", label: "Auto-detect" },
                            { value: "npm", label: "npm" },
                            { value: "yarn", label: "yarn" },
                            { value: "pnpm", label: "pnpm" },
                            { value: "bun", label: "bun" },
                        ]}
                        onChange={(v) => updateSettingSection("node", { packageManager: v })}
                        className="w-48"
                    />
                </SettingRow>
            </SettingSection>

            <SettingSection title="Packages" description={project_path ? `Using ${pm} for ${info?.name ?? "project"}` : undefined}>
                <SettingCard>
                {!project_path ? (
                    <div className="px-3.5 py-4 text-sm text-text-muted">Open a folder to view installed packages.</div>
                ) : (
                    <div className="overflow-hidden">
                        <div className="px-3.5 py-3 flex gap-2 items-center border-b border-border">
                            <Input
                                placeholder="Package name to install..."
                                value={installName}
                                onChange={(e) => setInstallName(e.target.value)}
                                className="h-8 text-sm flex-1 rounded-lg bg-surface-3"
                            />
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={!installName.trim() || loading}
                                onClick={async () => {
                                    try {
                                        await commands.npmInstall(project_path, installName.trim(), false, pm);
                                        notify.success("Packages", `Installed ${installName.trim()}`);
                                        setInstallName("");
                                        void loadPackages();
                                    } catch (e) {
                                        notify.error("Install failed", String(e));
                                    }
                                }}
                            >
                                Install
                            </Button>
                            <Button
                                size="sm"
                                variant="default"
                                disabled={loading}
                                onClick={async () => {
                                    try {
                                        await commands.runInstallAll(project_path, pm);
                                        notify.success("Packages", "Dependencies installed");
                                        void loadPackages();
                                    } catch (e) {
                                        notify.error("Install failed", String(e));
                                    }
                                }}
                            >
                                Run install
                            </Button>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="text-left text-text-muted border-b border-border-subtle">
                                        <th className="px-3.5 py-2 font-medium">Package</th>
                                        <th className="px-3 py-2 font-medium">Version</th>
                                        <th className="px-3 py-2 font-medium text-right">Latest</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {loading &&
                                        Array.from({ length: 6 }, (_, i) => (
                                            <tr key={i} aria-hidden>
                                                <td className="px-3.5 py-2">
                                                    <Skeleton className="h-4 w-36" />
                                                </td>
                                                <td className="px-3 py-2">
                                                    <Skeleton className="h-4 w-14" />
                                                </td>
                                                <td className="px-3 py-2">
                                                    <Skeleton className="ml-auto h-4 w-12" />
                                                </td>
                                            </tr>
                                        ))}
                                    {!loading && allDeps.length === 0 && (
                                        <tr><td colSpan={3} className="px-3.5 py-4 text-text-muted">No packages found.</td></tr>
                                    )}
                                    {!loading && allDeps.map((dep) => (
                                        <tr key={dep.name} className="border-b border-border-subtle/40 hover:bg-panel-hover/40">
                                            <td className="px-3.5 py-2 text-text-primary">{dep.name}</td>
                                            <td className="px-3 py-2 text-text-muted">{dep.installed ?? dep.version}</td>
                                            <td className="px-3 py-2 text-right text-text-muted">
                                                {dep.latest && dep.latest !== dep.installed ? dep.latest : "-"}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
                </SettingCard>
            </SettingSection>
        </>
    );
}

function DeveloperSettings({ settings }: { settings: ShapeSettings }) {
    const dev = settings.developer;
    const mockChats = useMockChats();

    return (
        <>
            <SettingSection id="settings-developer" title="Developer">
                <SettingRow title="Developer Tools in context menu" description="Inspect Shape itself from the right-click menu.">
                    <SettingSwitch
                        checked={dev.enableDevTools}
                        onChange={(v) => updateSettingSection("developer", { enableDevTools: v })}
                    />
                </SettingRow>
                {process.env.NODE_ENV !== "production" ? (
                    <>
                        <SettingRow title="Screenshot chats" description="Replace the session list with sample conversations. Nothing is saved.">
                            <SettingSwitch checked={mockChats} onChange={setMockChats} />
                        </SettingRow>
                        <SettingRow
                            stack
                            title="Try a surface"
                            description="Open dialogs, toasts, and panels that otherwise show up only on a specific path. Turn on screenshot chats to read the Notes session."
                        >
                            <DevSurfaces />
                        </SettingRow>
                    </>
                ) : null}
            </SettingSection>
        </>
    );
}

function UpdatesSettings({ settings }: { settings: ShapeSettings }) {
    const u = settings.updates;
    const [version, setVersion] = useState(SHAPE_PACKAGE_VERSION);
    const [busy, setBusy] = useState(false);
    const status = React.useSyncExternalStore(subscribeUpdateStatus, getUpdateStatus, getUpdateStatus);

    useEffect(() => {
        void resolveShapeClientVersion().then(setVersion);
        void (async () => {
            const next = await checkForAppUpdates({ force: true, silent: true });
            if (next.kind === "available" && u.autoUpdate) {
                await downloadAndInstallUpdate();
            }
        })();
    }, [u.autoUpdate]);

    const runAction = async (kind: "check" | "install" | "restart") => {
        setBusy(true);
        try {
            if (kind === "check") {
                await checkForAppUpdates({ force: true, silent: false });
            } else if (kind === "install") {
                await downloadAndInstallUpdate();
            } else {
                await relaunchToApplyUpdate();
            }
        } catch {
            /* status is already set on the updater */
        } finally {
            setBusy(false);
        }
    };

    const downloading = status.kind === "downloading" || status.kind === "checking";

    return (
        <SettingSection id="settings-updates" title="App">
            <SettingCard>
                <SettingRow title={`Version ${version}`}>
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy || downloading}
                        onClick={() => void runAction(status.kind === "ready" ? "restart" : status.kind === "available" ? "install" : "check")}
                    >
                        {status.kind === "ready"
                            ? "Restart"
                            : status.kind === "available"
                              ? "Update"
                              : status.kind === "checking" || downloading
                                ? "Checking…"
                                : "Update"}
                    </Button>
                </SettingRow>
                <SettingRow title="Update Track">
                    <SettingSelect
                        value={u.channel}
                        options={[
                            { value: "stable", label: "Default" },
                            { value: "nightly", label: "Nightly" },
                        ]}
                        onChange={(v) => {
                            const channel = v as ShapeSettings["updates"]["channel"];
                            updateSettingSection("updates", { channel });
                            void (async () => {
                                const next = await checkForAppUpdates({ force: true, silent: true, channel });
                                if (next.kind === "available" && u.autoUpdate) await downloadAndInstallUpdate();
                            })();
                        }}
                    />
                </SettingRow>
                <SettingRow title="Automatic Updates">
                    <SettingSwitch
                        checked={u.autoUpdate}
                        onChange={(v) => {
                            updateSettingSection("updates", { autoUpdate: v });
                            if (v) {
                                void (async () => {
                                    const next = await checkForAppUpdates({ force: true, silent: true });
                                    if (next.kind === "available") await downloadAndInstallUpdate();
                                })();
                            }
                        }}
                    />
                </SettingRow>
            </SettingCard>
        </SettingSection>
    );
}

function PrivacySettings({ settings, part }: { settings: ShapeSettings; part: "notifications" | "privacy" }) {
    const p = settings.privacy;
    const websiteBase = SHAPE_API_BASE;
    if (part === "notifications") {
        const n = settings.notifications;
        return (
            <SettingSection id="settings-notifications" title="Notifications">
                <SettingRow title="Desktop notifications" description="Alerts while Shape is in the background.">
                    <SettingSwitch
                        checked={n.desktopEnabled}
                        onChange={(v) => {
                            updateSettingSection("notifications", { desktopEnabled: v });
                            if (v) {
                                void import("@/lib/notifications/desktop").then(({ ensureNotificationPermission }) =>
                                    ensureNotificationPermission(),
                                );
                            }
                        }}
                    />
                </SettingRow>
                <SettingCard>
                <SettingRow title="Generation finished" description="When a reply is ready.">
                    <SettingSwitch
                        checked={n.onGenerationComplete}
                        disabled={!n.desktopEnabled}
                        onChange={(v) => updateSettingSection("notifications", { onGenerationComplete: v })}
                    />
                </SettingRow>
                <SettingRow title="Approval required" description="When the agent is waiting on you.">
                    <SettingSwitch
                        checked={n.onApprovalRequired}
                        disabled={!n.desktopEnabled}
                        onChange={(v) => updateSettingSection("notifications", { onApprovalRequired: v })}
                    />
                </SettingRow>
                <SettingRow title="Completion sound" description="Play a short tone when a reply finishes.">
                    <SettingSwitch
                        checked={n.completionSound === true}
                        onChange={(v) => updateSettingSection("notifications", { completionSound: v })}
                    />
                </SettingRow>
                </SettingCard>
            </SettingSection>
        );
    }
    return (
        <>
            <SettingSection id="settings-privacy" title="Data Control">
                <SettingRow title="Usage telemetry" description="Anonymous product usage. Never includes chats or files.">
                    <SettingSwitch
                        checked={p.telemetryEnabled}
                        onChange={(v) => {
                            updateSettingSection("privacy", { telemetryEnabled: v });
                            void applyTelemetryPreference(v);
                        }}
                    />
                </SettingRow>
                <SettingRow title="Clear recent folders">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            clearRepoHistory();
                            window.dispatchEvent(new Event("shape-repo-history-changed"));
                        }}
                    >
                        Clear
                    </Button>
                </SettingRow>
                <SettingRow title="Clear current chat">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            void commands.clearChatHistory().then(() => {
                                window.dispatchEvent(new CustomEvent("shape-chat-refresh"));
                            });
                        }}
                    >
                        Clear
                    </Button>
                </SettingRow>
                <SettingRow
                    title="Clear cache"
                    description="Clear local scratch files and the search index."
                >
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            void commands.clearShapeLocalData().then((cleared) => {
                                notify.info(
                                    "Cache cleared",
                                    cleared.length ? cleared.join(", ") : "Nothing to clear",
                                );
                            }).catch((err: unknown) => {
                                notify.error("Could not clear cache", err instanceof Error ? err.message : String(err));
                            });
                        }}
                    >
                        Clear
                    </Button>
                </SettingRow>
                <SettingRow title="Skip checkpoint restore confirm" description="Restore a checkpoint without asking first.">
                    <SettingSwitch
                        checked={p.skipCheckpointRestoreConfirm}
                        onChange={(v) => updateSettingSection("privacy", { skipCheckpointRestoreConfirm: v })}
                    />
                </SettingRow>
            </SettingSection>
            <FeedbackSection />
            <SettingSection title="Legal">
                <SettingCard>
                <div className="px-3.5 py-2 text-sm">
                    <button
                        type="button"
                        className="block text-text-muted hover:text-text-primary transition-colors"
                        onClick={() => void commands.openUrlExternal(`${websiteBase}/terms`)}
                    >
                        Terms of Service
                    </button>
                    <button
                        type="button"
                        className="block text-text-muted hover:text-text-primary transition-colors"
                        onClick={() => void commands.openUrlExternal(`${websiteBase}/privacy`)}
                    >
                        Privacy Policy
                    </button>
                </div>
                </SettingCard>
            </SettingSection>
        </>
    );
}

function FeedbackSection() {
    const { project_path } = useProjectState();
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState("");
    const [category, setCategory] = useState<ReportCategory>("Agent / AI");
    const [chats, setChats] = useState<{ id: string; title: string }[]>([]);
    const [linkedId, setLinkedId] = useState<string>("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const [sent, setSent] = useState(false);
    const sendingRef = useRef(false);
    const messageRef = useRef<HTMLTextAreaElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);

    const close = (nextOpen: boolean) => {
        if (sendingRef.current) return;
        setOpen(nextOpen);
        if (!nextOpen) {
            setMessage("");
            setLinkedId("");
            setError("");
            setSent(false);
        }
    };

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setChats([]);
        setLinkedId("");
        void chatsInCurrentProject(project_path).then((list) => {
            if (!cancelled) setChats(list.filter((c) => !c.archived).map((c) => ({ id: c.id, title: c.title || "Untitled" })));
        }).catch(() => undefined);
        return () => { cancelled = true; };
    }, [open, project_path]);

    useEffect(() => {
        if (sent) closeRef.current?.focus({ preventScroll: true });
    }, [sent]);

    async function send() {
        if (sendingRef.current) return;
        const text = message.trim();
        if (text.length < 5) {
            setError("Write a bit more about what happened.");
            messageRef.current?.focus();
            return;
        }
        sendingRef.current = true;
        setSending(true);
        setError("");
        try {
            const conversation = linkedId
                ? (await chatsInCurrentProject(project_path)).find((c) => c.id === linkedId)
                : null;
            if (linkedId && !conversation) throw new Error("That chat is no longer available. Choose another chat or send without one.");
            await submitProblemReport({
                category,
                message: text,
                conversation,
            });
            setSent(true);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Send failed");
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    }

    return (
        <>
            <SettingSection title="Feedback">
                <SettingRow title="Report a problem" description="Send a report to the team.">
                    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                        Report
                    </Button>
                </SettingRow>
            </SettingSection>
            <AlertDialog open={open} onOpenChange={close}>
                <AlertDialogContent sizeClassName="max-w-md" onOpenAutoFocus={(event) => {
                    if (!messageRef.current) return;
                    event.preventDefault();
                    messageRef.current.focus({ preventScroll: true });
                }}>
                    {sent ? (
                        <>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Report sent</AlertDialogTitle>
                                <AlertDialogDescription>
                                    Thanks, we&apos;ll look into it.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <Button ref={closeRef} type="button" size="sm" onClick={() => close(false)}>
                                    Close
                                </Button>
                            </AlertDialogFooter>
                        </>
                    ) : (
                        <>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Report a problem</AlertDialogTitle>
                                <AlertDialogDescription>
                                    Describe what went wrong. You can attach one chat from this project.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogBody>
                                <label htmlFor="report-category" className="mb-1 block text-sm text-text-muted">Category</label>
                                <select
                                    id="report-category"
                                    className="mb-3 w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-sm"
                                    value={category}
                                    disabled={sending}
                                    onChange={(e) => setCategory(e.target.value as ReportCategory)}
                                >
                                    {REPORT_CATEGORIES.map((c) => (
                                        <option key={c} value={c}>{c}</option>
                                    ))}
                                </select>
                                <label htmlFor="report-chat" className="mb-1 block text-sm text-text-muted">Link a chat (optional)</label>
                                <select
                                    id="report-chat"
                                    className="mb-3 w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-sm"
                                    value={linkedId}
                                    disabled={sending}
                                    onChange={(e) => setLinkedId(e.target.value)}
                                >
                                    <option value="">None — do not attach a chat</option>
                                    {chats.map((c) => (
                                        <option key={c.id} value={c.id}>{c.title}</option>
                                    ))}
                                </select>
                                <Textarea
                                    ref={messageRef}
                                    value={message}
                                    onChange={(e) => setMessage(e.target.value)}
                                    placeholder="What were you doing?"
                                    aria-label="Problem description"
                                    readOnly={sending}
                                    className="min-h-32"
                                />
                                {error ? <p className="mt-2 text-sm text-error" role="alert">{error}</p> : null}
                            </AlertDialogBody>
                            <AlertDialogFooter>
                                <AlertDialogCancel asChild>
                                    <Button type="button" variant="ghost" size="sm" disabled={sending}>
                                        Cancel
                                    </Button>
                                </AlertDialogCancel>
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={!message.trim() || sending}
                                    onClick={() => void send()}
                                >
                                    {sending ? "Sending…" : "Send report"}
                                </Button>
                            </AlertDialogFooter>
                        </>
                    )}
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}

function PythonSettings({ settings }: { settings: ShapeSettings }) {
    const { project_path } = useProjectState();
    const selected = settings.python?.interpreterPath ?? "auto";
    const [interpreters, setInterpreters] = useState<{ path: string; label: string; version?: string }[]>([]);

    useEffect(() => {
        let cancelled = false;
        void import("@/lib/editor/python-interpreters").then(({ discoverPythonInterpreters }) =>
            discoverPythonInterpreters(project_path).then((list) => {
                if (!cancelled) setInterpreters(list);
            }),
        );
        return () => {
            cancelled = true;
        };
    }, [project_path, selected]);

    const options = [
        { value: "auto", label: "Auto detect on PATH" },
        ...interpreters.map((i) => ({
            value: i.path,
            label: i.version ? `Python ${i.version}  ${i.path}` : `${i.label || "Python"}  ${i.path}`,
        })),
    ];
    if (selected !== "auto" && !options.some((o) => o.value === selected)) {
        options.push({ value: selected, label: selected });
    }

    return (
        <SettingSection id="settings-python" title="Python">
            <SettingRow title="Interpreter">
                <div className="flex items-center gap-2">
                    <SettingSelect
                        value={selected}
                        options={options}
                        onChange={(v) => updateSettingSection("python", { interpreterPath: v })}
                    />
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            void (async () => {
                                const { open } = await import("@tauri-apps/plugin-dialog");
                                const picked = await open({
                                    multiple: false,
                                    title: "Select Python executable",
                                });
                                if (typeof picked === "string" && picked) {
                                    updateSettingSection("python", { interpreterPath: picked });
                                }
                            })();
                        }}
                    >
                        Browse…
                    </Button>
                </div>
            </SettingRow>
        </SettingSection>
    );
}

function ToolsSettings({ settings }: { settings: ShapeSettings }) {
    return (
        <>
            <LintSettings settings={settings} />
            <NodeSettings settings={settings} />
            <PythonSettings settings={settings} />
        </>
    );
}

export function SettingsView({
    navPortalTarget,
    sidebarExpanded = true,
    onBack,
    dialog = false,
    category,
    section,
}: {
    /** When set, the settings nav is rendered into this element (agent sidebar). */
    navPortalTarget?: HTMLElement | null;
    /** Agent sidebar expanded. When false, only Back stays in the rail. */
    sidebarExpanded?: boolean;
    onBack?: () => void;
    /** Centered popup instead of a full page. */
    dialog?: boolean;
    category?: string;
    section?: string;
} = {}) {
    const settings = useSettings();
    const auth = useShapeAuth();
    const agentsOn = useRuntimeFlag("desktop_agents", true);
    const pluginsNavDisabled = !auth.loggedIn || Boolean(auth.offline);
    const searchParams = useSearchParams();
    const router = useRouter();
    const [query, setQuery] = useState("");
    const [activeLeafId, setActiveLeafId] = useState("account-profile");
    const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const overlayRoot = useOverlayRoot();
    const focusReturn = useDialogFocusReturn();

    const resolveTargetFromDeepLink = useCallback((category?: string | null, section?: string | null): string | null => {
        if (section && ["shortcuts", "keybindings", "keyboard-shortcuts"].includes(section)) return "settings-shortcuts";
        if (section === "plugins") return "settings-ai-plugins";
        if (section === "mcp" || section === "integrations") return "settings-mcp";
        if (section === "rules" || section === "workflows" || section === "access" || section === "permissions" || section === "context" || section === "skills" || section === "memories") {
            return "settings-ai-agent";
        }
        if (section === "subagents" || section === "subagent") return "settings-ai-subagents";
        switch (category) {
            case "account":
            case "general":
                return "settings-account";
            case "ai":
            case "agents":
                return "settings-ai-models";
            case "editor":
            case "appearance":
                return "settings-terminal";
            case "terminal":
                return "settings-terminal";
            case "git":
            case "github":
                return "settings-git";
            case "advanced":
            case "application":
                return "settings-updates";
            case "keyboard-shortcuts":
            case "keybindings":
            case "shortcuts":
                return "settings-shortcuts";
            default:
                return null;
        }
    }, []);

    const applyNavigation = useCallback(
        (category?: string | null, section?: string | null) => {
            const target = resolveTargetFromDeepLink(category, section);
            if (!target) return;
            const leaf = allSettingsLeaves().find((l) => l.targetId === target);
            if (leaf) setActiveLeafId(leaf.id);
        },
        [resolveTargetFromDeepLink],
    );

    useEffect(() => {
        applyNavigation(category ?? searchParams.get("category"), section ?? searchParams.get("section"));
    }, [category, section, searchParams, applyNavigation]);

    useEffect(() => {
        const handler = (event: Event) => {
            const custom = event as CustomEvent<{ category?: string; section?: string; path?: string }>;
            if (custom.detail?.path) {
                router.push(custom.detail.path);
                return;
            }
            applyNavigation(custom.detail?.category, custom.detail?.section);
        };
        window.addEventListener("shape-settings-navigate", handler as EventListener);
        let unlisten: (() => void) | null = null;
        void listen<{ category?: string; section?: string; path?: string }>(
            "shape-settings-navigate",
            (event) => {
                if (event.payload?.path) {
                    router.push(event.payload.path);
                    return;
                }
                applyNavigation(event.payload.category, event.payload.section);
            },
        )
            .then((fn) => {
                unlisten = fn;
            })
            .catch(() => undefined);
        return () => {
            window.removeEventListener("shape-settings-navigate", handler as EventListener);
            unlisten?.();
        };
    }, [applyNavigation, router]);

    const filteredNav = useMemo(() => {
        const hide = new Set<string>();
        if (!agentsOn) {
            hide.add("ai-subagents");
        }
        const q = query.trim().toLowerCase();
        return SETTINGS_NAV.map((group) => ({
            ...group,
            children: group.children.filter((leaf) => {
                if (hide.has(leaf.id)) return false;
                if (!q) return true;
                return leaf.label.toLowerCase().includes(q) || group.label.toLowerCase().includes(q);
            }),
        })).filter((group) => group.children.length > 0);
    }, [agentsOn, query]);

    const onLeafClick = (leaf: SettingsNavLeaf) => {
        if (leaf.href) {
            router.push(leaf.href);
            return;
        }
        setActiveLeafId(leaf.id);
    };

    const frame = (
        <div
            className={cn(
                "flex h-full min-h-0 w-full min-w-0 overflow-hidden",
                dialog || navPortalTarget ? "bg-panel" : "bg-background",
            )}
        >
            {(() => {
                const collapsed = Boolean(navPortalTarget) && !sidebarExpanded;
                const nav = (
                    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
                        {onBack && !dialog ? (
                            <HostedSidebarBack
                                label="Chat"
                                onBack={onBack}
                                collapsed={collapsed}
                            />
                        ) : null}
                        {collapsed ? null : (
                            <>
                                <div className="shrink-0 px-2 pb-2 mt-1">
                                    <SearchInput
                                        ref={searchRef}
                                        hideIcon
                                        placeholder="Search Settings"
                                        value={query}
                                        onChange={(e) => setQuery(e.target.value)}
                                        className="w-full bg-transparent! mt-1"
                                    />
                                </div>
                                <nav aria-label="Settings sections" className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
                                    {filteredNav.length === 0 ? (
                                        <div className="px-1.5 py-2 text-sm text-text-muted">
                                            <p role="status">No matching settings</p>
                                            <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => {
                                                setQuery("");
                                                searchRef.current?.focus();
                                            }}>
                                                Clear search
                                            </Button>
                                        </div>
                                    ) : null}
                                    {filteredNav.map((group) => (
                                        <div key={group.id}>
                                            <div className="px-1.5 pb-1 text-sm text-text-muted/50">{group.label}</div>
                                            <div className="space-y-0.5">
                                                {group.children.map((leaf) => {
                                                    const active = activeLeafId === leaf.id;
                                                    const disabled = leaf.id === "plugins" && pluginsNavDisabled;
                                                    const button = (
                                                        <button
                                                            type="button"
                                                            aria-current={active ? "page" : undefined}
                                                            aria-disabled={disabled || undefined}
                                                            onClick={() => { if (!disabled) onLeafClick(leaf); }}
                                                            className={cn(
                                                                "flex h-9 w-full items-center gap-1.5 rounded-lg px-2 text-left text-sm",
                                                                active
                                                                    ? "bg-panel-hover text-text-primary"
                                                                    : "text-text-secondary hover:bg-panel-hover/50 hover:text-text-primary",
                                                                disabled && "cursor-not-allowed opacity-40",
                                                            )}
                                                        >
                                                            <Icon icon={leaf.icon} className="icon-md settings-nav-icon"/>
                                                            <span className="min-w-0 flex-1 truncate">{leaf.label}</span>
                                                        </button>
                                                    );
                                                    return disabled ? (
                                                        <Tooltip key={leaf.id} content={auth.loggedIn ? "Connect to the internet to manage plugins" : "Sign in to manage plugins"}>
                                                            {button}
                                                        </Tooltip>
                                                    ) : <React.Fragment key={leaf.id}>{button}</React.Fragment>;
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </nav>
                                <div className="shrink-0 px-2 pb-2">
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="mt-0.5 h-8 w-full justify-start px-1.5! text-sm"
                                        onClick={() => setResetConfirmOpen(true)}
                                    >
                                        Reset to Defaults
                                    </Button>
                                </div>
                            </>
                        )}
                    </div>
                );
                if (navPortalTarget && !dialog) return createPortal(nav, navPortalTarget);
                return (
                    <aside className="flex w-[min(18rem,40%)] shrink-0 flex-col overflow-hidden bg-card">
                        {nav}
                    </aside>
                );
            })()}
            <section className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
                {activeLeafId === "plugins" ? (
                    <div className="absolute inset-0 min-h-0">
                        <PluginsSettingsView />
                    </div>
                ) : activeLeafId === "mcp" ? (
                    <div className="absolute inset-0 min-h-0">
                        <McpSettingsView />
                    </div>
                ) : (
                    <div className="absolute inset-0 overflow-y-auto px-4 py-8 sm:px-8">
                        <div className="mx-auto w-full max-w-4xl">
                            <h1 className="mb-6 text-2xl font-medium text-text-primary">
                                {allSettingsLeaves().find((leaf) => leaf.id === activeLeafId)?.label}
                            </h1>
                            {activeLeafId === "account-profile" ? <AccountSettingsPanel /> : null}
                            {activeLeafId === "ai-models" ? <AiSettings settings={settings} page="models" /> : null}
                            {activeLeafId === "ai-subagents" ? <AiSettings settings={settings} page="subagents" /> : null}
                            {activeLeafId === "ai-agent" ? (
                                <div id="settings-ai-agent">
                                    <AiSettings settings={settings} page="agent" />
                                </div>
                            ) : null}
                            {activeLeafId === "account-usage" ? <UsageSettingsPanel /> : null}
                            {activeLeafId === "terminal" ? <TerminalSettings settings={settings} /> : null}
                            {activeLeafId === "github" ? <GitSettings settings={settings} /> : null}
                            {activeLeafId === "shortcuts" ? <ShortcutSettings /> : null}
                            {activeLeafId === "updates" ? <UpdatesSettings settings={settings} /> : null}
                            {activeLeafId === "notifications" ? <PrivacySettings settings={settings} part="notifications" /> : null}
                            {activeLeafId === "privacy" ? <PrivacySettings settings={settings} part="privacy" /> : null}
                            {activeLeafId === "developer" ? <DeveloperSettings settings={settings} /> : null}
                        </div>
                    </div>
                )}
            </section>

            <AlertDialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Reset all settings?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Account and files stay.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel asChild>
                            <Button variant="ghost" size="sm">
                                Cancel
                            </Button>
                        </AlertDialogCancel>
                        <AlertDialogAction asChild>
                            <Button
                                size="sm"
                                onClick={() => {
                                    localStorage.removeItem("shape-settings-v1");
                                    updateSettings(DEFAULT_SETTINGS);
                                    setResetConfirmOpen(false);
                                }}
                            >
                                Reset
                            </Button>
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
    if (!dialog) return frame;
    const panelClass = "flex h-[min(740px,calc(100vh-48px))] w-[min(1120px,calc(100vw-48px))] overflow-hidden rounded-xl border border-border-subtle bg-panel shadow-lg";
    if (!onBack) {
        return (
            <div className="fixed inset-0 z-overlay flex items-center justify-center bg-black/55 p-6">
                <div className={cn("relative", panelClass)}>{frame}</div>
            </div>
        );
    }
    return (
        <Dialog.Root open onOpenChange={(open) => { if (!open) onBack(); }}>
            <Dialog.Portal container={overlayRoot}>
                <Dialog.Overlay className="fixed inset-0 z-overlay bg-black/55" />
                <div data-tauri-drag-region className="fixed inset-x-0 top-0 z-titlebar-controls h-titlebar bg-transparent" />
                <Dialog.Content
                    className={cn("fixed left-1/2 top-1/2 z-overlay-content -translate-x-1/2 -translate-y-1/2 outline-none", panelClass)}
                    aria-describedby={undefined}
                    aria-modal="true"
                    onPointerDownOutside={(event) => {
                        const node = event.target;
                        if (node instanceof Element && node.closest("[data-tauri-drag-region]")) {
                            event.preventDefault();
                        }
                    }}
                    onInteractOutside={(event) => {
                        const node = event.target;
                        if (node instanceof Element && node.closest("[data-tauri-drag-region]")) {
                            event.preventDefault();
                        }
                    }}
                    onOpenAutoFocus={(event) => {
                        focusReturn.capture();
                        if (searchRef.current) {
                            event.preventDefault();
                            searchRef.current.focus({ preventScroll: true });
                        }
                    }}
                    onCloseAutoFocus={focusReturn.restore}
                >
                    <Dialog.Title className="sr-only">Settings</Dialog.Title>
                    <Tooltip content="Close settings">
                        <Dialog.Close asChild>
                            <button
                                type="button"
                                aria-label="Close settings"
                                className="absolute top-3 right-3 z-10 flex size-8 items-center justify-center rounded-full border border-border/20 bg-surface-5 text-text-muted hover:bg-panel-hover hover:text-text-primary"
                            >
                                <Icon icon={CloseSmall} />
                            </button>
                        </Dialog.Close>
                    </Tooltip>
                    {frame}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
