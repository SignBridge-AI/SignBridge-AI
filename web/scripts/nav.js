import {
  consumeAuthErrorFromUrl,
  getAuthConfig,
  getCachedUserHint,
  getJwtToken,
  getSession,
  prepareProviderConnections,
  signInWithGitHub,
  signInWithGoogle,
  signInWithMicrosoft,
  signOutUser,
} from "./auth.js";

function initPageLoader() {
  const bar = document.querySelector(".page-loader");
  if (!bar) return;
  let completion;
  let outgoing = false;

  // Carry the outgoing animation's position into the next document before paint.
  window.addEventListener("pagehide", () => {
    if (!outgoing) return;
    const progress = bar.getAnimations?.().find(a => a.animationName === "page-progress");
    try {
      sessionStorage.setItem("sb-loader", JSON.stringify([Date.now(), progress?.currentTime || 0]));
    } catch { /* Storage may be disabled. */ }
  });

  function reset() {
    outgoing = false;
    if (completion) {
      completion.onfinish = null;
      completion.cancel();
      completion = null;
    }
    bar.hidden = true;
  }
  function finish() {
    if (bar.hidden || outgoing) return;
    if (!bar.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      reset();
      return;
    }
    const style = getComputedStyle(bar);
    if (style.opacity === "0") return reset();
    completion = bar.animate([
      { transform: style.transform, opacity: 1, easing: "cubic-bezier(.25,0,.35,1)" },
      { transform: "scaleX(1)", opacity: 1, offset: 0.75 },
      { transform: "scaleX(1)", opacity: 0 },
    ], { duration: 260, fill: "forwards" });
    completion.onfinish = reset;
  }

  if (document.readyState === "complete") finish();
  else window.addEventListener("load", finish, { once: true });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    try { sessionStorage.removeItem("sb-loader"); } catch {}
    reset();
  });

  function start(url) {
    if (url.origin !== location.origin ||
        (url.pathname === location.pathname && url.search === location.search)) return;
    reset();
    outgoing = true;
    bar.style.removeProperty("--loader-delay");
    bar.hidden = false;
  }
  if (window.navigation) {
    window.navigation.addEventListener("navigate", event => {
      if (event.defaultPrevented || event.destination.sameDocument ||
          event.hashChange || event.downloadRequest != null) return;
      start(new URL(event.destination.url));
    });
    window.navigation.addEventListener("navigateerror", reset);
    return;
  }
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
        event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("a[href]");
    if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    start(new URL(link.href, location.href));
  });
}

initPageLoader();

const menuBtn = document.getElementById("mobileMenuBtn");
const drawer = document.getElementById("mobileNavDrawer");
const backdrop = document.getElementById("mobileNavBackdrop");
const footerYear = document.querySelector("#footerYear");
let closeTimer = null;

if (footerYear) {
  footerYear.textContent = String(new Date().getFullYear());
}

function setMenuOpen(open) {
  if (!menuBtn || !drawer) return;
  const shouldOpen = Boolean(open);
  clearTimeout(closeTimer);

  menuBtn.setAttribute("aria-expanded", String(shouldOpen));
  menuBtn.classList.toggle("open", shouldOpen);
  document.body.classList.toggle("nav-open", shouldOpen);

  if (shouldOpen) {
    drawer.hidden = false;
    if (backdrop) backdrop.hidden = false;
    // Force layout so CSS transitions run cleanly from initial closed state
    drawer.getBoundingClientRect();
    requestAnimationFrame(() => {
      drawer.classList.add("is-open");
      backdrop?.classList.add("is-open");
    });
  } else {
    drawer.classList.remove("is-open");
    backdrop?.classList.remove("is-open");
    const hideAfterTransition = () => {
      if (!drawer.classList.contains("is-open")) {
        drawer.hidden = true;
        if (backdrop) backdrop.hidden = true;
      }
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      hideAfterTransition();
    } else {
      closeTimer = setTimeout(hideAfterTransition, 250);
    }
  }
}

menuBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const isClosed = !drawer?.classList.contains("is-open");
  setMenuOpen(isClosed);
});

backdrop?.addEventListener("click", () => setMenuOpen(false));

drawer?.addEventListener("click", (e) => {
  if (e.target.closest("a")) {
    setMenuOpen(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && drawer?.classList.contains("is-open")) {
    setMenuOpen(false);
    menuBtn?.focus();
  }
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 760 && drawer?.classList.contains("is-open")) {
    setMenuOpen(false);
  }
});

// Smooth, flash-free scroll reveals for below-the-fold blocks on Home & About
function initBlockReveals() {
  if (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    !("IntersectionObserver" in window)
  ) {
    return;
  }

  const groups = [
    [".features-grid .feature-card"],
    [".steps-grid .step-card"],
    [".about-grid .about-card"],
    [".section-head", ".dev-card", ".cta-banner"],
  ];

  const targets = [];
  const foldY = window.innerHeight * 0.94;

  for (const selectors of groups) {
    const matched = [];
    for (const sel of selectors) {
      matched.push(...document.querySelectorAll(sel));
    }
    let delayIdx = 0;
    for (const el of matched) {
      // Never hide blocks already visible above the initial viewport fold
      if (el.getBoundingClientRect().top <= foldY) continue;
      el.classList.add("scroll-reveal");
      if (matched.length > 1) {
        el.style.setProperty("--reveal-delay", `${Math.min(delayIdx, 3) * 55}ms`);
        delayIdx += 1;
      }
      targets.push(el);
    }
  }

  if (targets.length === 0) return;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        el.classList.add("is-visible");
        setTimeout(() => el.classList.add("is-settled"), 620);
        observer.unobserve(el);
      }
    },
    { threshold: 0.04, rootMargin: "0px 0px -10px 0px" }
  );

  for (const el of targets) {
    observer.observe(el);
  }
}

/** Binds skeleton shimmer state to an image and its container frame. */
export function bindImageSkeleton(img, frame = img?.closest(".img-skeleton-frame")) {
  if (!img || !frame) return;

  const clear = () => frame.classList.remove("is-loading");

  if (img.complete && img.naturalWidth > 0) {
    clear();
    return;
  }

  frame.classList.add("is-loading");
  img.addEventListener("load", clear, { once: true });
  img.addEventListener("error", clear, { once: true });
}

/** Updates an image src while showing its skeleton shimmer until loaded. */
export function setSkeletonImageSrc(img, src, alt) {
  if (!img) return;
  if (typeof alt === "string") img.alt = alt;

  const frame = img.closest(".img-skeleton-frame");
  if (img.getAttribute("src") === src && img.complete && img.naturalWidth > 0) {
    frame?.classList.remove("is-loading");
    return;
  }

  if (frame) {
    frame.classList.add("is-loading");
    const clear = () => frame.classList.remove("is-loading");
    img.onload = clear;
    img.onerror = clear;
  }
  img.src = src;

  if (img.complete && img.naturalWidth > 0) {
    frame?.classList.remove("is-loading");
  }
}

function initImageSkeletons() {
  document.addEventListener("error", (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) ||
        !img.matches(".sign-chip-img, .admin-thumb, #dialogImg") ||
        !img.getAttribute("src") || img.src.endsWith("/assets/unavailable.svg")) return;
    img.closest(".img-skeleton-frame")?.classList.remove("is-loading");
    img.src = "./assets/unavailable.svg";
  }, true);
  for (const img of document.querySelectorAll(".img-skeleton-frame img")) {
    bindImageSkeleton(img);
  }
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.location.protocol.startsWith("http")) return;
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

let navAuthState = { user: null, cloudEnabled: false, isAdmin: false };

