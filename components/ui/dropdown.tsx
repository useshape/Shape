"use client";

import { Checkmark20Regular } from "@fluentui/react-icons/headless/svg/checkmark";
import { ChevronRight20Regular } from "@fluentui/react-icons/headless/svg/chevron-right";
import { Circle20Regular } from "@fluentui/react-icons/headless/svg/circle";


import * as React from "react";
import { Icon } from "./icon";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import * as MenubarPrimitive from "@radix-ui/react-menubar";


import { cn } from "@/lib/utils";
import { useOverlayRoot } from "@/lib/ui/overlay-root";

/**
 * Shared Styles & Helpers
 */

const itemClasses =
    "group relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1 text-sm outline-none transition-[background-color,color] duration-[var(--transition-fast)] ease-[var(--ease-out)] focus:bg-panel-hover focus:text-text-primary data-disabled:pointer-events-none data-disabled:opacity-50";
const containerClasses =
    "shape-popover-content pointer-events-auto z-dropdown overflow-hidden squircle-2xl border border-border-secondary bg-surface-5 text-text-primary shadow-md";
const shortcutClasses =
    "ml-auto shrink-0 pr-1 text-sm text-text-muted group-focus:text-text-primary";
/** Inset so rows and the panel sit off the edges. */
const menuInsetClasses = "p-1.5";
const menuCollisionPadding = 8;
/** Hover growth stops here so a very long label cannot stretch the menu. */
const MENU_HOVER_MAX = 440;
const MENU_ITEM_SELECTOR = '[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]';

function truncatedLabels(item: HTMLElement): HTMLElement[] {
    const labels: HTMLElement[] = [];
    if (item.classList.contains("truncate")) labels.push(item);
    item.querySelectorAll(".truncate").forEach((node) => {
        if (node instanceof HTMLElement) labels.push(node);
    });
    return labels;
}

/** Overflow scrim — GitLab-style fade when the panel can scroll. */
function DropdownScrollScrim({ side, visible }: { side: "up" | "down"; visible: boolean }) {
    return (
        <div
            className={cn(
                "pointer-events-none absolute inset-x-0 z-20 h-6 transition-opacity duration-200",
                side === "up" ? "top-0 bg-linear-to-b from-sidebar to-transparent" : "bottom-0 bg-linear-to-t from-sidebar to-transparent",
                visible ? "opacity-100" : "opacity-0",
            )}
            aria-hidden
        />
    );
}

