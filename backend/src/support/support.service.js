'use strict';
const { query } = require('../../database');

const fail = (code, error) => { throw { code, error }; };
const TYPES = ['feedback', 'problem', 'question', 'account', 'billing', 'export'];
const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed'];
const DEPARTMENTS = ['technical', 'finance', 'general'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const MAX_BODY = 4000;
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

// Plain text only: control characters removed, trimmed, length-capped. The UI renders it with textContent / escaping.
function cleanBody(b) {
  const t = String(b == null ? '' : b).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!t) fail('VALIDATION_ERROR', 'Write a message first.');
  if (t.length > MAX_BODY) fail('VALIDATION_ERROR', `Messages can be up to ${MAX_BODY} characters.`);
  return t;
}
const subjectOf = (t) => t.replace(/\s+/g, ' ').slice(0, 80);
function cleanContext(c) {
  if (!c || typeof c !== 'object') return null;
  const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  return { page: s(c.page, 60), device: s(c.device, 160), viewport: s(c.viewport, 20) };
}

// ------------------------------ restaurant side (always scoped by restaurant_id) ------------------------------
const rShape = (r) => ({
  id: r.id, type: r.type, subject: r.subject, status: r.status, createdAt: r.created_at, lastMessageAt: r.last_message_at,
  unread: !!(r.last_admin_message_at && (!r.restaurant_last_read_at || r.last_admin_message_at > r.restaurant_last_read_at))
});

async function listForRestaurant(rid) {
  const r = await query(`SELECT * FROM support_tickets WHERE restaurant_id = $1 ORDER BY last_message_at DESC LIMIT 100`, [rid]);
  return r.rows.map(rShape);
}
async function unreadForRestaurant(rid) {
  const r = await query(
    `SELECT COUNT(*)::int AS n FROM support_tickets WHERE restaurant_id = $1 AND last_admin_message_at IS NOT NULL
       AND (restaurant_last_read_at IS NULL OR last_admin_message_at > restaurant_last_read_at)`, [rid]);
  return r.rows[0].n;
}
async function createTicket(rid, userId, b) {
  const type = TYPES.includes(b.type) ? b.type : 'question';
  const body = cleanBody(b.text);
  const t = await query(
    `INSERT INTO support_tickets (restaurant_id, created_by, type, subject, context, last_restaurant_message_at, restaurant_last_read_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW()) RETURNING *`,
    [rid, userId, type, subjectOf(body), JSON.stringify(cleanContext(b.context))]);
  const m = await query(`INSERT INTO support_messages (ticket_id, sender_kind, sender_user_id, body) VALUES ($1,'restaurant',$2,$3) RETURNING id`, [t.rows[0].id, userId, body]);
  return { ticket: rShape(t.rows[0]), messageId: m.rows[0].id };
}
async function ownTicket(rid, id) {
  if (!isUuid(id)) return null;
  const r = await query(`SELECT * FROM support_tickets WHERE id = $1 AND restaurant_id = $2`, [id, rid]);
  return r.rows[0] || null;
}
async function threadForRestaurant(rid, id) {
  const t = await ownTicket(rid, id);
  if (!t) fail('NOT_FOUND', 'Conversation not found.');
  await query(`UPDATE support_tickets SET restaurant_last_read_at = NOW() WHERE id = $1`, [t.id]);
  const m = await query(`SELECT id, sender_kind, body, created_at FROM support_messages WHERE ticket_id = $1 AND sender_kind IN ('restaurant','admin') ORDER BY created_at, id`, [t.id]);
  return { ticket: { ...rShape(t), unread: false }, messages: m.rows.map(x => ({ id: x.id, from: x.sender_kind, body: x.body, at: x.created_at })) };
}
async function restaurantReply(rid, userId, id, text) {
  const t = await ownTicket(rid, id);
  if (!t) fail('NOT_FOUND', 'Conversation not found.');
  if (t.status === 'closed') fail('CLOSED', 'This conversation is closed. Start a new one.');
  const body = cleanBody(text);
  const m = await query(`INSERT INTO support_messages (ticket_id, sender_kind, sender_user_id, body) VALUES ($1,'restaurant',$2,$3) RETURNING id, created_at`, [t.id, userId, body]);
  await query(
    `UPDATE support_tickets SET last_message_at = NOW(), last_restaurant_message_at = NOW(), restaurant_last_read_at = NOW(),
            status = CASE WHEN status IN ('resolved','waiting') THEN 'open' ELSE status END WHERE id = $1`, [t.id]);
  return { ticketId: t.id, messageId: m.rows[0].id };
}