function ensureAuthDialog() {
  let dialog = document.getElementById("authDialog");
  if (dialog && typeof dialog.syncView === "function") return dialog;
  if (dialog) dialog.remove();

  dialog = document.createElement("dialog");
  dialog.id = "authDialog";
  dialog.className = "preview-dialog auth-dialog";
  dialog.setAttribute("aria-labelledby", "authDialogTitle");
  dialog.innerHTML = `
    <div class="dialog-card auth-card auth-card-google">
      <button id="authCloseBtn" type="button" class="dialog-close-btn auth-close-floating" aria-label="Close sign in dialog">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M6 6l12 12M18 6l-12 12" stroke-linecap="round" />
        </svg>
      </button>

      <div class="dialog-head auth-head auth-head-centered">
        <h3 id="authDialogTitle">Sign in to</h3>
        <div class="auth-logo-wrap">
          <img src="./logo.png" alt="SignBridge AI" class="auth-dialog-logo" />
        </div>
        <p id="authDialogSub" class="auth-subtitle">Access your custom cloud gestures</p>
      </div>

      <div id="authSignedInPanel" class="auth-account-panel" hidden>
        <div class="auth-account-summary">
          <div id="authAccountAvatar" class="auth-avatar" aria-hidden="true">U</div>
          <div class="auth-account-meta">
            <div class="auth-name-row">
              <strong id="authAccountName">Signed In</strong>
              <span id="authVerifiedBadge" class="auth-verified-pill" hidden>Verified</span>
            </div>
            <span id="authAccountEmail" class="auth-account-email"></span>
          </div>
        </div>

        <dl class="auth-profile-details">
          <div class="auth-detail-row">
            <dt>Full Name</dt>
            <dd id="authDetailName">—</dd>
          </div>
          <div class="auth-detail-row">
            <dt>Email</dt>
            <dd id="authDetailEmail">—</dd>
          </div>
          <div class="auth-detail-row">
            <dt>Email Status</dt>
            <dd id="authDetailStatus">—</dd>
          </div>
          <div class="auth-detail-row">
            <dt>User ID</dt>
            <dd class="auth-id-cell">
              <code id="authDetailId" class="auth-id-code">—</code>
              <button id="authCopyIdBtn" type="button" class="auth-copy-btn" aria-label="Copy user ID">Copy</button>
            </dd>
          </div>
          <div class="auth-detail-row">
            <dt>Member Since</dt>
            <dd id="authDetailCreated">—</dd>
          </div>
        </dl>

        <div class="auth-account-actions">
          <a href="./signs.html" class="btn btn-primary btn-sm auth-action-btn">Manage Gestures</a>
          <button id="authDialogSignOutBtn" type="button" class="btn btn-danger btn-sm auth-action-btn">Sign Out</button>
        </div>
      </div>

      <div id="authSignedOutPanel" class="auth-google-panel">
        <div class="auth-provider-row auth-primary-row">
          <button id="authGoogleBtn" type="button" class="btn btn-secondary auth-google-btn auth-google-btn-lg">
            <span class="auth-btn-content">
              <svg class="google-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/>
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"/>
                <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/>
                <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/>
              </svg>
              <span id="authGoogleLabel">Google</span>
            </span>
            <span class="auth-btn-spinner" aria-hidden="true"></span>
          </button>

          <button id="authMicrosoftBtn" type="button" class="btn btn-secondary auth-google-btn auth-google-btn-lg">
            <span class="auth-btn-content">
              <svg class="provider-icon" viewBox="0 0 21 21" aria-hidden="true">
                <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
              </svg>
              <span id="authMicrosoftLabel">Microsoft</span>
            </span>
            <span class="auth-btn-spinner" aria-hidden="true"></span>
          </button>
        </div>

        <button id="authGitHubBtn" type="button" class="btn btn-secondary auth-google-btn auth-google-btn-lg">
          <span class="auth-btn-content">
            <svg class="provider-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
            <span id="authGitHubLabel">Continue with GitHub</span>
          </span>
          <span class="auth-btn-spinner" aria-hidden="true"></span>
        </button>

        <div id="authFormMsg" class="auth-status-msg" role="status" hidden></div>

        <p class="auth-legal-note">
          By signing in, you agree to our
          <a href="./terms" class="auth-legal-link">Terms of Service</a>
          and
          <a href="./privacy" class="auth-legal-link">Privacy Policy</a>.
        </p>
      </div>
    </div>
  `;
  document.body.appendChild(dialog);

  const titleEl = dialog.querySelector("#authDialogTitle");
  const subEl = dialog.querySelector("#authDialogSub");
  const closeBtn = dialog.querySelector("#authCloseBtn");
  const msgEl = dialog.querySelector("#authFormMsg");
  const googleBtn = dialog.querySelector("#authGoogleBtn");
  const googleLabel = dialog.querySelector("#authGoogleLabel");
  const microsoftBtn = dialog.querySelector("#authMicrosoftBtn");
  const githubBtn = dialog.querySelector("#authGitHubBtn");
  const providerBtns = [googleBtn, microsoftBtn, githubBtn].filter(Boolean);
  prepareProviderConnections(googleBtn, microsoftBtn, githubBtn);
  const dialogSignOutBtn = dialog.querySelector("#authDialogSignOutBtn");

  const setMsg = (txt, kind = "") => {
    msgEl.textContent = txt;
    msgEl.className = `auth-status-msg ${kind}`.trim();
    msgEl.hidden = !txt;
  };
  dialog.setAuthError = (txt) => setMsg(txt, "error");

  const copyIdBtn = dialog.querySelector("#authCopyIdBtn");

  copyIdBtn?.addEventListener("click", async () => {
    const uid = navAuthState.user?.id;
    if (!uid || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(uid);
      copyIdBtn.textContent = "Copied";
      setTimeout(() => {
        copyIdBtn.textContent = "Copy";
      }, 1400);
    } catch {
      // ignore clipboard errors
    }
  });

  dialog.syncView = () => {
    const inPanel = dialog.querySelector("#authSignedInPanel");
    const outPanel = dialog.querySelector("#authSignedOutPanel");
    const headBadge = dialog.querySelector(".auth-brand-badge");
    if (headBadge) headBadge.hidden = false;
    dialog.classList.remove("is-profile-popover");
    dialog.style.top = "";
    dialog.style.right = "";
    titleEl.textContent = "Sign in to";
    subEl.textContent = "Save and sync your custom gestures";
    inPanel.hidden = true;
    outPanel.hidden = false;
    for (const pBtn of providerBtns) {
      pBtn.disabled = !navAuthState.cloudEnabled;
      pBtn.classList.remove("is-loading");
      pBtn.removeAttribute("aria-busy");
    }
    if (googleLabel) googleLabel.textContent = "Google";
    setMsg("");
  };

  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });

  const startSocialLogin = async (btn, action, errorLabel) => {
    if (!navAuthState.cloudEnabled) return;
    for (const pBtn of providerBtns) pBtn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    setMsg("");
    try {
      await action();
    } catch (err) {
      for (const pBtn of providerBtns) pBtn.disabled = !navAuthState.cloudEnabled;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      if (googleLabel) googleLabel.textContent = "Google";
      setMsg(err.message || errorLabel, "error");
    }
  };

  googleBtn.addEventListener("click", () => {
    startSocialLogin(googleBtn, () => signInWithGoogle(), "Google sign-in unavailable");
  });

  microsoftBtn?.addEventListener("click", () => {
    startSocialLogin(microsoftBtn, () => signInWithMicrosoft(), "Microsoft sign-in unavailable");
  });

  githubBtn?.addEventListener("click", () => {
    startSocialLogin(githubBtn, () => signInWithGitHub(), "GitHub sign-in unavailable");
  });

  dialogSignOutBtn.addEventListener("click", () => {
    requestSignOutConfirm(() => dialog.close());
  });

  return dialog;
}

