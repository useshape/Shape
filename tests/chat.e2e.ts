import { expect } from "e2e";
import { test } from "@e2e-dev/web";
import { openDesktopSession } from "./desktop-harness";

test.describe("chat", () => {
  test("the session list and the new chat stay on screen", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await app.open("/");

    await screen.getByRole("navigation").getByRole("button", "New chat").waitFor();
    await expect(screen.getByRole("navigation").getByRole("button", "New chat")).toBeVisible();
    await expect(screen.getByRole("textbox", "Build with Shape")).toBeVisible();
    await expect(screen.getByText("Cannot read properties of undefined")).toHaveCount(0);

  });

  test("two streaming chats keep their subagent filters and palette searches", async ({ app, browser, screen }) => {
    await openDesktopSession(browser);
    await browser.setViewport({ width: 1600, height: 1000 });
    await browser.addInitScript(() => {
      if (location.origin === "null") return;
      const project = "C:\\Users\\User\\Desktop\\shape-monorepo\\shape";
      const sessions = ["Alpha", "Beta"].map((title, index) => ({
        id: title.toLowerCase(),
        title: `${title} chat`,
        project_path: project,
        timestamp: Date.now() - index * 1000,
        history: [{ role: "user", content: `${title} prompt`, timestamp: Date.now() - index * 1000 }],
      }));
      let focused = sessions[0];
      let nextHandler = 0;
      const callbacks = new Map<number, (event: unknown) => void>();
      const listeners = new Map<number, string>();
      const tauri = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback: (callback: (event: unknown) => void) => {
          callbacks.set(++nextHandler, callback);
          return nextHandler;
        },
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          switch (command) {
            case "plugin:event|listen": {
              const handler = Number(args.handler);
              listeners.set(handler, String(args.event));
              return handler;
            }
            case "plugin:event|emit":
              for (const [id, event] of listeners) {
                if (event === args.event) callbacks.get(id)?.({ event, id, payload: args.payload });
              }
              return;
            case "plugin:event|unlisten":
              listeners.delete(Number(args.eventId));
              return;
            case "plugin:window|get_all_windows":
              return ["main"];
            case "ls_dir":
              return [];
            case "get_conversations":
              return sessions;
            case "get_current_conversation_id":
              return focused.id;
            case "get_chat_title":
              return focused.title;
            case "get_chat_history":
              return focused.history;
            case "get_chat_generation_state":
              return {};
            case "focus_conversation":
              focused = sessions.find((session) => session.id === args.id) ?? focused;
              return;
            case "get_conversation":
              return sessions.find((session) => session.id === args.id);
            case "get_project_state":
              return { project_path: project, open_files: [], active_file: null };
            case "search_project_files":
              return [{ name: "notes.txt", path: `${project}\\notes.txt`, relative_path: "notes.txt" }];
            case "git_discover_repos":
              return [];
            default:
              return null;
          }
        },
      };
      Object.assign(window, {
        __TAURI_INTERNALS__: tauri,
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
          unregisterListener: (_event: string, id: number) => callbacks.delete(id),
        },
      });
    });

    await app.open("/");
    const filter = screen.getByRole("button", "Filter subagents");
    await expect(filter).toHaveCount(0);

    const emit = (event: string, payload: Record<string, string>) =>
      browser.evaluate(async (input) => {
        const { __TAURI_INTERNALS__: tauri } = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, args: typeof input) => Promise<void> };
        };
        await tauri.invoke("plugin:event|emit", input);
        return true;
      }, { event, payload });
    const worker = (conversationId: string, id: string, title: string, status = "running") =>
      emit("agent-subagent", { conversationId, id, title, status, activity: status });
    const start = (id: string) => emit("chat_started", { conversationId: id, turnId: `turn-${id}` });
    const token = (id: string, chunk: string) => emit("chat_token", { conversationId: id, turnId: `turn-${id}`, chunk });
    const tabIds = () => browser.evaluate(() =>
      Array.from(document.querySelectorAll("[data-subagent-id]"), (tab) => tab.getAttribute("data-subagent-id")),
    );
    const transcript = () => browser.evaluate(() => document.querySelector("[data-chat-scroll]")?.textContent ?? "");
    await expect.poll(transcript).toContain("Alpha prompt");
    const palette = screen.getByRole("searchbox", "Search command palette");
    const openPalette = () => screen.getByRole("button", "Search", { exact: true }).tap();

    await start("alpha");
    await token("alpha", "Alpha live reply");
    await worker("alpha", "thread-alpha-scout", "Alpha scout");
    await worker("alpha", "thread-alpha-review", "Alpha reviewer");
    await expect.poll(tabIds).toEqual(["thread-alpha-review", "thread-alpha-scout"]);
    await filter.tap();
    const subagentSearch = screen.getByRole("searchbox", "Search subagents");
    await subagentSearch.fill("Alpha");
    await screen.getByRole("menuitemradio", "Newest update").tap();

    await openPalette();
    await palette.fill("/");
    await expect(screen.getByRole("button", /^\/current/)).toBeVisible();
    await palette.fill("/current live");
    await expect(screen.getByRole("button", /Alpha live reply/)).toBeVisible();
    await palette.press("Escape");

    await screen.getByRole("button", "Beta chat").tap();
    await expect.poll(transcript).toContain("Beta prompt");
    await expect(filter).toHaveCount(0);
    await start("beta");
    await token("beta", "Beta live reply");
    await worker("beta", "thread-beta", "Beta worker");
    await token("alpha", " with a background update");
    await worker("alpha", "thread-alpha-scout", "Alpha scout", "done");
    await expect.poll(tabIds).toEqual(["thread-beta"]);
    await expect.poll(transcript).toContain("Beta live reply");
    await expect.poll(transcript).not.toContain("background update");

    await filter.tap();
    await expect(subagentSearch).toHaveValue("");
    await subagentSearch.fill("missing");
    await subagentSearch.press("Escape");
    await expect(screen.getByText("No matching subagents")).toBeVisible();

    await openPalette();
    await expect(palette).toHaveValue("");
    await palette.fill("/current live");
    await expect(screen.getByRole("button", /Beta live reply/)).toBeVisible();
    await expect(screen.getByRole("button", /Alpha live reply/)).toHaveCount(0);
    await palette.fill("/files notes");
    await expect(screen.getByRole("button", /notes.txt/)).toBeVisible();
    await expect(screen.getByRole("button", /Beta live reply/)).toHaveCount(0);
    await palette.fill("/global Alpha prompt");
    await expect(screen.getByRole("button", "Alpha chat", { exact: true })).toBeVisible();
    await palette.press("Enter");
    await expect.poll(tabIds).toEqual(["thread-alpha-scout", "thread-alpha-review"]);
    await expect.poll(() => browser.evaluate(() => Boolean(
      document.querySelector('[data-subagent-id="thread-alpha-scout"] [data-activity]'),
    ))).toBe(false);
    await expect.poll(transcript).toContain("Alpha live reply with a background update");
    await expect.poll(transcript).not.toContain("Beta live reply");
    await filter.tap();
    await expect(subagentSearch).toHaveValue("Alpha");
    await expect.poll(() => browser.evaluate(() =>
      document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent?.trim() ?? "",
    )).toBe("Newest update");
    await subagentSearch.press("Escape");
    await openPalette();
    await expect(palette).toHaveValue("/current live");
    await expect(screen.getByRole("button", /background update/)).toBeVisible();
    await palette.press("Escape");

    const workspace = screen.getByRole("complementary", "Workspace");
    await workspace.getByRole("button", "Tasks", { exact: true }).tap();
    const tasks = () => browser.evaluate(() => document.querySelector('[aria-label="Workspace"]')?.textContent ?? "");
    await expect.poll(tasks).toContain("No tasks");
    await token("alpha", `\n<subagent_ref id="thread-alpha-review" agent="Metadata title" status="running" render="metadata" />
<todos title="Tasks">
<todo id="nav" status="in_progress" assignee="thread-alpha-review">Audit navigation</todo>
<todo id="old" status="pending">Old copy</todo>
</todos>\n\nI asked [the reviewer](agent:thread-alpha-review) to audit navigation.\n`);
    await expect.poll(tasks).toContain("Audit navigation");
    await expect(workspace.getByRole("button", "Alpha reviewer")).toBeVisible();
    await expect.poll(transcript).toContain("I asked the reviewer to audit navigation.");
    await expect.poll(transcript).not.toContain("Metadata title");
    await expect.poll(() => browser.evaluate(() => Array.from(
      document.querySelectorAll('[data-chat-scroll] button:has([data-activity="idle"])'),
      (button) => button.textContent?.trim(),
    ))).toContain("the reviewer");

    await token("alpha", `\n<todos title="Tasks">
<todo id="nav" status="pending" assignee="thread-alpha-review">Reopen navigation audit</todo>
<todo id="verify" status="in_progress">Verify shortcuts</todo>
</todos>\n`);
    await expect.poll(tasks).toContain("Reopen navigation audit");
    await expect.poll(tasks).toContain("Verify shortcuts");
    await expect.poll(tasks).not.toContain("Old copy");

    await token("alpha", '\n<todos title="Tasks"></todos>\n');
    await expect.poll(tasks).toContain("No tasks");

    await screen.getByRole("button", "Beta chat").tap();
    await expect.poll(transcript).toContain("Beta live reply");
    await expect(screen.getByText("No matching subagents")).toBeVisible();
    await filter.tap();
    await expect(subagentSearch).toHaveValue("missing");
  });
});
