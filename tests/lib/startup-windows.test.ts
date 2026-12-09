import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("startup webviews", () => {
    it("does not create a second WebView2 for the legacy onboarding window", () => {
        const conf = JSON.parse(readFileSync(resolve("src-tauri/tauri.conf.json"), "utf8")) as {
            app: { windows: { label: string }[] };
        };
        expect(conf.app.windows.map((window) => window.label)).toEqual(["main"]);
    });
});
