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

test.describe("signed-in catalog", () => {
  test("stores the catalog for the token that requested it", async ({ app, browser, screen }) => {
    await browser.addInitScript(() => {
      if (location.origin === "null") return;
      localStorage.setItem("shape-auth-token", "e2e-audit-token");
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
    });
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
    await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
    await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
      json: { allowed: true, creditsRemaining: 10, tier: "plus" },
    }));

    await app.open("/settings");

    await expect(screen.getByRole("button", "Manage billing")).toBeVisible();
    await expect.poll(() => browser.evaluate(() => localStorage.getItem("shape.catalog.v1") ?? "")).toContain("audit-model");
    await expect.poll(() => browser.evaluate(() => localStorage.getItem("shape.catalog.v1") ?? "")).toContain("e2e-audit-token");
  });

  test("shows the git empty state after sign-in when no project is open", async ({ app, browser, screen }) => {
    await browser.addInitScript(() => {
      if (location.origin === "null") return;
      localStorage.setItem("shape-auth-token", "e2e-audit-token");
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
    });
    await browser.route("http://localhost:3000/api/account", (route) => route.fulfill({ json: account }));
    await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
    await browser.route("http://localhost:3000/api/usage/**", (route) => route.fulfill({
      json: { allowed: true, creditsRemaining: 10, tier: "plus" },
    }));

    await app.open("/git");

    await expect(screen.getByText("Open a project in Shape to use Git Manager.")).toBeVisible();
  });
});
