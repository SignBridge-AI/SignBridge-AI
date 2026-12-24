import { pager } from "./pagination.js?v=3";
import { getCachedUserHint, getSession } from "./auth.js";
import {
  deleteCloudGesture,
  fetchAdminUsers,
  fetchCloudGestures,
  moderateCloudGesture,
  updateAdminUserRole,
} from "./gestures-api.js?v=2";
import { setSkeletonImageSrc } from "./nav.js?v=17";

const adminAccessState = document.getElementById("adminAccessState");
const adminAccessTitle = document.getElementById("adminAccessTitle");
const adminAccessDesc = document.getElementById("adminAccessDesc");
const adminAccessActions = document.getElementById("adminAccessActions");

const adminPanel = document.getElementById("adminPanel");
const adminPanelMsg = document.getElementById("adminPanelMsg");

const statPending = document.getElementById("statPending");
const statApproved = document.getElementById("statApproved");
const statRejected = document.getElementById("statRejected");
const statUsers = document.getElementById("statUsers");
const statUsersSub = document.getElementById("statUsersSub");

const adminPendingBadge = document.getElementById("adminPendingBadge");
const publicCountBadge = document.getElementById("publicCountBadge");
const usersCountBadge = document.getElementById("usersCountBadge");

const pendingList = document.getElementById("pendingList");
const publicList = document.getElementById("publicList");
const usersList = document.getElementById("usersList");
const userSearchInput = document.getElementById("userSearchInput");
const publicFilterButtons = Array.from(document.querySelectorAll("[data-public-filter]"));

const previewDialog = document.getElementById("signPreviewDialog");
const dialogTitle = document.getElementById("dialogTitle");
const dialogBadge = document.getElementById("dialogBadge");
const dialogImg = document.getElementById("dialogImg");
const dialogDesc = document.getElementById("dialogDesc");
const dialogApproveBtn = document.getElementById("dialogApproveBtn");
const dialogRejectBtn = document.getElementById("dialogRejectBtn");
const dialogRemoveBtn = document.getElementById("dialogRemoveBtn");
const dialogCloseBtn = document.getElementById("dialogCloseBtn");

const removeConfirmDialog = document.getElementById("removeConfirmDialog");
const removeConfirmText = document.getElementById("removeConfirmText");
const removeCancelBtn = document.getElementById("removeCancelBtn");
const removeConfirmBtn = document.getElementById("removeConfirmBtn");

let isAdmin = false;
let cloudGestures = [];
let totals = { pending: 0, approved: 0, rejected: 0 };
let loadSequence = 0;
const pendingPages = pager(pendingList, "Pending approvals", loadAdminData);
const reviewedPages = pager(publicList, "Reviewed gestures", loadAdminData);
const userPages = pager(usersList, "Users", renderUsersList);
let adminUsers = [];
let adminUsersLoaded = false;
let publicFilter = "all";
let activeGesture = null;
let pendingRemoveTask = null;
let isRemoving = false;

function setAdminMsg(text = "", kind = "") {
  if (!adminPanelMsg) return;
  adminPanelMsg.textContent = text;
  adminPanelMsg.className = `form-msg ${kind}`.trim();
}

function showAccessGate(title, desc, showButtons = true) {
  if (adminPanel) adminPanel.hidden = true;
  if (adminAccessState) adminAccessState.hidden = false;
  if (adminAccessTitle) adminAccessTitle.textContent = title;
  if (adminAccessDesc) adminAccessDesc.textContent = desc;
  if (adminAccessActions) adminAccessActions.hidden = !showButtons;
}

const adminDateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function openPreview(g) {
  if (!previewDialog || !g) return;
  activeGesture = g;
  dialogTitle.textContent = g.name;
  dialogBadge.textContent =
    g.status === "pending" ? "Pending Public Review" : g.status === "rejected" ? "Rejected Public" : "Approved Public";
  setSkeletonImageSrc(dialogImg, g.image, `${g.name} reference sign`);
  const uploader = g.ownerName || g.ownerEmail || (g.isOwner ? "You" : "Member");
  dialogDesc.textContent = `${g.handsCount === 2 ? "2-hand" : "1-hand"} public sign • By ${uploader}`;
  if (dialogApproveBtn) dialogApproveBtn.hidden = g.status === "approved";
  if (dialogRejectBtn) dialogRejectBtn.hidden = g.status === "rejected";
  if (!previewDialog.open) previewDialog.showModal();
}

