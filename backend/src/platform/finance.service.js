'use strict';
// Platform finance: the platform OWNER's own billing (monthly fees, invoices, costs). Never restaurant sales data.
// Money is integer cents. Currency is the one constant in finance.constants.js. "Today" and all months are UTC.
const { query, transaction } = require('../../database');
const { CURRENCY } = require('./finance.constants');

const CATEGORIES = ['hosting', 'database', 'domain', 'tools', 'other'];
const RECURRING = ['none', 'monthly', 'quarterly', 'yearly'];
const PERIOD_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };   // months between charges
const BASES = ['spread', 'cash'];
const TODAY = `(NOW() AT TIME ZONE 'UTC')::date`;
const MAX_CENTS = 100000000;                    // 1,000,000.00: a sanity cap, not a business rule
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (code, error) => { const e = new Error(error); e.code = code; e.error = error; throw e; };
const N = (v) => Number(v || 0);

const utcMonth = (d = new Date()) => d.toISOString().slice(0, 7);
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
function period(v, dflt) {
  const p = v == null || v === '' ? dflt : String(v);
  if (!PERIOD_RE.test(p) || +p.slice(0, 4) < 2000 || +p.slice(0, 4) > 2100) fail('BAD_PERIOD', 'Use a month like 2026-03.');
  return p;
}
function day(v, what, { required = true } = {}) {
  if (v == null || v === '') { if (required) fail('BAD_DATE', what + ' is required.'); return null; }
  const s = String(v);
  const d = new Date(s + 'T00:00:00Z');
  if (!DATE_RE.test(s) || isNaN(d) || d.toISOString().slice(0, 10) !== s) fail('BAD_DATE', what + ' must be a date like 2026-03-31.');
  return s;
}
function cents(v, { min = 0, what = 'The amount' } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > MAX_CENTS) fail('BAD_AMOUNT', what + ' must be a whole number of cents' + (min > 0 ? ' above zero.' : '.'));
  return n;
}
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/*
 * What an expense costs in one calendar month m (m = first day of that month), as a SQL expression over alias e.
 * A recurring expense starts in the month of spent_on, repeats every N months (monthly 1, quarterly 3, yearly 12) and runs through
 * the month that contains end_on (inclusive); with no end_on it never stops. No rows are generated.
 *   k = whole months between the start month and m (k < 0 = not started yet).
 *   one-off         : amount in its own month, both bases.
 *   basis 'cash'    : the FULL amount in each charge month (k mod N = 0), 0 in the months between.
 *   basis 'spread'  : amount / N in EVERY active month. A cycle of A cents over N months must add up to exactly A, so the month at
 *                     cycle index i = k mod N (0..N-1) gets floor(A/N) plus 1 cent for the first (A mod N) indexes of the cycle.
 *                     e.g. 10000 over 12 months: floor 833, remainder 4, so the first 4 months get 834 and the other 8 get 833 (4x834 + 8x833 = 10000);
 *                     100 over 3 months: 34, 33, 33.
 * Monthly (N = 1) is identical under both bases, so rows that existed before the wider schedules behave exactly as before.
 */
const PERIOD_SQL = `(CASE e.recurring WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END)`;
const monthIdx = (d) => `(EXTRACT(YEAR FROM ${d})::int * 12 + EXTRACT(MONTH FROM ${d})::int)`;
const expAmount = (m, basis) => {
  const k = `(${monthIdx(m)} - ${monthIdx('e.spent_on')})`;
  const live = `(${k} >= 0 AND (e.end_on IS NULL OR ${monthIdx('e.end_on')} >= ${monthIdx(m)}))`;
  const recurring = basis === 'cash'
    ? `CASE WHEN ${live} AND ${k} % ${PERIOD_SQL} = 0 THEN e.amount_cents ELSE 0 END`
    : `CASE WHEN ${live} THEN e.amount_cents / ${PERIOD_SQL} + (CASE WHEN ${k} % ${PERIOD_SQL} < e.amount_cents % ${PERIOD_SQL} THEN 1 ELSE 0 END) ELSE 0 END`;
  return `(CASE WHEN e.recurring = 'none' THEN (CASE WHEN ${monthIdx('e.spent_on')} = ${monthIdx(m)} THEN e.amount_cents ELSE 0 END) ELSE ${recurring} END)`;
};
// rows that are "in play" in month m (a one-off in that month, or a recurring one whose schedule covers it)
const EXP_ACTIVE = (m) => `(CASE WHEN e.recurring = 'none' THEN ${monthIdx('e.spent_on')} = ${monthIdx(m)}
   ELSE ${monthIdx('e.spent_on')} <= ${monthIdx(m)} AND (e.end_on IS NULL OR ${monthIdx('e.end_on')} >= ${monthIdx(m)}) END)`;
