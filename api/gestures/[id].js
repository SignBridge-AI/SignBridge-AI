import { authenticateRequest } from "../../lib/auth.js";
import { ensureSchema, getSql } from "../../lib/db.js";
import { handleApiError, readJsonBody, sendJson } from "../../lib/http.js";
import { deleteGestureObject, imageVersion, isStorageConfigured, readGestureImage } from "../../lib/storage.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    if (!process.env.DATABASE_URL || !isStorageConfigured()) {
      return sendJson(res, 503, { error: "Cloud storage is not configured" });
    }

    const id = String(req.query?.id || "").trim();
    if (!UUID_RE.test(id)) {
      return sendJson(res, 400, { error: "Invalid gesture ID" });
    }

    if (req.method === "GET") {
      const sql = getSql();
      const [approved] = await sql`
        SELECT image_key FROM custom_gestures
        WHERE id = ${id} AND visibility = 'public' AND status = 'approved'
      `;
      if (!approved || req.query.image !== imageVersion(approved.image_key)) {
        return sendJson(res, 404, { error: "Image unavailable" });
      }
      let bytes;
      try {
        bytes = await readGestureImage(approved.image_key);
      } catch (error) {
        const missing = error.$metadata?.httpStatusCode === 404;
        return sendJson(res, missing ? 404 : 503, { error: "Image unavailable" });
      }
      res.setHeader("Content-Type", "image/webp");
      res.setHeader("Cache-Control", "public, max-age=86400, immutable");
      return res.end(bytes);
    }

    const user = await authenticateRequest(req, { required: true });
    await ensureSchema();
    const sql = getSql();

    const rows = await sql`
      SELECT id, user_id, image_key, visibility, status
      FROM custom_gestures
      WHERE id = ${id}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      return sendJson(res, 404, { error: "Gesture not found" });
    }

    if (req.method === "DELETE") {
      if (row.user_id !== user.id && !user.isAdmin) {
        return sendJson(res, 403, { error: "You can only delete your own gestures" });
      }
      await sql`DELETE FROM custom_gestures WHERE id = ${id}`;
      await deleteGestureObject(row.image_key).catch(() => {});
      return sendJson(res, 200, { deleted: true, id });
    }

    if (req.method === "PATCH") {
      if (!user.isAdmin) {
        return sendJson(res, 403, { error: "Admin access required" });
      }
      const body = await readJsonBody(req);
      const nextStatus = body?.status;
      if (nextStatus !== "approved" && nextStatus !== "rejected") {
        return sendJson(res, 400, { error: "Status must be 'approved' or 'rejected'" });
      }
      const updated = await sql`
        UPDATE custom_gestures
        SET status = ${nextStatus}, updated_at = now()
        WHERE id = ${id}
        RETURNING id, status
      `;
      return sendJson(res, 200, { gesture: updated[0] });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return handleApiError(res, err);
  }
}
