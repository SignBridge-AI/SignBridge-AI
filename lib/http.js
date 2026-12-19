import { AuthError } from "./auth.js";

export function sendJson(res, status, payload, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req, maxBytes = 7 * 1024 * 1024) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error("Request body too large");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON request body");
    err.status = 400;
    throw err;
  }
}

export function handleApiError(res, err) {
  if (err instanceof AuthError) {
    return sendJson(res, err.status, { error: err.message });
  }
  const status = typeof err?.status === "number" ? err.status : 500;
  const message = status >= 500 ? err?.message || "Internal server error" : err.message;
  if (status >= 500) {
    console.error("[API Error]", err);
  }
  return sendJson(res, status, { error: message });
}
