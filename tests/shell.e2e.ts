import { expect, test } from "e2e";

test.describe("desktop shell", () => {
  test("asks a signed-out visitor to authorize before the welcome screen", async ({ app, screen }) => {
    await app.open("/");

    await expect(screen.getByRole("button", "Authorize your account")).toBeVisible();
    await expect(screen.getByRole("heading", "Get started with Shape Code")).toBeVisible();
  });

  test("opens the onboarding route", async ({ app, screen }) => {
    await app.open("/onboarding");

    await expect(screen.getByRole("heading", "Get started with Shape Code")).toBeVisible();
  });

  test("covers settings with sign-in when nobody is signed in", async ({ app, screen }) => {
    await app.open("/settings");

    await expect(screen.getByRole("button", "Authorize your account")).toBeVisible();
  });

  test("covers git with sign-in when nobody is signed in", async ({ app, screen }) => {
    await app.open("/git");

    await expect(screen.getByRole("button", "Authorize your account")).toBeVisible();
  });

  test("keeps window dragging off the full stage", async ({ app, browser, screen }) => {
    await app.open("/");
    await screen.getByRole("button", "Authorize your account").waitFor();

    const fullStage = await browser.locator("[data-tauri-drag-region].h-full").count();
    expect(fullStage).toBe(0);
  });
});
