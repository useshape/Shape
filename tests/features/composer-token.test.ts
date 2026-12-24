import { expect, it } from "vitest";
import { insertComposerToken } from "@/lib/chat/composer-token";

it("replaces a query without duplicating spacing or moving to the end", () => {
    expect(insertComposerToken("see @ma here", 4, 7, "@main.ts ")).toEqual({value: "see @main.ts here", caret: 13});
    expect(insertComposerToken("/te", 0, 3, "/test")).toEqual({value: "/test ", caret: 6});
});
it("preserves line boundaries when inserting a command", () => {
    expect(insertComposerToken("one\n/x\ntwo", 4, 6, "/test ")).toEqual({value: "one\n/test\ntwo", caret: 9});
});
