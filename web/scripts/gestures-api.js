import { getJwtToken } from "./auth.js";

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
export async function fetchCloudGestures({ includeAdmin = false } = {}) {
  try {
    const headers = await buildAuthHeaders(false);
    const qs = includeAdmin ? "?admin=1" : "";
    const res = await fetch(`./api/gestures${qs}`, {
      headers,
      cache: "no-store",
    });
    if (!res.ok) {
      return { configured: false, isAdmin: false, gestures: [] };
    }
    return await res.json();
  } catch {
    return { configured: false, isAdmin: false, gestures: [] };
  }
}

/** Uploads a custom gesture + WebP thumbnail to Neon Postgres + Cloudflare R2. */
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
  return data;
}

/** Deletes a user's cloud gesture from Neon Postgres and Cloudflare R2. */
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
