import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("history", () => {
  test("show history opens the agent search", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "New chat").waitFor();
    await screen.getByRole("button", "Search").tap();
    const palette = screen.getByRole("searchbox", "Search…");
    await palette.waitFor();
    await palette.fill("Show History");
    await palette.press("Enter");

    await expect(screen.getByRole("searchbox", "Search agents…")).toBeVisible();
    await expect(screen.getByText("Sessions")).toBeVisible();
  });
});
