// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/pick.js: what a click in the editor shows on the map. The places that can be clicked come from the
// query's outline (src/outline.js): a set name (`.a`, `->.a`, `area.a`), the first word of a statement (or a Turbo
// shortcut that stands for one, `{{geocodeArea:X}}`), an element ID (`way(233760765)`), and a filter that says where
// to search: `(around…)`, a box, `(poly:…)`, `(area…)`, and the global `[bbox:…]`. Each is resolved to one of the last
// run's kept sets (Engine.keptSets, linked by the statement's seq), for an ID to one element of it, and for a filter
// also to its search region (what it found is shown inside it). No DOM here, so it runs in Node too.
import { outline, standIns, statementAt } from "../src/outline.js";
import { inputsOf } from "../src/flow.js";
import { tokenize } from "../src/parse.js";

const SHORTCUT_START = "{{", SHORTCUT_END = "}}";
const WAY_AREA_OFFSET = 2400000000;      // an area ID of a closed way (Overpass's area numbering)
const TYPE_OF = { node: "node", way: "way", rel: "relation", relation: "relation", area: "area" };
const REGION_FILTERS = new Set(["around", "bbox", "poly", "inArea"]);
/** The shortcuts for the map view: its box, its centre. */
export const BBOX_SHORTCUT = /\{\{\s*(bbox|wsen)\s*\}\}/, CENTER_SHORTCUT = /\{\{\s*center\s*\}\}/;

/**
 * The clickable places of the editor's text, in order: [{ at, end, kind, … }] with kind "set" (name, write),
 * "statement" (seq), "id" (seq, id, types) or "filter" (seq, or null for the global [bbox:]; region: regionOf's).
 * Empty when the text has nothing to click or doesn't tokenize.
 */
export function pickTargets(text, o = outline(text)) {
  let toks;
  try { toks = tokenize(standIns(text)); } catch { return []; }
  const targets = o.refs.map(r => ({ at: r.at, end: r.end, kind: "set", name: r.name, write: r.write }));
  for (const s of o.statements) {
    const head = s.kind === "if" ? null : statementHead(text, toks, s);       // if has no set of its own
    if (head) targets.push({ ...head, kind: "statement", seq: s.seq });
    for (const f of s.kind === "query" ? s.st.filters : []) {
      if (REGION_FILTERS.has(f.kind) && Number.isFinite(f.at))
        targets.push({ at: f.at, end: f.end, kind: "filter", seq: s.seq, region: regionOf(f, text.slice(f.at, f.end)) });
      if (f.kind !== "ids" || !Number.isFinite(f.at)) continue;
      for (const t of toks) {
        if (t.t === "num" && t.at >= f.at && t.end <= f.end && text.slice(t.at, t.end) === t.v)
          targets.push({ at: t.at, end: t.end, kind: "id", seq: s.seq, id: Number(t.v), types: s.st.types });
      }
    }
  }
  const global = globalBbox(text, toks, o);
  if (global) targets.push(global);
  return targets.sort((a, b) => a.at - b.at);
}

/**
 * Where a filter searches: { around: radius, set } (around the elements of a set), { around: radius, points: [[lat,
 * lon], …] } (one point, or a line through several), { box: [s, w, n, e] }, { poly: [[lat, lon], …] }, { areas: set },
 * or { view: true } for `{{bbox}}` (the run's map view). `{{center}}` is marked `center: true`.
 */
function regionOf(f, source) {
  if (f.kind === "inArea") return { areas: f.set };
  if (f.kind === "poly") return { poly: f.coords };
  if (f.kind === "bbox") return BBOX_SHORTCUT.test(source) ? { view: true } : { box: [f.s, f.w, f.n, f.e] };
  if (f.set) return { around: f.radius, set: f.set };
  return CENTER_SHORTCUT.test(source) ? { around: f.radius, center: true } : { around: f.radius, points: f.coords };
}

/** The `bbox` of the settings (`[bbox:s,w,n,e]`) as a target, or null. */
function globalBbox(text, toks, o) {
  const b = o.settings?.bbox;
  if (!b) return null;
  const first = o.statements[0]?.at ?? text.length;
  const k = toks.findIndex((t, i) => t.at < first && t.t === "id" && t.v === "bbox" && toks[i - 1]?.v === "[" && toks[i + 1]?.v === ":");
  if (k < 0) return null;
  const close = toks.findIndex((t, i) => i > k && t.v === "]");
  const end = close < 0 ? toks[k].end : toks[close].at;
  return { at: toks[k].at, end, kind: "filter", seq: null,
           region: { ...(BBOX_SHORTCUT.test(text.slice(toks[k].at, end)) ? { view: true } : { box: [b.s, b.w, b.n, b.e] }), global: true } };
}

/** A statement's first word (or the whole shortcut it starts with), or null when it starts with a bracket or a set
 *  name (that set name is a target of its own). */
function statementHead(text, toks, s) {
  if (text.startsWith(SHORTCUT_START, s.at)) {
    const end = text.indexOf(SHORTCUT_END, s.at);
    return end < 0 ? null : { at: s.at, end: end + SHORTCUT_END.length };
  }
  const t = toks.find(x => x.at === s.at);
  if (!t || (t.t === "p" && (t.v === "(" || t.v === "."))) return null;
  return { at: t.at, end: t.end };
}

