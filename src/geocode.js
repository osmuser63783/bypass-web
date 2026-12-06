// SPDX-License-Identifier: AGPL-3.0-or-later
// Overpass Turbo's geocoding shortcuts ({{geocodeArea:…}}, {{geocodeCoords:…}}, {{geocodeId:…}},
// {{geocodeBbox:…}}) answered from the saved data instead of Nominatim: a port of the Geocoder in
// osm_bypass/turbo.py. Exact (case-insensitive) name matches, ranked roughly as Nominatim would: places
// linked to their boundary, a country, importance (population), Wikipedia presence, admin level, size.

import { latFromY, lonFromX } from './bundle.js';
import { F_DUPLICATE } from './tes.js';
import { INSIDE, OUTSIDE } from './areas.js';
import { forEachInBox } from './spatial.js';
import { Unsupported, WAY_AREA_OFFSET, REL_AREA_OFFSET } from './engine.js';

export const NAME_KEYS = ['name', 'name:en', 'int_name', 'official_name', 'short_name', 'alt_name', 'loc_name'];
const PLACE_RANK = { continent: 0, country: 1, state: 2, region: 3, province: 3, county: 4, district: 5, municipality: 5,
  city: 6, borough: 7, town: 7, suburb: 8, quarter: 9, village: 9, neighbourhood: 10, hamlet: 10, locality: 11 };
const TYPE = ['node', 'way', 'relation'];
const TOWNS = new Set(['city', 'town']);                 // an area holding one of the same name ranks below it (São Paulo)
const SETTLEMENTS = new Set(['city', 'town', 'village']);
const COUNTRY_LEVEL = 3;                                 // admin_level 2 or place=country: before settlements
// Importance (turbo.py _importance): log10 of the population (the place's or its linked node's or boundary's, the
// larger), else a guess from the place class or admin level (low: a city without a population tag is a small one);
// a national capital counts ten times, a settlement three times, a match on a name key after name:en a tenth.
const GUESS_PLACE = { continent: 9, country: 7, state: 6.3, region: 5.7, province: 5.7, county: 5, district: 4.5,
  municipality: 4.5, city: 4.5, borough: 4.2, town: 3.7, suburb: 3.7, quarter: 3.5, village: 2.7, neighbourhood: 3,
  island: 3, hamlet: 2, city_block: 1.5, isolated_dwelling: 1, farm: 1, locality: 1, islet: 0.5 };
const GUESS_LEVEL = { 2: 7, 3: 6.5, 4: 6.3, 5: 5.7, 6: 5.2, 7: 4.5, 8: 3.5, 9: 3 };
const NEAR_POPULATION = Math.log10(1.25);               // an area this close in population stands for a city node
const DASH = /\s*[-‐‑‒–—]\s*/;                          // "Tel Aviv-Yafo": Tel Aviv if no place has the whole name

