import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { authenticateRequest } from "../../lib/auth.js";
import { ensureSchema, getSql } from "../../lib/db.js";
import { handleApiError, readJsonBody, sendJson } from "../../lib/http.js";
import { moderatePublicImage } from "../../lib/moderation.js";
import {
  deleteGestureObject,
  isR2Configured,
  resolveGestureImageUrl,
  uploadGestureWebp,
} from "../../lib/r2.js";
import { checkUploadRateLimit } from "../../lib/ratelimit.js";
import {
  decodeImageBuffer,
  gestureUploadSchema,
  sanitizeToWebp320,
} from "../../lib/validation.js";

const MAX_USER_GESTURES = 50;

function formatRow(row, imageUrl, currentUserId, includeOwnerInfo = false) {
  const vec = Array.isArray(row.vec) ? row.vec.map(Number) : [];
  const base = {
    id: row.id,
    name: row.name,
    image: imageUrl,
    handsCount: Number(row.hands_count),
    visibility: row.visibility,
    status: row.status,
    isOwner: Boolean(currentUserId && row.user_id === currentUserId),
    custom: true,
    cloud: true,
    createdAt: row.created_at,
  };
  if (includeOwnerInfo) {
    base.ownerName = row.owner_name || null;
    base.ownerEmail = row.owner_email || null;
  } else if (row.visibility === "public" && row.status === "approved") {
    const name = row.owner_name?.trim();
    base.ownerName = name && !name.includes("@") ? name : null;
  }
  if (base.handsCount === 2) {
    base.vec156 = vec;
    if (typeof row.wrist_dist_norm === "number") {
      base.wristDistNorm = Number(row.wrist_dist_norm);
    }
  } else {
    base.vec78 = vec;
  }
  return base;
}

let builtinCounts;

async function publicCounts() {
  if (!builtinCounts) {
    const gestures = await readFile(new URL("../../web/models/gestures.json", import.meta.url), "utf8");
    const isl = await readFile(new URL("../../web/models/isl_landmarks_weights.json", import.meta.url), "utf8");
    builtinCounts = { gestures: JSON.parse(gestures).gestures.length, isl: JSON.parse(isl).classes.length };
  }
  let approved = 0;
  if (process.env.DATABASE_URL && isR2Configured()) {
    await ensureSchema();
    const sql = getSql();
    const [row] = await sql`
      SELECT count(*)::int AS approved FROM custom_gestures
      WHERE visibility = 'public' AND status = 'approved'
    `;
    approved = row.approved;
  }
  const gestures = builtinCounts.gestures + approved;
  return { gestures, isl: builtinCounts.isl, total: gestures + builtinCounts.isl };
}

