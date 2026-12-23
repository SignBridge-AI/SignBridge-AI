import {
  consumeAuthErrorFromUrl,
  getAuthConfig,
  getSession,
  prepareProviderConnections,
  signInWithGitHub,
  signInWithGoogle,
  signInWithMicrosoft,
  signOutUser,
} from "./auth.js";

const titleEl = document.getElementById("signinTitle");
const subEl = document.getElementById("signinSubtitle");
const outPanel = document.getElementById("signinSignedOutPanel");
const inPanel = document.getElementById("signinSignedInPanel");
const googleBtn = document.getElementById("signinGoogleBtn");
const microsoftBtn = document.getElementById("signinMicrosoftBtn");
const githubBtn = document.getElementById("signinGitHubBtn");
const providerBtns = [googleBtn, microsoftBtn, githubBtn].filter(Boolean);
prepareProviderConnections(googleBtn, microsoftBtn, githubBtn);
const msgEl = document.getElementById("signinMsg");
const avatarEl = document.getElementById("signinAvatar");
const nameEl = document.getElementById("signinUserName");
const emailEl = document.getElementById("signinUserEmail");
const signOutBtn = document.getElementById("signinSignOutBtn");

function getSafeNextUrl() {
  const next = new URLSearchParams(window.location.search).get("next") || "";
  if (next.startsWith("/") && !next.startsWith("//")) {
    return `${window.location.origin}${next}`;
  }
  return `${window.location.origin}/`;
}

function setMsg(text, kind = "") {
  if (!msgEl) return;
  msgEl.textContent = text;
  msgEl.className = `auth-status-msg ${kind}`.trim();
  msgEl.hidden = !text;
}

function renderSignedIn(user) {
  if (titleEl) titleEl.textContent = "Signed in to";
  if (subEl) subEl.textContent = "Your account is active";
  if (outPanel) outPanel.hidden = true;
  if (inPanel) inPanel.hidden = false;

  const displayName = user?.name || user?.email || "User";
  if (nameEl) nameEl.textContent = displayName;
  if (emailEl) emailEl.textContent = user?.email || "";

  if (avatarEl) {
    avatarEl.replaceChildren();
    const initial = String(displayName).trim().charAt(0).toUpperCase() || "U";
    if (user?.image) {
      const img = document.createElement("img");
      img.className = "user-avatar-img";
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.src = user.image;
      img.onerror = () => {
        avatarEl.textContent = initial;
      };
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = initial;
    }
  }
}

function renderSignedOut(cloudEnabled) {
  if (titleEl) titleEl.textContent = "Sign in to";
  if (subEl) subEl.textContent = "Save and sync your custom gestures";
  if (inPanel) inPanel.hidden = true;
  if (outPanel) outPanel.hidden = false;

  for (const pBtn of providerBtns) {
    pBtn.disabled = !cloudEnabled;
    pBtn.classList.remove("is-loading");
    pBtn.removeAttribute("aria-busy");
  }
  if (!cloudEnabled) {
    setMsg("Run `npm run dev` (or configure NEON_AUTH_URL) to enable sign-in.", "info");
  } else {
    setMsg("");
  }
}

async function init() {
  const oauthErr = consumeAuthErrorFromUrl();
  const [cfg, session] = await Promise.all([getAuthConfig(), getSession()]);
  if (session?.user) {
    renderSignedIn(session.user);
  } else {
    renderSignedOut(Boolean(cfg?.enabled));
    if (oauthErr) {
      setMsg(oauthErr.message, "error");
    }
  }

  const startSocialLogin = async (btn, action, errorLabel) => {
    if (!cfg?.enabled) return;
    for (const pBtn of providerBtns) pBtn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    setMsg("");
    try {
      await action();
    } catch (err) {
      for (const pBtn of providerBtns) pBtn.disabled = !cfg?.enabled;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      setMsg(err?.message || errorLabel, "error");
    }
  };

  googleBtn?.addEventListener("click", () => {
    startSocialLogin(googleBtn, () => signInWithGoogle(getSafeNextUrl()), "Google sign-in unavailable");
  });

  microsoftBtn?.addEventListener("click", () => {
    startSocialLogin(microsoftBtn, () => signInWithMicrosoft(getSafeNextUrl()), "Microsoft sign-in unavailable");
  });

  githubBtn?.addEventListener("click", () => {
    startSocialLogin(githubBtn, () => signInWithGitHub(getSafeNextUrl()), "GitHub sign-in unavailable");
  });

  signOutBtn?.addEventListener("click", async () => {
    signOutBtn.disabled = true;
    try {
      await signOutUser();
      renderSignedOut(Boolean(cfg?.enabled));
    } finally {
      signOutBtn.disabled = false;
    }
  });

  window.addEventListener("signbridge:authchange", (e) => {
    const user = e.detail?.user || null;
    if (user) {
      renderSignedIn(user);
    } else {
      renderSignedOut(Boolean(cfg?.enabled));
    }
  });
}

init();
