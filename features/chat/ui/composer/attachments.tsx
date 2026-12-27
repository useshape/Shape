"use client";

import { Camera, Code, CloseSmall, File, Terminal } from "@coolicons/react";

import React from "react";
import { type IconGlyph, Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { LightboxOrigin, MediaLightbox, useLightboxHandle } from "../blocks/lightbox";
import { fileExtension, isAudioFile, isImageFile, zipAttachError } from "./files";

export type AttachmentKind = "image" | "audio" | "file" | "terminal" | "code";

export type ComposerAttachment = {
    id: string;
    file: File;
    name: string;
    kind: AttachmentKind;
    status: "processing" | "ready" | "error";
    /** Prepared data URL for vision (compressed). */
    dataUrl?: string;
    mediaId?: string;
    mimeType: string;
    size: number;
    error?: string;
    /** Normalized 0–1 bar heights for an audio waveform. */
    peaks?: number[];
};

function getFileExtension(name: string): string {
    return fileExtension(name);
}

export function attachmentKind(file: File): AttachmentKind {
    if (file.type === "text/x-shape-terminal") return "terminal";
    if (file.type === "text/x-shape-code") return "code";
    if (isImageFile(file)) return "image";
    if (isAudioFile(file)) return "audio";
    return "file";
}

function newId() {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Downscale large images so vision tokens stay cheap. */
async function compressImageFile(file: File): Promise<{ dataUrl: string; mimeType: string }> {
    const ext = getFileExtension(file.name);
    // Keep animated / vector as-is (or read raw).
    if (ext === "gif" || ext === "svg" || file.type === "image/gif" || file.type === "image/svg+xml") {
        const dataUrl = await readAsDataUrl(file);
        return { dataUrl, mimeType: file.type || "image/gif" };
    }

    const bitmap = await createImageBitmap(file);
    const maxEdge = 1280;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        bitmap.close();
        const dataUrl = await readAsDataUrl(file);
        return { dataUrl, mimeType: file.type || "image/jpeg" };
    }
    try {
        ctx.drawImage(bitmap, 0, 0, w, h);
    } finally {
        bitmap.close();
    }

    const preferPng = file.type === "image/png" || ext === "png" || ext === "webp";
    const mimeType = preferPng ? "image/png" : "image/jpeg";
    const dataUrl = canvas.toDataURL(mimeType, preferPng ? undefined : 0.82);
    return { dataUrl, mimeType };
}

export function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

export function createPendingAttachment(file: File, peaks?: number[]): ComposerAttachment {
    return {
        id: newId(),
        file,
        name: file.name,
        kind: attachmentKind(file),
        status: "processing",
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        peaks,
    };
}

export function formatAttachmentSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function Waveform({
    peaks,
    className,
}: {
    peaks: number[];
    className?: string;
}) {
    const bars = peaks.length ? peaks : [0.35, 0.6, 0.4, 0.8, 0.5, 0.7, 0.45, 0.3, 0.55];
    return (
        <span className={cn("flex h-6 items-center gap-0.5", className)} aria-hidden>
            {bars.map((peak, index) => (
                <span
                    key={index}
                    className="w-0.5 rounded-full bg-text-secondary"
                    style={{ height: `${Math.max(15, Math.round(peak * 100))}%` }}
                />
            ))}
        </span>
    );
}

export async function processAttachment(att: ComposerAttachment): Promise<ComposerAttachment> {
        try {
        const zipError = zipAttachError(att.file);
        if (zipError) {
            return { ...att, status: "error", error: zipError };
        }
        let result: ComposerAttachment;
        if (att.kind === "image") {
            const { dataUrl, mimeType } = await compressImageFile(att.file);
            let standardized = dataUrl;
            if (dataUrl.startsWith("data:image/jpg;base64,")) {
                standardized = dataUrl.replace("data:image/jpg;base64,", "data:image/jpeg;base64,");
            }
            result = {
                ...att,
                status: "ready",
                dataUrl: standardized,
                mimeType,
            };
        } else {
            result = { ...att, status: "ready" };
        }
        return result;
    } catch (err) {
        return {
            ...att,
            status: "error",
            error: err instanceof Error ? err.message : "Failed to process file",
        };
    }
}

function useObjectUrl(file: File | null, dataUrl?: string): string | null {
    const [url, setUrl] = React.useState<string | null>(dataUrl ?? null);

    React.useEffect(() => {
        if (dataUrl) {
            setUrl(dataUrl);
            return;
        }
        if (!file) {
            setUrl(null);
            return;
        }
        const next = URL.createObjectURL(file);
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [file, dataUrl]);

    return url;
}

const KIND_ICON: Record<AttachmentKind, IconGlyph> = {
    image: Camera,
    audio: File,
    terminal: Terminal,
    code: Code,
    file: File,
};

function KindIcon({ kind }: { kind: AttachmentKind; name: string }) {
    return <Icon icon={KIND_ICON[kind]} className="text-text-muted" />;
}

function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
    return (
        <Tooltip content={`Remove ${name}`} side="top">
            <button
                type="button"
                aria-label={`Remove ${name}`}
                onClick={onRemove}
                className="absolute -right-1.5 -top-1.5 z-10 flex size-9 items-center justify-center rounded-full bg-surface-4 border border-border-subtle text-text-secondary opacity-0 shadow-sm hover:text-text-primary group-hover:opacity-100"
            >
                <Icon icon={CloseSmall} className="size-7" />
            </button>
        </Tooltip>
    );
}

const TILE =
    "relative flex size-24 shrink-0 flex-col overflow-hidden squircle-2xl bg-white/5 text-text-primary";

/** Composer tile: square preview, filename along the bottom. */
export function ComposerFileTile({
    kind,
    name,
    src,
    busy,
    failed,
    lightbox,
    itemId,
    onOpen,
}: {
    kind: AttachmentKind;
    name: string;
    src?: string | null;
    size?: number;
    peaks?: number[];
    busy?: boolean;
    failed?: boolean;
    lightbox?: ReturnType<typeof useLightboxHandle>;
    itemId?: string;
    onOpen?: () => void;
}) {
    if (!busy && !failed && kind === "image" && src) {
        const preview = (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="" className="size-24 squircle-2xl object-cover" />
        );
        if (lightbox && itemId) {
            return (
                <LightboxOrigin
                    handle={lightbox}
                    itemId={itemId}
                    onClick={onOpen}
                    className="block size-24 cursor-zoom-in overflow-hidden squircle-2xl p-0"
                >
                    {(imageRef) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                            ref={imageRef}
                            src={src}
                            alt=""
                            className="size-24 squircle-2xl object-cover"
                        />
                    )}
                </LightboxOrigin>
            );
        }
        return (
            <span className="block size-24 overflow-hidden rounded-2xl" aria-label={name}>
                {preview}
            </span>
        );
    }
    return (
        <div className={cn(TILE, failed && "text-error")} title={name}>
            <div className={cn(
                "flex min-h-0 flex-1 px-2",
                busy ? "items-center justify-center" : "items-end justify-start pb-1",
            )}>
                {busy ? (
                    <span className="size-5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                ) : (
                    <KindIcon kind={kind} name={name} />
                )}
            </div>
            <span className="truncate px-2 pb-2 text-xs text-text-secondary">
                {failed ? "Failed" : name}
            </span>
        </div>
    );
}

