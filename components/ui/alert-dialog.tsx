"use client";

import * as React from "react";
import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import { cn } from "@/lib/utils";
import { SHAPE_MODAL_PANEL_CLASS, SHAPE_OVERLAY_CLASS, SHAPE_OVERLAY_CONTENT_CLASS } from "@/lib/ui/modal-overlay";
import { useDialogFocusReturn, useOverlayRoot } from "@/lib/ui/overlay-root";

const AlertDialog = AlertDialogPrimitive.Root;
const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
const AlertDialogPortal = AlertDialogPrimitive.Portal;
const dialogButtonClass =
    "inline-flex h-9 shrink-0 items-center justify-center rounded-full px-4 text-sm font-medium outline-none";

const AlertDialogAction = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Action>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Action> & {
        variant?: "primary" | "danger";
    }
>(({ className, asChild, variant = "primary", ...props }, ref) => (
    <AlertDialogPrimitive.Action
        ref={ref}
        asChild={asChild}
        className={cn(
            !asChild && dialogButtonClass,
            !asChild && variant === "primary" && "bg-white text-black hover:bg-white/90",
            !asChild && variant === "danger" && "bg-error text-white hover:bg-error/90",
            className,
        )}
        {...props}
    />
));
AlertDialogAction.displayName = AlertDialogPrimitive.Action.displayName;

const AlertDialogCancel = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Cancel>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Cancel>
>(({ className, asChild, ...props }, ref) => (
    <AlertDialogPrimitive.Cancel
        ref={ref}
        asChild={asChild}
        data-alert-dialog-cancel=""
        className={cn(
            !asChild && dialogButtonClass,
            !asChild && "bg-surface-3 text-text-primary hover:bg-white/10",
            className,
        )}
        {...props}
    />
));
AlertDialogCancel.displayName = AlertDialogPrimitive.Cancel.displayName;

const AlertDialogOverlay = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Overlay>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
    <AlertDialogPrimitive.Overlay
        ref={ref}
        className={cn(SHAPE_OVERLAY_CLASS, className)}
        {...props}
    />
));
AlertDialogOverlay.displayName = AlertDialogPrimitive.Overlay.displayName;

const AlertDialogContent = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Content>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Content> & {
        /** Max width utility, e.g. max-w-[440px] */
        sizeClassName?: string;
    }
>(({ className, sizeClassName = "max-w-[440px]", children, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
    const overlayRoot = useOverlayRoot();
    const focusReturn = useDialogFocusReturn();
    return (
    <AlertDialogPortal container={overlayRoot}>
        <AlertDialogOverlay />
        <AlertDialogPrimitive.Content
            ref={ref}
            className={cn(
                SHAPE_OVERLAY_CONTENT_CLASS,
                SHAPE_MODAL_PANEL_CLASS,
                "absolute top-1/2 left-1/2 z-1001 max-h-[min(40rem,calc(100dvh-3rem))] w-[min(100%,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-x-hidden overflow-y-auto p-0",
                sizeClassName,
                className,
            )}
            onOpenAutoFocus={(event) => {
                focusReturn.capture();
                onOpenAutoFocus?.(event);
                const dialog = event.currentTarget;
                if (event.defaultPrevented || !(dialog instanceof HTMLElement)) return;
                if (!dialog.querySelector("[data-alert-dialog-cancel]:not(:disabled)")) {
                    event.preventDefault();
                    dialog.focus({ preventScroll: true });
                }
            }}
            onCloseAutoFocus={(event) => {
                onCloseAutoFocus?.(event);
                focusReturn.restore(event);
            }}
            {...props}
        >
            {children}
        </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
    );
});
AlertDialogContent.displayName = AlertDialogPrimitive.Content.displayName;

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
    return <div className={cn("flex flex-col gap-1.5 px-5 pt-5", className)} {...props} />;
}

function AlertDialogBody({ className, ...props }: React.ComponentProps<"div">) {
    return <div className={cn("space-y-3 px-5 pt-3", className)} {...props} />;
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
    return (
        <div className={cn("flex flex-wrap items-center justify-end gap-2 px-5 pt-4 pb-5", className)} {...props} />
    );
}

const AlertDialogTitle = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Title>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Title>
>(({ className, ...props }, ref) => (
    <AlertDialogPrimitive.Title
        ref={ref}
        className={cn("text-base font-medium leading-snug text-text-primary", className)}
        {...props}
    />
));
AlertDialogTitle.displayName = AlertDialogPrimitive.Title.displayName;

const AlertDialogDescription = React.forwardRef<
    React.ElementRef<typeof AlertDialogPrimitive.Description>,
    React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Description>
>(({ className, ...props }, ref) => (
    <AlertDialogPrimitive.Description
        ref={ref}
        className={cn("text-sm leading-5 text-text-muted", className)}
        {...props}
    />
));
AlertDialogDescription.displayName = AlertDialogPrimitive.Description.displayName;

export {
    AlertDialog,
    AlertDialogTrigger,
    AlertDialogPortal,
    AlertDialogOverlay,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogBody,
    AlertDialogFooter,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogAction,
    AlertDialogCancel,
};
