import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const ci = !["", "0", "false"].includes(process.env.CI?.trim().toLowerCase() ?? "");

export default {
  trace: "retain-on-failure",
  video: "retain-on-failure",
  targets: [{
    name: "desktop",
    engine: web({ viewport: { width: 1440, height: 900 } }),
    app: {
      url: "http://127.0.0.1:48921",
      command: ci
        ? { executable: "bun", args: ["run", "start", "--", "-p", "48921"] }
        : {
            executable: "bun",
            args: ["run", "dev"],
            reuseExisting: true,
          },
    },
  }],
} satisfies E2EConfig;
