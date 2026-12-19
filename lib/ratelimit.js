import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const memoryBuckets = new Map();
let upstashUploadLimiter = null;

function getUpstashUploadLimiter() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  if (!upstashUploadLimiter) {
    const redis = new Redis({ url, token });
    upstashUploadLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(12, "1 h"),
      prefix: "signbridge:upload",
    });
  }
  return upstashUploadLimiter;
}

function checkMemoryLimit(key, maxHits, windowMs) {
  const now = Date.now();
  const hits = (memoryBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (hits.length >= maxHits) {
    memoryBuckets.set(key, hits);
    return { allowed: false, remaining: 0 };
  }
  hits.push(now);
  memoryBuckets.set(key, hits);
  return { allowed: true, remaining: maxHits - hits.length };
}

/** Enforces per-user upload rate limit (12 uploads / hour). */
export async function checkUploadRateLimit(userId) {
  const limiter = getUpstashUploadLimiter();
  if (limiter) {
    const res = await limiter.limit(userId);
    return { allowed: res.success, remaining: res.remaining };
  }
  return checkMemoryLimit(`up:${userId}`, 12, 60 * 60 * 1000);
}
