import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCatalog, invalidateCatalogCache, type ShapeCatalog } from "@/lib/catalog";
import { clearShapeCatalog } from "@/lib/catalog/store";

function catalog(id: string, allowed: string[]): ShapeCatalog {
    return {
        tiers: [],
        models: [{
            id,
            name: id,
            description: "",
            provider: "Test",
            inputCost: 0,
            cachedInputCost: 0,
            outputCost: 0,
            contextWindow: "1",
            releaseDate: "",
            minTier: "free",
        }],
        providerOrder: ["Test"],
        freeTierModelIds: [id],
        defaultEnabledModelIds: [id],
        userTier: id,
        allowedModelIds: allowed,
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("fetchCatalog account cache", () => {
    afterEach(() => {
        invalidateCatalogCache();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("does not reuse one account's catalog for another account", async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse(catalog("alpha", ["alpha"])))
            .mockResolvedValueOnce(jsonResponse(catalog("beta", ["beta"])));
        vi.stubGlobal("fetch", fetchMock);

        const first = await fetchCatalog("token-alpha");
        const second = await fetchCatalog("token-beta");

        expect(first.userTier).toBe("alpha");
        expect(second.allowedModelIds).toEqual(["beta"]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does not serve a signed-in catalog when the request has no token", async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse(catalog("alpha", ["alpha"])))
            .mockResolvedValueOnce(jsonResponse(catalog("public", ["public"])));
        vi.stubGlobal("fetch", fetchMock);

        await fetchCatalog("token-alpha-public");
        const signedOut = await fetchCatalog(null);

        expect(signedOut.userTier).toBe("public");
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("keeps a failed refresh on the same account and not on a different one", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse(catalog("alpha", ["alpha"])));
        vi.stubGlobal("fetch", fetchMock);

        await fetchCatalog("token-alpha-offline");
        vi.setSystemTime(new Date("2026-12-09T12:06:00Z"));
        fetchMock.mockRejectedValueOnce(new Error("offline"));
        await expect(fetchCatalog("token-alpha-offline")).resolves.toMatchObject({ userTier: "alpha" });

        fetchMock.mockRejectedValueOnce(new Error("offline"));
        await expect(fetchCatalog(null)).rejects.toThrow();
    });

    it("forgets the signed-in catalog when the session is cleared", async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse(catalog("alpha", ["alpha"])))
            .mockResolvedValueOnce(jsonResponse(catalog("after", ["after"])));
        vi.stubGlobal("fetch", fetchMock);

        await fetchCatalog("token-signout");
        clearShapeCatalog();
        const next = await fetchCatalog("token-signout");

        expect(next.userTier).toBe("after");
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
