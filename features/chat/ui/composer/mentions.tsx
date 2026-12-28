"use client";

import { ArrowLeft, GitPullRequest, ChatConversation, Blocks, Code, CodeBlock, File, FileText, Files, BookOpen, Globe, Search, Target, Terminal, Mcp } from "@coolicons/react";




import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { type IconGlyph, Icon } from "@/components/ui/icon";


import { FileIcon } from "@/components/ui/file-icon";
import { Favicon } from "@/components/ui/favicon";
import { SearchInput } from "@/components/ui/search";
import { cn } from "@/lib/utils";
import { commands, useProjectState } from "@/lib/backend";
import { formatMentionToken, type ChatMention } from "@/lib/chat/mentions";
import { workflowSlashToken, type AgentWorkflow } from "@/lib/chat/workflows";
import { BUILTIN_COMMANDS } from "@/lib/chat/builtin-commands";
import { hostnameOf } from "@/lib/ui/favicon";
import { getPreviewCurrentUrl } from "@/features/preview/store";
import { fetchPlugins, peekPluginsCache, type PluginRow } from "@/lib/plugins/api";
import { listSkills, skillIdFromName, subscribeSkills, type Skill } from "@/lib/chat/skills";
import { ensureFreshScan, useSkillIndex } from "@/lib/chat/skill-index";
import { PluginLogo } from "@/components/ui/plugin-logo";

type CategoryId = "files" | "code" | "docs" | "terminals" | "chats" | "branch" | "browser" | "mcp" | "plugins" | "skills" | null;

const CATEGORIES: {
    id: Exclude<CategoryId, null>;
    label: string;
    icon: IconGlyph;
}[] = [
    { id: "files", label: "Files & Folders", icon: Files },
    { id: "code", label: "Code", icon: CodeBlock },
    { id: "docs", label: "Docs", icon: BookOpen },
    { id: "branch", label: "Git", icon: GitPullRequest },
    { id: "chats", label: "Past Chats", icon: ChatConversation },
    { id: "plugins", label: "Plugins", icon: Blocks },
    { id: "skills", label: "Skills", icon: FileText },
    { id: "mcp", label: "MCP Servers", icon: Mcp },
    { id: "terminals", label: "Terminals", icon: Terminal },
];

function pathDir(path: string): string {
    const parts = path.replace(/\\/g, "/").split("/");
    if (parts.length <= 1) return "";
    const dir = parts.slice(0, -1).join("/");
    if (dir.length <= 28) return dir;
    return `…${dir.slice(-26)}`;
}

