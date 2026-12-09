import { describe, expect, it } from "vitest";
import { sessionAfterRefreshFailure } from "@/lib/cloud/api";

describe("refresh failure", () => {
    it("signs out when the refresh token is rejected", () => {
        expect(sessionAfterRefreshFailure({ status: 401, isNetworkError: false })).toBe("sign-out");
        expect(sessionAfterRefreshFailure({ status: 400, isNetworkError: false })).toBe("sign-out");
    });

    it("keeps the session when the website cannot be reached", () => {
        expect(sessionAfterRefreshFailure({ status: 0, isNetworkError: true })).toBe("keep");
        expect(sessionAfterRefreshFailure({ status: 503, isNetworkError: false })).toBe("keep");
    });
});
