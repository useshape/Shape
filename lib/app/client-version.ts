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

/** Version sent on compat checks and API requests. Tauri wins when it returns a real semver. */
export async function resolveShapeClientVersion(): Promise<string> {
    try {
        const { getVersion } = await import("@tauri-apps/api/app");
        return clientVersionForCompat(await getVersion());
    } catch {
        return SHAPE_PACKAGE_VERSION;
    }
}