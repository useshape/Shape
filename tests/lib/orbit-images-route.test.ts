import { describe, expect, it } from "vitest";
import { httpsImageUrls, openverseImageSearchUrl } from "@/lib/chat/orbit-images";

describe("orbit images", () => {
    it("asks Openverse for https jpg results on the requested page", () => {
        const url = new URL(openverseImageSearchUrl("quiet concrete", 2));
        expect(url.origin).toBe("https://api.openverse.org");
        expect(url.searchParams.get("q")).toBe("quiet concrete");
        expect(url.searchParams.get("page")).toBe("2");
        expect(url.searchParams.get("extension")).toBe("jpg");
        expect(url.searchParams.get("mature")).toBe("false");
    });

    it("keeps only https thumbnails", () => {
        expect(
            httpsImageUrls([
                { thumbnail: "https://cdn.example/a.jpg", url: "http://cdn.example/a.jpg" },
                { thumbnail: "http://cdn.example/b.jpg", url: "https://cdn.example/b.jpg" },
                { thumbnail: "data:image/png;base64,abc" },
            ]),
        ).toEqual(["https://cdn.example/a.jpg", "https://cdn.example/b.jpg"]);
    });
});
