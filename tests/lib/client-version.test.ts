import { describe, expect, it } from "vitest";
import {
    SHAPE_PACKAGE_VERSION,
    clientVersionForCompat,
    resolveShapeClientVersion,
} from "@/lib/app/client-version";

describe("client version sent to compat", () => {
    it("uses the package version instead of a placeholder", () => {
        expect(SHAPE_PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
        expect(clientVersionForCompat("0.0.1")).toBe(SHAPE_PACKAGE_VERSION);
        expect(clientVersionForCompat("0.0.0-dev")).toBe(SHAPE_PACKAGE_VERSION);
        expect(clientVersionForCompat("0.1.0")).toBe(SHAPE_PACKAGE_VERSION);
        expect(clientVersionForCompat("")).toBe(SHAPE_PACKAGE_VERSION);
        expect(clientVersionForCompat(null)).toBe(SHAPE_PACKAGE_VERSION);
    });

    it("keeps a real Tauri version", () => {
        expect(clientVersionForCompat("1.0.5-nightly")).toBe("1.0.5-nightly");
        expect(clientVersionForCompat("1.2.3")).toBe("1.2.3");
    });

    it("falls back to the package version when Tauri is unavailable", async () => {
        await expect(resolveShapeClientVersion()).resolves.toBe(SHAPE_PACKAGE_VERSION);
    });
});