dialogCloseBtn?.addEventListener("click", () => previewDialog?.close());
previewDialog?.addEventListener("click", (e) => {
  if (e.target === previewDialog) previewDialog.close();
});

function requestRemoveGesture({ displayName, onRemove, closePreview = false }) {
  if (!onRemove || !removeConfirmDialog || !removeConfirmBtn || !removeCancelBtn || !removeConfirmText) return;
  pendingRemoveTask = { onRemove, closePreview };
  isRemoving = false;
  removeConfirmText.textContent = `Are you sure you want to remove "${displayName}"? This cannot be undone.`;
  removeConfirmBtn.disabled = false;
  removeCancelBtn.disabled = false;
  removeConfirmBtn.textContent = "Confirm Remove";
  if (!removeConfirmDialog.open) removeConfirmDialog.showModal();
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
  if (isRemoving) e.preventDefault();
  else pendingRemoveTask = null;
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
    if (ok && closePreview) previewDialog?.close();
  } finally {
    isRemoving = false;
    removeConfirmBtn.disabled = false;
    removeCancelBtn.disabled = false;
    removeConfirmBtn.textContent = "Confirm Remove";
  }
});

async function handleModerate(g, nextStatus) {
  await moderateCloudGesture(g.id, nextStatus);
  await loadAdminData();
  setAdminMsg(
    `${nextStatus === "approved" ? "Approved" : "Rejected"} "${g.name}"`,
    nextStatus === "approved" ? "ok" : ""
  );
}

dialogApproveBtn?.addEventListener("click", async () => {
  if (!activeGesture) return;
  try {
    await handleModerate(activeGesture, "approved");
    previewDialog?.close();
  } catch (err) {
    setAdminMsg(err.message || "Moderation failed", "error");
  }
});

dialogRejectBtn?.addEventListener("click", async () => {
  if (!activeGesture) return;
  try {
    await handleModerate(activeGesture, "rejected");
    previewDialog?.close();
  } catch (err) {
    setAdminMsg(err.message || "Moderation failed", "error");
  }
});

dialogRemoveBtn?.addEventListener("click", () => {
  if (!activeGesture) return;
  const target = activeGesture;
  requestRemoveGesture({
    displayName: target.name,
    closePreview: true,
    onRemove: async () => {
      try {
        await deleteCloudGesture(target.id);
        await loadAdminData();
        setAdminMsg(`Removed "${target.name}"`, "ok");
        return true;
      } catch (err) {
        setAdminMsg(err.message || "Failed to delete gesture", "error");
        return false;
      }
    },
  });
});

