import { getAuthConfig, getCachedUserHint, getSession } from "./auth.js";
import {
  canvasToWebpDataUrl,
  deleteCloudGesture,
  fetchCloudGestures,
  moderateCloudGesture,
  uploadCloudGesture,
} from "./gestures-api.js";
import {
  buildGestureTemplate,
  GESTURE_SCOPE_KEY,
  loadCustomGestures,
  loadGestureScope,
  saveCustomGestures,
  saveGestureScope,
} from "./hand-features.js";
import { bindImageSkeleton, setSkeletonImageSrc } from "./nav.js";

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
const dialogAdminActions = document.getElementById("dialogAdminActions");
const dialogApproveBtn = document.getElementById("dialogApproveBtn");
const dialogRejectBtn = document.getElementById("dialogRejectBtn");
const dialogCloseBtn = document.getElementById("dialogCloseBtn");
const dialogPrevBtn = document.getElementById("dialogPrevBtn");
const dialogNextBtn = document.getElementById("dialogNextBtn");

const removeConfirmDialog = document.getElementById("removeConfirmDialog");
const removeConfirmText = document.getElementById("removeConfirmText");
const removeCancelBtn = document.getElementById("removeCancelBtn");
const removeConfirmBtn = document.getElementById("removeConfirmBtn");

let builtinGestures = [];
let cloudGestures = [];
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
let isAdmin = false;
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

  if (dialogOwnerActions) {
    dialogOwnerActions.hidden = !entry.removable;
  }
  if (dialogRemoveBtn) {
    dialogRemoveBtn.disabled = false;
    dialogRemoveBtn.textContent = "Remove Gesture";
  }

  if (dialogAdminActions) {
    const canModerate = Boolean(isAdmin && entry.cloudId && entry.visibility === "public");
    dialogAdminActions.hidden = !canModerate;
    if (dialogApproveBtn) dialogApproveBtn.hidden = entry.status === "approved";
    if (dialogRejectBtn) dialogRejectBtn.hidden = entry.status === "rejected";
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

async function handleModerate(status) {
  const visible = getVisibleEntries();
  const entry = visible[activePreviewIndex];
  if (!entry?.cloudId) return;
  try {
    await moderateCloudGesture(entry.cloudId, status);
    await refreshCloudGestures();
    previewDialog?.close();
    setFormMsg(
      `${status === "approved" ? "Approved" : "Rejected"} "${entry.displayName}"`,
      status === "approved" ? "ok" : ""
    );
  } catch (err) {
    setFormMsg(err.message || "Moderation failed", "error");
  }
}

dialogApproveBtn?.addEventListener("click", () => handleModerate("approved"));
dialogRejectBtn?.addEventListener("click", () => handleModerate("rejected"));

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
  if (!currentUser) isAdmin = false;
  updateAccountUI();
  await refreshCloudGestures();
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
  await refreshCloudGestures();
  setFormMsg(
    synced > 0 ? `Synced ${synced} gesture(s) to cloud` : "Could not sync local gestures",
    synced > 0 ? "ok" : "error"
  );
});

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

function applyFilter() {
  const query = signFilterInput.value.trim().toLowerCase();
  for (const entry of cardEntries) {
    entry.card.hidden = Boolean(query && !entry.label.includes(query));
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

function renderGestures() {
  for (let i = cardEntries.length - 1; i >= 0; i -= 1) {
    if (cardEntries[i].group === "gesture") cardEntries.splice(i, 1);
  }
  gesturesGrid.innerHTML = "";

  const effectiveScope = currentUser ? gestureScope : "public";
  const includePublic = effectiveScope === "public" || effectiveScope === "both";
  const includePrivate = effectiveScope === "private" || effectiveScope === "both";
  let renderedCount = 0;

  if (includePublic) {
    for (const g of builtinGestures) {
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
    const canDelete = Boolean(g.isOwner || isAdmin);
    const entry = makeCard(
      {
        displayName: g.name,
        imgSrc: g.image,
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
            await refreshCloudGestures();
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
    localCustomGestures.forEach((g, idx) => {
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

  if (renderedCount === 0 && gestureScope === "private") {
    const empty = document.createElement("p");
    empty.className = "admin-empty gestures-empty-msg";
    empty.textContent = currentUser
      ? "No custom private gestures yet — upload a hand photo above to add one."
      : "Sign in and upload a custom gesture above to use Custom (Private) mode.";
    gesturesGrid.appendChild(empty);
  }

  applyFilter();
}

async function refreshCloudGestures() {
  const wasAdmin = isAdmin;
  const data = await fetchCloudGestures({ includeAdmin: wasAdmin });
  cloudGestures = Array.isArray(data.gestures) ? data.gestures : [];
  isAdmin = Boolean(data.isAdmin);
  if (isAdmin && !wasAdmin) {
    // Re-fetch with admin=1 now that we know user is admin
    const adminData = await fetchCloudGestures({ includeAdmin: true });
    cloudGestures = Array.isArray(adminData.gestures) ? adminData.gestures : cloudGestures;
  }
  renderGestures();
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
      await refreshCloudGestures();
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
    await refreshCloudGestures();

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
