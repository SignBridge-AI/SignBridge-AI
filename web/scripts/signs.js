import {
  buildGestureTemplate,
  loadCustomGestures,
  saveCustomGestures,
} from "./hand-features.js";
import { bindImageSkeleton, setSkeletonImageSrc } from "./nav.js";

const gesturesGrid = document.getElementById("gesturesGrid");
const signsGrid = document.getElementById("signsGrid");
const signFilterInput = document.getElementById("signFilterInput");
const addGestureForm = document.getElementById("addGestureForm");
const gestureNameInput = document.getElementById("gestureNameInput");
const gestureFileInput = document.getElementById("gestureFileInput");
const gestureFileName = document.getElementById("gestureFileName");
const addGestureBtn = document.getElementById("addGestureBtn");
const gestureFormMsg = document.getElementById("gestureFormMsg");
const previewDialog = document.getElementById("signPreviewDialog");
const dialogTitle = document.getElementById("dialogTitle");
const dialogBadge = document.getElementById("dialogBadge");
const dialogImg = document.getElementById("dialogImg");
const dialogDesc = document.getElementById("dialogDesc");
const dialogCloseBtn = document.getElementById("dialogCloseBtn");
const dialogPrevBtn = document.getElementById("dialogPrevBtn");
const dialogNextBtn = document.getElementById("dialogNextBtn");

let builtinGestures = [];
let customGestures = loadCustomGestures();
let imageLandmarker = null;
let activePreviewIndex = -1;
const cardEntries = [];

function getVisibleEntries() {
  return cardEntries.filter((e) => !e.card.hidden);
}

function showPreviewEntry(entry) {
  if (!previewDialog || !entry) return;
  const visible = getVisibleEntries();
  activePreviewIndex = visible.indexOf(entry);

  dialogTitle.textContent = entry.displayName;
  dialogBadge.textContent = entry.badge;
  setSkeletonImageSrc(dialogImg, entry.imgSrc, `${entry.displayName} reference sign`);
  dialogDesc.textContent = entry.desc || "";
  dialogDesc.hidden = !entry.desc;

  if (dialogPrevBtn) dialogPrevBtn.disabled = visible.length <= 1;
  if (dialogNextBtn) dialogNextBtn.disabled = visible.length <= 1;

  if (!previewDialog.open) {
    previewDialog.showModal();
  }
}

function stepPreview(delta) {
  const visible = getVisibleEntries();
  if (visible.length === 0) return;
  const nextIdx = (activePreviewIndex + delta + visible.length) % visible.length;
  showPreviewEntry(visible[nextIdx]);
}

dialogCloseBtn?.addEventListener("click", () => previewDialog?.close());
dialogPrevBtn?.addEventListener("click", () => stepPreview(-1));
dialogNextBtn?.addEventListener("click", () => stepPreview(1));

previewDialog?.addEventListener("click", (e) => {
  if (e.target === previewDialog) {
    previewDialog.close();
  }
});

previewDialog?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    stepPreview(-1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    stepPreview(1);
  }
});

function setFormMsg(text, kind = "") {
  gestureFormMsg.textContent = text;
  gestureFormMsg.className = `form-msg ${kind}`.trim();
}

function makeCard(item, isCustom = false, onRemove = null) {
  const { displayName, imgSrc, badge, desc } = item;
  const card = document.createElement("div");
  card.className = "sign-chip";
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `Preview ${displayName}`);

  if (isCustom && onRemove) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "chip-delete-btn";
    delBtn.textContent = "×";
    delBtn.setAttribute("aria-label", `Remove ${displayName}`);
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onRemove();
    });
    card.appendChild(delBtn);
  }

  const media = document.createElement("div");
  media.className = "sign-chip-media img-skeleton-frame is-loading";

  const img = document.createElement("img");
  img.className = "sign-chip-img";
  img.src = imgSrc;
  img.alt = `Sign ${displayName}`;
  img.loading = "lazy";
  media.appendChild(img);
  bindImageSkeleton(img, media);

  const caption = document.createElement("span");
  caption.className = "sign-chip-label";
  caption.textContent = displayName;

  card.append(media, caption);

  const entry = {
    label: displayName.toLowerCase(),
    displayName,
    imgSrc,
    badge,
    desc,
    card,
  };
  card.addEventListener("click", () => showPreviewEntry(entry));
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      showPreviewEntry(entry);
    }
  });

  return entry;
}

function applyFilter() {
  const query = signFilterInput.value.trim().toLowerCase();
  for (const entry of cardEntries) {
    entry.card.hidden = Boolean(query && !entry.label.includes(query));
  }
}

function renderGestures() {
  for (let i = cardEntries.length - 1; i >= 0; i -= 1) {
    if (cardEntries[i].group === "gesture") cardEntries.splice(i, 1);
  }
  gesturesGrid.innerHTML = "";

  for (const g of builtinGestures) {
    const entry = makeCard(
      {
        displayName: g.name,
        imgSrc: g.image,
        badge: g.handsCount === 2 ? "2-Hand Gesture" : "1-Hand Gesture",
        desc: g.description || "",
      },
      false,
      null
    );
    entry.group = "gesture";
    gesturesGrid.appendChild(entry.card);
    cardEntries.push(entry);
  }

  customGestures.forEach((g, idx) => {
    const entry = makeCard(
      {
        displayName: g.name,
        imgSrc: g.image,
        badge: "Custom Gesture",
        desc: `${g.handsCount === 2 ? "2-hand" : "1-hand"} custom reference saved in browser`,
      },
      true,
      () => {
        customGestures.splice(idx, 1);
        saveCustomGestures(customGestures);
        renderGestures();
      }
    );
    entry.group = "gesture";
    gesturesGrid.appendChild(entry.card);
    cardEntries.push(entry);
  });

  applyFilter();
}

