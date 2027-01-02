import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXED_TRANSLATIONS, LANGUAGES, translateFixed } from "@/lib/i18n/translations";
import { disableLocalTranslation, enableLocalTranslation, isTranslatableStatus, translateStatus } from "@/lib/i18n/local-translate";

const runtime = vi.hoisted(() => ({ load: vi.fn(), translate: vi.fn(), dispose: vi.fn(), construct: vi.fn() }));
vi.mock("@/lib/i18n/bergamot/bergamot", () => ({
    hasPair: (_source: string, target: string) => target !== "unsupported",
    BergamotEngine: class {
        constructor(options: unknown) { runtime.construct(options); }
        load = runtime.load;
        translate = runtime.translate;
        dispose = runtime.dispose;
    },
}));
afterEach(() => { disableLocalTranslation(); vi.clearAllMocks(); });

describe("interface language", () => {
    it("offers twelve distinct languages and falls back safely for unknown strings", () => {
        expect(new Set(LANGUAGES.map((item) => item.code)).size).toBe(12);
        for (const [key, row] of Object.entries(FIXED_TRANSLATIONS)) {
            expect(row, key).toHaveLength(11);
            expect(row.every((value) => value.trim().length > 0), key).toBe(true);
        }
        for (const language of LANGUAGES) expect(translateFixed("Settings", language.code)).toBeTruthy();
        expect(translateFixed("Settings", "es")).toBe("Configuración");
        expect(translateFixed("src/config.ts", "es")).toBe("src/config.ts");
        expect(translateFixed("Settings", "unknown")).toBe("Settings");
        expect(translateFixed("Thinking…", "es")).toBe("Pensando…");
    });

    it("never translates technical or unapproved text", async () => {
        runtime.load.mockResolvedValue(undefined);
        runtime.translate.mockResolvedValue(["translated"]);
        for (const text of ["Reading src/config.ts", "run npm test", "Reviewing authentication", "Checking 5 files", "`git status`", "https://example.com"]) {
            expect(isTranslatableStatus(text)).toBe(false);
            expect(await translateStatus(text, "fr")).toBe(text);
        }
        expect(runtime.construct).not.toHaveBeenCalled();
        await enableLocalTranslation("fr");
        expect(await translateStatus("Checking the work", "fr")).toBe("translated");
        expect(runtime.construct).toHaveBeenCalledWith(expect.objectContaining({ runtimePath: "/translation-runtime/" }));
        expect(runtime.translate).toHaveBeenCalledOnce();
    });

    it("leaves text unchanged when on-device translation is unavailable or fails", async () => {
        runtime.load.mockRejectedValue(new Error("unavailable"));
        expect(await translateStatus("Checking the work", "ja")).toBe("Checking the work");
        expect(runtime.dispose).toHaveBeenCalled();
        await expect(enableLocalTranslation("unsupported")).rejects.toThrow("not supported");
    });

    it("shares one worker for simultaneous requests and releases it when disabled", async () => {
        let finish!: () => void;
        runtime.load.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
        const first = enableLocalTranslation("de");
        const second = enableLocalTranslation("de");
        await vi.waitFor(() => expect(runtime.load).toHaveBeenCalledOnce(), { timeout: 10000 });
        finish();
        await Promise.all([first, second]);
        expect(runtime.construct).toHaveBeenCalledOnce();
        disableLocalTranslation();
        expect(runtime.dispose).toHaveBeenCalledOnce();
    }, 15000);
});
