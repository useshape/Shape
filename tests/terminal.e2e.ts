import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("terminal", () => {
  test("the terminal panel opens without a raw exception", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "Show terminal").waitFor();
    await screen.getByRole("button", "Show terminal").tap();

    await expect(screen.getByText("PowerShell 1")).toBeVisible();
    await expect(screen.getByText("Couldn't open the terminal.")).toBeVisible();
    await expect(screen.getByText("transformCallback")).toHaveCount(0);
  });
});