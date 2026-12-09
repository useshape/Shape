import { describe, expect, it } from "vitest";
import { modelMenuNotice } from "@/lib/catalog/menu";

describe("modelMenuNotice", () => {
  it("does not call an unloaded list a search miss", () => {
    expect(modelMenuNotice({ matching: 0, query: "", loading: true, failed: false })).toBe("Loading models");
    expect(modelMenuNotice({ matching: 0, query: "", loading: false, failed: true })).toBe("Models didn't load");
    expect(modelMenuNotice({ matching: 0, query: "", loading: false, failed: false })).toBe("Loading models");
  });

  it("says no match only after the user has typed a query", () => {
    expect(modelMenuNotice({ matching: 0, query: "zzzz", loading: false, failed: false })).toBe("No models match");
  });

  it("stays quiet when models are on screen, including during a refresh", () => {
    expect(modelMenuNotice({ matching: 4, query: "", loading: true, failed: true })).toBeNull();
  });
});