function DropdownScrollArea({
    className,
    children,
}: {
    className?: string;
    children: React.ReactNode;
}) {
    const ref = React.useRef<HTMLDivElement>(null);
    const hoverItem = React.useRef<HTMLElement | null>(null);
    const baseWidth = React.useRef<number | null>(null);
    const [canUp, setCanUp] = React.useState(false);
    const [canDown, setCanDown] = React.useState(false);

    const [hasStickySearch, setHasStickySearch] = React.useState(false);

    const update = React.useCallback(() => {
        const el = ref.current;
        if (!el) return;
        const { scrollTop, scrollHeight, clientHeight } = el;
        const overflow = scrollHeight > clientHeight + 1;
        setCanUp(overflow && scrollTop > 2);
        setCanDown(overflow && scrollTop + clientHeight < scrollHeight - 2);
        setHasStickySearch(!!el.querySelector("[data-dropdown-search]"));
    }, []);

    React.useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        update();
        const ro = new ResizeObserver(() => update());
        ro.observe(el);
        const mo = new MutationObserver(() => update());
        mo.observe(el, { childList: true, subtree: true });
        return () => {
            ro.disconnect();
            mo.disconnect();
        };
    }, [update, children]);

    const fitHoveredItem = React.useCallback((item: HTMLElement | null) => {
        const panel = ref.current?.closest(".shape-popover-content");
        if (!(panel instanceof HTMLElement)) return;
        if (item && item === hoverItem.current) return;
        hoverItem.current = item;
        if (baseWidth.current == null) baseWidth.current = panel.getBoundingClientRect().width;
        const base = baseWidth.current;
        const current = panel.getBoundingClientRect().width;
        let fit = base;
        if (item) {
            for (const label of truncatedLabels(item)) {
                const delta = label.scrollWidth - label.clientWidth;
                fit = Math.max(fit, current + delta + (delta > 2 ? 12 : 0));
            }
        }
        const room = window.innerWidth - panel.getBoundingClientRect().left - 12;
        const target = Math.min(Math.max(base, fit), MENU_HOVER_MAX, Math.max(base, room));
        if (target <= base + 1) {
            if (!panel.style.width) return;
            panel.style.transition = "width 160ms var(--ease-out)";
            panel.style.width = `${Math.ceil(base)}px`;
            const clear = () => {
                if (panel.getBoundingClientRect().width > base + 2) return;
                panel.style.width = "";
                panel.style.maxWidth = "";
                panel.style.transition = "";
            };
            panel.addEventListener("transitionend", clear, { once: true });
            return;
        }
        panel.style.transition = "width 160ms var(--ease-out)";
        panel.style.maxWidth = `${Math.ceil(target)}px`;
        panel.style.width = `${Math.ceil(target)}px`;
    }, []);

    const itemFromEvent = (target: EventTarget | null) => {
        if (!(target instanceof Element)) return null;
        const item = target.closest(MENU_ITEM_SELECTOR);
        return item instanceof HTMLElement && ref.current?.contains(item) ? item : null;
    };

    return (
        <div className="relative min-h-0">
            <DropdownScrollScrim side="up" visible={canUp && !hasStickySearch} />
            <div
                ref={ref}
                onScroll={update}
                onPointerOver={(event) => fitHoveredItem(itemFromEvent(event.target))}
                onPointerOut={(event) => {
                    const next = event.relatedTarget;
                    if (next instanceof Node && ref.current?.contains(next)) {
                        fitHoveredItem(itemFromEvent(next));
                        return;
                    }
                    fitHoveredItem(null);
                }}
                onFocus={(event) => fitHoveredItem(itemFromEvent(event.target))}
                onBlur={(event) => {
                    if (!itemFromEvent(event.relatedTarget)) fitHoveredItem(null);
                }}
                className={cn(
                    "overflow-y-auto no-scrollbar dropdown-menu-scroll",
                    className,
                    menuInsetClasses,
                )}
            >
                {children}
            </div>
            <DropdownScrollScrim side="down" visible={canDown} />
        </div>
    );
}

/**
 * Dropdown Menu Components
 */

const DropdownMenu = DropdownMenuPrimitive.Root;

const DropdownMenuTrigger = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.Trigger>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Trigger>
>(({ onPointerDown, ...props }, ref) => (
    <DropdownMenuPrimitive.Trigger
        ref={ref}
        onPointerDown={(e) => {
            onPointerDown?.(e);
        }}
        {...props}
    />
));
DropdownMenuTrigger.displayName = DropdownMenuPrimitive.Trigger.displayName;
const DropdownMenuGroup = DropdownMenuPrimitive.Group;
const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
const DropdownMenuSub = DropdownMenuPrimitive.Sub;
const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

const DropdownMenuSubTrigger = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
        inset?: boolean;
    }
>(({ className, inset, children, ...props }, ref) => (
    <DropdownMenuPrimitive.SubTrigger
        ref={ref}
        className={cn(
            itemClasses,
            "data-[state=open]:bg-panel-hover",
            inset && "pl-7",
            className
        )}
        {...props}
    >
        {children}
        <Icon icon={ChevronRight20Regular} className="ml-auto"  />
    </DropdownMenuPrimitive.SubTrigger>
));
DropdownMenuSubTrigger.displayName = DropdownMenuPrimitive.SubTrigger.displayName;

const DropdownMenuSubContent = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, sideOffset = 4, collisionPadding = menuCollisionPadding, children, ...props }, ref) => {
    const overlayRoot = useOverlayRoot();
    return (
    <DropdownMenuPrimitive.Portal container={overlayRoot}>
        <DropdownMenuPrimitive.SubContent
            ref={ref}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            className={cn(
                containerClasses,
                "min-w-32 max-h-[var(--radix-dropdown-menu-sub-content-available-height,_80vh)] p-0",
            )}
            {...props}
        >
            <DropdownScrollArea
                className={cn(
                    "max-h-[var(--radix-dropdown-menu-sub-content-available-height,_80vh)]",
                    className,
                )}
            >
                {children}
            </DropdownScrollArea>
        </DropdownMenuPrimitive.SubContent>
    </DropdownMenuPrimitive.Portal>
    );
});
DropdownMenuSubContent.displayName = DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuContent = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.Content>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content> & {
        portalled?: boolean;
    }
