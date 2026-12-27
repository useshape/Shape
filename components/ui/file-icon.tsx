"use client";

import { Icon } from "@/components/ui/icon";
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
    return <Icon src={src} size={16} className={className} />;
}
