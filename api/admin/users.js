import { authenticateRequest } from "../../lib/auth.js";
import { ensureSchema, getSql } from "../../lib/db.js";
import { handleApiError, readJsonBody, sendJson } from "../../lib/http.js";

export default async function handler(req, res) {
  try {
    if (req.method === "GET" && req.query?.check === "1") {
      if (!process.env.DATABASE_URL) {
        return sendJson(res, 200, { isAdmin: false });
      }
      const maybeUser = await authenticateRequest(req, { required: false });
      return sendJson(res, 200, { isAdmin: Boolean(maybeUser?.isAdmin) });
    }

    if (!process.env.DATABASE_URL) {
      return sendJson(res, 503, { error: "Database is not configured" });
    }

    const user = await authenticateRequest(req, { required: true });
    if (!user.isAdmin) {
      return sendJson(res, 403, { error: "Admin access required" });
    }

    await ensureSchema();
    const sql = getSql();

    if (req.method === "GET") {
      const [rows, accountRows] = await Promise.all([
        sql`
          SELECT r.user_id, r.email, r.name, r.role::text AS role, r.updated_at, u.image
          FROM user_roles r
          LEFT JOIN neon_auth."user" u ON u.id::text = r.user_id
          ORDER BY
            CASE WHEN r.role = 'admin' THEN 0 ELSE 1 END,
            r.updated_at DESC,
            r.email ASC NULLS LAST, r.user_id
        `,
        sql`
          SELECT "userId"::text AS user_id, "providerId"::text AS provider_id
          FROM neon_auth.account
        `.catch((err) => {
          console.error("[admin/users] neon_auth.account query failed:", err?.message || err);
          return [];
        }),
      ]);
      const providerMap = new Map();
      for (const a of accountRows) {
        const uid = a?.user_id ? String(a.user_id) : "";
        const pid = a?.provider_id ? String(a.provider_id).trim().toLowerCase() : "";
        if (!uid || !pid) continue;
        if (!providerMap.has(uid)) providerMap.set(uid, new Set());
        providerMap.get(uid).add(pid);
      }
      return sendJson(res, 200, {
        currentUserId: user.id,
        users: rows.map((r) => ({
          userId: r.user_id,
          email: r.email || null,
          name: r.name || null,
          image: r.image || null,
          role: r.role === "admin" ? "admin" : "user",
          providers: providerMap.has(r.user_id)
            ? Array.from(providerMap.get(r.user_id)).sort()
            : [],
          isSelf: r.user_id === user.id,
          updatedAt: r.updated_at,
        })),
      });
    }

    if (req.method === "PATCH") {
      const body = await readJsonBody(req);
      const targetUserId = String(body?.userId || "").trim();
      const nextRole = String(body?.role || "").trim().toLowerCase();

      if (!targetUserId) {
        return sendJson(res, 400, { error: "Missing userId" });
      }
      if (nextRole !== "admin" && nextRole !== "user") {
        return sendJson(res, 400, { error: "Role must be 'admin' or 'user'" });
      }
      if (targetUserId === user.id && nextRole !== "admin") {
        return sendJson(res, 400, { error: "You cannot remove your own admin role here" });
      }

      const updated = await sql`
        UPDATE user_roles
        SET role = ${nextRole}::user_role, updated_at = now()
        WHERE user_id = ${targetUserId}
        RETURNING user_id, email, name, role::text AS role, updated_at
      `;
      if (!updated[0]) {
        return sendJson(res, 404, { error: "User not found" });
      }

      await sql`
        UPDATE neon_auth."user"
        SET role = ${nextRole}
        WHERE id::text = ${targetUserId}
      `.catch(() => {});

      const r = updated[0];
      return sendJson(res, 200, {
        user: {
          userId: r.user_id,
          email: r.email || null,
          name: r.name || null,
          role: r.role === "admin" ? "admin" : "user",
          isSelf: r.user_id === user.id,
          updatedAt: r.updated_at,
        },
      });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return handleApiError(res, err);
  }
}
