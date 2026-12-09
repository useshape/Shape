/** How a user-supplied link should be opened. One classifier for chat, git, and the editor. */

export type HrefKind = "web" | "mail" | "tel" | "anchor" | "file" | "blocked";

export function classifyHref(href: string): HrefKind {
    const raw = href.trim();
    if (!raw) return "blocked";
    if (raw.startsWith("#")) return "anchor";
    if (raw.startsWith("//")) return "web";

    const scheme = raw.match(/^([a-z][a-z0-9+.-]*):/i);
    // A single letter is a Windows drive (`C:\src`), not a URI scheme.
    if (scheme && scheme[1] && scheme[1].length > 1) {
        const name = scheme[1].toLowerCase();
        if (name === "http" || name === "https") {
            return /^https?:\/\//i.test(raw) ? "web" : "blocked";
        }
        if (name === "mailto") return "mail";
        if (name === "tel") return "tel";
        return "blocked";
    }
    return "file";
}

export function isExternalHref(href: string): boolean {
    const kind = classifyHref(href);
    return kind === "web" || kind === "mail" || kind === "tel";
}

/** Protocol-relative links need a scheme before the OS opener will take them. */
export function hrefForExternalOpen(href: string): string {
    const raw = href.trim();
    return raw.startsWith("//") ? `https:${raw}` : raw;
}
