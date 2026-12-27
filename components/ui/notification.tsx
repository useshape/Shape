"use client";

import { CloseSmall } from "@coolicons/react";



import * as React from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui/icon";

import { cn } from "@/lib/utils";
import { notificationStore, useNotifications, type Notification } from "@/features/notifications";
import { errorDocsUrl } from "@/lib/errors/catalog";
import { commands } from "@/lib/backend";
import { Button } from "./button";
import { Tooltip } from "./tooltip";

export const TOAST_AUTO_HIDE_MS = 5500;
const TOAST_EXIT_MS = 220;
export const TOAST_STACK_CLASS =
    "pointer-events-none fixed bottom-4 right-4 z-notification w-[min(360px,calc(100vw-24px))] outline-none";

function openNotificationTarget(notification: Notification) {
    if (notification.code != null) {
        void commands.openUrlExternal(errorDocsUrl(notification.code));
    }
}

function ToastCard({
    notification,
    leaving,
    onDismiss,
}: {
    notification: Notification;
    leaving: boolean;
    onDismiss: () => void;
}) {
    const autoHideMs = notification.autoHide === false ? null : TOAST_AUTO_HIDE_MS;
    const [entered, setEntered] = React.useState(false);
    const [barOn, setBarOn] = React.useState(false);

    React.useEffect(() => {
        const frame = window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
                setEntered(true);
                setBarOn(true);
            });
        });
        return () => window.cancelAnimationFrame(frame);
    }, []);

    React.useEffect(() => {
        if (!autoHideMs) return;
        const timer = window.setTimeout(onDismiss, autoHideMs);
        return () => window.clearTimeout(timer);
    }, [autoHideMs, onDismiss]);

    const clickable = notification.code != null;

    return (
        <div
            className={cn(
                "shape-toast pointer-events-auto relative w-full overflow-hidden squircle-2xl border border-border-subtle bg-surface-3 p-2 text-left shadow-lg",
                "transition-[opacity,transform,filter] duration-200 ease-[var(--ease-out)]",
                entered && !leaving
                    ? "scale-100 opacity-100 blur-0"
                    : "scale-95 opacity-0 blur-[2px]",
                clickable && "cursor-pointer",
            )}
            data-mounted={entered ? "true" : undefined}
            data-leaving={leaving ? "true" : undefined}
            role="status"
            aria-live={notification.type === "error" ? "assertive" : "polite"}
            title={[notification.message, notification.description].filter(Boolean).join("\n")}
            onClick={clickable ? () => openNotificationTarget(notification) : undefined}
            onKeyDown={
                clickable
                    ? (e) => {
                          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                              e.preventDefault();
                              openNotificationTarget(notification);
                          }
                      }
                    : undefined
            }
            tabIndex={clickable ? 0 : undefined}
        >
            <div className="flex items-center gap-2 pr-8">
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-text-primary">{notification.message}</p>
                    {notification.description ? (
                        <p className="text-sm text-text-muted">{notification.description}</p>
                    ) : null}
                </div>
                {notification.code != null ? (
                    <span className="shrink-0 text-sm text-text-muted">Error {notification.code}</span>
                ) : null}
            </div>
            <Tooltip content="Dismiss notification">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute top-1 right-1 size-7"
                    onClick={(e) => {
                        e.stopPropagation();
                        onDismiss();
                    }}
                    aria-label="Dismiss notification"
                >
                    <Icon icon={CloseSmall} />
                </Button>
            </Tooltip>
            {autoHideMs ? (
                <span
                    aria-hidden
                    className={cn(
                        "absolute inset-x-0 bottom-0 h-[3px] origin-left bg-accent",
                        "transition-transform ease-linear",
                        barOn ? "scale-x-0" : "scale-x-100",
                    )}
                    style={{ transitionDuration: `${autoHideMs}ms` }}
                />
            ) : null}
        </div>
    );
}

export function NotificationToasts() {
    const { notifications, toastIds } = useNotifications();
    const [mounted, setMounted] = React.useState(false);
    const [leavingId, setLeavingId] = React.useState<string | null>(null);

    React.useEffect(() => setMounted(true), []);

    const toasts = toastIds
        .map((id) => notifications.find((n) => n.id === id))
        .filter((n): n is Notification => Boolean(n));

    const dismiss = React.useCallback((id: string) => {
        setLeavingId(id);
        window.setTimeout(() => {
            notificationStore.dismissToast(id);
            setLeavingId((cur) => (cur === id ? null : cur));
        }, TOAST_EXIT_MS);
    }, []);

    if (!mounted || toasts.length === 0) return null;

    return createPortal(
        <div className={TOAST_STACK_CLASS} data-toast-stack="">
            <div className="flex flex-col gap-3">
                {toasts.map((notification) => (
                    <ToastCard
                        key={notification.id}
                        notification={notification}
                        leaving={leavingId === notification.id}
                        onDismiss={() => dismiss(notification.id)}
                    />
                ))}
            </div>
        </div>,
        document.body,
    );
}

export function NotificationProvider({ children }: { children: React.ReactNode }) {
    return (
        <>
            {children}
            <NotificationToasts />
        </>
    );
}
