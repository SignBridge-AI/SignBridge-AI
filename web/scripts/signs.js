import {
  FilesetResolver,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/+esm";
import {
  buildGestureTemplate,
  loadCustomGestures,
  saveCustomGestures,
} from "./hand-features.js";

const gesturesGrid = document.getElementById("gesturesGrid");
const signsGrid = document.getElementById("signsGrid");
const signFilterInput = document.getElementById("signFilterInput");
const addGestureForm = document.getElementById("addGestureForm");
const gestureNameInput = document.getElementById("gestureNameInput");
const gestureFileInput = document.getElementById("gestureFileInput");
const addGestureBtn = document.getElementById("addGestureBtn");
const gestureFormMsg = document.getElementById("gestureFormMsg");

let builtinGestures = [];
let customGestures = loadCustomGestures();
let imageLandmarker = null;
const cardEntries = [];

function setFormMsg(text, kind = "") {
  gestureFormMsg.textContent = text;
  gestureFormMsg.className = `form-msg ${kind}`.trim();
}

function makeCard(label, imgSrc, isCustom = false, onRemove = null) {
  const card = document.createElement("div");
  card.className = "sign-chip";

  if (isCustom && onRemove) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "chip-delete-btn";
    delBtn.textContent = "×";
    delBtn.title = `Remove ${label}`;
    delBtn.setAttribute("aria-label", `Remove ${label}`);
    delBtn.addEventListener("click", onRemove);
    card.appendChild(delBtn);
  }

  const img = document.createElement("img");
  img.className = "sign-chip-img";
  img.src = imgSrc;
  img.alt = `Sign ${label}`;
  img.loading = "lazy";

  const caption = document.createElement("span");
  caption.className = "sign-chip-label";
  caption.textContent = label;

  card.append(img, caption);
  return card;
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
    const card = makeCard(g.name, g.image, false, null);
    gesturesGrid.appendChild(card);
    cardEntries.push({ label: g.name.toLowerCase(), card, group: "gesture" });
  }

  customGestures.forEach((g, idx) => {
    const card = makeCard(g.name, g.image, true, () => {
      customGestures.splice(idx, 1);
      saveCustomGestures(customGestures);
      renderGestures();
    });
    gesturesGrid.appendChild(card);
    cardEntries.push({ label: g.name.toLowerCase(), card, group: "gesture" });
  });

  applyFilter();
}

async function getImageLandmarker() {
  if (imageLandmarker) return imageLandmarker;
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

addGestureForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawName = gestureNameInput.value.trim();
  const file = gestureFileInput.files?.[0];
  if (!rawName || !file) return;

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
    setFormMsg(`Added "${rawName}" (${tmpl.handsCount}-hand)`, "ok");
  } catch (err) {
    setFormMsg(err.message || "Failed to process image", "error");
  } finally {
    addGestureBtn.disabled = false;
  }
});

async function init() {
  try {
    const [gesturesRes, islRes] = await Promise.all([
      fetch("./models/gestures.json").then((r) => (r.ok ? r.json() : { gestures: [] })),
      fetch("./models/isl_landmarks_weights.json"),
    ]);
    if (!islRes.ok) throw new Error(`Model HTTP ${islRes.status}`);
    const islData = await islRes.json();

    builtinGestures = Array.isArray(gesturesRes.gestures) ? gesturesRes.gestures : [];
    renderGestures();

    const classes = (islData.classes || []).map(String);
    signsGrid.innerHTML = "";
    for (const label of classes) {
      const card = makeCard(label, `./assets/isl_signs/${encodeURIComponent(label)}.png`);
      signsGrid.appendChild(card);
      cardEntries.push({ label: label.toLowerCase(), card, group: "isl" });
    }
  } catch (err) {
    signsGrid.textContent = `Failed to load signs: ${err.message}`;
  }
}

signFilterInput.addEventListener("input", applyFilter);
init();