function basisOf(v) {
  const b = v == null || v === '' ? 'spread' : String(v);
  if (!BASES.includes(b)) fail('BAD_BASIS', 'Costs basis must be spread or cash.');
  return b;
}

async function costsForMonth(ym, basis) {
  const r = await query(`SELECT COALESCE(SUM(${expAmount('$1::date', basis)}),0)::bigint AS c FROM platform_expenses e`, [ym + '-01']);
  return N(r.rows[0].c);
}

// Split `total` cents across n shares so that the parts sum EXACTLY (the first `total % n` shares get one extra cent).
function splitEqually(total, n) {
  if (!n) return [];
  const base = Math.floor(total / n), rem = total % n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

async function summary(monthParam, basisParam) {
  const ym = period(monthParam, utcMonth());
  const basis = basisOf(basisParam);
  const [mrr, inv, costs, any] = await Promise.all([
    query(`SELECT COALESCE(SUM(monthly_fee_cents),0)::bigint AS mrr, COUNT(*)::int AS n FROM restaurants
           WHERE status = 'active' AND monthly_fee_cents > 0 AND (billing_start_date IS NULL OR billing_start_date <= ${TODAY})`),
    query(`SELECT
        COALESCE(SUM(amount_cents) FILTER (WHERE status <> 'void' AND period = $1),0)::bigint AS billed,
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'paid' AND paid_on >= $2::date AND paid_on < ($2::date + interval '1 month')),0)::bigint AS collected,
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'issued'),0)::bigint AS outstanding,
        COUNT(*) FILTER (WHERE status = 'issued')::int AS outstanding_n,
        COALESCE(SUM(amount_cents) FILTER (WHERE status = 'issued' AND due_on < ${TODAY}),0)::bigint AS overdue,
        COUNT(*) FILTER (WHERE status = 'issued' AND due_on < ${TODAY})::int AS overdue_n
      FROM platform_invoices`, [ym, ym + '-01']),
    costsForMonth(ym, basis),
    query(`SELECT EXISTS (SELECT 1 FROM restaurants WHERE monthly_fee_cents IS NOT NULL AND status NOT IN ('pending','declined')) AS fees, EXISTS (SELECT 1 FROM platform_invoices) AS invoices, EXISTS (SELECT 1 FROM platform_expenses) AS expenses`)
  ]);
  const i = inv.rows[0];
  return {
    currency: CURRENCY, month: ym, basis,
    mrrCents: N(mrr.rows[0].mrr), payingRestaurants: mrr.rows[0].n,
    billedCents: N(i.billed), collectedCents: N(i.collected),
    outstandingCents: N(i.outstanding), outstandingCount: i.outstanding_n,
    overdueCents: N(i.overdue), overdueCount: i.overdue_n,
    costsCents: costs, marginCents: N(i.collected) - costs,
    has: { fees: any.rows[0].fees, invoices: any.rows[0].invoices, expenses: any.rows[0].expenses }
  };
}

async function trend(monthsParam, endParam, basisParam) {
  const basis = basisOf(basisParam);
  const months = Math.min(Math.max(parseInt(monthsParam, 10) || 12, 1), 24);
  const end = period(endParam, utcMonth());
  const labels = Array.from({ length: months }, (_, k) => addMonths(end, k - months + 1));
  const first = labels[0] + '-01';
  const [billed, collected, costs, mrr] = await Promise.all([
    query(`SELECT period AS ym, SUM(amount_cents)::bigint AS c FROM platform_invoices WHERE status <> 'void' AND period >= $1 AND period <= $2 GROUP BY period`, [labels[0], end]),
    query(`SELECT to_char(paid_on,'YYYY-MM') AS ym, SUM(amount_cents)::bigint AS c FROM platform_invoices WHERE status = 'paid' AND paid_on >= $1::date AND paid_on < ($2::date + interval '1 month') GROUP BY 1`, [first, end + '-01']),
    query(`SELECT to_char(m,'YYYY-MM') AS ym, COALESCE(SUM(${expAmount('m', basis)}),0)::bigint AS c
           FROM generate_series($1::date, $2::date, interval '1 month') m
           CROSS JOIN platform_expenses e GROUP BY m ORDER BY m`, [first, end + '-01']),
    query(`SELECT to_char(m,'YYYY-MM') AS ym, COALESCE(SUM(r.monthly_fee_cents),0)::bigint AS c
           FROM generate_series($1::date, $2::date, interval '1 month') m
           LEFT JOIN restaurants r ON r.status = 'active' AND r.monthly_fee_cents > 0 AND (r.billing_start_date IS NULL OR r.billing_start_date < (m + interval '1 month'))
           GROUP BY m ORDER BY m`, [first, end + '-01'])
  ]);
  const by = (rows) => { const o = {}; rows.rows.forEach(r => { o[r.ym] = N(r.c); }); return o; };
  const b = by(billed), c = by(collected), k = by(costs), m = by(mrr);
  return {
    currency: CURRENCY, basis, labels,
    billedCents: labels.map(l => b[l] || 0), collectedCents: labels.map(l => c[l] || 0), costsCents: labels.map(l => k[l] || 0),
    marginCents: labels.map(l => (c[l] || 0) - (k[l] || 0)), mrrCents: labels.map(l => m[l] || 0),
    mrrNote: 'MRR per month uses today\'s fees and statuses (the platform does not keep a fee history).'
  };
}

const shapeInv = (r) => ({
  id: r.id, restaurantId: r.restaurant_id, restaurant: r.restaurant, invoiceNo: r.invoice_no, period: r.period, currency: r.currency,
  amountCents: r.amount_cents, status: r.status === 'issued' && r.overdue ? 'overdue' : r.status, issuedOn: r.issued_on, dueOn: r.due_on, paidOn: r.paid_on, note: r.note
});
const INV_COLS = `i.id, i.restaurant_id, COALESCE(r.display_name, r.name, i.restaurant_name) AS restaurant, i.invoice_no, i.period, i.currency, i.amount_cents, i.status,
  i.issued_on::text AS issued_on, i.due_on::text AS due_on, i.paid_on::text AS paid_on, i.note, (i.status = 'issued' AND i.due_on < ${TODAY}) AS overdue`;

async function restaurantsTable(monthParam, basisParam) {
  const ym = period(monthParam, utcMonth());
  const basis = basisOf(basisParam);
  const [rs, costs] = await Promise.all([
    query(`SELECT r.id, COALESCE(r.display_name, r.name) AS name, r.status, r.monthly_fee_cents, r.billing_start_date::text AS billing_start_date,
        (SELECT json_build_object('period', i.period, 'status', CASE WHEN i.status = 'issued' AND i.due_on < ${TODAY} THEN 'overdue' ELSE i.status END, 'invoiceNo', i.invoice_no)
           FROM platform_invoices i WHERE i.restaurant_id = r.id AND i.status <> 'void' ORDER BY i.period DESC LIMIT 1) AS last_invoice,
        COALESCE((SELECT SUM(amount_cents) FROM platform_invoices i WHERE i.restaurant_id = r.id AND i.status = 'issued'),0)::bigint AS outstanding,
        COALESCE((SELECT SUM(amount_cents) FROM platform_invoices i WHERE i.restaurant_id = r.id AND i.status = 'paid' AND i.paid_on >= ($1::date - interval '11 months') AND i.paid_on < ($1::date + interval '1 month')),0)::bigint AS collected12,
        COALESCE((SELECT SUM(amount_cents) FROM platform_invoices i WHERE i.restaurant_id = r.id AND i.status = 'paid' AND i.paid_on >= $1::date AND i.paid_on < ($1::date + interval '1 month')),0)::bigint AS collected_month
      FROM restaurants r WHERE r.status NOT IN ('pending','declined') ORDER BY lower(COALESCE(r.display_name, r.name)), r.id`, [ym + '-01']),
    costsForMonth(ym, basis)
  ]);
  const active = rs.rows.filter(r => r.status === 'active');
  const shares = splitEqually(costs, active.length);
  const share = new Map(active.map((r, i) => [r.id, shares[i]]));
  return {
    currency: CURRENCY, month: ym, basis, estimate: true,
    estimateNote: 'Cost share is an estimate: this month\'s costs split equally across active restaurants.',
    costsCents: costs, activeRestaurants: active.length,
    restaurants: rs.rows.map(r => {
      const cs = share.has(r.id) ? share.get(r.id) : 0;
      return {
        id: r.id, name: r.name, status: r.status, monthlyFeeCents: r.monthly_fee_cents, billingStartDate: r.billing_start_date,
        lastInvoice: r.last_invoice, outstandingCents: N(r.outstanding), collected12mCents: N(r.collected12), collectedMonthCents: N(r.collected_month),
        estCostShareCents: cs, estMarginCents: N(r.collected_month) - cs
      };
    })
  };
}

async function setFee(restaurantId, b) {
  const cur = await query(`SELECT id, COALESCE(display_name, name) AS name, monthly_fee_cents, billing_start_date::text AS start FROM restaurants WHERE id = $1`, [restaurantId]);
  if (!cur.rows[0]) fail('NOT_FOUND', 'Restaurant not found.');
  if (!Object.prototype.hasOwnProperty.call(b, 'monthlyFeeCents')) fail('BAD_AMOUNT', 'The monthly fee is required (use null to clear it).');
  const fee = b.monthlyFeeCents == null || b.monthlyFeeCents === '' ? null : cents(b.monthlyFeeCents, { what: 'The monthly fee' });
  const start = day(b.billingStartDate, 'The billing start date', { required: false });
  await query(`UPDATE restaurants SET monthly_fee_cents = $2, billing_start_date = $3 WHERE id = $1`, [restaurantId, fee, start]);
  const o = cur.rows[0];
  return { restaurant: { id: o.id, name: o.name }, from: { feeCents: o.monthly_fee_cents, start: o.start }, to: { feeCents: fee, start } };
}

async function listInvoices(q) {
  const where = [], params = [];
  const add = (sql, v) => where.push(sql.replace('?', '$' + params.push(v)));
  if (q.status === 'overdue') where.push(`i.status = 'issued' AND i.due_on < ${TODAY}`);
  else if (q.status === 'issued') where.push(`i.status = 'issued' AND i.due_on >= ${TODAY}`);
  else if (q.status === 'paid' || q.status === 'void') add('i.status = ?', q.status);
  if (q.restaurantId) add('i.restaurant_id = ?', String(q.restaurantId));
  if (q.from) add('i.period >= ?', period(q.from));
  if (q.to) add('i.period <= ?', period(q.to));
  const pageSize = Math.min(Math.max(parseInt(q.pageSize, 10) || 25, 1), 100);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = await query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(i.amount_cents),0)::bigint AS sum FROM platform_invoices i ${W}`, params);
  const rows = await query(`SELECT ${INV_COLS} FROM platform_invoices i LEFT JOIN restaurants r ON r.id = i.restaurant_id ${W}
     ORDER BY i.period DESC, lower(COALESCE(r.display_name, r.name, i.restaurant_name, '')), i.invoice_no LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params);
  return { currency: CURRENCY, page, pageSize, total: total.rows[0].n, totalCents: N(total.rows[0].sum), invoices: rows.rows.map(shapeInv) };
}

