"use client";

import * as Sentry from "@sentry/react";
import { sentryBeforeSend } from "@/lib/diagnostics/scrub";
import { getSettings } from "@/lib/settings";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

function tracesSampler(ctx: { name?: string; inheritOrSampleWith: (rate: number) => number }) {
  if (!getSettings().privacy.telemetryEnabled) return 0;
  const name = (ctx.name ?? "").toLowerCase();
  if (name.includes("/sentry-tunnel") || name.includes("/api/telemetry")) return 0;
  return ctx.inheritOrSampleWith(process.env.NODE_ENV === "production" ? 0.15 : 0.05);
}

export function initDesktopSentry() {
  if (!dsn || typeof window === "undefined") return;
  Sentry.init({
    dsn,
    debug: false,
    tracesSampler,
    integrations: (defaults) => defaults.filter((integration) => integration.name !== "BrowserSession"),
    sendClientReports: false,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_SHAPE_RELEASE ?? `shape-desktop@${process.env.npm_package_version ?? "0"}`,
    initialScope: {
      tags: { source: "desktop" },
    },
    ignoreErrors: ["ResizeObserver loop", "AbortError", "Failed to fetch"],
    beforeSend(event) {
      if (!getSettings().privacy.telemetryEnabled) return null;
      event.tags = { ...event.tags, source: "desktop" };
      return sentryBeforeSend(event);
    },
    beforeSendTransaction(event) {
      return getSettings().privacy.telemetryEnabled ? event : null;
    },
  });
}

export function lastSentryEventId(): string | undefined {
  return Sentry.lastEventId();
}
