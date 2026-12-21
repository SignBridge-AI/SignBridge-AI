import { PAGE_SIZE } from "./pagination.js";
import { getAuthConfig, getCachedUserHint, getSession } from "./auth.js";
import {
  canvasToWebpDataUrl,
  deleteCloudGesture,
  fetchCloudGestures,
  uploadCloudGesture,
} from "./gestures-api.js?v=2";
import {
  buildGestureTemplate,
  GESTURE_SCOPE_KEY,
  loadCustomGestures,
  loadGestureScope,
  saveCustomGestures,
  saveGestureScope,
} from "./hand-features.js";
import { bindImageSkeleton, setSkeletonImageSrc } from "./nav.js?v=11";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

const gesturesGrid = document.getElementById("gesturesGrid");
const signsGrid = document.getElementById("signsGrid");
const signFilterInput = document.getElementById("signFilterInput");
const addGestureForm = document.getElementById("addGestureForm");
const gestureNameInput = document.getElementById("gestureNameInput");
const gestureFileInput = document.getElementById("gestureFileInput");
const gestureFileName = document.getElementById("gestureFileName");
const gestureVisibility = document.getElementById("gestureVisibility");
const visDropdown = document.getElementById("visDropdown");
const visDropdownTrigger = document.getElementById("visDropdownTrigger");
const visDropdownMenu = document.getElementById("visDropdownMenu");
const visTriggerIcon = document.getElementById("visTriggerIcon");
const visTriggerLabel = document.getElementById("visTriggerLabel");
const addGestureBtn = document.getElementById("addGestureBtn");
const uploadProgressWrap = document.getElementById("uploadProgressWrap");
const uploadProgressTrack = document.getElementById("uploadProgressTrack");
const uploadProgressFill = document.getElementById("uploadProgressFill");
const uploadProgressPct = document.getElementById("uploadProgressPct");
const gestureFormMsg = document.getElementById("gestureFormMsg");

const cloudAccountBar = document.getElementById("cloudAccountBar");
const cloudAccountText = document.getElementById("cloudAccountText");
const gestureScopeBar = document.getElementById("gestureScopeBar");
const syncLocalBanner = document.getElementById("syncLocalBanner");
const syncLocalText = document.getElementById("syncLocalText");
const syncLocalBtn = document.getElementById("syncLocalBtn");

const previewDialog = document.getElementById("signPreviewDialog");
const dialogTitle = document.getElementById("dialogTitle");
const dialogBadge = document.getElementById("dialogBadge");
const dialogImg = document.getElementById("dialogImg");
const dialogDesc = document.getElementById("dialogDesc");
const dialogOwnerActions = document.getElementById("dialogOwnerActions");
const dialogRemoveBtn = document.getElementById("dialogRemoveBtn");
const dialogCloseBtn = document.getElementById("dialogCloseBtn");
const dialogPrevBtn = document.getElementById("dialogPrevBtn");
const dialogNextBtn = document.getElementById("dialogNextBtn");

const removeConfirmDialog = document.getElementById("removeConfirmDialog");
const removeConfirmText = document.getElementById("removeConfirmText");
const removeCancelBtn = document.getElementById("removeCancelBtn");
const removeConfirmBtn = document.getElementById("removeConfirmBtn");

let builtinGestures = [];
let islClasses = [];
let requestNumber = 0;
let gesturePage = 0;
const moreGestures = loadMoreButton(gesturesGrid, "gestures", () => renderGestures(gesturePage + 1));
const moreISL = loadMoreButton(signsGrid, "ISL signs", () => renderISL(signsGrid.childElementCount));