export function MentionPicker({
    open,
    query,
    onPick,
    onClose,
    anchorRef,
    boxRef,
    caretIndex,
    mode = "mention",
    workflows = [],
}: {
    open: boolean;
    query: string;
    onPick: (token: string) => void;
    onClose: () => void;
    anchorRef?: RefObject<HTMLTextAreaElement | null>;
    boxRef?: RefObject<HTMLDivElement | null>;
    /** Index of the `@` that opened the menu (not the caret end of the query). */
    caretIndex?: number;
    mode?: "mention" | "slash";
    workflows?: AgentWorkflow[];
}) {
    const { project_path } = useProjectState();
    const [files, setFiles] = useState<string[]>([]);
    const [chats, setChats] = useState<{ id: string; title: string }[]>([]);
    const [mcpServers, setMcpServers] = useState<{ id: string; name: string }[]>([]);
    const [plugins, setPlugins] = useState<PluginRow[]>(() => peekPluginsCache()?.plugins ?? []);
    const [skills, setSkills] = useState<Skill[]>(() => listSkills());
    const { scan } = useSkillIndex();
    const scanItems = scan?.items ?? [];
    const [activeCategory, setActiveCategory] = useState<CategoryId>(null);
    const [highlight, setHighlight] = useState(0);
    const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
    const [menuEl, setMenuEl] = useState<HTMLDivElement | null>(null);
    const [filter, setFilter] = useState("");
    const [mounted, setMounted] = useState(open);
    const [leaving, setLeaving] = useState(false);
    const [wasOpen, setWasOpen] = useState(open);
    const [ready, setReady] = useState(false);
    const [panelMode, setPanelMode] = useState(mode);

    useEffect(() => {
        if (open) setFilter(query);
    }, [open, query]);

    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setMounted(true);
            setLeaving(false);
            setReady(false);
            setPanelMode(mode);
        } else if (mounted) {
            setLeaving(true);
        }
    }

    if (open && mode !== panelMode) {
        setPanelMode(mode);
    }

    useEffect(() => {
        if (!leaving) return;
        const timer = window.setTimeout(() => {
            setMounted(false);
            setLeaving(false);
            setReady(false);
            setPos(null);
        }, 150);
        return () => window.clearTimeout(timer);
    }, [leaving]);

    const q = filter.trim().toLowerCase();

    useLayoutEffect(() => {
        if (!open) return;
        const box = boxRef?.current ?? anchorRef?.current;
        const update = () => {
            if (!box) return;
            const rect = box.getBoundingClientRect();
            const measured = menuEl?.offsetHeight;
            const menuHeight = measured && measured > 0 ? measured : 280;
            const width = rect.width;
            let top = rect.top - menuHeight - 6;
            if (top < 8) top = 8;
            setPos((prev) =>
                prev && prev.left === rect.left && prev.top === top && prev.width === width
                    ? prev
                    : { left: rect.left, top, width },
            );
            if (menuEl) setReady(true);
        };
        update();
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        return () => {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
        };
    }, [open, anchorRef, boxRef, filter, activeCategory, menuEl, files.length, chats.length, mode, workflows.length]);

    useEffect(() => {
        if (!open && !leaving) {
            setActiveCategory(null);
            setHighlight(0);
        }
    }, [open, leaving, mode]);

    useEffect(() => {
        if (!open || mode !== "mention" || !project_path) return;
        let cancelled = false;
        void (async () => {
            try {
                const results = await commands.searchProjectFiles(filter || "", 40);
                if (!cancelled) {
                    setFiles(results.map((r) => (r.relative_path || r.path).replace(/\\/g, "/")));
                }
            } catch {
                if (!cancelled) setFiles([]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, mode, project_path, filter]);

    useEffect(() => {
        if (!open || mode !== "mention") return;
        let cancelled = false;
        void (async () => {
            try {
                const list = await commands.getConversations(project_path ?? undefined);
                if (!cancelled) {
                    setChats(
                        list.slice(0, 20).map((c) => ({
                            id: c.id,
                            title: c.title || "Chat",
                        })),
                    );
                }
            } catch {
                if (!cancelled) setChats([]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, mode, project_path]);

    useEffect(() => {
        if (!open || mode !== "mention") return;
        let cancelled = false;
        void (async () => {
            try {
                const statuses = await commands.getMcpStatus();
                if (cancelled) return;
                setMcpServers(
                    statuses
                        .filter((s) => String(s.status || "").toLowerCase() === "connected")
                        .map((s) => ({
                            id: s.id,
                            name: s.name || s.id,
                        })),
                );
            } catch {
                if (!cancelled) setMcpServers([]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, mode]);

    useEffect(() => {
        if (!open || mode !== "mention") return;
        let cancelled = false;
        const cached = peekPluginsCache()?.plugins;
        if (cached) setPlugins(cached);
        void fetchPlugins()
            .then((data) => {
                if (!cancelled) setPlugins(data.plugins);
            })
            .catch(() => {
                if (!cancelled && !cached) setPlugins([]);
            });
        return () => {
            cancelled = true;
        };
    }, [open, mode]);

    useEffect(() => subscribeSkills(() => setSkills(listSkills())), []);
    // Find skills sitting in the project's or the user's skill folders.
    useEffect(() => {
        if (open && mode === "mention") ensureFreshScan();
    }, [open, mode]);

    const fileMentions: ChatMention[] = useMemo(() => {
        return files
            .filter((path) => !q || path.toLowerCase().includes(q))
            .slice(0, 10)
            .map((path) => ({
                kind: path.endsWith("/") ? ("folder" as const) : ("file" as const),
                path,
                label: path.split("/").pop() || path,
            }));
    }, [files, q]);

    const pluginMentions: ChatMention[] = useMemo(() => {
        return plugins
            .filter((p) =>
                !q
                || p.name.toLowerCase().includes(q)
                || p.toolkit.toLowerCase().includes(q)
                || p.description.toLowerCase().includes(q),
            )
            .sort((a, b) => Number(b.connected) - Number(a.connected))
            .slice(0, 20)
            .map((p) => ({
                kind: "plugin" as const,
                id: p.toolkit,
                path: p.toolkit,
                label: p.name,
            }));
    }, [plugins, q]);

    const categoryItems: ChatMention[] = useMemo(() => {
        if (activeCategory === "files") return fileMentions;
        if (activeCategory === "docs") {
            return files
                .filter((path) => /\.(md|mdx|txt|rst)$/i.test(path) || /(^|\/)docs\//i.test(path))
                .filter((path) => !q || path.toLowerCase().includes(q))
                .slice(0, 20)
                .map((path) => ({
                    kind: "docs" as const,
                    path,
                    label: path.split("/").pop() || path,
                }));
        }
        if (activeCategory === "code") {
            return [
                { kind: "codebase" as const, label: "Codebase" },
                { kind: "selection" as const, label: "Selection" },
            ].filter((m) => !q || m.label.toLowerCase().includes(q));
        }
        if (activeCategory === "plugins") return pluginMentions;
        if (activeCategory === "skills") {
            const installed = skills
                .filter((skill) => !q || skill.name.toLowerCase().includes(q) || skill.id.includes(q))
                .map((skill) => ({
                    kind: "skill" as const,
                    id: skill.id,
                    path: skill.id,
                    label: skill.name,
                }));
            // Skills found in `.claude/skills`, `.agents/skills`, and the user's
            // own folders can be mentioned without importing them first.
            const installedIds = new Set(skills.map((skill) => skill.id));
            const rows: ChatMention[] = [...installed];
            for (const item of scanItems) {
                if (item.projectPath !== (project_path ?? "")) continue;
                const id = skillIdFromName(item.name);
                if (installedIds.has(id)) continue;
                if (q && !item.name.toLowerCase().includes(q) && !id.includes(q) && !item.relPath.toLowerCase().includes(q)) continue;
                rows.push({ kind: "skill", id, path: item.relPath, label: `${item.name} · ${item.rootLabel}` });
            }
            return rows;
        }
        if (activeCategory === "chats") {
            return chats
                .filter((c) => !q || c.title.toLowerCase().includes(q))
                .map((c) => ({
                    kind: "chat" as const,
                    path: c.id,
                    id: c.id,
                    label: c.title || "Chat",
                }));
        }
        if (activeCategory === "mcp") {
            return mcpServers
                .filter((s) => !q || s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
                .map((s) => ({
                    kind: "mcp" as const,
                    id: s.id,
                    path: s.id,
                    label: s.name || s.id,
                }));
        }
        if (activeCategory === "terminals") {
            return [{ kind: "terminal" as const, path: "active", label: "Active terminal" }];
        }
        if (activeCategory === "branch") {
            return [{ kind: "branch" as const, path: "main", label: "Diff with main" }];
        }
        if (activeCategory === "browser") {
            const raw = filter.trim();
            const host = hostnameOf(raw);
            const currentUrl = getPreviewCurrentUrl();
            const items: ChatMention[] = [
                {
                    kind: "browser" as const,
                    path: currentUrl || "current",
                    label: currentUrl
                        ? `Current page (${hostnameOf(currentUrl) || currentUrl})`
                        : "Current page",
                },
            ];
            if (host && /\./.test(host)) {
                items.unshift({
                    kind: "browser",
                    path: /^https?:\/\//i.test(raw) ? raw : `https://${host}`,
                    label: host,
                });
            }
            return items;
        }
        return [];
    }, [activeCategory, fileMentions, files, chats, mcpServers, pluginMentions, skills, scanItems, project_path, q, filter]);

    const rootItems = useMemo(() => {
        if (activeCategory) return categoryItems;
        return fileMentions.slice(0, 8);
    }, [activeCategory, categoryItems, fileMentions]);

    const slashItems = useMemo(() => {
        const needle = q.replace(/^\//, "").toLowerCase();
        const builtins = BUILTIN_COMMANDS
            .filter((command) => {
                if (!needle) return true;
                return command.id.startsWith(needle) || command.name.toLowerCase().startsWith(needle);
            })
            .map((command): AgentWorkflow => ({
                id: `builtin-${command.id}`,
                name: command.hint,
                trigger: command.id,
                prompt: "",
                when: "slash",
            }));
        return [...builtins, ...workflows.filter(w => w.when !== "phrase")]
            .map((w) => {
                const trigger = w.trigger.trim();
                const triggerKey = trigger.replace(/^\/+/, "").toLowerCase();
                const name = w.name.toLowerCase();
                let score = 0;
                if (!needle) score = 1;
                else if (triggerKey === needle || trigger.toLowerCase() === `/${needle}`) score = 3;
                else if (triggerKey.startsWith(needle) || name.startsWith(needle)) score = 2;
                else if (triggerKey.includes(needle) || name.includes(needle)) score = 1;
                return { w, score };
            })
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .map((x) => x.w)
            .slice(0, 20);
    }, [workflows, q]);

    const visibleCategories = useMemo(() => {
        if (activeCategory) return [];
        if (!q) return CATEGORIES;
        return CATEGORIES.filter((c) => c.label.toLowerCase().includes(q));
    }, [activeCategory, q]);

    const showCategories = panelMode === "mention" && !activeCategory;
    const listLen = panelMode === "slash" ? slashItems.length : rootItems.length;

    useEffect(() => {
        setHighlight(0);
    }, [activeCategory, filter, rootItems.length, slashItems.length, mode]);

    const pickItem = (item: ChatMention) => {
        onPick(`${formatMentionToken(item)} `);
        onClose();
    };

    const pickSlash = (w: AgentWorkflow) => {
        onPick(`${workflowSlashToken(w)} `);
        onClose();
    };

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
            if (e.key === "Escape") {
                e.preventDefault();
                if (mode === "mention" && activeCategory) setActiveCategory(null);
                else onClose();
                return;
            }
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlight((h) => Math.min(h + 1, Math.max(listLen - 1, 0)));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlight((h) => Math.max(h - 1, 0));
            } else if (e.key === "Enter" || (e.key === "Tab" && listLen > 0)) {
                e.preventDefault();
                if (mode === "slash") {
                    if (slashItems[highlight]) pickSlash(slashItems[highlight]);
                } else if (rootItems[highlight]) {
                    pickItem(rootItems[highlight]);
                }
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [open, activeCategory, rootItems, slashItems, highlight, onClose, mode, listLen]);

    if (!mounted) return null;

    const placed = Boolean(pos && ready);
    return createPortal(
        <div
            ref={setMenuEl}
            data-state={leaving ? "closed" : placed ? "open" : undefined}
            className="mention-picker-panel shape-popover-content fixed z-dropdown overflow-hidden squircle-2xl border border-border bg-surface-5 shadow-md"
            style={{
                left: pos?.left ?? 0,
                top: pos?.top ?? 0,
                width: pos?.width ?? 0,
                visibility: placed || leaving ? "visible" : "hidden",
            }}
        >
            <SearchInput
                borderless
                hideIcon
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={panelMode === "slash" ? "Search workflows…" : "Add files, folders, docs..."}
                aria-label={panelMode === "slash" ? "Search workflows" : "Search mentions"}
            />

            {panelMode === "mention" && activeCategory ? (
                <button
                    type="button"
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-sm text-text-secondary hover:bg-panel-hover hover:text-text-primary"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setActiveCategory(null)}
                >
                    <Icon icon={ArrowLeft} radius="round" size={18} />
                    {CATEGORIES.find((c) => c.id === activeCategory)?.label ?? "Back"}
                </button>
            ) : null}

            <div className="relative">
            <div className="max-h-72 overflow-y-auto no-scrollbar px-1 pb-1">
                {panelMode === "slash" ? (
                    slashItems.length === 0 ? (
                        <div className="px-2.5 py-2 text-sm text-text-muted">
                            No matching commands. Try a shorter name.
                        </div>
                    ) : (
                        slashItems.map((w, idx) => (
                            <button
                                key={w.id}
                                type="button"
                                className={cn(
                                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm",
                                    idx === highlight
                                        ? "bg-panel-hover text-text-primary"
                                        : "text-text-primary hover:bg-panel-hover",
                                )}
                                onMouseDown={(e) => e.preventDefault()}
                                onMouseEnter={() => setHighlight(idx)}
                                onClick={() => pickSlash(w)}
                            >
                                {w.pluginToolkit ? (
                                    <PluginLogo
                                        toolkit={w.pluginToolkit}
                                        name={w.name}
                                        size={18}
                                        className="rounded-sm"
                                    />
                                ) : (
                                    <Icon icon={Code} radius="round" size={18} className="shrink-0 text-text-muted" />
                                )}
                                <span className="min-w-0 flex-1 truncate font-medium">{workflowSlashToken(w)}</span>
                                <span className="ml-auto max-w-[50%] truncate text-sm text-text-muted">{w.name}</span>
                            </button>
                        ))
                    )
                ) : (
                    <>
                {rootItems.length === 0 && (activeCategory || !showCategories) ? (
                    <div className="px-2.5 py-2 text-sm text-text-muted">No matches</div>
                ) : null}

                {rootItems.map((item, idx) => (
                    <button
                        key={`${item.kind}-${item.id ?? item.path ?? item.label}-${idx}`}
                        type="button"
                        className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm",
                            idx === highlight
                                ? "bg-panel-hover text-text-primary"
                                : "text-text-primary hover:bg-panel-hover",
                        )}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setHighlight(idx)}
                        onClick={() => pickItem(item)}
                    >
                        {item.kind === "file" || item.kind === "folder" || item.kind === "docs" ? (
                            <FileIcon
                                name={item.label}
                                isDir={item.kind === "folder"}
                                size={18}
                                className="shrink-0"
                            />
                        ) : item.kind === "plugin" ? (
                            <PluginLogo
                                toolkit={item.id || item.path || item.label}
                                name={item.label}
                                size={18}
                                className="rounded-sm"
                            />
                        ) : item.kind === "browser" && item.path && item.path !== "current" ? (
                            <Favicon url={item.path} size={18} />
                        ) : (
                            <Icon
                                icon={
                                    item.kind === "codebase"
                                        ? Search
                                        : item.kind === "selection"
                                          ? Code
                                          : item.kind === "chat"
                                            ? ChatConversation
                                            : item.kind === "terminal"
                                              ? Terminal
                                              : item.kind === "branch"
                                                ? GitPullRequest
                                                : item.kind === "browser"
                                                  ? Globe
                                                  : item.kind === "mcp"
                                                    ? Mcp
                                                    : item.kind === "element"
                                                      ? Target
                                                      : item.kind === "skill"
                                                        ? FileText
                                                        : File
                                }
                                radius="round"
                                size={18}
                                className="shrink-0 text-text-muted"
                            />
                        )}
                        <span className="min-w-0 flex-1 truncate font-medium">
                            {item.kind === "browser" && item.path && item.path !== "current"
                                ? `Visit ${item.label}`
                                : item.label}
                        </span>
                        {item.path && item.kind !== "browser" && item.kind !== "chat" ? (
                            <span className="ml-auto max-w-[48%] truncate text-sm text-text-muted">
                                {pathDir(item.path) || item.path}
                            </span>
                        ) : null}
                    </button>
                ))}

                {showCategories && visibleCategories.length > 0 ? (
                    <>
                        {rootItems.length > 0 ? <div className="my-1 h-px bg-border-subtle" /> : null}
                        {visibleCategories.map((cat) => (
                            <button
                                key={cat.id}
                                type="button"
                                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-text-primary hover:bg-panel-hover"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setActiveCategory(cat.id)}
                            >
                                <Icon icon={cat.icon} radius="round" size={18} className="shrink-0 text-text-muted" />
                                <span className="flex-1 font-medium">{cat.label}</span>
                            </button>
                        ))}
                    </>
                ) : null}
                    </>
                )}
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-5 bg-gradient-to-b from-surface-5 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-surface-5 to-transparent" />
            </div>
        </div>,
        document.body,
    );
}
