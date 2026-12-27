import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("history", () => {
  test("show history opens the agent search", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("navigation").getByRole("button", "New chat").waitFor();
    await screen.getByRole("button", "Search").tap();
    const palette = screen.getByRole("searchbox", "Search command palette");
    await palette.waitFor();
    await palette.fill("Show History");
    await palette.press("Enter");

    await expect(palette).toHaveValue("/chats ");
    await expect(screen.getByRole("button", "Chat: Show History")).toHaveCount(0);
  });
});
