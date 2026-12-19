import { createRemoteJWKSet, jwtVerify } from "jose";
import { ensureSchema, getSql } from "./db.js";

let jwksCacheUrl = "";
let jwksResolver = null;

export class AuthError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
}

function getJwks() {
  const authUrl = (process.env.NEON_AUTH_URL || "").replace(/\/+$/, "");
  if (!authUrl) {
    throw new AuthError("Server misconfigured: NEON_AUTH_URL is not set", 500);
  }
  const jwksUrl = `${authUrl}/.well-known/jwks.json`;
  if (!jwksResolver || jwksCacheUrl !== jwksUrl) {
    jwksCacheUrl = jwksUrl;
    jwksResolver = createRemoteJWKSet(new URL(jwksUrl));
  }
  return jwksResolver;
}

export function isAdminUser(userId) {
  if (!userId) return false;
  const raw = process.env.ADMIN_USER_IDS || "";
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.includes(userId);
}

export async function resolveUserRole(userId, tokenRole = null, profile = {}) {
  const email = profile?.email ? String(profile.email) : null;
  const name = profile?.name ? String(profile.name) : null;
  const envOrTokenAdmin =
    isAdminUser(userId) || String(tokenRole || "").toLowerCase() === "admin";

  if (!userId || !process.env.DATABASE_URL) {
    return envOrTokenAdmin ? "admin" : "user";
  }

  try {
    await ensureSchema();
    const sql = getSql();

    let defaultRole = envOrTokenAdmin ? "admin" : "user";
    if (defaultRole !== "admin") {
      const authRows = await sql`
        SELECT role FROM neon_auth."user" WHERE id::text = ${userId} LIMIT 1
      `.catch(() => []);
      if (String(authRows[0]?.role || "").toLowerCase() === "admin") {
        defaultRole = "admin";
      }
    }

    const rows = await sql`
      INSERT INTO user_roles (user_id, email, name, role)
      VALUES (${userId}, ${email}, ${name}, ${defaultRole}::user_role)
      ON CONFLICT (user_id) DO UPDATE
        SET email = COALESCE(EXCLUDED.email, user_roles.email),
            name = COALESCE(EXCLUDED.name, user_roles.name)
      RETURNING role::text AS role
    `;

    if (envOrTokenAdmin) return "admin";
    return String(rows[0]?.role || "").toLowerCase() === "admin" ? "admin" : "user";
  } catch {
    return envOrTokenAdmin ? "admin" : "user";
  }
}

/**
 * Extracts and verifies a Neon Auth Bearer JWT from the request.
 * Returns null if no Authorization header is present (unless required=true).
 */
export async function authenticateRequest(req, { required = false } = {}) {
  const header = req.headers?.authorization || req.headers?.Authorization || "";
  const match = typeof header === "string" ? header.match(/^Bearer\s+(.+)$/i) : null;
  const token = match ? match[1].trim() : "";

  if (!token) {
    if (required) throw new AuthError("Sign in required", 401);
    return null;
  }

  try {
    const jwks = getJwks();
    const { payload } = await jwtVerify(token, jwks);
    if (!payload?.sub) {
      throw new AuthError("Invalid token subject", 401);
    }
    const userId = String(payload.sub);
    const email = payload.email ? String(payload.email) : null;
    const name = payload.name ? String(payload.name) : null;
    const role = await resolveUserRole(userId, payload.role, { email, name });
    return {
      id: userId,
      email,
      name,
      role,
      isAdmin: role === "admin",
    };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (!required) return null;
    throw new AuthError("Invalid or expired session token", 401);
  }
}
