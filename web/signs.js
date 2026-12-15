const signsGrid = document.getElementById("signsGrid");
const signFilterInput = document.getElementById("signFilterInput");
const cardEntries = [];

async function init() {
  try {
    const res = await fetch("./models/isl_landmarks_weights.json");
    if (!res.ok) throw new Error(`Model HTTP ${res.status}`);
    const data = await res.json();
    const classes = (data.classes || []).map(String);

    signsGrid.innerHTML = "";
    for (const label of classes) {
      const card = document.createElement("div");
      card.className = "sign-chip";

      const img = document.createElement("img");
      img.className = "sign-chip-img";
      img.src = `./isl_signs/${encodeURIComponent(label)}.png`;
      img.alt = `Sign ${label}`;
      img.loading = "lazy";

      const caption = document.createElement("span");
      caption.className = "sign-chip-label";
      caption.textContent = label;

      card.append(img, caption);
      signsGrid.appendChild(card);
      cardEntries.push({ label: label.toLowerCase(), card });
    }
  } catch (err) {
    signsGrid.textContent = `Failed to load signs: ${err.message}`;
  }
}

signFilterInput.addEventListener("input", () => {
  const query = signFilterInput.value.trim().toLowerCase();
  for (const entry of cardEntries) {
    entry.card.hidden = Boolean(query && !entry.label.includes(query));
  }
});

init();