function moderationIcon(action) {
  const path = action === "approve" ? "M4 12l5 5L20 7" : "M6 6L18 18M18 6L6 18";
  return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"
    stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function buildAdminGestureRow(g) {
  const row = document.createElement("div");
  row.className = "admin-row";

  const main = document.createElement("div");
  main.className = "admin-row-main";

  const thumb = document.createElement("img");
  thumb.className = "admin-thumb";
  thumb.alt = `Gesture ${g.name}`;
  thumb.loading = "lazy";
  thumb.src = g.image;
  thumb.addEventListener("click", () => openPreview(g));

  const info = document.createElement("div");
  info.className = "admin-row-info";

  const title = document.createElement("div");
  title.className = "admin-row-title";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = g.name;
  const tag = document.createElement("span");
  tag.className = `admin-status-tag ${g.status}`;
  tag.textContent = g.status;
  title.append(nameSpan, tag);

  const meta = document.createElement("div");
  meta.className = "admin-row-meta";
  const uploader = g.ownerName || g.ownerEmail || (g.isOwner ? "You" : "Member");
  meta.textContent = `${g.handsCount === 2 ? "2-hand" : "1-hand"} • By ${uploader}`;

  info.append(title, meta);
  const created = new Date(g.createdAt);
  if (g.createdAt && Number.isFinite(created.getTime())) {
    const time = document.createElement("time");
    time.className = "admin-row-time";
    time.dateTime = created.toISOString();
    time.textContent = adminDateTime.format(created);
    info.append(time);
  }
  main.append(thumb, info);

  const actions = document.createElement("div");
  actions.className = "admin-row-actions";

  if (g.status !== "approved") {
    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "btn moderation-icon approve";
    approveBtn.setAttribute("aria-label", "Approve " + g.name);
    approveBtn.innerHTML = moderationIcon("approve");
    approveBtn.addEventListener("click", async () => {
      approveBtn.disabled = true;
      try {
        await handleModerate(g, "approved");
      } catch (err) {
        setAdminMsg(err.message || "Failed to approve gesture", "error");
        approveBtn.disabled = false;
      }
    });
    actions.appendChild(approveBtn);
  }

  if (g.status !== "rejected") {
    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "btn moderation-icon reject";
    rejectBtn.setAttribute("aria-label", "Reject " + g.name);
    rejectBtn.innerHTML = moderationIcon("reject");
    rejectBtn.addEventListener("click", async () => {
      rejectBtn.disabled = true;
      try {
        await handleModerate(g, "rejected");
      } catch (err) {
        setAdminMsg(err.message || "Failed to reject gesture", "error");
        rejectBtn.disabled = false;
      }
    });
    actions.appendChild(rejectBtn);
  }

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "btn btn-danger-soft btn-sm";
  removeBtn.textContent = "Remove";
  removeBtn.addEventListener("click", () => {
    requestRemoveGesture({
      displayName: g.name,
      closePreview: false,
      onRemove: async () => {
        try {
          await deleteCloudGesture(g.id);
          await loadAdminData();
          setAdminMsg(`Removed "${g.name}"`, "ok");
          return true;
        } catch (err) {
          setAdminMsg(err.message || "Failed to delete gesture", "error");
          return false;
        }
      },
    });
  });
  actions.appendChild(removeBtn);

  row.append(main, actions);
  return row;
}

const PROVIDER_LABELS = {
  google: "Google",
  microsoft: "Microsoft",
  github: "GitHub",
};

function createProviderBadge(rawProvider) {
  const key = String(rawProvider || "").trim().toLowerCase();
  const label = PROVIDER_LABELS[key] || key;
  const pill = document.createElement("span");
  pill.className = `admin-provider-pill is-${PROVIDER_LABELS[key] ? key : "other"}`;

  const svgNs = "http://www.w3.org/2000/svg";
  if (key === "google") {
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML =
      '<path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/>' +
      '<path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"/>' +
      '<path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/>' +
      '<path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/>';
    pill.append(svg);
  } else if (key === "microsoft") {
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("viewBox", "0 0 21 21");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML =
      '<rect x="1" y="1" width="9" height="9" fill="#F25022"/>' +
      '<rect x="11" y="1" width="9" height="9" fill="#7FBA00"/>' +
      '<rect x="1" y="11" width="9" height="9" fill="#00A4EF"/>' +
      '<rect x="11" y="11" width="9" height="9" fill="#FFB900"/>';
    pill.append(svg);
  } else if (key === "github") {
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML =
      '<path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2Z"/>';
    pill.append(svg);
  }

  const text = document.createElement("span");
  text.textContent = label;
  pill.append(text);
  return pill;
}

function buildAdminUserRow(u) {
  const row = document.createElement("div");
  row.className = "admin-row admin-user-row";

  const main = document.createElement("div");
  main.className = "admin-row-main";

  const avatar = document.createElement("span");
  avatar.className = "admin-user-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = String(u.name || u.email || u.userId).trim().charAt(0).toUpperCase();
  const photo = u.image;
  if (photo && /^https:\/\//i.test(photo)) {
    const img = new Image();
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.loading = "eager";
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = photo;
    avatar.append(img);
  }

  const info = document.createElement("div");
  info.className = "admin-row-info";

  const title = document.createElement("div");
  title.className = "admin-row-title";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = u.name || u.email || u.userId;
  title.append(nameSpan);

  const meta = document.createElement("div");
  meta.className = "admin-row-meta admin-user-meta-line";
  const emailSpan = document.createElement("span");
  emailSpan.textContent = u.email || u.userId;
  meta.append(emailSpan);

  const providers = Array.isArray(u.providers)
    ? u.providers.filter(provider => Object.hasOwn(PROVIDER_LABELS, provider))
    : [];
  if (providers.length > 0) {
    const providerGroup = document.createElement("span");
    providerGroup.className = "admin-provider-group";
    for (const p of providers) {
      providerGroup.append(createProviderBadge(p));
    }
    meta.append(providerGroup);
  }

  info.append(title, meta);
  main.append(avatar, info);

  const side = document.createElement("div");
  side.className = "admin-user-side";

  const pills = document.createElement("div");
  pills.className = "admin-user-pills";
  const tag = document.createElement("span");
  tag.className = `admin-status-tag ${u.role === "admin" ? "approved" : ""}`.trim();
  tag.textContent = u.role;
  pills.append(tag);
  if (u.isSelf) {
    const self = document.createElement("span");
    self.className = "admin-neutral-pill";
    self.textContent = "You";
    pills.append(self);
  }
  side.append(pills);

  row.append(main);
  if (!u.isSelf) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "admin-role-edit";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-label", "Edit role for " + (u.email || u.name || u.userId));
    trigger.addEventListener("click", () => openRoleDialog(u));
    side.append(trigger);
  }
  row.append(side);
  return row;
}

