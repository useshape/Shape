"use client";

import { Alert20Regular } from "@fluentui/react-icons/headless/svg/alert";
import { AppsAddIn24Regular } from "@fluentui/react-icons/headless/svg/apps-add-in";
import { PlugConnected24Regular } from "@fluentui/react-icons/headless/svg/plug-connected";
import { ArrowDownload20Regular } from "@fluentui/react-icons/headless/svg/arrow-download";
import { DataUsage20Regular } from "@fluentui/react-icons/headless/svg/data-usage";
import { BranchFork20Regular } from "@fluentui/react-icons/headless/svg/branch-fork";
import { Bug20Regular } from "@fluentui/react-icons/headless/svg/bug";
import { AgentsPerson24Regular } from "@fluentui/react-icons/headless/svg/agents-person";
import { PersonChat24Regular } from "@fluentui/react-icons/headless/svg/person-chat";
import { BranchCompare24Regular } from "@fluentui/react-icons/headless/svg/branch-compare";
import { Settings24Regular } from "@fluentui/react-icons/headless/svg/settings";
import { Settings20Regular } from "@fluentui/react-icons/headless/svg/settings";
import { Shield20Regular } from "@fluentui/react-icons/headless/svg/shield";
import { Sparkle24Regular } from "@fluentui/react-icons/headless/svg/sparkle";
import { WindowConsole20Regular } from "@fluentui/react-icons/headless/svg/window-console";
import type { IconGlyph } from "@/components/ui/icon";

export type SettingsNavLeaf = {
    id: string;
    label: string;
    icon: IconGlyph;
    /** DOM id of the scroll target in the main settings page */
    targetId?: string;
    /** Navigate to a separate settings sub-page instead of scrolling */
    href?: string;
};

export type SettingsNavGroup = {
    id: string;
    label: string;
    children: SettingsNavLeaf[];
};

/**
 * VS Code-style tree: group headers are categories; leaves are sections.
 * Never reuse a group label as a leaf label (e.g. Account > Account).
 */
export const SETTINGS_NAV: SettingsNavGroup[] = [
    {
        id: "account",
        label: "You",
        children: [
            { id: "account-profile", label: "Profile", icon: Settings24Regular, targetId: "settings-account" },
            { id: "account-usage", label: "Usage", icon: DataUsage20Regular, targetId: "settings-usage" },
        ],
    },
    {
        id: "agents",
        label: "Agents",
        children: [
            { id: "ai-models", label: "Models", icon: AgentsPerson24Regular, targetId: "settings-ai-models" },
            { id: "ai-subagents", label: "Subagents", icon: PersonChat24Regular, targetId: "settings-ai-subagents" },
            { id: "ai-agent", label: "Agent", icon: Sparkle24Regular, targetId: "settings-ai-agent" },
            { id: "plugins", label: "Plugins", icon: AppsAddIn24Regular, targetId: "settings-ai-plugins" },
            { id: "mcp", label: "MCP", icon: PlugConnected24Regular, targetId: "settings-mcp" },
        ],
    },
    {
        id: "features",
        label: "Features",
        children: [
            { id: "terminal", label: "Terminal", icon: WindowConsole20Regular, targetId: "settings-terminal" },
            { id: "github", label: "GitHub", icon: BranchCompare24Regular, targetId: "settings-git" },
        ],
    },
    {
        id: "application",
        label: "Application",
        children: [
            { id: "shortcuts", label: "Keyboard shortcuts", icon: Settings20Regular, targetId: "settings-shortcuts" },
            { id: "updates", label: "App", icon: ArrowDownload20Regular, targetId: "settings-updates" },
            { id: "notifications", label: "Notifications", icon: Alert20Regular, targetId: "settings-notifications" },
            { id: "privacy", label: "Data Control", icon: Shield20Regular, targetId: "settings-privacy" },
            { id: "developer", label: "Developer", icon: Bug20Regular, targetId: "settings-developer" },
        ],
    },
];


export function allSettingsLeaves(): SettingsNavLeaf[] {
    return SETTINGS_NAV.flatMap((g) => g.children);
}

export const SETTINGS_PAGE_LEAF_IDS = new Set(["plugins", "mcp"]);

export function findLeafByTarget(targetId: string): SettingsNavLeaf | undefined {
    return allSettingsLeaves().find((l) => l.targetId === targetId);
}

/** Flat category list for command palette deep-links (settings UI uses SETTINGS_NAV). */
export type SettingsCategoryId =
    | "account"
    | "agents"
    | "terminal"
    | "git"
    | "application";

export type SettingsCategory = {
    id: SettingsCategoryId;
    label: string;
    icon: IconGlyph;
    keywords?: string[];
};

export const SETTINGS_CATEGORIES: SettingsCategory[] = [
    {
        id: "account",
        label: "Account",
        icon: Settings24Regular,
        keywords: ["profile", "billing", "plan", "login"],
    },
    {
        id: "agents",
        label: "Agents",
        icon: Sparkle24Regular,
        keywords: ["ai", "models", "mcp", "plugins", "slack", "rules", "context", "workflows", "commands", "subagent", "subagents", "access", "computer", "shell", "approval"],
    },
    {
        id: "terminal",
        label: "Terminal",
        icon: WindowConsole20Regular,
        keywords: ["shell", "scrollback"],
    },
    {
        id: "git",
        label: "GitHub",
        icon: BranchFork20Regular,
        keywords: ["source", "control", "scm", "github", "pull request", "branch"],
    },
    {
        id: "application",
        label: "Application",
        icon: Settings20Regular,
        keywords: ["updates", "notifications", "privacy", "telemetry", "developer", "reset", "keyboard", "shortcuts", "keybindings"],
    },
];
