export type BuiltinCommand = {
    id: "goal" | "loop";
    token: string;
    name: string;
    hint: string;
};

export const BUILTIN_COMMANDS: BuiltinCommand[] = [
    {
        id: "goal",
        token: "/goal",
        name: "Goal",
        hint: "Keep working until the goal is done",
    },
    {
        id: "loop",
        token: "/loop",
        name: "Loop",
        hint: "Keep working for a set time, like /loop 5m",
    },
];

export type ArmedDirective = {
    conversationId: string | null;
    kind: "goal" | "loop";
    until: number | null;
    instruction: string;
    turns: number;
};

const GOAL_CAP = 24;
let armed: ArmedDirective | null = null;

export function parseDurationMs(token: string): number | null {
    const match = token.trim().match(/^(\d+)\s*(s|m|h)$/i);
    if (!match) return null;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unit = match[2]!.toLowerCase();
    if (unit === "h") return amount * 60 * 60 * 1000;
    if (unit === "m") return amount * 60 * 1000;
    return amount * 1000;
}

/** Pull `/goal` or `/loop 5m` off the front of a composer message. */
export function takeBuiltinDirective(message: string): {
    text: string;
    directive: Omit<ArmedDirective, "conversationId" | "turns"> | null;
} {
    const trimmed = message.trim();
    const goal = trimmed.match(/^\/goal\b\s*([\s\S]*)$/i);
    if (goal) {
        const instruction = (goal[1] ?? "").trim();
        return {
            text: instruction
                ? `${instruction}\n\n<goal>Do not stop until this goal is actually done. If a turn ends early, you will be asked to continue. When it is done, end with <goal_done/>.</goal>`
                : message,
            directive: instruction
                ? { kind: "goal", until: null, instruction }
                : null,
        };
    }
    const loop = trimmed.match(/^\/loop(?:\s+(\d+\s*[smh]))?\b\s*([\s\S]*)$/i);
    if (loop) {
        const duration = parseDurationMs(loop[1] || "5m") ?? 5 * 60 * 1000;
        const instruction = (loop[2] ?? "").trim();
        return {
            text: instruction
                ? `${instruction}\n\n<loop>Keep working until the time runs out. Do not stop just because one step finished.</loop>`
                : message,
            directive: instruction
                ? { kind: "loop", until: Date.now() + duration, instruction }
                : null,
        };
    }
    return { text: message, directive: null };
}

export function armDirective(
    conversationId: string | null,
    directive: Omit<ArmedDirective, "conversationId" | "turns">,
) {
    armed = { ...directive, conversationId, turns: 0 };
}

export function clearDirective(conversationId?: string | null) {
    if (!armed) return;
    if (conversationId && armed.conversationId && armed.conversationId !== conversationId) return;
    armed = null;
}

export function bindDirective(conversationId: string) {
    if (!armed || armed.conversationId) return;
    armed = { ...armed, conversationId };
}

export function goalDone(content: string | undefined): boolean {
    if (!content) return false;
    return /<goal_done\s*\/?>/i.test(content);
}

/** Next continue prompt, or null when the run should stop. */
export function nextDirectivePrompt(conversationId: string | null, content?: string): string | null {
    if (!armed) return null;
    if (armed.conversationId && conversationId && armed.conversationId !== conversationId) return null;
    if (!armed.conversationId && conversationId) bindDirective(conversationId);
    if (armed.kind === "goal" && goalDone(content)) {
        armed = null;
        return null;
    }
    if (armed.kind === "loop" && armed.until != null && Date.now() >= armed.until) {
        armed = null;
        return null;
    }
    if (armed.turns >= GOAL_CAP) {
        armed = null;
        return null;
    }
    armed = { ...armed, turns: armed.turns + 1 };
    if (armed.kind === "loop" && armed.until != null) {
        const left = Math.max(1, Math.round((armed.until - Date.now()) / 60000));
        return `<agent_continue>Keep working on: ${armed.instruction}. About ${left}m left. Do not stop early.</agent_continue>`;
    }
    return `<agent_continue>The goal is not done: ${armed.instruction}. Continue from where you stopped. When it is actually finished, end with <goal_done/>.</agent_continue>`;
}