>(({ className, sideOffset = 4, align = "start", collisionPadding = menuCollisionPadding, children, portalled = true, ...props }, ref) => {
    const overlayRoot = useOverlayRoot();
    const content = (
        <DropdownMenuPrimitive.Content
            ref={ref}
            sideOffset={sideOffset}
            align={align}
            collisionPadding={collisionPadding}
            className={cn(
                containerClasses,
                "min-w-32 max-h-[var(--radix-dropdown-menu-content-available-height,_80vh)] p-0",
            )}
            {...props}
        >
            <DropdownScrollArea
                className={cn(
                    "max-h-[var(--radix-dropdown-menu-content-available-height,_80vh)]",
                    className,
                )}
            >
                {children}
            </DropdownScrollArea>
        </DropdownMenuPrimitive.Content>
    );
    if (!portalled) return content;
    return (
        <DropdownMenuPrimitive.Portal container={overlayRoot}>
            {content}
        </DropdownMenuPrimitive.Portal>
    );
});
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

const DropdownMenuItem = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.Item>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
        inset?: boolean;
        variant?: "destructive";
    }
>(({ className, inset, variant, ...props }, ref) => (
    <DropdownMenuPrimitive.Item
        ref={ref}
        className={cn(
            "group",
            itemClasses,
            inset && "pl-7",
            variant === "destructive" && "text-error focus:text-error",
            className,
        )}
        {...props}
    />
));
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

const DropdownMenuCheckboxItem = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>
>(({ className, children, checked, onSelect, ...props }, ref) => (
    <DropdownMenuPrimitive.CheckboxItem
        ref={ref}
        className={cn(itemClasses, "pr-1", className)}
        checked={checked}
        onSelect={(e) => {
            onSelect?.(e);
            e.preventDefault();
        }}
        {...props}
    >
        <span className="min-w-0 flex-1 truncate">{children}</span>
        <span
            aria-hidden
            className={cn(
                "ml-3 flex h-[18px] w-8 shrink-0 items-center rounded-full p-0.5",
                checked ? "bg-accent" : "bg-white/16",
            )}
        >
            <span
                className={cn(
                    "size-3.5 rounded-full bg-white shadow-sm transition-transform duration-150",
                    checked ? "translate-x-3.5" : "translate-x-0",
                )}
            />
        </span>
    </DropdownMenuPrimitive.CheckboxItem>
));
DropdownMenuCheckboxItem.displayName = DropdownMenuPrimitive.CheckboxItem.displayName;

const DropdownMenuRadioItem = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(({ className, children, onSelect, ...props }, ref) => (
    <DropdownMenuPrimitive.RadioItem
        ref={ref}
        className={cn(itemClasses, "pr-1", className)}
        onSelect={(e) => {
            onSelect?.(e);
            e.preventDefault();
        }}
        {...props}
    >
        <span className="flex w-4 shrink-0 items-center justify-center">
            <DropdownMenuPrimitive.ItemIndicator>
                <Icon icon={Circle20Regular}  className="size-[8px]"  />
            </DropdownMenuPrimitive.ItemIndicator>
        </span>
        {children}
    </DropdownMenuPrimitive.RadioItem>
));
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

const DropdownMenuLabel = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.Label>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
        inset?: boolean;
    }
>(({ className, inset, ...props }, ref) => (
    <DropdownMenuPrimitive.Label
        ref={ref}
        className={cn(
            "mx-0.5 px-2 py-1.5 text-xs font-medium text-text-muted",
            inset && "pl-7",
            className,
        )}
        {...props}
    />
));
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

const DropdownMenuSeparator = React.forwardRef<
    React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
    <DropdownMenuPrimitive.Separator
        ref={ref}
        className={cn("my-1 h-px bg-border-subtle", className)}
        {...props}
    />
));
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

