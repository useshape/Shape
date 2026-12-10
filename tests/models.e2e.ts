import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("models", () => {
  test("the model picker lists the free and paid models", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");

    await screen.getByRole("button", "GPT-OSS 20B").waitFor();
    await screen.getByRole("button", "GPT-OSS 20B").tap();

    await expect(screen.getByRole("searchbox", "Search models")).toBeVisible();
    await expect(screen.getByText("Free Models")).toBeVisible();
    await expect(screen.getByRole("menuitem", "GPT-OSS 20B")).toBeVisible();
    await expect(screen.getByText("OpenAI")).toBeVisible();
    await expect(screen.getByRole("menuitem", "GPT-4o")).toBeVisible();
  });
});
