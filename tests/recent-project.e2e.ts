import { expect, test } from "e2e";

const account = {
  id: "user-audit",
  email: "audit@example.test",
  name: "Audit User",
  tier: "plus",
  creditsRemaining: 10,
  creditsIncluded: 20,
  freeAutoPercent: 100,
  currentPeriodEnd: null,
  imageUrl: null,
};

const catalogBody = {
  tiers: [],
  models: [{
    id: "audit-model",
    name: "Audit Model",
    description: "",
    provider: "Test",
    inputCost: 0,
    cachedInputCost: 0,
    outputCost: 0,
    contextWindow: "1",
    releaseDate: "",
    minTier: "plus",
  }],
  providerOrder: ["Test"],
  freeTierModelIds: [],
  defaultEnabledModelIds: ["audit-model"],
  userTier: "plus",
  allowedModelIds: ["audit-model"],
};

test.describe("recent projects", () => {
  test("lists a real folder and does not open a workspace without Tauri", async ({ app, browser, screen }) => {
    await browser.route("http://localhost:3000/api/**", (route) => route.fulfill({ status: 204, body: "" }));
    await browser.route("http://localhost:3000/api/client/compat", (route) => route.fulfill({
      json: { status: "ok", message: null, downloadUrl: "" },
    }));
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
        freeAutoPercent: 100,
        currentPeriodEnd: null,
        imageUrl: null,
        cachedAt: Date.now(),
      }));
      localStorage.setItem("shape:repo-history", JSON.stringify([{
        path: "C:\\Users\\User\\Desktop\\shape-monorepo\\shape",
        lastOpenedAt: Date.now(),
      }]));
    });
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
    await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
    await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
      json: { allowed: true, creditsRemaining: 10, tier: "plus" },
    }));

    await app.open("/");
    await screen.getByRole("heading", "Recent projects").waitFor();

    await screen.getByRole("button", /^shape /).tap();

    await expect(screen.getByRole("heading", "Recent projects")).toBeVisible();
    await expect(screen.getByRole("button", "Open project")).toBeVisible();
    await expect(screen.getByRole("textbox")).toHaveCount(0);
  });
});
