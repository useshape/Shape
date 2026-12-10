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

type Browser = {
  addInitScript: (fn: () => void) => Promise<void>;
  route: (url: string, handler: (route: { fulfill: (body: object) => Promise<void> }) => unknown) => Promise<void>;
};

/** Signed-in session against mocked local APIs. Does not create a user or send a chat. */
export async function openDesktopSession(browser: Browser) {
  await browser.route("http://localhost:3000/api/**", (route) => route.fulfill({ status: 204, body: "" }));
  await browser.addInitScript(() => {
    localStorage.setItem("shape-auth-token", "e2e-audit-token");
    localStorage.setItem("shape-auth-refresh-token", "e2e-refresh");
    localStorage.setItem("shape-auth-profile", JSON.stringify({
      userId: "user-audit",
      email: "audit@example.test",
      name: "Audit User",
      tier: "plus",
      creditsRemaining: 10,
      creditsIncluded: 20,
      freeAutoPercent: 3,
      currentPeriodEnd: null,
      imageUrl: null,
      cachedAt: Date.now(),
    }));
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
  });
  await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
  await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
  await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
    json: { allowed: true, creditsRemaining: 10, tier: "plus" },
  }));
  await browser.route("http://localhost:3000/api/client/compat", (route) => route.fulfill({
    json: { status: "ok", message: null, downloadUrl: "" },
  }));
}
