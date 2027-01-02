import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useLocalCorrections } from "@/lib/chat/use-local-corrections";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("ignores stale worker replies and clears suggestions when disabled", async () => {
    vi.useFakeTimers();
    const posted: { id: number; text: string }[] = [];
    let instance: FakeWorker;
    class FakeWorker {
        onmessage: ((event: MessageEvent) => void) | null = null;
        constructor() { instance = this; }
        postMessage(message: { id: number; text: string }) { posted.push(message); }
        terminate = vi.fn();
    }
    vi.stubGlobal("Worker", FakeWorker);
    const host = document.createElement("div");
    const root = createRoot(host);
    function Probe({ text, enabled }: { text: string; enabled: boolean }) {
        const result = useLocalCorrections(text, enabled);
        return <span>{result?.text ?? "disabled"}</span>;
    }
    await act(async () => root.render(<Probe text="imagge" enabled />));
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => root.render(<Probe text="sentance" enabled />));
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => instance.onmessage?.({ data: { ...posted[0], result: { text: "image", changes: ["imagge → image"] } } } as MessageEvent));
    expect(host.textContent).toBe("sentance");
    await act(async () => instance.onmessage?.({ data: { ...posted[1], result: { text: "sentence", changes: ["sentance → sentence"] } } } as MessageEvent));
    expect(host.textContent).toBe("sentence");
    await act(async () => root.render(<Probe text="sentance" enabled={false} />));
    expect(host.textContent).toBe("disabled");
    expect(instance.terminate).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
});

it("falls back to known corrections when worker creation fails", async () => {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("unavailable"); } });
    const host = document.createElement("div");
    const root = createRoot(host);
    function Probe() { return <span>{useLocalCorrections("teh", true)?.text}</span>; }
    await act(async () => root.render(<Probe />));
    expect(host.textContent).toBe("the");
    await act(async () => root.unmount());
});
