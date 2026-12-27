"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useProjectState } from "@/lib/backend/project-state";
import { registerBoundTerminalTab } from "@/features/terminal/session";
import { cn } from "@/lib/utils";

const Terminal = lazy(() => import("@/features/terminal/ui/terminal"));

const MIN_H = 140;
const DEFAULT_H = 220;
const HEIGHT_KEY = "shape-agent-terminal-height";
const OPEN_KEY = "shape-agent-terminal-open";

function clearBodyResize() {
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    document.body.classList.remove("resizing-vertical");
}

export function TerminalDock() {
    const { project_path } = useProjectState();
    const cwdRef = useRef(project_path);
    cwdRef.current = project_path;
    const [open, setOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    const [height, setHeight] = useState(DEFAULT_H);
    const [resizing, setResizing] = useState(false);
    const [tabNear, setTabNear] = useState(false);
    const heightRef = useRef(DEFAULT_H);
    const dragging = useRef(false);
    const settle = useRef(0);
    const dockRef = useRef<HTMLDivElement>(null);
    const tabRef = useRef<HTMLButtonElement>(null);
    const terminalReady = useRef(false);
    const pendingShortcut = useRef<"new" | "split" | null>(null);
    const handleTerminalReady = useCallback(() => {
        terminalReady.current = true;
        const action = pendingShortcut.current;
        pendingShortcut.current = null;
        if (action) window.dispatchEvent(new CustomEvent("shape-terminal-shortcut", { detail: { action } }));
    }, []);

    useEffect(() => {
        clearBodyResize();
        try {
            const h = Number(localStorage.getItem(HEIGHT_KEY));
            if (h >= MIN_H && h <= 800) {
                setHeight(h);
                heightRef.current = h;
            }
            const wasOpen = localStorage.getItem(OPEN_KEY) === "true";
            setOpen(wasOpen);
            if (wasOpen) setMounted(true);
        } catch {
            /* ignore */
        }
    }, []);

    const persistOpen = useCallback((next: boolean) => {
        if (!next) {
            dragging.current = false;
            setResizing(false);
            clearBodyResize();
            setOpen(false);
        } else {
            setMounted(true);
            requestAnimationFrame(() => setOpen(true));
        }
        try {
            localStorage.setItem(OPEN_KEY, String(next));
        } catch {
            /* ignore */
        }
        window.dispatchEvent(new CustomEvent("shape-terminal-open", { detail: { open: next } }));
    }, []);

    useEffect(() => {
        let unlisten: (() => void) | undefined;
        let cancelled = false;
        void import("@tauri-apps/api/event").then(({ listen }) =>
            listen<{ type: string; command?: string; sessionId?: number }>(
                "shape-terminal-ai-action",
                (event) => {
                    if (cancelled) return;
                    if (event.payload.type !== "start" || event.payload.sessionId == null) return;
                    const cwd = cwdRef.current || "global";
                    const title =
                        (event.payload.command || "Agent").replace(/\s+/g, " ").trim().slice(0, 48) ||
                        "Agent";
                    registerBoundTerminalTab({
                        title,
                        cwd,
                        shell: "ai",
                        boundPtyId: event.payload.sessionId,
                    });
                    window.dispatchEvent(
                        new CustomEvent("shape-layout-toggle", { detail: { id: "panel", value: true } }),
                    );
                    persistOpen(true);
                },
            ).then((fn) => {
                if (cancelled) fn();
                else unlisten = fn;
            }),
        );
        return () => {
            cancelled = true;
            unlisten?.();
        };
    }, [persistOpen]);

    useEffect(() => {
        const onToggle = (e: Event) => {
            const detail = (e as CustomEvent<{ id?: string; value?: boolean }>).detail;
            const id = detail?.id;
            if (id !== "panel" && id !== "terminal") return;
            if (detail?.value === false) persistOpen(false);
            else if (detail?.value === true) persistOpen(true);
            else persistOpen(!open);
        };
        const onOpen = () => persistOpen(true);
        const onShortcut = (e: Event) => {
            const action = (e as CustomEvent<{ action?: string }>).detail?.action;
            if (action === "new" || action === "split") {
                if (!terminalReady.current) pendingShortcut.current = action;
                persistOpen(true);
            } else if (action === "toggle") {
                persistOpen(!open);
            } else if (action === "open" || !action) {
                persistOpen(true);
            }
        };
        const onTab = (e: Event) => {
            const tabId = (e as CustomEvent<string>).detail?.toLowerCase();
            if (tabId === "terminal") persistOpen(true);
        };
        const onReset = () => {
            pendingShortcut.current = null;
            persistOpen(false);
            heightRef.current = DEFAULT_H;
            setHeight(DEFAULT_H);
            try {
                localStorage.removeItem(HEIGHT_KEY);
            } catch {
                /* ignore */
            }
        };
        window.addEventListener("shape-layout-toggle", onToggle as EventListener);
        window.addEventListener("shape-open-workspace-terminal", onOpen);
        window.addEventListener("shape-terminal-shortcut", onShortcut as EventListener);
        window.addEventListener("shape-set-active-tab", onTab as EventListener);
        window.addEventListener("shape-layout-reset", onReset);
        return () => {
            window.removeEventListener("shape-layout-toggle", onToggle as EventListener);
            window.removeEventListener("shape-open-workspace-terminal", onOpen);
            window.removeEventListener("shape-terminal-shortcut", onShortcut as EventListener);
            window.removeEventListener("shape-set-active-tab", onTab as EventListener);
            window.removeEventListener("shape-layout-reset", onReset);
        };
    }, [open, persistOpen]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (t?.closest("textarea, input, [contenteditable='true']")) return;
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            if (e.key.toLowerCase() !== "j") return;
            e.preventDefault();
            persistOpen(!open);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, persistOpen]);

    useEffect(() => {
        const paint = (px: number) => {
            const dock = dockRef.current;
            if (!dock) return;
            dock.style.transition = "none";
            dock.style.height = `${px}px`;
        };
        const onMove = (e: MouseEvent) => {
            if (!dragging.current) return;
            const max = Math.floor(window.innerHeight * 0.72);
            const pointer = Math.max(MIN_H, Math.min(max, window.innerHeight - e.clientY - 8));
            const tab = tabRef.current;
            if (tab) {
                const lean = Math.max(-4, Math.min(4, (tab.getBoundingClientRect().top - e.clientY) * 0.12));
                tab.style.transform = `translate(-50%, calc(-100% + ${lean}px))`;
            }
            heightRef.current = pointer;
            paint(pointer);
        };
        const finish = (px: number) => {
            const dock = dockRef.current;
            if (dock) {
                dock.style.transition = "";
                dock.style.height = "";
            }
            heightRef.current = px;
            setHeight(px);
            setResizing(false);
            try {
                localStorage.setItem(HEIGHT_KEY, String(px));
            } catch {
                /* ignore */
            }
        };
        const onUp = () => {
            if (!dragging.current) return;
            dragging.current = false;
            if (tabRef.current) tabRef.current.style.transform = "translate(-50%, -100%)";
            clearBodyResize();
            const dock = dockRef.current;
            const from = heightRef.current;
            const to = Math.max(MIN_H, from);
            const id = ++settle.current;
            if (!dock || Math.abs(from - to) < 1) {
                finish(to);
                return;
            }
            dock.style.transition = "height 300ms cubic-bezier(0.22, 1, 0.36, 1)";
            dock.style.height = `${to}px`;
            const done = (event: TransitionEvent) => {
                if (event.propertyName !== "height") return;
                if (settle.current !== id) return;
                dock.removeEventListener("transitionend", done);
                finish(to);
            };
            dock.addEventListener("transitionend", done);
            window.setTimeout(() => {
                if (settle.current !== id) return;
                dock.removeEventListener("transitionend", done);
                finish(to);
            }, 360);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            clearBodyResize();
        };
    }, []);

    useEffect(() => {
        if (!open) return;
        const t = window.setTimeout(() => {
            void import("@/features/terminal/ui/terminal").then((m) => {
                void m.refitAllTerminals();
            }).catch(() => {
                /* ignore */
            });
        }, 40);
        return () => window.clearTimeout(t);
    }, [open, height]);

    if (!mounted) return null;

    return (
        <div
            ref={dockRef}
            className={cn(
                "relative z-20 shrink-0 overflow-visible",
                "transition-none",
                open ? "m-3" : "pointer-events-none m-0",
                resizing && "transition-none",
            )}
            style={resizing ? undefined : { height: open ? height : 0 }}
            aria-hidden={!open}
            inert={!open}
            onMouseMove={(e) => {
                const bounds = e.currentTarget.getBoundingClientRect();
                const dist = Math.hypot(e.clientX - (bounds.left + bounds.width / 2), e.clientY - bounds.top);
                const near = dist < 128;
                setTabNear((prev) => (prev === near ? prev : near));
            }}
            onMouseLeave={() => {
                if (!dragging.current) setTabNear(false);
            }}
        >
            {open ? (
                <button
                    ref={tabRef}
                    type="button"
                    aria-label="Resize terminal"
                    className={cn(
                        "absolute top-0 left-1/2 z-40 flex h-4 w-11 cursor-row-resize items-center justify-center",
                        "transition-opacity duration-150",
                        tabNear || resizing ? "opacity-100" : "opacity-0",
                    )}
                    style={{ transform: "translate(-50%, -100%)" }}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        settle.current += 1;
                        const dock = dockRef.current;
                        if (dock) {
                            dock.style.transition = "none";
                            dock.style.height = `${dock.getBoundingClientRect().height}px`;
                        }
                        dragging.current = true;
                        setResizing(true);
                        setTabNear(true);
                        document.body.style.cursor = "row-resize";
                        document.body.style.userSelect = "none";
                        document.body.classList.add("resizing-vertical");
                    }}
                >
                    <span
                        className={cn(
                            "block h-[3px] -translate-y-3 rounded-full bg-text-muted/55 shadow-[0_1px_1px_rgba(0,0,0,0.45)]",
                            "transition-[width,background-color] duration-150",
                            resizing ? "w-30 bg-text-primary/80" : "w-30",
                        )}
                    />
                </button>
            ) : null}
            <div
                className="relative flex h-full flex-col overflow-hidden squircle-2xl rounded-xl border border-border bg-panel px-2 pb-2"
            >
                <div className={cn("min-h-0 flex-1 overflow-hidden", resizing && "pointer-events-none")}>
                    <Suspense fallback={<div className="h-full w-full bg-panel" />}>
                        <Terminal terminalOnly isOpen={open} onReady={handleTerminalReady} onClose={() => persistOpen(false)} />
                    </Suspense>
                </div>
            </div>
        </div>
    );
}