function loadMoreButton(grid, name, load) {
  const container = document.createElement("div");
  container.className = "list-pages";
  container.hidden = true;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-secondary";
  button.textContent = "Load More";
  button.setAttribute("aria-label", "Load more " + name);
  button.setAttribute("aria-controls", grid.id);
  button.onclick = async () => {
    button.disabled = true;
    button.textContent = "Loading…";
    try {
      await load();
    } finally {
      button.disabled = false;
      button.textContent = "Load More";
    }
  };
  container.append(button);
  grid.after(container);
  return container;
}
let localCustomGestures = loadCustomGestures();
let gestureScope = loadGestureScope();
const scopeInputs = Array.from(document.querySelectorAll('input[name="gestureScope"]'));

function syncScopeInputs() {
  for (const inp of scopeInputs) {
    inp.checked = inp.value === gestureScope;
  }
}
syncScopeInputs();

for (const inp of scopeInputs) {
  inp.addEventListener("change", () => {
    if (!inp.checked) return;
    gestureScope = saveGestureScope(inp.value);
    renderGestures();
  });
}

window.addEventListener("storage", (e) => {
  if (e.key === GESTURE_SCOPE_KEY) {
    gestureScope = loadGestureScope();
    syncScopeInputs();
    renderGestures();
  }
});
let currentUser = null;
let cloudEnabled = false;
let imageLandmarker = null;
let activePreviewIndex = -1;
let pendingRemoveTask = null;
let isRemoving = false;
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
  if (entry.visibility === "public" && entry.status === "approved") {
    const credit = document.createElement("span");
    credit.className = "dialog-upload-credit";
    credit.textContent = "Uploaded by " + (entry.ownerName || "Community member");
    const created = new Date(entry.createdAt);
    if (entry.createdAt && Number.isFinite(created.getTime())) {
      const time = document.createElement("time");
      time.dateTime = created.toISOString();
      time.textContent = uploadDate.format(created) + " · " + uploadTime.format(created);
      credit.append(time);
    }
    dialogDesc.append(credit);
    dialogDesc.hidden = false;
  }

  if (dialogOwnerActions) {
    dialogOwnerActions.hidden = !entry.removable;
  }
  if (dialogRemoveBtn) {
    dialogRemoveBtn.disabled = false;
    dialogRemoveBtn.textContent = "Remove Gesture";
  }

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
  if (e.target === previewDialog) previewDialog.close();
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

function requestRemoveGesture({ displayName, onRemove, closePreview = false }) {
  if (!onRemove) return;
  if (!removeConfirmDialog || !removeConfirmBtn || !removeCancelBtn || !removeConfirmText) {
    return;
  }
  pendingRemoveTask = { onRemove, closePreview };
  isRemoving = false;
  removeConfirmText.textContent = `Are you sure you want to remove "${displayName}"? This cannot be undone.`;
  removeConfirmBtn.disabled = false;
  removeCancelBtn.disabled = false;
  removeConfirmBtn.textContent = "Confirm Remove";
  if (!removeConfirmDialog.open) {
    removeConfirmDialog.showModal();
  }
}

removeCancelBtn?.addEventListener("click", () => {
  if (isRemoving) return;
  pendingRemoveTask = null;
  removeConfirmDialog?.close();
});

removeConfirmDialog?.addEventListener("click", (e) => {
  if (e.target === removeConfirmDialog && !isRemoving) {
    pendingRemoveTask = null;
    removeConfirmDialog.close();
  }
});

removeConfirmDialog?.addEventListener("cancel", (e) => {
  if (isRemoving) {
    e.preventDefault();
  } else {
    pendingRemoveTask = null;
  }
});

removeConfirmBtn?.addEventListener("click", async () => {
  if (!pendingRemoveTask || isRemoving) return;
  const { onRemove, closePreview } = pendingRemoveTask;
  isRemoving = true;
  removeConfirmBtn.disabled = true;
  removeCancelBtn.disabled = true;
  removeConfirmBtn.textContent = "Removing...";
  try {
    const ok = await onRemove();
    pendingRemoveTask = null;
    removeConfirmDialog?.close();
    if (ok && closePreview) {
      previewDialog?.close();
    }
  } finally {
    isRemoving = false;
    removeConfirmBtn.disabled = false;
    removeCancelBtn.disabled = false;
    removeConfirmBtn.textContent = "Confirm Remove";
  }
});

