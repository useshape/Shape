export type QuestionOption = {
    id: string;
    label: string;
    recommended?: boolean;
};

export type AgentQuestion = {
    id: string;
    prompt: string;
    options: QuestionOption[];
    allowMultiple?: boolean;
};

export type QuestionAnswers = Record<string, string | string[]>;

export function parseQuestionsPayload(raw: string): {
    questions: AgentQuestion[];
    answers?: QuestionAnswers | null;
} {
    try {
        const parsed = JSON.parse(raw) as {
            questions?: AgentQuestion[];
            answers?: QuestionAnswers | null;
        };
        const questions = Array.isArray(parsed.questions) ? parsed.questions : [];
        return { questions, answers: parsed.answers ?? null };
    } catch {
        return { questions: [], answers: null };
    }
}