const DropdownMenuShortcut = ({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
    <span className={cn(shortcutClasses, className)} {...props} />
);
DropdownMenuShortcut.displayName = "DropdownMenuShortcut";

const DropdownMenuNested = ({ children, open, onOpenChange }: { children: React.ReactNode, open?: boolean, onOpenChange?: (open: boolean) => void }) => {
    const [internalOpen, setInternalOpen] = React.useState(false);
    const isOpened = open !== undefined ? open : internalOpen;
    const setIsOpened = onOpenChange !== undefined ? onOpenChange : setInternalOpen;

    return (
        <div className="flex flex-col">
            {React.Children.map(children, (child) => {
                if (React.isValidElement(child)) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    return React.cloneElement(child as any, { isOpened, setIsOpened });
                }
                return child;
            })}
        </div>
    );
};

const DropdownMenuNestedTrigger = React.forwardRef<
    React.ElementRef<typeof DropdownMenuItem>,
    React.ComponentPropsWithoutRef<typeof DropdownMenuItem> & { isOpened?: boolean, setIsOpened?: (open: boolean) => void }
>(({ className, children, isOpened, setIsOpened, ...props }, ref) => (
    <DropdownMenuItem
        ref={ref}
        className={cn(className)}
        onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsOpened?.(!isOpened);
        }}
        {...props}
    >
        {children}
        <Icon icon={ChevronRight20Regular} className={cn("ml-auto transition-transform duration-200", isOpened && "rotate-90")}  />
    </DropdownMenuItem>
));
DropdownMenuNestedTrigger.displayName = "DropdownMenuNestedTrigger";

const DropdownMenuNestedContent = ({ children, isOpened }: { children: React.ReactNode, isOpened?: boolean }) => {
    return (
        <div
            className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-in-out",
                isOpened ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
            )}
        >
            <div className="overflow-hidden flex flex-col pl-1">
                {children}
            </div>
        </div>
    );
};

/**
 * Menubar Components (for Navigation/Titlebar)
 */

const MenubarMenu = ({
    onOpenChange,
    children,
    value,
}: {
    value?: string;
    children?: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
}) => {
    // Radix Menubar.Menu does not type or safely accept onOpenChange (spreading it
    // onto Menu.Root would overwrite the internal close handler). We accept the
    // prop for API compatibility and notify via a trigger data-state observer.
    const triggerRef = React.useRef<HTMLElement | null>(null);
    const onOpenChangeRef = React.useRef(onOpenChange);
    onOpenChangeRef.current = onOpenChange;
    const prevOpenRef = React.useRef(false);

    React.useEffect(() => {
        if (!onOpenChange) return;
        const el = triggerRef.current;
        if (!el) return;

        const sync = () => {
            const open = el.getAttribute("data-state") === "open";
            if (open !== prevOpenRef.current) {
                prevOpenRef.current = open;
                onOpenChangeRef.current?.(open);
            }
        };

        sync();
        const observer = new MutationObserver(sync);
        observer.observe(el, { attributes: true, attributeFilter: ["data-state"] });
        return () => observer.disconnect();
    }, [onOpenChange]);

    return (
        <MenubarPrimitive.Menu value={value}>
            {React.Children.map(children, (child) => {
                if (!React.isValidElement(child)) return child;
                // Attach ref to MenubarTrigger so we can observe data-state
                if (
                    child.type === MenubarTrigger ||
                    (typeof child.type === "object" &&
                        child.type !== null &&
                        "displayName" in child.type &&
                        (child.type as { displayName?: string }).displayName === MenubarTrigger.displayName)
                ) {
                    return React.cloneElement(child as React.ReactElement<{ ref?: React.Ref<HTMLElement> }>, {
                        ref: (node: HTMLElement | null) => {
                            triggerRef.current = node;
                            const existingRef = (child as React.ReactElement & { ref?: React.Ref<HTMLElement> }).ref;
                            if (typeof existingRef === "function") existingRef(node);
                            else if (existingRef && typeof existingRef === "object") {
                                (existingRef as React.MutableRefObject<HTMLElement | null>).current = node;
                            }
                        },
                    });
                }
                return child;
            })}
        </MenubarPrimitive.Menu>
    );
};
const MenubarGroup = MenubarPrimitive.Group;
const MenubarPortal = MenubarPrimitive.Portal;
const MenubarSub = MenubarPrimitive.Sub;
const MenubarRadioGroup = MenubarPrimitive.RadioGroup;

