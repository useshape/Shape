"use client";

import { Globe20Filled } from "@fluentui/react-icons/headless/svg/globe";
import { Search20Regular } from "@fluentui/react-icons/headless/svg/search";

import React from "react";
import { Icon } from "@/components/ui/icon";
import { FileIcon } from "@/components/ui/file-icon";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { cn } from "@/lib/utils";
import { commands, getProjectPath } from "@/lib/backend";
import { countChangedLines } from "@/lib/ui/diff-count";
import { ChatPatchDiff } from "./chat-diff";
import { ActionLine, splitActionLabel } from "./action-line";
import { GeneratedMediaCard } from "./generated-media";
import { Chunk } from "../md/renderer";
import { ChatMarkdown } from "../md/view";
import { looksLikeProseMarkdown } from "../md/stream";
import { openProjectFile } from "@/lib/window/open-project-file";
import { resolveProjectFilePath } from "@/lib/path/utils";
import { TerminalCommandStep } from "./terminal-live";


import { WORKFLOW_CHUNK_TYPES, resolvePath, openFileEdit, parseGitStagePath, parseGitStatusLines, parseGitLogLines, parseGitBranchLines, parseGitDiffMeta, sameFilePath, isCoalescableFileEdit, mutationPath, isThinkChunk, taskText, sameRepeatedTask, mergeRepeatedTask, coalesceConsecutiveSameTasks, coalesceConsecutiveSameFileEdits, isSimpleSearch, searchesAreAlike, condenseSearchQueries } from "./workflow-parse";
export { WORKFLOW_CHUNK_TYPES, resolvePath, openFileEdit, parseGitStagePath, parseGitStatusLines, parseGitLogLines, parseGitBranchLines, parseGitDiffMeta, sameFilePath, isCoalescableFileEdit, mutationPath, isThinkChunk, taskText, sameRepeatedTask, mergeRepeatedTask, coalesceConsecutiveSameTasks, coalesceConsecutiveSameFileEdits, isSimpleSearch, searchesAreAlike, condenseSearchQueries };
import type { GitStatusLine, GitLogLine, GitBranchLine, WorkflowRow } from "./workflow-parse";
export type { GitStatusLine, GitLogLine, GitBranchLine, WorkflowRow };
import { ToolContextMenu, MoreMenu, ReFactMenu, groupWorkflowRows } from "./workflow-rows";
export { ToolContextMenu, MoreMenu, ReFactMenu, groupWorkflowRows };
import { GitStatusBadge, countDiffLines, GitResult, GeneratedMediaStep, GitStageGroup, GitStatusGroup, GitLogGroup, GitBranchesGroup, GitDiffGroup, formatReadTarget, estimateReadTokens, formatTokenCount, ReadGroup } from "./workflow-git";
export { GitStatusBadge, countDiffLines, GitResult, GeneratedMediaStep, GitStageGroup, GitStatusGroup, GitLogGroup, GitBranchesGroup, GitDiffGroup, formatReadTarget, estimateReadTokens, formatTokenCount, ReadGroup };
import { getWorkflowActionConfig, isRenderableWorkflowBlock, FilePill, reViewVerb, ActionItem } from "./workflow-actions";
export { getWorkflowActionConfig, isRenderableWorkflowBlock, FilePill, reViewVerb, ActionItem };
