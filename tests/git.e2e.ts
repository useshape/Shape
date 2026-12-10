import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("git", () => {
  test("source control explains a missing git connection", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    await expect(screen.getByText("Git isn’t connected")).toBeVisible();

    await app.open("/settings");
    await screen.getByRole("button", "Git").tap();
    await expect(screen.getByText("Auto Fetch")).toBeVisible();
    await expect(screen.getByText("Confirm Before Commit")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);
  });
});
