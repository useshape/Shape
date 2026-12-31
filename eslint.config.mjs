import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src-tauri/target/**",
    "src-tauri/target-validate/**",
    "validation/runs/**",
    "validation/scratch/**",
    "validation/frontier-harness/tasks/**/environment/**",
    "validation/frontier-harness/runs/**",
    "public/preview/bundle.js",
    "public/preview/tailwind-browser.js",
    "src-tauri/runtime/**",
  ]),
]);

export default eslintConfig;
