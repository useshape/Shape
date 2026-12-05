"use client";

import { commands } from "@/lib/backend";

export type PrMark = "open" | "draft" | "merged" | "closed" | "approved" | "changes";

const RANK: Record<PrMark, number> = {
    closed: 0,
    merged: 1,
    draft: 2,
    open: 3,
    approved: 4,
    changes: 5,
};

type MarkState = {
    files: Map<string, PrMark>;
    selected: PrMark | null;
};

let state: MarkState = { files: new Map(), selected: null };
const listeners = new Set<() => void>();
let loadedFor = "";

function emit() {
    state = { files: new Map(state.files), selected: state.selected };
    for (const listener of listeners) listener();
}

export function subscribePrMarks(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function getPrMarks(): MarkState {
    return state;
}

export function prMarkFrom(input: {
    status?: string;
    draft?: boolean;
    merged?: boolean;
    review?: string;
}): PrMark {
    const review = (input.review || "").toUpperCase();
    if (review.includes("CHANGES_REQUESTED")) return "changes";
    if (review === "APPROVED") return "approved";
    if (input.merged) return "merged";
    if (input.draft) return "draft";
    const status = (input.status || "").toLowerCase();
    if (status === "closed") return "closed";
    if (status === "merged") return "merged";
    return "open";
}

export function prMarkClass(mark: PrMark): string {
    switch (mark) {
        case "merged":
            return "text-[#a371f7]";
        case "closed":
            return "text-error";
        case "draft":
            return "text-text-muted";
        case "changes":
            return "text-warning";
        case "approved":
        case "open":
            return "text-success";
        default:
            return "text-text-muted";
    }
}

function prefer(current: PrMark | undefined, next: PrMark): PrMark {
    if (!current || RANK[next] >= RANK[current]) return next;
    return current;
}

export function notePrFiles(files: string[], mark: PrMark) {
    let changed = false;
    for (const file of files) {
        const key = file.replace(/\\/g, "/").replace(/^\.\//, "");
        if (!key) continue;
        const next = prefer(state.files.get(key), mark);
        if (state.files.get(key) !== next) {
            state.files.set(key, next);
            changed = true;
        }
    }
    if (changed) emit();
}

export function setSelectedPrMark(mark: PrMark | null) {
    if (state.selected === mark) return;
    state.selected = mark;
    emit();
}

export function markForPath(path: string | undefined, files: Map<string, PrMark>): PrMark | null {
    if (!path) return null;
    const norm = path.replace(/\\/g, "/");
    const direct = files.get(norm);
    if (direct) return direct;
    let best: PrMark | null = null;
    for (const [file, mark] of files) {
        if (norm === file || norm.endsWith(`/${file}`)) {
            best = prefer(best ?? undefined, mark);
        }
    }
    return best;
}

function parseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/** Load a few recent pull requests so file tabs can show a status mark. */
export function loadPrFileMarks(projectPath: string) {
    if (!projectPath || loadedFor === projectPath) return;
    loadedFor = projectPath;
    state = { files: new Map(), selected: null };
    emit();
    void (async () => {
        try {
            const remote = await commands.gitRemoteUrl(projectPath);
            const match =
                remote?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/i) ||
                remote?.match(/[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
            if (!match) return;
            const owner = match[1];
            const repo = match[2]!.replace(/\.git$/, "");
            const raw = await commands.githubApiGet(
                `/repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=6`,
            );
            const list = parseJson(raw);
            if (!Array.isArray(list)) return;
            const pulls = list.slice(0, 4) as Record<string, unknown>[];
            let selected: PrMark | null = null;
            for (const row of pulls) {
                const number = Number(row.number);
                if (!Number.isFinite(number)) continue;
                const mark = prMarkFrom({
                    status: typeof row.state === "string" ? row.state : "",
                    draft: Boolean(row.draft),
                    merged: Boolean(row.merged_at),
                });
                if (!selected && mark !== "closed") selected = mark;
                if (mark === "closed") continue;
                const filesRaw = await commands.githubApiGet(
                    `/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`,
                );
                const files = parseJson(filesRaw);
                if (!Array.isArray(files)) continue;
                notePrFiles(
                    files.map((file) => String((file as { filename?: string }).filename ?? "")),
                    mark,
                );
            }
            if (selected && !state.selected) setSelectedPrMark(selected);
        } catch {
            loadedFor = "";
        }
    })();
}
