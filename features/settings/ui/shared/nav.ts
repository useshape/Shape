"use client";

import { Bell, Blocks, Chat, Mcp, Download, Gauge, ServerSettingsCorner, GitBranch, Bug, ListPlus, Settings, ListMinus, GitCompare, UserAlt, Shield, Sparkle, Terminal } from "@coolicons/react";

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
            { id: "account-profile", label: "Profile", icon: UserAlt, targetId: "settings-account" },
            { id: "account-usage", label: "Usage", icon: Gauge, targetId: "settings-usage" },
        ],
    },
    {
        id: "agents",
        label: "Agents",
        children: [
            { id: "ai-models", label: "Models", icon: ListPlus, targetId: "settings-ai-models" },
            { id: "ai-subagents", label: "Subagents", icon: ListMinus, targetId: "settings-ai-subagents" },
            { id: "ai-agent", label: "Agent", icon: ServerSettingsCorner, targetId: "settings-ai-agent" },
            { id: "plugins", label: "Plugins", icon: Blocks, targetId: "settings-ai-plugins" },
            { id: "directory", label: "Directory", icon: Mcp, targetId: "settings-directory" },
        ],
    },
    {
        id: "features",
        label: "Features",
        children: [
            { id: "chat", label: "Chat", icon: Chat, targetId: "settings-chat" },
            { id: "terminal", label: "Terminal", icon: Terminal, targetId: "settings-terminal" },
            { id: "github", label: "GitHub", icon: GitCompare, targetId: "settings-git" },
        ],
    },
    {
        id: "application",
        label: "Application",
        children: [
            { id: "shortcuts", label: "Keyboard shortcuts", icon: Settings, targetId: "settings-shortcuts" },
            { id: "updates", label: "App", icon: Download, targetId: "settings-updates" },
            { id: "notifications", label: "Notifications", icon: Bell, targetId: "settings-notifications" },
            { id: "privacy", label: "Data Control", icon: Shield, targetId: "settings-privacy" },
            { id: "developer", label: "Developer", icon: Bug, targetId: "settings-developer" },
        ],
    },
];


export function allSettingsLeaves(): SettingsNavLeaf[] {
    return SETTINGS_NAV.flatMap((g) => g.children);
}

export const SETTINGS_PAGE_LEAF_IDS = new Set(["plugins", "directory"]);

export function findLeafByTarget(targetId: string): SettingsNavLeaf | undefined {
    return allSettingsLeaves().find((l) => l.targetId === targetId);
}

/** Flat category list for command palette deep-links (settings UI uses SETTINGS_NAV). */
export type SettingsCategoryId =
    | "account"
    | "agents"
    | "directory"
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
        icon: Settings,
        keywords: ["profile", "billing", "plan", "login"],
    },
    {
        id: "agents",
        label: "Agents",
        icon: Sparkle,
        keywords: ["ai", "models", "mcp", "plugins", "slack", "rules", "context", "workflows", "commands", "subagent", "subagents", "access", "computer", "shell", "approval"],
    },
    {
        id: "directory",
        label: "Directory",
        icon: Mcp,
        keywords: ["tools", "mcp", "skills", "servers"],
    },
    {
        id: "terminal",
        label: "Terminal",
        icon: Terminal,
        keywords: ["shell", "scrollback"],
    },
    {
        id: "git",
        label: "GitHub",
        icon: GitBranch,
        keywords: ["source", "control", "scm", "github", "pull request", "branch"],
    },
    {
        id: "application",
        label: "Application",
        icon: Settings,
        keywords: ["updates", "notifications", "privacy", "telemetry", "developer", "reset", "keyboard", "shortcuts", "keybindings"],
    },
];
