import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("settings", () => {
  test("models, github, and app open from the settings list", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/settings");

    await screen.getByText("Audit User").waitFor();
    await screen.getByRole("button", "Models").tap();
    await expect(screen.getByText("Default model")).toBeVisible();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();

    await screen.getByRole("button", "GitHub").tap();
    await expect(screen.getByText("Auto fetch")).toBeVisible();

    await screen.getByRole("button", "App").tap();
    await expect(screen.getByRole("button", "Update")).toBeVisible();
    await expect(screen.getByText("Automatic Updates")).toBeVisible();
  });
});
