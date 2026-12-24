'use strict';
// The ONE formatter for a sold quantity. Every screen and the CSV print what this returns.
//   setting: item's "Show sales as": 'auto' | 'servings' | 'amount' (items with no volume: servings only)
//   servings / amount: ready text, or '' when not available
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const fmt1 = (v) => String(Math.round(num(v) * 10) / 10);

function normSetting(s) { return ['servings', 'amount'].includes(s) ? s : 'auto'; }

// amountPreferredAuto: Auto picks Amount when true (computed by the caller from the sold data).
function pick(setting, servings, amount, amountPreferredAuto) {
  const mode0 = normSetting(setting);
  let mode = mode0 === 'auto' ? (amountPreferredAuto ? 'amount' : 'servings') : mode0;
  if (mode === 'amount' && !amount) mode = 'servings';
  if (mode === 'servings' && !servings) mode = amount ? 'amount' : 'servings';
  const primary = mode === 'amount' ? amount : servings;
  const other = mode === 'amount' ? servings : amount;
  return { primary: primary || '', secondary: other && other !== primary ? other : '', mode };
}

// "N sold" for rows that are not matched / have no unit.
const soldText = (qty) => `${fmt1(qty)} sold`;

module.exports = { pick, soldText, fmt1, normSetting };
