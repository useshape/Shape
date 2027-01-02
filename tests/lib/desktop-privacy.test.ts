import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ enabled: false, init: vi.fn() }));
vi.mock("@sentry/react", () => ({ init: state.init, lastEventId: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSettings: () => ({ privacy: { telemetryEnabled: state.enabled } }) }));
vi.mock("@/lib/diagnostics/scrub", () => ({ sentryBeforeSend: (event: unknown) => event }));

afterEach(() => { state.enabled = false; state.init.mockReset(); vi.unstubAllEnvs(); vi.resetModules(); });

it("drops errors and traces while privacy mode is on, including after a preference change", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://example.invalid/1");
    const { initDesktopSentry } = await import("@/lib/diagnostics/sentry");
    initDesktopSentry();
    const options = state.init.mock.calls[0][0];
    const event = { tags: {} };
    const context = { name: "chat", inheritOrSampleWith: () => 0.5 };
    expect(options.beforeSend(event)).toBeNull();
    expect(options.beforeSendTransaction(event)).toBeNull();
    expect(options.tracesSampler(context)).toBe(0);
    state.enabled = true;
    expect(options.beforeSend(event)).toEqual({ tags: { source: "desktop" } });
    expect(options.beforeSendTransaction(event)).toBe(event);
    expect(options.tracesSampler(context)).toBe(0.5);
    state.enabled = false;
    expect(options.beforeSend(event)).toBeNull();
});
