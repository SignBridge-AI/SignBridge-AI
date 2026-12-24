const socialProviders = new Set(["google", "microsoft", "github"]);
const authRoutes = new Set([
  "POST /sign-in/social",
  "GET /get-session",
  "GET /token",
  "POST /sign-out",
  ...Array.from(socialProviders, provider => `GET /callback/${provider}`),
]);

async function readRawBody(req) {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  if (req.body && typeof req.body === "object") {
    return JSON.stringify(req.body);
  }
  if (typeof req.body === "string") return req.body;
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

function isRequestHttps(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  if (proto) return proto.includes("https");
  const host = String(req.headers.host || "");
  return !host.startsWith("localhost") && !host.startsWith("127.0.0.1");
}

function rewriteSetCookieForClient(cookieStr, isHttps) {
  let out = cookieStr.replace(/;\s*Domain=[^;]+/gi, "");
  if (!isHttps) {
    out = out.replace(/;\s*Secure/gi, "");
    out = out.replace(/;\s*Partitioned/gi, "");
    out = out.replace(/;\s*SameSite=None/gi, "; SameSite=Lax");
    out = out.replace(/^__Secure-/, "sb_sec_").replace(/^__Host-/, "sb_host_");
  }
  return out;
}

function rewriteCookieHeaderForUpstream(cookieHeader) {
  if (!cookieHeader) return "";
  return cookieHeader
    .replace(/\bsb_sec_/g, "__Secure-")
    .replace(/\bsb_host_/g, "__Host-")
    .replace(/\bsb_local_/g, "__Secure-");
}

export default async function handler(req, res) {
  // Both the dev server and the production catch-all route use this proxy.
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const subPath = url.pathname.replace(/^\/api\/auth/, "") || "/";
  if (!authRoutes.has(`${req.method} ${subPath}`)) {
    const { sendJson } = await import("./http.js");
    return sendJson(res, 404, { error: "Unknown authentication route" });
  }

  const authUrl = (process.env.NEON_AUTH_URL || "").replace(/\/+$/, "");
  if (!authUrl) {
    const { sendJson } = await import("./http.js");
    return sendJson(res, 503, { error: "NEON_AUTH_URL is not configured" });
  }

  const targetUrl = `${authUrl}${subPath}${url.search}`;

  const headers = new Headers();
  if (req.headers["content-type"]) {
    headers.set("content-type", String(req.headers["content-type"]));
  }
  const cookie = rewriteCookieHeaderForUpstream(String(req.headers.cookie || ""));
  if (cookie) {
    headers.set("cookie", cookie);
  }
  const origin = req.headers.origin || `${isRequestHttps(req) ? "https" : "http"}://${req.headers.host}`;
  if (origin) {
    headers.set("origin", String(origin));
  }

  try {
    let body = await readRawBody(req);
    if (subPath === "/sign-in/social") {
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        data = null;
      }
      if (!socialProviders.has(data?.provider)) {
        const { sendJson } = await import("./http.js");
        return sendJson(res, 400, { error: "Invalid sign-in provider" });
      }
      headers.set("content-type", "application/json");
      body = JSON.stringify({ provider: data.provider, callbackURL: data.callbackURL });
    }
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
    });

    const isHttps = isRequestHttps(req);
    const setCookies = typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : [];
    if (setCookies.length > 0) {
      res.setHeader(
        "Set-Cookie",
        setCookies.map((c) => rewriteSetCookieForClient(c, isHttps))
      );
    }

    res.statusCode = upstream.status;
    res.setHeader("Cache-Control", "no-store");
    const ct = upstream.headers.get("content-type");
    if (ct) res.setHeader("Content-Type", ct);
    const loc = upstream.headers.get("location");
    if (loc) res.setHeader("Location", loc);

    const buf = Buffer.from(await upstream.arrayBuffer());

    // Enrich /get-session with DB role in one fast SELECT so the UI knows isAdmin on first login
    if (
      subPath === "/get-session" &&
      upstream.status === 200 &&
      ct &&
      ct.includes("application/json") &&
      process.env.DATABASE_URL
    ) {
      try {
        const parsed = JSON.parse(buf.toString("utf8"));
        const uid = parsed?.user?.id ? String(parsed.user.id) : "";
        if (uid) {
          // Keep JWT and database modules off the social redirect path.
          const { isAdminUser } = await import("./auth.js");
          let role = isAdminUser(uid) || String(parsed.user.role || "").toLowerCase() === "admin"
            ? "admin"
            : "user";
          if (role !== "admin") {
            const { getSql } = await import("./db.js");
            const sql = getSql();
            const rows = await sql`
              SELECT role::text AS role FROM user_roles WHERE user_id = ${uid} LIMIT 1
            `.catch(() => []);
            if (String(rows[0]?.role || "").toLowerCase() === "admin") {
              role = "admin";
            }
          }
          parsed.user.role = role;
          parsed.user.isAdmin = role === "admin";
          return res.end(JSON.stringify(parsed));
        }
      } catch {
        // Fall through and return raw upstream response
      }
    }

    res.end(buf);
  } catch (err) {
    console.error("[Auth Proxy Error]", err);
    const { sendJson } = await import("./http.js");
    return sendJson(res, 502, { error: "Failed to reach Neon Auth service" });
  }
}
