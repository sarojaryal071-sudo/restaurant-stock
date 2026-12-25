#!/usr/bin/env node
'use strict';
/**
 * Static check for HTML injection in frontend/js (and inline scripts in frontend/*.html).
 *
 * It finds (1) every innerHTML / outerHTML / insertAdjacentHTML / document.write sink and (2) every template literal or string that
 * builds HTML (contains "<tag"), and classifies each interpolated value:
 *   safe   - a string/number literal, a call to the escape helper (esc / escapeHtml / escAttr), a number-producing expression,
 *            a ternary / || / ?? of safe values, or a .map(...).join() whose own interpolations are all safe;
 *   review - anything else (an unescaped variable or call). Each distinct (file, expression) must be listed in
 *            scripts/innerhtml-baseline.json with a one-line reason a human wrote ("fragment built from escaped parts", "constant", ...).
 * The check FAILS when a new unescaped interpolation appears that is not in the baseline (or appears more often than recorded),
 * and also when a baseline entry no longer exists (so the list cannot rot).
 *
 *   node scripts/check-innerhtml.js            check (exit 1 on a new unreviewed interpolation)
 *   node scripts/check-innerhtml.js --report   print counts and every unreviewed interpolation
 *   node scripts/check-innerhtml.js --update   rewrite the baseline from the current code (keeps existing reasons; new ones get "TODO")
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'innerhtml-baseline.json');
const ESCAPERS = ['esc', 'escapeHtml', 'escAttr', 'escapeAttr'];

function listFiles() {
  const out = [];
  const jsDir = path.join(ROOT, 'frontend', 'js');
  for (const f of fs.readdirSync(jsDir)) if (f.endsWith('.js')) out.push(path.join(jsDir, f));
  const lp = path.join(ROOT, 'frontend', 'lp', 'js');
  if (fs.existsSync(lp)) for (const f of fs.readdirSync(lp)) if (f.endsWith('.js')) out.push(path.join(lp, f));
  for (const f of fs.readdirSync(path.join(ROOT, 'frontend'))) if (f.endsWith('.html')) out.push(path.join(ROOT, 'frontend', f));
  return out.sort();
}

// ---------- lexer: strings, comments, template literals (with nested ${}) ----------
// Returns the list of template literals: { start, end, parts:[text], exprs:[{text, start}], line }
function lex(src) {
  const templates = [];
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  function skipString(i, q) { i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; } return i + 1; }
  function readTemplate(i) {                       // src[i] === '`'
    const t = { start: i, parts: [''], exprs: [], line: lineAt(i) };
    i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { t.parts[t.parts.length - 1] += src.slice(i, i + 2); i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        const s = i + 2; let depth = 1; i = s;
        while (i < src.length && depth) {
          const c = src[i];
          if (c === '\'' || c === '"') { i = skipString(i, c); continue; }
          if (c === '`') { const r = readTemplate(i); i = r; continue; }
          if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
          if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
          if (c === '{') depth++; else if (c === '}') depth--;
          i++;
        }
        t.exprs.push({ text: src.slice(s, i - 1), start: s });
        t.parts.push('');
        continue;
      }
      t.parts[t.parts.length - 1] += src[i]; i++;
    }
    t.end = i + 1; templates.push(t);
    return i + 1;
  }
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2 || src.length; continue; }
    if (c === '\'' || c === '"') { i = skipString(i, c); continue; }
    if (c === '`') { i = readTemplate(i); continue; }
    if (c === '/') {                               // regex literal (after an operator/open bracket/keyword) - skip so its quotes do not confuse us
      let j = i - 1; while (j >= 0 && /\s/.test(src[j])) j--;
      if (j < 0 || /[=(,:;!&|?{}\[+\-*%<>~^]/.test(src[j]) || /\b(return|typeof|case|in|of)$/.test(src.slice(Math.max(0, j - 7), j + 1))) {
        i++; let cls = false; while (i < src.length && (src[i] !== '/' || cls) && src[i] !== '\n') { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++; }
        i++; continue;
      }
    }
    i++;
  }
  return { templates, lineAt };
}

// Same text with string literals, comments and the static parts of template literals blanked (code inside ${} is kept), so names are only matched as code.
function blank(src) {
  const out = src.split('');
  const wipe = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  function str(i, q) { const a = i; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; } wipe(a + 1, i); return i + 1; }
  function tpl(i) {
    let a = i + 1; i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { wipe(a, i); i = code(i + 2, true); a = i; continue; }
      i++;
    }
    wipe(a, i); return i + 1;
  }
  function code(i, inExpr) {
    let depth = 1;
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { const a = i; while (i < src.length && src[i] !== '\n') i++; wipe(a, i); continue; }
      if (c === '/' && src[i + 1] === '*') { const a = i; i = src.indexOf('*/', i + 2) + 2 || src.length; wipe(a, i); continue; }
      if (c === '\'' || c === '"') { i = str(i, c); continue; }
      if (c === '`') { i = tpl(i); continue; }
      if (inExpr) { if (c === '{') depth++; else if (c === '}') { depth--; if (!depth) return i + 1; } }
      i++;
    }
    return i;
  }
  code(0, false);
  return out.join('');
}