dialogRemoveBtn?.addEventListener("click", () => {
  const visible = getVisibleEntries();
  const entry = visible[activePreviewIndex];
  if (!entry?.removable || !entry.onRemove) return;
  requestRemoveGesture({
    displayName: entry.displayName,
    onRemove: entry.onRemove,
    closePreview: true,
  });
});

function setFormMsg(text, kind = "") {
  gestureFormMsg.textContent = text;
  gestureFormMsg.className = `form-msg ${kind}`.trim();
}

window.addEventListener("signbridge:authchange", async (e) => {
  currentUser = e.detail?.user || null;
  clearGroup("gesture", gesturesGrid);
  previewDialog?.close();
  updateAccountUI();
  await renderGestures();
});

function toggleVisDropdown(open) {
  if (!visDropdown || !visDropdownMenu || !visDropdownTrigger) return;
  const shouldOpen = typeof open === "boolean" ? open : visDropdownMenu.hidden;
  if (shouldOpen && !currentUser) return;
  visDropdownMenu.hidden = !shouldOpen;
  visDropdown.classList.toggle("open", shouldOpen);
  visDropdownTrigger.setAttribute("aria-expanded", String(shouldOpen));
}

function setVisibilityValue(val) {
  const next = val === "public" ? "public" : "private";
  if (gestureVisibility) gestureVisibility.value = next;
  if (!visDropdownMenu) return;

  for (const opt of visDropdownMenu.querySelectorAll(".dropdown-option")) {
    const selected = opt.dataset.value === next;
    opt.classList.toggle("active", selected);
    opt.setAttribute("aria-selected", String(selected));
    if (selected) {
      if (visTriggerLabel) visTriggerLabel.textContent = opt.dataset.label || "";
      const svg = opt.querySelector(".option-icon svg");
      if (svg && visTriggerIcon) {
        visTriggerIcon.innerHTML = svg.outerHTML;
      }
    }
  }
}

visDropdownTrigger?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleVisDropdown();
});

visDropdownMenu?.addEventListener("click", (e) => {
  const opt = e.target.closest(".dropdown-option");
  if (!opt) return;
  setVisibilityValue(opt.dataset.value);
  toggleVisDropdown(false);
});

