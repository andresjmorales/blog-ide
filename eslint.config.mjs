import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Browser test output comes and goes while tests run.
    "test-results/**",
    "playwright-report/**",
    "e2e/.cache/**",
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Plain browser scripts (not TS/React modules).
    "public/**",
  ]),
]);

export default eslintConfig;
