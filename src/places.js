// SPDX-License-Identifier: AGPL-3.0-or-later
// The names in the open saved area, for the page: places for the editor's geocode shortcuts, and every name for the map's
// place search, while typing and looked up. Only the worker uses it.

import { Geocoder, NAME_KEYS } from './geocode.js';
import { Incomplete } from './engine.js';
import { F_DUPLICATE, TYPES } from './tes.js';

// places and boundaries: what the editor offers, and the place search first
const PLACES_QUERY = '(nwr[place][name]; relation[boundary=administrative][name];);';
const PLACES_SECONDS = 5;
const LIMIT = 12;
const WITH_NAMES = 6;             // places suggested at the top of the place search, when other names match too
const RESOLVED_MAX = 40;          // names resolved per suggestion (each like the shortcut: a lookup by name)
const CONTAINS_FROM = 3;          // letters typed before names that only contain them are offered (2: France for "ce")
// Places by size, for ordering (a boundary's rank is its admin_level, so countries and states come first)
const PLACE_RANK = ['country', 'state', 'region', 'province', 'county', 'city', 'municipality', 'town', 'borough',
  'suburb', 'quarter', 'village', 'neighbourhood', 'hamlet', 'locality', 'isolated_dwelling'];
const FIND_LIMIT = 20;            // the place search: places listed for one name
const STREET_GAP_M = 300;         // pieces of one name nearer than this to each other are one street
// what the place search says an object is when it isn't a place: its first main tag of these
const KIND_KEYS = ['amenity', 'shop', 'tourism', 'railway', 'public_transport', 'aeroway', 'leisure', 'historic', 'natural',
  'highway', 'building', 'landuse', 'waterway', 'man_made', 'office', 'craft', 'route'];

