import { listen } from "@tauri-apps/api/event";
import { commands } from "@/lib/backend";
import {
    applyTestResultEvent,
    resetTestStore,
    setTestDiscovery,
    setTestError,
    setTestRunning,
} from "./store";
import type { TestDiscovery, TestFramework, TestResultEvent } from "./types";

let unlisten: (() => void) | null = null;
let pendingListener: Promise<void> | null = null;
let listenerGeneration = 0;

export async function initTestRunnerEvents() {
    if (unlisten) return;
    if (pendingListener) return pendingListener;
    const generation = listenerGeneration;
    const pending = listen<TestResultEvent>("test-result", (event) => {
        applyTestResultEvent(event.payload);
    }).then((dispose) => {
        if (generation !== listenerGeneration) dispose();
        else unlisten = dispose;
    }).finally(() => {
        if (pendingListener === pending) pendingListener = null;
    });
    pendingListener = pending;
    return pending;
}

export function disposeTestRunnerEvents() {
    listenerGeneration++;
    unlisten?.();
    unlisten = null;
    pendingListener = null;
}

export async function discoverProjectTests(projectPath: string): Promise<TestDiscovery> {
    const discovery = await commands.discoverTests(projectPath);
    const normalized: TestDiscovery = {
        framework: normalizeFramework(discovery.framework),
        test_files: discovery.test_files,
    };
    setTestDiscovery(normalized);
    return normalized;
}

function normalizeFramework(value: string): TestFramework {
    const lower = value.toLowerCase();
    if (lower === "vitest") return "vitest";
    if (lower === "jest") return "jest";
    return "none";
}

export async function runAllTests(projectPath: string, framework: TestFramework) {
    if (framework === "none") {
        setTestError("No test framework detected in this project.");
        return;
    }
    setTestRunning(true, null);
    try {
        await commands.runTests(projectPath, framework, null);
    } catch (e) {
        setTestError(e instanceof Error ? e.message : String(e));
    }
}

export async function runFailedTests(projectPath: string, framework: TestFramework, pattern: string) {
    if (framework === "none") {
        setTestError("No test framework detected in this project.");
        return;
    }
    setTestRunning(true, pattern);
    try {
        await commands.runTests(projectPath, framework, pattern);
    } catch (e) {
        setTestError(e instanceof Error ? e.message : String(e));
    }
}

export function clearTestResults() {
    resetTestStore();
}
