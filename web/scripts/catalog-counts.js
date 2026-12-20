const labels = document.querySelectorAll("[data-count]");
const cacheKey = "signbridge_public_counts_v1";
let loading = false;

function displayCounts(counts) {
  if (!counts || !["gestures", "isl", "total"].every(key =>
    Number.isSafeInteger(counts[key]) && counts[key] >= 0
  ) || counts.total !== counts.gestures + counts.isl) return false;
  for (const label of labels) {
    label.textContent = counts[label.dataset.count].toLocaleString();
  }
  return true;
}

try {
  displayCounts(JSON.parse(localStorage.getItem(cacheKey)));
} catch {
  // Storage can be disabled in private browsing.
}

async function refreshCounts() {
  if (loading) return;
  loading = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("./api/gestures?counts=1", {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("Counts unavailable");
    const counts = await response.json();
    if (!displayCounts(counts)) throw new Error("Invalid counts");
    localStorage.setItem(cacheKey, JSON.stringify(counts));
  } catch {
    for (const skeleton of document.querySelectorAll(".stat-loading")) {
      const fallback = document.createElement("small");
      fallback.textContent = "Unavailable";
      skeleton.replaceWith(fallback);
    }
  } finally {
    clearTimeout(timeout);
    loading = false;
  }
}

refreshCounts();
window.addEventListener("online", refreshCounts);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshCounts();
});
window.addEventListener("pageshow", event => {
  if (event.persisted) refreshCounts();
});
