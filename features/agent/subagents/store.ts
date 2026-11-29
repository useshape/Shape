export type SubagentStatus = "pending" | "running" | "done" | "error";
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
    updatedAt: number;
};

type Listener = () => void;

let cards: SubagentCard[] = [];
let activeId: string | null = null;
let parentConversationId: string | null = null;
const listeners = new Set<Listener>();

function emit() {
    for (const l of listeners) l();
}

export function getActiveSubagentId(): string | null {
    return activeId;
}

export function getActiveSubagent(): SubagentCard | null {
    if (!activeId) return null;
    return cards.find((c) => c.id === activeId) ?? null;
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
    if (!id) return;
    activeId = id;
    emit();
    window.dispatchEvent(new CustomEvent("shape-subagent-open", { detail: { id } }));
}

export function closeSubagent() {
    activeId = null;
    emit();
}

export function setSubagentParentConversation(id: string | null) {
    parentConversationId = id;
}

export function subagentsForParent(parentId: string): SubagentCard[] {
    return cards.filter((c) => c.parentId === parentId);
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
            raw === "error" || raw === "failed"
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
        history?: Array<{ content?: string }>;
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
        });
    }
    for (const row of rows) {
        if (isThread(row)) continue;
        for (const message of row.history ?? []) {
            for (const item of extractSubagentsFromText(message.content || "", row.id)) {
                const saved = threads.get(item.id);
                const savedTitle = saved?.title?.trim() || "";
                threads.set(item.id, {
                    id: item.id,
                    title: savedTitle && !/^thread$/i.test(savedTitle) ? savedTitle : item.title,
                    parentId: row.id,
                    task: item.task,
                    model: item.model,
                    transcript: item.transcript,
                    status: row.id.startsWith("mock-chat-")
                        ? item.status
                        : item.status === "error"
                          ? "error"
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
    const activity = next.activity || existing?.activity || "Working…";
    const card: SubagentCard = {
        ...existing,
        ...next,
        activity,
        task: next.task ?? existing?.task,
        transcript: next.transcript ?? existing?.transcript,
        parentId: next.parentId ?? existing?.parentId ?? parentConversationId ?? undefined,
        phase: inferPhase(activity, next.phase ?? existing?.phase),
        reads: next.reads ?? existing?.reads ?? parseReadsFromActivity(activity),
        tokens: next.tokens ?? existing?.tokens,
        truncated: next.truncated ?? existing?.truncated,
        startedAt: next.startedAt ?? existing?.startedAt ?? Date.now(),
        updatedAt: next.updatedAt ?? Date.now(),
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

let demoTimer: ReturnType<typeof setInterval> | null = null;

export function resetSubagents() {
    if (demoTimer) {
        clearInterval(demoTimer);
        demoTimer = null;
    }
    cards = [];
    activeId = null;
    emit();
}

/** Drop subagents for one parent chat. Other sessions keep their nested rows. */
export function resetSubagentsForParent(parentId: string | null) {
    if (!parentId) {
        cards = cards.filter((c) => Boolean(c.parentId));
        if (activeId && !cards.some((c) => c.id === activeId)) activeId = null;
        emit();
        return;
    }
    cards = cards.filter((c) => c.parentId && c.parentId !== parentId);
    if (activeId && !cards.some((c) => c.id === activeId)) activeId = null;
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
    const raw = (payload.status || existing?.status || "running").toLowerCase();
    const status: SubagentStatus =
        raw === "error" || raw === "failed"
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
        parentId: payload.conversationId || existing?.parentId,
    });
}

export function seedDemoSubagents() {
    resetSubagents();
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
) {
    const seen = new Set<string>();
    for (const chunk of chunks) {
        if (chunk.type !== "subagent" && chunk.type !== "subagent_ref") continue;
        const id = chunk.file || chunk.query || chunk.content || `sub-${cards.length}`;
        seen.add(id);
        const raw = (chunk.commandStatus || "").toLowerCase();
        const status: SubagentStatus =
            raw === "error" || raw === "failed"
                ? "error"
                : raw === "done" || raw === "completed"
                  ? "done"
                  : raw === "pending"
                    ? "pending"
                    : raw === "running" || chunk.isGenerating || generating
                      ? "running"
                      : "done";
        const existing = cards.find((c) => c.id === id);
        upsertSubagent({
            id,
            title: chunk.query || chunk.file || existing?.title || "Subagent",
            agent: chunk.query,
            model: chunk.command,
            activity: existing?.activity || "Working…",
            task: existing?.task,
            transcript: chunk.type === "subagent" ? chunk.content : existing?.transcript,
            parentId: parentConversationId ?? existing?.parentId,
            status,
        });
    }
    if (!generating) {
        cards = cards.map((c) =>
            seen.has(c.id) || c.status === "done" || c.status === "error"
                ? c
                : { ...c, status: "done" as const, updatedAt: Date.now() },
        );
        emit();
    }
}
