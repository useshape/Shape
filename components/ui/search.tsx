"use client";

import { ArrowSync20Regular } from "@fluentui/react-icons/headless/svg/arrow-sync";
import { Dismiss20Regular } from "@fluentui/react-icons/headless/svg/dismiss";
import { Search20Regular } from "@fluentui/react-icons/headless/svg/search";


import * as React from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

import { cn } from "@/lib/utils";

export type SearchInputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "size"> & {
    /** Spinner on the right while results load (search-by-type). */
    isLoading?: boolean;
    /** Icon + field only — no chrome. Command palette / menu filters. */
    borderless?: boolean;
    /** Fade the list under a sticky dropdown search so the edge isn’t a hard cut. */
    stickyFade?: boolean;
    /** Hide the leading search glyph. */
    hideIcon?: boolean;
    clearable?: boolean;
    onClear?: () => void;
};

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
    (
        {
            className,
            value,
            defaultValue,
            onChange,
            disabled,
            isLoading = false,
            borderless = false,
            stickyFade,
            hideIcon = false,
            clearable = true,
            onClear,
            placeholder = "Search",
            "aria-label": ariaLabel,
            ...props
        },
        ref,
    ) => {
        const innerRef = React.useRef<HTMLInputElement>(null);
        const isControlled = value !== undefined;
        const [uncontrolled, setUncontrolled] = React.useState(
            defaultValue != null ? String(defaultValue) : "",
        );
        const current = isControlled ? String(value ?? "") : uncontrolled;
        const showClear = clearable && current.length > 0 && !disabled && !isLoading;

        const setRefs = React.useCallback(
            (node: HTMLInputElement | null) => {
                innerRef.current = node;
                if (typeof ref === "function") ref(node);
                else if (ref) ref.current = node;
            },
            [ref],
        );

        const changeTo = (next: string) => {
            if (!isControlled) setUncontrolled(next);
            const el = innerRef.current;
            if (el) {
                const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
                desc?.set?.call(el, next);
            }
            onChange?.({
                target: { value: next },
                currentTarget: el ?? { value: next },
            } as React.ChangeEvent<HTMLInputElement>);
        };

        const fade = stickyFade ?? borderless;

        return (
            <div
                data-dropdown-search={fade ? "" : undefined}
                className={cn(
                    "relative flex min-w-0 items-center",
                    fade && "sticky top-0 z-10 border-b border-border bg-surface-5",
                    !borderless && "h-chrome",
                    className,
                )}
            >
                {hideIcon ? null : (
                <Icon
                    icon={Search20Regular}
                    className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 [--icon-size:14px] text-input-placeholder"
                />
                )}
                <input
                    {...props}
                    ref={setRefs}
                    type="search"
                    disabled={disabled}
                    placeholder={placeholder}
                    aria-label={ariaLabel ?? placeholder}
                    value={isControlled ? current : undefined}
                    defaultValue={isControlled ? undefined : defaultValue}
                    onChange={(e) => {
                        if (!isControlled) setUncontrolled(e.target.value);
                        onChange?.(e);
                    }}
                    className={cn(
                        "w-full min-w-0 text-sm font-normal text-text-primary outline-none",
                        "placeholder:text-input-placeholder",
                        "transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)]",
                        "disabled:cursor-not-allowed disabled:opacity-50",
                        "[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden [&::-webkit-search-results-button]:hidden",
                        borderless
                            ? cn(
                                  "h-11 rounded-none border-0 bg-transparent! py-0 pr-8 leading-9 shadow-none focus-visible:ring-0",
                                  hideIcon ? "pl-3" : "pl-8",
                              )
                            : cn(
                                  "h-full squircle-2xl border border-input-border bg-input-bg py-0 pl-8 pr-8",
                                  "focus-visible:border-border-focus focus-visible:ring-1 focus-visible:ring-border-focus",
                              ),
                        className,
                    )}
                />
                <div className="absolute right-1 z-10 flex h-full items-center">
                    {isLoading ? (
                        <Icon
                            icon={ArrowSync20Regular}
                            className="mr-1.5 animate-spin text-input-placeholder"
                        />
                    ) : showClear ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="hover:bg-transparent"
                            aria-label="Clear"
                            tabIndex={-1}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                                changeTo("");
                                onClear?.();
                                innerRef.current?.focus();
                            }}
                        >
                            <Icon icon={Dismiss20Regular} />
                        </Button>
                    ) : null}
                </div>
            </div>
        );
    },
);

SearchInput.displayName = "SearchInput";
