import sharp from "sharp";
import { z } from "zod";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "heif"]);
const BLOCKED_PUBLIC_WORDS = /\b(nsfw|porn|sex|nude|xxx|fuck|shit|bitch|dick|cock|pussy)\b/i;

export const gestureUploadSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a gesture name")
      .max(24, "Gesture name must be 24 characters or fewer")
      .regex(/^[\p{L}\p{N} _-]+$/u, "Use letters, numbers, spaces, - or _ only"),
    handsCount: z.union([z.literal(1), z.literal(2)]),
    vec: z.array(z.number().finite().min(-15).max(15)),
    wristDistNorm: z.number().finite().min(0).max(20).nullable().optional(),
    visibility: z.enum(["private", "public"]).default("private"),
    imageData: z.string().min(10, "Gesture image is required"),
  })
  .superRefine((val, ctx) => {
    const expectedLen = val.handsCount === 1 ? 78 : 156;
    if (val.vec.length !== expectedLen) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Expected ${expectedLen} feature values for ${val.handsCount}-hand gesture`,
        path: ["vec"],
      });
    }
    if (val.visibility === "public" && BLOCKED_PUBLIC_WORDS.test(val.name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose an appropriate public gesture name",
        path: ["name"],
      });
    }
  });

/** Decodes a Data URL or base64 image string into a raw Buffer (<= 5 MB). */
export function decodeImageBuffer(imageData) {
  const match = imageData.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
  const b64 = match ? match[1] : imageData;
  if (!b64 || b64.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 128) {
    throw new Error("Image exceeds 5 MB upload limit");
  }
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) {
    throw new Error("Invalid or oversized image payload");
  }
  return buf;
}

/**
 * Verifies real image format via sharp (rejecting SVG/non-raster),
 * normalizes to 320x320 WebP (q=80), and strips all EXIF/GPS metadata.
 */
export async function sanitizeToWebp320(rawBuffer) {
  const img = sharp(rawBuffer, { limitInputPixels: 25_000_000 });
  const meta = await img.metadata();
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
    throw new Error("Unsupported image format. Upload JPEG, PNG, or WebP.");
  }

  return img
    .rotate()
    .resize(320, 320, {
      fit: "contain",
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    })
    .webp({ quality: 80 })
    .toBuffer();
}
