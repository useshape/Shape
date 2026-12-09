"use client";

import { Add20Regular } from "@fluentui/react-icons/headless/svg/add";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { Subtract20Regular } from "@fluentui/react-icons/headless/svg/subtract";
import * as Lightbox from "@ramka/react/lightbox";
import React from "react";
import { Icon } from "@/components/ui/icon";
import { WINDOWS_CONTROLS_WIDTH, useChromeKind } from "@/lib/ui/chrome-platform";
import { mediaSrc } from "@/lib/ui/media-src";
import { cn } from "@/lib/utils";
import type { DesignPreviewItem } from "./gallery";

export function useLightboxHandle() {
    const handle = React.useRef<ReturnType<typeof Lightbox.createHandle> | null>(null);
    if (!handle.current) handle.current = Lightbox.createHandle();
    return handle.current;
}

/** The picture the viewer grows out of. Same handle as `MediaLightbox`. */
export function LightboxOrigin({
    handle,
    itemId,
    className,
    style,
    children,
    onClick,
}: {
    handle: ReturnType<typeof Lightbox.createHandle>;
    itemId: string;
    className?: string;
    style?: React.CSSProperties;
    children: (imageRef: (node: HTMLImageElement | null) => void) => React.ReactNode;
    onClick?: () => void;
}) {
    return (
        <Lightbox.Trigger handle={handle} itemId={itemId} className={className} style={style} onClick={onClick}>
            {({ imageRef }) => children(imageRef)}
        </Lightbox.Trigger>
    );
}

function isHtml(item: { path: string; kind?: string }): boolean {
    if (item.kind === "html") return true;
    if (item.kind === "png") return false;
    return /\.html?$/i.test(item.path);
}

type Slide = { id: string; src: string; title: string; html: boolean };

/** Glass pill from the Ramka default preset. The app is dark, so the dark recipe is the resting style. */
const controlClass = cn(
    "inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full",
    "border border-white/25 bg-neutral-900/45 text-white",
    "shadow-[0_0_0_0.5px_#000,0_0.5px_1px_rgb(0_0_0/0.45),inset_0_0.5px_0_rgb(255_255_255/0.14)]",
    "backdrop-blur-[40px] backdrop-saturate-150",
    "outline-none hover:bg-white/10 active:scale-[0.96]",
    "disabled:pointer-events-none disabled:opacity-30",
    "[&_svg]:size-4",
);

function FitImage({ src, alt }: { src: string; alt: string }) {
    const [dims, setDims] = React.useState<{ width: number; height: number } | null>(null);
    return (
        <Lightbox.Media
            width={dims?.width}
            height={dims?.height}
            className={cn(
                "overflow-hidden rounded-lg",
                "after:pointer-events-none after:absolute after:inset-0 after:z-10 after:rounded-[inherit]",
                "after:shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.12)]",
            )}
        >
            <img
                src={src}
                alt={alt}
                width={dims?.width}
                height={dims?.height}
                draggable={false}
                className="object-contain select-none"
                onLoad={(event) => {
                    const img = event.currentTarget;
                    if (img.naturalWidth > 0) {
                        setDims({ width: img.naturalWidth, height: img.naturalHeight });
                    }
                }}
            />
        </Lightbox.Media>
    );
}

/**
 * Photo viewer styled like the Ramka default preset. The published package is
 * headless; the site examples are this chrome on top of it.
 */