async function getInvoice(id) {
  const r = await query(`SELECT ${INV_COLS} FROM platform_invoices i LEFT JOIN restaurants r ON r.id = i.restaurant_id WHERE i.id = $1`, [id]).catch(() => ({ rows: [] }));
  if (!r.rows[0]) fail('NOT_FOUND', 'Invoice not found.');
  return shapeInv(r.rows[0]);
}

async function generate(actor, periodParam) {
  const ym = period(periodParam);
  const out = await transaction(async (tx) => {
    const due = await tx(`SELECT ${TODAY}::text AS today, (${TODAY} + 14)::text AS due, EXTRACT(YEAR FROM ${TODAY})::int AS yr`);
    const { today, due: dueOn, yr } = due.rows[0];
    const rs = await tx(`SELECT id, COALESCE(display_name, name) AS name, monthly_fee_cents FROM restaurants
       WHERE status = 'active' AND monthly_fee_cents > 0 AND (billing_start_date IS NULL OR billing_start_date < ($1::date + interval '1 month'))
       ORDER BY lower(COALESCE(display_name, name)), id`, [ym + '-01']);
    const created = [];
    let skipped = 0;
    for (const r of rs.rows) {
      const ex = await tx(`SELECT 1 FROM platform_invoices WHERE restaurant_id = $1 AND period = $2 AND status <> 'void'`, [r.id, ym]);
      if (ex.rows.length) { skipped++; continue; }
      const seq = await tx(`INSERT INTO platform_invoice_seq (year, last_no) VALUES ($1, 1) ON CONFLICT (year) DO UPDATE SET last_no = platform_invoice_seq.last_no + 1 RETURNING last_no`, [yr]);
      const no = `INV-${yr}-${String(seq.rows[0].last_no).padStart(4, '0')}`;
      const ins = await tx(`INSERT INTO platform_invoices (restaurant_id, period, invoice_no, currency, amount_cents, issued_on, due_on, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, invoice_no, amount_cents`, [r.id, ym, no, CURRENCY, r.monthly_fee_cents, today, dueOn, actor.id]);
      created.push({ id: ins.rows[0].id, invoiceNo: no, amountCents: ins.rows[0].amount_cents, restaurantId: r.id });
    }
    return { created, skipped };
  });
  return { period: ym, createdCount: out.created.length, skippedCount: out.skipped, created: out.created };
}

