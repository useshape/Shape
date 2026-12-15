"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EditProvider, File as PierreFile } from "@pierre/diffs/react";
import { Editor, type Editor as EditorHandle } from "@pierre/diffs/edit";
import { commands } from "@/lib/backend";
import { pierreCodeOptions } from "@/features/editor/ui/diffs/options";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context";

function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path;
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
    const emitted = useRef(content);
    const pathRef = useRef(path);
    const setContentRef = useRef(setContent);
    pathRef.current = path;
    setContentRef.current = setContent;
    const [wrap, setWrap] = useState(false);
    const [file, setFile] = useState(() => ({ name: fileName(path), contents: content }));

    useEffect(() => {
        if (isFirstLoadRef.current) {
            isFirstLoadRef.current = false;
            savedContentRef.current = content;
        }
        emitted.current = content;
        setFile({ name: fileName(path), contents: content });
        // Reload the document when the open file changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path]);

    useEffect(() => {
        if (content === emitted.current) return;
        emitted.current = content;
        setFile({ name: fileName(pathRef.current), contents: content });
    }, [content]);

    useEffect(() => {
        const onAction = (event: Event) => {
            const editor = editorRef.current;
            if (!editor) return;
            const action = (event as CustomEvent<{ action?: string }>).detail?.action;
            if (action === "undo") editor.undo();
            else if (action === "redo") editor.redo();
            else if (action === "selectAll") {
                const lines = editor.getText().split("\n");
                editor.setSelections([{
                    start: { line: 0, character: 0 },
                    end: { line: Math.max(0, lines.length - 1), character: lines.at(-1)?.length ?? 0 },
                    direction: "forward",
                }]);
            } else if (action === "copy") document.execCommand("copy");
            else if (action === "cut") document.execCommand("cut");
            else if (action === "paste") document.execCommand("paste");
            else if (action === "toggleWordWrap") setWrap((current) => !current);
        };
        window.addEventListener("shape-editor-action", onAction as EventListener);
        return () => window.removeEventListener("shape-editor-action", onAction as EventListener);
    }, []);

    const options = useMemo(
        () => ({ ...pierreCodeOptions, overflow: wrap ? "wrap" as const : "scroll" as const }),
        [wrap],
    );

    const save = () => {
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
                    onKeyDown={(event) => {
                        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                            event.preventDefault();
                            save();
                        }
                    }}
                >
                    <EditProvider createEditor={(type, options, key) => new Editor(type, options, key)}>
                        <PierreFile
                            file={file}
                            edit
                            editStateKey={path}
                            disableWorkerPool
                            options={options}
                            onEditChange={(event) => {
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
                    </EditProvider>
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent className="min-w-44">
                <ContextMenuItem onClick={() => editorRef.current?.undo()}>Undo</ContextMenuItem>
                <ContextMenuItem onClick={() => editorRef.current?.redo()}>Redo</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem onClick={() => document.execCommand("cut")}>Cut</ContextMenuItem>
                <ContextMenuItem onClick={() => document.execCommand("copy")}>Copy</ContextMenuItem>
                <ContextMenuItem onClick={() => document.execCommand("paste")}>Paste</ContextMenuItem>
                <ContextMenuItem onClick={() => {
                    const editor = editorRef.current;
                    if (!editor) return;
                    const lines = editor.getText().split("\n");
                    editor.setSelections([{
                        start: { line: 0, character: 0 },
                        end: { line: Math.max(0, lines.length - 1), character: lines.at(-1)?.length ?? 0 },
                        direction: "forward",
                    }]);
                }}>Select All</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}