/** Sent-message chip: filename only. */
export function MessageAttachmentPill({ name }: { kind?: AttachmentKind; name: string }) {
    return (
        <span
            className="inline-flex h-7 max-w-52 items-center rounded-full bg-surface-1 px-2.5 text-xs text-text-primary"
            title={name}
        >
            <span className="min-w-0 truncate">{name}</span>
        </span>
    );
}

function AttachmentPill({
    attachment,
    onRemove,
    lightbox,
    onOpen,
}: {
    attachment: ComposerAttachment;
    onRemove: () => void;
    lightbox: ReturnType<typeof useLightboxHandle>;
    onOpen: () => void;
}) {
    const preview = useObjectUrl(
        attachment.kind === "image" ? attachment.file : null,
        attachment.dataUrl,
    );
    const busy = attachment.status === "processing";
    const failed = attachment.status === "error";
    return (
        <div className="group relative shrink-0 pb-4">
            <ComposerFileTile
                kind={attachment.kind}
                name={attachment.name}
                src={preview}
                size={attachment.size}
                peaks={attachment.peaks}
                busy={busy}
                failed={failed}
                lightbox={lightbox}
                itemId={preview ?? attachment.id}
                onOpen={onOpen}
            />
            <RemoveButton name={attachment.name} onRemove={onRemove} />
        </div>
    );
}

export function ComposerAttachments({
    attachments,
    onRemove,
}: {
    attachments: ComposerAttachment[];
    onRemove: (id: string) => void;
}) {
    const lightbox = useLightboxHandle();
    const [open, setOpen] = React.useState(false);
    const images = attachments.flatMap((att) => {
        if (att.kind !== "image" || att.status !== "ready") return [];
        const src = att.dataUrl;
        return src ? [{ src, title: att.name }] : [];
    });

    if (attachments.length === 0) return null;

    return (
        <>
            <div className="flex flex-wrap gap-2 overflow-visible px-3 pt-3">
                {attachments.map((att) => (
                    <AttachmentPill
                        key={att.id}
                        attachment={att}
                        onRemove={() => onRemove(att.id)}
                        lightbox={lightbox}
                        onOpen={() => setOpen(true)}
                    />
                ))}
            </div>
            {images.length > 0 ? (
                <MediaLightbox
                    handle={lightbox}
                    open={open}
                    onOpen={() => setOpen(true)}
                    onClose={() => setOpen(false)}
                    images={images}
                />
            ) : null}
        </>
    );
}
