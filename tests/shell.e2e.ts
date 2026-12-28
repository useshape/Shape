import type { Browser } from "@e2e-dev/web";
import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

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

async function signIn(browser: Browser, seed?: Parameters<typeof openDesktopSession>[2]) {
  await openDesktopSession(browser, false, seed);
  await browser.route("http://localhost:3000/api/catalog", (route) => route.fulfill({ json: catalogBody }));
}

test.describe("shell surfaces", () => {
  test("the composer lists real models and keeps a draft unsent", async ({ app, browser, screen }) => {
    await signIn(browser);

    await app.open("/");
    const draft = screen.getByRole("textbox", "Build with Shape");
    await draft.waitFor();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect(screen.getByText("Shape Auto")).toHaveCount(0);

    await screen.getByRole("button", "GPT-OSS 20B").tap();
    await expect(screen.getByRole("menuitem", "GPT-4o")).toBeVisible();
    await expect(screen.getByRole("menuitem", "Shape Auto")).toHaveCount(0);
    await expect(screen.getByRole("menuitem", "Auto", { exact: true })).toHaveCount(0);
    await screen.getByRole("menuitem", "GPT-4o").tap();

    await expect(screen.getByRole("button", "GPT-4o")).toBeVisible();

    await draft.fill("hello from the shell test");
    await expect(draft).toHaveValue("hello from the shell test");
    await expect(screen.getByRole("button", "Send")).toBeEnabled();
  });

  test("model label and selection while the catalog is pending", async ({ app, browser, screen }) => {
    await signIn(browser, { composerModel: "openai/gpt-4o" });

    let catalogCalls = 0;
    let catalogResponses = 0;
    const catalogGate = Promise.withResolvers<void>();
    await browser.route("http://localhost:3000/api/catalog", async (route) => {
      catalogCalls += 1;
      if (catalogCalls === 1) await catalogGate.promise;
      await route.fulfill({ json: catalogBody });
      catalogResponses += 1;
    });

    try {
      await app.open("/");
      await expect(screen.getByRole("button", "Gpt 4o")).toBeVisible();
      await expect.poll(() => catalogCalls).toBe(1);
      expect(catalogResponses).toBe(0);
    } finally {
      catalogGate.resolve();
    }
    await expect(screen.getByRole("button", "GPT-4o")).toBeVisible();
    expect(catalogCalls).toBe(1);

    await screen.getByRole("button", "GPT-4o").tap();
    await screen.getByRole("menuitem", "GPT-OSS 20B").tap();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("shape-composer") ?? "{}");
      return saved.model;
    })).toBe("openai/gpt-oss-20b");

    const catalogCallsBeforeReload = catalogCalls;
    await browser.evaluate(() => location.reload());
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect.poll(() => catalogCalls).toBe(catalogCallsBeforeReload + 1);
  });

  test("a changed account tier forces a fresh startup catalog", async ({ app, browser, screen }) => {
    await signIn(browser, { tier: "free" });

    let catalogCalls = 0;
    await browser.route("http://localhost:3000/api/catalog", async (route) => {
      catalogCalls += 1;
      const response = catalogCalls === 1
        ? { ...catalogBody, userTier: "free", allowedModelIds: ["openai/gpt-oss-20b"] }
        : catalogBody;
      if (catalogCalls === 1) await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({ json: response });
    });

    await app.open("/");
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("shape.catalog.v1") ?? "{}");
      return saved.catalog?.allowedModelIds?.includes("openai/gpt-4o") ?? false;
    })).toBe(true);
    expect(catalogCalls).toBe(2);
  });

  test("the settings default model control stores the picked catalog id", async ({ app, browser, screen }) => {
    await signIn(browser);

    await app.open("/settings");
    await screen.getByRole("navigation", "Settings sections").getByRole("button", "Models").tap();
    await screen.getByRole("button", "GPT-OSS 20B").tap();

    await expect(screen.getByRole("menuitemradio", "Shape Auto")).toHaveCount(0);
    const model = screen.getByRole("menuitemradio", "GPT-4o");
    await model.tap();
    await model.press("Escape");
    await expect(screen.getByRole("menu")).toHaveCount(0);

    const stored = await browser.evaluate(() => localStorage.getItem("shape-settings-v1") ?? "{}");
    expect(JSON.parse(stored).ai.defaultModel).toBe("openai/gpt-4o");
    await expect(screen.getByRole("button", "GPT-4o")).toBeVisible();
  });
});