export default async function handler(req, res) {
  try {
    if (req.method === "GET") {
      if (req.query?.counts === "1") {
        return sendJson(res, 200, await publicCounts());
      }
      if (!process.env.DATABASE_URL || !isR2Configured()) {
        return sendJson(res, 200, { configured: false, gestures: [] });
      }

      await ensureSchema();
      const sql = getSql();
      const user = await authenticateRequest(req, { required: false });
      const wantAdminQueue = Boolean(user?.isAdmin && req.query?.admin === "1");

      let rows;
      if (wantAdminQueue) {
        rows = await sql`
          SELECT
            cg.id, cg.user_id, cg.name, cg.hands_count, cg.vec, cg.wrist_dist_norm,
            cg.image_key, cg.visibility, cg.status, cg.created_at,
            ur.name AS owner_name, ur.email AS owner_email
          FROM custom_gestures cg
          LEFT JOIN user_roles ur ON ur.user_id = cg.user_id
          WHERE cg.visibility = 'public'
             OR cg.user_id = ${user.id}
          ORDER BY
            CASE WHEN cg.visibility = 'public' AND cg.status = 'pending' THEN 0 ELSE 1 END,
            cg.created_at DESC
          LIMIT 250
        `;
      } else if (user) {
        rows = await sql`
          SELECT id, user_id, name, hands_count, vec, wrist_dist_norm, image_key, visibility, status, created_at,
            (SELECT ur.name FROM user_roles ur WHERE ur.user_id = cg.user_id) AS owner_name
          FROM custom_gestures cg
          WHERE (visibility = 'public' AND status = 'approved')
             OR user_id = ${user.id}
          ORDER BY created_at DESC
          LIMIT 200
        `;
      } else {
        rows = await sql`
          SELECT id, user_id, name, hands_count, vec, wrist_dist_norm, image_key, visibility, status, created_at,
            (SELECT ur.name FROM user_roles ur WHERE ur.user_id = cg.user_id) AS owner_name
          FROM custom_gestures cg
          WHERE visibility = 'public' AND status = 'approved'
          ORDER BY created_at DESC
          LIMIT 150
        `;
      }

      const gestures = await Promise.all(
        rows.map(async (row) => {
          const imgUrl = await resolveGestureImageUrl(row);
          return formatRow(row, imgUrl, user?.id || null, wantAdminQueue);
        })
      );

      return sendJson(res, 200, {
        configured: true,
        isAdmin: Boolean(user?.isAdmin),
        gestures,
      });
    }

    if (req.method === "POST") {
      if (!process.env.DATABASE_URL || !isR2Configured()) {
        return sendJson(res, 503, { error: "Cloud storage is not configured on this server yet" });
      }

      const user = await authenticateRequest(req, { required: true });
      const rate = await checkUploadRateLimit(user.id);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: "Upload rate limit reached. Please try again later." });
      }

      const body = await readJsonBody(req);
      const parsed = gestureUploadSchema.safeParse(body);
      if (!parsed.success) {
        const msg = parsed.error.issues?.[0]?.message || "Invalid gesture payload";
        return sendJson(res, 400, { error: msg });
      }

      const input = parsed.data;
      await ensureSchema();
      const sql = getSql();

      const existingRows = await sql`
        SELECT id, image_key
        FROM custom_gestures
        WHERE user_id = ${user.id} AND lower(name) = lower(${input.name})
        LIMIT 1
      `;
      const existing = existingRows[0] || null;

      if (!existing) {
        const countRows = await sql`
          SELECT count(*)::int AS total
          FROM custom_gestures
          WHERE user_id = ${user.id}
        `;
        if ((countRows[0]?.total || 0) >= MAX_USER_GESTURES) {
          return sendJson(res, 400, {
            error: `Cloud limit of ${MAX_USER_GESTURES} gestures reached. Remove an older gesture first.`,
          });
        }
      }

      const rawBuffer = decodeImageBuffer(input.imageData);
      const webpBuffer = await sanitizeToWebp320(rawBuffer);

      let status = "approved";
      let moderationNote = null;
      if (input.visibility === "public") {
        const mod = await moderatePublicImage(webpBuffer);
        if (!mod.safe) {
          return sendJson(res, 400, {
            error: "This photo did not pass public content safety checks.",
          });
        }
        status = mod.autoApprove ? "approved" : "pending";
        moderationNote = mod.reason;
      }

      const id = existing?.id || crypto.randomUUID();
      const prefix = input.visibility === "public" ? "public" : `private/${user.id}`;
      const imageKey = `${prefix}/${id}-${Date.now()}.webp`;

      await uploadGestureWebp(imageKey, webpBuffer, input.visibility === "public" && status === "approved");

      const vecLiteral = `{${input.vec.map((n) => Number(n.toFixed(5))).join(",")}}`;
      const wristDist = input.handsCount === 2 ? input.wristDistNorm ?? null : null;

      const savedRows = existing
        ? await sql`
            UPDATE custom_gestures
            SET name = ${input.name},
                hands_count = ${input.handsCount},
                vec = ${vecLiteral}::real[],
                wrist_dist_norm = ${wristDist},
                image_key = ${imageKey},
                visibility = ${input.visibility},
                status = ${status},
                updated_at = now()
            WHERE id = ${existing.id} AND user_id = ${user.id}
            RETURNING id, user_id, name, hands_count, vec, wrist_dist_norm, image_key, visibility, status, created_at
          `
        : await sql`
            INSERT INTO custom_gestures (
              id, user_id, name, hands_count, vec, wrist_dist_norm, image_key, visibility, status
            )
            VALUES (
              ${id}, ${user.id}, ${input.name}, ${input.handsCount}, ${vecLiteral}::real[],
              ${wristDist}, ${imageKey}, ${input.visibility}, ${status}
            )
            RETURNING id, user_id, name, hands_count, vec, wrist_dist_norm, image_key, visibility, status, created_at
          `;

      if (existing?.image_key && existing.image_key !== imageKey) {
        deleteGestureObject(existing.image_key).catch(() => {});
      }

      const saved = savedRows[0];
      const imgUrl = await resolveGestureImageUrl(saved);
      return sendJson(res, existing ? 200 : 201, {
        gesture: formatRow(saved, imgUrl, user.id),
        moderationNote,
      });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return handleApiError(res, err);
  }
}
