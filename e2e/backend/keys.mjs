import { createHmac } from "node:crypto";

/** Fixed test-only secret; the backend listens on localhost and holds no data. */
export const JWT_SECRET = "blogide-browser-tests-only-secret-0123456789";

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signJwt(claims, seconds = 3600 * 24) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    iat: now,
    exp: now + seconds,
    ...claims,
  })}`;
  const signature = createHmac("sha256", JWT_SECRET).update(head).digest("base64url");
  return `${head}.${signature}`;
}

export function readJwt(token) {
  const [head, body, signature] = (token ?? "").split(".");
  const expected = createHmac("sha256", JWT_SECRET)
    .update(`${head}.${body}`)
    .digest("base64url");
  if (!body || signature !== expected) return null;
  return JSON.parse(Buffer.from(body, "base64url").toString());
}

export const BACKEND_PORT = 54921;
export const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const TEN_YEARS = 3600 * 24 * 365 * 10;
export const anonKey = () => signJwt({ role: "anon" }, TEN_YEARS);
export const serviceKey = () => signJwt({ role: "service_role" }, TEN_YEARS);