// ------------------------------ platform side ------------------------------
const aShape = (r) => ({
  id: r.id, restaurantId: r.restaurant_id, restaurant: r.restaurant_name, type: r.type, subject: r.subject, status: r.status,
  department: r.department, priority: r.priority, assignedAdminId: r.assigned_admin_id, assignedTo: r.assigned_username || null,
  createdAt: r.created_at, lastMessageAt: r.last_message_at, context: r.context,
  unread: !!(r.last_restaurant_message_at && (!r.admin_last_read_at || r.last_restaurant_message_at > r.admin_last_read_at))
});
const A_SQL = `SELECT t.*, r.name AS restaurant_name, a.username AS assigned_username FROM support_tickets t
               JOIN restaurants r ON r.id = t.restaurant_id AND r.status NOT IN ('pending','declined') LEFT JOIN platform_admins a ON a.id = t.assigned_admin_id`;

async function listForAdmin(q = {}) {
  const where = []; const params = [];
  if (STATUSES.includes(q.status)) where.push(`t.status = $${params.push(q.status)}`);
  else if (q.status === 'active') where.push(`t.status IN ('open','in_progress','waiting')`);
  if (DEPARTMENTS.includes(q.department)) where.push(`t.department = $${params.push(q.department)}`);
  if (isUuid(q.restaurantId)) where.push(`t.restaurant_id = $${params.push(q.restaurantId)}`);
  if (q.search) {
    const p = '%' + String(q.search).replace(/[\\%_]/g, '\\$&') + '%';
    where.push(`(t.subject ILIKE $${params.push(p)} OR EXISTS (SELECT 1 FROM support_messages m WHERE m.ticket_id = t.id AND m.body ILIKE $${params.length}))`);
  }
  const r = await query(`${A_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.last_message_at DESC LIMIT 200`, params);
  return r.rows.map(aShape);
}
async function unreadForAdmin() {
  const r = await query(
    `SELECT COUNT(*)::int AS n FROM support_tickets WHERE status <> 'closed' AND last_restaurant_message_at IS NOT NULL
       AND (admin_last_read_at IS NULL OR last_restaurant_message_at > admin_last_read_at)`);
  return r.rows[0].n;
}
async function threadForAdmin(id) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Conversation not found.');
  const r = await query(`${A_SQL} WHERE t.id = $1`, [id]);
  if (!r.rows[0]) fail('NOT_FOUND', 'Conversation not found.');
  await query(`UPDATE support_tickets SET admin_last_read_at = NOW() WHERE id = $1`, [id]);
  const m = await query(`SELECT id, sender_kind, body, created_at FROM support_messages WHERE ticket_id = $1 ORDER BY created_at, id`, [id]);
  return { ticket: { ...aShape(r.rows[0]), unread: false }, messages: m.rows.map(x => ({ id: x.id, from: x.sender_kind, body: x.body, at: x.created_at })), restaurantId: r.rows[0].restaurant_id };
}
async function adminReply(adminId, id, text, kind) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Conversation not found.');
  const t = (await query(`SELECT * FROM support_tickets WHERE id = $1`, [id])).rows[0];
  if (!t) fail('NOT_FOUND', 'Conversation not found.');
  const body = cleanBody(text);
  const internal = kind === 'internal_note';
  const m = await query(`INSERT INTO support_messages (ticket_id, sender_kind, sender_admin_id, body) VALUES ($1,$2,$3,$4) RETURNING id`, [id, internal ? 'internal_note' : 'admin', adminId, body]);
  if (!internal) {
    await query(
      `UPDATE support_tickets SET last_message_at = NOW(), last_admin_message_at = NOW(), admin_last_read_at = NOW(),
              status = CASE WHEN status IN ('open','in_progress') THEN 'waiting' ELSE status END WHERE id = $1`, [id]);
  }
  return { ticketId: id, restaurantId: t.restaurant_id, messageId: m.rows[0].id, internal };
}
async function updateTicket(id, b) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Conversation not found.');
  const sets = []; const params = [id]; const changes = {};
  const add = (col, v, key) => { sets.push(`${col} = $${params.push(v)}`); changes[key] = v; };
  if (b.status !== undefined) { if (!STATUSES.includes(b.status)) fail('VALIDATION_ERROR', 'Unknown status.'); add('status', b.status, 'status'); }
  if (b.department !== undefined) { if (!DEPARTMENTS.includes(b.department)) fail('VALIDATION_ERROR', 'Unknown department.'); add('department', b.department, 'department'); }
  if (b.priority !== undefined) { if (!PRIORITIES.includes(b.priority)) fail('VALIDATION_ERROR', 'Unknown priority.'); add('priority', b.priority, 'priority'); }
  if (b.assignedAdminId !== undefined) {
    if (b.assignedAdminId) {
      if (!isUuid(b.assignedAdminId)) fail('VALIDATION_ERROR', 'Unknown admin.');
      const a = await query(`SELECT 1 FROM platform_admins WHERE id = $1 AND disabled = FALSE`, [b.assignedAdminId]);
      if (!a.rows.length) fail('VALIDATION_ERROR', 'Unknown admin.');
    }
    add('assigned_admin_id', b.assignedAdminId || null, 'assignedAdminId');
  }
  if (!sets.length) return { changes };
  const r = await query(`UPDATE support_tickets SET ${sets.join(', ')} WHERE id = $1 RETURNING restaurant_id`, params);
  if (!r.rows[0]) fail('NOT_FOUND', 'Conversation not found.');
  return { changes, restaurantId: r.rows[0].restaurant_id };
}
async function adminsList() {
  const r = await query(`SELECT id, username FROM platform_admins WHERE disabled = FALSE AND role IN ('super_admin','support') ORDER BY lower(username)`);
  return r.rows;
}

