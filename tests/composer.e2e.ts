import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("composer", () => {
  test("a draft stays in the composer and is not sent", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    const draft = screen.getByRole("textbox", "Build with Shape");
    await draft.waitFor();
    await expect(screen.getByRole("button", "GPT-OSS 20B")).toBeVisible();
    await draft.fill("draft that must stay unsent");
    await expect(draft).toHaveValue("draft that must stay unsent");
    await expect(screen.getByRole("button", "Send")).toBeEnabled();
  });

  test("a picked browser element is added without replacing the draft", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    const draft = screen.getByRole("textbox", "Build with Shape");
    await draft.fill("Review this button");
    await browser.evaluate(() => {
      document.querySelector("textarea")?.select();
      window.dispatchEvent(new CustomEvent("shape-chat-attach-element", {
        detail: {
          tag: "button",
          label: "#submit",
          selector: "#submit",
          text: "Submit",
          rect: { x: 0, y: 0, w: 20, h: 10 },
        },
      }));
      return true;
    });
    await expect(draft).toHaveValue("Review this button @element:button-1 ");
  });
});