let signOutDialogEl = null;
let isSigningOut = false;

function ensureSignOutConfirmDialog() {
  if (signOutDialogEl) return signOutDialogEl;
  const dialog = document.createElement("dialog");
  dialog.id = "signOutConfirmDialog";
  dialog.className = "preview-dialog confirm-dialog";
  dialog.setAttribute("aria-labelledby", "signOutConfirmTitle");
  dialog.innerHTML = `
    <div class="dialog-card confirm-dialog-card">
      <div class="confirm-dialog-body">
        <span class="confirm-dialog-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
        <h3 id="signOutConfirmTitle" class="confirm-dialog-title">Sign Out?</h3>
        <p class="confirm-dialog-text">Are you sure you want to sign out of your account?</p>
      </div>
      <div class="confirm-dialog-actions">
        <button id="signOutCancelBtn" type="button" class="btn btn-secondary btn-sm">Cancel</button>
        <button id="signOutConfirmBtn" type="button" class="btn btn-danger btn-sm">Sign Out</button>
      </div>
    </div>
  `;
  document.body.appendChild(dialog);

  const cancelBtn = dialog.querySelector("#signOutCancelBtn");
  const confirmBtn = dialog.querySelector("#signOutConfirmBtn");

  cancelBtn.addEventListener("click", () => {
    if (!isSigningOut) dialog.close();
  });

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog && !isSigningOut) dialog.close();
  });

  dialog.addEventListener("cancel", (e) => {
    if (isSigningOut) e.preventDefault();
  });

  confirmBtn.addEventListener("click", async () => {
    if (isSigningOut) return;
    isSigningOut = true;
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    confirmBtn.textContent = "Signing out...";
    try {
      await signOutUser();
      const onConfirmed = dialog._onConfirmed;
      dialog._onConfirmed = null;
      dialog.close();
      if (typeof onConfirmed === "function") onConfirmed();
      window.location.assign("/");
    } finally {
      isSigningOut = false;
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      confirmBtn.textContent = "Sign Out";
    }
  });

  signOutDialogEl = dialog;
  return dialog;
}