const roleDialog = document.getElementById("roleDialog");
const roleForm = roleDialog.querySelector("form");
const roleError = document.getElementById("roleError");
const roleSave = roleForm.querySelector('[type="submit"]');
let roleTarget = null;
let savingRole = false;

function openRoleDialog(user) {
  if (user.isSelf || savingRole) return;
  roleTarget = user;
  document.getElementById("roleAccount").textContent = user.email || user.name || user.userId;
  roleForm.elements.accountRole.value = user.role;
  roleSave.disabled = true;
  roleError.hidden = true;
  roleDialog.showModal();
  roleForm.querySelector(":checked").focus();
}

roleForm.onchange = () => {
  roleError.hidden = true;
  roleSave.disabled = roleForm.elements.accountRole.value === roleTarget.role;
};

roleForm.querySelector('[type="button"]').onclick = () => roleDialog.close();
roleDialog.addEventListener("cancel", (event) => {
  if (savingRole) event.preventDefault();
});
roleDialog.onclick = (event) => {
  if (event.target === roleDialog && !savingRole) roleDialog.close();
};

roleForm.onsubmit = async (event) => {
  event.preventDefault();
  const user = roleTarget;
  const nextRole = roleForm.elements.accountRole.value;
  if (savingRole || user.isSelf || nextRole === user.role) return;
  savingRole = true;
  for (const control of roleForm.elements) control.disabled = true;
  roleSave.textContent = "Saving…";
  try {
    const resp = await updateAdminUserRole(user.userId, nextRole);
    user.role = resp.user?.role || nextRole;
    roleDialog.close();
    renderUserStats();
    renderUsersList();
    setAdminMsg("Updated " + (user.email || user.name || "user") + " role to " + user.role, "ok");
  } catch (err) {
    roleError.textContent = err.message || "Failed to update role";
    roleError.hidden = false;
  } finally {
    savingRole = false;
    for (const control of roleForm.elements) control.disabled = false;
    roleSave.textContent = "Save role";
  }
};

function renderUserStats() {
  if (!adminUsersLoaded) return;
  const adminCount = adminUsers.filter((u) => u.role === "admin").length;
  const normalCount = adminUsers.length - adminCount;
  if (statUsers) statUsers.textContent = String(adminUsers.length);
  if (statUsersSub) statUsersSub.textContent = `${adminCount} Admin • ${normalCount} User`;
  if (usersCountBadge) usersCountBadge.textContent = String(adminUsers.length);
}

