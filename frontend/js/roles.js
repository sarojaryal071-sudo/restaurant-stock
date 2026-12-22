'use strict';

// Custom roles: Staff Permissions screen (role dropdown + switches),
// the Add/Rename role modal, and the role fields of Add/Edit Staff.
// The username shown in Add Staff comes from the server's own rule
// (GET /staff/username-preview) - the rule is never duplicated here.

const rolesState = { roles: [], definitions: [], selectedId: null, perms: {}, saved: '', isSystem: false, loaded: false };

// Centred modals use the shared back-button guard (see modals.js).
function openCentredModal(ov) {
  pushBackGuard({ isDirty: () => false, onLeave: () => closeModal(ov) });
  openModal(ov);
}
function closeCentredModal(ov) {
  if (ov.classList.contains('open')) leaveBackGuardSilently();
}

function rolesCurrentPerms() {
  const out = {};
  rolesState.definitions.forEach(def => {
    if (!def.enabled) return;
    if (!out[def.module]) out[def.module] = {};
    out[def.module][def.permission] = false;
  });
  document.querySelectorAll('#settingsDetailContent input[data-mod]').forEach(cb => {
    if (out[cb.dataset.mod]) out[cb.dataset.mod][cb.dataset.perm] = cb.checked;
  });
  return out;
}

function rolesDirty() {
  if (!document.getElementById('roleSelect') || rolesState.isSystem) return false;
  return JSON.stringify(rolesCurrentPerms()) !== rolesState.saved;
}

// Used by the Settings back button: ask before leaving with unsaved switches.
window.settingsLeaveGuard = function (next) {
  if (!rolesDirty()) return true;
  openConfirm('Discard changes?', 'You have unsaved permission changes.', next, 'Discard', 'Keep editing');
  return false;
};

