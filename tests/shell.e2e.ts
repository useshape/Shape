import { expect, test } from "e2e";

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
      id: "auto",
      name: "Shape Auto",
      description: "",
      provider: "Auto",
      inputCost: 0,
      cachedInputCost: 0,
      outputCost: 0,
      contextWindow: "1",
      releaseDate: "",
      minTier: "free",
    },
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

async function signIn(browser: {
  addInitScript: (fn: () => void) => Promise<void>;
  route: (url: string, handler: (route: { fulfill: (body: object) => Promise<void> }) => unknown) => Promise<void>;
}, extras?: () => void) {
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
  });
  if (extras) await browser.addInitScript(extras);
  await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
  await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
  await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
    json: { allowed: true, creditsRemaining: 10, tier: "plus" },
  }));
  await browser.route("http://localhost:3000/api/client/compat", (route) => route.fulfill({
    json: { status: "ok", message: null, downloadUrl: "" },
  }));
}

test.describe("shell surfaces", () => {
  test("the composer lists real models and keeps a draft unsent", async ({ app, browser, screen }) => {
    await signIn(browser, () => {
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

    await app.open("/");
    const draft = screen.getByRole("textbox", "Ask a task. @ for files. / for a workflow.");
    await draft.waitFor();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect(screen.getByText("Shape Auto")).toHaveCount(0);

    await screen.getByRole("button", "GPT-OSS 20B").tap();
    await expect(screen.getByRole("menuitem", "GPT-4o")).toBeVisible();
    await expect(screen.getByRole("menuitem", "Shape Auto")).toHaveCount(0);
    await expect(screen.getByRole("menuitem", "Auto", { exact: true })).toHaveCount(0);
    await screen.getByRole("menuitem", "GPT-4o").tap();

    await expect(screen.getByRole("button", "GPT-4o")).toBeVisible();
    await expect(screen.getByRole("button", "10% usage remaining")).toBeVisible();

    await draft.fill("hello from the shell test");
    await expect(draft).toHaveValue("hello from the shell test");
    await expect(screen.getByRole("button", "Send")).toBeEnabled();
  });

  test("the settings default model control stores the picked catalog id", async ({ app, browser, screen }) => {
    await signIn(browser);

    await app.open("/settings");
    await screen.getByText("Audit User").waitFor();
    await screen.getByRole("button", "Models").tap();
    await screen.getByRole("button", "GPT-OSS 20B").tap();

    await expect(screen.getByRole("menuitemcheckbox", "Shape Auto")).toHaveCount(0);
    await screen.getByRole("menuitemcheckbox", "GPT-4o").tap();
    await screen.getByRole("menu", "GPT-4o").press("Escape");

    const stored = await browser.evaluate(() => localStorage.getItem("shape-settings-v1") ?? "{}");
    expect(JSON.parse(stored).ai.defaultModel).toBe("openai/gpt-4o");
    await expect(screen.getByRole("button", "GPT-4o")).toBeVisible();
  });
});
