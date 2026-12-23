let configPromise = null;
let cachedSession = null;
let inFlightSessionPromise = null;
let cachedToken = null;
let tokenFetchedAt = 0;
let inFlightTokenPromise = null;

const TOKEN_TTL_MS = 4 * 60 * 1000;
const AUTH_HINT_KEY = "signbridge_auth_hint_v1";
const AUTH_CFG_KEY = "signbridge_auth_cfg_v1";

/** Returns last known non-sensitive UI user profile ({ name, email, image }) for instant navbar hydration. */
export function getCachedUserHint() {
  try {
    const raw = localStorage.getItem(AUTH_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && (parsed.name || parsed.email) ? parsed : null;
  } catch {
    return null;
  }
}

function saveUserHint(user) {
  try {
    if (user && (user.name || user.email)) {
      localStorage.setItem(
        AUTH_HINT_KEY,
        JSON.stringify({
          id: user.id || null,
          name: user.name || null,
          email: user.email || null,
          image: user.image || null,
          emailVerified: Boolean(user.emailVerified),
          createdAt: user.createdAt || null,
        })
      );
    } else {
      localStorage.removeItem(AUTH_HINT_KEY);
      localStorage.removeItem("signbridge_admin_hint_v1");
      sessionStorage.removeItem("signbridge_admin_data_v2");
      sessionStorage.removeItem("signbridge_session_links_v1");
      document.documentElement.classList.remove("is-admin-cached");
    }
  } catch {
    // ignore storage errors
  }
}

/** Loads public Neon Auth availability from /api/auth/config (with sessionStorage fast-path). */
export async function getAuthConfig() {
  if (!configPromise) {
    try {
      const cached = sessionStorage.getItem(AUTH_CFG_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.enabled === true) {
          configPromise = Promise.resolve(parsed);
          return configPromise;
        }
      }
    } catch {
      // ignore
    }
    configPromise = fetch("./api/auth/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { enabled: false, authUrl: null }))
      .then((cfg) => {
        if (cfg && cfg.enabled === true) {
          try {
            sessionStorage.setItem(AUTH_CFG_KEY, JSON.stringify(cfg));
          } catch {
            // ignore
          }
        }
        return cfg;
      })
      .catch(() => ({ enabled: false, authUrl: null }));
  }
  return configPromise;
}

function notifyAuthChange(detail) {
  window.dispatchEvent(new CustomEvent("signbridge:authchange", { detail }));
}

async function authFetch(path, options = {}) {
  const cfg = await getAuthConfig();
  if (!cfg.enabled) {
    throw new Error("Cloud authentication is not configured yet");
  }
  return requestAuth(path, options);
}

async function requestAuth(path, options = {}) {
  const url = `./api/auth${path}`;
  const res = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `Auth request failed (${res.status})`);
  }
  return data;
}

function consumeVerifierFromUrl() {
  const url = new URL(window.location.href);
  const verifier = url.searchParams.get("neon_auth_session_verifier");
  if (!verifier) return null;
  url.searchParams.delete("neon_auth_session_verifier");
  window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  return verifier;
}

/** Retrieves the active Neon Auth session (exchanging OAuth verifier once if present). */
export async function getSession(forceRefresh = false) {
  const verifier = consumeVerifierFromUrl();

  if (!forceRefresh && !verifier && cachedSession !== null) {
    return cachedSession;
  }

  if (inFlightSessionPromise && !forceRefresh) {
    return inFlightSessionPromise;
  }

  inFlightSessionPromise = (async () => {
    try {
      const qs = verifier
        ? `?neon_auth_session_verifier=${encodeURIComponent(verifier)}`
        : "";
      // The same-origin proxy validates configuration. Exchange a one-use
      // verifier immediately while the UI loads public configuration.
      const data = verifier
        ? await requestAuth(`/get-session${qs}`)
        : await authFetch("/get-session");
      cachedSession = data?.user ? data : null;
      saveUserHint(cachedSession?.user || null);
      if (!cachedSession) {
        cachedToken = null;
        tokenFetchedAt = 0;
      } else if (verifier) {
        notifyAuthChange({ user: cachedSession.user });
      }
      return cachedSession;
    } catch {
      cachedSession = null;
      cachedToken = null;
      tokenFetchedAt = 0;
      return null;
    } finally {
      inFlightSessionPromise = null;
    }
  })();

  return inFlightSessionPromise;
}

