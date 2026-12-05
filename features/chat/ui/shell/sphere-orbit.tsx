"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * Orbit layout. Radii are fixed pixels and do not follow the window size.
 * Rings share one speed. `direction` may flip; the clock does not.
 */
const ORBIT = {
    cardWidth: 44,
    cardHeight: 44,
    opacity: 0.5,
    speed: 0.06,
    /** Radius of the first ring, in pixels. */
    innerRadius: 420,
    /** Empty space between one ring and the next. */
    ringGap: 72,
    yaw: 26,
    pitch: 15,
    /** How much of the outer radius fades, from 0 to 1. Larger starts the fade further in. */
    fadeBend: 0.34,
    /** Fade curve. 1 is a straight ramp. Higher stays solid longer, then softens. */
    fadeSmooth: 1.8,
    rings: [
        { count: 10, direction: 1 },
        { count: 14, direction: -1 },
        { count: 18, direction: 1 },
        { count: 22, direction: -1 },
        { count: 26, direction: 1 },
        { count: 30, direction: -1 },
    ],
} as const;

const DEFAULT_QUERIES = [
    "minimal architecture interior",
    "soft daylight landscape",
    "editorial still life",
    "quiet concrete and glass",
    "abstract paper texture",
];

const STOP_WORDS = new Set([
    "the", "and", "for", "with", "that", "this", "from", "your", "what", "next",
    "just", "into", "about", "have", "will", "please", "make", "need", "want",
    "like", "some", "them", "they", "then", "than", "when", "where", "which",
    "while", "would", "could", "should", "there", "here", "over", "under", "also",
]);

function searchWords(text: string): string {
    const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    return words.filter((word) => !STOP_WORDS.has(word)).slice(0, 4).join(" ");
}

