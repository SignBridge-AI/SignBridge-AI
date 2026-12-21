export const PAGE_SIZE = 30;

export function pager(list, name, render) {
  const nav = document.createElement("nav");
  nav.className = "list-pages";
  nav.setAttribute("aria-label", name + " pages");
  nav.hidden = true;
  const range = document.createElement("span");
  range.className = "page-range";
  range.setAttribute("aria-live", "polite");
  const controls = document.createElement("div");
  controls.className = "page-controls";
  nav.append(range, controls);
  list.after(nav);
  const state = {
    page: 1,
    get start() { return (this.page - 1) * PAGE_SIZE; },
    update(total) {
      const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
      this.page = Math.min(last, this.page);
      nav.hidden = last === 1;
      const button = (label, page, disabled = false) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "page-button";
        const arrow = label === "Previous" || label === "Next";
        el.setAttribute("aria-label", arrow ? label + " page" : "Page " + page);
        if (arrow) {
          el.className += " page-arrow";
          const path = label === "Previous" ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6";
          el.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
        } else {
          el.textContent = label;
        }
        el.disabled = disabled;
        if (label === String(this.page)) el.setAttribute("aria-current", "page");
        el.onclick = async () => {
          if (page === this.page || nav.hasAttribute("aria-busy")) return;
          this.page = page;
          nav.setAttribute("aria-busy", "true");
          try {
            await render();
            list.scrollIntoView({ block: "start" });
          } finally {
            nav.removeAttribute("aria-busy");
          }
        };
        return el;
      };
      range.textContent = (this.start + 1) + "–" + Math.min(total, this.start + PAGE_SIZE) + " of " + total;
      controls.replaceChildren(button("Previous", this.page - 1, this.page === 1));
      const center = Math.max(3, Math.min(last - 2, this.page));
      const pages = last <= 5 ? Array.from({ length: last }, (_, i) => i + 1)
        : [1, center - 1, center, center + 1, last];
      let previous = 0;
      for (const n of pages) {
        if (n < 1 || n > last) continue;
        if (n > previous + 1) controls.append("…");
        controls.append(button(String(n), n));
        previous = n;
      }
      controls.append(button("Next", this.page + 1, this.page === last));
    },
    slice(items) {
      this.update(items.length);
      return items.slice(this.start, this.start + PAGE_SIZE);
    },
  };
  return state;
}
