import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let cachedClient = null;
let cachedConfigKey = "";

function extractRegionFromEndpoint(endpoint) {
  const m = String(endpoint || "").match(/s3\.([a-z0-9-]+)\.backblazeb2\.com/i);
  return m ? m[1] : "";
}

function getStorageConfig() {
  const rawEndpoint = (process.env.S3_ENDPOINT || "").trim();
  const s3Access = (process.env.S3_ACCESS_KEY_ID || "").trim();
  const s3Secret = (process.env.S3_SECRET_ACCESS_KEY || "").trim();
  const s3Bucket = (process.env.S3_BUCKET_NAME || "").trim();

  if (rawEndpoint && s3Access && s3Secret && s3Bucket) {
    const endpoint = /^https?:\/\//i.test(rawEndpoint) ? rawEndpoint : `https://${rawEndpoint}`;
    const region =
      (process.env.S3_REGION || "").trim() ||
      extractRegionFromEndpoint(endpoint) ||
      "us-east-1";
    return {
      endpoint: endpoint.replace(/\/+$/, ""),
      region,
      accessKeyId: s3Access,
      secretAccessKey: s3Secret,
      bucket: s3Bucket,
    };
  }

  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim();
  if (accountId && accessKeyId && secretAccessKey && bucket) {
    return {
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      region: "auto",
      accessKeyId,
      secretAccessKey,
      bucket,
    };
  }
  return null;
}

export function isR2Configured() {
  return Boolean(getStorageConfig());
}

function getClient() {
  const cfg = getStorageConfig();
  if (!cfg) {
    throw new Error("Server misconfigured: Object storage env vars (S3_* or R2_*) are incomplete");
  }
  const key = `${cfg.endpoint}|${cfg.region}|${cfg.accessKeyId}|${cfg.bucket}`;
  if (!cachedClient || cachedConfigKey !== key) {
    cachedConfigKey = key;
    cachedClient = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  return { client: cachedClient, bucket: cfg.bucket };
}

/** Uploads a sanitized 320x320 WebP buffer to Cloudflare R2. */
export async function uploadGestureWebp(key, buffer, isPublic = false) {
  const { client, bucket } = getClient();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: "image/webp",
      CacheControl: isPublic
        ? "public, max-age=86400, stale-while-revalidate=604800"
        : "private, max-age=3600",
    })
  );
}

/** Deletes a gesture image object from Cloudflare R2. */
export async function deleteGestureObject(key) {
  if (!key) return;
  const { client, bucket } = getClient();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}

/** Generates a short-lived signed GET URL for a private/pending R2 image. */
export async function getSignedGestureUrl(key, expiresInSeconds = 3600) {
  const { client, bucket } = getClient();
  const cmd = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
}

// Replacing an image creates a new object key even when the gesture ID stays the same.
export function imageVersion(key) {
  return createHash("sha256").update(key).digest("hex").slice(0, 24);
}

export async function readGestureImage(key) {
  const { client, bucket } = getClient();
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await result.Body.transformToByteArray());
}

export async function resolveGestureImageUrl(row) {
  if (row.visibility === "public" && row.status === "approved") {
    return `/api/gestures/${row.id}?image=${imageVersion(row.image_key)}`;
  }
  return getSignedGestureUrl(row.image_key, 3600);
}
