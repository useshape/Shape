"use client";

import type { CSSProperties, ComponentType } from "react";
import { cn } from "@/lib/utils";

export type IconGlyph = ComponentType<{
    className?: string;
    style?: CSSProperties;
    size?: number | string;
    "aria-hidden"?: boolean | "true" | "false";
}>;

/** Coolicon glyph. Size follows `--icon-size`. */
export function Icon({
    icon: Glyph,
    className,
    style,
}: {
    icon: IconGlyph;
    className?: string;
    style?: CSSProperties;
}) {
    return (
        <Glyph
            className={cn("shrink-0", className)}
            size="var(--icon-size)"
            style={style}
            aria-hidden
        />
    );
}
