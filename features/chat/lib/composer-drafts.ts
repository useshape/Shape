"use client";

import { isIncognitoChat } from "@/lib/chat/incognito";
import { NEW_CHAT_TAB_ID } from "../ui/shell/tabs";
import {
    processAttachment,
    type AttachmentKind,
    type ComposerAttachment,
} from "../ui/composer/attachments";

const TEXT_KEY = "shape-chat-drafts-v1";
const LEGACY_TEXT_KEY = "shape-chat-input";
const DB_NAME = "shape-composer-drafts";
const DB_STORE = "drafts";
const MAX_PERSIST_BYTES = 25 * 1024 * 1024;

type DraftTextMap = Record<string, string>;

type StoredAttachment = {
    id: string;
    name: string;
    kind: AttachmentKind;
    status: ComposerAttachment["status"];
    dataUrl?: string;
    mediaId?: string;
    mimeType: string;
    size: number;
    error?: string;
    peaks?: number[];
    blob: Blob;
};

type StoredDraft = {
    text: string;
    attachments: StoredAttachment[];
};

const memoryDrafts = new Map<string, StoredDraft>();
const pendingWrites = new Map<string, Promise<void>>();

function queueDraftWrite(key: string, write: () => Promise<void>): Promise<void> {
    const previous = pendingWrites.get(key) ?? Promise.resolve();
    const next: Promise<void> = previous.catch(() => {}).then(() => pendingWrites.get(key) === next ? write() : undefined);
    pendingWrites.set(key, next);
    return next.finally(() => {
        if (pendingWrites.get(key) === next) pendingWrites.delete(key);
    });
}

export function composerDraftKey(conversationId: string | null | undefined): string {
    if (
        !conversationId
        || conversationId === NEW_CHAT_TAB_ID
        || conversationId.startsWith("__switching__")
    ) {
        return NEW_CHAT_TAB_ID;
    }
    return conversationId;
}

function readTextMap(): DraftTextMap {
    try {
        const raw = localStorage.getItem(TEXT_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as DraftTextMap;
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
        return {};
    }
}

function writeTextMap(map: DraftTextMap) {
    try {
        if (Object.keys(map).length === 0) localStorage.removeItem(TEXT_KEY);
        else localStorage.setItem(TEXT_KEY, JSON.stringify(map));
    } catch {
        /* quota / private mode */
    }
}

export function readComposerDraftText(chatId: string): string {
    const key = composerDraftKey(chatId);
    const stored = readTextMap()[key];
    return typeof stored === "string" ? stored : "";
}

export function writeComposerDraftText(chatId: string, text: string) {
    if (isIncognitoChat()) return;
    const key = composerDraftKey(chatId);
    const map = readTextMap();
    if (!text) delete map[key];
    else map[key] = text;
    writeTextMap(map);
}

export function migrateLegacyChatInput(chatId: string) {
    try {
        const legacy = localStorage.getItem(LEGACY_TEXT_KEY);
        if (legacy == null) return;
        localStorage.removeItem(LEGACY_TEXT_KEY);
        if (!legacy) return;
        const key = composerDraftKey(chatId);
        if (!readComposerDraftText(key)) writeComposerDraftText(key, legacy);
    } catch {
        /* ignore */
    }
}

function openDraftDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function readStoredDraft(chatId: string): Promise<StoredDraft | null> {
    const key = composerDraftKey(chatId);
    const db = await openDraftDb();
    if (!db) return memoryDrafts.get(key) ?? null;
    try {
        const tx = db.transaction(DB_STORE, "readonly");
        const value = await idbRequest(tx.objectStore(DB_STORE).get(key));
        db.close();
        return (value as StoredDraft | undefined) ?? null;
    } catch {
        db.close();
        return memoryDrafts.get(key) ?? null;
    }
}

async function writeStoredDraft(chatId: string, draft: StoredDraft | null) {
    const key = composerDraftKey(chatId);
    if (!draft || (!draft.text && draft.attachments.length === 0)) {
        memoryDrafts.delete(key);
    } else {
        memoryDrafts.set(key, draft);
    }
    const db = await openDraftDb();
    if (!db) return;
    try {
        const tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        if (!draft || (!draft.text && draft.attachments.length === 0)) store.delete(key);
        else store.put(draft, key);
        await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    } catch {
        /* keep the memory copy */
    } finally {
        db.close();
    }
}

async function attachmentToStored(att: ComposerAttachment): Promise<StoredAttachment | null> {
    if (att.size > MAX_PERSIST_BYTES || att.file.size > MAX_PERSIST_BYTES) return null;
    const blob = att.file.size > 0
        ? att.file
        : att.dataUrl
            ? await fetch(att.dataUrl).then((res) => res.blob()).catch(() => att.file)
            : att.file;
    return {
        id: att.id,
        name: att.name,
        kind: att.kind,
        status: att.status,
        dataUrl: att.dataUrl,
        mediaId: att.mediaId,
        mimeType: att.mimeType,
        size: att.size,
        error: att.error,
        peaks: att.peaks,
        blob,
    };
}

async function storedToAttachment(stored: StoredAttachment): Promise<ComposerAttachment> {
    const file = new File([stored.blob], stored.name, { type: stored.mimeType || stored.blob.type });
    const restored: ComposerAttachment = {
        id: stored.id,
        file,
        name: stored.name,
        kind: stored.kind,
        status: stored.status === "error" ? "error" : stored.dataUrl || stored.kind !== "image" ? "ready" : "processing",
        dataUrl: stored.dataUrl,
        mediaId: stored.mediaId,
        mimeType: stored.mimeType,
        size: stored.size || file.size,
        error: stored.error,
        peaks: stored.peaks,
    };
    if (restored.status === "processing") return processAttachment(restored);
    return restored;
}

export async function saveComposerDraft(
    chatId: string,
    text: string,
    attachments: ComposerAttachment[],
) {
    if (isIncognitoChat()) return;
    const key = composerDraftKey(chatId);
    writeComposerDraftText(key, text);
    await queueDraftWrite(key, async () => {
        const stored = (
            await Promise.all(attachments.map((att) => attachmentToStored(att)))
        ).filter((att): att is StoredAttachment => att !== null);
        await writeStoredDraft(key, { text, attachments: stored });
    });
}

export async function loadComposerDraft(chatId: string): Promise<{
    text: string;
    attachments: ComposerAttachment[];
}> {
    const key = composerDraftKey(chatId);
    migrateLegacyChatInput(key);
    await pendingWrites.get(key)?.catch(() => {});
    const stored = await readStoredDraft(key);
    const text = readComposerDraftText(key) || stored?.text || "";
    const attachments = stored?.attachments?.length
        ? await Promise.all(stored.attachments.map((att) => storedToAttachment(att)))
        : [];
    return { text, attachments };
}

export async function clearComposerDraft(chatId: string) {
    const key = composerDraftKey(chatId);
    writeComposerDraftText(key, "");
    await queueDraftWrite(key, () => writeStoredDraft(key, null));
}

export async function moveComposerDraft(fromId: string, toId: string) {
    const from = composerDraftKey(fromId);
    const to = composerDraftKey(toId);
    if (from === to) return;
    const source = await loadComposerDraft(from);
    if (!source.text && source.attachments.length === 0) return;
    const dest = await loadComposerDraft(to);
    if (dest.text || dest.attachments.length > 0) return;
    await saveComposerDraft(to, source.text, source.attachments);
    await clearComposerDraft(from);
}