document.addEventListener("click", (e) => {
  if (visDropdown && !visDropdown.contains(e.target)) {
    toggleVisDropdown(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && visDropdown?.classList.contains("open")) {
    toggleVisDropdown(false);
    visDropdownTrigger?.focus();
  }
});

function updateAccountUI() {
  const isSignedIn = Boolean(currentUser);
  const isLocked = !isSignedIn;

  if (cloudAccountBar) cloudAccountBar.hidden = isSignedIn;
  if (gestureScopeBar) gestureScopeBar.hidden = !isSignedIn;
  if (addGestureForm) {
    addGestureForm.hidden = false;
    addGestureForm.classList.toggle("is-locked", isLocked);
    addGestureForm.setAttribute("aria-disabled", String(isLocked));
    const controls = [
      gestureNameInput,
      gestureFileInput,
      visDropdownTrigger,
      addGestureBtn,
    ];
    for (const el of controls) {
      if (!el) continue;
      el.disabled = isLocked;
      el.tabIndex = isLocked ? -1 : 0;
    }
    const fileLabel = addGestureForm.querySelector(".file-picker");
    fileLabel?.setAttribute("aria-disabled", String(isLocked));
  }
  if (visDropdown) visDropdown.hidden = isSignedIn && !cloudEnabled;
  if (isLocked) toggleVisDropdown(false);

  if (!isSignedIn && cloudAccountText) {
    cloudAccountText.textContent =
      "Sign in to upload and save your own custom hand gestures.";
  }

  if (syncLocalBanner) {
    const showSync = Boolean(isSignedIn && cloudEnabled && localCustomGestures.length > 0);
    syncLocalBanner.hidden = !showSync;
    if (showSync && syncLocalText) {
      syncLocalText.textContent = `Found ${localCustomGestures.length} gesture(s) saved on this device — sync to your cloud account?`;
    }
  }
}

syncLocalBtn?.addEventListener("click", async () => {
  if (!currentUser || localCustomGestures.length === 0) return;
  syncLocalBtn.disabled = true;
  const remaining = [];
  let synced = 0;

  for (const g of localCustomGestures) {
    try {
      const vec = g.handsCount === 2 ? g.vec156 : g.vec78;
      if (!Array.isArray(vec) || !g.image) continue;
      await uploadCloudGesture({
        name: g.name,
        handsCount: g.handsCount === 2 ? 2 : 1,
        vec,
        wristDistNorm: typeof g.wristDistNorm === "number" ? g.wristDistNorm : null,
        visibility: "private",
        imageData: g.image,
      });
      synced += 1;
    } catch {
      remaining.push(g);
    }
  }

  localCustomGestures = remaining;
  saveCustomGestures(localCustomGestures);
  syncLocalBtn.disabled = false;
  updateAccountUI();
  await renderGestures();
  setFormMsg(
    synced > 0 ? `Synced ${synced} gesture(s) to cloud` : "Could not sync local gestures",
    synced > 0 ? "ok" : "error"
  );
});

const uploadDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const uploadTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

function makeCard(
  item,
  { removable = false, onRemove = null, statusPill = null, cloudId = null, status = null, visibility = null } = {}
) {
  const { displayName, imgSrc, badge, desc } = item;
  const card = document.createElement("div");
  card.className = "sign-chip";
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `Preview ${displayName}`);

  if (statusPill) {
    const pill = document.createElement("span");
    pill.className = `chip-status-pill ${statusPill.kind || ""}`.trim();
    pill.textContent = statusPill.text;
    card.appendChild(pill);
  }

  if (removable && onRemove) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "chip-delete-btn";
    delBtn.textContent = "×";
    delBtn.setAttribute("aria-label", `Remove ${displayName}`);
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      requestRemoveGesture({
        displayName,
        onRemove,
        closePreview: false,
      });
    });
    card.appendChild(delBtn);
  }

  const media = document.createElement("div");
  media.className = "sign-chip-media img-skeleton-frame is-loading";

  const img = document.createElement("img");
  img.className = "sign-chip-img";
  img.alt = `Sign ${displayName}`;
  img.loading = "lazy";
  img.src = imgSrc;
  media.appendChild(img);
  bindImageSkeleton(img, media);

  const caption = document.createElement("span");
  caption.className = "sign-chip-label";
  caption.textContent = displayName;

  card.append(media, caption);

  const entry = {
    ownerName: item.ownerName,
    createdAt: item.createdAt,
    label: displayName.toLowerCase(),
    displayName,
    imgSrc,
    badge,
    desc,
    cloudId,
    status,
    visibility,
    removable: Boolean(removable && onRemove),
    onRemove,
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

function matchesSearch(name) {
  return name.toLowerCase().includes(signFilterInput.value.trim().toLowerCase());
}

function clearGroup(group, grid) {
  for (let i = cardEntries.length - 1; i >= 0; i--) {
    if (cardEntries[i].group === group) cardEntries.splice(i, 1);
  }
  grid.replaceChildren();
}

function renderISL(start = 0) {
  if (!start) clearGroup("isl", signsGrid);
  const matches = islClasses.filter(matchesSearch);
  moreISL.hidden = start + PAGE_SIZE >= matches.length;
  for (const label of matches.slice(start, start + PAGE_SIZE)) {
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
}

function getCloudPillAndBadge(g) {
  if (g.visibility === "public") {
    if (g.status === "pending") {
      return { pill: { text: "Pending", kind: "pending" }, badge: "Pending Public Review" };
    }
    if (g.status === "rejected") {
      return { pill: { text: "Rejected", kind: "" }, badge: "Rejected Public" };
    }
    return { pill: { text: "Public", kind: "public" }, badge: "Public Sign" };
  }
  return { pill: { text: "Private", kind: "" }, badge: "Private Cloud" };
}

async function renderGestures(page = 1) {
  const request = ++requestNumber;
  const effectiveScope = currentUser ? gestureScope : "public";
  const includePublic = effectiveScope === "public" || effectiveScope === "both";
  const includePrivate = effectiveScope === "private" || effectiveScope === "both";
  const builtins = includePublic ? builtinGestures.filter(g => matchesSearch(g.name)) : [];
  const local = includePrivate ? localCustomGestures.filter(g => matchesSearch(g.name)) : [];
  const prefix = builtins.length + local.length;
  if (page === 1) moreGestures.hidden = true;
  const data = await fetchCloudGestures({
    reference: true, page, scope: effectiveScope, prefix, q: signFilterInput.value.trim(),
  });
  if (request !== requestNumber) return;
  gesturePage = page;
  if (page === 1) clearGroup("gesture", gesturesGrid);
  const start = (page - 1) * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  moreGestures.hidden = end >= prefix + (data.total || 0);
  const cloudGestures = data.gestures || [];
  let renderedCount = 0;

  if (includePublic) {
    for (const g of builtins.slice(start, end)) {
      const entry = makeCard({
        displayName: g.name,
        imgSrc: g.image,
        badge: g.handsCount === 2 ? "2-Hand Gesture" : "1-Hand Gesture",
        desc: g.description || "",
      });
      entry.group = "gesture";
      gesturesGrid.appendChild(entry.card);
      cardEntries.push(entry);
      renderedCount += 1;
    }
  }

  for (const g of cloudGestures) {
    if (g.visibility === "public" && g.status === "rejected" && !g.isOwner) {
      continue;
    }
    const isPublicItem = g.visibility === "public";
    if (isPublicItem && !includePublic) continue;
    if (!isPublicItem && !includePrivate) continue;

    const { pill, badge } = getCloudPillAndBadge(g);
    const canDelete = Boolean(g.isOwner);
    const entry = makeCard(
      {
        displayName: g.name,
        imgSrc: g.image,
        ownerName: g.ownerName,
        createdAt: g.createdAt,
        badge,
        desc: `${g.handsCount === 2 ? "2-hand" : "1-hand"} ${g.visibility} sign (${g.status})`,
      },
      {
        removable: canDelete,
        statusPill: pill,
        cloudId: g.id,
        status: g.status,
        visibility: g.visibility,
        onRemove: async () => {
          try {
            await deleteCloudGesture(g.id);
            await renderGestures();
            setFormMsg(`Removed "${g.name}"`, "ok");
            return true;
          } catch (err) {
            setFormMsg(err.message || "Failed to delete gesture", "error");
            return false;
          }
        },
      }
    );
    entry.group = "gesture";
    gesturesGrid.appendChild(entry.card);
    cardEntries.push(entry);
    renderedCount += 1;
  }

  if (includePrivate) {
    local.slice(Math.max(0, start - builtins.length), Math.max(0, end - builtins.length)).forEach(g => {
      const idx = localCustomGestures.indexOf(g);
      const entry = makeCard(
        {
          displayName: g.name,
          imgSrc: g.image,
          badge: "Local Only",
          desc: `${g.handsCount === 2 ? "2-hand" : "1-hand"} custom reference saved in browser`,
        },
        {
          removable: true,
          statusPill: { text: "Local", kind: "" },
          onRemove: () => {
            localCustomGestures.splice(idx, 1);
            saveCustomGestures(localCustomGestures);
            updateAccountUI();
            renderGestures();
            setFormMsg(`Removed "${g.name}" from device`, "ok");
            return true;
          },
        }
      );
      entry.group = "gesture";
      gesturesGrid.appendChild(entry.card);
      cardEntries.push(entry);
      renderedCount += 1;
    });
  }

  if (page === 1 && renderedCount === 0) {
    const empty = document.createElement("p");
    empty.className = "admin-empty gestures-empty-msg";
    empty.textContent = signFilterInput.value.trim() ? "No gestures match your search." : currentUser
      ? "No custom private gestures yet — upload a hand photo above to add one."
      : "Sign in and upload a custom gesture above to use Custom (Private) mode.";
    gesturesGrid.appendChild(empty);
  }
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
      resolve({ canvas, dataUrl: canvasToWebpDataUrl(canvas, 0.8) });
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

addGestureForm?.addEventListener("click", (e) => {
  if (!currentUser) {
    e.preventDefault();
    e.stopPropagation();
  }
});

let progressHideTimer = null;
let progressTrickleTimer = null;
let currentProgress = 0;

function stopProgressTimers() {
  clearTimeout(progressHideTimer);
  clearInterval(progressTrickleTimer);
  progressHideTimer = null;
  progressTrickleTimer = null;
}

function setUploadProgress(percent, text = null, kind = "") {
  clearTimeout(progressHideTimer);
  progressHideTimer = null;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  currentProgress = clamped;

  if (uploadProgressWrap) uploadProgressWrap.hidden = false;
  if (uploadProgressTrack) uploadProgressTrack.setAttribute("aria-valuenow", String(clamped));
  if (uploadProgressFill) {
    uploadProgressFill.style.width = `${clamped}%`;
    uploadProgressFill.classList.toggle("is-done", kind === "ok");
    uploadProgressFill.classList.toggle("is-error", kind === "error");
  }
  if (uploadProgressPct) uploadProgressPct.textContent = `${clamped}%`;
  if (typeof text === "string") setFormMsg(text, kind);
}

function hideUploadProgress(delayMs = 0) {
  clearInterval(progressTrickleTimer);
  progressTrickleTimer = null;
  clearTimeout(progressHideTimer);
  const hide = () => {
    if (uploadProgressWrap) uploadProgressWrap.hidden = true;
    if (uploadProgressFill) {
      uploadProgressFill.style.width = "0%";
      uploadProgressFill.classList.remove("is-done", "is-error");
    }
    if (uploadProgressPct) uploadProgressPct.textContent = "0%";
    currentProgress = 0;
  };
  if (delayMs > 0) {
    progressHideTimer = setTimeout(hide, delayMs);
  } else {
    hide();
  }
}

addGestureForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) {
    hideUploadProgress(0);
    setFormMsg("Please sign in first to add gestures.", "error");
    return;
  }
  const rawName = gestureNameInput.value.trim();
  const file = gestureFileInput.files?.[0];
  if (!rawName) {
    hideUploadProgress(0);
    setFormMsg("Please enter a name for this gesture.", "error");
    return;
  }
  if (!file) {
    hideUploadProgress(0);
    setFormMsg("Please choose a hand photo first.", "error");
    return;
  }
  if (!ALLOWED_MIME.has(file.type)) {
    hideUploadProgress(0);
    setFormMsg("Please upload a JPG, PNG, or WebP photo.", "error");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    hideUploadProgress(0);
    setFormMsg("Please choose a photo smaller than 5 MB.", "error");
    return;
  }

  addGestureBtn.disabled = true;
  stopProgressTimers();
  setUploadProgress(20, "Checking your hand photo...");

  try {
    const [{ canvas, dataUrl }, detector] = await Promise.all([
      loadImageToCanvas(file, 320),
      getImageLandmarker(),
    ]);
    setUploadProgress(42, "Looking for hand shape...");
    const result = detector.detect(canvas);
    const tmpl = buildGestureTemplate(
      rawName,
      result,
      canvas.width,
      canvas.height,
      dataUrl
    );
    if (!tmpl) {
      hideUploadProgress(0);
      setFormMsg("Could not find a hand in this photo. Try a clearer picture.", "error");
      return;
    }

    if (currentUser && cloudEnabled) {
      setUploadProgress(58, "Uploading your gesture...");
      progressTrickleTimer = setInterval(() => {
        if (currentProgress < 84) {
          setUploadProgress(currentProgress + 4);
        }
      }, 280);

      const visibility = gestureVisibility?.value === "public" ? "public" : "private";
      const vec = tmpl.handsCount === 2 ? tmpl.vec156 : tmpl.vec78;
      const resp = await uploadCloudGesture({
        name: rawName,
        handsCount: tmpl.handsCount,
        vec,
        wristDistNorm: typeof tmpl.wristDistNorm === "number" ? tmpl.wristDistNorm : null,
        visibility,
        imageData: dataUrl,
      });

      clearInterval(progressTrickleTimer);
      progressTrickleTimer = null;
      setUploadProgress(92, "Almost done, updating list...");
      await renderGestures();
      addGestureForm.reset();
      setVisibilityValue("private");
      if (gestureFileName) gestureFileName.textContent = "Choose hand photo...";

      const saved = resp.gesture;
      if (saved?.visibility === "public" && saved?.status === "pending") {
        setUploadProgress(100, `Done! Sent "${rawName}" for admin approval.`, "ok");
      } else {
        setUploadProgress(100, `Done! "${rawName}" is saved and ready.`, "ok");
      }
      hideUploadProgress(2200);
    } else {
      const existingIdx = localCustomGestures.findIndex(
        (g) => g.name.toLowerCase() === rawName.toLowerCase()
      );
      if (existingIdx >= 0) {
        localCustomGestures[existingIdx] = tmpl;
      } else {
        localCustomGestures.push(tmpl);
      }
      saveCustomGestures(localCustomGestures);
      updateAccountUI();
      renderGestures();
      addGestureForm.reset();
      if (gestureFileName) gestureFileName.textContent = "Choose hand photo...";
      setUploadProgress(100, `Done! Added "${rawName}" to your device.`, "ok");
      hideUploadProgress(2200);
    }
  } catch (err) {
    hideUploadProgress(0);
    setFormMsg(err.message || "Something went wrong while saving your photo.", "error");
  } finally {
    clearInterval(progressTrickleTimer);
    progressTrickleTimer = null;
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
  const cachedHint = getCachedUserHint();
  if (cachedHint) {
    currentUser = cachedHint;
    cloudEnabled = true;
    updateAccountUI();
  }
  renderSkeletonGrid(gesturesGrid, 12);
  renderSkeletonGrid(signsGrid, 12);
  try {
    const [authCfg, session, gesturesRes, islRes] = await Promise.all([
      getAuthConfig(),
      getSession(),
      fetch("./models/gestures.json?v=5").then((r) => (r.ok ? r.json() : { gestures: [] })),
      fetch("./models/isl_landmarks_weights.json?v=5"),
    ]);
    if (!islRes.ok) throw new Error(`Model HTTP ${islRes.status}`);
    const islData = await islRes.json();

    cloudEnabled = Boolean(authCfg?.enabled);
    currentUser = session?.user || null;
    updateAccountUI();

    builtinGestures = Array.isArray(gesturesRes.gestures) ? gesturesRes.gestures : [];
    await renderGestures();

    islClasses = (islData.classes || []).map(String);
    renderISL();
  } catch (err) {
    renderGestures();
    signsGrid.textContent = `Failed to load signs: ${err.message}`;
  }
}

let searchTimer;
signFilterInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  requestNumber++;
  moreGestures.hidden = true;
  renderISL();
  searchTimer = setTimeout(renderGestures, 200);
});
init();
