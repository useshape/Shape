import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("tabs", () => {
  test("the chat tab and the workspace tabs stay reachable", async ({ app, browser, screen }) => {
    await openDesktopSession(browser, true);
    await browser.setViewport({ width: 1600, height: 1000 });
    await app.open("/");
    const workspace = screen.getByRole("complementary", "Workspace");

    await screen.getByRole("navigation").getByRole("button", "New chat").waitFor();
    await expect(workspace.getByRole("button", "Explorer")).toBeVisible();
    await expect(workspace.getByRole("button", "Changes")).toBeVisible();
    await expect(workspace.getByRole("button", "Tasks")).toBeVisible();

    await workspace.getByRole("button", "Explorer").tap();
    await expect(screen.getByRole("textbox", "Filter files")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);
    const retry = workspace.getByRole("button", "Try again");
    await expect(retry).toBeVisible();
    await browser.evaluate(() => document.documentElement.setAttribute("data-e2e-file-listing-available", ""));
    await retry.tap();
    await expect(retry).toHaveCount(0);
    await expect.poll(() => browser.evaluate(() =>
      document.querySelector('[aria-label="Workspace"]')?.textContent ?? "",
    )).toContain("This folder is empty.");

    await workspace.getByRole("button", "Changes").tap();
    await expect(screen.getByText("No file changes.", { exact: true })).toBeVisible();
    await expect(screen.getByRole("textbox", "Filter files")).toHaveCount(0);

    await browser.evaluate(() => window.dispatchEvent(new CustomEvent("shape-open-workspace-file", {
      detail: { path: "C:/Users/User/Desktop/shape-monorepo/shape/notes.txt" },
    })));
    await workspace.getByRole("button", "Open in").tap();
    const openIn = screen.getByRole("menu");
    await expect(openIn.getByRole("menuitem")).toHaveCount(5);
    for (const target of ["Cursor", "Zed", "VS Code", "Devin", "File Explorer"]) {
      await expect(openIn.getByRole("menuitem", target)).toBeVisible();
    }
    const sizes = await browser.evaluate(() => Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"] .shape-ui-icon'),
      (icon) => `${getComputedStyle(icon).width} × ${getComputedStyle(icon).height}`,
    ));
    expect(sizes).toEqual(Array(5).fill("16px × 16px"));
    await openIn.getByRole("menuitem", "Devin").tap();
    await expect.poll(() => browser.evaluate(() => document.documentElement.dataset.e2eOpenIn)).toBe(
      "devin:C:/Users/User/Desktop/shape-monorepo/shape/notes.txt",
    );
  });
});
