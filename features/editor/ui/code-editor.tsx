"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EditProvider, File as PierreFile, Virtualizer } from "@pierre/diffs/react";
import { Editor, type Editor as EditorHandle } from "@pierre/diffs/edit";
import { commands } from "@/lib/backend";
import { lineAt, sliceRange, type TextRange } from "@/lib/editor/selection-text";
import { pierreCodeOptions } from "@/features/editor/ui/diffs/options";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";
import { notify } from "@/features/notifications";

function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path;
}

/** Past this size the editor opens a read-only prefix so the view stays responsive. */
const LARGE_FILE_CHARS = 1_500_000;

function activeRange(editor: EditorHandle): TextRange | null {
    const selection = editor.getViewState().selections?.at(-1);
    if (!selection) return null;
    return { start: selection.start, end: selection.end };
}

function rangeIsEmpty(range: TextRange): boolean {
    return range.start.line === range.end.line && range.start.character === range.end.character;
}

export function CodeEditor({
    path,
    content,
    setContent,
    savedContentRef,
    isDirtyRef,
    bufferVersionRef,
    isFirstLoadRef,
}: {
    path: string;
    content: string;
    setContent: (v: string) => void;
    savedContentRef: React.MutableRefObject<string>;
    isDirtyRef: React.MutableRefObject<boolean>;
    bufferVersionRef: React.MutableRefObject<number>;
    isFirstLoadRef: React.MutableRefObject<boolean>;
}) {
    const editorRef = useRef<EditorHandle | null>(null);
    const savedViewRef = useRef<ReturnType<EditorHandle["getViewState"]> | null>(null);
    const emitted = useRef(content);
    const pathRef = useRef(path);
    const setContentRef = useRef(setContent);
    const [wrap, setWrap] = useState(false);
    const [loadFullFor, setLoadFullFor] = useState<string | null>(null);
    const loadFull = loadFullFor === path;
    const truncated = !loadFull && content.length > LARGE_FILE_CHARS;
    const shown = truncated ? content.slice(0, LARGE_FILE_CHARS) : content;
    const file = useMemo(() => ({ name: fileName(path), contents: shown }), [path, shown]);

    useEffect(() => {
        pathRef.current = path;
        setContentRef.current = setContent;
    }, [path, setContent]);

    useEffect(() => {
        if (isFirstLoadRef.current) {
            isFirstLoadRef.current = false;
            savedContentRef.current = content;
        }
    }, [path, content, isFirstLoadRef, savedContentRef]);

    useEffect(() => {
        emitted.current = shown;
    }, [shown]);

    const truncatedRef = useRef(truncated);

    const restoreEditor = () => {
        const editor = editorRef.current;
        if (!editor) return null;
        if (savedViewRef.current) editor.setViewState(savedViewRef.current);
        editor.focus();
        return editor;
    };

    const copySelection = async (cut: boolean) => {
        const editor = restoreEditor();
        if (!editor) return;
        const text = editor.getText();
        const range = activeRange(editor);
        const selected = range && !rangeIsEmpty(range)
            ? { text: sliceRange(text, range), range }
            : lineAt(text, range?.start ?? { line: 0, character: 0 });
        if (!selected.text) return;
        try {
            await navigator.clipboard.writeText(selected.text);
        } catch {
            notify.error("Couldn't copy");
            return;
        }
        if (!cut || truncatedRef.current) return;
        editor.applyEdits([{ range: selected.range, newText: "" }]);
    };

    const pasteClipboard = async () => {
        const editor = restoreEditor();
        if (!editor || truncatedRef.current) return;
        let text = "";
        try {
            text = await navigator.clipboard.readText();
        } catch {
            notify.error("Couldn't paste");
            return;
        }
        const range = activeRange(editor) ?? {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
        };
        editor.applyEdits([{ range, newText: text }]);
    };

    const selectAll = () => {
        const editor = restoreEditor();
        if (!editor) return;
        const lines = editor.getText().split("\n");
        editor.setSelections([{
            start: { line: 0, character: 0 },
            end: { line: Math.max(0, lines.length - 1), character: lines.at(-1)?.length ?? 0 },
            direction: "forward",
        }]);
    };

    const copySelectionRef = useRef(copySelection);
    const pasteClipboardRef = useRef(pasteClipboard);
    const selectAllRef = useRef(selectAll);

    useEffect(() => {
        truncatedRef.current = truncated;
        copySelectionRef.current = copySelection;
        pasteClipboardRef.current = pasteClipboard;
        selectAllRef.current = selectAll;
    });

    useEffect(() => {
        const onAction = (event: Event) => {
            const editor = editorRef.current;
            if (!editor) return;
            const { action, line, column } = (event as CustomEvent<{ action?: string; line?: number; column?: number }>).detail ?? {};
            if (action === "jumpToPosition" && typeof line === "number") {
                const lines = editor.getText().split("\n");
                const lineNumber = Math.max(1, Math.min(line, lines.length));
                editor.focus({ lineNumber, character: Math.max(0, Math.min((column ?? 1) - 1, lines[lineNumber - 1].length)) });
                return;
            }
            if (action === "undo") editor.undo();
            else if (action === "redo") editor.redo();
            else if (action === "selectAll") selectAllRef.current();
            else if (action === "copy") void copySelectionRef.current(false);
            else if (action === "cut") void copySelectionRef.current(true);
            else if (action === "paste") void pasteClipboardRef.current();
            else if (action === "toggleWordWrap") setWrap((current) => !current);
        };
        window.addEventListener("shape-editor-action", onAction as EventListener);
        return () => window.removeEventListener("shape-editor-action", onAction as EventListener);
    }, []);

    const options = useMemo(
        () => ({ ...pierreCodeOptions, overflow: wrap ? "wrap" as const : "scroll" as const }),
        [wrap],
    );
    const editorOptions = useMemo(() => ({
        clipboard: {
            readText: () => navigator.clipboard.readText(),
        },
        onAttach: (editor: EditorHandle) => {
            editorRef.current = editor;
        },
    }), []);

    const save = () => {
        if (truncated) return;
        const text = editorRef.current?.getText() ?? emitted.current;
        void (async () => {
            try {
                await commands.saveFile(pathRef.current, text);
                savedContentRef.current = text;
                isDirtyRef.current = false;
                void commands.markFileDirty(pathRef.current, false);
            } catch {
                /* ignore */
            }
        })();
    };

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div
                    className="h-full min-h-0 w-full overflow-hidden bg-panel [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    onPointerDown={(event) => {
                        if (event.button === 2) {
                            savedViewRef.current = editorRef.current?.getViewState() ?? null;
                        }
                    }}
                    onContextMenu={() => {
                        savedViewRef.current = editorRef.current?.getViewState() ?? savedViewRef.current;
                    }}
                    onKeyDown={(event) => {
                        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                            event.preventDefault();
                            save();
                        }
                    }}
                >
                    <EditProvider createEditor={(type, options, key) => new Editor(type, options, key)}>
                        <Virtualizer className="h-full min-h-0 w-full overflow-auto">
                            {truncated ? (
                                <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-3 py-2 text-sm text-text-muted">
                                    <span>Showing the first part of this file so the editor stays responsive.</span>
                                    <button
                                        type="button"
                                        className="shrink-0 text-text-primary hover:underline"
                                        onClick={() => setLoadFullFor(path)}
                                    >
                                        Load full file
                                    </button>
                                </div>
                            ) : null}
                            <PierreFile
                                file={file}
                                edit={!truncated}
                                editStateKey={path}
                                options={options}
                                editorOptions={editorOptions}
                                onEditChange={(event) => {
                                    if (truncated) return;
                                    editorRef.current = event.editor;
                                    const next = event.file.contents;
                                    if (next === emitted.current) return;
                                    emitted.current = next;
                                    setContentRef.current(next);
                                    const dirty = next !== savedContentRef.current;
                                    isDirtyRef.current = dirty;
                                    bufferVersionRef.current += 1;
                                    void commands.markFileDirty(pathRef.current, dirty);
                                }}
                            />
                        </Virtualizer>
                    </EditProvider>
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-44" onCloseAutoFocus={(event) => {
                event.preventDefault();
                editorRef.current?.focus();
            }}>
                <ContextMenuItem disabled={truncated} onSelect={() => editorRef.current?.undo()}>Undo</ContextMenuItem>
                <ContextMenuItem disabled={truncated} onSelect={() => editorRef.current?.redo()}>Redo</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={truncated} onSelect={() => void copySelection(true)}>Cut</ContextMenuItem>
                <ContextMenuItem onSelect={() => void copySelection(false)}>Copy</ContextMenuItem>
                <ContextMenuItem disabled={truncated} onSelect={() => void pasteClipboard()}>Paste</ContextMenuItem>
                <ContextMenuItem onSelect={() => selectAll()}>Select All</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => {
                    void navigator.clipboard.writeText(pathRef.current).catch(() => notify.error("Couldn't copy path"));
                }}>
                    Copy Path
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => {
                    void commands.revealPath(pathRef.current).catch(() => notify.error("Couldn't reveal file"));
                }}>
                    Reveal in Explorer
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}
