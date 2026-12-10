"use client";

import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getSettings, type UpdateChannel } from "@/lib/settings";
import { isTauriRuntime } from "@/lib/window/tauri-window";

/** Packaged builds may download an update. The dev server must not install or relaunch. */
export function updatesApplyInThisProcess(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv === "production";
}

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; version: string; notes: string }
  | { kind: "downloading"; version: string; progress: number }
  | { kind: "ready"; version: string }
  | { kind: "upToDate" }
  | { kind: "error"; message: string };

type Listener = () => void;

let status: UpdateStatus = { kind: "idle" };
let pendingUpdate: Update | null = null;
let checking = false;
let installing = false;
let dismissedVersion: string | null = null;
const DISMISS_KEY = "shape-update-dismissed-version";
const listeners = new Set<Listener>();

function loadDismissedVersion(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function persistDismissedVersion(version: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (version) localStorage.setItem(DISMISS_KEY, version);
    else localStorage.removeItem(DISMISS_KEY);
  } catch {
    /* ignore */
  }
}

dismissedVersion = loadDismissedVersion();

function emit() {
  for (const l of listeners) l();
}

function setStatus(next: UpdateStatus) {
  status = next;
  emit();
}

export function getUpdateStatus(): UpdateStatus {
  return status;
}

/** Copy for Settings / dialogs. Never call an undownloaded update "ready to install". */
export function describeUpdateStatus(next: UpdateStatus): string {
  switch (next.kind) {
    case "checking":
      return "Checking…";
    case "available":
      return `${next.version} is available. Install it, then restart.`;
    case "downloading":
      return `Downloading ${next.version}… ${next.progress}%`;
    case "ready":
      return `${next.version} is downloaded. Restart Shape to finish.`;
    case "upToDate":
    case "idle":
      return "You're on the latest version.";
    case "error":
      return next.message;
  }
}

export function subscribeUpdateStatus(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Hide the titlebar chip until a newer version is published. */
export function dismissAvailableUpdate(): void {
  if (status.kind !== "available") return;
  dismissedVersion = status.version;
  persistDismissedVersion(status.version);
  pendingUpdate = null;
  setStatus({ kind: "idle" });
}

export async function checkForAppUpdates(options?: {
  silent?: boolean;
  force?: boolean;
  channel?: UpdateChannel;
}): Promise<UpdateStatus> {
  if (typeof window === "undefined") return status;
  if (!updatesApplyInThisProcess()) return status;
  if (!isTauriRuntime()) {
    if (!options?.silent) {
      setStatus({ kind: "error", message: "Updates are only available in the desktop app." });
    }
    return status;
  }

  const settings = getSettings().updates;
  if (!settings.autoUpdate && !options?.force) {
    return status;
  }

  if (checking) return status;
  checking = true;
  if (!options?.silent) setStatus({ kind: "checking" });

  try {
    const channel = options?.channel ?? settings.channel;
    if (options?.channel) {
      dismissedVersion = null;
      persistDismissedVersion(null);
    }
    const update = await check({
      headers: {
        "X-Shape-Update-Channel": channel,
      },
    });
    if (!update) {
      pendingUpdate = null;
      setStatus({ kind: "upToDate" });
      return status;
    }
    if (dismissedVersion && dismissedVersion === update.version) {
      pendingUpdate = null;
      setStatus({ kind: "idle" });
      return status;
    }
    if (dismissedVersion && dismissedVersion !== update.version) {
      dismissedVersion = null;
      persistDismissedVersion(null);
    }
    pendingUpdate = update;
    setStatus({
      kind: "available",
      version: update.version,
      notes: update.body ?? "",
    });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Update check failed";
    if (!options?.silent) {
      setStatus({ kind: "error", message });
      void import("@/lib/errors/catalog").then(({ notifyCatalogError, SHAPE_ERRORS }) => {
        notifyCatalogError(SHAPE_ERRORS.UPDATE_FAILED, message);
      });
    }
    return status;
  } finally {
    checking = false;
  }
}

export async function downloadAndInstallUpdate(): Promise<void> {
  if (!updatesApplyInThisProcess()) return;
  if (installing) return;
  installing = true;
  try {
    if (!pendingUpdate) {
      await checkForAppUpdates({ force: true });
    }
    const update = pendingUpdate;
    if (!update) {
      setStatus({ kind: "error", message: "No update available to install." });
      return;
    }

    setStatus({ kind: "downloading", version: update.version, progress: 0 });
    let downloaded = 0;
    let total = 0;

    await update.downloadAndInstall((event) => {
      if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
      } else if (event.event === "Progress") {
        downloaded += event.data.chunkLength;
        const progress = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
        setStatus({ kind: "downloading", version: update.version, progress });
      } else if (event.event === "Finished") {
        setStatus({ kind: "ready", version: update.version });
      }
    });

    setStatus({ kind: "ready", version: update.version });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Update install failed";
    setStatus({ kind: "error", message });
    void import("@/lib/errors/catalog").then(({ notifyCatalogError, SHAPE_ERRORS }) => {
      notifyCatalogError(SHAPE_ERRORS.UPDATE_FAILED, message);
    });
  } finally {
    installing = false;
  }
}

export async function relaunchToApplyUpdate(): Promise<void> {
  if (!updatesApplyInThisProcess()) return;
  await relaunch();
}

export async function installUpdateAndRelaunch(): Promise<void> {
  await downloadAndInstallUpdate();
  if (getUpdateStatus().kind === "ready") {
    await relaunchToApplyUpdate();
  }
}

let autoCheckStarted = false;

/** Start background update checks (call once from the main workbench). */
export function startAutoUpdateChecks(): () => void {
  if (!updatesApplyInThisProcess()) return () => {};
  if (autoCheckStarted || typeof window === "undefined") return () => {};
  autoCheckStarted = true;

  const run = () => {
    const settings = getSettings().updates;
    if (!settings.autoUpdate) return;
    void (async () => {
      const next = await checkForAppUpdates({ silent: true });
      if (next.kind === "available") {
        await downloadAndInstallUpdate();
      }
    })();
  };

  run();
  const id = window.setInterval(run, 4 * 60 * 60 * 1000);
  return () => {
    window.clearInterval(id);
    autoCheckStarted = false;
  };
}
