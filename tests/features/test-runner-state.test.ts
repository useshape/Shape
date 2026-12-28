import { afterEach, describe, expect, it, vi } from "vitest";

const { listen } = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@/lib/backend", () => ({ commands: {} }));

import { disposeTestRunnerEvents, initTestRunnerEvents } from "@/features/testing/runner";
import { applyTestResultEvent, getFailedTests, resetTestStore, setTestRunning } from "@/features/testing/store";

afterEach(() => {
    disposeTestRunnerEvents();
    resetTestStore();
    listen.mockReset();
});

describe("test runner state", () => {
    it("allows a listener registration to be retried after failure", async () => {
        listen.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(vi.fn());
        await expect(initTestRunnerEvents()).rejects.toThrow("unavailable");
        await initTestRunnerEvents();
        expect(listen).toHaveBeenCalledTimes(2);
    });

    it("disposes a registration that resolves after disposal", async () => {
        let resolve!: (dispose: () => void) => void;
        listen.mockReturnValue(new Promise((done) => { resolve = done; }));
        const pending = initTestRunnerEvents();
        disposeTestRunnerEvents();
        const dispose = vi.fn();
        resolve(dispose);
        await pending;
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("clears stale failures on a full run but retains them for a filtered run", () => {
        applyTestResultEvent({ event_type: "test", framework: "vitest", test: {
            id: "1", name: "test", file: "a.test.ts", suite: "suite", status: "failed",
        } });
        setTestRunning(true, "a.test.ts");
        expect(getFailedTests()).toHaveLength(1);
        setTestRunning(true);
        expect(getFailedTests()).toHaveLength(0);
    });
});
