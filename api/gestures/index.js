import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { authenticateRequest } from "../../lib/auth.js";
import { ensureSchema, getSql } from "../../lib/db.js";
import { handleApiError, readJsonBody, sendJson } from "../../lib/http.js";
import { moderatePublicImage } from "../../lib/moderation.js";
import {
  deleteGestureObject,
  isStorageConfigured,
  resolveGestureImageUrl,
  uploadGestureWebp,
} from "../../lib/storage.js";
import {
  decodeImageBuffer,
  gestureUploadSchema,
  sanitizeToWebp320,
} from "../../lib/validation.js";

const PAGE_SIZE = 30;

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
  if (!vec.length) return base;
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
  if (process.env.DATABASE_URL && isStorageConfigured()) {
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
      if (!process.env.DATABASE_URL || !isStorageConfigured()) {
        return sendJson(res, 200, { configured: false, gestures: [] });
      }

      await ensureSchema();
      const sql = getSql();
      const user = await authenticateRequest(req, { required: false });
      const wantAdminQueue = Boolean(user?.isAdmin && req.query?.admin === "1");

      const query = req.query || {};
      const page = Number(query.page ?? 1);
      if (!Number.isSafeInteger(page) || page < 1 || page > 2147483647) {
        return sendJson(res, 400, { error: "Invalid page" });
      }
      const detector = query.mode === "detect";
      const scope = ["private", "public"].includes(query.scope) ? query.scope : "both";
      const status = ["pending", "approved", "rejected", "reviewed"].includes(query.status)
        ? query.status : "all";
      const search = String(query.q || "").trim().slice(0, 128);
      const size = detector ? 200 : PAGE_SIZE;
      // Reference pages can begin with built-in and device-only cards.
      const prefix = !detector && !wantAdminQueue && Number.isSafeInteger(Number(query.prefix))
        ? Math.max(0, Number(query.prefix)) : 0;
      const start = (page - 1) * size;
      const limit = Math.min(size, Math.max(0, start + size - prefix));
      const offset = Math.max(0, start - prefix);
      const result = await sql`
        WITH accessible AS (
          SELECT id, status, created_at
          FROM custom_gestures
          WHERE CASE WHEN ${wantAdminQueue}::boolean THEN visibility = 'public'
            ELSE ((visibility = 'public' AND status = 'approved') OR user_id = ${user?.id || null})
              AND (${scope} = 'both' OR visibility = ${scope})
            END
            AND strpos(lower(name), lower(${search})) > 0
        ), selected AS (
          SELECT id FROM accessible
          WHERE NOT ${wantAdminQueue}::boolean OR ${status} = 'all'
            OR status = ${status} OR (${status} = 'reviewed' AND status <> 'pending')
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit} OFFSET ${offset}
        ), counts AS (
          SELECT count(*)::int AS total,
            (count(*) FILTER (WHERE status = 'pending'))::int AS pending,
            (count(*) FILTER (WHERE status = 'approved'))::int AS approved,
            (count(*) FILTER (WHERE status = 'rejected'))::int AS rejected
          FROM accessible
        )
        SELECT counts.*, cg.id, cg.name, cg.user_id, cg.hands_count,
          cg.visibility, cg.status, cg.created_at, cg.image_key,
          CASE WHEN ${detector}::boolean THEN cg.vec END AS vec, cg.wrist_dist_norm,
          ur.name AS owner_name, CASE WHEN ${wantAdminQueue}::boolean THEN ur.email END AS owner_email
        FROM counts LEFT JOIN selected ON true
        LEFT JOIN custom_gestures cg ON selected.id = cg.id
        LEFT JOIN user_roles ur ON ur.user_id = cg.user_id
        ORDER BY cg.created_at DESC, cg.id DESC
      `;
      const { total, pending, approved, rejected } = result[0];
      const rows = result.filter(row => row.id);
      const gestures = await Promise.all(
        rows.map(async (row) => {
          const imgUrl = detector ? undefined : await resolveGestureImageUrl(row);
          return formatRow(row, imgUrl, user?.id || null, wantAdminQueue);
        })
      );

      return sendJson(res, 200, {
        configured: true,
        isAdmin: Boolean(user?.isAdmin),
        page, total, pageSize: size,
        stats: wantAdminQueue ? { pending, approved, rejected } : undefined,
        gestures,
      });
    }

    if (req.method === "POST") {
      if (!process.env.DATABASE_URL || !isStorageConfigured()) {
        return sendJson(res, 503, { error: "Cloud storage is not configured on this server yet" });
      }

      const user = await authenticateRequest(req, { required: true });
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
