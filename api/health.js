import { getSql } from "../lib/db.js";
import { handleApiError, sendJson } from "../lib/http.js";
import { isStorageConfigured } from "../lib/storage.js";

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
      ok: dbOk && isStorageConfigured() && Boolean(process.env.NEON_AUTH_URL),
      db: dbOk,
      authConfigured: Boolean(process.env.NEON_AUTH_URL),
      storageConfigured: isStorageConfigured(),
    });
  } catch (err) {
    return handleApiError(res, err);
  }
}
