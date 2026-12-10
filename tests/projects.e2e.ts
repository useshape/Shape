import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("projects", () => {
  test("the open project can switch to another folder", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    await screen.getByRole("button", "shape").waitFor();
    await screen.getByRole("button", "shape").tap();
    await expect(screen.getByRole("dialog", "Open folder or create a project…")).toBeVisible();
    await expect(screen.getByText("Browse a folder on disk")).toBeVisible();
    await expect(screen.getByText("Scaffold or clone a repository")).toBeVisible();
  });
});
