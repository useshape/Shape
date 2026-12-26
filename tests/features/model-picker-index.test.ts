import { describe, expect, it } from "vitest";
import { intelligenceFor } from "@/features/chat/ui/composer/input/model-picker";

describe("model picker intelligence index", () => {
    it("includes current flagship and fast model scores", () => {
        expect(intelligenceFor("anthropic/claude-opus-5.6")).toBe(65);
        expect(intelligenceFor("anthropic/claude-sonnet-5.6")).toBe(59);
        expect(intelligenceFor("openai/gpt-6.3-astra")).toBe(61);
        expect(intelligenceFor("google/gemini-4-carbon")).toBe(55);
        expect(intelligenceFor("google/gemini-helium")).toBe(55);
        expect(intelligenceFor("qwen/qwen4-max")).toBe(39);
        expect(intelligenceFor("z-ai/glm-5.4")).toBe(37);
        expect(intelligenceFor("mistralai/mistral-5-flash")).toBe(37);
        expect(intelligenceFor("mistralai/mistral-5-nano")).toBe(34);
        expect(intelligenceFor("moonshotai/kimi-k3.2-flash")).toBe(43);
    });

    it("does not assign a score to the retired Devstral catalog ID", () => {
        expect(intelligenceFor("mistralai/devstral-2512")).toBeUndefined();
    });
});
