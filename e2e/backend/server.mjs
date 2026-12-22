/**
 * A small stand-in for a Supabase project, for browser tests: a real
 * Postgres with our real migrations behind a real PostgREST, plus just
 * enough of the Auth and Storage APIs for the app to sign in and upload.
 *
 * Needs a Postgres server it may create a database on (E2E_DATABASE_URL,
 * default postgres://postgres@127.0.0.1:5432) and the `psql` client. The
 * database `blogide_e2e` is dropped and recreated on every start.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BACKEND_PORT, JWT_SECRET, readJwt, signJwt } from "./keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const DATABASE = "blogide_e2e";
const adminUrl = process.env.E2E_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432";
const databaseUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${DATABASE}`;
  return url.href;
})();
const REST_PORT = BACKEND_PORT + 1;

const run = promisify(execFile);
const sql = (query, url = databaseUrl) =>
  run("psql", [url, "-v", "ON_ERROR_STOP=1", "-qAt", "-c", query]).then((r) => r.stdout.trim());
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

/* ---------- PostgREST ---------- */

const POSTGREST_VERSION = "v13.0.7";
const POSTGREST_ASSET = `postgrest-${POSTGREST_VERSION}-linux-static-x86-64.tar.xz`;
const POSTGREST_SHA256 = "4153f81ccc40e7b735edc89cd84b49da25ba27eb37d57c7f6a82c9005a0b762b";

function postgrestBinary() {
  if (process.env.E2E_POSTGREST) return process.env.E2E_POSTGREST;
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Install PostgREST and set E2E_POSTGREST to its path.");
  }
  const cache = join(root, "e2e/.cache");
  const binary = join(cache, `postgrest-${POSTGREST_VERSION}`);
  if (existsSync(binary)) return binary;
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, POSTGREST_ASSET);
  execFileSync("curl", [
    "-fsSL", "--retry", "5", "--retry-all-errors", "-o", archive,
    `https://github.com/PostgREST/postgrest/releases/download/${POSTGREST_VERSION}/${POSTGREST_ASSET}`,
  ]);
  const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (digest !== POSTGREST_SHA256) throw new Error(`Unexpected PostgREST archive ${digest}`);
  const extracted = execFileSync("tar", ["-xJOf", archive, "postgrest"], {
    maxBuffer: 256 * 1024 * 1024,
  });
  writeFileSync(binary, extracted, { mode: 0o755 });
  return binary;
}

/* ---------- Auth ---------- */

/** @type {Map<string, {id: string, email: string, password: string, meta: object}>} */
const users = new Map();

