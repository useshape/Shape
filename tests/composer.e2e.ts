import { expect, test } from "e2e";
import { openDesktopSession } from "./desktop-harness";

test.describe("composer", () => {
  test("a draft stays in the composer and is not sent", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    const draft = screen.getByRole("textbox", "Ask a task. @ for files. / for a workflow.");
    await draft.waitFor();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await draft.fill("draft that must stay unsent");
    await expect(draft).toHaveValue("draft that must stay unsent");
    await expect(screen.getByRole("button", "Send")).toBeEnabled();
  });
});
