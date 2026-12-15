import manifest from "./pierre-complete.json";

export function isDocumentLightTheme(): boolean {
    if (typeof document === "undefined") return false;
    return document.documentElement.getAttribute("data-theme") === "light";
}

function baseName(name: string) {
    return name.split(/[\\/]/).pop()?.toLowerCase() || name.toLowerCase();
}

/** Pierre Icons complete theme, dark colored SVGs in /file-icons. */
export function getFolderIconPath(_name: string, isOpen = false, _light = false): string {
    return isOpen ? manifest.folderOpen : manifest.folder;
}

export function getIconPath(name: string, _light = false): string {
    const base = baseName(name);
    const named = manifest.names[base as keyof typeof manifest.names];
    if (named) return named;
    let dot = base.indexOf(".");
    while (dot !== -1) {
        const ext = base.slice(dot + 1);
        const hit = manifest.extensions[ext as keyof typeof manifest.extensions];
        if (hit) return hit;
        dot = base.indexOf(".", dot + 1);
    }
    return manifest.file;
}
