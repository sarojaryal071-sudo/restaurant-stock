'use strict';
// ---- Money: ONE place decides how an amount is shown or typed. Display and input only; stored values are never changed. ----
// Currency = the restaurant's (restaurantData.currency, resolved by the server), EUR as the last resort. Locale = the user's.
var Money = (() => {
  const cache = {};
  const locale = () => (Money.locale || (typeof navigator !== 'undefined' && navigator.language) || 'en');
  const code = () => { const c = String((typeof restaurantData !== 'undefined' && restaurantData && restaurantData.currency) || Money.override || 'EUR').toUpperCase(); try { new Intl.NumberFormat('en', { style: 'currency', currency: c }); return c; } catch (e) { return 'EUR'; } };
  const fmt = (c) => { const k = locale() + '|' + c; return cache[k] || (cache[k] = new Intl.NumberFormat(locale(), { style: 'currency', currency: c })); };
  const decimals = () => fmt(code()).resolvedOptions().maximumFractionDigits;
  return {
    code,
    decimals,
    // Symbol only (no amount), for input affixes: "€", "$", "£", "¥".
    symbol() { const p = new Intl.NumberFormat(locale(), { style: 'currency', currency: code(), currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(x => x.type === 'currency'); return p ? p.value : code(); },
    // 1234.5 -> "€1,234.50" / "¥1,235" depending on the currency's own decimals and the user's locale.
    format(n) { return (n === null || n === undefined || n === '' || isNaN(n)) ? '—' : fmt(code()).format(Number(n)); },
    // For an <input type=number>: "21.50" (2 decimals) or "2150" (0 decimals), no grouping.
    input(n) { return (n === null || n === undefined || n === '' || isNaN(n)) ? '' : Number(n).toFixed(decimals()); },
    step() { return String(Math.pow(10, -decimals())); },
    placeholder() { return (0).toFixed(decimals()); }
  };
})();

if (typeof window !== 'undefined') window.Money = Money;
if (typeof module !== 'undefined' && module.exports) module.exports = Money;