const title = (s) => s.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());   // Python str.title()
const coord = (v, limit) => Math.max(-limit, Math.min(limit, Number(v))).toFixed(7);
const jsNumber = (v) => String(Number(v.toFixed(7)));
/** A name's words, lower case without accents or punctuation (geocoding/text.py key, without abbreviations). */
const nameKey = (s) => String(s).replace(/ß|ẞ/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');

/** A population tag's number ("3,477,497", "12000 (2020)"), or null (turbo.py _population). */
function population(v) {
  const m = v === undefined ? null : /^\s*(\d[\d,.' ]*)/.exec(String(v));
  const d = m ? m[1].replace(/\D/g, '') : '';
  return d && Number(d) > 0 ? Number(d) : null;
}

function adminLevel(tg) {
  return tg.admin_level !== undefined && /^\s*[-+]?\d+\s*$/.test(tg.admin_level) ? parseInt(tg.admin_level, 10) : 99;
}

/** Admin level, or the level a place class stands at (city 8): for ranking (turbo.py _level). */
function level(tg) {
  const prank = tg.place !== undefined ? (PLACE_RANK[tg.place] ?? 50) + 2 : 52;
  return tg.boundary === 'administrative' ? Math.min(adminLevel(tg), prank) : prank;
}

export class Geocoder {
  /** `areaName`: the open saved area's, for the message when a name isn't in it. */
  constructor(engine, { areaName = null } = {}) {
    this.e = engine; this.cache = new Map(); this.areaName = areaName;
    this.linked = new Map();          // boundary -> the place node it stands for
    this.boundaryOf = new Map();      // place node -> its boundary
    this.labelOf = new Map();         // place node -> another boundary that has it as label (an electoral ward)
    this.tiers = new Map();           // ref -> first name key that matched (0: name)
    this.factCache = new Map();       // ref -> { pop, capital, names }
    this.holderCache = new Map();     // place node -> administrative areas holding it
  }

  variants(s) {
    const out = [];
    for (const v of [s, title(s), s.toLowerCase(), s.toUpperCase(), s.slice(0, 1).toUpperCase() + s.slice(1)]) if (!out.includes(v)) out.push(v);
    return out;
  }

  tagsOf(r) { return Object.fromEntries(this.e.tags(r)); }

  /** Features with tag k = v exactly (canonical refs). */
  withTag(k, v) {
    const e = this.e, out = [];
    e.store.index();
    for (const t of e.store.slots) {
      const kc = t.code(k), vc = t.code(v);
      if (kc < 0 || vc < 0) continue;
      for (let i = 0; i < t.n; i++) if (!(t.flags[i] & F_DUPLICATE) && t.value(i, kc) === vc) out.push(e.store.ref(t, i));
    }
    return out;
  }

  candidates(name) {
    const key = name.toLowerCase();
    if (this.cache.has(key)) return this.cache.get(key);
    const e = this.e, found = new Map();
    NAME_KEYS.forEach((k, tier) => {               // every key counts: 東京都 is Tokyo in name:en (turbo.py _indexed)
      for (const v of this.variants(name)) {
        if (v.includes('"') || v.includes('\\')) continue;
        for (const r of this.withTag(k, v)) {
          if (String(e.tag(r, k)).trim().toLowerCase() !== key) continue;
          found.set(r, r);
          if (!this.tiers.has(r)) this.tiers.set(r, tier);
        }
      }
    });
    // a place node that is the label/admin_centre of a boundary stands for that boundary; not for a statistical
    // or historic one that has it as label (Cambridge, England in "East of England")
    for (const r of [...found.values()]) {
      if (e.typeOf(r) !== 0 || e.tag(r, 'place') === undefined) continue;
      for (const p of e.parentRelations(r)) {
        if (e.tag(p, 'boundary') === undefined || !this.linkedPlace(p, r)) continue;
        if (e.tag(p, 'boundary') === 'administrative' || e.tag(p, 'place') !== undefined) {
          found.set(p, p); this.linked.set(p, r);
          if (!this.boundaryOf.has(r)) this.boundaryOf.set(r, p);
          if (!this.tiers.has(p)) this.tiers.set(p, this.tiers.get(r));
        } else if (!this.labelOf.has(r) && e.tileOf(p).isArea(e.indexOf(p))) this.labelOf.set(r, p);
      }
    }
    const res = [...found.values()];
    this.cache.set(key, res);
    return res;
  }

  /** Nominatim links a place node to a boundary that has it as label, or as admin_centre of the same place. */
  linkedPlace(rel, node) {
    const e = this.e, t = e.tileOf(rel), i = e.indexOf(rel), nid = e.idOf(node);
    for (const m of e.memberRefs(t, i)) {
      if (e.typeOf(m.ref) !== 0 || e.idOf(m.ref) !== nid) continue;
      if (m.role === 'label') return true;
      if (m.role === 'admin_centre') {
        const wr = e.tag(rel, 'wikidata'), wn = e.tag(node, 'wikidata');
        if (wr !== undefined && wr === wn) return true;
        const rn = String(e.tag(rel, 'name') ?? '').toLowerCase(), nn = String(e.tag(node, 'name') ?? '').toLowerCase();
        if (nn && rn.includes(nn)) return true;
      }
    }
    return false;
  }

  /** Size of an area feature (0 for points and lines), for ranking only. */
  size(r) {
    const e = this.e, type = e.typeOf(r);
    if (type === 0) return 0;
    const t = e.tileOf(r), i = e.indexOf(r);
    if (!t.isArea(i)) return 0;
    const p = e.polygon(r);
    return p ? p.area() : 0;
  }

  /** { pop, capital, names } from a feature's tags (turbo.py _facts_of). */
  facts(r) {
    let f = this.factCache.get(r);
    if (f === undefined) {
      const tg = this.tagsOf(r);
      const capital = tg.capital !== undefined ? ['yes', '2'].includes(String(tg.capital))
        : this.e.typeOf(r) === 0 && tg.place !== undefined && String(tg.admin_level) === '2';
      const names = new Set(NAME_KEYS.filter(k => tg[k] !== undefined).map(k => String(tg[k]).toLowerCase()));
      f = { pop: population(tg.population), capital, names };
      this.factCache.set(r, f);
    }
    return f;
  }

  other(r) { return this.linked.get(r) ?? this.boundaryOf.get(r); }

  /** log10 of the population, else a guess; +1 a national capital, +0.5 a settlement, -1 a later name key. */
  importance(r) {
    const e = this.e, tg = this.tagsOf(r);
    if (tg.boundary !== 'administrative' && tg.place === undefined) return 0;
    const other = this.other(r), f = this.facts(r), o = other !== undefined ? this.facts(other) : null;
    const pop = o ? Math.max(f.pop ?? 0, o.pop ?? 0) : f.pop;
    const kind = tg.place ?? (other !== undefined ? e.tag(other, 'place') : undefined);
    let score = pop ? Math.log10(pop) : (GUESS_PLACE[kind] || (GUESS_LEVEL[level(tg)] ?? 2.5));
    if (f.capital || (o && o.capital)) score += 1;
    if (SETTLEMENTS.has(kind)) score += 0.5;
    if ((this.tiers.get(r) ?? 0) >= 2) score -= 1;      // name:en counts as name (Suomi / Finland)
    return score;
  }

  /** One of the place's names (or its linked node's or boundary's) is `name`, accents and all (Münster). */
  spelled(r, name) {
    const q = name.trim().toLowerCase(), other = this.other(r);
    return [r, other].some(x => x !== undefined && this.facts(x).names.has(q));
  }

  rank(r, importance, name) {
    const e = this.e, tg = this.tagsOf(r);
    const wiki = tg.wikidata !== undefined || tg.wikipedia !== undefined ? 0 : 1;
    const cls = tg.boundary === 'administrative' || tg.place !== undefined ? 0 : 1;
    const lvl = level(tg), type = e.typeOf(r);
    // a country before a same-name settlement (Togo before the town with name:en Togo; turbo.py _rank)
    const spelled = name === undefined || /^[\x00-\x7f]*$/.test(name) || this.spelled(r, name) ? 0 : 1;
    return [cls, lvl <= COUNTRY_LEVEL ? 0 : 1, spelled, -importance, wiki, lvl, type === 0 ? 0 : -this.size(r),
      type === 2 ? 0 : 1, e.idOf(r)];
  }

  /** Ranked; an area holding a same-name city or town comes just after it: São Paulo the city before the state.
   *  Not the city's own boundary, a country, or an area that is a city or town itself (turbo.py _ordered). */
  ordered(cands, name) {
    const e = this.e, score = new Map(cands.map(r => [r, this.importance(r)]));
    for (const s of cands) {
      const town = e.typeOf(s) === 0 ? s : this.linked.get(s);
      if (town === undefined || !TOWNS.has(e.tag(town, 'place'))) continue;
      const own = this.boundaryOf.get(town), mine = score.get(s), holders = this.holders(town);
      for (const a of cands) {
        if (a === s || a === own || !holders.has(a) || score.get(a) < mine) continue;
        const tg = this.tagsOf(a);
        if (level(tg) > COUNTRY_LEVEL && !TOWNS.has(tg.place)) score.set(a, mine - 0.01);
      }
    }
    const keys = new Map(cands.map(r => [r, this.rank(r, score.get(r), name)]));
    return [...cands].sort((a, b) => cmp(keys.get(a), keys.get(b)));
  }

  /** The administrative areas around a feature's point (canonical refs; for an area, it may be among them). */
  holders(node) {
    let out = this.holderCache.get(node);
    if (out !== undefined) return out;
    const e = this.e, [x, y] = this.point(node);
    out = new Set();
    e.store.index();
    for (const t of e.store.slots) {
      forEachInBox(t, { minX: x, minY: y, maxX: x, maxY: y }, (i) => {
        if (i < t.wayStart || !t.isArea(i)) return;
        const r = e.canon(e.store.ref(t, i));
        if (out.has(r) || e.tag(r, 'boundary') !== 'administrative') return;
        const b = e.box(r);
        if (!b || x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return;
        const poly = e.polygon(r);
        if (poly && poly.pointPos(x, y) !== OUTSIDE) out.add(r);
      });
    }
    this.holderCache.set(node, out);
    return out;
  }

  /** Names of the administrative areas holding a feature, largest first; for an area, only those whose bounds hold
   *  its bounds (its point may lie in a ward of its own). For the map's place search (turbo.py _regions). */
  regions(r) {
    const b = this.e.box(r);
    const holds = (a) => {
      const o = this.e.box(a);
      return !b || (o.minX <= b.minX && o.minY <= b.minY && o.maxX >= b.maxX && o.maxY >= b.maxY);
    };
    return [...this.holders(r)].filter(a => a !== r && holds(a) && this.e.tag(a, 'name') !== undefined)
      .sort((a, b) => adminLevel(this.tagsOf(a)) - adminLevel(this.tagsOf(b))).map(a => this.e.tag(a, 'name'));
  }

  /** The administrative area for a place node no boundary links to (turbo.py _area_of): one holding it with the
   *  node's name or the name looked for at the start of a word (København in "Københavns Kommune"), or, a
   *  municipality or larger, with a population within a quarter of the node's (Canberra); else a ward that has
   *  the node as label. */
  areaOf(node, name) {
    const e = this.e, keys = [name, e.tag(node, 'name') ?? ''].map(nameKey).filter(Boolean);
    const wd = e.tag(node, 'wikidata'), pop = population(e.tag(node, 'population'));
    let best = null;
    for (const a of this.holders(node)) {
      const tg = this.tagsOf(a), apop = population(tg.population);
      const near = pop && apop ? Math.abs(Math.log10(apop / pop)) : 9, lvl = adminLevel(tg);
      const named = NAME_KEYS.some(k => tg[k] !== undefined
        && keys.some(q => (' ' + nameKey(tg[k])).includes(' ' + q)));
      if (!named && (near > NEAR_POPULATION || lvl > 8)) continue;
      const known = near < 9;
      const key = [wd !== undefined && tg.wikidata === wd ? 0 : 1, named && known ? 0 : known ? 1 : 2, near,
        lvl > 8 ? 1 : 0, this.size(a)];
      if (best === null || cmp(key, best[0]) < 0) best = [key, a];
    }
    return best !== null ? best[1] : this.labelOf.get(node) ?? null;
  }

  /** "Kreuzberg, Berlin": candidates for the first part that lie in an area of each further part.
   *  Returns [the name looked for, candidates ranked]. */
  qualified(instr) {
    const parts = instr.split(',').map(p => p.trim()).filter(Boolean);
    if (!parts.length) return ['', []];
    let name = parts[0], cands = this.candidates(name);
    const isPlace = (r) => this.e.tag(r, 'boundary') === 'administrative' || this.e.tag(r, 'place') !== undefined;
    const head = name.split(DASH)[0].trim();
    if (head && head !== name && !cands.some(isPlace)) {
      const shorter = this.candidates(head);        // "Tel Aviv-Yafo": Tel Aviv
      if (shorter.some(isPlace)) { name = head; cands = shorter; }
    }
    for (const q of parts.slice(1)) {
      const outer = this.candidates(q).filter(a => this.e.typeOf(a) !== 0).map(a => [a, this.e.polygon(a)]).filter(([, g]) => g);
      if (!outer.length) return [name, []];
      // inside another area, not itself ("Durham, County Durham": turbo.py _qualified)
      cands = cands.filter(c => { const p = this.point(c); return outer.some(([a, g]) => a !== c && g.pointPos(p[0], p[1]) === INSIDE); });
    }
    return [name, this.ordered(cands, name)];
  }

  /** A point of the feature (an interior point for areas). */
  point(r) {
    const e = this.e;
    if (e.typeOf(r) === 0) return e.point(r);
    const poly = e.tileOf(r).isArea(e.indexOf(r)) ? e.polygon(r) : null;
    const b = e.box(r);
    if (poly && b) {                                   // midpoint of the first inside stretch on the middle line
      const y = (b.minY + b.maxY) / 2;
      const xs = [];
      for (const ring of poly.rings) for (let k = 0; k + 1 < ring.length; k++) {
        const [x1, y1] = ring[k], [x2, y2] = ring[k + 1];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
      }
      xs.sort((a, c) => a - c);
      if (xs.length >= 2) return [(xs[0] + xs[1]) / 2, y];
    }
    const q = e.parts(r)[0];
    return q && q.n ? [q.xy[2 * q.s], q.xy[2 * q.s + 1]] : [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }

  best(instr, areasOnly) {
    const [name, cands] = this.qualified(instr);
    for (const c of cands) {
      if (areasOnly && this.e.typeOf(c) === 0) {
        if (this.e.tag(c, 'place') !== undefined && !this.boundaryOf.has(c)) {
          const a = this.areaOf(c, name);             // København: Københavns Kommune
          if (a !== null) return a;
        }
        continue;
      }
      return c;
    }
    return null;
  }

  /** The text a shortcut expands to; notes say which object was chosen. */
  shortcut(kind, instr, notes) {
    const e = this.e;
    const f = this.best(instr, kind === 'geocodeArea');
    if (f === null) throw new Unsupported(`{{${kind}:${instr}}}: no object named “${instr}” in ${this.areaName ? `${this.areaName}, the open saved area` : 'the saved area'}`);
    const typ = TYPE[e.typeOf(f)], id = e.idOf(f), name = e.tag(f, 'name');
    notes.push(`{{${kind}:${instr}}} is ${typ} ${id}${name ? ` (${name})` : ''}, found in the saved area.`);
    if (kind === 'geocodeId') return `${typ}(${id})`;
    if (kind === 'geocodeArea') return typ === 'way' ? `area(id:${WAY_AREA_OFFSET + id},${id})` : `area(id:${REL_AREA_OFFSET + id})`;
    const b = e.box(f);
    const s = latFromY(b.minY), w = lonFromX(b.minX), n = latFromY(b.maxY), ea = lonFromX(b.maxX);
    if (kind === 'geocodeBbox') return [coord(s, 90), coord(w, 180), coord(n, 90), coord(ea, 180)].join(',');
    const anchor = typ === 'node' ? f : typ === 'relation' ? this.linked.get(f) ?? null : null;
    if (anchor !== null) { const [x, y] = e.point(anchor); return `${jsNumber(latFromY(y))},${jsNumber(lonFromX(x))}`; }
    return `${jsNumber((s + n) / 2)},${jsNumber((w + ea) / 2)}`;
  }
}

function cmp(a, b) {
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  return 0;
}
