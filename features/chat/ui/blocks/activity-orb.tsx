"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { DistortionWave } from "distortion-waves";
import { ThinkingOrb, type OrbState } from "thinking-orbs";
import { isDocumentLightTheme } from "@/lib/ui/icons/files";

export function orbState(label?: string | null, browsing?: string | null): OrbState {
    if (browsing) return "searching";
    const text = (label || "").toLowerCase();
    if (/search|grep|find|browse|web|look|read/.test(text)) return "searching";
    if (/\b(image|picture|photo|svg)\b/.test(text)) return "shaping";
    if (/\baudio\b/.test(text)) return "composing";
    if (/think|plan|listen|voice|wait/.test(text)) return "listening";
    return "solving";
}

export function ActivityOrb({
    label,
    browsing,
    className,
}: {
    label?: string | null;
    browsing?: string | null;
    className?: string;
}) {
    const [light, setLight] = useState(false);
    useEffect(() => {
        const sync = () => setLight(isDocumentLightTheme());
        sync();
        const observer = new MutationObserver(sync);
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "data-theme", "style"],
        });
        return () => observer.disconnect();
    }, []);

    return (
        <span className={className} aria-hidden>
            <ThinkingOrb state={orbState(label, browsing)} size={20} theme={light ? "light" : "dark"} />
        </span>
    );
}

/** Plays the wave once when `token` becomes a non-empty value. An empty token shows the content as it is. */
export function WaveIn({
    token,
    children,
    className,
}: {
    token: string;
    children: ReactNode;
    className?: string;
}) {
    const [revealed, setRevealed] = useState(false);
    const played = useRef("");
    useEffect(() => {
        if (!token || played.current === token) return;
        played.current = token;
        setRevealed(false);
        const id = requestAnimationFrame(() => setRevealed(true));
        return () => cancelAnimationFrame(id);
    }, [token]);

    if (!token) return <div className={className}>{children}</div>;
    return (
        <DistortionWave type="center" revealed={revealed} revealedContent={children} className={className}>
            {children}
        </DistortionWave>
    );
}