// ---------- classification ----------
const stripParens = (e) => { e = e.trim(); while (e[0] === '(' && matching(e, 0) === e.length - 1) e = e.slice(1, -1).trim(); return e; };
function matching(s, open) {                       // index of the bracket closing s[open], skipping strings
  const pairs = { '(': ')', '[': ']', '{': '}' }; const o = s[open], c = pairs[o]; let d = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\'' || ch === '"' || ch === '`') { const q = ch; i++; while (i < s.length && s[i] !== q) { if (s[i] === '\\') i++; i++; } continue; }
    if (ch === o) d++; else if (ch === c) { d--; if (!d) return i; }
  }
  return -1;
}
function splitTop(e, ops) {                        // split on top-level operators (outside brackets/strings); ops is an array of strings
  const parts = []; let last = 0;
  for (let i = 0; i < e.length; i++) {
    const ch = e[i];
    if (ch === '\'' || ch === '"' || ch === '`') { const q = ch; i++; while (i < e.length && e[i] !== q) { if (e[i] === '\\') i++; else if (q === '`' && e[i] === '$' && e[i + 1] === '{') { i = matching(e, i + 1); } i++; } continue; }
    if ('([{'.includes(ch)) { i = matching(e, i); if (i < 0) return [e]; continue; }
    for (const op of ops) if (e.startsWith(op, i)) { parts.push(e.slice(last, i)); last = i + op.length; i += op.length - 1; break; }
  }
  parts.push(e.slice(last)); return parts;
}
const isLiteral = (e) => /^(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null|undefined)$/.test(e);
const NUMERIC = /^(?:Number|parseInt|parseFloat|Math\.\w+|String\(Number|Boolean)\(|\.(?:length|size|count|toFixed\([^)]*\))$|^[+-]?\(?\s*\w+(?:\.\w+)*\s*\|\|\s*0\s*\)?$/;

// Per-run knowledge gathered from all files: helper functions whose every return value is safe, and local variables whose every assignment is safe.
const CTX = { funcs: new Map(), vars: new Map(), calls: new Map(), ranges: new Map(), busy: new Set(), file: '', fn: null };
const ID_LIKE = /^(?:[a-z]\w*\.)*(?:id|[a-z]\w*Id|idx|index|i|j|k|n|num|count|total|len|size|pct|percent|step|year|month|day)$/;   // DB uuid/number ids and loop counters

function templateExprsOf(text) { const { templates } = lex(text); const top = templates.filter((t) => !templates.some((o) => o !== t && o.start < t.start && o.end > t.end)); return top; }

function classify(raw) {
  const e = stripParens(raw);
  if (!e) return { safe: true, why: 'empty' };
  if (isLiteral(e)) return { safe: true, why: 'literal' };
  if (/^`[^`$]*`$/.test(e)) return { safe: true, why: 'constant template' };
  const call = /^([A-Za-z_$][\w$]*)\(/.exec(e);
  if (call && ESCAPERS.includes(call[1]) && matching(e, call[0].length - 1) === e.length - 1) return { safe: true, why: 'escaped' };
  const tern = splitTop(e, ['?']);                 // a ? b : c   (cond is ignored; both branches must be safe)
  if (tern.length > 1 && !/^\s*$/.test(tern[0]) && !e.includes('?.') ) {
    const rest = e.slice(tern[0].length + 1); const br = splitTop(rest, [':']);
    if (br.length === 2) { const a = classify(br[0]), b = classify(br[1]); if (a.safe && b.safe) return { safe: true, why: 'ternary of safe' }; return { safe: false }; }
  }
  const or = splitTop(e, ['||', '??']);
  if (or.length > 1) return or.map(classify).every((c) => c.safe) ? { safe: true, why: 'fallback of safe' } : { safe: false };
  const and = splitTop(e, ['&&']);
  if (and.length > 1) return classify(and[and.length - 1]);          // `cond && X`: only X is output
  const plus = splitTop(e, ['+']);
  if (plus.length > 1) return plus.map(classify).every((c) => c.safe) ? { safe: true, why: 'concat of safe' } : { safe: false };
  if (NUMERIC.test(e)) return { safe: true, why: 'number' };
  if (/^[A-Z][A-Z0-9_]*\[[^\]]+\]$/.test(e)) return { safe: true, why: 'lookup in a constant table' };
  if (splitTop(e, ['===', '!==', '==', '!=', '<=', '>=']).length > 1 && !/[?]/.test(e)) return { safe: true, why: 'comparison (boolean)' };
  if (/^`/.test(e) && e.endsWith('`') && lex(e).templates.length) {         // a template literal: safe when every ${} in it is safe
    const t = templateExprsOf(e)[0];
    if (t && t.start === 0 && t.end === e.length) {
      if (HTMLISH.test(t.parts.join(''))) return { safe: true, why: 'HTML template (each ${} in it is checked on its own)' };
      return t.exprs.every((x) => classify(x.text).safe) ? { safe: true, why: 'template of safe' } : { safe: false };
    }
  }
  if (ID_LIKE.test(e)) return { safe: true, why: 'id/counter' };
  const fc = /^([A-Za-z_$][\w$]*)\(/.exec(e);                            // call of a helper whose returns are all safe
  if (fc && matching(e, fc[0].length - 1) === e.length - 1 && helperSafe(fc[1])) return { safe: true, why: 'safe helper ' + fc[1] + '()' };
  if (/^[A-Za-z_$][\w$]*$/.test(e) && CTX.fn && CTX.fn.params.includes(e)) return paramSafe(CTX.fn, e) ? { safe: true, why: 'parameter safe at every call site' } : { safe: false };
  if (/^[A-Za-z_$][\w$]*$/.test(e) && varSafe(e)) return { safe: true, why: 'variable of safe assignments' };
  if (/^\w+(?:\.\w+)*\.(?:toLocale\w*String|toISOString)\(/.test(e)) return { safe: false };
  // .map(cb).join(sep): the callback's own template literals are classified separately, so the composition itself is not a taint source.
  if (/\.map\(/.test(e) && /\.join\([^)]*\)$/.test(e)) return { safe: true, why: 'map/join (inner templates checked separately)' };
  return { safe: false };
}

function helperSafe(name) {
  let defs = CTX.funcs.get(name); if (!defs) return false;
  const local = defs.filter((d) => d.file === CTX.file); if (local.length) defs = local;
  const k = 'f:' + CTX.file + name; if (CTX.busy.has(k)) return true;                // recursion: assume safe, judged by the other returns
  const saveF = CTX.fn, saveFile = CTX.file; CTX.busy.add(k);
  try { return defs.every((d) => { CTX.fn = d; CTX.file = d.file; return d.returns.length && d.returns.every((r) => classify(r).safe); }); } finally { CTX.busy.delete(k); CTX.fn = saveF; CTX.file = saveFile; }
}
function paramSafe(def, name) {
  const idx = def.params.indexOf(name); const k = 'p:' + def.file + def.name + name; if (CTX.busy.has(k)) return true;
  if (def.escaped) return false;
  const multi = new Set((CTX.funcs.get(def.name) || []).map((d) => d.file)).size > 1;
  const sites = (CTX.calls.get(def.name) || []).filter((c) => !multi || c.file === def.file); if (!sites.length) return false;
  const saveF = CTX.fn, saveFile = CTX.file; CTX.busy.add(k);
  try {
    return sites.every((c) => { const a = c.args[idx]; if (a === undefined) return true; CTX.fn = c.fn; CTX.file = c.file; return classify(a).safe; });
  } finally { CTX.busy.delete(k); CTX.fn = saveF; CTX.file = saveFile; }
}
function varSafe(name) {
  const defs = CTX.vars.get(CTX.file + '::' + name); if (!defs || !defs.length) return false;
  const k = 'v:' + CTX.file + name; if (CTX.busy.has(k)) return true;
  CTX.busy.add(k); try { return defs.every((d) => classify(d).safe); } finally { CTX.busy.delete(k); }
}
function paramsOf(text) {
  const out = []; for (let p of splitTop(text, [','])) {
    p = p.trim().replace(/^\.\.\./, ''); if (!p) continue;
    if (p[0] === '{' || p[0] === '[') { for (const n of p.replace(/=[^,}\]]*/g, '').match(/[A-Za-z_$][\w$]*/g) || []) out.push(n); continue; }
    out.push(p.replace(/\s*=.*$/s, '').trim());
  }
  return out;
}
const enclosing = (file, at) => { let best = null; for (const d of CTX.ranges.get(file) || []) if (d.start <= at && at <= d.end && (!best || d.end - d.start < best.end - best.start)) best = d; return best; };
// Reads an expression starting at i up to a depth-0 ; , or unmatched closer.
function readExpr(src, i) {
  const st = i;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\'' || ch === '"') { const q = ch; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; } continue; }
    if (ch === '`') { const { templates } = lex(src.slice(i)); const t = templates.find((x) => x.start === 0); i += t.end - 1; continue; }
    if ('([{'.includes(ch)) { const m = matching(src, i); if (m < 0) break; i = m; continue; }
    if (ch === ';' || ch === ')' || ch === '}' || ch === ']' || ch === ',') break;
    if (ch === '\n') { const rest = src.slice(i + 1).trimStart(); if (!/^(?:[+\-*/%?:.&|]|\|\||&&)/.test(rest) && !/[+\-*/%?:.&|(,=]\s*$/.test(src.slice(st, i))) break; }
  }
  return src.slice(st, i).trim();
}
function collect(files) {
  CTX.funcs.clear(); CTX.vars.clear();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8'); const rel = path.relative(ROOT, f);
    let m;
    const fnRe = /(?:^|[^\w$.])(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
    while ((m = fnRe.exec(src))) {
      const open = src.indexOf('{', matching(src, m.index + m[0].length - 1)); const close = matching(src, open); if (open < 0 || close < 0) continue;
      const body = src.slice(open + 1, close); const returns = []; let r; const rr = /\breturn\b\s*/g;
      while ((r = rr.exec(body))) { const ex = readExpr(body, r.index + r[0].length); if (ex) returns.push(ex); }
      const def = { name: m[1], file: rel, returns, params: paramsOf(src.slice(m.index + m[0].length, matching(src, m.index + m[0].length - 1))), start: open, end: close };
      (CTX.funcs.get(m[1]) || CTX.funcs.set(m[1], []).get(m[1])).push(def); (CTX.ranges.get(rel) || CTX.ranges.set(rel, []).get(rel)).push(def);
    }
    const arRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(\([^()]*(?:\([^()]*\)[^()]*)*\)|[A-Za-z_$][\w$]*)\s*=>\s*/g;
    while ((m = arRe.exec(src))) {
      const at = m.index + m[0].length; let returns = [];
      if (src[at] === '{') { const close = matching(src, at); const body = src.slice(at + 1, close); let r; const rr = /\breturn\b\s*/g; while ((r = rr.exec(body))) { const ex = readExpr(body, r.index + r[0].length); if (ex) returns.push(ex); } }
      else { const ex = readExpr(src, at); if (ex) returns = [ex]; }
      const ptxt = m[2][0] === '(' ? m[2].slice(1, -1) : m[2];
      const endAt = src[at] === '{' ? matching(src, at) : at + (returns[0] ? returns[0].length : 0);
      const def = { name: m[1], file: rel, returns, params: paramsOf(ptxt), start: at, end: endAt };
      (CTX.funcs.get(m[1]) || CTX.funcs.set(m[1], []).get(m[1])).push(def); (CTX.ranges.get(rel) || CTX.ranges.set(rel, []).get(rel)).push(def);
    }
    // (call sites are gathered in a second pass, once every function is known)
    const vRe = /(?:^|[\s;{(])(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(\+?)=(?![=>])\s*/g;
    while ((m = vRe.exec(src))) {
      if (/^(?:if|for|while|return|typeof)$/.test(m[1])) continue;
      const before = src.slice(Math.max(0, m.index - 1), m.index + 1);
      const ex = readExpr(src, m.index + m[0].length); if (!ex) continue;
      const key = rel + '::' + m[1]; (CTX.vars.get(key) || CTX.vars.set(key, []).get(key)).push(ex);
    }
  }
  CTX.calls.clear();
  const names = [...CTX.funcs.keys()];
  for (const f of files) {
    const src = blank(fs.readFileSync(f, 'utf8')); const rel = path.relative(ROOT, f);
    for (const name of names) {
      const re = new RegExp('(^|[^\\w$.])' + name.replace(/\$/g, '\\$') + '\\b(?=\\s*(\\(?))', 'g'); let m;
      while ((m = re.exec(src))) {
        const at = m.index + m[1].length; const after = src.slice(at + name.length).trimStart();
        const before = src.slice(Math.max(0, at - 9), at);
        if (/function\s+$/.test(before) || /(?:const|let|var)\s+$/.test(before) && /^=/.test(after)) continue;     // the definition itself
        if (/^\(/.test(after)) {
          const open = src.indexOf('(', at + name.length); const close = matching(src, open); if (close < 0) continue;
          const args = splitTop(src.slice(open + 1, close), [',']).map((a) => a.trim());
          const fn = enclosing(rel, at);
          (CTX.calls.get(name) || CTX.calls.set(name, []).get(name)).push({ file: rel, args: args.length === 1 && args[0] === '' ? [] : args, fn });
        } else if (!/^[:,]\s*$/.test(after.slice(0, 2)) || true) {
          if (!/^[=]/.test(after) || /^==/.test(after)) for (const d of CTX.funcs.get(name)) if ((new Set(CTX.funcs.get(name).map((x) => x.file)).size === 1 || d.file === rel) && !/^\)?\s*\{/.test(after)) d.escaped = true;   // used as a value (callback, handler, export): its parameters are unknown
        }
      }
    }
  }
}

// ---------- scan ----------
const HTMLISH = /<\/?[a-zA-Z][^>]*>?|<!--|&[a-z]+;/;
const SINK = /(\.innerHTML|\.outerHTML)\s*\+?=(?!=)|insertAdjacentHTML\s*\(|document\.write(?:ln)?\s*\(/g;

function scan(file) {
  let src = fs.readFileSync(file, 'utf8');
  const isHtml = file.endsWith('.html');
  if (isHtml) {                                    // only inline <script> bodies (blank everything else so offsets/lines stay)
    src = src.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, body) => '\u0000'.repeat(m.length - body.length - 9) + body + '         ').replace(/[^\u0000]/g, (c, off, s) => c);
    // keep only script bodies: crude but enough - non-script text is not JS
    const keep = []; const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi; let m; const orig = fs.readFileSync(file, 'utf8');
    let out = orig.replace(/[^\n]/g, ' '); const arr = out.split('');
    while ((m = re.exec(orig))) { const s = m.index + m[0].indexOf('>') + 1; for (let k = 0; k < m[1].length; k++) arr[s + k] = orig[s + k]; }
    src = arr.join('');
  }
  const { templates, lineAt } = lex(src);
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  CTX.file = path.relative(ROOT, file);
  const sinks = []; let m;
  while ((m = SINK.exec(src))) sinks.push({ at: m.index, kind: m[0].replace(/\s|=|\(|\+|^\./g, ''), line: lineAt(m.index) });
  const entries = [];
  const seen = new Set();
  for (const t of templates) {
    const staticText = t.parts.join('');
    const inSink = sinks.some((s) => s.at < t.start && t.start - s.at < 400 && !/[;]/.test(src.slice(s.at, t.start).replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, '')));
    if (!HTMLISH.test(staticText) && !inSink) continue;
    for (const x of t.exprs) {
      const key = rel + '@' + x.start; if (seen.has(key)) continue; seen.add(key);
      CTX.fn = enclosing(CTX.file, x.start);
      const c = classify(x.text);
      entries.push({ file: rel, line: lineAt(x.start), expr: x.text.trim().replace(/\s+/g, ' '), safe: c.safe, why: c.why });
    }
  }
  // sinks fed by something that is not a template literal (e.g. el.innerHTML = rows;  el.innerHTML = a + b;)
  const sinkReport = [];
  for (const s of sinks) {
    let i = SINK.lastIndex = 0; let j = s.at; const rest = src.slice(j);
    const rhs = /^(?:\.innerHTML|\.outerHTML)\s*\+?=\s*([^;\n]*)/.exec(rest) || /^insertAdjacentHTML\s*\(\s*[^,]+,\s*([^;\n]*)/.exec(rest) || /^document\.write(?:ln)?\s*\(\s*([^;\n]*)/.exec(rest);
    let first = rhs ? rhs[1].trim() : '';
    if (rhs) { const startAt = s.at + rest.indexOf(rhs[1]); first = readExpr(src, startAt) || first; }
    sinkReport.push({ file: rel, line: s.line, kind: s.kind, rhs: first.slice(0, 80) });
    if (rhs && !first.startsWith('`')) {
      CTX.fn = enclosing(CTX.file, s.at);
      const c = classify(first.replace(/\)\s*$/, ''));
      if (!c.safe) {
        const key = rel + '@sink' + s.at; if (!seen.has(key)) { seen.add(key); entries.push({ file: rel, line: s.line, expr: '(sink value) ' + first.replace(/\s+/g, ' ').slice(0, 100), safe: false }); }
      }
    }
  }
  return { entries, sinks: sinkReport };
}

function run() {
  const all = { entries: [], sinks: [] };
  collect(listFiles().filter((f) => !f.endsWith('.html')));
  for (const f of listFiles()) { const r = scan(f); all.entries.push(...r.entries); all.sinks.push(...r.sinks); }
  return all;
}

function review(all) {                              // unsafe entries grouped by (file, expr) with counts
  const map = new Map();
  for (const e of all.entries.filter((x) => !x.safe)) { const k = e.file + ' :: ' + e.expr; const v = map.get(k) || { count: 0, lines: [] }; v.count++; v.lines.push(e.line); map.set(k, v); }
  return map;
}

if (require.main === module) {
  const all = run(); const rev = review(all);
  const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : {};
  const mode = process.argv[2] || '';
  const totalInterp = all.entries.length, unsafe = all.entries.filter((e) => !e.safe).length;
  const summary = `sinks: ${all.sinks.length} (innerHTML ${all.sinks.filter((s) => s.kind === 'innerHTML').length}, outerHTML ${all.sinks.filter((s) => s.kind === 'outerHTML').length}, insertAdjacentHTML ${all.sinks.filter((s) => s.kind === 'insertAdjacentHTML').length}, document.write ${all.sinks.filter((s) => /write/.test(s.kind)).length}); HTML interpolations: ${totalInterp} (escaped/constant/numeric ${totalInterp - unsafe}, needing review ${unsafe} = ${rev.size} distinct)`;
  if (mode === '--report') {
    console.log(summary);
    for (const [k, v] of [...rev.entries()].sort()) console.log(`${v.count}x ${k}  [lines ${v.lines.slice(0, 5).join(',')}${v.lines.length > 5 ? '...' : ''}]${base[k] ? '  OK: ' + base[k].reason : ''}`);
    process.exit(0);
  }
  if (mode === '--update') {
    const next = {}; for (const [k, v] of [...rev.entries()].sort()) next[k] = { count: v.count, reason: (base[k] && base[k].reason) || 'TODO' };
    fs.writeFileSync(BASELINE, JSON.stringify(next, null, 1) + '\n'); console.log(summary + '\nbaseline written: ' + Object.keys(next).length + ' entries, ' + Object.values(next).filter((v) => v.reason === 'TODO').length + ' still TODO'); process.exit(0);
  }
  const problems = [];
  for (const [k, v] of rev) {
    const b = base[k];
    if (!b) problems.push(`NEW unescaped HTML interpolation: ${k}  (line ${v.lines[0]}) - wrap it in esc(), build it with textContent / DOM calls, or review it and run --update`);
    else if (b.reason === 'TODO') problems.push(`unreviewed baseline entry: ${k}`);
    else if (v.count > b.count) problems.push(`more occurrences than reviewed (${v.count} > ${b.count}): ${k}`);
  }
  for (const k of Object.keys(base)) if (!rev.has(k)) problems.push(`stale baseline entry (code changed): ${k}  - run --update`);
  console.log(summary);
  if (problems.length) { console.error('\ninnerHTML check FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }
  console.log('innerHTML check passed.');
}
module.exports = { run, review, classify, scan, CTX };
