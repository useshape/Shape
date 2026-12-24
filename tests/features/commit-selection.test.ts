import { expect, it } from "vitest";
import { commitSelection } from "@/lib/git/commit-selection";

const files = [{path: "partial", staged: true}, {path: "partial", staged: false}, {path:"new", staged:false}];
it("leaves already staged hunks alone", () => {
    expect(commitSelection(["partial"], files, true)).toEqual([]);
    expect(commitSelection(["partial", "new"], files)).toEqual(["new"]);
});
it("rejects hidden staged changes and stale selections", () => {
    expect(() => commitSelection(["new"], files)).toThrow();
    expect(() => commitSelection(["partial", "new"], files, true)).toThrow();
});
