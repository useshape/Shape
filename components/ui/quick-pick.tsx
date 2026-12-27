"use client";


import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { type IconGlyph, Icon } from "@/components/ui/icon";

import { cn } from "@/lib/utils";
import {
    SHAPE_MODAL_PANEL_CLASS,
    SHAPE_OVERLAY_CLASS,
    SHAPE_OVERLAY_CONTENT_CLASS,
} from "@/lib/ui/modal-overlay";
import { useDialogFocusReturn, useOverlayRoot } from "@/lib/ui/overlay-root";

export type QuickPickItem = {
    id: string;
    label: string;
    description?: string;
    icon?: IconGlyph;
    iconNode?: React.ReactNode;
    /** Right-side muted hint */
    hint?: string;
};

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title?: string;
    placeholder?: string;
    /** When set, shows a filterable text field (command-palette style). */
    query?: string;
    onQueryChange?: (value: string) => void;
    items: QuickPickItem[];
    onSelect: (item: QuickPickItem) => void;
    /** Optional: submit query on Enter when no item selected / empty list */
    onSubmitQuery?: (query: string) => void;
    emptyText?: string;
    /** Escape, Backspace on an empty query, or the Back control returns one level. */
    onBack?: () => void;
};

/**
 * Floating command-palette / quick-pick dialog (Cursor/VS Code style).
 */
export function QuickPick({
    open,
    onOpenChange,
    title,
    placeholder = "Type to filter…",
    query,
    onQueryChange,
    items,
    onSelect,
    onSubmitQuery,
    emptyText = "No results",
    onBack,
}: Props) {
    const overlayRoot = useOverlayRoot();
    const focusReturn = useDialogFocusReturn();
    const [selected, setSelected] = React.useState(0);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const listRef = React.useRef<HTMLDivElement>(null);
    const showInput = query !== undefined && onQueryChange !== undefined;

    React.useEffect(() => {
        if (open) inputRef.current?.focus({ preventScroll: true });
    }, [title, open]);

    const listKey = items.map((item) => item.id).join("\n");

    React.useEffect(() => {
        setSelected(0);
    }, [open, query, listKey]);

    React.useEffect(() => {
        listRef.current?.children[selected]?.scrollIntoView?.({ block: "nearest" });
    }, [selected, listKey]);

    const confirm = (index = selected) => {
        const item = items[index];
        if (item) {
            onSelect(item);
            return;
        }
        if (onSubmitQuery && query?.trim()) {
            onSubmitQuery(query.trim());
        }
    };

    return (
        <Dialog.Root open={open} onOpenChange={onOpenChange}>
            <Dialog.Portal container={overlayRoot}>
                <Dialog.Overlay className={cn(SHAPE_OVERLAY_CLASS, "z-[200]")} />
                <Dialog.Content
                    className={cn(
                        SHAPE_OVERLAY_CONTENT_CLASS,
                        "absolute left-1/2 top-[14%] z-[201] w-[min(520px,calc(100%-2rem))] -translate-x-1/2 outline-none",
                    )}
                    aria-describedby={undefined}
                    onOpenAutoFocus={(event) => {
                        focusReturn.capture();
                        if (!inputRef.current) return;
                        event.preventDefault();
                        inputRef.current.focus({ preventScroll: true });
                    }}
                    onCloseAutoFocus={focusReturn.restore}
                    onEscapeKeyDown={(event) => {
                        if (!onBack) return;
                        event.preventDefault();
                        onBack();
                    }}
                    onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                            if (items.length === 0) return;
                            e.preventDefault();
                            const delta = e.key === "ArrowDown" ? 1 : -1;
                            const index = (selected + delta + items.length) % items.length;
                            setSelected(index);
                            if (e.target !== inputRef.current) {
                                (listRef.current?.children[index] as HTMLButtonElement | undefined)?.focus();
                            }
                        } else if (e.key === "Enter") {
                            if (e.target instanceof HTMLButtonElement) return;
                            e.preventDefault();
                            if (onSubmitQuery && query?.trim()) {
                                onSubmitQuery(query.trim());
                            } else {
                                confirm();
                            }
                        }
                    }}
                >
                    <Dialog.Title className="sr-only">{title || placeholder || "Quick pick"}</Dialog.Title>
                    <Dialog.Description className="sr-only">
                        {placeholder || "Select an option"}
                    </Dialog.Description>
                    <div className={cn(SHAPE_MODAL_PANEL_CLASS, "overflow-hidden p-1.5")}>
                        {title || onBack ? (
                            <div className="flex items-center gap-2 px-2.5 py-1.5">
                                {onBack ? (
                                    <button
                                        type="button"
                                        onClick={onBack}
                                        className="shrink-0 text-xs text-text-muted hover:text-text-primary"
                                    >
                                        Back
                                    </button>
                                ) : null}
                                {title ? (
                                    <div className="min-w-0 flex-1 truncate text-sm text-text-primary">
                                        {title}
                                    </div>
                                ) : null}
                            </div>
                        ) : null}
                        {showInput ? (
                            <div className="px-2 pb-1.5 pt-1">
                                <input
                                    ref={inputRef}
                                    value={query}
                                    onChange={(e) => onQueryChange(e.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Backspace" && !event.nativeEvent.isComposing && !query && onBack) {
                                            event.preventDefault();
                                            onBack();
                                        }
                                    }}
                                    placeholder={placeholder}
                                    className="w-full rounded-sm bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted focus-visible:ring-1 focus-visible:ring-border-focus"
                                    aria-label={placeholder}
                                />
                            </div>
                        ) : placeholder && !title ? (
                            <div className="px-2.5 py-2 text-sm text-text-muted">{placeholder}</div>
                        ) : title && placeholder ? (
                            <div className="px-2.5 pb-2 text-sm text-text-muted">{placeholder}</div>
                        ) : null}

                        <div ref={listRef} className="max-h-[min(320px,50vh)] overflow-y-auto custom-scrollbar">
                            {items.length === 0 ? (
                                <div className="px-2.5 py-3 text-sm text-text-muted" role="status">{emptyText}</div>
                            ) : (
                                items.map((item, index) => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onMouseEnter={() => setSelected(index)}
                                        onFocus={() => setSelected(index)}
                                        onClick={() => confirm(index)}
                                        className={cn(
                                            "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm",
                                            index === selected
                                                ? "bg-panel-hover text-text-primary"
                                                : "text-text-secondary hover:bg-panel-hover/60",
                                        )}
                                    >
                                        {item.iconNode ? (
                                            <span className="flex size-4 shrink-0 items-center justify-center">
                                                {item.iconNode}
                                            </span>
                                        ) : item.icon ? (
                                            <Icon
                                                icon={item.icon}
                                                className="shrink-0 text-text-muted"
                                            />
                                        ) : null}
                                        <span className="min-w-0 flex-1 truncate font-medium text-text-primary">
                                            {item.label}
                                            {item.description ? (
                                                <span className="ml-2 font-normal text-text-muted">
                                                    {item.description}
                                                </span>
                                            ) : null}
                                        </span>
                                        {item.hint ? (
                                            <span className="shrink-0 text-xs text-text-muted">
                                                {item.hint}
                                            </span>
                                        ) : null}
                                    </button>
                                ))
                            )}
                        </div>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
