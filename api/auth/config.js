import { sendJson } from "../../lib/http.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  const authUrl = (process.env.NEON_AUTH_URL || "").replace(/\/+$/, "");
  return sendJson(res, 200, {
    enabled: Boolean(authUrl),
    authUrl: authUrl || null,
  });
}
