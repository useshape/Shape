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
}) {
  await browser.route("http://localhost:3000/api/**", (route) => route.fulfill({ status: 204, body: "" }));
  await browser.addInitScript(() => {
    if (location.origin === "null") return;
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
  await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
  await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
    json: { allowed: true, creditsRemaining: 10, tier: "plus" },
  }));
  await browser.route("http://localhost:3000/api/client/compat", (route) => route.fulfill({
    json: { status: "ok", message: null, downloadUrl: "" },
  }));
}

test.describe("shape surfaces", () => {
  test("model choices use the free catalog id and hide Auto", async ({ app, browser, screen }) => {
    await signIn(browser);
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));

    await app.open("/settings");
    await screen.getByRole("navigation", "Settings sections").getByRole("button", "Models").tap();

    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect(screen.getByText("Shape Auto")).toHaveCount(0);
    await expect(screen.getByText("Auto", { exact: true })).toHaveCount(0);
    const stored = await browser.evaluate(() => localStorage.getItem("shape-settings-v1") ?? "{}");
    expect(JSON.parse(stored).ai.defaultModel).toBe("openai/gpt-oss-20b");
  });

  test("a rejected refresh signs the session out", async ({ app, browser, screen }) => {
    await signIn(browser);
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({
      status: 401,
      json: { error: "unauthorized" },
    }));
    await browser.route("http://localhost:3000/api/oauth/token", (route) => route.fulfill({
      status: 401,
      json: { error: "invalid_grant" },
    }));

    await app.open("/settings");

    await expect(screen.getByRole("button", "Session expired. Sign in again.")).toBeVisible();
    await expect.poll(() => browser.evaluate(() => localStorage.getItem("shape-auth-token"))).toBeNull();
    await expect.poll(() => browser.evaluate(() => localStorage.getItem("shape-auth-refresh-token"))).toBeNull();
  });

  test("a network miss on refresh keeps the session", async ({ app, browser, screen }) => {
    await signIn(browser);
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({
      status: 401,
      json: { error: "unauthorized" },
    }));
    await browser.route("http://localhost:3000/api/oauth/token", (route) => route.fulfill({
      status: 503,
      json: { error: "unavailable" },
    }));

    await app.open("/settings");

    await expect(screen.getByRole("button", "Manage billing")).toBeVisible();
    await expect.poll(() => browser.evaluate(() => localStorage.getItem("shape-auth-refresh-token"))).toBe("e2e-refresh");
  });

  test("the cloud client calls the dev API with a real version", async ({ app, browser, screen }) => {
    await signIn(browser);
    const accountHit = browser.waitForRequest("http://localhost:3000/api/account");
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));

    await app.open("/settings");
    await screen.getByRole("button", "Manage billing").waitFor();

    const req = await accountHit;
    const url = typeof req.url === "function" ? req.url() : req.url;
    const rawHeaders = typeof req.headers === "function" ? req.headers() : req.headers;
    const headers = rawHeaders && typeof rawHeaders.get === "function"
      ? {
          authorization: rawHeaders.get("authorization"),
          "x-shape-client-version": rawHeaders.get("x-shape-client-version"),
        }
      : rawHeaders;
    expect(url).toBe("http://localhost:3000/api/account");
    expect(headers.authorization).toBe("Bearer e2e-audit-token");
    const version = headers["x-shape-client-version"];
    expect(version).toBeTruthy();
    expect(version).not.toBe("0.0.1");
    expect(version).not.toBe("0.0.0-dev");
  });
});
