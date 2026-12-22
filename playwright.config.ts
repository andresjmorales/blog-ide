import { defineConfig, devices } from "@playwright/test";
import { BACKEND_URL, serviceKey } from "./e2e/backend/keys.mjs";

/**
 * Browser tests against a production build and a local stand-in for
 * Supabase (see e2e/backend/server.mjs). Run `npm run e2e:build` first:
 * the backend's address is baked into the client bundle at build time.
 */
const PORT = 3190;

export default defineConfig({
  testDir: "e2e",
  // One worker: the tests share one server and database, and CI has 2 cores.
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    serviceWorkers: "block",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /phone/ },
    { name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /phone/ },
  ],
  webServer: [
    {
      command: "node e2e/backend/server.mjs",
      url: `${BACKEND_URL}/health`,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      command: `npx next start -p ${PORT}`,
      url: `http://127.0.0.1:${PORT}/login`,
      reuseExistingServer: false,
      env: { SUPABASE_SERVICE_ROLE_KEY: serviceKey() },
    },
  ],
});
