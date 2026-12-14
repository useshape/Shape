export type ReviewTodo = {
    id: string;
    label: string;
    status: "done" | "active" | "pending" | "cancelled";
    detail?: string;
    estimate?: string;
};

export type ReviewEdit = {
    id: string;
    file: string;
    original: string;
    replacement: string;
    baseline?: string;
};

type ReviewSnapshot = {
    todos: ReviewTodo[];
    edits: ReviewEdit[];
    onAcceptAll: (() => void) | null;
    onRejectAll: (() => void) | null;
    onAccept: ((id: string) => void) | null;
    onReject: ((id: string) => void) | null;
};

const empty: ReviewSnapshot = {
    todos: [],
    edits: [],
    onAcceptAll: null,
    onRejectAll: null,
    onAccept: null,
    onReject: null,
};

let snapshot: ReviewSnapshot = empty;
let dataKey = "";
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((listener) => listener());
}

export function subscribeReview(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function getReviewSnapshot() {
    return snapshot;
}

export function publishReview(next: ReviewSnapshot) {
    const key = JSON.stringify({
        todos: next.todos,
        edits: next.edits.map((edit) => edit.id),
    });
    snapshot = next;
    if (key === dataKey) return;
    dataKey = key;
    emit();
}
