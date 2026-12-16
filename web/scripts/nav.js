const menuBtn = document.getElementById("mobileMenuBtn");
const drawer = document.getElementById("mobileNavDrawer");
const backdrop = document.getElementById("mobileNavBackdrop");

function setMenuOpen(open) {
  if (!menuBtn || !drawer) return;
  const shouldOpen = Boolean(open);
  drawer.hidden = !shouldOpen;
  if (backdrop) backdrop.hidden = !shouldOpen;
  menuBtn.setAttribute("aria-expanded", String(shouldOpen));
  menuBtn.classList.toggle("open", shouldOpen);
  document.body.classList.toggle("nav-open", shouldOpen);
}

menuBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const isClosed = drawer?.hidden !== false;
  setMenuOpen(isClosed);
});

backdrop?.addEventListener("click", () => setMenuOpen(false));

drawer?.addEventListener("click", (e) => {
  if (e.target.closest("a")) {
    setMenuOpen(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && drawer && !drawer.hidden) {
    setMenuOpen(false);
    menuBtn?.focus();
  }
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 760 && drawer && !drawer.hidden) {
    setMenuOpen(false);
  }
});

// Smooth active nav underline animation across page navigations (fallback when View Transitions are unavailable)
const PREV_NAV_KEY = "sb_prev_nav_rect";
const topnav = document.querySelector(".topnav");

function readPrevNavRect() {
  try {
    const raw = sessionStorage.getItem(PREV_NAV_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PREV_NAV_KEY);
    const parsed = JSON.parse(raw);
    if (typeof parsed?.left === "number" && typeof parsed?.width === "number") {
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function animateNavGlide() {
  if (!topnav) return;
  const prev = readPrevNavRect();
  const activeLink = topnav.querySelector(".nav-link.active");
  if (!prev || !activeLink) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const navRect = topnav.getBoundingClientRect();
  const targetRect = activeLink.getBoundingClientRect();
  if (!navRect.width || !targetRect.width) return;

  const targetLeft = targetRect.left - navRect.left;
  const targetWidth = targetRect.width;
  if (Math.abs(prev.left - targetLeft) < 1 && Math.abs(prev.width - targetWidth) < 1) {
    return;
  }

  const bar = document.createElement("span");
  bar.className = "nav-glide-bar";
  bar.setAttribute("aria-hidden", "true");
  bar.style.width = `${prev.width}px`;
  bar.style.transform = `translateX(${prev.left}px)`;

  topnav.classList.add("is-gliding");
  topnav.appendChild(bar);

  // Force layout before transitioning to target link
  bar.getBoundingClientRect();
  requestAnimationFrame(() => {
    bar.style.width = `${targetWidth}px`;
    bar.style.transform = `translateX(${targetLeft}px)`;
  });

  const cleanup = () => {
    topnav.classList.remove("is-gliding");
    bar.remove();
  };
  bar.addEventListener("transitionend", cleanup, { once: true });
  setTimeout(cleanup, 400);
}

document.addEventListener("click", (e) => {
  const link = e.target.closest("a[href]");
  if (!link || link.target === "_blank") return;
  const href = link.getAttribute("href") || "";
  if (href.startsWith("mailto:") || href.startsWith("#")) return;
  const currentActive = topnav?.querySelector(".nav-link.active");
  if (!currentActive) return;

  try {
    const navRect = topnav.getBoundingClientRect();
    const activeRect = currentActive.getBoundingClientRect();
    if (!navRect.width || !activeRect.width) return;
    sessionStorage.setItem(
      PREV_NAV_KEY,
      JSON.stringify({
        left: activeRect.left - navRect.left,
        width: activeRect.width,
      })
    );
  } catch {
    // Ignore storage errors
  }
});

if ("onpagereveal" in window) {
  window.addEventListener("pagereveal", (e) => {
    if (e.viewTransition) {
      try {
        sessionStorage.removeItem(PREV_NAV_KEY);
      } catch {
        // Ignore storage errors
      }
      return;
    }
    animateNavGlide();
  });
} else if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", animateNavGlide, { once: true });
} else {
  animateNavGlide();
}
