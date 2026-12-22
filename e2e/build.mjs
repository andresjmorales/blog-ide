/** `next build` pointed at the browser tests' backend. */
import { spawnSync } from "node:child_process";
import { anonKey, BACKEND_URL } from "./backend/keys.mjs";

const { status } = spawnSync("npm", ["run", "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: BACKEND_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey(),
  },
});
process.exit(status ?? 1);
