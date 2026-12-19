'use strict';

const { query } = require('../../database');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

// Read-only: the activity log has no edit or delete path.
async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const q = req.query;
    const pageSize = [25, 50].includes(parseInt(q.pageSize, 10)) ? parseInt(q.pageSize, 10) : 25;
    const page = Math.max(1, parseInt(q.page, 10) || 1);

    const where = ['l.restaurant_id = $1'];
    const params = [restaurantId];
    const add = (v) => `$${params.push(v)}`;
    // Day boundaries are applied in UTC; the browser sends plain dates.
    if (isDate(q.dateFrom)) where.push(`l.timestamp >= ${add(q.dateFrom)}::date`);
    if (isDate(q.dateTo)) where.push(`l.timestamp < (${add(q.dateTo)}::date + 1)`);
    if (isUuid(q.userId)) where.push(`l.user_id = ${add(q.userId)}`);
    if (q.action) where.push(`l.action = ${add(String(q.action))}`);
    if (q.search && String(q.search).trim()) {
      const term = String(q.search).trim().replace(/[\\%_]/g, '\\$&');
      where.push(`l.details ILIKE ${add('%' + term + '%')}`);
    }
    const w = where.join(' AND ');

    const total = await query(`SELECT COUNT(*)::int AS n FROM logs l WHERE ${w}`, params);
    const rows = await query(
      `SELECT l.id, l.timestamp, u.name AS "userName", u.role AS "userRole", l.action, l.details, l.meta
       FROM logs l LEFT JOIN users u ON u.id = l.user_id
       WHERE ${w}
       ORDER BY l.timestamp DESC, l.id
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );
    res.json({ ok: true, rows: rows.rows, total: total.rows[0].n, page, pageSize });
  } catch (e) {
    console.error('activity log error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function actions(req, res) {
  try {
    const r = await query(
      `SELECT DISTINCT action FROM logs WHERE restaurant_id = $1 AND action IS NOT NULL ORDER BY action`,
      [req.auth.restaurantId]
    );
    res.json({ ok: true, actions: r.rows.map(x => x.action) });
  } catch (e) {
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

module.exports = { list, actions };
