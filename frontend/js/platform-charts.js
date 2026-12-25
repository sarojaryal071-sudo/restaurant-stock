'use strict';

// Tiny inline-SVG chart helper for the platform admin. No libraries. Every chart:
//  - draws at the real pixel width of its container (redraws on resize) so labels stay readable at 360 px and 1440 px
//  - has a visually hidden data summary for screen readers and a hover/focus tooltip
//  - copes with empty, all-zero and very short data (flat line + a calm note, never a broken axis)
// Colours come from CSS classes in platform-admin.css (gold = primary series, muted = secondary, status colours only for meaning).
window.PfCharts = (function () {
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // 'YYYY-MM-DD' -> 'Dec 08' (string maths only, so no time-zone shifts)
  const dlabel = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || ''); return m ? MONTHS[+m[2] - 1] + ' ' + m[3] : String(ymd || ''); };
  const sum = (a) => a.reduce((x, y) => x + (Number(y) || 0), 0);
  const nums = (a) => (a || []).map((v) => Number(v) || 0);

  function niceMax(max) {            // 0..max in whole-number steps: 4 ticks (or fewer when the max is tiny)
    if (max <= 0) return { top: 4, ticks: [0, 1, 2, 3, 4].filter((t) => t % 2 === 0) };
    if (max <= 4) return { top: max, ticks: Array.from({ length: max + 1 }, (_, i) => i) };
    const raw = max / 4, pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
    const top = Math.ceil(max / step) * step;
    return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => +(i * step).toFixed(2)) };
  }

  // ---- sparkline: a quiet trend line (flat + dashed when there is nothing to show) ----
  function spark(values, o) {
    o = o || {}; const w = o.w || 96, h = o.h || 28, v = nums(values), pad = 3;
    const max = Math.max.apply(null, v.concat([0]));
    const label = o.label || ('Trend: ' + v.length + ' days, total ' + sum(v));
    if (v.length < 2 || max === 0) {
      return `<svg class="pf-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><line class="pf-spark-flat" x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}"/></svg>`;
    }
    const x = (i) => pad + (i * (w - 2 * pad)) / (v.length - 1), y = (n) => h - pad - (n / max) * (h - 2 * pad);
    const pts = v.map((n, i) => x(i).toFixed(1) + ',' + y(n).toFixed(1));
    return `<svg class="pf-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><path class="pf-area" d="M${pts[0]} L${pts.join(' L')} L${x(v.length - 1).toFixed(1)},${h - pad} L${x(0).toFixed(1)},${h - pad} Z"/><polyline class="pf-line pf-c-gold" points="${pts.join(' ')}"/></svg>`;
  }

  // ---- mini bars (14-day activity in cards/tables) ----
  function miniBars(values, o) {
    o = o || {}; const v = nums(values), w = o.w || 96, h = o.h || 28, max = Math.max.apply(null, v.concat([0]));
    const gap = 2, bw = Math.max(2, (w - gap * (v.length - 1)) / Math.max(v.length, 1));
    const label = o.label || ('Activity: ' + v.length + ' days, total ' + sum(v));
    const bars = v.map((n, i) => { const bh = max ? Math.max(n ? 3 : 1.5, (n / max) * (h - 2)) : 1.5; return `<rect class="${n ? 'pf-bar-fill' : 'pf-bar-zero'}" x="${(i * (bw + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1"/>`; }).join('');
    return `<svg class="pf-minibars" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${bars}</svg>`;
  }

  // ---- area/line chart, 1 or 2 series, legend, tooltips ----
  // cfg: { labels:['2026-12-01',...], series:[{name, values}], height, valueWord }
  function area(cfg, width) {
    const labels = cfg.labels || [], S = (cfg.series || []).map((s, i) => ({ name: s.name, v: nums(s.values), cls: s.cls || (i === 0 ? 'pf-c-gold' : 'pf-c-dim'), fill: s.fill !== undefined ? s.fill : i === 0 }));
    const fmt = cfg.fmt || ((x) => String(x)), xfmt = cfg.xfmt || dlabel;
    const n = labels.length, H = cfg.height || 220, W = Math.max(width || 300, 240);
    const m = { l: cfg.ml || 34, r: 10, t: 10, b: 24 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    const all = [].concat.apply([], S.map((s) => s.v)), max = Math.max.apply(null, all.concat([0])), min = Math.min.apply(null, all.concat([0]));
    const nm = niceMax(max), nn = min < 0 ? niceMax(-min) : null, top = nm.top, bot = nn ? -nn.top : 0;   // negative values (e.g. a margin) get their own room below zero
    const ticks = nn ? nn.ticks.filter((t) => t > 0).map((t) => -t).concat(nm.ticks) : nm.ticks;
    const x = (i) => m.l + (n > 1 ? (i * iw) / (n - 1) : iw / 2), y = (val) => m.t + ih - ((val - bot) / (top - bot)) * ih;
    const grid = ticks.map((t) => `<line class="pf-grid" x1="${m.l}" x2="${W - m.r}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="pf-axis" x="${m.l - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / (cfg.xw || 76)))));
    const xl = labels.map((l, i) => (i % every === 0)
      ? `<text class="pf-axis" x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(xfmt(l))}</text>` : '').join('');
    const paths = S.map((s) => {
      if (!n) return '';
      const pts = s.v.map((val, i) => x(i).toFixed(1) + ',' + y(val).toFixed(1));
      const fill = s.fill && n > 1 ? `<path class="pf-area" d="M${pts[0]} L${pts.join(' L')} L${x(n - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z"/>` : '';
      return fill + (n > 1 ? `<polyline class="pf-line ${s.cls}" points="${pts.join(' ')}"/>` : `<circle class="pf-dotpt ${s.cls}" cx="${x(0)}" cy="${y(s.v[0] || 0)}" r="3"/>`);
    }).join('');
    const slot = n > 1 ? iw / (n - 1) : iw;
    const hits = labels.map((l, i) => {
      const tip = xfmt(l) + ' - ' + S.map((s) => s.name + ': ' + fmt(s.v[i])).join(', ');
      return `<g class="pf-hit" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"><rect x="${(x(i) - slot / 2).toFixed(1)}" y="${m.t}" width="${slot.toFixed(1)}" height="${ih}" fill="transparent"/>${S.map((s) => `<circle class="pf-hit-dot ${s.cls}" cx="${x(i).toFixed(1)}" cy="${y(s.v[i]).toFixed(1)}" r="4"/>`).join('')}</g>`;
    }).join('');
    const legend = S.length > 1 ? `<div class="pf-legend">${S.map((s) => `<span class="pf-legend-i"><i class="pf-sw ${s.cls}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
    const summary = S.map((s) => `${s.name}: total ${fmt(sum(s.v))} over ${n} ${cfg.unit || 'days'}`).join('; ');
    const calm = max === 0 && min === 0 ? '<p class="pf-chart-note">' + esc(cfg.empty || 'Nothing recorded in this period yet.') + '</p>' : '';
    return `${legend}<svg class="pf-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">${grid}${xl}${paths}${hits}</svg>${calm}<p class="pf-sr">${esc(summary)}</p>`;
  }


  // ---- combo chart: bar series (type 'bar') drawn first, then line series, one shared legend + tooltip per month ----
  function combo(cfg, width) {
    const labels = cfg.labels || [], S = (cfg.series || []).map((s, i) => ({ name: s.name, v: nums(s.values), bar: s.type === 'bar', cls: s.cls || 'pf-c-gold' }));
    const fmt = cfg.fmt || ((x) => String(x)), xfmt = cfg.xfmt || dlabel;
    const n = labels.length, H = cfg.height || 240, W = Math.max(width || 300, 240);
    const m = { l: cfg.ml || 48, r: 10, t: 10, b: 24 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    const all = [].concat.apply([], S.map((s) => s.v)), max = Math.max.apply(null, all.concat([0])), min = Math.min.apply(null, all.concat([0]));
    const nm = niceMax(max), nn = min < 0 ? niceMax(-min) : null, top = nm.top, bot = nn ? -nn.top : 0;
    const ticks = nn ? nn.ticks.filter((t) => t > 0).map((t) => -t).concat(nm.ticks) : nm.ticks;
    const slot = n ? iw / n : iw, cx = (i) => m.l + slot * i + slot / 2, y = (val) => m.t + ih - ((val - bot) / (top - bot)) * ih;
    const grid = ticks.map((t) => `<line class="pf-grid" x1="${m.l}" x2="${W - m.r}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="pf-axis" x="${m.l - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / (cfg.xw || 44)))));
    const xl = labels.map((l, i) => (i % every === 0 ? `<text class="pf-axis" x="${cx(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(xfmt(l))}</text>` : '')).join('');
    const bw = Math.max(4, Math.min(26, slot * 0.6));
    const barSeries = S.filter((s) => s.bar), nb = barSeries.length || 1, one = bw / nb;
    const rects = barSeries.map((s, bi) => s.v.map((val, i) => {
      if (!val) return '';
      const x0 = cx(i) - bw / 2 + bi * one, y0 = y(Math.max(val, 0)), h = Math.max(2, Math.abs(y(val) - y(0)));
      return `<rect class="pf-bar-fill ${s.cls}" x="${x0.toFixed(1)}" y="${(val >= 0 ? y0 : y(0)).toFixed(1)}" width="${Math.max(2, one - 1).toFixed(1)}" height="${h.toFixed(1)}" rx="2"/>`;
    }).join('')).join('');
    const lines = S.filter((s) => !s.bar).map((s) => {
      if (!n) return '';
      const pts = s.v.map((val, i) => cx(i).toFixed(1) + ',' + y(val).toFixed(1));
      return n > 1 ? `<polyline class="pf-line ${s.cls}" points="${pts.join(' ')}"/>` : `<circle class="pf-dotpt ${s.cls}" cx="${cx(0)}" cy="${y(s.v[0] || 0)}" r="3"/>`;
    }).join('');
    const zero = bot < 0 ? `<line class="pf-grid pf-zero" x1="${m.l}" x2="${W - m.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>` : '';
    const hits = labels.map((l, i) => {
      const tip = xfmt(l) + ' - ' + S.map((s) => s.name + ': ' + fmt(s.v[i])).join(', ');
      return `<g class="pf-hit" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"><rect x="${(cx(i) - slot / 2).toFixed(1)}" y="${m.t}" width="${slot.toFixed(1)}" height="${ih}" fill="transparent"/>${S.filter((s) => !s.bar).map((s) => `<circle class="pf-hit-dot ${s.cls}" cx="${cx(i).toFixed(1)}" cy="${y(s.v[i]).toFixed(1)}" r="4"/>`).join('')}</g>`;
    }).join('');
    const legend = `<div class="pf-legend">${S.map((s) => `<span class="pf-legend-i"><i class="pf-sw ${s.cls}"></i>${esc(s.name)}</span>`).join('')}</div>`;
    const summary = S.map((s) => `${s.name}: total ${fmt(sum(s.v))} over ${n} ${cfg.unit || 'months'}`).join('; ');
    const calm = max === 0 && min === 0 ? '<p class="pf-chart-note">' + esc(cfg.empty || 'Nothing recorded in this period yet.') + '</p>' : '';
    return `${legend}<svg class="pf-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">${grid}${zero}${xl}${rects}${lines}${hits}</svg>${calm}<p class="pf-sr">${esc(summary)}</p>`;
  }

  // ---- horizontal bars (income per restaurant): names and values as text, the bar is decoration ----
  function hbars(items, o) {
    o = o || {}; const fmt = o.fmt || ((x) => String(x));
    const max = Math.max.apply(null, (items || []).map((x) => Number(x.value) || 0).concat([0]));
    if (!items || !items.length || max === 0) return `<p class="pf-chart-note">${esc(o.empty || 'Nothing recorded in this period yet.')}</p>`;
    return `<ul class="pf-hbars" aria-label="${esc(o.label || 'Bars')}">${items.map((x) => { const v = Number(x.value) || 0, w = Math.max(v ? 2 : 0, Math.round((v / max) * 1000) / 10);
      return `<li class="pf-hbar${x.muted ? ' pf-hbar-muted' : ''}" title="${esc(x.name + ': ' + fmt(v))}"><span class="pf-hbar-name">${esc(x.name)}</span><span class="pf-hbar-track" aria-hidden="true"><i style="width:${w}%"></i></span><span class="pf-hbar-val">${esc(fmt(v))}</span></li>`; }).join('')}</ul>`;
  }

  // ---- bar chart (errors per day etc.) ----
  function bars(cfg, width) {
    const labels = cfg.labels || [], v = nums(cfg.values), n = v.length, H = cfg.height || 170, W = Math.max(width || 280, 220);
    const m = { l: 30, r: 6, t: 8, b: 24 }, iw = W - m.l - m.r, ih = H - m.t - m.b, max = Math.max.apply(null, v.concat([0])), nm = niceMax(max), word = cfg.valueWord || 'value';
    const y = (val) => m.t + ih - (val / nm.top) * ih, slot = n ? iw / n : iw, bw = Math.max(2, Math.min(18, slot * 0.62));
    const grid = nm.ticks.map((t) => `<line class="pf-grid" x1="${m.l}" x2="${W - m.r}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="pf-axis" x="${m.l - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${t}</text>`).join('');
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 70))));
    const cls = cfg.cls || 'pf-bar-fill';
    const rects = v.map((val, i) => {
      const cx = m.l + slot * i + slot / 2, bh = Math.max(val ? 2 : 0, ih - (y(val) - m.t)), tip = dlabel(labels[i]) + ' - ' + val + ' ' + word + (val === 1 ? '' : 's');
      return `<g class="pf-hit" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"><rect x="${(cx - slot / 2).toFixed(1)}" y="${m.t}" width="${slot.toFixed(1)}" height="${ih}" fill="transparent"/>${val ? `<rect class="${cls}" x="${(cx - bw / 2).toFixed(1)}" y="${(m.t + ih - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2"/>` : ''}</g>`
        + (i % every === 0 ? `<text class="pf-axis" x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(dlabel(labels[i]))}</text>` : '');
    }).join('');
    const summary = `${cfg.title || 'Chart'}: total ${sum(v)} over ${n} days`;
    return `<svg class="pf-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">${grid}${rects}</svg><p class="pf-sr">${esc(summary)}</p>`;
  }

  // ---- donut with a total in the centre ----
  // segments: [{name, value, cls}] ; all-zero shows an empty ring and a total of 0
  function donut(segments, o) {
    o = o || {}; const size = o.size || 132, r = size / 2 - 9, c = 2 * Math.PI * r, total = sum(segments.map((s) => s.value));
    let off = 0;
    const arcs = total ? segments.filter((s) => s.value > 0).map((s) => {
      const len = (s.value / total) * c, a = `<circle class="pf-donut-seg ${s.cls}" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"><title>${esc(s.name)}: ${s.value}</title></circle>`;
      off += len; return a;
    }).join('') : '';
    const summary = 'Total ' + total + (total ? ': ' + segments.map((s) => s.name + ' ' + s.value).join(', ') : '');
    return `<svg class="pf-donut" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(summary)}"><circle class="pf-donut-track" cx="${size / 2}" cy="${size / 2}" r="${r}"/>${arcs}<text class="pf-donut-n" x="50%" y="50%" text-anchor="middle" dy="0.1em">${total}</text><text class="pf-donut-l" x="50%" y="50%" text-anchor="middle" dy="1.7em">${esc(o.centreLabel || 'Total')}</text></svg>`;
  }

  // ---- mounting: draw at the container's real width, redraw on resize, one shared tooltip ----
  let tip = null;
  function tipEl() { if (!tip) { tip = document.createElement('div'); tip.className = 'pf-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true; } const host = document.getElementById('pfLayer') || document.body; if (tip.parentNode !== host) host.appendChild(tip); return tip; }
  function showTip(g) {
    const t = tipEl(); t.textContent = g.getAttribute('data-tip'); t.hidden = false;
    const b = g.getBoundingClientRect(), tw = t.offsetWidth;
    t.style.left = Math.max(6, Math.min(window.innerWidth - tw - 6, b.left + b.width / 2 - tw / 2)) + 'px';
    const th = t.offsetHeight; let top = b.top - th - 6; if (top < 6) top = Math.min(window.innerHeight - th - 6, b.bottom + 6);
    t.style.top = Math.max(6, top) + 'px';
  }
  const hideTip = () => { if (tip) tip.hidden = true; };
  function mount(el, draw) {
    if (!el) return;
    const render = () => { hideTip(); el.innerHTML = draw(Math.floor(el.clientWidth) || 300); };
    render();
    let last = el.clientWidth;
    if (window.ResizeObserver) { const ro = new ResizeObserver(() => { if (el.isConnected && Math.abs(el.clientWidth - last) > 2) { last = el.clientWidth; render(); } }); ro.observe(el); }
    el.addEventListener('mouseover', (e) => { const g = e.target.closest && e.target.closest('.pf-hit'); if (g) showTip(g); });
    el.addEventListener('mouseout', (e) => { if (e.target.closest && e.target.closest('.pf-hit')) hideTip(); });
    el.addEventListener('focusin', (e) => { const g = e.target.closest && e.target.closest('.pf-hit'); if (g) showTip(g); });
    el.addEventListener('focusout', hideTip);
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  window.addEventListener('scroll', hideTip, { passive: true });
  return { spark, miniBars, area, combo, hbars, bars, donut, mount, dlabel, niceMax, hideTip };
})();
