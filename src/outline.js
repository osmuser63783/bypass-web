// SPDX-License-Identifier: AGPL-3.0-or-later
// The query's outline for the editor: where each statement and filter is, where set names are read and written,
// and where a syntax error is, all as offsets in the editor's own text. Parsed by the engine's parser (parse.js),
// so the editor and the engine never disagree on what the query is.
//
// The editor's text still has its YAML front matter and Turbo shortcuts. Both are swapped for stand-ins of the same
// length before parsing (front matter: blanks; `{{bbox}}`: `0,0,0,0 `; `{{geocodeArea:…}}`: `area(3600000001)`
// padded), so every offset is already the editor's; the real expansion (turbo.js) changes lengths. A statement's
// `seq` (its number in the order statements start) is the same after the real expansion: it links a statement here
// to the worker's kept sets.

import { parse, tokenize } from './parse.js';

const FRONT_MATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;     // as ui-map.js splitFrontMatter
const SHORTCUT = /\{\{([A-Za-z0-9_]+)(?:(=)([\s\S]*?)|:([\s\S]*?))?\}\}/g;
// What each shortcut stands for, as far as parsing goes (the values don't matter, the shape does)
const STAND_INS = {
  bbox: '0,0,0,0', wsen: '0,0,0,0', geocodeBbox: '0,0,0,0', nominatimBbox: '0,0,0,0',
  center: '0,0', geocodeCoords: '0,0', nominatimCoords: '0,0',
  geocodeArea: 'area(3600000001)', nominatimArea: 'area(3600000001)',
  geocodeId: 'relation(1)', nominatimId: 'relation(1)',
};
// Turbo adds the `;` after these: at the shortcut's last character, so the statement's span ends with the shortcut
const ENDS_STATEMENT = new Set(['nominatimArea', 'nominatimId']);
// A query's type before `.set(`: `way.a(around…)` reads .a (not a call of a(…) on a set named way)
const QUERY_TYPES = new Set(['node', 'way', 'relation', 'rel', 'nwr', 'nw', 'wr', 'nr', 'area', 'derived']);
// What a set's name follows: a query's type or a loop, and the filters that take a set
const TAKES_SET = new Set([...QUERY_TYPES, 'foreach', 'for', 'complete']);
const FILTERS = new Set(['around', 'r', 'w', 'bn', 'bw', 'br', 'pivot', 'way_cnt', 'way_link']);

/** `text` with everything but newlines blanked, so lines and offsets stay. */
const blank = (text) => text.replace(/[^\n]/g, ' ');

/** `rep` in the place of `original`, padded with blanks to its length (then `last`, if given); a blank stand-in
 *  when it doesn't fit. */
function sameLength(original, rep, last = '') {
  if (rep.length + last.length > original.length || /\n/.test(original.slice(0, rep.length))) return blank(original);
  return rep + blank(original.slice(rep.length, original.length - last.length)) + last;
}

/** The text the parser sees: front matter and shortcuts swapped for stand-ins of the same length. */
export function standIns(text) {
  const fm = FRONT_MATTER.exec(text);
  let out = fm ? blank(fm[0]) + text.slice(fm[0].length) : text;
  const constants = new Map();
  out = out.replace(SHORTCUT, (m, name, isConstant, value) => {
    if (isConstant) { constants.set(name, value); return blank(m); }
    if (constants.has(name)) return sameLength(m, constants.get(name));
    if (Object.hasOwn(STAND_INS, name)) return sameLength(m, STAND_INS[name], ENDS_STATEMENT.has(name) ? ';' : '');
    if (name === 'date') return sameLength(m, 'x'.repeat(m.length));       // inside quotes: a string of the same length
    return blank(m);                                                     // Turbo-only ({{style:…}}, {{data:…}}): nothing
  });
  return out;
}

/** A statement's own statements, in source order. */
function children(st) {
  if (st.kind === 'union') return st.items.map(x => x.st);
  if (st.kind === 'if') return [...st.then, ...st.orelse];
  return st.body ?? [];
}

/**
 * { statements: [{ seq, kind, at, end, line, depth, parent, into, from, st }], settings (as parsed: out, bbox, …),
 *   refs: [{ name, at, end, write }], error: { message, at } | null, text }. Statements are listed in source order, nested ones after their block (parent:
 * the block's seq); `st` is the parsed statement. With an error, statements are empty but refs are still found.
 */
export function outline(text) {
  const src = standIns(text);
  const statements = [];
  let error = null, settings = {};
  try {
    const walk = (sts, depth, parent) => {
      for (const st of sts) {
        statements.push({ seq: st.seq, kind: st.kind, at: st.at, end: st.end, line: st.line, depth, parent,
                          into: st.into ?? null, from: st.from ?? null, st });
        walk(children(st), depth + 1, st.seq);
      }
    };
    const parsed = parse(src);
    settings = parsed.settings;
    walk(parsed.statements, 0, null);
  } catch (e) {
    error = { message: e.message, at: Number.isFinite(e.at) ? e.at : 0 };
  }
  return { statements, settings, refs: setRefs(src), error, text: src };
}

/**
 * Where set names are, from the tokens (so a query that doesn't parse yet still has them): `.name` reads a set,
 * `->.name` writes one, and `name.f(…)` in an expression reads it (but `way.name(…)` is a query, and
 * `foreach.name (…)` a loop, reading .name).
 */
export function setRefs(src) {
  let toks;
  try { toks = tokenize(src); } catch { return []; }
  const refs = [];
  for (let k = 0; k < toks.length; k++) {
    const dot = toks[k], next = toks[k + 1], prev = toks[k - 1];
    if (dot.t !== 'p' || dot.v !== '.' || next?.t !== 'id' || next.at !== dot.end) continue;
    const before = prev?.t === 'id' && prev.end === dot.at && !TAKES_SET.has(prev.v) && toks[k - 2]?.v !== '.' ? prev : null;
    const called = toks[k + 2]?.t === 'p' && toks[k + 2].v === '(';
    if (before && (called || next.v === 'val' || !FILTERS.has(before.v))) {      // name.f(…), name.val: the name before is the set
      refs.push({ name: before.v, at: before.at, end: before.end, write: false });
      continue;
    }
    refs.push({ name: next.v, at: dot.at, end: next.end, write: prev?.t === 'p' && prev.v === '->' });
  }
  return refs;
}

/** The innermost statement of an outline whose span holds `pos`, or null. */
export function statementAt(o, pos) {
  let best = null;
  for (const s of o.statements) if (s.at <= pos && pos < s.end && (!best || s.depth > best.depth)) best = s;
  return best;
}