function requestSignOutConfirm(onConfirmed = null) {
  const dialog = ensureSignOutConfirmDialog();
  dialog._onConfirmed = onConfirmed;
  const confirmBtn = dialog.querySelector("#signOutConfirmBtn");
  const cancelBtn = dialog.querySelector("#signOutCancelBtn");
  confirmBtn.disabled = false;
  cancelBtn.disabled = false;
  confirmBtn.textContent = "Sign Out";
  if (!dialog.open) {
    dialog.showModal();
  }
}

let profileDropdownWrap = null;
let profileMenuEl = null;

function ensureProfileDropdown() {
  const btn = document.getElementById("navAuthBtn");
  if (!btn) return null;
  if (profileDropdownWrap && profileMenuEl) {
    return { wrap: profileDropdownWrap, menu: profileMenuEl };
  }

  const wrap = document.createElement("div");
  wrap.className = "profile-dropdown";
  btn.parentNode.insertBefore(wrap, btn);
  wrap.appendChild(btn);

  const menu = document.createElement("div");
  menu.id = "profileDropdownMenu";
  menu.className = "dropdown-menu profile-dropdown-menu";
  menu.hidden = true;
  menu.innerHTML = `
    <div class="profile-menu-header">
      <div id="profileMenuAvatar" class="profile-menu-avatar" aria-hidden="true">U</div>
      <div class="profile-menu-identity">
        <strong id="profileMenuName">Account</strong>
        <span id="profileMenuEmail" class="profile-menu-email"></span>
      </div>
    </div>
    <div class="profile-menu-sep" role="separator"></div>
    <a id="profileMenuAdmin" href="./admin.html" class="dropdown-option profile-menu-link profile-menu-item" hidden>
      <span class="profile-item-icon blue" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
          <path d="M12 3l7 3v6c0 5-3.2 8.2-7 9-3.8-.8-7-4-7-9V6l7-3z" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M9.5 12l1.8 1.8 3.4-3.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="profile-item-label">Admin Panel</span>
    </a>
    <a href="./signs.html" class="dropdown-option profile-menu-link profile-menu-item">
      <span class="profile-item-icon blue" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
          <rect x="3" y="3" width="7" height="7" rx="1.5"/>
          <rect x="14" y="3" width="7" height="7" rx="1.5"/>
          <rect x="3" y="14" width="7" height="7" rx="1.5"/>
          <rect x="14" y="14" width="7" height="7" rx="1.5"/>
        </svg>
      </span>
      <span class="profile-item-label">Manage Gestures</span>
    </a>
    <button id="profileMenuSignOut" type="button" class="dropdown-option profile-menu-item profile-signout-opt">
      <span class="profile-item-icon danger" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
          <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="profile-item-label">Sign Out</span>
    </button>
  `;
  wrap.appendChild(menu);

  menu.querySelector("#profileMenuSignOut")?.addEventListener("click", () => {
    setProfileDropdownOpen(false);
    requestSignOutConfirm();
  });

  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target)) {
      setProfileDropdownOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && wrap.classList.contains("open")) {
      setProfileDropdownOpen(false);
      btn.focus();
    }
  });

  profileDropdownWrap = wrap;
  profileMenuEl = menu;
  return { wrap, menu };
}