async function searchImages(query: string, page: number): Promise<string[]> {
    const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=30&page=${page}&mature=false`;
    const response = await fetch(url);
    if (!response.ok) return [];
    const data = await response.json() as { results?: { thumbnail?: string; url?: string }[] };
    return (data.results ?? [])
        .map((item) => item.thumbnail || item.url)
        .filter((item): item is string => Boolean(item));
}

type OrbitItem = { ring: number; index: number; kind: number };

const ITEMS: OrbitItem[] = ORBIT.rings.flatMap((ring, ringIndex) =>
    Array.from({ length: ring.count }, (_, index) => ({
        ring: ringIndex,
        index,
        kind: ringIndex * 13 + index * 5,
    })),
);

function PageCard({ kind, src }: { kind: number; src?: string }) {
    if (src) {
        return <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />;
    }
    const accent = ["#d4534a", "#3c6dff", "#2f7a52", "#c6a15a"][kind % 4];
    const lines = [
        [88, 64, 76, 42],
        [54, 90, 70, 48],
        [80, 80, 46, 62],
    ][kind % 3] ?? [80, 60, 70, 40];
    return (
        <div className="flex h-full w-full flex-col bg-[#f3f3f1] p-1.5">
            <div className="mb-1 flex items-center gap-1">
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: accent }} />
                <span className="h-1 flex-1 rounded-full bg-black/10" />
            </div>
            {kind % 3 === 1 ? (
                <div className="mb-1 h-4 rounded-[3px]" style={{ background: accent, opacity: 0.88 }} />
            ) : null}
            <div className="flex min-h-0 flex-1 flex-col justify-center gap-1">
                {lines.map((width, index) => (
                    <span key={index} className="h-1 rounded-full bg-black/15" style={{ width: `${width}%` }} />
                ))}
            </div>
        </div>
    );
}

/**
 * Page cards on separate circular paths around the empty state.
 * The paths sit on a sphere seen from the front: side cards yaw away a little, they never turn edge-on.
 */
export function SphereOrbit({
    holeRef,
    query = "",
    bleedTop = false,
    className,
}: {
    holeRef: RefObject<HTMLDivElement | null>;
    query?: string;
    /** Draw through the breadcrumb bar instead of stopping at its lower edge. */
    bleedTop?: boolean;
    className?: string;
}) {
    const anchorRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLElement | null>(null);
    const [panel, setPanel] = useState<HTMLElement | null>(null);
    const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
    const [photos, setPhotos] = useState<string[]>([]);
    const defaultQuery = useRef(DEFAULT_QUERIES[Math.floor(Math.random() * DEFAULT_QUERIES.length)] ?? DEFAULT_QUERIES[0]);
    const defaultPage = useRef(1 + Math.floor(Math.random() * 4));

    useEffect(() => {
        const words = searchWords(query);
        const search = words || defaultQuery.current;
        const page = words ? 1 : defaultPage.current;
        let cancel = false;
        const timer = window.setTimeout(() => {
            void searchImages(search, page).then((urls) => {
                if (!cancel && urls.length > 0) setPhotos(urls);
            }).catch(() => {});
        }, words ? 400 : 0);
        return () => {
            cancel = true;
            window.clearTimeout(timer);
        };
    }, [query]);

    useEffect(() => {
        if (!bleedTop) return;
        const found = anchorRef.current?.closest("[data-agent-panel]");
        if (!(found instanceof HTMLElement)) return;
        panelRef.current = found;
        setPanel(found);
    }, [bleedTop]);

    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        let clock = 0;
        let raf = 0;
        let last = performance.now();
        let running = true;

        const place = (dt: number) => {
            const hole = holeRef.current;
            const host = panelRef.current;
            const anchor = anchorRef.current;
            if (bleedTop && host && anchor?.parentElement) {
                const hostBox = host.getBoundingClientRect();
                const stageBox = anchor.parentElement.getBoundingClientRect();
                root.style.left = `${stageBox.left - hostBox.left}px`;
                root.style.width = `${stageBox.width}px`;
                root.style.top = "0px";
                root.style.height = `${stageBox.bottom - hostBox.top}px`;
            }
            const bounds = root.getBoundingClientRect();
            if (!hole || bounds.width < 8 || bounds.height < 8) return;
            const holeBox = hole.getBoundingClientRect();
            const cx = holeBox.left + holeBox.width / 2 - bounds.left;
            const cy = holeBox.top + holeBox.height / 2 - bounds.top;
            const radii = ORBIT.rings.map((_, index) => ORBIT.innerRadius + index * ORBIT.ringGap);
            const outer = radii[radii.length - 1] ?? ORBIT.innerRadius;
            root.style.perspectiveOrigin = `${cx}px ${cy}px`;
            const fadeBend = Math.min(0.95, Math.max(0, ORBIT.fadeBend));
            const fadeStart = outer * (1 - fadeBend);
            clock += ORBIT.speed * dt;

            for (let itemIndex = 0; itemIndex < ITEMS.length; itemIndex++) {
                const item = ITEMS[itemIndex];
                const node = cardRefs.current[itemIndex];
                const ring = item ? ORBIT.rings[item.ring] : undefined;
                const radius = item ? radii[item.ring] : undefined;
                if (!item || !node || !ring || radius === undefined) continue;
                const theta = ring.direction * clock + (item.index / ring.count) * Math.PI * 2;
                const x = cx + Math.cos(theta) * radius;
                const y = cy + Math.sin(theta) * radius;
                const yaw = Math.cos(theta) * ORBIT.yaw;
                const pitch = -Math.sin(theta) * ORBIT.pitch;
                let edge = 1;
                if (fadeBend > 0 && radius > fadeStart) {
                    const t = (radius - fadeStart) / Math.max(1, outer - fadeStart);
                    edge = (1 - t) ** ORBIT.fadeSmooth;
                }
                node.style.opacity = String(ORBIT.opacity * edge);
                node.style.zIndex = String(100 + item.ring);
                node.style.transform =
                    `translate(${(x - ORBIT.cardWidth / 2).toFixed(1)}px, ${(y - ORBIT.cardHeight / 2).toFixed(1)}px) ` +
                    `rotateX(${pitch.toFixed(2)}deg) rotateY(${yaw.toFixed(2)}deg)`;
            }
        };

        const frame = (now: number) => {
            if (!running) return;
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            place(reduce ? 0 : dt);
            if (!reduce) raf = window.requestAnimationFrame(frame);
        };

        raf = window.requestAnimationFrame(frame);
        const observer = new ResizeObserver(() => {
            if (reduce) place(0);
        });
        observer.observe(root);
        if (holeRef.current) observer.observe(holeRef.current);
        return () => {
            running = false;
            window.cancelAnimationFrame(raf);
            observer.disconnect();
        };
    }, [bleedTop, holeRef, panel]);

    const layer = (
        <div
            ref={rootRef}
            className={cn("pointer-events-none", bleedTop && panel ? "absolute z-0" : className)}
            style={{ perspective: "980px" }}
            aria-hidden
        >
            {ITEMS.map((item, index) => (
                <div
                    key={`${item.ring}-${item.index}`}
                    ref={(node) => {
                        cardRefs.current[index] = node;
                    }}
                    className="absolute top-0 left-0 overflow-hidden rounded-none will-change-transform"
                    style={{ width: ORBIT.cardWidth, height: ORBIT.cardHeight, opacity: 0 }}
                >
                    <PageCard kind={item.kind} src={photos.length > 0 ? photos[item.kind % photos.length] : undefined} />
                </div>
            ))}
        </div>
    );

    if (bleedTop && panel) {
        return (
            <>
                <div ref={anchorRef} className="pointer-events-none absolute inset-0" />
                {createPortal(layer, panel)}
            </>
        );
    }

    return (
        <div ref={anchorRef} className="contents">
            {layer}
        </div>
    );
}
