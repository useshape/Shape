import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("settings", () => {
  test("models, git, and about open from the settings list", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/settings");

    await screen.getByText("Audit User").waitFor();
    await screen.getByRole("button", "Models").tap();
    await expect(screen.getByText("Default model")).toBeVisible();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();

    await screen.getByRole("button", "Git").tap();
    await expect(screen.getByText("Source Control")).toBeVisible();

    await screen.getByRole("button", "About").tap();
    await expect(screen.getByRole("button", "Check for updates")).toBeVisible();
    await expect(screen.getByText("Automatic updates")).toBeVisible();
  });
});
