import { describe, expect, it, vi } from "vitest";
import { correctComposerText } from "@/lib/chat/composer-complete";
import { unambiguousSuggestion } from "@/lib/chat/spelling";
import { readFileSync } from "node:fs";
import nspell from "nspell";

describe("local composer corrections", () => {
    it("corrects multiple known misspellings in a multiline prompt", () => {
        const result = correctComposerText("Fix teh mesage.\nBecuase it is wierd!");
        expect(result.text).toBe("Fix the message.\nBecause it is weird!");
        expect(result.changes).toHaveLength(4);
    });

    it("leaves code, URLs and file paths alone", () => {
        const input = "`teh` https://example.com/teh src/mesage.ts mesage.ts --mesage @mesage FOO=mesage";
        expect(correctComposerText(input).text).toBe(input);
    });

    it("does not rewrite an unfinished code block or guess technical identifiers", () => {
        const suggest = vi.fn(() => "example");
        const input = "`mesage` SomeIdentifier `unterminated mesage";
        expect(correctComposerText(input, suggest).text).toBe(input);
        expect(suggest).not.toHaveBeenCalled();
    });

    it("uses local suggestions and retains capitalization for known corrections", () => {
        const result = correctComposerText("TEH novelword", (word) => word === "novelword" ? "novelwords" : null);
        expect(result.text).toBe("THE novelwords");
        expect(result.changes).toHaveLength(2);
    });

    it("leaves valid, ambiguous and distant dictionary matches alone", () => {
        const checker = { correct: (word: string) => word === "image", suggest: () => ["image", "imago"] };
        expect(unambiguousSuggestion(checker, "image")).toBeNull();
        expect(unambiguousSuggestion(checker, "imaga")).toBeNull();
        expect(unambiguousSuggestion(checker, "unrelated")).toBeNull();
        expect(unambiguousSuggestion({ ...checker, suggest: () => ["image"] }, "imagge")).toBe("image");
    });

    it("loads the bundled dictionary and leaves unknown technical words unchanged", () => {
        const spell = nspell(readFileSync("public/dictionaries/en.aff", "utf8"), readFileSync("public/dictionaries/en.dic", "utf8"));
        expect(unambiguousSuggestion(spell, "imagge")).toBe("image");
        expect(unambiguousSuggestion(spell, "settings")).toBeNull();
        expect(unambiguousSuggestion(spell, "frobnicator")).toBeNull();
    });
});
