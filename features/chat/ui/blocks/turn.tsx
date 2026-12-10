"use client";

import { ChevronRight20Regular } from "@fluentui/react-icons/headless/svg/chevron-right";
import { Edit20Regular } from "@fluentui/react-icons/headless/svg/edit";


import React, { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "@/components/ui/icon";


import { cn } from "@/lib/utils";
import type { Chunk } from "../md/renderer";
import { openProjectFile } from "@/lib/window/open-project-file";
import { commands } from "@/lib/backend/commands";
import { Collapse } from "./collapse";
import { TerminalCommandStep } from "./terminal-live";
import {
    ActionItem,
    GitStageGroup,
    MoreMenu,
    condenseSearchQueries,
    groupWorkflowRows,
    isSimpleSearch,
    coalesceConsecutiveSameFileEdits,
    coalesceConsecutiveSameTasks,
    isRenderableWorkflowBlock,
    parseGitStagePath,
    GeneratedMediaStep,
} from "./workflow";
import { humanizePluginActionName } from "@/lib/plugins/logos";
import { PluginActivityCard } from "./plugin-card";
import { parseWebSearchHits, WebSearchBlock, WebSearchTrail } from "./search";
import { countChangedLines } from "@/lib/ui/diff-count";
import { ChatEditDiff } from "./chat-diff";
import { ActionLine, splitActionLabel } from "./action-line";
import { joinThoughtLines } from "@/lib/chat/thought-text";
import { PluginLogo } from "@/components/ui/plugin-logo";
import { ApprovalCard } from "./approval";
import { humanizeToolName } from "@/lib/mcp/oauth";
import { BrowseChatCard } from "./browse-frame";
import { upsertSubagent } from "@/features/agent/subagents/store";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown";


import { estimateThoughtSeconds, fileName, GroupActionLabel, groupDetail, openSpawnedAgent, SubagentMenu, SubagentRow, SubagentSpawnGroup, editDelta, isLintCommand, lintStatusFromOutput, computeTurnStats, ThoughtScroller, ThoughtStep, WorkflowEditPreview, EditApprovalRow, StepRowAppliedEdit, PluginCallStep, StepRow } from "./turn-steps";
export { estimateThoughtSeconds, fileName, GroupActionLabel, groupDetail, openSpawnedAgent, SubagentMenu, SubagentRow, SubagentSpawnGroup, editDelta, isLintCommand, lintStatusFromOutput, computeTurnStats, ThoughtScroller, ThoughtStep, WorkflowEditPreview, EditApprovalRow, StepRowAppliedEdit, PluginCallStep, StepRow };
import { HEAVY_WORK, isLightWorkflow, workflowIsVisible, turnSummary, turnMarks, TurnWorkflowSummary } from "./turn-summary";
export { HEAVY_WORK, isLightWorkflow, workflowIsVisible, turnSummary, turnMarks, TurnWorkflowSummary };
