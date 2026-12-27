"use client";

import { readAsDataUrl } from "../ui/composer/attachments";
import { isZipFile, MAX_ZIP_ATTACH_BYTES } from "../ui/composer/files";
import { listen } from "@tauri-apps/api/event";
import type React from "react";
import { commands } from "@/lib/backend";
import { isMockChatId } from "@/lib/dev/mock-chats";
import { applySlashWorkflow } from "@/lib/chat/workflows";
import { getSettings } from "@/lib/settings";
import { goldfishModelForSend, subagentModelsForSend } from "@/lib/settings/models";
import { getCatalogModels, isCatalogModelAllowed } from "@/lib/catalog/store";
import { captureTelemetry, captureTelemetryError } from "@/lib/telemetry";
import { isIncognitoChat } from "@/lib/chat/incognito";
import { messageLengthBucket } from "@/lib/telemetry/sanitize";
import { shouldOptimizePrompt } from "@/lib/chat/estimate-tokens";
import { chatMark } from "@/lib/sidebar/chat-lanes";
import { isPlaceholderView } from "./live-turn-key";
import { getWorkspaceMode, isTalkWorkspace } from "@/lib/ui/workspace-mode";
import { getSelectedTalkMediaId } from "@/lib/chat/talk-media";
import { buildMessageWithMentions, type SelectionSnapshot } from "@/lib/chat/mentions";
import { isWorkspaceTrusted } from "@/lib/workspace/trust";
import { loadProjectRules } from "@/lib/workspace/rules";
import { clearTaskGrantIfSame, peekTaskGrant } from "./task-grant";
import type { ComposerAttachment } from "@/features/chat/ui/composer/attachments";
import { priorityTierForCredits } from "./chat-session-storage";
import { clearComposerDraft, composerDraftKey, loadComposerDraft, saveComposerDraft } from "./composer-drafts";
import { notify } from "@/features/notifications";

type SendDeps = {
    tabsReadyRef: React.MutableRefObject<boolean>;
    project_path: string | null;
    inputValue: string;
    isLoading: boolean;
    uploadedFiles: ComposerAttachment[];
    setInputValue: React.Dispatch<React.SetStateAction<string>>;
    inputValueRef: React.MutableRefObject<string>;
    conversationIdRef: React.MutableRefObject<string | null>;
    sendingInFlightRef: React.MutableRefObject<Set<string>>;
    stoppedChatsRef: React.MutableRefObject<Set<string>>;
    uploadedFilesRef: React.MutableRefObject<ComposerAttachment[]>;
    setSendError: (error: string | null) => void;
    appendUserOptimistic: (userMsg: string) => void;
    rejectOptimisticSend: (conversationId: string | null) => void;
    appendLiveSteer: (userMsg: string) => void;
    dropLastSteer: (conversationId: string | null) => void;
    setUploadedFiles: React.Dispatch<React.SetStateAction<ComposerAttachment[]>>;
    shapeAuth: {
        loggedIn: boolean;
        accessToken: string | null;
        creditsRemaining: number;
        creditsIncluded: number;
        freeAutoPercent: number | null;
    };
    selectedMode: string;
    selectedModel: string;
    selectionContextRef: React.MutableRefObject<SelectionSnapshot | null>;
    selectedModelRef: React.MutableRefObject<string>;
    chatTitle: string;
    setOptimizingPrompt: React.Dispatch<React.SetStateAction<boolean>>;
    reasoningEffort: string;
    refreshMetadata: () => Promise<void>;
};