function roleOptionsHtml(selectedId, excludeNone) {
  return rolesState.roles.map(r =>
    `<option value="${escapeHtml(r.id)}" ${r.id === selectedId ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('');
}

async function showPermissionsDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  if (!can('settings', 'manage')) {
    content.innerHTML = '<div class="empty-state show"><div>You do not have access to this section.</div></div>';
    return;
  }
  content.innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
  try {
    const [rolesRes, defRes] = await Promise.all([api.listRoles(), api.getPermissions()]);
    rolesState.roles = rolesRes.roles || [];
    rolesState.definitions = (defRes && defRes.definitions) || [];
    if (!rolesState.roles.some(r => r.id === rolesState.selectedId)) {
      const staffRole = rolesState.roles.find(r => !r.isSystem) || rolesState.roles[0];
      rolesState.selectedId = staffRole ? staffRole.id : null;
    }
    await renderRoleScreen();
  } catch (e) {
    content.innerHTML = `<div class="empty-state show"><div>Could not load permissions. ${escapeHtml(e.message)}</div></div>`;
  }
}

async function renderRoleScreen() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const role = rolesState.roles.find(r => r.id === rolesState.selectedId);
  if (!role) { content.innerHTML = '<div class="empty-state show"><div>No roles yet.</div></div>'; return; }
  const data = await api.getRolePermissions(role.id);
  const perms = data.permissions || {};
  rolesState.isSystem = !!role.isSystem;

  let html = `<div class="role-bar">
      <select class="field-select" id="roleSelect" aria-label="Role">${roleOptionsHtml(role.id)}</select>
      <button class="btn btn-gold btn-small" id="roleAddBtn">+ Add role</button>
    </div>`;
  if (role.isSystem) {
    html += `<div class="warn-box">Manager always has every permission.</div>`;
  } else {
    html += `<div class="role-actions">
      <button class="btn btn-ghost btn-small" id="roleRenameBtn">Rename</button>
      <button class="btn btn-ghost btn-small" id="roleDeleteBtn">Delete role</button>
      <span class="field-help">${role.memberCount} staff ${role.memberCount === 1 ? 'has' : 'have'} this role</span>
    </div>`;
  }

  const moduleMap = {};
  rolesState.definitions.forEach(def => {
    if (!def.enabled) return;
    (moduleMap[def.module] = moduleMap[def.module] || []).push(def);
  });
  Object.keys(moduleMap).forEach(mod => {
    html += `<div class="permission-group"><div class="permission-group-title">${escapeHtml(mod.charAt(0).toUpperCase() + mod.slice(1))}</div>`;
    moduleMap[mod].forEach(def => {
      const on = role.isSystem ? true : !!(perms[def.module] && perms[def.module][def.permission] === true);
      html += `
        <div class="permission-item">
          <span class="permission-item-label">${escapeHtml(def.label)}</span>
          <div class="toggle-3d">
            <input type="checkbox" ${on ? 'checked' : ''} ${role.isSystem ? 'disabled' : ''} data-mod="${escapeHtml(def.module)}" data-perm="${escapeHtml(def.permission)}" id="perm-${escapeHtml(def.module)}-${escapeHtml(def.permission)}">
            <label for="perm-${escapeHtml(def.module)}-${escapeHtml(def.permission)}"><span class="thumb"></span></label>
            <div class="lights"><span class="light-off"></span><span class="light-on"></span></div>
          </div>
        </div>`;
    });
    html += '</div>';
  });
  if (!role.isSystem) html += `<button class="btn-save-premium" id="roleSaveBtn">Save Permissions</button>`;
  content.innerHTML = html;
  rolesState.saved = JSON.stringify(rolesCurrentPerms());

  document.getElementById('roleSelect').addEventListener('change', (e) => {
    const nextId = e.target.value;
    e.target.value = rolesState.selectedId;
    const go = () => { rolesState.selectedId = nextId; renderRoleScreen().catch(err => toast(err.message, true)); };
    if (rolesDirty()) openConfirm('Discard changes?', 'You have unsaved permission changes.', go, 'Discard', 'Keep editing');
    else go();
  });
  document.getElementById('roleAddBtn').addEventListener('click', () => openRoleModal('add'));
  const rn = document.getElementById('roleRenameBtn');
  if (rn) rn.addEventListener('click', () => openRoleModal('rename'));
  const dl = document.getElementById('roleDeleteBtn');
  if (dl) dl.addEventListener('click', () => deleteSelectedRole());
  const sv = document.getElementById('roleSaveBtn');
  if (sv) sv.addEventListener('click', async () => {
    sv.disabled = true;
    sv.textContent = 'Saving…';
    try {
      const now = rolesCurrentPerms();
      await api.saveRolePermissions(rolesState.selectedId, now);
      rolesState.saved = JSON.stringify(now);
      clearSessionCache(CACHE_KEYS.permissions);
      toast('Permissions saved.');
    } catch (err) {
      toast(err.message || 'Failed to save permissions', true);
    } finally {
      sv.disabled = false;
      sv.textContent = 'Save Permissions';
    }
  });
}

function deleteSelectedRole() {
  const role = rolesState.roles.find(r => r.id === rolesState.selectedId);
  if (!role || role.isSystem) return;
  if (role.memberCount > 0) {
    toast(`${role.memberCount} staff ${role.memberCount === 1 ? 'has' : 'have'} this role. Move them to another role first.`, true);
    return;
  }
  openConfirm('Delete role?', `Delete the role <strong>${escapeHtml(role.name)}</strong>? This cannot be undone.`, async () => {
    try {
      await api.deleteRole(role.id);
      toast('Role deleted.');
      rolesState.selectedId = null;
      showPermissionsDetail();
    } catch (err) {
      toast(err.message || 'Could not delete role.', true);
    }
  }, 'Delete');
}

// ---- Add / Rename role modal ----
let roleModalMode = 'add';
function openRoleModal(mode) {
  roleModalMode = mode;
  const ov = document.getElementById('roleModalOverlay');
  const role = rolesState.roles.find(r => r.id === rolesState.selectedId);
  document.getElementById('roleModalTitle').textContent = mode === 'add' ? 'Add role' : 'Rename role';
  document.getElementById('roleModalName').value = mode === 'rename' && role ? role.name : '';
  const copyWrap = document.getElementById('roleModalCopyWrap');
  copyWrap.classList.toggle('hidden', mode !== 'add');
  document.getElementById('roleModalCopy').innerHTML =
    '<option value="">Nothing (all switches off)</option>' + roleOptionsHtml(null);
  document.getElementById('roleModalConfirm').textContent = mode === 'add' ? 'Create' : 'Save';
  openCentredModal(ov);
  setTimeout(() => document.getElementById('roleModalName').focus(), 250);
}

document.getElementById('roleModalCancel').addEventListener('click', () => closeCentredModal(document.getElementById('roleModalOverlay')));
document.getElementById('roleModalConfirm').addEventListener('click', async () => {
  const name = document.getElementById('roleModalName').value.trim();
  if (!name) { toast('Role name is required.', true); return; }
  const btn = document.getElementById('roleModalConfirm');
  btn.disabled = true;
  try {
    if (roleModalMode === 'add') {
      const copy = document.getElementById('roleModalCopy').value || null;
      const res = await api.createRole(name, copy);
      rolesState.selectedId = res.role.id;
      toast('Role created.');
    } else {
      await api.renameRole(rolesState.selectedId, name);
      toast('Role renamed.');
    }
    closeCentredModal(document.getElementById('roleModalOverlay'));
    clearSessionCache(CACHE_KEYS.staff);
    cachedStaffData = null;
    showPermissionsDetail();
  } catch (err) {
    toast(err.message || 'Could not save role.', true);
  } finally {
    btn.disabled = false;
  }
});

// ---- Staff: role dropdown + login email preview ----
async function loadRolesForStaff() {
  if (!can('settings', 'manage')) return rolesState.roles;
  try {
    const res = await api.listRoles();
    rolesState.roles = res.roles || [];
  } catch (e) { /* keep what we have */ }
  return rolesState.roles;
}

let usernameTimer = null;
let usernameSeq = 0;
function scheduleUsernamePreview() {
  const out = document.getElementById('staffAddUsername');
  const name = document.getElementById('staffAddName').value.trim();
  clearTimeout(usernameTimer);
  if (!name) { out.value = ''; return; }
  const seq = ++usernameSeq;
  usernameTimer = setTimeout(async () => {
    try {
      const res = await api.staffUsernamePreview(name);
      if (seq === usernameSeq) out.value = res.username || '';
    } catch (e) {
      if (seq === usernameSeq) out.value = '';
    }
  }, 300);
}
document.getElementById('staffAddName').addEventListener('input', scheduleUsernamePreview);

async function openStaffAddModal() {
  document.getElementById('staffAddName').value = '';
  document.getElementById('staffAddPin').value = '';
  document.getElementById('staffAddUsername').value = '';
  const sel = document.getElementById('staffAddRole');
  sel.innerHTML = '<option value="">Select a role…</option>' + roleOptionsHtml(null);
  openCentredModal(document.getElementById('staffAddModalOverlay'));
  await loadRolesForStaff();
  sel.innerHTML = '<option value="">Select a role…</option>' + roleOptionsHtml(null);
  setTimeout(() => document.getElementById('staffAddName').focus(), 250);
}

let editingStaffOriginalRoleId = null;
async function openStaffEditModal(id, name, active, roleId) {
  editingStaffId = id;
  editingStaffOriginalRoleId = roleId || '';
  document.getElementById('staffEditName').value = name;
  document.getElementById('staffEditPin').value = '';
  document.getElementById('staffEditActive').checked = active;
  document.getElementById('staffEditDelete').classList.toggle('hidden', !can('staff', 'edit'));
  const sel = document.getElementById('staffEditRole');
  sel.innerHTML = roleOptionsHtml(roleId);
  openCentredModal(document.getElementById('staffEditModalOverlay'));
  await loadRolesForStaff();
  sel.innerHTML = roleOptionsHtml(roleId);
  setTimeout(() => document.getElementById('staffEditName').focus(), 250);
}

document.getElementById('staffAddCancel').addEventListener('click', () => closeCentredModal(document.getElementById('staffAddModalOverlay')));
document.getElementById('staffAddConfirm').addEventListener('click', async () => {
  const name = document.getElementById('staffAddName').value.trim();
  const roleId = document.getElementById('staffAddRole').value;
  const pin = document.getElementById('staffAddPin').value.trim();
  if (!name) { toast('Name is required.', true); return; }
  if (!roleId) { toast('Please choose a role.', true); return; }
  if (!pin || !/^\d{4,6}$/.test(pin)) { toast('PIN must be 4-6 digits.', true); return; }
  const btn = document.getElementById('staffAddConfirm');
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    await api.createStaff(name, pin, roleId);
    clearSessionCache(CACHE_KEYS.staff);
    cachedStaffData = null;
    toast('Staff created.');
    closeCentredModal(document.getElementById('staffAddModalOverlay'));
    showStaffManagementDetail();
  } catch (e) {
    toast(e.message || 'Failed to create staff.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create';
  }
});

document.getElementById('staffEditCancel').addEventListener('click', () => {
  closeCentredModal(document.getElementById('staffEditModalOverlay'));
  editingStaffId = null;
});
document.getElementById('staffEditConfirm').addEventListener('click', async () => {
  if (!editingStaffId) return;
  const name = document.getElementById('staffEditName').value.trim();
  const pin = document.getElementById('staffEditPin').value.trim();
  const isActive = document.getElementById('staffEditActive').checked;
  const roleId = document.getElementById('staffEditRole').value;
  if (!name) { toast('Name is required.', true); return; }
  if (pin && !/^\d{4,6}$/.test(pin)) { toast('PIN must be 4-6 digits.', true); return; }
  const payload = { name, is_active: isActive };
  if (pin) payload.pin = pin;
  const send = async () => {
    const btn = document.getElementById('staffEditConfirm');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      if (roleId && roleId !== editingStaffOriginalRoleId) payload.roleId = roleId;
      await api.updateStaff(editingStaffId, payload);
      clearSessionCache(CACHE_KEYS.staff);
      cachedStaffData = null;
      toast('Staff updated.');
      closeCentredModal(document.getElementById('staffEditModalOverlay'));
      editingStaffId = null;
      showStaffManagementDetail();
    } catch (e) {
      toast(e.message || 'Failed to update staff.', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save';
    }
  };
  if (roleId && roleId !== editingStaffOriginalRoleId) {
    const r = rolesState.roles.find(x => x.id === roleId);
    openConfirm('Change role?', `Change this person's role to <strong>${escapeHtml(r ? r.name : '')}</strong>? Their access changes on their next request.`, send, 'Change role');
  } else {
    send();
  }
});

document.getElementById('staffEditDelete').addEventListener('click', async () => {
  const id = editingStaffId;
  if (!id) return;
  const name = document.getElementById('staffEditName').value.trim() || 'this person';
  let has = false;
  try { has = (await api.staffHistory(id)).hasHistory; } catch (e) { toast(e.message, true); return; }
  const note = has ? '<div class="field-help" style="margin-top:var(--space-2);">They have recorded activity, so they will be archived: they can no longer log in and disappear from this list, but their name stays in history, reports and the Activity Log.</div>' : '';
  openConfirm('Delete staff?', `Delete <strong>${escapeHtml(name)}</strong>? This cannot be undone.${note}`, async () => {
    try {
      await api.deleteStaff(id);
      toast('Staff deleted.');
      clearSessionCache(CACHE_KEYS.staff);
      cachedStaffData = null;
      closeCentredModal(document.getElementById('staffEditModalOverlay'));
      editingStaffId = null;
      showStaffManagementDetail();
    } catch (e) {
      toast(e.message || 'Could not delete staff.', true);
    }
  }, 'Delete');
});

window.showPermissionsDetail = showPermissionsDetail;
window.openStaffAddModal = openStaffAddModal;
window.openStaffEditModal = openStaffEditModal;
