import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCatalog, invalidateCatalogCache, type ShapeCatalog } from "@/lib/catalog";
import { clearShapeCatalog, getShapeCatalog, refreshShapeCatalog } from "@/lib/catalog/store";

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

    it("reloads the same token when a refresh asks for a fresh catalog", async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(jsonResponse(catalog("plus", ["cheap"])))
            .mockResolvedValueOnce(jsonResponse(catalog("plus", ["cheap", "opus"])));
        vi.stubGlobal("fetch", fetchMock);
        clearShapeCatalog();

        const first = await refreshShapeCatalog("token-same-plan");
        const second = await refreshShapeCatalog("token-same-plan");

        expect(first.allowedModelIds).toEqual(["cheap"]);
        expect(second.allowedModelIds).toEqual(["cheap", "opus"]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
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

    it("does not refill memory when a fetch finishes after sign-out", async () => {
        let release: (value: Response) => void = () => {
            throw new Error("the catalog request was not started");
        };
        const fetchMock = vi.fn().mockImplementation(
            () => new Promise<Response>((resolve) => {
                release = resolve;
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const pending = fetchCatalog("token-flight");
        clearShapeCatalog();
        release(jsonResponse(catalog("alpha", ["alpha"])));
        await pending;

        fetchMock.mockResolvedValueOnce(jsonResponse(catalog("after", ["after"])));
        const next = await fetchCatalog("token-flight");

        expect(next.userTier).toBe("after");
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does not show a stored catalog for another token", async () => {
        clearShapeCatalog();
        localStorage.setItem("shape.catalog.v1", JSON.stringify({
            savedAt: Date.now(),
            token: "token-a",
            catalog: catalog("alpha", ["alpha"]),
        }));
        let release: (value: Response) => void = () => {
            throw new Error("the catalog request was not started");
        };
        const fetchMock = vi.fn().mockImplementation(
            () => new Promise<Response>((resolve) => {
                release = resolve;
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const pending = refreshShapeCatalog("token-b");
        await Promise.resolve();

        expect(getShapeCatalog()?.userTier).not.toBe("alpha");
        release(jsonResponse(catalog("beta", ["beta"])));
        await pending;
        expect(getShapeCatalog()?.userTier).toBe("beta");
    });

    it("shows a stored catalog only after the same token is loaded", async () => {
        clearShapeCatalog();
        invalidateCatalogCache();
        localStorage.setItem("shape.catalog.v1", JSON.stringify({
            savedAt: Date.now(),
            catalog: catalog("orphan", ["orphan"]),
        }));
        let release: (value: Response) => void = () => {
            throw new Error("the catalog request was not started");
        };
        const fetchMock = vi.fn().mockImplementation(
            () => new Promise<Response>((resolve) => {
                release = resolve;
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const unsigned = refreshShapeCatalog("token-owned");
        await Promise.resolve();
        expect(getShapeCatalog()?.userTier).not.toBe("orphan");
        release(jsonResponse(catalog("owned", ["owned"])));
        await unsigned;

        clearShapeCatalog();
        invalidateCatalogCache();
        localStorage.setItem("shape.catalog.v1", JSON.stringify({
            savedAt: Date.now(),
            token: "token-owned",
            catalog: catalog("alpha", ["alpha"]),
        }));
        const matched = refreshShapeCatalog("token-owned");
        await Promise.resolve();
        expect(getShapeCatalog()?.userTier).toBe("alpha");
        release(jsonResponse(catalog("alpha", ["alpha"])));
        await matched;
    });
});
