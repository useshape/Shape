"use client";

import { useEffect, useState } from "react";
import { useSettings } from "@/lib/settings";
import { translateFixed } from "./translations";
import { translateStatus } from "./local-translate";

export function useTranslation() {
    const { language } = useSettings().appearance;
    return (text: string) => translateFixed(text, language);
}

export function useStatusTranslation(text: string): string {
    const { language, translateDynamicText } = useSettings().appearance;
    const fixed = translateFixed(text, language);
    const [result, setResult] = useState<{ text: string; language: string; value: string } | null>(null);
    useEffect(() => {
        if (!translateDynamicText || fixed !== text || language === "en") return;
        let cancelled = false;
        void translateStatus(text, language).then((value) => { if (!cancelled) setResult({ text, language, value }); });
        return () => { cancelled = true; };
    }, [text, language, translateDynamicText, fixed]);
    return translateDynamicText && result?.text === text && result.language === language ? result.value : fixed;
}