/** The target whose span holds `pos` (`at <= pos < end`), the innermost when they nest (`.a` in `(area.a)`), or null. */
export function targetAt(targets, pos) {
  let best = null;
  for (const t of targets) if (t.at <= pos && pos < t.end && (!best || t.end - t.at < best.end - best.at)) best = t;
  return best;
}

/**
 * What a target shows: { k, set, only, region, regionK, input } (k: the index into `sets`, the last run's kept sets as
 * keptSets gives them, or null; only: { types, id } for one element; region: a filter's, regionOf; regionK: the set
 * its region is made of, for around a set and areas; input: { k, set, op, filter } for a recursion statement or
 * filter, the set it started from), or null when nothing belongs to it. A set name read is what the statement that
 * inputsOf (flow.js) names as its writer left there, in a loop's body the last round's; a statement's own set, or for one
 * that writes none (out, foreach) the set it reads.
 */
export function resolveTarget(target, sets, o) {
  const bySeq = new Map(o.statements.map(s => [s.seq, s]));
  const at = (seq) => { const k = sets.findIndex(s => s.seq === seq); return k < 0 ? null : { k, set: sets[k] }; };
  const inputs = inputsOf(o);
  const read = (name, reader) => {
    const from = inputs.get(reader.seq)?.find(r => r.name === name)?.from;
    if (!from) return null;
    if (from.inLoop || !["foreach", "for", "if"].includes(from.kind)) return at(from.seq);
    const inside = sets.filter(s => !s.loop && s.into === name && bySeq.get(s.seq)?.at >= from.at && bySeq.get(s.seq).end <= from.end);
    return inside.length ? at(inside.at(-1).seq) : null;        // as the body's last run left it
  };
  if (target.kind === "filter" && target.seq === null) return { k: null, set: null, region: target.region, regionK: null };
  const stmt = target.kind === "set" ? statementAt(o, target.at) : bySeq.get(target.seq);
  if (!stmt) return null;
  if (target.kind === "filter") {
    const own = at(stmt.seq), name = target.region.set ?? target.region.areas;
    const from = name ? read(name, stmt) : null;
    if (name && !from) return null;
    return { k: own?.k ?? null, set: own?.set ?? null, region: target.region, regionK: from?.k ?? null };
  }
  if (target.kind === "set") return target.write ? at(stmt.seq) : read(target.name, stmt);
  if (target.kind === "id") { const r = at(stmt.seq); return r && { ...r, only: { types: target.types, id: target.id } }; }
  const own = at(stmt.seq);
  if (!own || own.set.loop) return stmt.from ? read(stmt.from, stmt) : null;
  const rec = recursionOf(stmt), from = rec && read(rec.set, stmt);
  return from ? { ...own, input: { k: from.k, set: from.set, op: rec.op, filter: stmt.kind === "query" } } : own;
}

/** A recursion statement's or filter's { op, set }: `>` `>>` `<` `<<`, or a filter's r, w, bn, bw, br; or null. */
function recursionOf(stmt) {
  if (stmt.kind === "recurse") return { op: stmt.st.op, set: stmt.from };
  const f = stmt.kind === "query" ? stmt.st.filters.find(x => x.kind === "recurse" || x.kind === "rel") : null;
  return f ? { op: f.op ?? f.rel, set: f.set } : null;
}

const TYPE_WORDS = ["node", "way", "relation", "area", "derived element"];
const DOWN = new Set([">", ">>", "r", "w"]), ALL_LEVELS = new Set([">>", "<<"]);
const counted = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
/** A kept set's size by type: "1,203 nodes and 54 ways"; "N elements" when its types weren't counted. */
export function typesText(set) {
  const parts = (set.types ?? []).map((n, t) => (n ? counted(n, TYPE_WORDS[t]) : null)).filter(Boolean);
  if (!parts.length) return counted(set.count, "element");
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}
/** What a recursion made of its input: "1,203 nodes of 54 ways", "12 ways holding 40 nodes", "…, all levels up from
 *  40 nodes". A filter's other filters may leave none of the members or parents. */
export function recursionText(op, out, input, filter = false) {
  if (!input.count) return "nothing: the set it starts from is empty";
  const down = DOWN.has(op), from = typesText(input);
  if (!out.count && filter) return `nothing matches among the ${down ? "members" : "parents"} of ${from}`;
  if (ALL_LEVELS.has(op)) return `${out.count ? typesText(out) : "nothing"}, all levels ${down ? "down" : "up"} from ${from}`;
  if (!out.count) return down ? `no members of ${from}` : `nothing holding ${from}`;
  return `${typesText(out)} ${down ? "of" : "holding"} ${from}`;
}

/** Whether element `e` (or an area outline, with `e.area`) is the one an ID target names. */
export function isPicked(e, { types, id }) {
  if (e.area !== undefined) return types.includes("area") && e.area === id;
  if (types.includes("area")) return (e.type === "area" && e.id === id) || (e.type === "way" && e.id === id - WAY_AREA_OFFSET);
  return e.id === id && types.some(t => TYPE_OF[t] === e.type);
}
