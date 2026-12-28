import { beforeEach, describe, expect, it, vi } from "vitest";

const { lsDir } = vi.hoisted(() => ({ lsDir: vi.fn() }));
vi.mock("@/lib/backend", () => ({ commands: { lsDir } }));

import { discoverDesignPages, relFromRoot } from "@/features/preview/lib/discover-routes";

describe("design route discovery", () => {
    beforeEach(() => { lsDir.mockReset(); });

    it("only removes a root that ends at a path boundary", () => {
        expect(relFromRoot("C:\\Project\\app\\page.tsx", "c:\\project")).toBe("app/page.tsx");
        expect(relFromRoot("C:/project-other/app/page.tsx", "C:/project")).toBe("C:/project-other/app/page.tsx");
        expect(relFromRoot("/app/page.tsx", "/")).toBe("app/page.tsx");
    });

    it("only treats page files as Next app routes", async () => {
        lsDir.mockImplementation(async (path: string) => {
            if (path === "/project/app") return [
                { name: "page.tsx", path: "/project/app/page.tsx", is_dir: false },
                { name: "nested", path: "/project/app/nested", is_dir: true },
            ];
            if (path === "/project/app/nested") return [
                { name: "index.tsx", path: "/project/app/nested/index.tsx", is_dir: false },
            ];
            throw new Error("not found");
        });

        expect(await discoverDesignPages("/project")).toEqual([
            { path: "/", label: "Home", source: "app/page.tsx", kind: "next-app", dynamic: false },
        ]);
    });
});