async function markPaid(id, paidOn) {
  const p = paidOn ? day(paidOn, 'The payment date') : null;
  const cur = await getInvoice(id);
  if (cur.status === 'paid') fail('ALREADY_PAID', 'This invoice is already marked as paid.');
  if (cur.status === 'void') fail('VOID', 'A void invoice cannot be paid.');
  const r = await query(`UPDATE platform_invoices SET status = 'paid', paid_on = COALESCE($2::date, ${TODAY}), updated_at = NOW() WHERE id = $1 AND status = 'issued'
     AND COALESCE($2::date, ${TODAY}) <= ${TODAY} RETURNING paid_on::text AS paid_on`, [id, p]);
  if (!r.rows[0]) fail('BAD_DATE', 'The payment date cannot be in the future.');
  return { invoice: cur, paidOn: r.rows[0].paid_on };
}
async function voidInvoice(id) {
  const cur = await getInvoice(id);
  if (cur.status === 'paid') fail('PAID', 'A paid invoice cannot be voided.');
  if (cur.status === 'void') fail('VOID', 'This invoice is already void.');
  await query(`UPDATE platform_invoices SET status = 'void', updated_at = NOW() WHERE id = $1 AND status = 'issued'`, [id]);
  return { invoice: cur };
}
async function setNote(id, note) {
  const cur = await getInvoice(id);
  await query(`UPDATE platform_invoices SET note = $2, updated_at = NOW() WHERE id = $1`, [id, clean(note, 500) || null]);
  return { invoice: cur };
}

