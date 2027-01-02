"use client";

import { useEffect, useRef, useState } from "react";
import { correctComposerText } from "./composer-complete";

type Correction = ReturnType<typeof correctComposerText>;

export function useLocalCorrections(text: string, enabled: boolean): Correction | null {
    const worker = useRef<Worker | null>(null);
    const revision = useRef(0);
    const [result, setResult] = useState<{ text: string; value: Correction } | null>(null);
    useEffect(() => {
        if (!enabled || typeof Worker === "undefined") return;
        let instance: Worker;
        try { instance = new Worker(new URL("./spelling-worker.js", import.meta.url)); }
        catch { return; }
        worker.current = instance;
        instance.onmessage = (event: MessageEvent<{ id: number; text: string; result: Correction | null }>) => {
            if (event.data.id === revision.current && event.data.result) setResult({ text: event.data.text, value: event.data.result });
        };
        return () => { worker.current = null; instance.terminate(); };
    }, [enabled]);
    useEffect(() => {
        const id = ++revision.current;
        if (!enabled || !text) return;
        const timer = window.setTimeout(() => worker.current?.postMessage({ id, text }), 600);
        return () => window.clearTimeout(timer);
    }, [text, enabled]);
    if (!enabled) return null;
    return result?.text === text ? result.value : correctComposerText(text);
}
