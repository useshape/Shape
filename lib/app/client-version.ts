import packageJson from "../../package.json";

/** Baked at build time from package.json — matches tauri.conf / Cargo.toml in release builds. */
export const SHAPE_PACKAGE_VERSION: string = packageJson.version;

const PLACEHOLDER_VERSIONS = new Set([
    "",
    "0.0.0",
    "0.0.1",
    "0.0.0-dev",
    "0.1.0",
]);

/** Tauri sometimes reports a placeholder. Compat must not send that as the app version. */
export function clientVersionForCompat(reported: string | null | undefined): string {
    const trimmed = reported?.trim() ?? "";
    if (trimmed && !PLACEHOLDER_VERSIONS.has(trimmed)) return trimmed;
    return SHAPE_PACKAGE_VERSION;
}

export const COMPAT_CHECK_TIMEOUT_MS = 4_000;

/** Compat must give up. A stuck website request used to keep the home page from going idle. */
export function compatCheckInit(
    version: string,
    channel: string,
    timeoutMs = COMPAT_CHECK_TIMEOUT_MS,
): RequestInit {
    return {
        headers: {
            "X-Shape-Client-Version": version,
            "X-Shape-Update-Channel": channel,
        },
        signal: AbortSignal.timeout(timeoutMs),
    };
}

/** Version sent on compat checks and API requests. Tauri wins when it returns a real semver. */
export async function resolveShapeClientVersion(): Promise<string> {
    try {
        const { getVersion } = await import("@tauri-apps/api/app");
        return clientVersionForCompat(await getVersion());
    } catch {
        return SHAPE_PACKAGE_VERSION;
    }
}