const Menubar = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Root>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Root>
>(({ className, ...props }, ref) => (
    <MenubarPrimitive.Root
        ref={ref}
        className={cn("flex h-[28px] items-center space-x-0.5 rounded-md bg-transparent p-xs", className)}
        {...props}
    />
));
Menubar.displayName = MenubarPrimitive.Root.displayName;

const MenubarTrigger = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Trigger>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Trigger>
>(({ className, onPointerDown, ...props }, ref) => (
    <MenubarPrimitive.Trigger
        ref={ref}
        onPointerDown={(e) => {
            e.stopPropagation();
            if (onPointerDown) onPointerDown(e);
        }}
        className={cn(
            "flex cursor-default select-none items-center rounded-md px-sm py-xs text-sm font-normal leading-none outline-none focus:bg-panel-hover focus:text-text-primary data-[state=open]:bg-panel-hover data-[state=open]:text-text-primary transition-colors duration-[var(--transition-fast)] ease-[var(--ease-out)]",
            className
        )}
        {...props}
    />
));
MenubarTrigger.displayName = MenubarPrimitive.Trigger.displayName;

const MenubarSubTrigger = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.SubTrigger>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.SubTrigger> & {
        inset?: boolean;
    }
>(({ className, inset, children, ...props }, ref) => (
    <MenubarPrimitive.SubTrigger
        ref={ref}
        className={cn(
            itemClasses,
            "focus:bg-panel-hover focus:text-text-primary data-[state=open]:bg-panel-hover data-[state=open]:text-text-primary",
            inset && "pl-7",
            className
        )}
        {...props}
    >
        {children}
        <Icon icon={ChevronRight20Regular} className="ml-auto"  />
    </MenubarPrimitive.SubTrigger>
));
MenubarSubTrigger.displayName = MenubarPrimitive.SubTrigger.displayName;

const MenubarSubContent = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.SubContent>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.SubContent>
>(({ className, sideOffset = 4, collisionPadding = menuCollisionPadding, ...props }, ref) => (
    <MenubarPrimitive.Portal>
        <MenubarPrimitive.SubContent
            ref={ref}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            className={cn(
                containerClasses,
                "min-w-32",
                menuInsetClasses,
                className,
            )}
            {...props}
        />
    </MenubarPrimitive.Portal>
));
MenubarSubContent.displayName = MenubarPrimitive.SubContent.displayName;

const MenubarContent = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Content>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Content>
>(({ className, alignOffset = -4, sideOffset = 4, collisionPadding = menuCollisionPadding, ...props }, ref) => (
    <MenubarPrimitive.Portal>
        <MenubarPrimitive.Content
            ref={ref}
            align="start"
            alignOffset={alignOffset}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            className={cn(
                containerClasses,
                "min-w-32",
                menuInsetClasses,
                className,
            )}
            {...props}
        />
    </MenubarPrimitive.Portal>
));
MenubarContent.displayName = MenubarPrimitive.Content.displayName;

const MenubarItem = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Item>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Item> & {
        inset?: boolean;
    }
>(({ className, inset, ...props }, ref) => (
    <MenubarPrimitive.Item
        ref={ref}
        className={cn("group", itemClasses, inset && "pl-7", className)}
        {...props}
    />
));
MenubarItem.displayName = MenubarPrimitive.Item.displayName;

const MenubarCheckboxItem = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.CheckboxItem>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.CheckboxItem>
>(({ className, children, checked, onSelect, ...props }, ref) => (
    <MenubarPrimitive.CheckboxItem
        ref={ref}
        className={cn(itemClasses, "pr-1", className)}
        checked={checked}
        onSelect={(e) => {
            onSelect?.(e);
            e.preventDefault();
        }}
        {...props}
    >
        <span className="flex w-4 shrink-0 items-center justify-center">
            <MenubarPrimitive.ItemIndicator>
                <Icon icon={Checkmark20Regular}   />
            </MenubarPrimitive.ItemIndicator>
        </span>
        {children}
    </MenubarPrimitive.CheckboxItem>
));
MenubarCheckboxItem.displayName = MenubarPrimitive.CheckboxItem.displayName;