// ---- expenses ----
const shapeExp = (r) => ({ id: r.id, spentOn: r.spent_on, category: r.category, description: r.description, amountCents: r.amount_cents, currency: r.currency, recurring: r.recurring, endOn: r.end_on });
const EXP_COLS = `e.id, e.spent_on::text AS spent_on, e.category, e.description, e.amount_cents, e.currency, e.recurring, e.end_on::text AS end_on`;
function expenseInput(b) {
  const category = String(b.category || '');
  if (!CATEGORIES.includes(category)) fail('BAD_CATEGORY', 'Choose a category.');
  const recurring = String(b.recurring || 'none');
  if (!RECURRING.includes(recurring)) fail('BAD_RECURRING', 'Choose one-off, every month, every 3 months or every year.');
  const spentOn = day(b.spentOn, 'The date');
  const endOn = recurring !== 'none' ? day(b.endOn, 'The end date', { required: false }) : null;
  if (endOn && endOn < spentOn) fail('BAD_DATE', 'The end date cannot be before the start date.');
  return { category, recurring, spentOn, endOn, amount: cents(b.amountCents, { min: 1 }), description: clean(b.description, 200) };
}
// Next charge date on or after today for a recurring expense that has not ended (anniversary of spent_on every N months, UTC), else null.
function addMonthsClamped(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number); const t = y * 12 + (m - 1) + n; const yy = Math.floor(t / 12), mm = t % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
function nextDue(e, today) {
  const n = PERIOD_MONTHS[e.recurring]; if (!n) return null;
  const endMonth = e.end_on ? e.end_on.slice(0, 7) : null;
  for (let j = 0; j < 2000; j++) {
    const d = addMonthsClamped(e.spent_on, j * n);
    if (endMonth && d.slice(0, 7) > endMonth) return null;
    if (d >= today) return d;
  }
  return null;
}
async function listExpenses(monthParam, basisParam) {
  const ym = period(monthParam, utcMonth());
  const basis = basisOf(basisParam);
  const m = '$1::date';
  const r = await query(`SELECT ${EXP_COLS}, ${expAmount(m, basis)}::int AS counted, ${expAmount(m, 'cash')}::int AS charged FROM platform_expenses e WHERE ${EXP_ACTIVE(m)} ORDER BY e.spent_on DESC, e.created_at DESC`, [ym + '-01']);
  const today = new Date().toISOString().slice(0, 10);
  const rows = r.rows.map(x => ({ ...shapeExp(x), countedCents: x.counted, chargedCents: x.charged, nextDueOn: nextDue(x, today), monthlyEquivalentCents: PERIOD_MONTHS[x.recurring] ? Math.round(x.amount_cents / PERIOD_MONTHS[x.recurring]) : null }));
  return { currency: CURRENCY, month: ym, basis, monthTotalCents: rows.reduce((a, x) => a + x.countedCents, 0), expenses: rows };
}
async function createExpense(actor, b) {
  const x = expenseInput(b || {});
  const r = await query(`INSERT INTO platform_expenses (spent_on, category, description, currency, amount_cents, recurring, end_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${EXP_COLS.replace(/e\./g, '')}`,
    [x.spentOn, x.category, x.description, CURRENCY, x.amount, x.recurring, x.endOn, actor.id]);
  return shapeExp(r.rows[0]);
}
async function updateExpense(id, b) {
  const x = expenseInput(b || {});
  const r = await query(`UPDATE platform_expenses SET spent_on=$2, category=$3, description=$4, amount_cents=$5, recurring=$6, end_on=$7, updated_at=NOW() WHERE id=$1 RETURNING ${EXP_COLS.replace(/e\./g, '')}`,
    [id, x.spentOn, x.category, x.description, x.amount, x.recurring, x.endOn]).catch(() => ({ rows: [] }));
  if (!r.rows[0]) fail('NOT_FOUND', 'Expense not found.');
  return shapeExp(r.rows[0]);
}
async function deleteExpense(id) {
  const r = await query(`DELETE FROM platform_expenses WHERE id = $1 RETURNING id, category, amount_cents`, [id]).catch(() => ({ rows: [] }));
  if (!r.rows[0]) fail('NOT_FOUND', 'Expense not found.');
  return { id: r.rows[0].id, category: r.rows[0].category, amountCents: r.rows[0].amount_cents };
}

