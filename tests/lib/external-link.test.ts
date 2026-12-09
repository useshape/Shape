import { describe, expect, it } from "vitest";
import { classifyHref, hrefForExternalOpen, isExternalHref } from "@/lib/ui/external-link";

describe("classifyHref", () => {
    it("opens web and mail links, including uppercase schemes", () => {
        expect(classifyHref("https://example.com/a&b=1")).toBe("web");
        expect(classifyHref("HTTPS://Example.com/path")).toBe("web");
        expect(classifyHref("mailto:dev@example.com")).toBe("mail");
        expect(classifyHref("tel:+441234567890")).toBe("tel");
        expect(hrefForExternalOpen("//cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
        expect(isExternalHref("//cdn.example.com/a.png")).toBe(true);
        expect(classifyHref("//cdn.example.com/a.png")).toBe("web");
    });

    it("keeps project paths as files, including Windows drives", () => {
        expect(classifyHref("src/main.ts")).toBe("file");
        expect(classifyHref("C:\\src\\main.ts")).toBe("file");
        expect(classifyHref("./Dockerfile")).toBe("file");
    });

    it("does not treat script or file URLs as something to open", () => {
        expect(classifyHref("javascript:alert(1)")).toBe("blocked");
        expect(classifyHref("data:text/html,hi")).toBe("blocked");
        expect(classifyHref("file:///C:/Windows/win.ini")).toBe("blocked");
        expect(classifyHref("#section")).toBe("anchor");
    });
});
