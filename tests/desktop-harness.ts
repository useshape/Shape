import type { Browser } from "@e2e-dev/web";

const account = {
  id: "user-audit",
  email: "audit@example.test",
  name: "Audit User",
  tier: "plus",
  creditsRemaining: 10,
  creditsIncluded: 20,
  freeAutoPercent: 3,
  currentPeriodEnd: null,
  imageUrl: null,
};

const catalogBody = {
  tiers: [],
  models: [
    {
      id: "openai/gpt-oss-20b",
      name: "GPT-OSS 20B",
      description: "",
      provider: "Free Models",
      inputCost: 0,
      cachedInputCost: 0,
      outputCost: 0,
      contextWindow: "1",
      releaseDate: "",
      minTier: "free",
    },
    {
      id: "openai/gpt-4o",
      name: "GPT-4o",
      description: "",
      provider: "OpenAI",
      inputCost: 1,
      cachedInputCost: 0,
      outputCost: 1,
      contextWindow: "1",
      releaseDate: "",
      minTier: "plus",
    },
  ],
  providerOrder: ["Free Models", "OpenAI"],
  freeTierModelIds: ["openai/gpt-oss-20b"],
  defaultEnabledModelIds: ["openai/gpt-oss-20b"],
  userTier: "plus",
  allowedModelIds: ["openai/gpt-oss-20b", "openai/gpt-4o"],
};

type DesktopSessionSeed = { tier?: "free" | "plus"; composerModel?: string };

/** Signed-in session against mocked local APIs. Does not create a user or send a chat. */
export async function openDesktopSession(
  browser: Pick<Browser, "addInitScript" | "route">,
  failFileListing = false,
  seed: DesktopSessionSeed = {},
) {
  await browser.route("http://localhost:3000/api/**", (route) => route.fulfill({ status: 204, body: "" }));
  await browser.addInitScript(({ failFileListing, seed }) => {
    if (location.origin === "null") return;
    localStorage.setItem("shape-auth-token", "e2e-audit-token");
    localStorage.setItem("shape-auth-refresh-token", "e2e-refresh");
    localStorage.setItem("shape-auth-profile", JSON.stringify({
      userId: "user-audit",
      email: "audit@example.test",
      name: "Audit User",
      tier: seed.tier ?? "plus",
      creditsRemaining: 10,
      creditsIncluded: 20,
      freeAutoPercent: 3,
      currentPeriodEnd: null,
      imageUrl: null,
      cachedAt: Date.now(),
    }));
    if (seed.composerModel && !sessionStorage.getItem("shape-e2e-seeded-composer-model")) {
      localStorage.setItem("shape-composer", JSON.stringify({ model: seed.composerModel }));
      sessionStorage.setItem("shape-e2e-seeded-composer-model", "1");
    }
    const holder = globalThis as typeof globalThis & {
      __shapeProjectState?: {
        currentState: { project_path: string; open_files: []; active_file: null };
        subscribers: Set<() => void>;
        initialized: boolean;
      };
    };
    holder.__shapeProjectState = {
      currentState: {
        project_path: "C:\\Users\\User\\Desktop\\shape-monorepo\\shape",
        open_files: [],
        active_file: null,
      },
      subscribers: new Set(),
      initialized: true,
    };
    const project = holder.__shapeProjectState.currentState;
    let handlerId = 0;
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback: () => ++handlerId,
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          switch (command) {
            case "plugin:event|listen":
              return handlerId;
            case "plugin:window|get_all_windows":
              return ["main"];
            case "get_project_state":
              return project;
            case "get_chat_title":
              return "New Chat";
            case "read_file":
              return "Example file contents";
            case "open_in_app":
              document.documentElement.dataset.e2eOpenIn = `${args.app}:${args.path}`;
              return null;
            case "get_chat_generation_state":
              return {};
            case "get_conversations":
            case "get_chat_history":
            case "git_discover_repos":
            case "git_status":
            case "search_project_files":
              return [];
            case "pty_available_shells":
              return [{ id: "powershell", label: "PowerShell", path: "powershell.exe" }];
            case "pty_spawn":
              throw new Error("Couldn't open the terminal.");
            case "ls_dir":
              if (failFileListing && !document.documentElement.hasAttribute("data-e2e-file-listing-available")) {
                throw new Error("Couldn't read this folder.");
              }
              return [];
            default:
              return null;
          }
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    });
  }, { failFileListing, seed });
  await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
  await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
  await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
    json: { allowed: true, creditsRemaining: 10, tier: "plus" },
  }));
  await browser.route("http://localhost:3000/api/client/compat", (route) => route.fulfill({
    json: { status: "ok", message: null, downloadUrl: "" },
  }));
}