// ---------------------------------------------------------------------------------------------------------------------
// Overview (Finance first tab) and the small Home summary. Only the platform owner's own billing data: fees, invoices,
// expenses. Restaurant names and amounts only; never sales, prices, recipes or staff data. Everything in integer cents.
const dateStr = (d) => d.toISOString().slice(0, 10);
const dim = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();          // days in month m0 (0-based)
// Next charge date on or after `from` for a recurring expense (start = its first charge date, every `n` months). The day is
// clamped to the month length (a charge on the 31st falls on the 30th/28th in shorter months). Null when it has ended.
function nextCharge(startStr, n, endStr, from) {
  const [sy, sm, sd] = startStr.split('-').map(Number);
  let k = Math.max(0, (from.getUTCFullYear() * 12 + from.getUTCMonth() - (sy * 12 + sm - 1)));
  k = Math.floor(k / n) * n;
  for (let guard = 0; guard < 4; guard++, k += n) {
    const t = sy * 12 + (sm - 1) + k, y = Math.floor(t / 12), m0 = t % 12;
    const d = new Date(Date.UTC(y, m0, Math.min(sd, dim(y, m0))));
    if (d < from) continue;
    if (endStr && dateStr(d) > endStr) return null;
    return d;
  }
  return null;
}
const pct = (cur, prev) => (prev == null || prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10);