export class Places {
  #engine; #meta;
  #places = null;                  // [{ name, kind, rank }]: places and boundaries, listed on first use, as are #names
  #names = null;                   // otherNames()
  #geo = null;                     // a Geocoder kept for suggestions
  /** `meta`: the saved area's, for the boxes the user loaded. */
  constructor(engine, meta) { this.#engine = engine; this.#meta = meta; }

  #list() {
    if (this.#places) return this.#places;
    const engine = this.#engine, found = new Map();
    engine.sync();
    engine.probe(PLACES_QUERY, PLACES_SECONDS, () => {}, (ctx) => {
      for (const r of ctx.sets.get('_') ?? []) {
        const t = engine.elem(r).tags();
        if (!t.name || found.has(t.name)) continue;
        const level = Number(t.admin_level);
        const kind = t.boundary === 'administrative' ? (level ? `admin_level ${level}` : 'boundary') : t.place;
        found.set(t.name, { name: t.name, lower: t.name.toLowerCase(), kind, rank: t.place ? PLACE_RANK.indexOf(t.place) >>> 0 : level || 99 });
      }
    });
    return this.#places = [...found.values()].sort((a, b) => a.rank - b.rank || a.name.length - b.name.length);
  }

  /**
   * For the geocode shortcuts (`kind`: geocodeArea, geocodeId, geocodeBbox, geocodeCoords): names of places and
   * administrative boundaries that start with `prefix` (then, from CONTAINS_FROM letters, those containing it), as
   * [name, kind, partly], boundaries by level and places by size first. Each name is resolved as the shortcut would
   * resolve it (Geocoder.best), and kept only if the result is usable here (placeUse): those that are, then those only
   * partly loaded (`partly` true).
   */
  suggest({ prefix = '', kind = 'geocodeArea', limit = LIMIT }) {
    const matches = matching(this.#list(), prefix);
    this.#geo ??= new Geocoder(this.#engine);
    const usable = [], partly = [], boxes = this.#meta.boxes ?? [];
    for (const x of matches.slice(0, RESOLVED_MAX)) {
      if (usable.length >= limit) break;
      const f = this.#geo.best(x.name, kind === 'geocodeArea');
      const use = f === null ? null : placeUse(this.#engine, boxes, f, kind);
      if (use === 'usable') usable.push([x.name, x.kind, false]);
      else if (use === 'partly') partly.push([x.name, x.kind, true]);
    }
    return [...usable, ...partly].slice(0, limit);
  }

  /**
   * For the place search while typing: the names it finds, as [name, kind, is] (kind and is as find's, of most objects
   * with the name): the places first, then every other name, those of most objects first.
   */
  suggestAny({ prefix = '', limit = LIMIT }) {
    const places = this.suggest({ prefix, kind: 'geocodeBbox', limit }).map(([name, kind]) => [name, kind, 'place']);
    this.#names ??= otherNames(this.#engine.store, new Set(this.#list().map(x => x.name)));
    const named = matching(this.#names, prefix).slice(0, limit);
    const shown = places.slice(0, Math.max(WITH_NAMES, limit - named.length));
    return [...shown, ...named.map(x => [x.name, x.kind, x.is])].slice(0, limit);
  }

  /**
   * For the place search: the objects a geocode shortcut would pick from for `text` (Geocoder.qualified), best first, as
   * { name, kind, bbox: [s, w, n, e], regions, is }: kind and is as kindOf's, regions the administrative areas holding
   * it, largest first (Geocoder.regions). A street's pieces are one object (joinStreets), with the kind most of them have.
   */
  find(text, limit = FIND_LIMIT) {
    const e = this.#engine;
    e.sync();
    const geo = new Geocoder(e), out = [];
    let [, cands] = geo.qualified(text);
    if (!cands.length && text.includes(',')) cands = geo.ordered(geo.candidates(text), text);       // a comma in the name itself
    const isStreet = (r) => e.typeOf(r) === 1 && e.tag(r, 'highway') !== undefined;
    const same = new Set(cands);                        // a place node standing for a boundary listed too is that place twice
    const streets = new Map(joinStreets(e, cands.filter(isStreet)).map(st => [st.refs[0], st]));
    const listed = cands.filter(c => (isStreet(c) ? streets.has(c) : !same.has(geo.boundaryOf.get(c))));
    for (const r of listed.slice(0, limit)) {
      const street = streets.get(r), b = street?.box ?? e.wsen(r);
      if (!b) continue;
      const { kind, is } = street ? { kind: commonest(street.refs.map(x => kindOf(new Map(e.tags(x)), 1).kind)), is: 'street' }
        : kindOf(new Map(e.tags(r)), e.typeOf(r));
      out.push({ name: e.tag(r, 'name') ?? text, kind, bbox: [b[1], b[0], b[3], b[2]], regions: geo.regions(r), is });
    }
    return out;
  }
}

/** Of a list of names, those starting with `prefix`, then (from CONTAINS_FROM letters) those only containing it. */
function matching(list, prefix) {
  const p = prefix.trim().toLowerCase(), starts = list.filter(x => x.lower.startsWith(p));
  return p.length < CONTAINS_FROM ? starts : [...starts, ...list.filter(x => !x.lower.startsWith(p) && x.lower.includes(p))];
}

/**
 * Whether a feature a geocode shortcut resolved to can be used in the open saved area: 'usable', 'partly' (an area
 * whose relation has members in tiles that aren't loaded: the query would stop with "reaches beyond the saved area")
 * or null (nowhere near the boxes the user loaded: a big boundary or a sparse place carried by the coarse tiles, with
 * none of its data here).
 */
function placeUse(engine, boxes, f, kind) {
  const [w, s, e, n] = engine.wsen(f) ?? [];
  if (w === undefined) return null;
  // an imported file has no boxes: all of it was loaded
  if (boxes.length && !boxes.some(b => w <= b[2] && e >= b[0] && s <= b[3] && n >= b[1])) return null;
  if (kind !== 'geocodeArea') return 'usable';
  try { engine.requireComplete(f); } catch (err) { if (err instanceof Incomplete) return 'partly'; throw err; }
  return 'usable';
}

/** What the place search says an object is, from its tags (a Map) and type (0 node, 1 way, 2 relation): { kind: the place,
 *  "admin_level N", "boundary", a main tag (KIND_KEYS) or the type, is: 'place', 'street' or null }. */
function kindOf(tags, type) {
  const place = tags.get('place'), boundary = tags.get('boundary'), level = tags.get('admin_level');
  const street = type === 1 && tags.has('highway'), main = street ? 'highway' : KIND_KEYS.find(k => tags.has(k));
  return { kind: place ?? (boundary === 'administrative' && level ? `admin_level ${level}` : boundary ? 'boundary'
      : main ? `${main}=${tags.get(main)}` : TYPES[type]),
    is: place !== undefined || boundary === 'administrative' ? 'place' : street ? 'street' : null };
}
/** The tags of an entry of a tile's tag table, as a Map. */
function tableTags(t, tab) {
  const tags = new Map();
  for (let k = 2 * t.tagOff[tab], end = 2 * t.tagOff[tab + 1]; k < end; k += 2) tags.set(t.strs[t.tagKV[k]], t.strs[t.tagKV[k + 1]]);
  return tags;
}
/** Every name the geocoder looks up (NAME_KEYS) in a store but `except`: [{ name, lower, kind, is, n }], n objects having
 *  it, most first, then the shorter. Objects of a tile share tag tables, so each table is read once per type. */
function otherNames(store, except) {
  const names = new Map();                             // name -> kind -> { kind, is, n }
  const add = (name, { kind, is }, n) => {
    if (!names.has(name)) names.set(name, new Map());
    const kinds = names.get(name);
    if (kinds.has(kind)) kinds.get(kind).n += n; else kinds.set(kind, { kind, is, n });
  };
  for (const t of store.slots) {
    const perTable = new Map();
    for (let i = 0; i < t.n; i++) {
      if (t.flags[i] & F_DUPLICATE) continue;
      const key = t.tagTab[i] * TYPES.length + t.typeOf(i);
      perTable.set(key, (perTable.get(key) ?? 0) + 1);
    }
    for (const [key, n] of perTable) {
      const tags = tableTags(t, Math.floor(key / TYPES.length));
      const own = new Set(NAME_KEYS.filter(k => tags.has(k)).map(k => String(tags.get(k)).trim())
        .filter(v => v && !except.has(v) && !/["\\]/.test(v)));              // the geocoder can't look up a name with " or \
      const what = own.size ? kindOf(tags, key % TYPES.length) : null;
      for (const name of own) add(name, what, n);
    }
  }
  return [...names].map(([name, kinds]) => {
    const all = [...kinds.values()], top = all.reduce((a, b) => (b.n > a.n ? b : a));
    return { name, lower: name.toLowerCase(), kind: top.kind, is: top.is, n: all.reduce((a, x) => a + x.n, 0) };
  }).sort((a, b) => b.n - a.n || a.name.length - b.name.length);
}
/** The most frequent of some texts. */
function commonest(texts) {
  const n = new Map();
  for (const t of texts) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}
/** Ways of one name as streets: [{ refs, box: [w, s, e, n] }], in the order of their first piece. Pieces belong together
 *  when their boxes are within STREET_GAP_M, directly or through others. */
function joinStreets(engine, refs) {
  let streets = [];
  for (const r of refs) {
    const box = engine.wsen(r);
    if (!box) continue;
    const dy = STREET_GAP_M / 111_000, dx = dy / Math.cos(box[1] * Math.PI / 180);
    const near = ([w, s, e, n]) => w - dx <= box[2] && box[0] <= e + dx && s - dy <= box[3] && box[1] <= n + dy;
    const touching = streets.filter(st => st.boxes.some(near));
    const into = touching[0] ?? { refs: [], boxes: [] };
    if (!touching.length) streets.push(into);
    for (const st of touching.slice(1)) { into.refs.push(...st.refs); into.boxes.push(...st.boxes); }
    if (touching.length > 1) streets = streets.filter(st => st === into || !touching.includes(st));
    into.refs.push(r);
    into.boxes.push(box);
  }
  return streets.map(({ refs: pieces, boxes }) => ({ refs: pieces, box: boxes.reduce((a, b) =>
    [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) }));
}
