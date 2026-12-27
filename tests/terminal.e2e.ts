import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("terminal", () => {
  test("the terminal panel opens without a raw exception", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "Show terminal").waitFor();
    await screen.getByRole("button", "Show terminal").tap();

    await expect(screen.getByRole("button", "PowerShell 1", { exact: true })).toBeVisible();
    await expect(screen.getByText("Couldn't open the terminal.")).toBeVisible();
    await expect(screen.getByText("transformCallback")).toHaveCount(0);
  });

  test("the first split opens both panes and Terminal settings accepts Escape", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "Show terminal").waitFor();
    await browser.evaluate(() => window.dispatchEvent(new CustomEvent("shape-terminal-shortcut", { detail: { action: "split" } })));
    await expect(screen.getByRole("button", "PowerShell 1", { exact: true })).toBeVisible();
    await expect(screen.getByRole("button", "PowerShell 2", { exact: true })).toBeVisible();

    await screen.getByRole("button", "Terminal profiles").tap();
    await screen.getByRole("menuitem", "Configure Terminal Settings").tap();
    await expect(screen.getByText("Integrated Terminal", { exact: true })).toBeVisible();
    await screen.getByRole("searchbox", "Search Settings").press("Escape");
    await expect(screen.getByRole("dialog", "Settings")).toHaveCount(0);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Terminal profiles");
  });
});
