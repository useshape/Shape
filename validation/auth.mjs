import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SESSION_PATH = path.join(HERE, ".session.json");
const API_BASE = (
  process.env.NEXT_PUBLIC_SHAPE_WEBSITE_URL || "https://www.useshape.org"
).replace(/\/$/, "");
const CLIENT_ID = "shape-desktop";
const REDIRECT_URI = "shape://auth/callback";
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

export function sessionPath() {
  return SESSION_PATH;
}

function b64url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function pkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function loadSession() {
  try {
    const raw = JSON.parse(await fs.readFile(SESSION_PATH, "utf8"));
    if (raw?.accessToken) return raw;
  } catch {
    /* missing */
  }
  return null;
}

async function saveSession(session) {
  await fs.writeFile(SESSION_PATH, JSON.stringify(session, null, 2), "utf8");
}

function extractHexToken(buf, key) {
  const tryFind = (haystack, needle) => {
    let from = 0;
    let found = null;
    while (from < haystack.length) {
      const idx = haystack.indexOf(needle, from);
      if (idx < 0) break;
      const window = haystack.slice(idx, idx + 1200);
      const match = window.match(/[a-f0-9]{64}/i);
      if (match) found = match[0];
      from = idx + needle.length;
    }
    return found;
  };
  return (
    tryFind(buf.toString("latin1"), key) ||
    tryFind(buf.toString("utf16le"), key)
  );
}

async function tokenFromWebView() {
  const dir = path.join(
    process.env.LOCALAPPDATA || "",
    "com.shape.app",
    "EBWebView",
    "Default",
    "Local Storage",
    "leveldb",
  );
  let entries = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return null;
  }
  let access = null;
  let refresh = null;
  for (const name of entries) {
    if (!name.endsWith(".log") && !name.endsWith(".ldb")) continue;
    const buf = await fs.readFile(path.join(dir, name));
    access = extractHexToken(buf, "shape-auth-token") || access;
    refresh = extractHexToken(buf, "shape-auth-refresh-token") || refresh;
  }
  if (!access && !refresh) return null;
  return { accessToken: access, refreshToken: refresh, source: "webview" };
}

async function refreshAccess(refreshToken) {
  const res = await fetch(`${API_BASE}/api/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || `Refresh failed (${res.status})`);
  }
  return data;
}

function openBrowser(url) {
  return new Promise((resolve, reject) => {
    const cmd =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : process.platform === "darwin"
          ? ["open", [url]]
          : ["xdg-open", [url]];
    execFile(cmd[0], cmd[1], (err) => (err ? reject(err) : resolve()));
  });
}

export async function loginWithOAuth() {
  const state = randomUUID();
  const { verifier, challenge } = pkce();
  const authorize = new URL(`${API_BASE}/oauth/authorize`);
  authorize.searchParams.set("client_id", CLIENT_ID);
  authorize.searchParams.set("redirect_uri", REDIRECT_URI);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("scope", "account:read usage:write billing:read");
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  const login = new URL(`${API_BASE}/login`);
  login.searchParams.set(
    "callbackUrl",
    `${authorize.pathname}${authorize.search}`,
  );
  console.error("Sign in in your browser. Waiting for Shape Cloud…");
  console.error(login.toString());
  await openBrowser(login.toString());

  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  let delay = 1000;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${API_BASE}/api/oauth/poll?state=${encodeURIComponent(state)}`,
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ready && data.code) {
      const tokenRes = await fetch(`${API_BASE}/api/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code: data.code,
          redirect_uri: REDIRECT_URI,
          client_id: CLIENT_ID,
          code_verifier: verifier,
        }),
      });
      const tokens = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        throw new Error(
          tokens.error || tokens.message || `Token exchange failed (${tokenRes.status})`,
        );
      }
      const session = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        source: "oauth",
      };
      await saveSession(session);
      console.error("Signed in.");
      return session;
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay + 500, 8000);
  }
  throw new Error("Sign-in timed out.");
}

async function accessTokenWorks(accessToken) {
  if (!accessToken) return false;
  const res = await fetch(`${API_BASE}/api/account`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => null);
  return Boolean(res?.ok);
}

function debugPort() {
  return new Promise((resolve) => {
    execFile(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name = 'msedgewebview2.exe'\" | ForEach-Object { if ($_.CommandLine -match 'remote-debugging-port=(\\d+)') { $Matches[1] } }",
      ],
      { timeout: 8000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const port = String(stdout)
          .split(/\s+/)
          .find((part) => /^\d+$/.test(part));
        resolve(port || null);
      },
    );
  });
}

/** Refresh replaces the desktop token. Put the new pair back before the app retries. */
async function pushSessionToOpenApp(session) {
  if (!session?.accessToken || !session?.refreshToken) return false;
  const port = await debugPort();
  if (!port) return false;
  try {
    const pages = await (
      await fetch(`http://127.0.0.1:${port}/json/list`, {
        headers: { Origin: `http://127.0.0.1:${port}` },
      })
    ).json();
    const page = pages.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
    if (!page) return false;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const expression = `localStorage.setItem("shape-auth-token", ${JSON.stringify(session.accessToken)}); localStorage.setItem("shape-auth-refresh-token", ${JSON.stringify(session.refreshToken)}); location.reload(); true`;
    await new Promise((resolve) => {
      const onMsg = (event) => {
        const data = JSON.parse(event.data);
        if (data.id !== 1) return;
        ws.removeEventListener("message", onMsg);
        resolve();
      };
      ws.addEventListener("message", onMsg);
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    });
    ws.close();
    return true;
  } catch {
    return false;
  }
}

async function adopt(refreshToken, source) {
  const rotated = await refreshAccess(refreshToken);
  const session = {
    accessToken: rotated.accessToken,
    refreshToken: rotated.refreshToken || refreshToken,
    source,
  };
  await saveSession(session);
  await pushSessionToOpenApp(session);
  return session;
}

/** The open app wiped its copy after a stolen refresh. Put the saved pair back. */
export async function restoreDesktopSession() {
  const saved = await loadSession();
  if (!saved?.accessToken || !saved?.refreshToken) return "no-session";
  if (!(await accessTokenWorks(saved.accessToken))) return "session-rejected";
  return (await pushSessionToOpenApp(saved)) ? "restored" : "app-not-open";
}

export async function resolveToken({ forceLogin = false } = {}) {
  if (!forceLogin) {
    const env = process.env.SHAPE_ACCESS_TOKEN?.trim();
    if (env) return { accessToken: env, source: "env" };

    const saved = await loadSession();
    // A working access token must be reused. Refresh rotates the hash and signs the desktop out.
    if (saved?.accessToken && (await accessTokenWorks(saved.accessToken))) {
      return { ...saved, source: saved.source || "saved" };
    }
    if (saved?.refreshToken) {
      try {
        return await adopt(saved.refreshToken, "refresh");
      } catch {
        // A dead saved token used to win here and the desktop sign-in was never tried.
      }
    }

    const webview = await tokenFromWebView();
    if (webview?.accessToken && (await accessTokenWorks(webview.accessToken))) {
      const session = { ...webview, source: "webview" };
      await saveSession(session);
      return session;
    }
    if (webview?.refreshToken && webview.refreshToken !== saved?.refreshToken) {
      try {
        return await adopt(webview.refreshToken, "webview-refresh");
      } catch {
        /* try the saved access token below */
      }
    }
    if (saved?.accessToken) return saved;
  }
  return loginWithOAuth();
}
