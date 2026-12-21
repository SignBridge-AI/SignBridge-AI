import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let cachedClient = null;

function getStorageConfig() {
  const {
    AWS_ENDPOINT_URL_S3: endpoint,
    AWS_REGION: region,
    AWS_ACCESS_KEY_ID: accessKeyId,
    AWS_SECRET_ACCESS_KEY: secretAccessKey,
    NEON_BUCKET_NAME: bucket,
  } = process.env;
  if (!endpoint || !region || !accessKeyId || !secretAccessKey || !bucket) return null;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".neon.tech")) {
    throw new Error("Expected the Neon branch storage endpoint");
  }
  return { endpoint: url.origin, region, accessKeyId, secretAccessKey, bucket };
}

export function isStorageConfigured() {
  return Boolean(getStorageConfig());
}

function getClient() {
  const cfg = getStorageConfig();
  if (!cfg) throw new Error("Missing Neon Object Storage configuration");
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: true,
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

/** Uploads a sanitized 320x320 WebP buffer to Neon Object Storage. */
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

/** Deletes a gesture image object from Neon Object Storage. */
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

/** Generates a short-lived signed GET URL for a private or pending image. */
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
