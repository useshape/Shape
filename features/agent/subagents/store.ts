import { toTimestampMs } from "@/lib/ui/timestamp";

export type SubagentStatus = "pending" | "running" | "done" | "error" | "cancelled";
export type SubagentPhase = "reviewing" | "editing" | "working";
export type SubagentRead = { path: string; start?: number; end?: number };

export type SubagentCard = {
    id: string;
    title: string;
    agent?: string;
    model?: string;
    activity: string;
    task?: string;
    transcript?: string;
    parentId?: string;
    status: SubagentStatus;
    phase?: SubagentPhase;
    reads?: SubagentRead[];
    tokens?: number;
    truncated?: boolean;
    startedAt?: number;
    finishedAt?: number;
    updatedAt: number;
};

type Listener = () => void;

let cards: SubagentCard[] = [];
const activeByParent = new Map<string, string>();
let parentConversationId: string | null = null;
const listeners = new Set<Listener>();

function emit() {
    for (const l of listeners) l();
}

export function getActiveSubagent(parentId: string | null): SubagentCard | null {
    const id = parentId && activeByParent.get(parentId);
    return id ? cards.find((c) => c.id === id && c.parentId === parentId) ?? null : null;
}

const WORK_FILE = /(?:^|[\s"'`(])([\w./\\-]+\.[a-z0-9]{1,8})(?=$|[\s"'`),:;])/i;

export function subagentFileName(card: {
    activity?: string;
    task?: string;
    transcript?: string;
    reads?: { path: string }[];
}): string | null {
    const path = card.reads?.at(-1)?.path;
    if (path) return path.split(/[\\/]/).pop() || path;
    const text = `${card.activity ?? ""}\n${card.task ?? ""}\n${card.transcript ?? ""}`;
    const match = text.match(WORK_FILE);
    const name = match?.[1]?.split(/[\\/]/).pop();
    return name || null;
}

export function subagentDisplayTitle(card: { title?: string; task?: string }): string {
    const title = (card.title || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!title || /^subagent$/i.test(title) || title.length > 40) return "Thread";
    return title;
}

export function openSubagent(id: string) {
    const parent = cards.find((card) => card.id === id)?.parentId;
    if (!parent) return;
    activeByParent.set(parent, id);
    emit();
}

export function closeSubagent(parentId: string | null) {
    if (parentId && activeByParent.delete(parentId)) emit();
}

export function setSubagentParentConversation(id: string | null) {
    parentConversationId = id;
}

export function subagentsForParent(parentId: string): SubagentCard[] {
    return cards.filter((c) => c.parentId === parentId);
}

export function hasRunningSubagents(parentId: string | null, items: readonly SubagentCard[]): boolean {
    if (!parentId) return false;
    const parents = new Set([parentId]);
    let previous = 0;
    while (parents.size !== previous) {
        previous = parents.size;
        for (const card of items) if (card.parentId && parents.has(card.parentId)) parents.add(card.id);
    }
    return items.some((card) => card.parentId && parents.has(card.parentId) && (card.status === "running" || card.status === "pending"));
}

export function extractSubagentsFromText(text: string, parentId?: string): Array<{
    id: string;
    title: string;
    task: string;
    model?: string;
    transcript?: string;
    status: SubagentStatus;
}> {
    const out: Array<{
        id: string;
        title: string;
        task: string;
        model?: string;
        transcript?: string;
        status: SubagentStatus;
    }> = [];
    const seen = new Set<string>();
    const attr = (tag: string, name: string) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? "";
    const push = (id: string, title: string, task: string, model?: string, transcript?: string, statusRaw?: string) => {
        const key = id || title;
        if (!key || seen.has(key)) return;
        seen.add(key);
        const raw = (statusRaw || "").toLowerCase();
        const status: SubagentStatus =
            raw === "cancelled" ? "cancelled" : raw === "error" || raw === "failed"
                ? "error"
                : raw === "done" || raw === "completed"
                  ? "done"
                  : raw === "pending"
                    ? "pending"
                    : raw === "running"
                      ? "running"
                      : "done";
        out.push({ id: key, title, task, model, transcript, status });
        void parentId;
    };
    for (const m of text.matchAll(/<subagent_ref\b([^>]*)\/>/gi)) {
        const tag = m[1] || "";
        push(attr(tag, "id"), attr(tag, "agent") || attr(tag, "title") || attr(tag, "task"), attr(tag, "task"), attr(tag, "model") || undefined, undefined, attr(tag, "status"));
    }
    for (const m of text.matchAll(/<subagent\b([^>]*)>([\s\S]*?)<\/subagent>/gi)) {
        const tag = m[1] || "";
        push(attr(tag, "id"), attr(tag, "agent") || attr(tag, "name") || attr(tag, "title") || attr(tag, "task"), attr(tag, "task"), attr(tag, "model") || undefined, (m[2] || "").trim(), attr(tag, "status"));
    }
    return out;
}

export function hydrateSubagentsFromConversations(
    rows: Array<{
        id: string;
        title?: string;
        kind?: string;
        parent_id?: string | null;
        timestamp?: number;
        history?: Array<{ content?: string; timestamp?: number }>;
    }>,
) {
    const threads = new Map<string, {
        id: string;
        title: string;
        parentId: string;
        task?: string;
        model?: string;
        transcript?: string;
        status: SubagentStatus;
        updatedAt?: number;
    }>();
    const isThread = (row: { id: string; kind?: string }) =>
        row.kind === "thread" || row.id.startsWith("thread-") || row.id.startsWith("sub-run-");

    for (const row of rows) {
        if (!isThread(row) || !row.parent_id) continue;
        threads.set(row.id, {
            id: row.id,
            title: row.title?.trim() || "Thread",
            parentId: row.parent_id,
            status: "done",
            updatedAt: row.timestamp,
        });
    }
    for (const row of rows) {
        if (isThread(row)) continue;
        for (const message of row.history ?? []) {
            for (const item of extractSubagentsFromText(message.content || "", row.id)) {
                const saved = threads.get(item.id);
                if (saved && saved.parentId !== row.id) continue;
                const savedTitle = saved?.title?.trim() || "";
                threads.set(item.id, {
                    id: item.id,
                    title: savedTitle && !/^thread$/i.test(savedTitle) ? savedTitle : item.title,
                    parentId: row.id,
                    task: item.task,
                    model: item.model,
                    transcript: item.transcript,
                    updatedAt: saved?.updatedAt ?? message.timestamp,
                    status: row.id.startsWith("mock-chat-")
                        ? item.status
                        : item.status === "error" || item.status === "cancelled"
                          ? item.status
                          : "done",
                });
            }
        }
    }
    for (const item of threads.values()) {
        const existing = cards.find((card) => card.id === item.id);
        if (existing?.status === "running" || existing?.status === "pending") continue;
        upsertSubagent({
            id: item.id,
            title: item.title,
            activity: existing?.activity || item.task || "Done",
            status: item.status,
            parentId: item.parentId,
            task: item.task ?? existing?.task,
            model: item.model ?? existing?.model,
            transcript: item.transcript ?? existing?.transcript,
            updatedAt: existing?.updatedAt ?? (item.updatedAt ? toTimestampMs(item.updatedAt) : undefined),
        });
    }
}

export function subagentWorkflowContent(card: SubagentCard): string {
    const transcript = card.transcript?.trim() ?? "";
    if (transcript) return transcript;
    const parts: string[] = [];
    for (const read of card.reads ?? []) {
        const start = read.start != null ? ` start="${read.start}"` : "";
        const end = read.end != null ? ` end="${read.end}"` : "";
        parts.push(`<cat${start}${end}>${read.path}</cat>`);
    }
    if (parts.length === 0 && card.activity?.trim()) {
        parts.push(`<search>${card.activity.trim()}</search>`);
    }
    return parts.join("\n");
}

export function getSubagents(): SubagentCard[] {
    return cards;
}

export function subscribeSubagents(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function inferPhase(activity: string, explicit?: SubagentPhase): SubagentPhase {
    if (explicit) return explicit;
    const lower = activity.toLowerCase();
    if (/\breview/.test(lower)) return "reviewing";
    if (/\bedit/.test(lower)) return "editing";
    return "working";
}

function parseReadsFromActivity(activity: string): SubagentRead[] {
    const reads: SubagentRead[] = [];
    const re = /(?:read(?:ing)?|reviewing)\s+(\S+?)(?::(\d+)(?:-(\d+))?)?(?:\s|$)/gi;
    for (const match of activity.matchAll(re)) {
        const path = match[1]?.replace(/[.,;]+$/, "");
        if (!path) continue;
        reads.push({
            path,
            start: match[2] ? Number(match[2]) : undefined,
            end: match[3] ? Number(match[3]) : undefined,
        });
    }
    return reads;
}

export function upsertSubagent(next: Omit<SubagentCard, "updatedAt"> & { updatedAt?: number }) {
    const existing = cards.find((c) => c.id === next.id);
    if (existing?.parentId && next.parentId && existing.parentId !== next.parentId) return;
    const activity = next.activity || existing?.activity || "Working…";
    const updatedAt = next.updatedAt ?? Date.now();
    const running = next.status === "running" || next.status === "pending";
    const wasRunning = existing?.status === "running" || existing?.status === "pending";
    const card: SubagentCard = {
        ...existing,
        ...next,
        activity,
        task: next.task ?? existing?.task,
        transcript: next.transcript ?? existing?.transcript,
        parentId: next.parentId ?? existing?.parentId,
        phase: inferPhase(activity, next.phase ?? existing?.phase),
        reads: next.reads ?? existing?.reads ?? parseReadsFromActivity(activity),
        tokens: next.tokens ?? existing?.tokens,
        truncated: next.truncated ?? existing?.truncated,
        startedAt: next.startedAt ?? existing?.startedAt ?? updatedAt,
        finishedAt: running ? undefined : wasRunning ? updatedAt : existing?.finishedAt,
        updatedAt,
    };
    const idx = cards.findIndex((c) => c.id === card.id);
    if (idx >= 0) cards = cards.map((c, i) => (i === idx ? { ...c, ...card } : c));
    else cards = [...cards, card];
    emit();
}

export function clearFinishedSubagents() {
    cards = cards.filter((c) => c.status === "running" || c.status === "pending");
    emit();
}

export function resetSubagents() {
    cards = [];
    activeByParent.clear();
    emit();
}

/** Drop subagents for one parent chat. Other sessions keep their nested rows. */
export function resetSubagentsForParent(parentId: string | null) {
    if (!parentId) {
        cards = cards.filter((c) => Boolean(c.parentId));
        emit();
        return;
    }
    cards = cards.filter((c) => c.parentId && c.parentId !== parentId);
    activeByParent.delete(parentId);
    emit();
}

export function applySubagentEvent(payload: {
    id?: string;
    title?: string;
    activity?: string;
    status?: string;
    model?: string;
    task?: string;
    transcript?: string;
    phase?: SubagentPhase;
    reads?: SubagentRead[];
    tokens?: number;
    truncated?: boolean;
    conversationId?: string;
}) {
    if (!payload.id) return;
    const existing = cards.find((card) => card.id === payload.id);
    const parentId = payload.conversationId || existing?.parentId;
    if (!parentId || (existing?.parentId && existing.parentId !== parentId)) return;
    const raw = (payload.status || existing?.status || "running").toLowerCase();
    const status: SubagentStatus =
        raw === "cancelled" ? "cancelled" : raw === "error" || raw === "failed"
            ? "error"
            : raw === "done" || raw === "completed"
              ? "done"
              : raw === "pending"
                ? "pending"
                : "running";
    const named = payload.title?.trim() || "";
    const title = named && !/^subagent$/i.test(named)
        ? named
        : subagentDisplayTitle({
            title: existing?.title,
            task: payload.task || existing?.task,
        });
    upsertSubagent({
        id: payload.id,
        title,
        activity: payload.activity || existing?.activity || "Working…",
        status,
        model: payload.model || existing?.model,
        task: payload.task || existing?.task,
        transcript: payload.transcript || existing?.transcript,
        phase: payload.phase,
        reads: payload.reads,
        tokens: payload.tokens,
        truncated: payload.truncated,
        parentId,
    });
}

export function syncSubagentsFromChunks(
    chunks: Array<{
        type?: string;
        file?: string;
        query?: string;
        command?: string;
        content?: string;
        commandStatus?: string;
        isGenerating?: boolean;
    }>,
    generating: boolean,
    parentId?: string | null,
) {
    if (!parentId) return;
    for (const chunk of chunks) {
        if (chunk.type !== "subagent" && chunk.type !== "subagent_ref") continue;
        const id = chunk.file || chunk.query || chunk.content || `sub-${cards.length}`;
        // Live events own status. A persisted running tag can be stale.
        if (cards.some((card) => card.id === id)) continue;
        const raw = (chunk.commandStatus || "").toLowerCase();
        const status: SubagentStatus =
            raw === "cancelled" ? "cancelled" : raw === "error" || raw === "failed"
                ? "error"
                : raw === "done" || raw === "completed"
                  ? "done"
                  : raw === "pending"
                    ? "pending"
                    : raw === "running" || chunk.isGenerating || generating
                      ? "running"
                      : "done";
        upsertSubagent({
            id,
            title: chunk.query || "Thread",
            agent: chunk.query,
            model: chunk.command,
            activity: generating ? "Working." : "Done",
            task: chunk.type === "subagent_ref" ? chunk.content : undefined,
            transcript: chunk.type === "subagent" ? chunk.content : undefined,
            parentId,
            status: !generating && (status === "running" || status === "pending") ? "done" : status,
        });
    }
}

export function currentThread(id: string) {
    return cards.find((card) => card.id === id && card.parentId === parentConversationId);
}
