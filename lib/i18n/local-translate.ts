import type { BergamotEngine } from "./bergamot/bergamot";

let active: { language: string; engine: BergamotEngine; ready: Promise<void> } | null = null;
let starting: { language: string; promise: Promise<void> } | null = null;
let revision = 0;

/** Release the worker and model from memory; downloaded packs remain cached. */
export function disableLocalTranslation(): void {
    revision++;
    active?.engine.dispose();
    active = null;
    starting = null;
}

/** Download just this language pair and run it in a local worker. */
export async function enableLocalTranslation(language: string, onProgress?: (percent: number | undefined) => void): Promise<void> {
    if (language === "en") return;
    if (active?.language === language) return active.ready;
    if (starting?.language === language) return starting.promise;
    disableLocalTranslation();
    const request = revision;
    const promise = (async () => {
        const { BergamotEngine: Engine, hasPair } = await import("./bergamot/bergamot");
        if (request !== revision) throw new Error("Translation was cancelled.");
        if (!hasPair("en", language)) throw new Error("This language is not supported by the local translator.");
        const engine = new Engine({
            runtimePath: "/translation-runtime/",
            onProgress: (info) => { if (info.status === "progress") onProgress?.(info.progress); },
        });
        const ready = engine.load("en", language).then(() => undefined);
        active = { language, engine, ready };
        try { await ready; }
        catch (error) {
            if (active?.engine === engine) active = null;
            engine.dispose();
            throw error;
        }
    })();
    starting = { language, promise };
    try { await promise; } finally { if (starting?.promise === promise) starting = null; }
}

// Only generic prose is eligible. Never send filenames, identifiers, commands or model output.
export function isTranslatableStatus(text: string): boolean {
    return /^(?:looking at the project|thinking about (?:your|the) request|checking the work|working on (?:your|the) request|reviewing the changes|preparing a response)[.!…]*$/i.test(text.trim());
}

export async function translateStatus(text: string, language: string): Promise<string> {
    if (language === "en" || !isTranslatableStatus(text)) return text;
    try {
        await enableLocalTranslation(language);
        const current = active;
        if (!current || current.language !== language) return text;
        return (await current.engine.translate("en", language, [text]))[0] || text;
    } catch { return text; }
}
