import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("chat", () => {
  test("the session list and the new chat stay on screen", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    await screen.getByRole("button", "New chat").waitFor();
    await expect(screen.getByRole("button", "New chat")).toBeVisible();
    await expect(screen.getByRole("textbox", "Ask a task. @ for files. / for a workflow.")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);
  });
});
