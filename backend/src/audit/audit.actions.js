'use strict';

const { query } = require('../../database');
const { parsePeriod, periodTsSql } = require('../period');
const rt = require('../restaurantTime');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

// Read-only: the activity log has no edit or delete path.
async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const tz = await rt.getTimezone(restaurantId);
    const q = req.query;
    const pageSize = [25, 50, 100].includes(parseInt(q.pageSize, 10)) ? parseInt(q.pageSize, 10) : 25;
    const page = Math.max(1, parseInt(q.page, 10) || 1);

    const where = ['l.restaurant_id = $1'];
    const params = [restaurantId];
    const add = (v) => `$${params.push(v)}`;
    if (isUuid(q.userId)) where.push(`l.user_id = ${add(q.userId)}`);
    if (q.action) where.push(`l.action = ${add(String(q.action))}`);
    if (q.search && String(q.search).trim()) {
      const term = String(q.search).trim().replace(/[\\%_]/g, '\\$&');
      where.push(`l.details ILIKE ${add('%' + term + '%')}`);
    }
    // Period (calendar days in the restaurant's timezone). A search text ignores the period (all time).
    // (an explicit month, sent when a month row is opened, still scopes the search to that month)
    const searching = !!(q.search && String(q.search).trim()) && !/^\d{4}-\d{2}$/.test(String(q.month || ''));
    const period = parsePeriod(q, searching, tz);
    const w = where.join(' AND ') + periodTsSql('l.timestamp', period, params, tz);

    if (q.summary === 'months') {
      const m = await query(
        `SELECT to_char(l.timestamp AT TIME ZONE ${rt.sqlTz(tz)}, 'YYYY-MM') AS month, COUNT(*)::int AS actions
         FROM logs l WHERE ${w} GROUP BY 1 ORDER BY 1 DESC`, params);
      return res.json({ ok: true, months: m.rows });
    }

    const total = await query(`SELECT COUNT(*)::int AS n FROM logs l WHERE ${w}`, params);
    const rows = await query(
      `SELECT l.id, l.timestamp, to_char(l.timestamp AT TIME ZONE ${rt.sqlTz(tz)}, 'YYYY-MM-DD') AS day, u.name AS "userName", u.role AS "userRole", l.action, l.details, l.meta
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
