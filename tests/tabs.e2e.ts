import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("tabs", () => {
  test("the chat tab and the workspace tabs stay reachable", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "New chat").waitFor();
    await expect(screen.getByRole("tab", "Explorer")).toBeVisible();
    await expect(screen.getByRole("tab", "Changes")).toBeVisible();
    await expect(screen.getByRole("tab", "Tasks")).toBeVisible();

    await screen.getByRole("tab", "Explorer").tap();
    await expect(screen.getByRole("textbox", "Filter files")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);
    await expect(screen.getByText("Couldn't read this folder.")).toBeVisible();
  });
});
