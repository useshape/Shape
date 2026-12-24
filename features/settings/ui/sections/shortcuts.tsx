"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingCard, SettingRow, SettingSection, SettingSelect } from "../shared/controls";
import {
    applyKeybindingPreset, eventToKeyChord, findKeybindingConflicts, getActiveKeybindingPreset,
    listKeybindingPresets, loadKeybindings, resetKeybindingOverrides, setKeybindingOverride,
} from "@/lib/ui/shortcuts";

export function ShortcutSettings() {
    const [bindings, setBindings] = useState(loadKeybindings);
    const [recording, setRecording] = useState("");
    const [error, setError] = useState("");
    const refresh = () => {
        setBindings(loadKeybindings());
        setRecording("");
        setError("");
    };
    const preset = getActiveKeybindingPreset();
    const options = listKeybindingPresets().map(({id, label}) => ({value: id, label}));
    return (
        <SettingSection id="settings-shortcuts" title="Keybindings"
            action={<Button variant="ghost" size="sm" onClick={() => { resetKeybindingOverrides(); refresh(); }}>Reset all</Button>}>
            <SettingRow title="Preset" description="Choosing a preset replaces custom bindings.">
                <SettingSelect value={preset} options={preset === "custom" ? [{value: "custom", label: "Custom"}, ...options] : options}
                    onChange={(value) => { if (value !== "custom") { applyKeybindingPreset(value); refresh(); } }} />
            </SettingRow>
            <SettingCard>
                {bindings.map((binding) => (
                    <SettingRow key={binding.id + binding.label + binding.key} title={binding.label}
                        description={recording === binding.id ? error || "Press a shortcut or Escape to cancel" : undefined}>
                        <Button variant="ghost" size="sm" data-shortcut-recorder
                            onClick={() => { setError(""); setRecording(binding.id); }}
                            onBlur={() => setRecording("")}
                            onKeyDown={(event) => {
                                if (recording !== binding.id || event.key === "Tab") return;
                                event.preventDefault();
                                event.stopPropagation();
                                if (event.key === "Escape") return refresh();
                                const key = eventToKeyChord(event.nativeEvent);
                                if (!key) return;
                                if (!event.ctrlKey && !event.metaKey && !event.altKey && !/^F\d+$/.test(key)) {
                                    return setError("Include Ctrl, Alt or Cmd.");
                                }
                                const conflict = findKeybindingConflicts(key, binding.label)[0];
                                if (conflict) return setError("Used by " + conflict.label);
                                setKeybindingOverride(binding.id, key);
                                refresh();
                            }}>
                            {recording === binding.id ? "Listening…" : binding.key || "Unassigned"}
                        </Button>
                    </SettingRow>
                ))}
            </SettingCard>
        </SettingSection>
    );
}
