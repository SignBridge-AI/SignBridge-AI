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
  for (const img of document.querySelectorAll(".img-skeleton-frame img")) {
    bindImageSkeleton(img);
  }
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator && window.location.protocol.startsWith("http")) {
    window.addEventListener(
      "load",
      () => {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      },
      { once: true }
    );
  }
}

function initPageEnhancements() {
  initBlockReveals();
  initImageSkeletons();
  registerServiceWorker();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPageEnhancements, { once: true });
} else {
  initPageEnhancements();
}
