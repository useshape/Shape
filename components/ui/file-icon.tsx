"use client";

import { cn } from "@/lib/utils";
import { getFolderIconPath, getIconPath } from "@/lib/ui/icons/files";

export function FileIcon({
    name,
    isDir = false,
    isOpen = false,
    className,
}: {
    name: string;
    isDir?: boolean;
    isOpen?: boolean;
    className?: string;
}) {
    const src = isDir ? getFolderIconPath(name, isOpen) : getIconPath(name);
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            src={src}
            alt=""
            width={16}
            height={16}
            loading="eager"
            decoding="async"
            className={cn("size-4 shrink-0", className)}
        />
    );
}
