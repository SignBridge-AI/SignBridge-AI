import { getSql } from "../lib/db.js";
import { handleApiError, sendJson } from "../lib/http.js";
import { isR2Configured } from "../lib/r2.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  try {
    let dbOk = false;
    if (process.env.DATABASE_URL) {
      const sql = getSql();
      await sql`SELECT 1`;
      dbOk = true;
    }
    return sendJson(res, 200, {
      ok: dbOk && isR2Configured() && Boolean(process.env.NEON_AUTH_URL),
      db: dbOk,
      authConfigured: Boolean(process.env.NEON_AUTH_URL),
      r2Configured: isR2Configured(),
    });
  } catch (err) {
    return handleApiError(res, err);
  }
}
