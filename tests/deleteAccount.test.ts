import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const del = vi.fn();
const getStripeSecretKey = vi.fn<() => string | undefined>();
vi.mock("@/lib/stripe/client", () => ({ getStripe: () => ({ customers: { del } }) }));
vi.mock("@/lib/stripe/config", () => ({ getStripeSecretKey: () => getStripeSecretKey() }));
const requireSessionUser = vi.fn();
vi.mock("@/lib/supabase/requireUser", () => ({ requireSessionUser: () => requireSessionUser() }));
const signInWithPassword = vi.fn();
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { signInWithPassword } }) }));
const createAdminClient = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => createAdminClient() }));

import { POST } from "@/app/api/account/delete/route";
import { resetRateLimitBuckets } from "@/lib/rateLimit";

let calls: string[];
let files: Set<string>;

function fakeAdmin(options: { customer?: string; removeFails?: boolean } = {}) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { stripe_customer_id: options.customer ?? null },
            error: null,
          }),
        }),
      }),
    }),
    storage: {
      from: () => ({
        list: async (folder: string, { limit, offset }: { limit: number; offset: number }) => {
          const names = new Map<string, { name: string; id: string | null }>();
          for (const path of files) {
            if (!path.startsWith(`${folder}/`)) continue;
            const [name, ...rest] = path.slice(folder.length + 1).split("/");
            names.set(name, { name, id: rest.length ? null : path });
          }
          return { data: [...names.values()].slice(offset, offset + limit), error: null };
        },
        remove: async (paths: string[]) => {
          if (options.removeFails) return { error: new Error("storage down") };
          paths.forEach((path) => files.delete(path));
          calls.push("files");
          return { error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          calls.push(`user:${id}`);
          return { error: null };
        },
      },
    },
  };
}

const post = (body: unknown) =>
  POST(new Request("http://x/api/account/delete", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  calls = [];
  files = new Set(["me/avatar.webp", "me/essay/a.png", "me/essay/deep/b.pdf", "other/c.png"]);
  resetRateLimitBuckets();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getStripeSecretKey.mockReturnValue("sk");
  del.mockReset().mockImplementation(async () => void calls.push("billing"));
  requireSessionUser.mockResolvedValue({ user: { id: "me", email: "me@example.com" } });
  signInWithPassword.mockReset().mockResolvedValue({ data: { user: { id: "me" } }, error: null });
  createAdminClient.mockReset().mockReturnValue(fakeAdmin({ customer: "cus_1" }));
});

describe("POST /api/account/delete", () => {
  it("ends billing, then deletes files at any depth, then the account", async () => {
    expect((await post({ password: "right" })).status).toBe(200);
    expect(calls).toEqual(["billing", "files", "user:me"]);
    expect([...files]).toEqual(["other/c.png"]);
  });

  it("deletes more files than one page or batch holds", async () => {
    files = new Set(Array.from({ length: 2300 }, (_, i) => `me/${i}.png`));
    expect((await post({ password: "right" })).status).toBe(200);
    expect(files.size).toBe(0);
  });

  it("does nothing with a wrong password, and stops guessing", async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { code: "invalid_credentials" },
    });
    for (let i = 0; i < 5; i += 1) expect((await post({ password: "no" })).status).toBe(403);
    expect((await post({ password: "no" })).status).toBe(429);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("needs a password and a session", async () => {
    expect((await post({})).status).toBe(400);
    requireSessionUser.mockResolvedValue({ response: new Response(null, { status: 401 }) });
    expect((await post({ password: "right" })).status).toBe(401);
  });

  it("deletes nothing when the subscription can't be cancelled", async () => {
    del.mockRejectedValue(new Error("Stripe is down"));
    const response = await post({ password: "right" });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/nothing was deleted/);
    getStripeSecretKey.mockReturnValue(undefined);
    expect((await post({ password: "right" })).status).toBe(500);
    expect(calls).toEqual([]);
    expect(files.size).toBe(4);
  });

  it("carries on when the Stripe customer is already gone", async () => {
    del.mockRejectedValue(Object.assign(new Error("No such customer"), { code: "resource_missing" }));
    expect((await post({ password: "right" })).status).toBe(200);
  });

  it("keeps the account when files can't be deleted, so it can be retried", async () => {
    createAdminClient.mockReturnValue(fakeAdmin({ removeFails: true }));
    expect((await post({ password: "right" })).status).toBe(500);
    expect(calls).toEqual([]);
  });
});