async function overview(monthParam, basisParam) {
  const ym = period(monthParam, utcMonth());
  const basis = basisOf(basisParam);
  const [sum, tr, active, oldest, byRest, top, rec, today] = await Promise.all([
    summary(ym, basis),
    trend(12, ym, basis),
    query(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE monthly_fee_cents > 0)::int AS fees_set, (SELECT COUNT(*)::int FROM restaurants WHERE monthly_fee_cents IS NOT NULL) AS any_fee FROM restaurants WHERE status = 'active'`),
    query(`SELECT (${TODAY} - MIN(due_on))::int AS days FROM platform_invoices WHERE status = 'issued' AND due_on < ${TODAY}`),
    query(`SELECT COALESCE(r.display_name, r.name, i.restaurant_name) AS name, SUM(i.amount_cents)::bigint AS c
           FROM platform_invoices i LEFT JOIN restaurants r ON r.id = i.restaurant_id
           WHERE i.status = 'paid' AND i.paid_on >= ($1::date - interval '11 months') AND i.paid_on < ($1::date + interval '1 month')
           GROUP BY i.restaurant_id, 1 ORDER BY c DESC, 1 ASC`, [ym + '-01']),
    query(`SELECT i.id, i.invoice_no, i.amount_cents, COALESCE(r.display_name, r.name, i.restaurant_name) AS restaurant, (${TODAY} - i.due_on)::int AS days
           FROM platform_invoices i LEFT JOIN restaurants r ON r.id = i.restaurant_id
           WHERE i.status = 'issued' AND i.due_on < ${TODAY} ORDER BY i.due_on ASC, i.amount_cents DESC, i.id ASC LIMIT 5`),
    query(`SELECT description, category, amount_cents, recurring, spent_on::text AS spent_on, end_on::text AS end_on FROM platform_expenses WHERE recurring <> 'none'`),
    query(`SELECT ${TODAY}::text AS d`)
  ]);
  const ix = tr.labels.length - 1, px = ix - 1;
  const at = (arr, i) => (i >= 0 ? arr[i] : null);
  const cur = { mrr: sum.mrrCents, billed: sum.billedCents, collected: sum.collectedCents, costs: sum.costsCents, margin: sum.marginCents };
  // Previous-month figures come from the same 12-month series (MRR there uses today's fees: the platform keeps no fee history).
  const prev = { mrr: at(tr.mrrCents, px), billed: at(tr.billedCents, px), collected: at(tr.collectedCents, px), costs: at(tr.costsCents, px), margin: at(tr.marginCents, px) };
  const delta = {};
  for (const k of Object.keys(cur)) delta[k] = { previousCents: prev[k], changeCents: prev[k] == null ? null : cur[k] - prev[k], changePct: pct(cur[k], prev[k]) };

  const rows = byRest.rows.map((r) => ({ name: r.name, cents: N(r.c) }));
  const topN = rows.slice(0, 5), others = rows.slice(5).reduce((a, r) => a + r.cents, 0);
  const incomeByRestaurant = topN.slice();
  if (others > 0) incomeByRestaurant.push({ name: 'Others', cents: others, others: true });

  const from = new Date(today.rows[0].d + 'T00:00:00Z'), to = new Date(from.getTime() + 30 * 86400000);
  const upcoming = [];
  for (const e of rec.rows) {
    const d = nextCharge(e.spent_on, PERIOD_MONTHS[e.recurring], e.end_on, from);
    if (d && d <= to) upcoming.push({ description: e.description, category: e.category, amountCents: e.amount_cents, recurring: e.recurring, dueOn: dateStr(d) });
  }
  upcoming.sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : b.amountCents - a.amountCents));

  const a = active.rows[0];
  return {
    currency: CURRENCY, month: ym, basis,
    mrrCents: sum.mrrCents, invoicedCents: sum.billedCents, collectedCents: sum.collectedCents,
    outstandingCents: sum.outstandingCents, outstandingCount: sum.outstandingCount,
    overdueCents: sum.overdueCents, overdueCount: sum.overdueCount, oldestOverdueDays: oldest.rows[0].days == null ? null : oldest.rows[0].days,
    expensesCents: sum.costsCents, marginCents: sum.marginCents,
    payingRestaurants: sum.payingRestaurants, activeRestaurants: a.n, hasFees: a.any_fee > 0,
    previous: { month: addMonths(ym, -1), mrrCents: prev.mrr, invoicedCents: prev.billed, collectedCents: prev.collected, expensesCents: prev.costs, marginCents: prev.margin },
    deltas: { mrr: delta.mrr, invoiced: delta.billed, collected: delta.collected, expenses: delta.costs, margin: delta.margin },
    series: { labels: tr.labels, collectedCents: tr.collectedCents, invoicedCents: tr.billedCents, expensesCents: tr.costsCents, marginCents: tr.marginCents },
    incomeByRestaurant,
    overdueInvoices: top.rows.map((r) => ({ id: r.id, invoiceNo: r.invoice_no, restaurant: r.restaurant, amountCents: r.amount_cents, daysOverdue: r.days })),
    upcomingExpenses: upcoming
  };
}

// Four numbers and a 6-month sparkline for the Home screen (current month, spread basis).
async function summaryLite() {
  const [s, t] = await Promise.all([summary(utcMonth(), 'spread'), trend(6, utcMonth(), 'spread')]);
  return { currency: CURRENCY, month: s.month, mrrCents: s.mrrCents, collectedCents: s.collectedCents, outstandingCents: s.outstandingCents, marginCents: s.marginCents, series: { labels: t.labels, collectedCents: t.collectedCents } };
}

module.exports = { overview, summaryLite, nextCharge, summary, trend, restaurantsTable, setFee, listInvoices, generate, markPaid, voidInvoice, setNote, listExpenses, createExpense, updateExpense, deleteExpense, splitEqually, CATEGORIES, addMonths, utcMonth };
