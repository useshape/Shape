"use client";

import { Pencil, Trash } from "@coolicons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { updateSettingSection, useSettings } from "@/lib/settings";
import { SettingSelect } from "../shared/controls";
import {
    applyKeybindingPreset, eventToKeyChord, getActiveKeybindingPreset, type KeyBinding,
    listKeybindingPresets, loadKeybindings, resetKeybindingOverrides, setKeybindingOverride,
} from "@/lib/ui/shortcuts";

const descriptions: Record<string, string> = {
    "AI Chat": "Focus the chat composer",
    "New Chat": "Start a new chat",
    "Cycle Chat Mode": "Switch to the next chat mode",
    "Previous Conversation": "Go to the previous conversation",
    "Next Conversation": "Go to the next conversation",
    "Inline Edit": "Edit the current selection with AI",
    "Toggle Design Mode": "Turn visual editing on or off",
    "Code Mode": "Switch to the coding workspace",
    "Command Palette": "Find and run a command",
};

function groupBindings(bindings: KeyBinding[]) {
    const categories = new Map<string, Map<string, KeyBinding[]>>([["Chat", new Map()]]);
    for (const binding of bindings) {
        const category = binding.category === "Agent" ? "Chat" : binding.category;
        let rows = categories.get(category);
        if (!rows) {
            rows = new Map();
            categories.set(category, rows);
        }
        const group = rows.get(binding.label) ?? [];
        group.push(binding);
        rows.set(binding.label, group);
    }
    return categories;
}

const row = "grid min-h-16 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 border-b border-border-subtle py-3";
const control = "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-panel-hover hover:text-text-primary";

export function ShortcutSettings() {
    const [bindings, setBindings] = useState(loadKeybindings);
    const [recording, setRecording] = useState("");
    const [error, setError] = useState("");
    const { sendShortcut } = useSettings().ai;
    const refresh = () => {
        setBindings(loadKeybindings());
        setRecording("");
        setError("");
    };
    const preset = getActiveKeybindingPreset();
    const options = listKeybindingPresets().map(({ id, label }) => ({ value: id, label }));

    return (
        <div id="settings-shortcuts" className="space-y-8">
            {Array.from(groupBindings(bindings), ([category, rows]) => (
                <section key={category} aria-label={category}>
                    <h2 className="border-b border-border-subtle pb-3 text-sm font-semibold">{category}</h2>
                    {category === "Chat" && (
                        <div className={row}>
                            <div>
                                <h3 className="text-sm font-medium">Send message</h3>
                                <p className="mt-0.5 text-sm text-text-muted">Choose when Enter sends a prompt or inserts a new line</p>
                            </div>
                            <div className="justify-self-end">
                                <SettingSelect
                                    className="h-7 bg-surface-3"
                                    value={sendShortcut}
                                    options={[{ value: "enter", label: "Enter" }, { value: "mod-enter", label: "Ctrl+Enter" }]}
                                    onChange={value => updateSettingSection("ai", { sendShortcut: value })}
                                />
                            </div>
                        </div>
                    )}
                    {Array.from(rows, ([label, entries]) => {
                        const description = entries[0].description || descriptions[label];
                        return (
                            <div key={label} className={row}>
                                <div>
                                    <h3 className="text-sm font-medium">{label}</h3>
                                    {description && <p className="mt-0.5 text-sm text-text-muted">{description}</p>}
                                </div>
                                <div className="space-y-1">
                                    {entries.map(binding => {
                                        const listening = recording === binding.id;
                                        return (
                                            <div key={binding.id}>
                                                <div className="flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        data-shortcut-recorder
                                                        aria-label={"Edit " + label + " shortcut " + binding.key}
                                                        aria-pressed={listening}
                                                        className="flex min-w-0 items-center gap-1 rounded-md text-sm text-text-muted hover:text-text-primary"
                                                        onClick={() => { setError(""); setRecording(binding.id); }}
                                                        onBlur={() => setRecording("")}
                                                        onKeyDown={event => {
                                                            if (!listening || event.key === "Tab") return;
                                                            event.preventDefault();
                                                            event.stopPropagation();
                                                            if (event.key === "Escape") return refresh();
                                                            const key = eventToKeyChord(event.nativeEvent);
                                                            if (!key) return;
                                                            if (!event.ctrlKey && !event.metaKey && !event.altKey && !/^F\d+$/.test(key)) {
                                                                return setError("Include Ctrl, Alt or Cmd.");
                                                            }
                                                            const conflict = bindings.find(item => item.key === key && item.id !== binding.id);
                                                            if (conflict) return setError("Used by " + conflict.label);
                                                            setKeybindingOverride(binding.id, key);
                                                            refresh();
                                                        }}
                                                    >
                                                        {listening ? "Press keys..." : binding.key ? (
                                                            <kbd className="truncate rounded-lg bg-surface-4 px-2 py-0.5 font-sans text-xs font-medium">{binding.key}</kbd>
                                                        ) : "Unassigned"}
                                                        <span className={control}><Icon icon={Pencil} size={14} /></span>
                                                    </button>
                                                    {binding.key && (
                                                        <button type="button" aria-label={"Remove " + label + " shortcut " + binding.key}
                                                            className={control + " ml-auto"}
                                                            onClick={() => { setKeybindingOverride(binding.id, ""); refresh(); }}>
                                                            <Icon icon={Trash} size={14} />
                                                        </button>
                                                    )}
                                                </div>
                                                {listening && <p role="status" className="text-xs text-text-muted">{error || "Escape to cancel"}</p>}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </section>
            ))}
            <div className="flex flex-wrap items-center gap-3">
                <span className="mr-auto text-sm text-text-muted">Preset replaces custom shortcuts</span>
                <SettingSelect value={preset} options={preset === "custom" ? [{ value: "custom", label: "Custom" }, ...options] : options}
                    onChange={value => { if (value !== "custom") { applyKeybindingPreset(value); refresh(); } }} />
                <Button variant="ghost" size="sm" onClick={() => {
                    resetKeybindingOverrides();
                    updateSettingSection("ai", { sendShortcut: "enter" });
                    refresh();
                }}>Reset all</Button>
            </div>
        </div>
    );
}