function renderUsersList() {
  if (!usersList) return;
  if (!adminUsersLoaded) return;
  const q = (userSearchInput?.value || "").trim().toLowerCase();
  const filtered = q
    ? adminUsers.filter(
        (u) =>
          String(u.name || "").toLowerCase().includes(q) ||
          String(u.email || "").toLowerCase().includes(q) ||
          String(u.role || "").toLowerCase().includes(q) ||
          (Array.isArray(u.providers) &&
            u.providers.some((p) => {
              const key = String(p || "").toLowerCase();
              if (!Object.hasOwn(PROVIDER_LABELS, key)) return false;
              const label = PROVIDER_LABELS[key].toLowerCase();
              return key.includes(q) || label.includes(q);
            }))
      )
    : adminUsers;

  const users = userPages.slice(filtered);
  usersList.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "admin-empty";
    empty.textContent = q ? "No users match your search." : "No registered users found.";
    usersList.appendChild(empty);
    return;
  }
  for (const u of users) {
    usersList.appendChild(buildAdminUserRow(u));
  }
}

function renderPublicList(publicGestures) {
  if (!publicList) return;
  const nonPending = publicGestures.filter((g) => g.status !== "pending");
  const visible =
    publicFilter === "all" ? nonPending : nonPending.filter((g) => g.status === publicFilter);

  if (publicCountBadge) publicCountBadge.textContent = String(totals.approved + totals.rejected);

  publicList.innerHTML = "";
  if (visible.length === 0) {
    const empty = document.createElement("p");
    empty.className = "admin-empty";
    empty.textContent =
      publicFilter === "approved"
        ? "No approved public gestures yet."
        : publicFilter === "rejected"
        ? "No rejected public gestures."
        : "No approved or rejected public gestures yet.";
    publicList.appendChild(empty);
    return;
  }
  for (const g of visible) {
    publicList.appendChild(buildAdminGestureRow(g));
  }
}

function renderAdminDashboard() {
  if (!adminPanel) return;
  if (!isAdmin) {
    adminPanel.hidden = true;
    return;
  }

  if (adminAccessState) adminAccessState.hidden = true;
  adminPanel.hidden = false;

  const publicGestures = cloudGestures.filter((g) => g.visibility === "public");
  const pendingGestures = publicGestures.filter((g) => g.status === "pending");

  if (statPending) statPending.textContent = String(totals.pending);
  if (statApproved) statApproved.textContent = String(totals.approved);
  if (statRejected) statRejected.textContent = String(totals.rejected);

  if (adminPendingBadge) {
    adminPendingBadge.textContent = `${totals.pending} Pending`;
    adminPendingBadge.classList.toggle("is-clear", totals.pending === 0);
  }

  if (pendingList) {
    pendingList.innerHTML = "";
    if (pendingGestures.length === 0) {
      const empty = document.createElement("p");
      empty.className = "admin-empty";
      empty.textContent = "All caught up — no pending public submissions waiting for approval.";
      pendingList.appendChild(empty);
    } else {
      for (const g of pendingGestures) pendingList.appendChild(buildAdminGestureRow(g));
    }
  }

  renderPublicList(publicGestures);
  renderUserStats();
  renderUsersList();
}

async function loadAdminUsers() {
  if (!isAdmin) return;
  try {
    const data = await fetchAdminUsers();
    adminUsers = Array.isArray(data.users) ? data.users : [];
    adminUsersLoaded = true;
    renderUserStats();
    renderUsersList();
  } catch (err) {
    setAdminMsg(err.message || "Failed to load users", "error");
  }
}

const ADMIN_DATA_CACHE_KEY = "signbridge_admin_data_v2";

