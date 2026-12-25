/** Which files the composer can attach. One list for the picker and the drop filter. */

const IMAGE_EXTENSIONS = new Set([
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tiff", "tif", "avif", "heic", "heif",
]);

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "wma"]);

const CODE_EXTENSIONS = new Set([
    "ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "cpp", "h", "hpp",
    "css", "scss", "less", "html", "xml", "svg", "json", "toml", "yaml", "yml",
    "md", "mdx", "sh", "bat", "ps1", "rb", "php", "swift", "kt", "kts", "dart",
    "lua", "r", "sql", "graphql", "gql", "proto", "dockerfile", "makefile",
    "gitignore", "env", "ini", "cfg", "conf", "txt", "log", "csv", "lock",
]);

const ASSET_EXTENSIONS = new Set([
    "ttf", "otf", "woff", "woff2", "eot",
    "ico", "icns",
    "pdf",
]);

const VIDEO_EXTENSIONS = new Set([
    "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg",
]);

const ARCHIVE_EXTENSIONS = new Set(["zip"]);

/** Compressed zip attach cap. Larger archives lag the composer and the agent. */
export const MAX_ZIP_ATTACH_BYTES = 20 * 1024 * 1024;

export function fileExtension(name: string): string {
    const parts = name.split(".");
    return parts.length > 1 ? parts.pop()!.toLowerCase() : "";
}

export function isImageFile(file: File): boolean {
    if (file.type.startsWith("image/")) return true;
    return IMAGE_EXTENSIONS.has(fileExtension(file.name));
}

export function isAudioFile(file: File): boolean {
    if (file.type.startsWith("audio/")) return true;
    return AUDIO_EXTENSIONS.has(fileExtension(file.name));
}

function baseName(name: string): string {
    const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
    return (slash >= 0 ? name.slice(slash + 1) : name).toLowerCase();
}

function isCodeFile(file: File): boolean {
    const ext = fileExtension(file.name);
    if (ext && CODE_EXTENSIONS.has(ext)) return true;
    // Dockerfile and Makefile are listed by name. They have no extension.
    return CODE_EXTENSIONS.has(baseName(file.name));
}

function isAssetFile(file: File): boolean {
    return ASSET_EXTENSIONS.has(fileExtension(file.name));
}

function isVideoFile(file: File): boolean {
    if (file.type.startsWith("video/")) return true;
    return VIDEO_EXTENSIONS.has(fileExtension(file.name));
}

export function isZipFile(file: File): boolean {
    if (file.type === "application/zip" || file.type === "application/x-zip-compressed") return true;
    return ARCHIVE_EXTENSIONS.has(fileExtension(file.name));
}

export function zipAttachError(file: File): string | null {
    if (!isZipFile(file)) return null;
    if (file.size > MAX_ZIP_ATTACH_BYTES) {
        return "This zip is too large to attach (20 MB max).";
    }
    return null;
}

export function isAllowedComposerFile(file: File): boolean {
    if (isVideoFile(file)) return false;
    return isImageFile(file) || isCodeFile(file) || isAudioFile(file) || isAssetFile(file) || isZipFile(file);
}

/** `accept` for the hidden file input. Videos stay off this list. */
export function composerAcceptAttribute(): string {
    const extensions = new Set([
        ...IMAGE_EXTENSIONS,
        ...CODE_EXTENSIONS,
        ...ASSET_EXTENSIONS,
        ...AUDIO_EXTENSIONS,
        ...ARCHIVE_EXTENSIONS,
    ]);
    return [...extensions].map((ext) => `.${ext}`).join(",");
}