function publicUser(user) {
  return {
    id: user.id,
    aud: "authenticated",
    role: "authenticated",
    email: user.email,
    email_confirmed_at: "2026-01-01T00:00:00Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: user.meta,
    identities: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

async function createUser({ email, password, user_metadata = {} }) {
  const user = { id: randomUUID(), email: email.toLowerCase(), password, meta: user_metadata };
  await sql(
    `insert into auth.users (id, email, raw_user_meta_data) values (${literal(user.id)}, ${literal(
      user.email
    )}, ${literal(JSON.stringify(user_metadata))})`
  );
  users.set(user.id, user);
  return user;
}

function session(user) {
  return {
    access_token: signJwt({
      sub: user.id,
      email: user.email,
      role: "authenticated",
      aud: "authenticated",
      session_id: randomUUID(),
    }),
    token_type: "bearer",
    expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) + 86400,
    refresh_token: user.id,
    user: publicUser(user),
  };
}

async function auth(path, req, body) {
  const claims = readJwt(req.headers.authorization?.replace(/^Bearer /i, ""));
  const me = claims?.sub ? users.get(claims.sub) : null;
  const url = new URL(path, "http://x");
  if (url.pathname === "/token") {
    const user =
      url.searchParams.get("grant_type") === "refresh_token"
        ? users.get(body.refresh_token)
        : [...users.values()].find(
            (u) => u.email === body.email?.toLowerCase() && u.password === body.password
          );
    return user
      ? [200, session(user)]
      : [400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }];
  }
  if (url.pathname === "/logout") return [204, null];
  if (url.pathname === "/user") {
    if (!me) return [403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT" }];
    if (req.method === "PUT") {
      if (body.password) me.password = body.password;
      Object.assign(me.meta, body.data ?? {});
      await sql(
        `update auth.users set raw_user_meta_data = ${literal(JSON.stringify(me.meta))} where id = ${literal(me.id)}`
      );
    }
    return [200, publicUser(me)];
  }
  if (url.pathname.startsWith("/admin/users")) {
    if (claims?.role !== "service_role") return [403, { msg: "not admin" }];
    if (req.method === "POST") return [200, publicUser(await createUser(body))];
    const id = url.pathname.split("/")[3];
    const user = users.get(id);
    if (!user) return [404, { error_code: "user_not_found", msg: "User not found" }];
    if (req.method === "DELETE") {
      await sql(`delete from auth.users where id = ${literal(id)}`);
      users.delete(id);
      return [200, {}];
    }
    return [200, publicUser(user)];
  }
  return [404, { msg: `auth ${req.method} ${path} is not implemented` }];
}

/* ---------- Storage ---------- */

/** @type {Map<string, {type: string, bytes: Buffer}>} */
const objects = new Map();

function storage(path, req, raw, body) {
  const claims = readJwt(req.headers.authorization?.replace(/^Bearer /i, ""));
  const allowed = (key) =>
    claims?.role === "service_role" || key.split("/")[1] === claims?.sub;
  const signed = path.match(/^\/object\/sign\/([^?]+)/);
  if (signed && req.method === "GET") {
    const object = objects.get(decodeURIComponent(signed[1]));
    return object ? [200, object.bytes, object.type] : [404, { message: "Object not found" }];
  }
  const list = path.match(/^\/object\/list\/([^/]+)$/);
  if (list) {
    const prefix = `${list[1]}/${body.prefix ? `${body.prefix.replace(/\/$/, "")}/` : ""}`;
    const names = new Map();
    for (const key of objects.keys()) {
      if (!key.startsWith(prefix) || !allowed(key)) continue;
      const [name, ...rest] = key.slice(prefix.length).split("/");
      names.set(name, { name, id: rest.length ? null : key });
    }
    const all = [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
    return [200, all.slice(body.offset ?? 0, (body.offset ?? 0) + (body.limit ?? 100))];
  }
  if (signed) {
    const key = decodeURIComponent(signed[1]);
    const one = (k) =>
      objects.has(k) && allowed(k) ? { signedURL: `/object/sign/${k}?token=t` } : null;
    if (body.paths) {
      return [
        200,
        body.paths.map((p) => ({ path: p, error: null, ...one(`${key}/${p}`) })),
      ];
    }
    return one(key) ? [200, one(key)] : [404, { message: "Object not found" }];
  }
  const target = path.match(/^\/object\/([^?]+)/);
  if (!target) return [404, { message: `storage ${req.method} ${path} is not implemented` }];
  const key = decodeURIComponent(target[1]);
  if (req.method === "DELETE") {
    const removed = (body.prefixes ?? []).map((p) => `${key}/${p}`).filter(allowed);
    removed.forEach((k) => objects.delete(k));
    return [200, removed.map((name) => ({ name }))];
  }
  if (!allowed(key)) return [403, { message: "new row violates row-level security policy" }];
  objects.set(key, { type: req.headers["content-type"] ?? "application/octet-stream", bytes: raw });
  return [200, { Key: key, Id: key }];
}

/* ---------- Gateway ---------- */

function proxyRest(req, res, raw) {
  const headers = { ...req.headers, host: `127.0.0.1:${REST_PORT}` };
  const upstream = httpRequest(
    { host: "127.0.0.1", port: REST_PORT, method: req.method, path: req.url.slice("/rest/v1".length), headers },
    (reply) => {
      const out = { ...reply.headers, ...cors(req) };
      res.writeHead(reply.statusCode, out);
      reply.pipe(res);
    }
  );
  upstream.on("error", (error) => {
    res.writeHead(502, cors(req));
    res.end(String(error));
  });
  upstream.end(raw);
}

const cors = (req) => ({
  "access-control-allow-origin": req.headers.origin ?? "*",
  "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS",
  "access-control-expose-headers": "*",
});

const server = createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors(req));
    res.end();
    return;
  }
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", async () => {
    const raw = Buffer.concat(chunks);
    if (req.url.startsWith("/rest/v1/")) return proxyRest(req, res, raw);
    let body = {};
    try {
      body = JSON.parse(raw.toString() || "{}");
    } catch {
      // An upload.
    }
    let reply = [200, { ok: true }];
    try {
      if (req.url.startsWith("/auth/v1")) reply = await auth(req.url.slice(8), req, body);
      if (req.url.startsWith("/storage/v1")) reply = storage(req.url.slice(11), req, raw, body);
    } catch (error) {
      reply = [500, { msg: String(error) }];
    }
    const [status, payload, type = "application/json"] = reply;
    if (status >= 404) console.error(`[backend] ${status} ${req.method} ${req.url}`);
    res.writeHead(status, { "content-type": type, ...cors(req) });
    res.end(payload == null || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
  });
});

async function main() {
  await sql(`drop database if exists ${DATABASE} with (force)`, adminUrl);
  await sql(`create database ${DATABASE}`, adminUrl);
  const migrations = join(root, "supabase/migrations");
  const files = [
    join(here, "platform.sql"),
    ...readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort().map((f) => join(migrations, f)),
  ];
  await run("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-q", ...files.flatMap((f) => ["-f", f])]);

  const rest = spawn(postgrestBinary(), [], {
    stdio: ["ignore", "ignore", process.env.E2E_DEBUG ? "inherit" : "ignore"],
    env: {
      ...process.env,
      PGRST_DB_URI: databaseUrl,
      PGRST_DB_SCHEMAS: "public",
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: JWT_SECRET,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: String(REST_PORT),
      PGRST_LOG_LEVEL: "crit",
    },
  });
  rest.on("exit", (code) => process.exit(code ?? 1));
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      rest.kill();
      process.exit(0);
    });
  }
  for (let i = 0; ; i++) {
    const ready = await fetch(`http://127.0.0.1:${REST_PORT}/`).then((r) => r.ok, () => false);
    if (ready) break;
    if (i > 100) throw new Error("PostgREST did not start");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  server.listen(BACKEND_PORT, "127.0.0.1", () => console.log("[backend] ready"));
}

await main();
