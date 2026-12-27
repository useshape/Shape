"use client";

import type { CSSProperties, ComponentType, ReactNode, ReactEventHandler } from "react";
import type { IconModule } from "thesvg";
import { cn } from "@/lib/utils";

export type IconGlyph = ComponentType<{
    className?: string;
    style?: CSSProperties;
    size?: number | string;
    "aria-hidden"?: boolean | "true" | "false";
}>;

type IconProps = {
    className?: string;
    style?: CSSProperties;
    size?: number | string;
    "data-activity"?: string;
} & (
    { icon: IconGlyph } | { brand: IconModule } | { src: string; onError?: ReactEventHandler<HTMLImageElement> } | { children: ReactNode }
);

export function Icon({ className, style, size, "data-activity": activity, ...artwork }: IconProps) {
    const dimension = typeof size === "number" ? `${size}px` : size;
    const sizing = dimension ? { ...style, "--shape-icon-size": dimension } as CSSProperties : style;
    const props = { className: cn("shape-ui-icon shrink-0", className), style: sizing, "aria-hidden": true as const, "data-activity": activity };

    if ("icon" in artwork) return <artwork.icon {...props} size={dimension ?? "var(--icon-size)"} />;
    if ("src" in artwork) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img {...props} src={artwork.src} alt="" decoding="async" draggable={false} onError={artwork.onError} />;
    }
    if ("brand" in artwork) {
        const { variants, svg } = artwork.brand;
        return <span {...props} dangerouslySetInnerHTML={{ __html: variants.dark || variants.default || svg }} />;
    }
    return <span {...props}>{artwork.children}</span>;
}
