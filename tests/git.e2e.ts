import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("git", () => {
  test("source control explains when a folder is not a Git repository", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/git");

    await expect(screen.getByText("This folder is not a Git repository yet.")).toBeVisible();

    await app.open("/settings");
    await screen.getByRole("navigation", "Settings sections").getByRole("button", "GitHub").tap();
    await expect(screen.getByText("Auto fetch")).toBeVisible();
    await expect(screen.getByText("Confirm before commit")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);
  });
});
