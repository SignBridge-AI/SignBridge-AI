const menuBtn = document.getElementById("mobileMenuBtn");
const drawer = document.getElementById("mobileNavDrawer");
const backdrop = document.getElementById("mobileNavBackdrop");
const footerYear = document.getElementById("footerYear");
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
