import { pager } from "./pagination.js?v=2";
import { getCachedUserHint, getSession } from "./auth.js";
import {
  deleteCloudGesture,
  fetchAdminUsers,
  fetchCloudGestures,
  moderateCloudGesture,
  updateAdminUserRole,
} from "./gestures-api.js?v=2";
import { setSkeletonImageSrc } from "./nav.js?v=11";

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
    approveBtn.className = "btn btn-primary btn-sm";
    approveBtn.textContent = "Approve";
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
    rejectBtn.className = "btn btn-secondary btn-sm";
    rejectBtn.textContent = "Reject";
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
  const tag = document.createElement("span");
  tag.className = `admin-status-tag ${u.role === "admin" ? "approved" : ""}`.trim();
  tag.textContent = u.role;
  title.append(nameSpan, tag);
  if (u.isSelf) {
    const self = document.createElement("span");
    self.className = "admin-neutral-pill";
    self.textContent = "You";
    title.append(self);
  }

  const meta = document.createElement("div");
  meta.className = "admin-row-meta";
  meta.textContent = u.email || u.userId;

  info.append(title, meta);
  main.append(avatar, info);

  row.append(main);
  if (!u.isSelf) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "admin-role-edit";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-label", "Edit role for " + (u.email || u.name || u.userId));
    trigger.addEventListener("click", () => openRoleDialog(u));
    row.append(trigger);
  }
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
          String(u.role || "").toLowerCase().includes(q)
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

const ADMIN_DATA_CACHE_KEY = "signbridge_admin_data_v1";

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
