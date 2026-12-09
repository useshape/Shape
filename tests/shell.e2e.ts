import { expect, test } from "e2e";

test.describe("desktop shell", () => {
  test("shows the welcome actions when no project is open", async ({ app, screen }) => {
    await app.open("/");

    await expect(screen.getByRole("button", "Open project")).toBeVisible();
    await expect(screen.getByRole("heading", "Recent projects")).toBeVisible();
  });

  test("opens the onboarding route", async ({ app, screen }) => {
    await app.open("/onboarding");

    await expect(screen.getByRole("heading", "Get started with Shape Code")).toBeVisible();
  });

  test("opens settings on the profile page", async ({ app, screen }) => {
    await app.open("/settings");

    await expect(screen.getByRole("heading", "Plan")).toBeVisible();
  });

  test("tells you to open a project before using git", async ({ app, screen }) => {
    await app.open("/git");

    await expect(screen.getByText("Open a project in Shape to use Git Manager.")).toBeVisible();
  });

  test("keeps window dragging on the title bar", async ({ app, browser, screen }) => {
    await app.open("/");
    await screen.getByRole("button", "Open project").waitFor();

    const fullStage = await browser.locator("[data-tauri-drag-region].h-full").count();
    expect(fullStage).toBe(0);
  });
});
