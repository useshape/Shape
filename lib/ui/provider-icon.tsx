"use client";

import React from "react";
import { Icon } from "@/components/ui/icon";
import type { IconModule } from "thesvg";
import anthropic from "thesvg/anthropic";
import openai from "thesvg/openai";
import gemini from "thesvg/gemini";
import grok from "thesvg/grok";
import deepseek from "thesvg/deepseek";
import qwen from "thesvg/qwen";
import minimax from "thesvg/minimax";
import moonshot from "thesvg/moonshot-ai";
import mistral from "thesvg/mistral-ai";
import meta from "thesvg/meta";
import cohere from "thesvg/cohere";
import zhipu from "thesvg/zhipu";
/** Application mark used wherever Auto is shown. */
export function ShapeAutoIcon({
    size = 16,
    className,
}: {
    size?: number;
    className?: string;
}) {
    return <Icon src="/logos/logo.svg" size={size} className={className} />;
}

type Provider =
    | "shape"
    | "anthropic"
    | "openai"
    | "google"
    | "x-ai"
    | "deepseek"
    | "z-ai"
    | "qwen"
    | "minimax"
    | "moonshotai"
    | "mistralai"
    | "meta"
    | "cohere";

const BRANDS: Record<Exclude<Provider, "shape">, IconModule> = {
    anthropic,
    openai,
    google: gemini,
    "x-ai": grok,
    deepseek,
    "z-ai": zhipu,
    qwen,
    minimax,
    moonshotai: moonshot,
    mistralai: mistral,
    meta,
    cohere,
};

function providerFromModelId(modelId: string): string {
    const id = modelId.trim().toLowerCase();
    if (id === "auto" || id === "openrouter/auto") return "shape";
    const prefix = id.split("/")[0] || "";
    if (prefix === "meta-llama") return "meta";
    if (prefix === "moonshot") return "moonshotai";
    if (prefix === "mistral") return "mistralai";
    if (prefix === "xai") return "x-ai";
    return prefix;
}

function BrandMark({ name, size }: { name: string; size: number }) {
    const known = BRANDS[name as Exclude<Provider, "shape">];
    if (known) return <Icon brand={known} size={size} />;
    const letter = (name.replace(/[^a-z0-9]/gi, "")[0] || "?").toUpperCase();
    return (
        <Icon
            size={size}
            className="items-center justify-center rounded-full bg-panel-hover text-[10px] font-medium leading-none text-text-secondary"
        >
            {letter}
        </Icon>
    );
}

export function providerIcon(modelId: string, size = 18): React.ReactNode {
    const provider = providerFromModelId(modelId);
    if (provider === "shape") return <ShapeAutoIcon size={size} />;
    return <BrandMark name={provider} size={size} />;
}

export function providerLabel(modelId: string): string {
    const provider = providerFromModelId(modelId);
    switch (provider) {
        case "anthropic": return "Anthropic";
        case "openai": return "OpenAI";
        case "google": return "Google";
        case "x-ai": return "xAI";
        case "deepseek": return "DeepSeek";
        case "z-ai": return "Z.ai";
        case "qwen": return "Qwen";
        case "minimax": return "MiniMax";
        case "moonshotai": return "Moonshot";
        case "mistralai": return "Mistral";
        case "meta": return "Meta";
        case "cohere": return "Cohere";
        case "shape": return "Shape";
        default: return provider.replace(/(^|-)([a-z])/g, (_, gap: string, letter: string) => `${gap}${letter.toUpperCase()}`);
    }
}
