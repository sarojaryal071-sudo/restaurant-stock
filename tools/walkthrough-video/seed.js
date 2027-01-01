#!/usr/bin/env node
'use strict';
/**
 * Seeds the throwaway LOCAL demo database by running the repository's own seed script
 * (backend/scripts/seed-demo-restaurant.js, which has its own localhost-only guard), with three in-memory changes:
 *   - its CSV files go to this tool's git-ignored work folder instead of tools/landing-screenshots/data/
 *   - the one product name that resembles a real brand is replaced by a generic one
 *   - requests carry the session in the Authorization header (the API no longer accepts it in the body or URL)
 * The script on disk is never changed.
 */
const fs = require('fs'), path = require('path'), Module = require('module');
const file = path.resolve(__dirname, '../../backend/scripts/seed-demo-restaurant.js');
const out = path.join(__dirname, 'work', 'data');
fs.mkdirSync(out, { recursive: true });
let src = fs.readFileSync(file, 'utf8').replace(/^#!.*/, '');
const swap = (from, to) => { if (!src.includes(from)) throw new Error('seed script changed, cannot find: ' + from); src = src.split(from).join(to); };
swap("path.resolve(__dirname, '../../tools/landing-screenshots/data')", JSON.stringify(out));
swap('Angostura-style bitters', 'Aromatic bitters');
swap("headers: { 'Content-Type': 'application/json' } };", "headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } };");
swap("{ method: 'POST', body: fd }", "{ method: 'POST', body: fd, headers: { Authorization: 'Bearer ' + T } }");
const m = new Module(file, module);
m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
m._compile(src, file);
