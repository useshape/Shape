import { expect, it } from "vitest";
import { sanitizeError, sanitizeTelemetryProperties } from "@/lib/telemetry/sanitize";

it("redacts credentials in error text and nested telemetry arrays", () => {
    const secret = "sk-abcdefghijklmnop";
    expect(sanitizeError(new Error(`Request failed ${secret}`)).error_message).not.toContain(secret);
    const result = sanitizeTelemetryProperties({
        access_token: "opaque-value",
        items: [{ prompt: "private", detail: `Bearer abc.def.ghi ${secret}` }],
    });
    expect(result).not.toHaveProperty("access_token");
    expect(result?.items).toEqual([{ detail: "Bearer [token] [key]" }]);
});
