"use client";

import { useEffect, useState, type CSSProperties, type ComponentType, type ReactNode, type ReactEventHandler } from "react";
import type { IconModule } from "thesvg";
import { cn } from "@/lib/utils";

export type IconGlyph = ComponentType<{
    className?: string;
    style?: CSSProperties;
    size?: number | string;
    "aria-hidden"?: boolean | "true" | "false";
}>;

/** Coolicons corner radius. Regular is the default line set. */
export type IconRadius = "regular" | "round";

type IconProps = {
    className?: string;
    style?: CSSProperties;
    size?: number | string;
    "data-activity"?: string;
    /** Coolicons radius. Defaults to regular. Pass `round` for the rounder set. */
    radius?: IconRadius;
} & (
    { icon: IconGlyph } | { brand: IconModule } | { src: string; onError?: ReactEventHandler<HTMLImageElement> } | { children: ReactNode }
);

let roundIcons: Record<string, IconGlyph> | null = null;
let roundIconsLoad: Promise<Record<string, IconGlyph>> | null = null;

function loadRoundIcons(): Promise<Record<string, IconGlyph>> {
    if (roundIcons) return Promise.resolve(roundIcons);
    if (!roundIconsLoad) {
        roundIconsLoad = import("@coolicons/react/line/round").then((mod) => {
            roundIcons = mod as unknown as Record<string, IconGlyph>;
            return roundIcons;
        });
    }
    return roundIconsLoad;
}

function cooliconName(icon: IconGlyph): string | null {
    const name = (icon as { displayName?: string }).displayName?.trim();
    return name || null;
}

function useCoolicon(icon: IconGlyph | undefined, radius: IconRadius): IconGlyph | undefined {
    const [roundIcon, setRoundIcon] = useState<IconGlyph | undefined>(() => {
        if (!icon || radius !== "round" || !roundIcons) return undefined;
        const name = cooliconName(icon);
        return name ? roundIcons[name] : undefined;
    });

    useEffect(() => {
        if (!icon || radius !== "round") {
            setRoundIcon(undefined);
            return;
        }
        const name = cooliconName(icon);
        if (!name) {
            setRoundIcon(undefined);
            return;
        }
        if (roundIcons?.[name]) {
            setRoundIcon(() => roundIcons![name]);
            return;
        }
        let live = true;
        void loadRoundIcons().then((icons) => {
            if (live && icons[name]) setRoundIcon(() => icons[name]);
        });
        return () => {
            live = false;
        };
    }, [icon, radius]);

    if (!icon) return undefined;
    return radius === "round" && roundIcon ? roundIcon : icon;
}

export function Icon({ className, style, size, radius = "regular", "data-activity": activity, ...artwork }: IconProps) {
    const dimension = typeof size === "number" ? `${size}px` : size;
    const sizing = dimension ? { ...style, "--shape-icon-size": dimension } as CSSProperties : style;
    const props = { className: cn("shape-ui-icon shrink-0", className), style: sizing, "aria-hidden": true as const, "data-activity": activity };
    const Glyph = useCoolicon("icon" in artwork ? artwork.icon : undefined, radius);

    if ("icon" in artwork && Glyph) return <Glyph {...props} size={dimension ?? "var(--icon-size)"} />;
    if ("src" in artwork) {
        // eslint-disable-next-line @next/next/no-img-element
        return <img {...props} src={artwork.src} alt="" decoding="async" draggable={false} onError={artwork.onError} />;
    }
    if ("brand" in artwork) {
        const { variants, svg } = artwork.brand;
        return <span {...props} dangerouslySetInnerHTML={{ __html: variants.dark || variants.default || svg }} />;
    }
    return <span {...props}>{"children" in artwork ? artwork.children : null}</span>;
}