async function getImageLandmarker() {
  if (imageLandmarker) return imageLandmarker;
  const { FilesetResolver, HandLandmarker } = await import(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/+esm"
  );
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm"
  );
  const options = {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      delegate: "GPU",
    },
    runningMode: "IMAGE",
    numHands: 2,
    minHandDetectionConfidence: 0.35,
    minHandPresenceConfidence: 0.35,
  };
  try {
    imageLandmarker = await HandLandmarker.createFromOptions(vision, options);
  } catch {
    imageLandmarker = await HandLandmarker.createFromOptions(vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "CPU" },
    });
  }
  return imageLandmarker;
}

function loadImageToCanvas(file, maxSize = 320) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const cw = Math.max(64, Math.round(img.width * scale));
      const ch = Math.max(64, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = maxSize;
      canvas.height = maxSize;
      const c2d = canvas.getContext("2d");
      c2d.fillStyle = "#0f172a";
      c2d.fillRect(0, 0, maxSize, maxSize);
      const dx = Math.round((maxSize - cw) / 2);
      const dy = Math.round((maxSize - ch) / 2);
      c2d.drawImage(img, dx, dy, cw, ch);
      URL.revokeObjectURL(url);
      resolve({ canvas, dataUrl: canvas.toDataURL("image/jpeg", 0.84) });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image"));
    };
    img.src = url;
  });
}

gestureFileInput?.addEventListener("change", () => {
  const f = gestureFileInput.files?.[0];
  if (gestureFileName) {
    gestureFileName.textContent = f ? f.name : "Choose hand photo...";
  }
});

addGestureForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawName = gestureNameInput.value.trim();
  const file = gestureFileInput.files?.[0];
  if (!rawName) {
    setFormMsg("Enter a gesture name", "error");
    return;
  }
  if (!file) {
    setFormMsg("Select a hand photo first", "error");
    return;
  }

  addGestureBtn.disabled = true;
  setFormMsg("Detecting hand...");

  try {
    const [{ canvas, dataUrl }, detector] = await Promise.all([
      loadImageToCanvas(file, 320),
      getImageLandmarker(),
    ]);
    const result = detector.detect(canvas);
    const tmpl = buildGestureTemplate(
      rawName,
      result,
      canvas.width,
      canvas.height,
      dataUrl
    );
    if (!tmpl) {
      setFormMsg("No hand detected in this image", "error");
      return;
    }

    const existingIdx = customGestures.findIndex(
      (g) => g.name.toLowerCase() === rawName.toLowerCase()
    );
    if (existingIdx >= 0) {
      customGestures[existingIdx] = tmpl;
    } else {
      customGestures.push(tmpl);
    }
    saveCustomGestures(customGestures);
    renderGestures();
    addGestureForm.reset();
    if (gestureFileName) gestureFileName.textContent = "Choose hand photo...";
    setFormMsg(`Added "${rawName}" (${tmpl.handsCount}-hand)`, "ok");
  } catch (err) {
    setFormMsg(err.message || "Failed to process image", "error");
  } finally {
    addGestureBtn.disabled = false;
  }
});

function renderSkeletonGrid(grid, count = 12) {
  if (!grid) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const card = document.createElement("div");
    card.className = "sign-chip sign-chip-skeleton";
    card.setAttribute("aria-hidden", "true");

    const media = document.createElement("div");
    media.className = "sign-chip-media img-skeleton-frame is-loading";

    const label = document.createElement("span");
    label.className = "sign-chip-label-skeleton";

    card.append(media, label);
    frag.appendChild(card);
  }
  grid.innerHTML = "";
  grid.appendChild(frag);
}

async function init() {
  renderSkeletonGrid(gesturesGrid, 12);
  renderSkeletonGrid(signsGrid, 12);
  try {
    const [gesturesRes, islRes] = await Promise.all([
      fetch("./models/gestures.json?v=5").then((r) => (r.ok ? r.json() : { gestures: [] })),
      fetch("./models/isl_landmarks_weights.json?v=5"),
    ]);
    if (!islRes.ok) throw new Error(`Model HTTP ${islRes.status}`);
    const islData = await islRes.json();

    builtinGestures = Array.isArray(gesturesRes.gestures) ? gesturesRes.gestures : [];
    renderGestures();

    const classes = (islData.classes || []).map(String);
    signsGrid.innerHTML = "";
    for (const label of classes) {
      const entry = makeCard({
        displayName: label,
        imgSrc: `./assets/isl_signs/${encodeURIComponent(label)}.webp`,
        badge: "ISL Sign",
        desc: "Indian Sign Language (2-Hand Combined)",
      });
      entry.group = "isl";
      signsGrid.appendChild(entry.card);
      cardEntries.push(entry);
    }
  } catch (err) {
    renderGestures();
    signsGrid.textContent = `Failed to load signs: ${err.message}`;
  }
}

signFilterInput.addEventListener("input", applyFilter);
init();