const MenubarRadioItem = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.RadioItem>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.RadioItem>
>(({ className, children, onSelect, ...props }, ref) => (
    <MenubarPrimitive.RadioItem
        ref={ref}
        className={cn(itemClasses, "pr-1", className)}
        onSelect={(e) => {
            onSelect?.(e);
            e.preventDefault();
        }}
        {...props}
    >
        <span className="flex w-4 shrink-0 items-center justify-center">
            <MenubarPrimitive.ItemIndicator>
                <Icon icon={Circle20Regular}  className="size-[8px]"  />
            </MenubarPrimitive.ItemIndicator>
        </span>
        {children}
    </MenubarPrimitive.RadioItem>
));
MenubarRadioItem.displayName = MenubarPrimitive.RadioItem.displayName;

const MenubarLabel = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Label>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Label> & {
        inset?: boolean;
    }
>(({ className, inset, ...props }, ref) => (
    <MenubarPrimitive.Label
        ref={ref}
        className={cn(
            "mx-0.5 px-2 py-1.5 text-xs font-medium text-text-muted",
            inset && "pl-7",
            className,
        )}
        {...props}
    />
));
MenubarLabel.displayName = MenubarPrimitive.Label.displayName;

const MenubarSeparator = React.forwardRef<
    React.ElementRef<typeof MenubarPrimitive.Separator>,
    React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Separator>
>(({ className, ...props }, ref) => (
    <MenubarPrimitive.Separator
        ref={ref}
        className={cn("my-1 h-px bg-border-subtle", className)}
        {...props}
    />
));
MenubarSeparator.displayName = MenubarPrimitive.Separator.displayName;

const MenubarShortcut = ({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
    <span className={cn(shortcutClasses, className)} {...props} />
);
MenubarShortcut.displayName = "MenubarShortcut";

const MenubarNested = ({ children, open, onOpenChange }: { children: React.ReactNode, open?: boolean, onOpenChange?: (open: boolean) => void }) => {
    const [internalOpen, setInternalOpen] = React.useState(false);
    const isOpened = open !== undefined ? open : internalOpen;
    const setIsOpened = onOpenChange !== undefined ? onOpenChange : setInternalOpen;

    return (
        <div className="flex flex-col">
            {React.Children.map(children, (child) => {
                if (React.isValidElement(child)) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    return React.cloneElement(child as any, { isOpened, setIsOpened });
                }
                return child;
            })}
        </div>
    );
};

const MenubarNestedTrigger = React.forwardRef<
    React.ElementRef<typeof MenubarItem>,
    React.ComponentPropsWithoutRef<typeof MenubarItem> & { isOpened?: boolean, setIsOpened?: (open: boolean) => void }
>(({ className, children, isOpened, setIsOpened, ...props }, ref) => (
    <MenubarItem
        ref={ref}
        className={cn(className)}
        onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsOpened?.(!isOpened);
        }}
        {...props}
    >
        {children}
        <Icon icon={ChevronRight20Regular} className={cn("ml-auto transition-transform duration-200", isOpened && "rotate-90")}  />
    </MenubarItem>
));
MenubarNestedTrigger.displayName = "MenubarNestedTrigger";

const MenubarNestedContent = ({ children, isOpened }: { children: React.ReactNode, isOpened?: boolean }) => {
    return (
        <div
            className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-in-out",
                isOpened ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
            )}
        >
            <div className="overflow-hidden flex flex-col pl-1">
                {children}
            </div>
        </div>
    );
};

export {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuRadioItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuGroup,
    DropdownMenuPortal,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuRadioGroup,
    DropdownMenuNested,
    DropdownMenuNestedTrigger,
    DropdownMenuNestedContent,
    // Menubar Exports
    Menubar,
    MenubarMenu,
    MenubarTrigger,
    MenubarContent,
    MenubarItem,
    MenubarSeparator,
    MenubarLabel,
    MenubarCheckboxItem,
    MenubarRadioItem,
    MenubarPortal,
    MenubarShortcut,
    MenubarGroup,
    MenubarSub,
    MenubarSubContent,
    MenubarSubTrigger,
    MenubarRadioGroup,
    MenubarNested,
    MenubarNestedTrigger,
    MenubarNestedContent,
};

