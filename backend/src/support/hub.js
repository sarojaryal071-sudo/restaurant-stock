'use strict';
// Live layer (socket.io). PUSH ONLY: events carry ids, never message text; clients fetch content over HTTP, where the
// normal permission checks apply. A socket is authenticated ONCE at connect with the existing session token; nothing
// afterwards queries the database except an explicit room join (one ownership check).
//
// Rooms:  admins                 every connected platform admin (new/updated tickets, internal notes)
//         restaurant:<id>        every connected user of one restaurant (support online/offline, unread nudges)
//         ticket:<id>            the ticket's public thread: the owning restaurant's sockets + admins that opened it
const crypto = require('crypto');
const { query } = require('../../database');
const { enabled } = require('../platform/enabled');
const { limited } = require('../platform/rateLimit');

let io = null;
const byToken = new Map();            // sha(token) -> Set<socket>
const adminSockets = new Set();
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

function idleMs() { return require('../../auth').sessionIdleMinutes * 60 * 1000; }
function arm(socket) {
  clearTimeout(socket.data.idleTimer);
  socket.data.idleTimer = setTimeout(() => socket.disconnect(true), idleMs());
  socket.data.idleTimer.unref && socket.data.idleTimer.unref();
}

// The token comes from the handshake's Authorization header only (never the `auth` payload, which carries just the kind).
async function identify(auth, headers) {
  const token = require('../../auth').bearerOf(headers);
  auth = auth || {};
  if (!token || token.length > 200) return null;
  if (auth.kind === 'platform') {
    const r = await query(
      `SELECT a.id, a.username, a.role, s.last_activity_at, s.expires_at FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id
       WHERE s.token_hash = $1 AND a.disabled = FALSE`, [sha(token)]);
    const row = r.rows[0];
    if (!row || new Date(row.expires_at) < new Date()) return null;
    if (!require('../platform/permissions').can(row.role, 'messages.use')) return null;   // live messages only for roles that may use them
    if (Date.now() - new Date(row.last_activity_at).getTime() > idleMs()) return null;
    return { kind: 'platform', adminId: row.id, token };
  }
  const { validateSession } = require('../../auth');
  const s = await validateSession(token, true);
  if (!s) return null;
  // validateSession already returned the user's and the restaurant's live state in its single query.
  const row = s.userRestaurantId ? { is_active: s.isActive, is_owner: s.isOwner, restaurant_id: s.userRestaurantId, status: s.status } : null;
  if (!row || !row.is_active || !row.status || row.status === 'suspended' || row.status === 'pending' || row.status === 'declined' || row.restaurant_id !== s.restaurantId) return null;
  // Any active member may connect (team chat). Platform support rooms are for the owner only, decided by users.is_owner.
  return { kind: 'restaurant', userId: s.userId, restaurantId: s.restaurantId, isOwner: row.is_owner === true, token };
}

function adminOnline() { return adminSockets.size > 0; }
function announcePresence() {
  if (!io) return;
  io.to([...restaurantRooms()]).emit('support:presence', { online: adminOnline() });
}
function restaurantRooms() {
  const out = new Set();
  for (const r of io.sockets.adapter.rooms.keys()) if (r.startsWith('restaurant:')) out.add(r);
  return out;
}

function attach(httpServer, opts = {}) {
  if (!enabled() || io) return io;
  const { Server } = require('socket.io');
  io = new Server(httpServer, { path: '/socket.io', serveClient: true, maxHttpBufferSize: 2048, cors: opts.cors || { origin: true } });
  io.use(async (socket, next) => {
    try {
      if (limited('sock-conn:' + String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address).split(',').pop().trim(), 60, 60 * 1000)) return next(new Error('unauthorized'));
      const who = await identify(socket.handshake.auth, socket.handshake.headers);
      if (!who) return next(new Error('unauthorized'));
      socket.data.who = who;
      next();
    } catch (e) { next(new Error('unauthorized')); }
  });
  io.on('connection', (socket) => {
    const who = socket.data.who;
    const key = sha(who.token);
    if (!byToken.has(key)) byToken.set(key, new Set());
    byToken.get(key).add(socket);
    arm(socket);
    if (who.kind === 'platform') {
      socket.join('admins'); adminSockets.add(socket); announcePresence();
    } else {
      socket.join('team:' + who.restaurantId);   // the restaurant's own team chat room: validated active member of THIS restaurant only
      if (who.isOwner) {                         // platform support is owner-only
        socket.join('restaurant:' + who.restaurantId);
        socket.emit('support:presence', { online: adminOnline() });
      }
    }
    // The only client-to-server event: open a ticket's live thread. One ownership query per join, rate limited.
    socket.on('ticket:join', async (id, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (!isUuid(id) || limited('sock-join:' + key, 30, 60 * 1000)) return reply({ ok: false });
        const r = await query(`SELECT restaurant_id FROM support_tickets WHERE id = $1`, [id]);
        const t = r.rows[0];
        if (!t || (who.kind === 'restaurant' && (!who.isOwner || t.restaurant_id !== who.restaurantId))) return reply({ ok: false });
        socket.join('ticket:' + id);
        reply({ ok: true });
      } catch (e) { reply({ ok: false }); }
    });
    socket.on('ticket:leave', (id) => { if (isUuid(id)) socket.leave('ticket:' + id); });
    socket.on('disconnect', () => {
      clearTimeout(socket.data.idleTimer);
      const set = byToken.get(key); if (set) { set.delete(socket); if (!set.size) byToken.delete(key); }
      if (adminSockets.delete(socket)) announcePresence();
    });
  });
  return io;
}

// ---- server-side pushes (all ids only) ----
function ticketChanged(ticketId, restaurantId, extra = {}) {
  if (!io) return;
  io.to('admins').emit('ticket:changed', { ticketId, restaurantId, ...extra });
}
function publicMessage(ticketId, restaurantId, from) {
  if (!io) return;
  io.to('ticket:' + ticketId).emit('ticket:message', { ticketId });
  io.to('restaurant:' + restaurantId).emit('support:unread', { ticketId });
  ticketChanged(ticketId, restaurantId, { from });
}
// Team chat pushes (ids only). Only sockets that joined team:<id> after a validated restaurant session receive them; platform sockets never join.
function teamEvent(restaurantId, name, payload) { if (io) io.to('team:' + restaurantId).emit(name, payload); }
function internalNote(ticketId, restaurantId) { ticketChanged(ticketId, restaurantId, { from: 'internal_note' }); }
// An HTTP request from this token counts as activity, so its sockets live as long as the session does.
function bump(token) { const set = byToken.get(sha(token)); if (set) set.forEach(arm); }
function disconnectToken(token) { const set = byToken.get(sha(token)); if (set) [...set].forEach(s => s.disconnect(true)); }
function disconnectAdmin(adminId) { if (io) for (const s of io.sockets.sockets.values()) if (s.data.who && s.data.who.adminId === adminId) s.disconnect(true); }
function disconnectRestaurant(restaurantId) { if (io) io.in('restaurant:' + restaurantId).disconnectSockets(true); }
function close() { if (io) { io.close(); io = null; byToken.clear(); adminSockets.clear(); } }

module.exports = { attach, teamEvent, ticketChanged, publicMessage, internalNote, bump, disconnectToken, disconnectAdmin, disconnectRestaurant, adminOnline, close, _rooms: () => io && io.sockets.adapter.rooms };
