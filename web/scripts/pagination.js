export const PAGE_SIZE = 30;

export function pager(list, name, render) {
  const nav = document.createElement("nav");
  nav.className = "list-pages";
  nav.setAttribute("aria-label", name + " pages");
  nav.hidden = true;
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
        el.className = "btn btn-secondary btn-sm";
        el.textContent = label;
        el.disabled = disabled;
        if (label === String(this.page)) el.setAttribute("aria-current", "page");
        el.onclick = async () => {
          if (page === this.page) return;
          this.page = page;
          await render();
          list.scrollIntoView({ block: "start" });
        };
        return el;
      };
      nav.replaceChildren(button("Previous", this.page - 1, this.page === 1));
      const pages = new Set([1, this.page - 1, this.page, this.page + 1, last]);
      let previous = 0;
      for (const n of pages) {
        if (n < 1 || n > last) continue;
        if (n > previous + 1) nav.append("…");
        nav.append(button(String(n), n));
        previous = n;
      }
      nav.append(button("Next", this.page + 1, this.page === last));
    },
    slice(items) {
      this.update(items.length);
      return items.slice(this.start, this.start + PAGE_SIZE);
    },
  };
  return state;
}
