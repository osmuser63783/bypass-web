// SPDX-License-Identifier: AGPL-3.0-or-later
// Hints when a query statement finds nothing, or much less than a near variant of it, for the editor's counts.
// People rarely get here by bad syntax; they get the tagging wrong, and an empty or small answer reads as "there
// are none here". The variants are the mistakes measured on real data:
// - nodes only: `node[amenity=school]` finds 27 in one region, `nwr` 329 (schools, parks, hospitals and
//   supermarkets are mostly mapped as areas);
// - the wrong key: `amenity=museum` finds nothing where `tourism=museum` finds 48;
// - an exact name: `name="Tesco"` finds 24, names containing it 64 (Tesco Express, Tesco Extra);
// - an area by name: `area[name="X"]` finds nothing where the council area is "City of X".
// Each variant is counted with the same inputs and other filters, and with the sets the statement would read
// (Engine.probe). Hints state counts, not corrections: the query may mean exactly what it says.
// Two more are about how areas are used, the hardest part of Overpass QL for most people:
// - an area set read as an input set: `nwr[shop](.a)` keeps the elements of .a that are shops (none: .a holds an
//   area), where `(area.a)` searches inside it;
// - areas found and then not used: `{{geocodeArea:X}}; nwr[shop];` searches all the data, since a query reads `_`
//   only when told to (`(area)`).
// - relations where areas are needed: `rel[…]; nwr[shop](area);` finds nothing, since `(area)` searches only inside
//   areas; `map_to_area` turns the relations into their areas (closed ways need nothing: they count as areas).
import { escapeRegex } from './text.js';

const MIN_RATIO = 2;             // a variant is worth naming when it finds at least twice as many ...
const MIN_EXTRA = 5;             // ... and at least this many more (any number, when the statement found nothing)
const MAX_HINTS = 4;             // per query
const MAX_PLACES = 5;            // boundaries and places listed for an area name that found none
// Keys whose values are mostly kinds of feature, and get mixed up with each other (amenity=museum for
// tourism=museum, shop=pharmacy for amenity=pharmacy, amenity=park for leisure=park)
const MAIN_KEYS = ['amenity', 'tourism', 'shop', 'leisure', 'craft', 'office', 'healthcare', 'historic', 'man_made'];
const ANY_VALUE = new Set(['yes', 'no']);      // office=yes for shop=yes is no mix-up: these say nothing about the kind
const NWR = ['node', 'way', 'relation'];
const AREA_TYPE = 3;             // Engine.typeOf of an area (an Overpass area object)
const TYPE_LETTERS = { node: 'n', way: 'w', relation: 'r', rel: 'r', nwr: 'nwr', nw: 'nw', nr: 'nr', wr: 'wr' };
const PLAIN = /^[A-Za-z_][A-Za-z0-9_:]*$/;

/**
 * The hints for a program, by statement line: [{ line, label, text, count, apply }]. `label` is short (the
 * variant), `text` a sentence, `apply` { pattern, replacement } for that line's text (a regex source matching the
 * filter or type as it's usually written; the replacement may use $1), or a list of such (the first that matches
 * once is used), or null. Spends at most `seconds`; finds
 * fewer when they run out.
 */
export function findHints(engine, src, seconds) {
  const hints = [];
  let prev = null;                                   // the statement before, whose result is in ctx now
  let areasIn_ = null;                               // { line, set } of the last statement that put areas into `_`
  const writers = new Map();                         // set name -> the last top-level statement that wrote it
  engine.probe(src, seconds, (st, ctx) => {
    const found = [];
    if (areasIn_ && !holdsAreas(engine, ctx.sets.get('_'))) areasIn_.overwrittenBy ??= prev?.line;
    underscoreOverwritten(engine, st, areasIn_, ctx, found);
    for (const [q, asked] of candidates(st)) {
      areaSetAsInput(engine, q, ctx, st.line, found);
      if (st.kind !== 'union' || q === st.items[0].st) areasNotUsed(engine, q, prev, ctx, st.line, found);   // later items read the item before
      relationsAsAreas(engine, src, q, writers, ctx, st.line, found);
      hintsFor(engine, q, asked, ctx, st.line, found);
    }
    hints.push(...found.slice(0, MAX_HINTS));
    prev = st;
  }, null, (st, ctx) => {                            // after each statement: did it put areas into `_`?
    if ((st.into ?? '_') === '_' && holdsAreas(engine, ctx.sets.get('_'))) areasIn_ = { line: st.line, set: ctx.sets.get('_') };
    if (st.into) writers.set(st.into, st);
  });
  return hints;
}

