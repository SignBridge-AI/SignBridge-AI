import { PAGE_SIZE } from "./pagination.js";
import { getCachedUserHint, getJwtToken } from "./auth.js";

const publicListKey = "signbridge_public_list_v1";
const sessionLinksKey = "signbridge_session_links_v1";

// Reuse a signed link only after the API has authorized the same object again.
function reuseSessionLinks(gestures) {
  const user = getCachedUserHint()?.id;
  if (!user) return;
  try {
    const now = Date.now();
    const saved = JSON.parse(sessionStorage.getItem(sessionLinksKey) || "null");
    const links = saved?.user === user ? saved.links : {};
    for (const [id, link] of Object.entries(links)) {
      if (link.until <= now) delete links[id];
    }
    for (const g of gestures) {
      if (!g.image || (g.visibility === "public" && g.status === "approved")) continue;
      const url = new URL(g.image, location.origin);
      if (!url.searchParams.has("X-Amz-Signature")) continue;
      const previous = links[g.id];
      if (previous && previous.path === url.origin + url.pathname) {
        g.image = previous.url;
      } else {
        links[g.id] = { path: url.origin + url.pathname, url: g.image, until: now + 50 * 60000 };
      }
    }
    sessionStorage.setItem(sessionLinksKey, JSON.stringify({ user, links }));
  } catch {
    // Fresh links still work without session storage.
  }
}

function publicSnapshot(gestures) {
  return gestures.filter(g => g.visibility === "public" && g.status === "approved" &&
    g.image?.startsWith(`/api/gestures/${g.id}?image=`))
    .map(({ id, image, name, ownerName, createdAt, handsCount, visibility, status }) =>
      ({ id, image, name, ownerName, createdAt, handsCount, visibility, status }));
}

function forgetImage(id) {
  try {
    const saved = JSON.parse(localStorage.getItem(publicListKey) || "[]");
    localStorage.setItem(publicListKey, JSON.stringify(saved.filter(g => g.id !== id)));
    const session = JSON.parse(sessionStorage.getItem(sessionLinksKey) || "null");
    if (session?.links) {
      delete session.links[id];
      sessionStorage.setItem(sessionLinksKey, JSON.stringify(session));
    }
  } catch { /* Storage may be disabled. */ }
  navigator.serviceWorker?.controller?.postMessage({ type: "forget-image", id });
}

async function buildAuthHeaders(requireAuth = false) {
  const token = await getJwtToken();
  if (!token && requireAuth) {
    throw new Error("Please sign in to continue");
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Converts a 320x320 canvas to a WebP Data URL (falling back to JPEG if unsupported). */
export function canvasToWebpDataUrl(canvas, quality = 0.8) {
  const webp = canvas.toDataURL("image/webp", quality);
  if (webp.startsWith("data:image/webp")) {
    return webp;
  }
  return canvas.toDataURL("image/jpeg", 0.84);
}

/** Fetches approved public gestures (and user's private gestures when signed in). */
export async function fetchCloudGestures({ includeAdmin = false, reference = false, page = 1, status = "all", scope = "both", q = "", prefix = 0 } = {}) {
  try {
    const headers = await buildAuthHeaders(false);
    const detect = !includeAdmin && !reference;
    const qs = new URLSearchParams({ page, scope, status, q, prefix });
    if (includeAdmin) qs.set("admin", "1");
    if (detect) qs.set("mode", "detect");
    async function readPage(number) {
      qs.set("page", number);
      const res = await fetch("./api/gestures?" + qs, { headers, cache: "no-store" });
      if (!res.ok) throw new Error("Unable to load gestures");
      return res.json();
    }
    const data = await readPage(page);
    if (detect) {
      // Detection needs every template, without thumbnails or one oversized response.
      for (let n = 2; n <= Math.ceil(data.total / data.pageSize); n++) {
        const batch = await readPage(n);
        data.gestures.push(...batch.gestures);
      }
      return data;
    }
    if (Array.isArray(data.gestures)) {
      reuseSessionLinks(data.gestures);
      if (reference && data.configured) {
        try {
          const previous = JSON.parse(localStorage.getItem(publicListKey) || "[]");
          const ids = new Set(data.gestures.map(g => g.id));
          const recent = [...previous.filter(g => !ids.has(g.id)), ...publicSnapshot(data.gestures)];
          localStorage.setItem(publicListKey, JSON.stringify(recent.slice(-500)));
        } catch { /* Offline storage is optional. */ }
      }
    }
    return data;
  } catch (error) {
    if (includeAdmin) throw error;
    if (reference && !includeAdmin) {
      try {
        const saved = JSON.parse(localStorage.getItem(publicListKey) || "[]");
        const items = scope === "private" ? [] : publicSnapshot(saved).reverse()
          .filter(g => g.name.toLowerCase().includes(q.toLowerCase()));
        const start = (page - 1) * PAGE_SIZE - prefix;
        return { configured: false, isAdmin: false, total: items.length,
          gestures: items.slice(Math.max(0, start), Math.max(0, start + PAGE_SIZE)) };
      } catch { /* No valid saved public list. */ }
    }
    return { configured: false, isAdmin: false, gestures: [] };
  }
}

/** Uploads a custom gesture + WebP thumbnail to Neon Postgres + Neon Object Storage. */
export async function uploadCloudGesture(payload) {
  const authHeaders = await buildAuthHeaders(true);
  const res = await fetch("./api/gestures", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Upload failed (${res.status})`);
  }
  if (data.gesture?.id) forgetImage(data.gesture.id);
  return data;
}

/** Deletes a user's cloud gesture from Neon Postgres and Neon Object Storage. */
export async function deleteCloudGesture(id) {
  const authHeaders = await buildAuthHeaders(true);
  const res = await fetch(`./api/gestures/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authHeaders,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Delete failed (${res.status})`);
  }
  forgetImage(id);
  return data;
}

/** Admin action to approve or reject a pending public gesture submission. */
export async function moderateCloudGesture(id, status) {
  const authHeaders = await buildAuthHeaders(true);
  const res = await fetch(`./api/gestures/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify({ status }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Moderation failed (${res.status})`);
  }
  forgetImage(id);
  return data;
}

/** Admin action to list registered user roles from Neon Postgres. */
export async function fetchAdminUsers() {
  const authHeaders = await buildAuthHeaders(true);
  const res = await fetch("./api/admin/users", {
    headers: authHeaders,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to load users (${res.status})`);
  }
  return data;
}

/** Admin action to update a user's role ('user' | 'admin') in Neon Postgres. */
export async function updateAdminUserRole(userId, role) {
  const authHeaders = await buildAuthHeaders(true);
  const res = await fetch("./api/admin/users", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify({ userId, role }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Role update failed (${res.status})`);
  }
  return data;
}