/** Retrieves a short-lived EdDSA JWT from Neon Auth for API Authorization headers. */
export async function getJwtToken(forceRefresh = false) {
  if (!forceRefresh && cachedToken && Date.now() - tokenFetchedAt < TOKEN_TTL_MS) {
    return cachedToken;
  }
  if (!forceRefresh && inFlightTokenPromise) {
    return inFlightTokenPromise;
  }
  const cfg = await getAuthConfig();
  if (!cfg.enabled) return null;

  inFlightTokenPromise = (async () => {
    try {
      const data = await authFetch("/token", { method: "GET" });
      const token = data?.token || null;
      cachedToken = token;
      tokenFetchedAt = token ? Date.now() : 0;
      return token;
    } catch {
      cachedToken = null;
      tokenFetchedAt = 0;
      return null;
    } finally {
      inFlightTokenPromise = null;
    }
  })();

  return inFlightTokenPromise;
}

export async function signInWithEmail(email, password) {
  const data = await authFetch("/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  cachedSession = null;
  cachedToken = null;
  const session = await getSession(true);
  const user = session?.user || data?.user || null;
  if (user && !cachedSession) {
    cachedSession = { user };
  }
  saveUserHint(user);
  notifyAuthChange({ user });
  return { session: cachedSession, user };
}

export async function signUpWithEmail(name, email, password) {
  const data = await authFetch("/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ name, email, password }),
  });
  cachedSession = null;
  cachedToken = null;
  const session = await getSession(true);
  const user = session?.user || (data?.token && data?.user ? data.user : null);

  if (user) {
    if (!cachedSession) cachedSession = { user };
    saveUserHint(user);
    notifyAuthChange({ user });
    return { session: cachedSession, user, verificationRequired: false };
  }

  return {
    session: null,
    user: null,
    verificationRequired: Boolean(data?.user),
    email: data?.user?.email || email,
  };
}

export function prepareProviderConnections(google, microsoft, github) {
  for (const [button, origin] of [
    [google, "https://accounts.google.com"],
    [microsoft, "https://login.microsoftonline.com"],
    [github, "https://github.com"],
  ]) {
    const connect = () => {
      if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return;
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = origin;
      document.head.append(link);
    };
    button?.addEventListener("pointerenter", connect);
    button?.addEventListener("focus", connect);
  }
}

export async function signInWithSocial(provider, callbackURL = window.location.href) {
  const data = await authFetch("/sign-in/social", {
    method: "POST",
    body: JSON.stringify({
      provider,
      callbackURL,
    }),
  });
  if (data?.url) {
    window.location.href = data.url;
  }
  return data;
}

const AUTH_ERROR_MESSAGES = {
  account_not_linked:
    "An account with this email already exists. Please sign in using the provider you originally used (for example, Google).",
  unable_to_link_account:
    "Could not link this account automatically. Please sign in with your original provider.",
  access_denied: "Sign-in was cancelled. Please try again.",
};

/** Reads and removes any OAuth ?error=... query parameter from the current URL. */
export function consumeAuthErrorFromUrl() {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("error");
  if (!code) return null;
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  return {
    code,
    message:
      AUTH_ERROR_MESSAGES[code] ||
      "Sign-in could not be completed. Please try again.",
  };
}

export function signInWithGoogle(callbackURL = window.location.href) {
  return signInWithSocial("google", callbackURL);
}

export function signInWithMicrosoft(callbackURL = window.location.href) {
  return signInWithSocial("microsoft", callbackURL);
}

export function signInWithGitHub(callbackURL = window.location.href) {
  return signInWithSocial("github", callbackURL);
}

export async function signOutUser() {
  try {
    await authFetch("/sign-out", { method: "POST", body: "{}" });
  } finally {
    cachedSession = null;
    cachedToken = null;
    tokenFetchedAt = 0;
    saveUserHint(null);
    notifyAuthChange({ user: null });
  }
}
