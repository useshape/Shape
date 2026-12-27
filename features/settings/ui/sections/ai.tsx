"use client";

import { Link } from "@coolicons/react";

import React from "react";
import { Icon } from "@/components/ui/icon";
import { listen } from "@tauri-apps/api/event";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { commands } from "@/lib/backend";
import { isTauriRuntime } from "@/lib/window/tauri-window";
import type { IndexProgress, IndexStatus } from "@/lib/backend/types";
import {
    getCatalogDefaultEnabledIds,
    getCatalogModels,
    isCatalogModelAllowed,
    useShapeCatalog,
} from "@/lib/catalog/store";

import { getVisibleModels, isApiModel, isModelEnabled, isSubagentModelEnabled, resolveChatModels, resolveDefaultModel, resolveSubagentDefaultModel, sanitizeEnabledModels, sanitizeSubagentModels, settingsModelRows, type ModelInfo } from "@/lib/settings/models";
import { getShapeAccessToken } from "@/lib/cloud/store";
import {
    type AutoRunModeSetting,
    type ResponseDetailSetting,
    type ShapeSettings,
    updateSettingSection,
} from "@/lib/settings";
import { OPTIONAL_TOOL_GROUPS } from "@/lib/settings/optional-tools";
import { Textarea } from "@/components/ui/textarea";
import {
    SettingSection,
    SettingCard,
    SettingRow,
    SettingSelect,
    SettingSwitch,
    SettingNumberSelect,
    SETTING_CONTROL_BTN,
    MAX_CONTEXT_PRESETS,
} from "../shared/controls";
function RulesEditor({ value }: { value: string }) {
    const [draft, setDraft] = React.useState(value);
    React.useEffect(() => setDraft(value), [value]);
    const dirty = draft !== value;

    return (
        <SettingSection
            id="settings-ai-rules"
            title="Instructions"
            action={
                <Button
                    size="sm"
                    variant="ghost"
                    className={SETTING_CONTROL_BTN}
                    disabled={!dirty}
                    onClick={() => updateSettingSection("ai", { customRules: draft })}
                >
                    Save
                </Button>
            }
            card={false}
        >
            <SettingCard>
            <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Add your custom instructions…"
                className="min-h-40 rounded-xl border-0 bg-transparent px-3.5 py-3 text-sm"
            />
            </SettingCard>
        </SettingSection>
    );
}

function ModelRow({
    model,
    enabled,
    onToggle,
    unavailableReason,
}: {
    model: ModelInfo;
    enabled: boolean;
    onToggle: (enabled: boolean) => void;
    unavailableReason?: string;
}) {
    return (
        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
                    <span className="min-w-0 truncate">{model.name}</span>
                    {isApiModel(model) ? (
                        <Icon icon={Link} className="shrink-0 text-text-muted" />
                    ) : null}
                </div>
                <div className="text-sm text-text-muted">
                    {unavailableReason ?? model.description}
                </div>
            </div>
            <SettingSwitch checked={enabled} onChange={onToggle} disabled={!!unavailableReason} />
        </div>
    );
}

function applyIndexStatus(
    setIndexStatus: React.Dispatch<
        React.SetStateAction<{
            filesIndexed: number;
            totalFiles: number;
            chunks: number;
            vectors?: number;
            lastIndexedAt?: number | null;
        } | null>
    >,
    s: IndexStatus,
) {
    setIndexStatus({
        filesIndexed: s.filesIndexed,
        totalFiles: s.totalFiles,
        chunks: s.chunks,
        vectors: s.vectors,
        lastIndexedAt: s.lastIndexedAt ?? null,
    });
}