export async function sendChatMessage(
    overrideContent: string | undefined,
    deps: SendDeps,
): Promise<boolean> {
    const {
        tabsReadyRef,
        project_path,
        inputValue,
        isLoading,
        uploadedFiles,
        setInputValue,
        inputValueRef,
        conversationIdRef,
        sendingInFlightRef,
        stoppedChatsRef,
        uploadedFilesRef,
        setSendError,
        appendUserOptimistic,
        rejectOptimisticSend,
        appendLiveSteer,
        dropLastSteer,
        setUploadedFiles,
        shapeAuth,
        selectedMode,
        selectedModel,
        selectionContextRef,
        selectedModelRef,
        chatTitle,
        setOptimizingPrompt,
        reasoningEffort,
        refreshMetadata,
    } = deps;

        if (!tabsReadyRef.current) return false;
        if (getWorkspaceMode() === "Code" && !project_path) {
            window.dispatchEvent(new Event("shape-open-project-pick"));
            return false;
        }
        const messageContent = typeof overrideContent === "string" ? overrideContent : inputValue;
        const fromQueue = typeof overrideContent === "string";
        const sendConversationId = conversationIdRef.current;
        const draftKey = composerDraftKey(sendConversationId);
        const isCurrent = () => conversationIdRef.current === sendConversationId;
        const incognito = isIncognitoChat();
        const updateText = (text: string) => {
            inputValueRef.current = text;
            setInputValue(text);
        };
        const restoreBackground = async (text: string, attachments: ComposerAttachment[]) => {
            if (incognito) return;
            const draft = await loadComposerDraft(draftKey);
            if (isCurrent()) return;
            const missing = attachments.filter((file) => !draft.attachments.some((saved) => saved.id === file.id));
            await saveComposerDraft(draftKey, draft.text || text, [...draft.attachments, ...missing]);
        };
        let sendDespiteLoading = false;

        if (!fromQueue && isLoading) {
            if (!messageContent.trim() && uploadedFiles.length === 0) return false;
            if (uploadedFiles.length > 0) return false;
            if (inputValueRef.current !== messageContent) return false;
            const text = messageContent.trim();
            updateText("");
            if (!incognito) void clearComposerDraft(draftKey);
            appendLiveSteer(text);
            try {
                await commands.steerLiveTurn(text, sendConversationId);
                return true;
            } catch (err) {
                dropLastSteer(sendConversationId);
                const errMsg = err instanceof Error ? err.message : String(err);
                if (!isCurrent()) {
                    void restoreBackground(messageContent, []);
                    notify.error("Couldn't send to the previous chat", errMsg);
                    return false;
                }
                if (!errMsg.includes("not generating")) {
                    setSendError(errMsg);
                    if (!inputValueRef.current) updateText(messageContent);
                    return false;
                }
                sendDespiteLoading = true;
            }
        }

        if (!messageContent.trim() && uploadedFiles.length === 0) {
            return false;
        }
        if (sendingInFlightRef.current.has(draftKey)) {
            return false;
        }
        if (isLoading && !sendDespiteLoading) {
            return false;
        }
        if (isMockChatId(sendConversationId)) return false;
        sendingInFlightRef.current.add(draftKey);
        const systemResume =
            messageContent.includes("<agent_continue>")
            || (fromQueue
            && (messageContent.includes("<subagent_update>") || messageContent.includes("<scheduled_followup>")));
        if (systemResume && sendConversationId && stoppedChatsRef.current.has(sendConversationId)) {
            sendingInFlightRef.current.delete(draftKey);
            return false;
        }
        if (!systemResume && sendConversationId) stoppedChatsRef.current.delete(sendConversationId);
        let draftCleared = sendDespiteLoading;
        let sentFiles: ComposerAttachment[] = [];
        let optimistic = false;
        const clearDraft = () => {
            if (fromQueue || systemResume || !isCurrent() || inputValueRef.current !== messageContent) return;
            draftCleared = true;
            updateText("");
            if (!incognito) void saveComposerDraft(draftKey, "", uploadedFilesRef.current);
        };
        const switchedDuringSend = () => {
            if (isCurrent()) return false;
            if (draftCleared) void restoreBackground(messageContent, []);
            if (!fromQueue) notify.info("Message stayed in the previous chat's draft");
            return true;
        };

        const waitForAttachments = async () => {
            const deadline = Date.now() + 8000;
            while (isCurrent() && Date.now() < deadline) {
                const files = uploadedFilesRef.current;
                if (!files.some((a) => a.status === "processing")) return files;
                await new Promise((r) => setTimeout(r, 40));
            }
            return uploadedFilesRef.current;
        };
        try {
            if (!shapeAuth.loggedIn || !shapeAuth.accessToken) {
                setSendError("Sign in to Shape to chat.");
                return false;
            }
            const readyFiles = fromQueue ? [] : await waitForAttachments();
            if (switchedDuringSend()) return false;
            const failed = readyFiles.find((file) => file.status !== "ready");
            if (failed) {
                setSendError(failed.error || "Wait for attachments to finish processing.");
                return false;
            }

        let userMsg = messageContent;
        const attachmentBlocks: string[] = [];
        for (const att of readyFiles) {
                const name = att.name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
                const ext = att.name.split(".").pop()?.toLowerCase() || "";
                const CODE_LIKE_EXT = new Set([
                    "ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "cpp", "h", "hpp",
                    "css", "scss", "less", "html", "xml", "svg", "json", "toml", "yaml", "yml",
                    "md", "mdx", "sh", "bat", "ps1", "rb", "php", "swift", "kt", "kts", "dart",
                    "lua", "r", "sql", "graphql", "gql", "proto", "txt", "log", "csv", "lock",
                    "dockerfile", "makefile", "gitignore", "env", "ini", "cfg", "conf",
                ]);
                const BINARY_ASSET_EXT = new Set([
                    "ttf", "otf", "woff", "woff2", "eot", "ico", "icns", "pdf",
                ]);

                if (att.kind === "image" && att.dataUrl) {
                    attachmentBlocks.push(
                        `<attached_image name="${name}" type="${att.mimeType}" size="${att.size}">${att.dataUrl}</attached_image>`,
                    );
                } else if (att.kind === "audio") {
                    const mime = att.mimeType.startsWith("audio/") ? att.mimeType : "audio/" + (ext === "mp3" ? "mpeg" : ext);
                    let id = att.mediaId;
                    if (!id && !isIncognitoChat() && att.file.size) {
                        if (att.file.size > 12_000_000) throw new Error("Choose an audio attachment up to 12 MB.");
                        const data = (await readAsDataUrl(att.file)).replace(/^data:[^;]*;/, "data:" + mime + ";");
                        id = await commands.storeAudioAttachment(data, att.name);
                    }
                    attachmentBlocks.push(`<attached_file name="${name}" type="${mime}" size="${att.size}" media_id="${id ?? ""}">[Audio attachment, no transcription.]</attached_file>`);
                } else {
                    const isTextLike =
                        att.mimeType.startsWith("text/") ||
                        CODE_LIKE_EXT.has(ext || att.name.toLowerCase()) ||
                        ["svg", "json", "xml", "md", "mdx"].includes(ext);

                    if (isTextLike) {
                        const text = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(reader.result as string);
                            reader.onerror = reject;
                            reader.readAsText(att.file);
                        });

                        const maxChars = 80000;
                        const content =
                            text.length > maxChars
                                ? text.slice(0, maxChars) + `\n... [truncated, ${text.length} chars total]`
                                : text;

                        attachmentBlocks.push(
                            `<attached_file name="${name}" type="${att.mimeType || "text/plain"}" size="${att.size}">\n${content}\n</attached_file>`,
                        );
                    } else if (isZipFile(att.file) || ext === "zip") {
                        if (att.size > MAX_ZIP_ATTACH_BYTES) {
                            throw new Error("This zip is too large to attach (20 MB max).");
                        }
                        let id = att.mediaId;
                        let storedPath = "";
                        if (!id && !isIncognitoChat() && att.file.size) {
                            const data = (await readAsDataUrl(att.file)).replace(
                                /^data:[^;]*;/,
                                "data:application/zip;",
                            );
                            const stored = await commands.storeFileAttachment(data, att.name);
                            id = stored.id;
                            storedPath = stored.path;
                        }
                        attachmentBlocks.push(
                            `<attached_file name="${name}" type="application/zip" size="${att.size}" media_id="${id ?? ""}">\n` +
                                `[Zip archive${storedPath ? ` stored at ${storedPath}` : ""}. Call inspect_archive to list it, then extract_archive to unpack it into the project.]\n` +
                                `</attached_file>`,
                        );
                    } else if (BINARY_ASSET_EXT.has(ext) || att.mimeType.startsWith("font/")) {
                        // Usable binary — instruct the agent to write/use the file, not just describe it.
                        if (att.size <= 2_500_000) {
                            const dataUrl = att.dataUrl ?? await readAsDataUrl(att.file);
                            attachmentBlocks.push(
                                `<attached_asset name="${name}" type="${att.mimeType || "application/octet-stream"}" size="${att.size}" usable="true">\n` +
                                    `When the user asks to use this file (e.g. apply a font, add an icon), write it into the project from this data URL and wire it up — do not only describe it.\n` +
                                    `${dataUrl}\n` +
                                    `</attached_asset>`,
                            );
                        } else {
                            attachmentBlocks.push(
                                `<attached_file name="${name}" type="${att.mimeType || "application/octet-stream"}" size="${att.size}">\n[Binary asset too large to inline (${att.size} bytes). Ask the user for a path in the repo, or copy it locally.]\n</attached_file>`,
                            );
                        }
                    }
                }
            }

            if (attachmentBlocks.length > 0) {
                userMsg = `${attachmentBlocks.join("\n\n")}\n\n${userMsg}`;
            }

            const token = shapeAuth.accessToken ?? undefined;

            const attachmentKinds = [
                ...new Set(
                    readyFiles.map((f) => {
                        if (f.kind === "image") return "image";
                        if (f.kind === "audio") return "audio";
                        if (f.mimeType.startsWith("text/")) return "text";
                        return "file";
                    }),
                ),
            ];

            const settings = getSettings();
            const expandedMessage = await buildMessageWithMentions(
                userMsg,
                project_path ?? null,
                selectionContextRef.current,
            );
            const projectRules = isWorkspaceTrusted(project_path)
                ? await loadProjectRules(project_path ?? null)
                : "";
            const mergedRules = [settings.ai.customRules, projectRules].filter(Boolean).join("\n\n") || undefined;
            const { armDirective, takeBuiltinDirective } = await import("@/lib/chat/builtin-commands");
            const directed = takeBuiltinDirective(expandedMessage);
            // Only the user's explicit command can activate a workflow. Never match attached content.
            const messageWithWorkflows = directed.directive
                ? directed.text
                : applySlashWorkflow(userMsg, directed.text, settings.ai.workflows);
            const pluginAutoAllow: string[] = [];

            const catalogModels = getCatalogModels();
            const subagentSend = subagentModelsForSend(settings.ai.subagentModels, catalogModels, {
                creditsRemaining: shapeAuth.creditsRemaining,
                modelAllowed: isCatalogModelAllowed,
                defaultModel: settings.ai.subagentDefaultModel,
            });

            const workspace = getWorkspaceMode();
            const talkSend = isTalkWorkspace(workspace);
            const selected = selectedModelRef.current;
            const included = catalogModels.find((model) => model.minTier === "free" || model.provider === "Free Models");
            const modelToSend = selected && selected !== "auto" && selected !== "openrouter/auto"
                ? selected
                : included?.id || selected || "";
            const mark = sendConversationId && !isPlaceholderView(sendConversationId)
                ? chatMark(sendConversationId)
                : null;
            const loop = (window as unknown as { __shapeLoopWorker?: { name: string; job?: string } }).__shapeLoopWorker;
            if (loop) delete (window as unknown as { __shapeLoopWorker?: unknown }).__shapeLoopWorker;
            const talkName =
                loop?.name
                || (isTalkWorkspace(workspace) ? chatTitle : undefined);
            const tighten = !fromQueue && !systemResume && shouldOptimizePrompt(userMsg, settings.ai.promptOptimizeEnabled);
            let unlistenStatus: (() => void) | undefined;
            let sawTighten = false;
            if (tighten) {
                unlistenStatus = await listen<{ phase?: string; label?: string; conversationId?: string }>("chat_status", (event) => {
                    if (!sendConversationId || event.payload?.conversationId !== sendConversationId) return;
                    if (event.payload?.label === "Tightening the prompt") {
                        sawTighten = true;
                        return;
                    }
                    if (sawTighten && event.payload?.phase === "model") {
                        sawTighten = false;
                        setOptimizingPrompt(false);
                        clearDraft();
                    }
                });
            }
            if (switchedDuringSend()) {
                unlistenStatus?.();
                return false;
            }
            if (directed.directive) armDirective(sendConversationId, directed.directive);
            setSendError(null);
            appendUserOptimistic(userMsg);
            optimistic = true;
            sentFiles = readyFiles;
            if (readyFiles.length > 0) {
                const remaining = uploadedFilesRef.current.filter((file) => !readyFiles.some((sent) => sent.id === file.id));
                uploadedFilesRef.current = remaining;
                setUploadedFiles(remaining);
            }
            if (!incognito) void captureTelemetry("chat_message_sent", {
                mode: selectedMode,
                model: selectedModel,
                message_length_bucket: messageLengthBucket(userMsg.length),
                attachment_count: readyFiles.length,
                attachment_kinds: attachmentKinds,
            });
            if (tighten) setOptimizingPrompt(true);
            else clearDraft();
            let sent = false;
            const taskGrant = peekTaskGrant(sendConversationId);
            try {
            await commands.sendChatMessage(
                messageWithWorkflows,
                modelToSend,
                isTalkWorkspace(workspace) ? "Agent" : "Code",
                mergedRules,
                token,
                undefined,
                settings.ai.reviewAdversarialEnabled,
                {
                    autoRunMode: taskGrant?.autoRunMode ?? settings.ai.autoRunMode,
                    requireEditApproval: taskGrant?.requireEditApproval ?? settings.ai.requireEditApproval,
                    protectDestructiveGit: settings.ai.protectDestructiveGit,
                    pluginApprovalDefault: settings.ai.pluginApprovalDefault ?? "ask",
                    pluginApprovals: settings.ai.pluginApprovals,
                    pluginDisabledActions: settings.ai.pluginDisabledActions,
                    pluginAutoAllow,
                    computerUse: taskGrant?.computerUse ?? settings.ai.computerUse,
                    shellAutomation: taskGrant?.shellAutomation ?? settings.ai.shellAutomation,
                    browseEnabled: taskGrant?.browseEnabled ?? settings.ai.browseEnabled,
                    webSearchEnabled: settings.ai.webSearchEnabled,
                    reverseEnabled: settings.ai.reverseEnabled,
                    networkCommands: taskGrant?.networkCommands ?? settings.ai.networkCommands,
                    commandTimeoutSec: settings.ai.commandTimeoutSec,
                    allowCapabilityUpgrade: settings.ai.allowCapabilityUpgrade,
                    maxContextLines: settings.ai.maxContextLines,
                    disabledTools: settings.ai.disabledTools,
                    confirmDoneEnabled: settings.ai.confirmDoneEnabled,
                    responseDetail: settings.ai.responseDetail,
                    swarmMode: settings.ai.swarmMode,
                    megaCook: settings.ai.megaCook,
                },
                talkSend ? "low" : reasoningEffort,
                priorityTierForCredits(shapeAuth.creditsRemaining, shapeAuth.creditsIncluded),
                userMsg,
                undefined,
                undefined,
                subagentSend.models,
                subagentSend.defaultModel,
                workspace,
                talkName,
                loop?.job || mark?.taught || mark?.job || undefined,
                getSelectedTalkMediaId(),
                settings.ai.goldfishEnabled,
                goldfishModelForSend(
                    modelToSend,
                    shapeAuth.freeAutoPercent,
                    shapeAuth.creditsRemaining,
                    included?.id || "",
                ),
                settings.ai.promptOptimizeEnabled,
                sendConversationId && !isPlaceholderView(sendConversationId) ? sendConversationId : null,
            );
            sent = true;
            await refreshMetadata();
            return true;
            } finally {
                if (sent) clearTaskGrantIfSame(sendConversationId, taskGrant);
                unlistenStatus?.();
                setOptimizingPrompt(false);
                if (sent && tighten) clearDraft();
            }
        } catch (err) {
            console.error("Failed to send message:", err);
            if (!incognito) void captureTelemetryError(err, {
                feature: "chat_send",
                mode: selectedMode,
                model: selectedModel,
            });
            const errMsg = err instanceof Error ? err.message : String(err);
            if (optimistic) rejectOptimisticSend(sendConversationId);
            if (!isCurrent()) {
                if (draftCleared || sentFiles.length) void restoreBackground(draftCleared ? messageContent : "", sentFiles);
                if (!fromQueue) notify.error("Couldn't send to the previous chat", errMsg);
                return false;
            }
            setSendError(errMsg);
            if (draftCleared && !inputValueRef.current) updateText(messageContent);
            if (sentFiles.length) {
                const restored = [...uploadedFilesRef.current, ...sentFiles.filter((file) =>
                    !uploadedFilesRef.current.some((current) => current.id === file.id))];
                uploadedFilesRef.current = restored;
                setUploadedFiles(restored);
            }
            return false;
        } finally {
            sendingInFlightRef.current.delete(draftKey);
        }
    };

