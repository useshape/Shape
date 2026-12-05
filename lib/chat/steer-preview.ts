"use client";

import { shapeApiFetch } from "@/lib/cloud/api";
import { getShapeAccessToken } from "@/lib/cloud/store";
import type { PredictorPacks } from "@/lib/chat/estimate-tokens";

type SteerBody = {
    source?: string;
    plugins?: boolean;
    browse?: boolean;
    media?: boolean;
    explore?: boolean;
    git_write?: boolean;
};

const cache = new Map<string, PredictorPacks>();

/** Ask Classify-1 which extra packs this draft needs. Untrusted replies add nothing. */
export async function loadSteerExtras(message: string, mode = "agent"): Promise<PredictorPacks | null> {
    const text = message.trim().slice(0, 8000);
    if (!text) return null;
    const key = `${mode}\n${text}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const token = getShapeAccessToken();
    if (!token) return null;
    try {
        const body = await shapeApiFetch<SteerBody>("/agent/steer", {
            method: "POST",
            token,
            body: JSON.stringify({ message: text, mode }),
        });
        if (body.source !== "jev" && body.source !== "plugins") return null;
        const packs: PredictorPacks = {
            plugins: body.plugins === true,
            browse: body.browse === true,
            media: body.media === true,
            explore: body.explore === true,
            gitWrite: body.git_write === true,
        };
        if (cache.size > 24) cache.clear();
        cache.set(key, packs);
        return packs;
    } catch {
        return null;
    }
}