const SAVED_AREA_SET = 'a';                          // the name the fix gives the area (another if the query uses it)
const HINT_SET = '\u0000hint';                      // a set name no query can write: for counting with the area

/**
 * `(area)` that reads `_` when `_` no longer holds the areas an earlier statement found: in a union every item
 * writes `_` (`( node[…](area); way[…](area); )`: the way query reads the nodes), and so does every statement in
 * between. Counted with those areas; the fix keeps them in a set (`->.a`) and reads that (`(area.a)`).
 */
function underscoreOverwritten(engine, st, areasIn_, ctx, out) {
  if (!areasIn_) return;
  const queries = st.kind === 'query' ? [st] : st.kind === 'union' ? st.items.map(x => x.st).filter(q => q.kind === 'query') : [];
  const readers = queries.filter(q => q.filters.some(f => f.kind === 'inArea' && f.set === '_'));
  // a top-level query reads `_` as it is now; in a union, only the first item does (the others read the item before)
  const wrong = st.kind === 'union' ? readers.filter(q => q !== st.items[0].st || areasIn_.overwrittenBy) : areasIn_.overwrittenBy ? readers : [];
  if (!wrong.length) return;
  const name = ctx.sets.has(SAVED_AREA_SET) ? 'area1' : SAVED_AREA_SET;
  const withAreas = (q) => ({ ...q, filters: q.filters.map(f => (f.kind === 'inArea' && f.set === '_' ? { kind: 'inArea', set: HINT_SET } : f)) });
  ctx.sets.set(HINT_SET, areasIn_.set);
  try {
    for (const q of wrong) {
      const n = engine.query(withAreas(q), ctx).size;
      if (!n) continue;
      const lines = [];
      for (let l = areasIn_.line + 1; l <= q.line; l++) lines.push({ line: l, pattern: '\\(\\s*area\\s*\\)', replacement: `(area.${name})`, optional: true });
      out.push({ line: q.line, label: `area.${name}`, count: n,
        text: `By this line _ no longer holds line ${areasIn_.line}'s area: each statement in between replaced it. ` +
              `Keep the area in a set (->.${name} on line ${areasIn_.line}) and read that, (area.${name}): ${n}.`,
        apply: { edits: [{ line: areasIn_.line, pattern: ';(?=[^;]*$)', replacement: `->.${name};` }, ...lines] } });
    }
  } finally { ctx.sets.delete(HINT_SET); }
}

const holdsAreas = (engine, set) => !!set && [...set].some(r => engine.typeOf(r) === AREA_TYPE);
// Filters through which a query already reads a set or an area (so it isn't ignoring the areas before it)
const READS_SETS = new Set(['inArea', 'areaIds', 'around', 'pivot', 'recurse', 'rel', 'waycount', 'ids']);

/** `nwr[…](.a)` or `nwr.a[…]` where .a holds areas: the same with `(area.a)` instead. */
function areaSetAsInput(engine, q, ctx, line, out) {
  if (q.typeName === 'area') return;
  for (const name of q.inputs) {
    if (!holdsAreas(engine, ctx.sets.get(name))) continue;
    const found = engine.query(q, ctx).size;
    const n = engine.query({ ...q, inputs: q.inputs.filter(x => x !== name), filters: [...q.filters, { kind: 'inArea', set: name }] }, ctx).size;
    if (n <= found) continue;
    const set = '.' + name, esc = escapeRegex(name);
    out.push({ line, label: `area${set}`, count: n,
      text: `${set} holds areas: (${set}) keeps the elements of that set (${found}), (area${set}) searches inside them (${n}).`,
      apply: [{ pattern: `\\(\\s*\\.${esc}\\s*\\)`, replacement: `(area${set})` },                       // nwr[…](.a)
              { pattern: `\\b${q.typeName}\\.${esc}\\b([^;]*);`, replacement: `${q.typeName}$1(area${set});` }] });   // nwr.a[…];
  }
}

/** A query that reads no set right after a statement that found areas: the same inside them. */
function areasNotUsed(engine, q, prev, ctx, line, out) {
  if (!prev || q.typeName === 'area' || q.inputs.length || q.filters.some(f => READS_SETS.has(f.kind))) return;
  const into = prev.into ?? '_';
  if (prev.kind === 'out' || !holdsAreas(engine, ctx.sets.get(into))) return;
  const found = engine.query(q, ctx).size;
  const n = engine.query({ ...q, filters: [...q.filters, { kind: 'inArea', set: into }] }, ctx).size;
  if (n >= found) return;
  const filter = into === '_' ? '(area)' : `(area.${into})`;
  out.push({ line, label: filter, count: n,
    text: `Line ${prev.line} finds an area, but this query doesn't use it and searches all the data (${found}). ` +
          `With ${filter} it searches inside the area (${n}).`,
    apply: { pattern: ';', replacement: `${filter};` } });
}

