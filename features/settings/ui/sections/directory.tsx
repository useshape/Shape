"use client";

import {
    Agents, Blocks, CalendarClockCorner, ChatCircleHelp, ChevronDown, File,
    Image, ImagePlus, ListCheck, Map as MapIcon, Mcp, Reload,
} from "@coolicons/react";
import { useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search";
import { notify } from "@/features/notifications";
import { commands } from "@/lib/backend";
import { listSkills, subscribeSkills } from "@/lib/chat/skills";
import { openMcpConfig } from "@/lib/mcp/config";
import { updateSettingSection, useSettings } from "@/lib/settings";
import { OPTIONAL_TOOL_GROUPS } from "@/lib/settings/optional-tools";
import { cn } from "@/lib/utils";
import { SettingSwitch } from "../shared/controls";
import { McpServerList, ServerDetail, useMcpDirectory } from "./mcp";
import { AddMcpServer } from "./mcp-setup";
import { SkillFileInput, SkillsSettings } from "./skills";

const icons = {
    images: ImagePlus, maps: MapIcon, subagents: Agents, choices: ChatCircleHelp,
    followups: CalendarClockCorner, todos: ListCheck, plugins: Blocks, showImages: Image,
};

function ToolDirectory({ query }: { query: string }) {
    const disabled = new Set(useSettings().ai.disabledTools);
    const groups = OPTIONAL_TOOL_GROUPS.filter(group =>
        [group.title, group.description, ...group.tools].some(text => text.toLowerCase().includes(query)),
    );

    function toggle(id: string, enabled: boolean) {
        const next = new Set(disabled);
        if (enabled) next.delete(id);
        else next.add(id);
        const disabledTools = [...next];
        updateSettingSection("ai", { disabledTools });
        void commands.updateTurnPolicy({ disabledTools }).catch(() => {
            notify.error("Tool settings saved. The current chat may need a new turn to apply them.");
        });
    }

    return (
        <div className="divide-y divide-border-subtle">
            {groups.map(group => (
                <div key={group.id} className="flex min-h-[4.25rem] items-center gap-3 py-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle text-text-primary">
                        <Icon icon={icons[group.id]} size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-medium text-text-primary">{group.title}</h2>
                        <p className="mt-0.5 text-sm text-text-muted">{group.description}</p>
                    </div>
                    <SettingSwitch label={group.title} checked={!disabled.has(group.id)} onChange={on => toggle(group.id, on)} />
                </div>
            ))}
            {!groups.length && <p className="py-8 text-center text-sm text-text-muted">No tools match.</p>}
        </div>
    );
}

const tabs = { tools: "Tools", mcp: "MCPs", skills: "Skills" };
type Tab = keyof typeof tabs;

const skillCount = () => listSkills().length;

export function DirectorySettingsView({ initialTab = "tools" }: { initialTab?: Tab }) {
    const [tab, setTab] = useState(initialTab);
    const [query, setQuery] = useState("");
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const mcp = useMcpDirectory();
    const skills = useSyncExternalStore(subscribeSkills, skillCount, () => 0);
    const counts = { tools: OPTIONAL_TOOL_GROUPS.length, skills, mcp: mcp.servers.length };
    const open = mcp.servers.find(server => server.id === openId);
    const search = query.trim().toLowerCase();

    function select(next: Tab) {
        setQuery("");
        setTab(next);
    }

    if (adding) return (
        <AddMcpServer
            onBack={() => setAdding(false)}
            onAdded={async servers => {
                await mcp.refresh(true);
                setAdding(false);
                setOpenId(servers.length === 1 ? servers[0].id : null);
            }}
        />
    );
    if (open) return (
        <ServerDetail
            key={open.id}
            server={open}
            status={mcp.statuses.find(status => status.id === open.id)}
            busy={mcp.busy}
            onBack={() => setOpenId(null)}
            refresh={mcp.refresh}
        />
    );

    return (
        <>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-medium text-text-primary">Directory</h1>
                    <p className="mt-1.5 text-sm text-text-muted">Manage tools, MCP servers and skills.</p>
                </div>
                <div className="flex items-center gap-2">
                    {tab === "mcp" && (
                        <>
                            <Button size="icon" variant="ghost" aria-label="Reload MCP configuration" disabled={mcp.busy} onClick={() => void mcp.refresh(true)}>
                                <Icon icon={Reload} className={mcp.busy ? "motion-safe:animate-spin" : undefined} />
                            </Button>
                            <Button variant="outline" size="sm" className="rounded-lg" onClick={() => void openMcpConfig()}>
                                Open mcp.json
                            </Button>
                        </>
                    )}
                    <SkillFileInput inputRef={inputRef} />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button size="sm" className="gap-1.5 rounded-lg">
                                Add <Icon icon={ChevronDown} size={14} />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem disabled={mcp.busy} onSelect={() => { select("mcp"); setAdding(true); }}>
                                <Icon icon={Mcp} /> MCP server
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => { select("skills"); inputRef.current?.click(); }}>
                                <Icon icon={File} /> Skill from file
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>
            <div className="mt-8 mb-7 flex flex-wrap items-center justify-between gap-3">
                <div role="group" aria-label="Directory sections" className="flex items-center gap-0.5">
                    {(Object.keys(tabs) as Tab[]).map(key => (
                        <button
                            type="button"
                            key={key}
                            aria-pressed={key === tab}
                            onClick={() => select(key)}
                            className={cn(
                                "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-sm font-medium",
                                key === tab ? "bg-surface-3 text-text-primary" : "text-text-muted hover:bg-panel-hover hover:text-text-primary",
                            )}
                        >
                            {tabs[key]} <span className="text-text-muted tabular-nums">{counts[key]}</span>
                        </button>
                    ))}
                </div>
                <SearchInput
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder={`Search ${tab === "mcp" ? "MCPs" : tab}`}
                    className="h-8 w-56 max-w-full"
                />
            </div>
            {tab === "tools" && <ToolDirectory query={search} />}
            {tab === "skills" && <SkillsSettings query={search} />}
            {tab === "mcp" && <McpServerList {...mcp} query={search} onOpen={setOpenId} onAdd={() => setAdding(true)} />}
        </>
    );
}