// ------------------------------ announcements ------------------------------
const nShape = (r) => ({ id: r.id, message: r.message, level: r.level, startsAt: r.starts_at, endsAt: r.ends_at, active: r.active });
async function activeAnnouncement() {
  const r = await query(
    `SELECT * FROM platform_announcements WHERE active = TRUE AND starts_at <= NOW() AND (ends_at IS NULL OR ends_at > NOW())
     ORDER BY created_at DESC LIMIT 1`);
  return r.rows[0] ? { id: r.rows[0].id, message: r.rows[0].message, level: r.rows[0].level } : null;
}
async function listAnnouncements() {
  const r = await query(`SELECT * FROM platform_announcements ORDER BY created_at DESC LIMIT 100`);
  return r.rows.map(nShape);
}
function annFields(b, partial) {
  const out = {};
  if (b.message !== undefined || !partial) {
    const m = String(b.message || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    if (!m) fail('VALIDATION_ERROR', 'Write the announcement text.');
    if (m.length > 300) fail('VALIDATION_ERROR', 'Announcements can be up to 300 characters.');
    out.message = m;
  }
  if (b.level !== undefined || !partial) { if (!['info', 'warning'].includes(b.level || 'info')) fail('VALIDATION_ERROR', 'Level is info or warning.'); out.level = b.level || 'info'; }
  const ts = (v) => { if (v === null || v === '') return null; const d = new Date(v); if (isNaN(d)) fail('VALIDATION_ERROR', 'That date is not valid.'); return d.toISOString(); };
  if (b.startsAt !== undefined) out.starts_at = ts(b.startsAt) || new Date().toISOString();
  if (b.endsAt !== undefined) out.ends_at = ts(b.endsAt);
  if (b.active !== undefined) out.active = !!b.active;
  return out;
}
async function createAnnouncement(adminId, b) {
  const f = annFields(b, false);
  const r = await query(`INSERT INTO platform_announcements (message, level, starts_at, ends_at, active, created_by) VALUES ($1,$2,COALESCE($3, NOW()),$4,COALESCE($5, TRUE),$6) RETURNING *`,
    [f.message, f.level, f.starts_at || null, f.ends_at || null, f.active, adminId]);
  return nShape(r.rows[0]);
}
async function updateAnnouncement(id, b) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Announcement not found.');
  const f = annFields(b, true);
  const sets = []; const params = [id];
  for (const [k, v] of Object.entries(f)) sets.push(`${k} = $${params.push(v)}`);
  if (!sets.length) fail('VALIDATION_ERROR', 'Nothing to change.');
  const r = await query(`UPDATE platform_announcements SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
  if (!r.rows[0]) fail('NOT_FOUND', 'Announcement not found.');
  return nShape(r.rows[0]);
}
async function deleteAnnouncement(id) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Announcement not found.');
  await query(`DELETE FROM platform_announcements WHERE id = $1`, [id]);
}

module.exports = {
  listForRestaurant, unreadForRestaurant, createTicket, threadForRestaurant, restaurantReply, ownTicket,
  listForAdmin, unreadForAdmin, threadForAdmin, adminReply, updateTicket, adminsList,
  activeAnnouncement, listAnnouncements, createAnnouncement, updateAnnouncement, deleteAnnouncement,
  MAX_BODY, TYPES, STATUSES, DEPARTMENTS, PRIORITIES
};