const RELATION_TYPE = 2;         // Engine.typeOf of a relation

/**
 * `(area)` or `(area.r)` reading a set of relations without areas: Overpass searches only inside areas, so it finds
 * nothing. Counted with the relations' areas (map_to_area); the fix adds `map_to_area` right after the statement
 * that wrote the set. Relations without an area (an unnamed multipolygon) give no hint.
 */
function relationsAsAreas(engine, src, q, writers, ctx, line, out) {
  for (const f of q.filters) {
    if (f.kind !== 'inArea') continue;
    const set = ctx.sets.get(f.set), writer = writers.get(f.set);
    if (!set || !writer || holdsAreas(engine, set) || ![...set].some(r => engine.typeOf(r) === RELATION_TYPE)) continue;
    let areas;
    try { areas = engine.mapToArea(set, ctx); } catch { continue; }            // a relation cut by the saved area's edge
    if (!areas.size) continue;
    const found = engine.query(q, ctx).size;
    ctx.sets.set(HINT_SET, areas);
    let n;
    try { n = engine.query({ ...q, filters: q.filters.map(g => (g === f ? { kind: 'inArea', set: HINT_SET } : g)) }, ctx).size; }
    finally { ctx.sets.delete(HINT_SET); }
    if (!more(n, found)) continue;
    const name = f.set === '_' ? '_' : '.' + f.set;
    const fix = f.set === '_' ? ' map_to_area;' : ` .${f.set} map_to_area->.${f.set};`;
    out.push({ line, label: 'map_to_area', count: n,
      text: `${name} holds relations, and (area${f.set === '_' ? '' : name}) searches only inside areas (${found}). ` +
            `map_to_area after line ${writer.line} turns the relations into their areas (${n}).`,
      apply: { edits: [{ line: writer.line, pattern: nthSemicolon(src, writer), replacement: ';' + fix }] } });
  }
}

/** A regex source matching the `;` that ends statement `st` on its line (counted from the line's start). */
function nthSemicolon(src, st) {
  const lineStart = src.lastIndexOf('\n', st.end - 1) + 1;
  const before = (src.slice(lineStart, st.end - 1).match(/;/g) ?? []).length;
  return `(?<=^(?:[^;]*;){${before}}[^;]*);`;
}

/** [query, the element types it and its siblings ask for] to look at before `st` runs: itself, or a union's
 *  queries that don't read `_` (inside a union `_` is the previous item's result, not known yet). In
 *  `(node[k=v]; way[k=v];)` the node query isn't "nodes only". */
function candidates(st) {
  if (st.kind === 'query') return [[st, TYPE_LETTERS[st.typeName] ?? '']];
  if (st.kind !== 'union') return [];
  const queries = st.items.map(i => i.st).filter(q => q.kind === 'query');
  const same = (a, b) => JSON.stringify([a.inputs, a.filters]) === JSON.stringify([b.inputs, b.filters]);
  return queries.filter(q => !readsDefaultSet(q))
    .map(q => [q, queries.filter(o => same(o, q)).map(o => TYPE_LETTERS[o.typeName] ?? '').join('')]);
}
const readsDefaultSet = (q) => q.inputs.includes('_') || q.filters.some(f => f.set === '_');

