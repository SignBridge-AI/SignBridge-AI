import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isStorageConfigured } from "./lib/storage.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(ROOT, "web");
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function loadEnvFile(filename) {
  const full = path.join(ROOT, filename);
  if (!fs.existsSync(full)) return;
  const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env) || process.env[key] === "") {
      process.env[key] = val;
    }
  }
}

loadEnvFile(".env");
loadEnvFile(".env.local");

const [
  { default: healthHandler },
  { default: authConfigHandler },
  { default: authProxyHandler },
  { default: gesturesIndexHandler },
  { default: gestureByIdHandler },
  { default: adminUsersHandler },
] = await Promise.all([
  import("./api/health.js"),
  import("./api/auth/config.js"),
  import("./lib/auth-proxy.js"),
  import("./api/gestures/index.js"),
  import("./api/gestures/[id].js"),
  import("./api/admin/users.js"),
]);

function resolveStaticPath(pathname) {
  const aliases = {
    "/": "/index.html",
    "/sign": "/signin.html",
    "/login": "/signin.html",
  };
  const clean = aliases[pathname] || pathname;
  const candidate = path.normalize(path.join(WEB_DIR, clean));
  if (!candidate.startsWith(WEB_DIR)) return null;

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }
  const withHtml = `${candidate}.html`;
  if (fs.existsSync(withHtml) && fs.statSync(withHtml).isFile()) {
    return withHtml;
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  req.query = Object.fromEntries(url.searchParams.entries());

  try {
    if (pathname === "/api/health") {
      return await healthHandler(req, res);
    }
    if (pathname === "/api/auth/config") {
      return await authConfigHandler(req, res);
    }
    if (pathname.startsWith("/api/auth/")) {
      return await authProxyHandler(req, res);
    }
    if (pathname === "/api/gestures") {
      return await gesturesIndexHandler(req, res);
    }
    if (pathname.startsWith("/api/gestures/")) {
      req.query.id = pathname.slice("/api/gestures/".length);
      return await gestureByIdHandler(req, res);
    }
    if (pathname === "/api/admin/users") {
      return await adminUsersHandler(req, res);
    }

    const filePath = resolveStaticPath(pathname);
    if (!filePath) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.end("Not found");
    }

    const ext = path.extname(filePath).toLowerCase();
    res.statusCode = 200;
    res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error("[dev-server]", err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end("Internal server error");
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`SignBridge AI local server running at http://localhost:${PORT}`);
  console.log(
    `Config loaded -> DB: ${Boolean(process.env.DATABASE_URL)} | Auth: ${Boolean(process.env.NEON_AUTH_URL)} | Storage: ${isStorageConfigured()}`
  );
});