export function MediaLightbox({
    open,
    onClose,
    src,
    title,
    kind = "image",
    designs,
    images,
    initialIndex = 0,
    handle,
    onOpen,
}: {
    open: boolean;
    onClose: () => void;
    onOpen?: () => void;
    src?: string;
    title?: string;
    kind?: "image" | "html";
    designs?: DesignPreviewItem[];
    images?: { src: string; title?: string }[];
    initialIndex?: number;
    handle?: ReturnType<typeof Lightbox.createHandle>;
}) {
    const [index, setIndex] = React.useState(initialIndex);
    const slides = React.useMemo<Slide[]>(() => {
        if (designs?.length) {
            return designs.map((design) => ({
                id: design.id,
                src: mediaSrc(design.path),
                title: design.name || "Preview",
                html: isHtml(design),
            }));
        }
        if (images?.length) {
            return images.map((image, i) => ({
                id: image.src || `photo-${i}`,
                src: mediaSrc(image.src),
                title: image.title || "Photo",
                html: false,
            }));
        }
        if (!src) return [];
        return [{
            id: src,
            src: mediaSrc(src),
            title: title || "Preview",
            html: kind === "html",
        }];
    }, [designs, images, src, title, kind]);

    React.useEffect(() => {
        if (open) setIndex(initialIndex);
    }, [open, initialIndex, slides.length]);

    const chrome = useChromeKind();
    const controlsRight = chrome === "windows" ? WINDOWS_CONTROLS_WIDTH + 8 : 12;
    if (slides.length === 0) return null;
    const current = slides[Math.min(index, slides.length - 1)] ?? slides[0];
    const solo = slides.length <= 1;

    return (
        <Lightbox.Root
            handle={handle}
            open={open}
            onOpenChange={(next) => {
                if (next) onOpen?.();
                else onClose();
            }}
            defaultValue={current.id}
            value={handle ? undefined : current.id}
            itemIds={slides.map((slide) => slide.id)}
            onValueChange={(id) => {
                const next = slides.findIndex((slide) => slide.id === id);
                if (next >= 0) setIndex(next);
            }}
            scrollTriggerIntoView={{ type: "onClose", behavior: "instant" }}
        >
            <Lightbox.Portal className="z-[9000] [--lb-ease-out-expo:cubic-bezier(0.16,1,0.3,1)]">
                <Lightbox.Backdrop
                    className={cn(
                        "fixed inset-0 bg-black opacity-0 transition-opacity",
                        "duration-[var(--lightbox-vt-duration,360ms)] ease-(--lb-ease-out-expo)",
                        "data-open:opacity-100",
                    )}
                />
                <Lightbox.Content
                    aria-label={current.title}
                    className={cn(
                        "group/lb fixed inset-0 z-[1] flex flex-col overscroll-contain opacity-0 outline-none",
                        "transition-opacity duration-[var(--lightbox-vt-duration,360ms)] ease-(--lb-ease-out-expo)",
                        "data-open:opacity-100",
                        "[--lb-inset-top:calc(4.5rem_+_env(safe-area-inset-top,0px))]",
                        solo
                            ? "[--lb-inset-bottom:calc(4.5rem_+_env(safe-area-inset-bottom,0px))]"
                            : "[--lb-inset-bottom:calc(8.625rem_+_env(safe-area-inset-bottom,0px))]",
                        "[--lb-inset-inline:3rem]",
                    )}
                >
                    <div
                        className="absolute top-[calc(0.75rem_+_env(safe-area-inset-top,0px))] z-[3] flex gap-2"
                        style={{ right: controlsRight }}
                    >
                        <div className="inline-flex items-stretch overflow-hidden rounded-full border border-white/25 bg-neutral-900/45 backdrop-blur-[40px]">
                            <Lightbox.ZoomOut aria-label="Zoom out" className={cn(controlClass, "rounded-none border-0 bg-transparent shadow-none")}>
                                <Icon icon={Subtract20Regular} />
                            </Lightbox.ZoomOut>
                            <Lightbox.ZoomIn aria-label="Zoom in" className={cn(controlClass, "rounded-none border-0 bg-transparent shadow-none")}>
                                <Icon icon={Add20Regular} />
                            </Lightbox.ZoomIn>
                        </div>
                        <Lightbox.Close aria-label="Close" className={controlClass}>
                            <Icon icon={Dismiss20Regular} />
                        </Lightbox.Close>
                    </div>

                    <Lightbox.Slides
                        aria-label="Photos"
                        aria-roledescription="carousel"
                        preload={2}
                        className="min-h-0 flex-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                        {slides.map((slide, slideIndex) => (
                            <Lightbox.Slide
                                key={slide.id}
                                className="h-full min-w-full flex-[0_0_100%] px-(--lb-inset-inline) pt-(--lb-inset-top) pb-(--lb-inset-bottom)"
                            >
                                <Lightbox.Item
                                    itemId={slide.id}
                                    index={slideIndex}
                                    caption={slide.title}
                                    aria-roledescription="slide"
                                    aria-label={`${slideIndex + 1} of ${slides.length}`}
                                >
                                    <Lightbox.Zoom maxZoom={6}>
                                        {slide.html ? (
                                            <Lightbox.Media width={1200} height={800} className="overflow-hidden rounded-lg bg-white">
                                                <iframe
                                                    title={slide.title}
                                                    src={slide.src}
                                                    className="h-full w-full border-0"
                                                    sandbox="allow-scripts"
                                                />
                                            </Lightbox.Media>
                                        ) : (
                                            <FitImage src={slide.src} alt={slide.title} />
                                        )}
                                    </Lightbox.Zoom>
                                </Lightbox.Item>
                            </Lightbox.Slide>
                        ))}
                        {solo ? null : (
                            <div className="pointer-events-none sticky inset-x-0 z-[2] order-first flex w-[100cqw] flex-none self-end px-3 pb-[calc(1rem_+_env(safe-area-inset-bottom,0px))] me-[calc(-100cqw)]">
                                <Lightbox.ThumbnailStrip className="pointer-events-auto w-full py-1 [--lb-thumb-size:4.5rem]">
                                    <Lightbox.ThumbnailStripTrack aria-label="Photo thumbnails" className="flex w-max items-center gap-2.5">
                                        {slides.map((slide, slideIndex) => (
                                            <Lightbox.Thumbnail
                                                key={slide.id}
                                                index={slideIndex}
                                                className="relative block size-(--lb-thumb-size) shrink-0 cursor-pointer overflow-hidden rounded-lg"
                                            >
                                                {slide.html ? (
                                                    <span className="flex size-full items-center justify-center bg-neutral-800 text-xs text-white">HTML</span>
                                                ) : (
                                                    <img src={slide.src} alt="" draggable={false} className="size-full object-cover" />
                                                )}
                                            </Lightbox.Thumbnail>
                                        ))}
                                    </Lightbox.ThumbnailStripTrack>
                                </Lightbox.ThumbnailStrip>
                            </div>
                        )}
                    </Lightbox.Slides>

                    <div
                        className={cn(
                            "pointer-events-none absolute inset-x-0 bottom-0 z-[1] flex flex-col items-center px-3",
                            solo
                                ? "min-h-(--lb-inset-bottom) justify-center"
                                : "pb-[calc(6.875rem_+_env(safe-area-inset-bottom,0px))]",
                        )}
                    >
                        <Lightbox.Caption className="pointer-events-auto block max-w-full truncate text-[0.8125rem] leading-tight font-medium text-neutral-50" />
                        {solo ? null : (
                            <Lightbox.Counter className="text-[0.6875rem] text-neutral-400 tabular-nums">
                                {({ current, total }) => `${current} of ${total}`}
                            </Lightbox.Counter>
                        )}
                    </div>
                </Lightbox.Content>
            </Lightbox.Portal>
        </Lightbox.Root>
    );
}