/** Adds one query statement's hints to `out`. */
function hintsFor(engine, q, asked, ctx, line, out) {
  const exact = q.filters.filter(f => f.kind === 'eq');
  if (!exact.length) return;
  const count = (variant) => engine.query(variant, ctx).size;
  if (q.typeName === 'area') {
    const name = exact.find(f => f.key === 'name');
    if (name) areaHint(engine, q, name, ctx, line, out);
    return;
  }
  const found = count(q);
  const add = (n, label, text, apply) => { if (more(n, found)) out.push({ line, label, text, count: n, apply }); };
  if ((q.typeName === 'node' || q.typeName === 'way') && !(asked.includes('n') && asked.includes('w'))) {
    const n = count({ ...q, types: NWR, typeName: 'nwr' });
    add(n, 'nwr', `${selector(q)} finds ${found}, with ${q.typeName === 'node' ? 'ways' : 'nodes'} and relations too ` +
        `(nwr) ${n}. Many features are mapped as areas; out center gives them a point.`,
        { pattern: `\\b${q.typeName}\\b(?=\\s*[\\[(.])`, replacement: 'nwr' });
  }
  for (const t of exact) {
    const variants = MAIN_KEYS.includes(t.key) && !ANY_VALUE.has(t.value) ? MAIN_KEYS.filter(k => k !== t.key).map(k => ({ ...t, key: k }))
      : t.key === 'name' ? [{ kind: 're', key: 'name', re: new RegExp(escapeRegex(t.value), 'i'), source: t.value },
                            { ...t, key: 'brand' }]
      : [];
    for (const alt of variants) {
      const n = count({ ...q, filters: q.filters.map(f => (f === t ? alt : f)) });
      const label = filterText(alt);
      add(n, label, `[${filterText(t)}] finds ${found}; [${label}] finds ${n}, with the same other filters.`,
          { pattern: filterPattern(t), replacement: `[${filterQL(alt)}]` });
    }
  }
}

/** For area[name=X] that found no boundary or place: those named exactly X (other filters dropped:
 *  area[admin_level=8][name="City of X"] is level 6), else those whose name contains X. */
function areaHint(engine, q, name, ctx, line, out) {
  const found = [...engine.query(q, ctx)].map(r => engine.elem(r).tags());
  if (found.some(isPlace)) return;
  const what = found.length ? `finds ${found.length} areas, none of them a boundary or place` : 'finds nothing';
  let places = placesNamed(engine, name, ctx), how = `named exactly ${quote(name.value)}`;
  if (!places.length) {
    places = placesNamed(engine, { kind: 're', key: 'name', re: new RegExp(escapeRegex(name.value), 'i') }, ctx);
    how = 'whose name contains it';
  }
  if (!places.length) return;
  places.sort((a, b) => level(a) - level(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
  const listed = places.slice(0, MAX_PLACES).map(placeText).join(', ') +
    (places.length > MAX_PLACES ? ` and ${places.length - MAX_PLACES} more` : '');
  const best = places[0].name;
  out.push({ line, label: quote(best), count: places.length,
    text: `area[name=${quote(name.value)}] ${what}. Boundaries and places ${how}: ${listed}.`,
    apply: best === name.value ? null : { pattern: filterPattern(name), replacement: `[name=${quote(best)}]` } });
}

/** The administrative boundaries and places (as areas) matching a name filter, one per name. */
function placesNamed(engine, nameFilter, ctx) {
  const byName = new Map();
  for (const extra of [{ kind: 'eq', key: 'boundary', value: 'administrative' }, { kind: 'key', key: 'place' }]) {
    const q = { kind: 'query', types: ['area'], typeName: 'area', filters: [nameFilter, extra], inputs: [] };
    for (const r of engine.query(q, ctx)) {
      const t = engine.elem(r).tags();
      if (t.name && !byName.has(t.name)) byName.set(t.name, t);
    }
  }
  return [...byName.values()];
}

// ---- small helpers
const more = (n, found) => (found === 0 ? n > 0 : n >= MIN_RATIO * found && n - found >= MIN_EXTRA);
const isPlace = (t) => t.boundary === 'administrative' || 'place' in t;
const level = (t) => (Number.isFinite(parseInt(t.admin_level, 10)) ? parseInt(t.admin_level, 10) : 99);  // places last
const placeText = (t) => `${t.name} (${t.admin_level ? 'admin_level ' + t.admin_level : 'place=' + (t.place ?? '?')})`;
const quote = (s) => (PLAIN.test(s) ? s : JSON.stringify(s));
/** A tag filter as shown in a hint: k=v, or k~text,i for "names containing it". */
const filterText = (f) => (f.kind === 'eq' ? `${quote(f.key)}=${quote(f.value)}` : `${quote(f.key)}~${quote(f.source)},i`);
/** The same filter as QL to put in the editor (a regex value escaped). */
const filterQL = (f) => (f.kind === 'eq' ? filterText(f) : `${quote(f.key)}~${JSON.stringify(escapeRegex(f.source))},i`);
/** A regex source matching [k=v] as people write it: optional quotes and spaces. */
function filterPattern(f) {
  return `\\[\\s*(["']?)${escapeRegex(f.key)}\\1\\s*=\\s*(["']?)${escapeRegex(f.value)}\\2\\s*\\]`;
}
const selector = (q) => q.typeName + q.filters.filter(f => f.kind === 'eq').map(f => `[${filterText(f)}]`).join('');
