import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("settings", () => {
  test("models, github, and app open from the settings list", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/settings");

    const sections = screen.getByRole("navigation", "Settings sections");
    const search = screen.getByRole("searchbox", "Search Settings");
    await search.fill("no-such-setting");
    await screen.getByRole("button", "Clear search").tap();
    await expect(search).toHaveValue("");
    await sections.getByRole("button", "Models").tap();
    await expect(screen.getByText("Default model")).toBeVisible();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();

    await sections.getByRole("button", "GitHub").tap();
    await expect(screen.getByText("Auto fetch")).toBeVisible();

    await sections.getByRole("button", "App").tap();
    await expect(screen.getByRole("button", "Update")).toBeVisible();
    await expect(screen.getByText("Automatic Updates")).toBeVisible();
  });
});
