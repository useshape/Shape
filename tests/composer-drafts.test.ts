import { beforeEach, describe, expect, it } from "vitest";
import {
    clearComposerDraft,
    composerDraftKey,
    loadComposerDraft,
    moveComposerDraft,
    saveComposerDraft,
    writeComposerDraftText,
    readComposerDraftText,
} from "../features/chat/lib/composer-drafts";
import type { ComposerAttachment } from "../features/chat/ui/composer/attachments";

function textAttachment(name: string, body: string): ComposerAttachment {
    const file = new File([body], name, { type: "text/plain" });
    return {
        id: `att-${name}`,
        file,
        name,
        kind: "file",
        status: "ready",
        mimeType: "text/plain",
        size: file.size,
    };
}

describe("composer drafts", () => {
    beforeEach(async () => {
        localStorage.clear();
        await clearComposerDraft("chat-a");
        await clearComposerDraft("chat-b");
        await clearComposerDraft("__new_chat__");
    });

    it("keys drafts by chat and keeps a placeholder for a new chat", () => {
        expect(composerDraftKey(null)).toBe("__new_chat__");
        expect(composerDraftKey("__switching__1")).toBe("__new_chat__");
        expect(composerDraftKey("chat-a")).toBe("chat-a");
    });

    it("saves text and attachments per chat across a reload", async () => {
        await saveComposerDraft("chat-a", "hello from a", [textAttachment("notes.txt", "alpha")]);
        await saveComposerDraft("chat-b", "hello from b", [textAttachment("todo.txt", "beta")]);

        const a = await loadComposerDraft("chat-a");
        const b = await loadComposerDraft("chat-b");

        expect(a.text).toBe("hello from a");
        expect(a.attachments).toHaveLength(1);
        expect(a.attachments[0]?.name).toBe("notes.txt");
        expect(await a.attachments[0]!.file.text()).toBe("alpha");

        expect(b.text).toBe("hello from b");
        expect(b.attachments[0]?.name).toBe("todo.txt");
        expect(await b.attachments[0]!.file.text()).toBe("beta");
    });

    it("clears a chat draft after send without touching the other chat", async () => {
        await saveComposerDraft("chat-a", "keep me", [textAttachment("keep.txt", "keep")]);
        await saveComposerDraft("chat-b", "send me", [textAttachment("send.txt", "send")]);
        await clearComposerDraft("chat-b");

        expect((await loadComposerDraft("chat-a")).text).toBe("keep me");
        expect((await loadComposerDraft("chat-b")).text).toBe("");
        expect((await loadComposerDraft("chat-b")).attachments).toHaveLength(0);
    });

    it("moves a new-chat draft onto the conversation id it becomes", async () => {
        writeComposerDraftText("__new_chat__", "unsent prompt");
        await saveComposerDraft("__new_chat__", "unsent prompt", [textAttachment("draft.txt", "body")]);
        await moveComposerDraft("__new_chat__", "chat-a");

        expect(readComposerDraftText("__new_chat__")).toBe("");
        const moved = await loadComposerDraft("chat-a");
        expect(moved.text).toBe("unsent prompt");
        expect(moved.attachments[0]?.name).toBe("draft.txt");
    });
});
