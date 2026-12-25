'use strict';
// Team chat: one implicit group per restaurant. Members are computed from users (active, not deleted), so new staff appear
// and deactivated staff vanish without any membership table. Everything is scoped by the restaurant id of the SESSION.
// These tables are never read by any platform code path.
const { query } = require('../../database');

const MAX_LEN = 2000, PAGE = 50;
const bad = (error) => ({ code: 'VALIDATION_ERROR', error });

// Remove control characters (keep newline and tab), normalise line breaks, trim. NUL and friends can never be stored.
function cleanBody(raw) {
  if (typeof raw !== 'string') throw bad('Write a message first.');
  const s = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  if (!s) throw bad('Write a message first.');
  if (s.length > MAX_LEN) throw bad('Messages can be at most ' + MAX_LEN + ' characters.');
  return s;
}

const shape = (r, me) => ({
  id: r.id, userId: r.user_id, userName: r.user_name || 'Former member',
  body: r.deleted_at ? null : r.body, deleted: !!r.deleted_at, createdAt: r.created_at, mine: r.user_id === me
});
const FROM = `FROM team_messages m LEFT JOIN users u ON u.id = m.user_id`;
const COLS = `m.id, m.user_id, m.body, m.created_at, m.deleted_at, u.name AS user_name`;

async function members(rid) {
  const r = await query(`SELECT COUNT(*)::int AS n FROM users WHERE restaurant_id = $1 AND is_active = TRUE AND is_deleted = FALSE`, [rid]);
  return r.rows[0].n;
}

// The people who can read the Team chat: active members of THIS restaurant. Display name, role label and flags only
// (never username, PIN, hash, email or last login). Owner first, then managers, then everyone else A-Z.
async function memberList(rid, me) {
  const r = await query(`SELECT u.id, u.name, u.is_owner, u.role, ro.name AS role_name
    FROM users u LEFT JOIN roles ro ON ro.id = u.role_id
    WHERE u.restaurant_id = $1 AND u.is_active = TRUE AND u.is_deleted = FALSE
    ORDER BY u.is_owner DESC, (u.role = 'manager') DESC, LOWER(u.name) ASC, u.id ASC`, [rid]);
  return r.rows.map((x) => ({
    id: x.id, name: x.name || 'Member',
    roleName: x.role_name || (x.role === 'manager' ? 'Manager' : 'Staff'),
    isOwner: x.is_owner === true, isMe: x.id === me
  }));
}

async function list(rid, me, beforeId) {
  let params = [rid, PAGE + 1], cond = '';
  if (beforeId !== undefined && beforeId !== null && beforeId !== '') {
    const ref = await query(`SELECT created_at FROM team_messages WHERE id = $1 AND restaurant_id = $2`, [beforeId, rid]);
    if (!ref.rows[0]) throw bad('Unknown message.');
    params.push(ref.rows[0].created_at, beforeId);
    cond = `AND (m.created_at, m.id) < ($3, $4)`;
  }
  const r = await query(`SELECT ${COLS} ${FROM} WHERE m.restaurant_id = $1 ${cond} ORDER BY m.created_at DESC, m.id DESC LIMIT $2`, params);
  const hasMore = r.rows.length > PAGE;
  const rows = r.rows.slice(0, PAGE).reverse();
  return { messages: rows.map((x) => shape(x, me)), hasMore, members: await members(rid) };
}

async function post(rid, me, rawBody) {
  const body = cleanBody(rawBody);
  const ins = await query(`INSERT INTO team_messages (restaurant_id, user_id, body) VALUES ($1,$2,$3) RETURNING id`, [rid, me, body]);
  // Writing marks the thread read for the author.
  await markRead(rid, me);
  const r = await query(`SELECT ${COLS} ${FROM} WHERE m.id = $1`, [ins.rows[0].id]);
  return shape(r.rows[0], me);
}

// The author deletes their own message; the owner deletes any message of THEIR restaurant. Soft delete: the text is blanked.
async function remove(rid, me, isOwner, id) {
  const r = await query(`SELECT id, user_id, deleted_at FROM team_messages WHERE id = $1 AND restaurant_id = $2`, [id, rid]);
  const m = r.rows[0];
  if (!m) throw { code: 'NOT_FOUND', error: 'Message not found.' };
  if (m.user_id !== me && !isOwner) throw { code: 'FORBIDDEN', error: 'You can only remove your own messages.' };
  if (!m.deleted_at) await query(`UPDATE team_messages SET deleted_at = NOW(), deleted_by = $1, body = '' WHERE id = $2 AND restaurant_id = $3`, [me, id, rid]);
  return { id, authorId: m.user_id };
}

async function markRead(rid, me) {
  await query(`INSERT INTO team_reads (user_id, restaurant_id, last_read_at) VALUES ($1,$2,NOW())
               ON CONFLICT (user_id, restaurant_id) DO UPDATE SET last_read_at = NOW()`, [me, rid]);
}

// Unread = other people's visible messages newer than my last read (a new member starts from the day they joined).
async function unread(rid, me) {
  const r = await query(`
    SELECT COUNT(*)::int AS n FROM team_messages m
    WHERE m.restaurant_id = $1 AND m.user_id <> $2 AND m.deleted_at IS NULL
      AND m.created_at > COALESCE((SELECT last_read_at FROM team_reads WHERE user_id = $2 AND restaurant_id = $1),
                                  (SELECT created_at FROM users WHERE id = $2))`, [rid, me]);
  return r.rows[0].n;
}

async function summary(rid, me) {
  const [n, mem, last] = await Promise.all([
    unread(rid, me), members(rid),
    query(`SELECT ${COLS} ${FROM} WHERE m.restaurant_id = $1 ORDER BY m.created_at DESC, m.id DESC LIMIT 1`, [rid])
  ]);
  const l = last.rows[0];
  return { unread: n, members: mem, last: l ? { preview: l.deleted_at ? 'Message removed' : String(l.body).replace(/\s+/g, ' ').slice(0, 90), userName: l.user_name || 'Former member', at: l.created_at } : null };
}

module.exports = { memberList, list, post, remove, markRead, unread, summary, members, cleanBody, MAX_LEN, PAGE };
