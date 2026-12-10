import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

// Attaches to the running Tauri WebView. Not a test target.
export default {
  targets: [{
    name: "desktop",
    engine: web({
      viewport: null,
      connect: {
        cdpEndpoint: async () => "http://127.0.0.1:9222",
        reconnectEndpoint: async () => "http://127.0.0.1:9222",
      },
    }),
    app: { url: "http://localhost:48921" },
  }],
} satisfies E2EConfig;
