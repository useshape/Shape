import { describe, expect, it } from "vitest";
import { usableImage } from "@/features/chat/ui/blocks/browse-frame";

describe("browse screenshot sources", () => {
    it("accepts image URLs regardless of scheme case", () => {
        expect(usableImage("HTTPS://cdn.example.com/shot.png")).toBe(true);
        expect(usableImage("data:image/png;base64,aaa")).toBe(true);
        expect(usableImage("blob:http://127.0.0.1/id")).toBe(true);
        expect(usableImage("not a picture")).toBe(false);
    });
});