function loadCachedAdminSnapshot(userId) {
  if (!userId) return null;
  try {
    const raw = sessionStorage.getItem(ADMIN_DATA_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && String(parsed.userId) === String(userId)) return parsed;
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveCachedAdminSnapshot(userId, gestures, users) {
  if (!userId) return;
  try {
    sessionStorage.setItem(
      ADMIN_DATA_CACHE_KEY,
      JSON.stringify({ userId: String(userId), gestures, users, totals })
    );
  } catch {
    // ignore storage errors
  }
}

function clearAdminCaches() {
  document.documentElement.classList.remove("is-admin-cached");
  try {
    localStorage.removeItem("signbridge_admin_hint_v1");
    sessionStorage.removeItem(ADMIN_DATA_CACHE_KEY);
  } catch {
    // ignore
  }
}

async function loadAdminData() {
  const sequence = ++loadSequence;
  const cachedUser = getCachedUserHint();
  const hasCachedAdmin = Boolean(
    cachedUser?.id && localStorage.getItem("signbridge_admin_hint_v1") === String(cachedUser.id)
  );
  if (hasCachedAdmin) {
    isAdmin = true;
    document.documentElement.classList.add("is-admin-cached");
    if (adminAccessState) adminAccessState.hidden = true;
    if (adminPanel) adminPanel.hidden = false;
    const snap = loadCachedAdminSnapshot(cachedUser.id);
    if (sequence === 1 && snap?.totals) {
      totals = snap.totals;
      pendingPages.update(totals.pending);
      reviewedPages.update(totals.approved + totals.rejected);
      cloudGestures = Array.isArray(snap.gestures) ? snap.gestures : [];
      if (Array.isArray(snap.users)) {
        adminUsers = snap.users;
        adminUsersLoaded = true;
      }
      renderAdminDashboard();
    }
  }

  try {
    const [session, gesturesRes, reviewed, usersRes] = await Promise.all([
      getSession(),
      fetchCloudGestures({ includeAdmin: true, status: "pending", page: pendingPages.page }),
      fetchCloudGestures({ includeAdmin: true, status: publicFilter === "all" ? "reviewed" : publicFilter, page: reviewedPages.page }),
      hasCachedAdmin ? fetchAdminUsers().catch(() => null) : Promise.resolve(null),
    ]);

    if (sequence !== loadSequence) return;
    if (!session?.user) {
      isAdmin = false;
      adminUsers = [];
      adminUsersLoaded = false;
      clearAdminCaches();
      showAccessGate("Sign In Required", "Sign in with an admin account to access the Admin Console.", true);
      return;
    }

    isAdmin = Boolean(gesturesRes?.isAdmin);
    if (!isAdmin) {
      cloudGestures = [];
      adminUsers = [];
      adminUsersLoaded = false;
      clearAdminCaches();
      showAccessGate("Admin Access Required", "Your account does not have admin permissions.", true);
      return;
    }

    document.documentElement.classList.add("is-admin-cached");
    if (session.user.id) {
      localStorage.setItem("signbridge_admin_hint_v1", String(session.user.id));
    }

    totals = gesturesRes.stats;
    pendingPages.update(totals.pending);
    reviewedPages.update(publicFilter === "all" ? totals.approved + totals.rejected : totals[publicFilter]);
    if (gesturesRes.page !== pendingPages.page || reviewed.page !== reviewedPages.page) {
      return loadAdminData();
    }
    cloudGestures = [...gesturesRes.gestures, ...reviewed.gestures];
    if (usersRes && Array.isArray(usersRes.users)) {
      adminUsers = usersRes.users;
      adminUsersLoaded = true;
    }
    renderAdminDashboard();
    if (!adminUsersLoaded) {
      await loadAdminUsers();
    }
    if (pendingPages.page === 1 && reviewedPages.page === 1 && publicFilter === "all") {
      saveCachedAdminSnapshot(session.user.id, cloudGestures, adminUsers);
    } else {
      sessionStorage.removeItem(ADMIN_DATA_CACHE_KEY);
    }
  } catch (err) {
    if (isAdmin) {
      setAdminMsg(err.message || "Failed to load admin data", "error");
    } else {
      showAccessGate("Unable to Load Admin Console", err.message || "Please refresh and try again.", true);
    }
  }
}

for (const btn of publicFilterButtons) {
  btn.addEventListener("click", () => {
    publicFilter = btn.dataset.publicFilter || "all";
    for (const other of publicFilterButtons) {
      other.classList.toggle("active", other === btn);
    }
    reviewedPages.page = 1;
    loadAdminData();
  });
}

userSearchInput?.addEventListener("input", () => {
  userPages.page = 1;
  renderUsersList();
});

window.addEventListener("signbridge:authchange", () => {
  loadAdminData();
});

loadAdminData();
