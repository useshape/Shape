import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("account", () => {
  test("the signed-in profile shows the plan, usage, and sign out", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/settings");

    await screen.getByText("Audit User").waitFor();
    await expect(screen.getByText("Plus")).toBeVisible();
    await expect(screen.getByText("audit@example.test")).toBeVisible();
    await expect(screen.getByText("10% usage remaining")).toBeVisible();
    await expect(screen.getByText("3% used")).toBeVisible();
    await expect(screen.getByRole("button", "Sign out")).toBeVisible();
    await expect(screen.getByRole("button", "Manage billing")).toBeVisible();
  });
});