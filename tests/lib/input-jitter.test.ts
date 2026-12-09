import { afterEach, describe, expect, it, vi } from "vitest";
import { planComposerKeyDown } from "@/lib/chat/composer-keydown";
import { withCaretPreserved } from "@/lib/chat/composer-scroll";
import { samePredictorPacks } from "@/lib/chat/estimate-tokens";
import { CHROME_SYNC_QUIET_MS, createTrailingSync } from "@/lib/ui/chrome-sync";

describe("composer keydown", () => {
    it("does not sample the caret while a letter is still being inserted", () => {
        const plan = planComposerKeyDown({
            key: "a",
            shiftKey: false,
            mentionOpen: false,
            slashOpen: false,
            ghost: false,
            atEnd: true,
            hasText: true,
        });
        expect(plan.sampleCaret).toBe(false);
        expect(plan.preventDefault).toBe(false);
    });

    it("samples the caret only when ghost text is accepted", () => {
        const plan = planComposerKeyDown({
            key: "Tab",
            shiftKey: false,
            mentionOpen: false,
            slashOpen: false,
            ghost: true,
            atEnd: true,
            hasText: true,
        });
        expect(plan.acceptGhost).toBe(true);
        expect(plan.sampleCaret).toBe(true);
    });
});

describe("composer height measurement", () => {
    it("puts the caret back when measuring height moves it", () => {
        const textarea = {
            selectionStart: 4,
            selectionEnd: 4,
            setSelectionRange(start: number, end: number) {
                this.selectionStart = start;
                this.selectionEnd = end;
            },
        };
        withCaretPreserved(textarea, () => {
            textarea.selectionStart = 0;
            textarea.selectionEnd = 0;
        });
        expect(textarea.selectionStart).toBe(4);
        expect(textarea.selectionEnd).toBe(4);
    });
});

describe("steer preview", () => {
    it("treats a new object with the same flags as the same packs", () => {
        const packs = { plugins: false, browse: true, media: false, explore: false, gitWrite: false };
        expect(samePredictorPacks(packs, { ...packs })).toBe(true);
        expect(samePredictorPacks(packs, { ...packs, browse: false })).toBe(false);
        expect(samePredictorPacks(null, packs)).toBe(false);
    });
});

describe("window chrome sync", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("runs once after a burst of resize events", () => {
        vi.useFakeTimers();
        let calls = 0;
        const sync = createTrailingSync(CHROME_SYNC_QUIET_MS, () => {
            calls += 1;
        });
        for (let i = 0; i < 30; i++) sync.ping();
        vi.advanceTimersByTime(CHROME_SYNC_QUIET_MS - 1);
        expect(calls).toBe(0);
        vi.advanceTimersByTime(1);
        expect(calls).toBe(1);
    });
});