function setProfileDropdownOpen(open) {
  const refs = ensureProfileDropdown();
  const btn = document.getElementById("navAuthBtn");
  if (!refs || !btn) return;
  const shouldOpen = Boolean(open && navAuthState.user);
  if (shouldOpen) {
    syncProfileDropdownContent(navAuthState.user);
  }
  refs.wrap.classList.toggle("open", shouldOpen);
  refs.menu.hidden = !shouldOpen;
  btn.setAttribute("aria-expanded", String(shouldOpen));
}

const ADMIN_HINT_KEY = "signbridge_admin_hint_v1";

function getCachedAdminHint(user) {
  if (!user?.id) return false;
  try {
    return localStorage.getItem(ADMIN_HINT_KEY) === String(user.id);
  } catch {
    return false;
  }
}

function setCachedAdminHint(user, isAdmin) {
  try {
    if (isAdmin && user?.id) {
      localStorage.setItem(ADMIN_HINT_KEY, String(user.id));
    } else {
      localStorage.removeItem(ADMIN_HINT_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function isAdminPageActive() {
  const path = window.location.pathname.toLowerCase();
  return path.endsWith("/admin") || path.endsWith("/admin.html");
}

function ensureAdminNavLinks() {
  const active = isAdminPageActive();
  const topnav = document.querySelector(".topnav");
  if (topnav && !document.getElementById("navAdminLink")) {
    const link = document.createElement("a");
    link.id = "navAdminLink";
    link.href = "./admin.html";
    link.className = active ? "nav-link active" : "nav-link";
    if (active) link.setAttribute("aria-current", "page");
    link.textContent = "Admin";
    link.hidden = true;
    const signsNav = topnav.querySelector('a[href$="signs.html"], a[href$="/signs"]');
    if (signsNav) {
      signsNav.insertAdjacentElement("afterend", link);
    } else {
      topnav.appendChild(link);
    }
  }

  const mobileList = document.querySelector("#mobileNavDrawer .mobile-nav-list");
  if (mobileList && !document.getElementById("mobileAdminLink")) {
    const mobileLink = document.createElement("a");
    mobileLink.id = "mobileAdminLink";
    mobileLink.href = "./admin.html";
    mobileLink.className = active ? "mobile-nav-link active" : "mobile-nav-link";
    if (active) mobileLink.setAttribute("aria-current", "page");
    mobileLink.hidden = true;
    mobileLink.innerHTML = `
      <span class="mobile-nav-copy">
        <span class="mobile-nav-title">Admin</span>
        <span class="mobile-nav-desc">Approve public gestures &amp; manage roles</span>
      </span>
    `;
    const signsMobile = mobileList.querySelector('a[href$="signs.html"], a[href$="/signs"]');
    if (signsMobile) {
      signsMobile.insertAdjacentElement("afterend", mobileLink);
    } else {
      mobileList.appendChild(mobileLink);
    }
  }
}

function applyAdminNavVisibility(isAdmin) {
  ensureAdminNavLinks();
  const show = Boolean(isAdmin);
  document.documentElement.classList.toggle("is-admin-cached", show);
  for (const id of ["navAdminLink", "mobileAdminLink", "profileMenuAdmin"]) {
    const el = document.getElementById(id);
    if (el) el.hidden = !show;
  }
}

function syncProfileDropdownContent(user) {
  if (!profileMenuEl || !user) return;
  profileMenuEl.querySelector("#profileMenuName").textContent = user.name || user.email || "Account";
  profileMenuEl.querySelector("#profileMenuEmail").textContent = user.email || "";
  renderAvatarContent(profileMenuEl.querySelector("#profileMenuAvatar"), user);
  const adminLink = profileMenuEl.querySelector("#profileMenuAdmin");
  if (adminLink) adminLink.hidden = !navAuthState.isAdmin;
}

async function refreshNavAdminFlag() {
  if (!navAuthState.user) {
    navAuthState.isAdmin = false;
    setCachedAdminHint(null, false);
    applyAdminNavVisibility(false);
    return;
  }
  try {
    const token = await getJwtToken();
    if (!token) {
      navAuthState.isAdmin = false;
      setCachedAdminHint(null, false);
      applyAdminNavVisibility(false);
      return;
    }
    const res = await fetch("./api/admin/users?check=1", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const data = res.ok ? await res.json().catch(() => ({})) : { isAdmin: false };
    navAuthState.isAdmin = Boolean(data?.isAdmin);
    setCachedAdminHint(navAuthState.user, navAuthState.isAdmin);
    applyAdminNavVisibility(navAuthState.isAdmin);
  } catch {
    // Keep existing cached state on transient/aborted network errors
  }
}

function handleNavAuthClick(e) {
  e.stopPropagation();
  if (navAuthState.user) {
    const isOpen = profileDropdownWrap?.classList.contains("open");
    setProfileDropdownOpen(!isOpen);
  } else {
    openAuthModal();
  }
}

function openAuthModal(initialError = "") {
  setProfileDropdownOpen(false);
  const dialog = ensureAuthDialog();
  dialog.syncView();
  if (initialError && typeof dialog.setAuthError === "function") {
    dialog.setAuthError(initialError);
  }
  if (!dialog.open) {
    dialog.showModal();
  }
}

function renderAvatarContent(el, user) {
  const initial = (user?.name || user?.email || "U").trim().charAt(0).toUpperCase();
  el.textContent = "";
  if (user?.image) {
    const img = document.createElement("img");
    img.className = "user-avatar-img";
    img.src = user.image;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      el.textContent = initial;
    }, { once: true });
    el.appendChild(img);
  } else {
    el.textContent = initial;
  }
}

function updateMobileLogout(user) {
  const list = drawer;
  if (!list) return;
  const existing = list.querySelector(".mobile-logout");
  if (!user) {
    existing?.remove();
    return;
  }
  if (existing) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "mobile-nav-link mobile-logout";
  button.textContent = "Log out";
  const icon = document.querySelector("#profileMenuSignOut svg")?.cloneNode(true);
  if (icon) {
    icon.setAttribute("aria-hidden", "true");
    button.prepend(icon);
  }
  button.addEventListener("click", () => {
    setMenuOpen(false);
    menuBtn?.focus();
    requestSignOutConfirm();
  });
  list.append(button);
}

function updateNavAuthButton(user) {
  updateMobileLogout(user);
  const btn = document.getElementById("navAuthBtn");
  const inlineAuthBtn = document.getElementById("openAuthBtn");
  if (inlineAuthBtn) {
    inlineAuthBtn.hidden = Boolean(user);
  }
  if (!btn) return;

  const authKey = user
    ? `${user.name || ""}|${user.email || ""}|${user.image || ""}`
    : "guest";
  if (btn.dataset.authKey === authKey) return;
  btn.dataset.authKey = authKey;

  if (user) {
    const shortName = (user.name || user.email || "Account").split(" ")[0];
    const displayText = shortName.length > 14 ? `${shortName.slice(0, 12)}…` : shortName;

    const avatar = document.createElement("span");
    avatar.className = "nav-user-avatar";
    avatar.setAttribute("aria-hidden", "true");
    renderAvatarContent(avatar, user);

    const label = document.createElement("span");
    label.id = "navAuthLabel";
    label.textContent = displayText;

    const caret = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    caret.setAttribute("class", "nav-profile-caret");
    caret.setAttribute("viewBox", "0 0 20 20");
    caret.setAttribute("fill", "none");
    caret.setAttribute("stroke", "currentColor");
    caret.setAttribute("stroke-width", "2");
    caret.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M6 8l4 4 4-4");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    caret.appendChild(path);

    btn.replaceChildren(avatar, label, caret);
    btn.classList.add("is-signed-in");
    btn.setAttribute("aria-label", `Account (${user.email || shortName})`);
  } else {
    const label = document.createElement("span");
    label.id = "navAuthLabel";
    const suffix = document.createElement("span");
    suffix.className = "nav-login-suffix";
    suffix.textContent = " / Login";
    label.append("Sign In", suffix);
    btn.replaceChildren(label);
    btn.classList.remove("is-signed-in");
    btn.removeAttribute("aria-label");
  }
}

async function initNavAuth() {
  const btn = document.getElementById("navAuthBtn");
  const inlineAuthBtn = document.getElementById("openAuthBtn");
  if (!btn && !inlineAuthBtn) return;

  ensureProfileDropdown();
  ensureAdminNavLinks();
  btn?.addEventListener("click", handleNavAuthClick);
  inlineAuthBtn?.addEventListener("click", openAuthModal);

  const cachedHint = getCachedUserHint();
  if (cachedHint) {
    navAuthState.user = cachedHint;
    navAuthState.isAdmin = getCachedAdminHint(cachedHint);
    updateNavAuthButton(cachedHint);
    applyAdminNavVisibility(navAuthState.isAdmin);
  }

  window.addEventListener("signbridge:authchange", (e) => {
    navAuthState.user = e.detail?.user || null;
    if (!navAuthState.user) {
      navAuthState.isAdmin = false;
      setCachedAdminHint(null, false);
      applyAdminNavVisibility(false);
      setProfileDropdownOpen(false);
    } else if (typeof navAuthState.user.isAdmin === "boolean") {
      navAuthState.isAdmin = navAuthState.user.isAdmin;
      setCachedAdminHint(navAuthState.user, navAuthState.isAdmin);
      applyAdminNavVisibility(navAuthState.isAdmin);
    }
    updateNavAuthButton(navAuthState.user);
    if (!navAuthState.user || typeof navAuthState.user.isAdmin !== "boolean") {
      refreshNavAdminFlag();
    }
  });

  const [cfg, session] = await Promise.all([getAuthConfig(), getSession()]);
  const sessionUser = session?.user || null;
  const knownAdmin =
    typeof sessionUser?.isAdmin === "boolean"
      ? sessionUser.isAdmin
      : sessionUser
        ? getCachedAdminHint(sessionUser)
        : false;
  navAuthState = {
    cloudEnabled: Boolean(cfg?.enabled),
    user: sessionUser,
    isAdmin: knownAdmin,
  };
  if (sessionUser && typeof sessionUser.isAdmin === "boolean") {
    setCachedAdminHint(sessionUser, knownAdmin);
  }
  updateNavAuthButton(navAuthState.user);
  applyAdminNavVisibility(navAuthState.isAdmin);
  if (sessionUser && typeof sessionUser.isAdmin !== "boolean") {
    refreshNavAdminFlag();
  }

  // Handle OAuth redirects returning ?error=... (e.g., account_not_linked)
  const isDedicatedSigninPage = Boolean(document.getElementById("signinGoogleBtn"));
  if (!isDedicatedSigninPage) {
    const oauthErr = consumeAuthErrorFromUrl();
    if (oauthErr && !sessionUser) {
      openAuthModal(oauthErr.message);
    }
  }
}

function initPageEnhancements() {
  initBlockReveals();
  initImageSkeletons();
  initNavAuth();
  registerServiceWorker();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPageEnhancements, { once: true });
} else {
  initPageEnhancements();
}