export function AiSettingsPanel({
    settings,
    page,
}: {
    settings: ShapeSettings;
    page: "models" | "rules" | "context" | "subagents" | "access" | "agent";
}) {
    const a = settings.ai;
    useShapeCatalog();
    const allModels = resolveChatModels(getCatalogModels());
    const unavailableHint =
        "This model is not available on your plan.";
    const [showAllModels, setShowAllModels] = React.useState(false);
    const [showAllSubagentModels, setShowAllSubagentModels] = React.useState(false);
    const [indexStatus, setIndexStatus] = React.useState<{
        filesIndexed: number;
        totalFiles: number;
        chunks: number;
        vectors?: number;
        lastIndexedAt?: number | null;
    } | null>(null);
    const [indexing, setIndexing] = React.useState(false);
    const [indexPhase, setIndexPhase] = React.useState<string | undefined>();

    const defaultIds = getCatalogDefaultEnabledIds();
    const enabledModels = sanitizeEnabledModels(
        a.enabledModels,
        allModels.map((m) => m.id),
        defaultIds,
    );
    const visibleModels = getVisibleModels(allModels, enabledModels);
    const planModels = visibleModels.filter((m) => isCatalogModelAllowed(m.id) || isApiModel(m));
    const subagentModels = sanitizeSubagentModels(a.subagentModels, allModels);
    const subagentDefaultModel = resolveSubagentDefaultModel(a.subagentDefaultModel, subagentModels);
    const visibleSubagentModels = allModels.filter(
        (m) => isSubagentModelEnabled(m.id, subagentModels) && (isCatalogModelAllowed(m.id) || isApiModel(m)),
    );
    const featuredIds = React.useMemo(() => {
        const ids: string[] = [];
        const seen = new Set<string>();
        for (const m of allModels) {
            if (seen.has(m.provider)) continue;
            seen.add(m.provider);
            ids.push(m.id);
        }
        return new Set(ids);
    }, [allModels]);
    const displayedModels = settingsModelRows(allModels, featuredIds, showAllModels);
    const displayedSubagentModels = settingsModelRows(allModels, featuredIds, showAllSubagentModels);

    React.useEffect(() => {
        void commands.getIndexStatus().then((s) => {
            applyIndexStatus(setIndexStatus, s);
            if (s.indexing) {
                setIndexing(true);
            }
        }).catch(() => {});
    }, []);

    React.useEffect(() => {
        if (!isTauriRuntime()) return;
        const unlisteners: Array<() => void> = [];

        void listen<IndexProgress>("codebase-index-progress", (event) => {
            const p = event.payload;
            setIndexing(true);
            setIndexPhase(p.phase);
            setIndexStatus((prev) => ({
                filesIndexed: p.filesIndexed,
                totalFiles: p.totalFiles,
                chunks: p.chunks,
                lastIndexedAt: prev?.lastIndexedAt ?? null,
            }));
        }).then((unlisten) => unlisteners.push(unlisten));

        void listen<IndexStatus>("codebase-index-complete", (event) => {
            applyIndexStatus(setIndexStatus, event.payload);
            setIndexing(false);
            setIndexPhase(undefined);
        }).then((unlisten) => unlisteners.push(unlisten));

        void listen<string>("codebase-index-error", (event) => {
            setIndexing(false);
            setIndexPhase(undefined);
            void import("@/lib/errors/catalog").then(({ notifyCatalogError, SHAPE_ERRORS }) => {
                notifyCatalogError(SHAPE_ERRORS.INDEX_SEARCH, event.payload);
            });
        }).then((unlisten) => unlisteners.push(unlisten));

        return () => {
            for (const unlisten of unlisteners) {
                unlisten();
            }
        };
    }, []);

    const setEnabledModels = (next: string[]) => {
        updateSettingSection("ai", { enabledModels: next });
    };

    const toggleModel = (modelId: string, enabled: boolean) => {
        const current = enabledModels.length === 0 ? allModels.map((m) => m.id) : [...enabledModels];
        let next: string[];
        if (enabled) {
            next = current.includes(modelId) ? current : [...current, modelId];
        } else {
            next = current.filter((id) => id !== modelId);
        }
        const ids = allModels.map((m) => m.id);
        if (ids.length > 0 && ids.every((id) => next.includes(id))) next = [];
        setEnabledModels(next);
    };

    const toggleSubagentModel = (modelId: string, enabled: boolean) => {
        let next = enabled
            ? subagentModels.includes(modelId) ? subagentModels : [...subagentModels, modelId]
            : subagentModels.filter((id) => id !== modelId);
        next = sanitizeSubagentModels(next, allModels);
        const nextDefault = resolveSubagentDefaultModel(subagentDefaultModel, next);
        updateSettingSection("ai", { subagentModels: next, subagentDefaultModel: nextDefault });
    };

    const handleReindex = async () => {
        if (indexing) return;
        setIndexing(true);
        setIndexPhase("scanning");
        try {
            const token = await getShapeAccessToken();
            const started = await commands.indexProject(undefined, token ?? undefined);
            if (!started) {
                setIndexing(false);
                setIndexPhase(undefined);
            }
        } catch {
            setIndexing(false);
            setIndexPhase(undefined);
        }
    };

    const indexPercent =
        indexStatus && indexStatus.totalFiles > 0
            ? Math.round((indexStatus.filesIndexed / indexStatus.totalFiles) * 100)
            : indexStatus?.filesIndexed
              ? 100
              : 0;

    return (
        <>
            {page === "subagents" ? (
                <>
                    <SettingSection
                        id="settings-ai-subagents"
                        title="Subagents"
                    >
                        <SettingCard>
                            {displayedSubagentModels.map((model) => (
                                <ModelRow
                                    key={model.id}
                                    model={model}
                                    enabled={isSubagentModelEnabled(model.id, subagentModels)}
                                    onToggle={(on) => toggleSubagentModel(model.id, on)}
                                    unavailableReason={
                                        !isCatalogModelAllowed(model.id) && !isApiModel(model)
                                            ? unavailableHint
                                            : undefined
                                    }
                                />
                            ))}
                            <button
                                type="button"
                                className="px-3.5 py-2.5 text-left text-sm text-text-muted hover:bg-white/4 hover:text-text-primary"
                                onClick={() => setShowAllSubagentModels((v) => !v)}
                            >
                                {showAllSubagentModels ? "Show fewer models" : "View all models"}
                            </button>
                        </SettingCard>
                    </SettingSection>
                    <SettingSection title="Miscellaneous">
                        <SettingRow
                            title="Default subagent model"
                        >
                            <SettingSelect
                                value={subagentDefaultModel}
                                options={visibleSubagentModels.map((m) => ({ value: m.id, label: m.name }))}
                                onChange={(v) =>
                                    updateSettingSection("ai", {
                                        subagentDefaultModel: resolveSubagentDefaultModel(v, subagentModels),
                                    })
                                }
                            />
                        </SettingRow>
                    </SettingSection>
                </>
            ) : null}
            {page === "models" ? (
                <>
            <SettingSection id="settings-ai-models" title="Models">
                <SettingCard>
                {displayedModels.map((model) => (
                    <ModelRow
                        key={model.id}
                        model={model}
                        enabled={isModelEnabled(model.id, enabledModels)}
                        onToggle={(on) => toggleModel(model.id, on)}
                        unavailableReason={
                            !isCatalogModelAllowed(model.id) && !isApiModel(model)
                                ? unavailableHint
                                : undefined
                        }
                    />
                ))}
                <button
                    type="button"
                    className="px-3.5 py-2.5 text-left text-sm text-text-muted hover:bg-white/4 hover:text-text-primary"
                    onClick={() => setShowAllModels((v) => !v)}
                >
                    {showAllModels ? "Show fewer models" : "View all models"}
                </button>
                </SettingCard>
            </SettingSection>

            <SettingSection title="Default">
                <SettingRow title="Default model" description="Used when a chat is set to a free model.">
                    <SettingSelect
                        value={resolveDefaultModel(a.defaultModel, planModels)}
                        options={planModels.map((m) => ({ value: m.id, label: m.name }))}
                        onChange={(v) => updateSettingSection("ai", { defaultModel: v })}
                    />
                </SettingRow>
            </SettingSection>

                </>
            ) : null}

            {page === "access" || page === "agent" ? (
                <>
            <SettingSection id="settings-ai-style" title="Agent">
                <SettingCard>
                <SettingRow
                    title="Style"
                    description="How often the agent asks before it edits or runs a command."
                >
                    <SettingSelect
                        value={a.autonomy}
                        options={[
                            { value: "cautious", label: "Cautious" },
                            { value: "balanced", label: "Balanced" },
                            { value: "autonomous", label: "Autonomous" },
                            ...(a.autonomy === "custom" ? [{ value: "custom", label: "Custom" }] : []),
                        ]}
                        onChange={(v) => {
                            if (v === "cautious") {
                                updateSettingSection("ai", {
                                    autonomy: "cautious",
                                    autoRunMode: "ask",
                                    requireEditApproval: true,
                                    allowCapabilityUpgrade: false,
                                    commandTimeoutSec: 120,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                });
                                void commands.updateTurnPolicy({
                                    autoRunMode: "ask",
                                    requireEditApproval: true,
                                    allowCapabilityUpgrade: false,
                                    commandTimeoutSec: 120,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                });
                            } else if (v === "autonomous") {
                                updateSettingSection("ai", {
                                    autonomy: "autonomous",
                                    autoRunMode: "always",
                                    requireEditApproval: false,
                                    allowCapabilityUpgrade: true,
                                    commandTimeoutSec: 600,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                    shellAutomation: true,
                                });
                                void commands.updateTurnPolicy({
                                    autoRunMode: "always",
                                    requireEditApproval: false,
                                    allowCapabilityUpgrade: true,
                                    commandTimeoutSec: 600,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                    shellAutomation: true,
                                });
                            } else if (v === "balanced") {
                                updateSettingSection("ai", {
                                    autonomy: "balanced",
                                    autoRunMode: "auto",
                                    requireEditApproval: false,
                                    allowCapabilityUpgrade: true,
                                    commandTimeoutSec: 600,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                    shellAutomation: true,
                                });
                                void commands.updateTurnPolicy({
                                    autoRunMode: "auto",
                                    requireEditApproval: false,
                                    allowCapabilityUpgrade: true,
                                    commandTimeoutSec: 600,
                                    networkCommands: "ask",
                                    browseEnabled: true,
                                    protectDestructiveGit: true,
                                    shellAutomation: true,
                                });
                            }
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Response detail"
                    description="How much context the agent includes in progress updates and final replies."
                >
                    <SettingSelect
                        value={a.responseDetail}
                        options={[
                            { value: "concise", label: "Concise" },
                            { value: "balanced", label: "Balanced" },
                            { value: "detailed", label: "Detailed" },
                        ] satisfies Array<{ value: ResponseDetailSetting; label: string }>}
                        onChange={(responseDetail) => {
                            updateSettingSection("ai", { responseDetail });
                            void commands.updateTurnPolicy({ responseDetail });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Browse" description="The agent can browse the web to find information.">
                    <SettingSwitch
                        checked={a.browseEnabled}
                        onChange={(on) => {
                            updateSettingSection("ai", { browseEnabled: on, autonomy: "custom" });
                            void commands.updateTurnPolicy({ browseEnabled: on });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Web search" description="The agent can search the web for current information.">
                    <SettingSwitch
                        checked={a.webSearchEnabled}
                        onChange={(on) => {
                            updateSettingSection("ai", { webSearchEnabled: on, autonomy: "custom" });
                            void commands.updateTurnPolicy({ webSearchEnabled: on });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Network commands" description="The agent can use curl and similar tools to interact with the internet.">
                    <SettingSelect
                        value={a.networkCommands}
                        options={[
                            { value: "ask", label: "Ask" },
                            { value: "off", label: "Off" },
                        ]}
                        onChange={(v) => {
                            const networkCommands = v === "off" ? "off" : "ask";
                            updateSettingSection("ai", { networkCommands, autonomy: "custom" });
                            void commands.updateTurnPolicy({ networkCommands });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Command limit" description="Stop a command that runs too long.">
                    <SettingNumberSelect
                        value={a.commandTimeoutSec}
                        options={[120, 600, 1800]}
                        formatLabel={(n) => (n === 120 ? "2 min" : n === 1800 ? "30 min" : "10 min")}
                        onChange={(commandTimeoutSec) => {
                            updateSettingSection("ai", { commandTimeoutSec, autonomy: "custom" });
                            void commands.updateTurnPolicy({ commandTimeoutSec });
                        }}
                    />
                </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection id="settings-ai-access" title="Computer">
                <SettingCard>
                <SettingRow
                    title="Computer use"
                    description="Ability to screenshot and capture windows and processes."
                >
                    <SettingSwitch
                        checked={a.computerUse}
                        onChange={(on) => {
                            updateSettingSection("ai", { computerUse: on });
                            void commands.updateTurnPolicy({ computerUse: on });
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Shell automation"
                    description="Ability to run installed programs and scripts."
                >
                    <SettingSwitch
                        checked={a.shellAutomation}
                        onChange={(on) => {
                            updateSettingSection("ai", { shellAutomation: on });
                            void commands.updateTurnPolicy({ shellAutomation: on });
                        }}
                    />
                </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection title="Commands">
                <SettingCard>
                <SettingRow title="Auto-run" description="How the agent runs commands.">
                    <SettingSelect
                        value={a.autoRunMode}
                        options={[
                            { value: "ask", label: "Ask for approval" },
                            { value: "auto", label: "Approve for me" },
                            { value: "always", label: "Full access" },
                        ] satisfies Array<{ value: AutoRunModeSetting; label: string }>}
                        onChange={(v) => {
                            updateSettingSection("ai", { autoRunMode: v as AutoRunModeSetting, autonomy: "custom" });
                            void commands.updateTurnPolicy({ autoRunMode: v });
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Swarm mode"
                    description="Delegate independent parts to helpers unless the request is tiny or a simple message. Larger work can use more helpers."
                >
                    <SettingSwitch
                        checked={Boolean(a.swarmMode)}
                        onChange={(on) => {
                            updateSettingSection("ai", { swarmMode: on });
                            void commands.updateTurnPolicy({ swarmMode: on });
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Mega cook"
                    description="Sanity check the agent during the turn and keep it working until the request is actually checked."
                >
                    <SettingSwitch
                        checked={Boolean(a.megaCook)}
                        onChange={(on) => {
                            updateSettingSection("ai", { megaCook: on });
                            void commands.updateTurnPolicy({ megaCook: on });
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Resume idle chats"
                    description="Allow late background results to restart an idle chat. Active tasks already collect their agents’ results."
                >
                    <SettingSwitch
                        checked={a.resumeExistingTurn}
                        onChange={(on) => {
                            updateSettingSection("ai", { resumeExistingTurn: on });
                            void commands.updateTurnPolicy({ resumeExistingTurn: on });
                        }}
                    />
                </SettingRow>
                <SettingRow
                    title="Confirm work is done"
                    description="When the agent says it is finished, send one check. If work remains, the chat keeps going."
                >
                    <SettingSwitch
                        checked={Boolean(a.confirmDoneEnabled)}
                        onChange={(on) => {
                            updateSettingSection("ai", { confirmDoneEnabled: on });
                            void commands.updateTurnPolicy({ confirmDoneEnabled: on });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Protect destructive git" description="Ask before destructive git commands.">
                    <SettingSwitch
                        checked={a.protectDestructiveGit}
                        onChange={(on) => {
                            updateSettingSection("ai", { protectDestructiveGit: on, autonomy: "custom" });
                            void commands.updateTurnPolicy({ protectDestructiveGit: on });
                        }}
                    />
                </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection title="Edits">
                <SettingCard>
                <SettingRow title="Approve file edits" description="Stage edits before they are written.">
                    <SettingSwitch
                        checked={a.requireEditApproval}
                        onChange={(on) => {
                            updateSettingSection("ai", { requireEditApproval: on, autonomy: "custom" });
                            void commands.updateTurnPolicy({ requireEditApproval: on });
                        }}
                    />
                </SettingRow>
                <SettingRow title="Apply approved edits" description="Write staged edits as soon as they appear.">
                    <SettingSwitch
                        checked={a.autoApplyEdits}
                        onChange={(on) => updateSettingSection("ai", { autoApplyEdits: on })}
                    />
                </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection id="settings-ai-tools" title="Tools">
                <SettingCard>
                    {OPTIONAL_TOOL_GROUPS.map((group) => {
                        const disabled = new Set(a.disabledTools ?? []);
                        const on = !disabled.has(group.id);
                        return (
                            <SettingRow key={group.id} title={group.title} description={group.description}>
                                <SettingSwitch
                                    checked={on}
                                    onChange={(enabled) => {
                                        const next = new Set(a.disabledTools ?? []);
                                        if (enabled) next.delete(group.id);
                                        else next.add(group.id);
                                        const disabledTools = [...next];
                                        updateSettingSection("ai", { disabledTools });
                                        void commands.updateTurnPolicy({ disabledTools });
                                    }}
                                />
                            </SettingRow>
                        );
                    })}
                </SettingCard>
            </SettingSection>
                </>
            ) : null}

            {page === "context" || page === "agent" ? (
            <>
            <SettingSection id="settings-ai-review" title="Review">
                <SettingRow
                    title="Code Evaluation"
                    description="Agents can evaluate code before making changes."
                >
                    <SettingSwitch
                        checked={a.goldfishEnabled}
                        onChange={(goldfishEnabled) =>
                            updateSettingSection("ai", { goldfishEnabled })
                        }
                    />
                </SettingRow>
                <SettingRow
                    title="Prompt intelligence"
                    description="Refine and sharpen messages before sending."
                >
                    <SettingSwitch
                        checked={a.promptOptimizeEnabled}
                        onChange={(promptOptimizeEnabled) =>
                            updateSettingSection("ai", { promptOptimizeEnabled })
                        }
                    />
                </SettingRow>
                <SettingRow
                    title="Adversarial review"
                    description="A second review after large multi-file edits."
                >
                    <SettingSwitch
                        checked={a.reviewAdversarialEnabled}
                        onChange={(reviewAdversarialEnabled) =>
                            updateSettingSection("ai", { reviewAdversarialEnabled })
                        }
                    />
                </SettingRow>
            </SettingSection>
            <SettingSection id="settings-ai-context" title="Context">
                <SettingRow title="Max context lines" description="How much of each file is sent with a turn.">
                    <SettingNumberSelect
                        value={a.maxContextLines}
                        options={MAX_CONTEXT_PRESETS}
                        onChange={(v) => updateSettingSection("ai", { maxContextLines: v })}
                    />
                </SettingRow>
                <SettingCard>
                    <SettingRow title="Codebase index" description="This project is indexed for search. Always on.">
                        <span className="text-sm text-text-muted">Always on</span>
                    </SettingRow>
                    <SettingRow title="Semantic embeddings" description="Faster retrieval of relevant code.">
                        <SettingSwitch
                            checked={a.indexEmbeddings}
                            onChange={(on) => {
                                updateSettingSection("ai", { indexEmbeddings: on });
                                void commands.setIndexEmbeddings(on).catch(() => { /* ignore */ });
                            }}
                        />
                    </SettingRow>
                    <SettingRow
                        title="Chat memory"
                        description="Recall previous conversations for context and continuity."
                    >
                        <SettingSwitch
                            checked={a.chatMemoryEnabled}
                            onChange={(on) => {
                                updateSettingSection("ai", { chatMemoryEnabled: on });
                                void commands.setChatMemoryEnabled(on).catch(() => { /* ignore */ });
                            }}
                        />
                    </SettingRow>
                </SettingCard>
            </SettingSection>
            <SettingSection title="Index">
                <SettingCard>
                    <div className="px-3.5 py-3">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <div className="text-sm font-medium text-text-primary">
                                    {indexing
                                        ? indexPhase === "scanning"
                                            ? "Scanning files…"
                                            : indexPhase === "persisting"
                                              ? "Saving index…"
                                              : `Indexing… ${indexPercent}%`
                                        : indexStatus
                                          ? "Indexed"
                                          : "Not indexed yet"}
                                </div>
                                <div className="mt-0.5 text-xs text-text-muted">
                                    {indexStatus
                                        ? `${indexStatus.filesIndexed.toLocaleString()} files · ${indexStatus.chunks.toLocaleString()} chunks${
                                              indexStatus.lastIndexedAt
                                                  ? ` · Last indexed ${new Date(indexStatus.lastIndexedAt).toLocaleString(undefined, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}`
                                                  : ""
                                          }`
                                        : "Index this project so search can find code."}
                                </div>
                            </div>
                            <Button variant="ghost" size="sm" className={cn(SETTING_CONTROL_BTN, "shrink-0")} disabled={indexing} onClick={() => void handleReindex()}>
                                {indexing ? "Indexing…" : "Re-index"}
                            </Button>
                        </div>
                        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                                className={cn(
                                    "h-full rounded-full",
                                    indexing ? "index-bar-green" : "bg-success",
                                    indexing && indexPhase === "scanning" && "w-1/3",
                                )}
                                style={
                                    indexing && indexPhase === "scanning"
                                        ? undefined
                                        : { width: `${indexing ? Math.max(indexPercent, 4) : indexStatus ? Math.max(indexPercent, indexStatus.filesIndexed ? 100 : 0) : 0}%` }
                                }
                            />
                        </div>
                    </div>
                </SettingCard>
            </SettingSection>
            </>
            ) : null}

            {page === "rules" || page === "agent" ? <RulesEditor value={a.customRules} /> : null}
        </>
    );
}
