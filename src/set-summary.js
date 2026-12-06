// SPDX-License-Identifier: AGPL-3.0-or-later
// What a set holds, for the editor's popover on a statement's count: how many of each type, what they are in plain
// words (iD's presets, data/presets-en.json: the most specific preset whose tags an element has), and the most
// common tags and keys. Runs in the worker, on the set the engine kept (Engine.keptSet).

const TYPE_NAMES = ['nodes', 'ways', 'relations', 'areas', 'derived'];   // Engine.typeOf: 0-4
const LOOKED_AT_MAX = 50_000;    // elements whose tags are read: enough for the shares, quick on a big set
const TOP = 6;                   // presets, tags and keys listed
// Keys that say little about what a feature is: left out of "most common tags"
const MINOR_KEYS = /^(name|source|addr:|ref|note|fixme|check_date|created_by|wikidata|wikipedia)/;

let presetsByKey = null;         // key -> [{ name, tags, score }], from the first summary on

/** iD's presets, indexed by each preset's keys; wildcard keys (`addr:*`) are left out. */
async function loadPresets() {
  if (presetsByKey) return presetsByKey;
  presetsByKey = new Map();
  let all = {};
  try { all = await (await fetch(new URL('../data/presets-en.json', import.meta.url))).json(); } catch { /* names left out */ }
  for (const p of Object.values(all)) {
    const keys = Object.keys(p.tags ?? {});
    if (!p.name || !keys.length || keys.some(k => k.includes('*'))) continue;
    // more tags is more specific; a fixed value beats `*`
    const score = keys.length * 2 + keys.filter(k => p.tags[k] !== '*').length;
    const entry = { name: p.name, tags: p.tags, score };
    for (const k of keys) {
      if (!presetsByKey.has(k)) presetsByKey.set(k, []);
      presetsByKey.get(k).push(entry);
    }
  }
  return presetsByKey;
}

const ADDRESS_ONLY = 'Address';  // iD's name for features with only addr:* tags (its preset has a wildcard key)
const OTHER = 'other';           // no preset matches: listed last

/** The name of the most specific preset matching `tags`, or null. */
function presetName(tags) {
  let best = null;
  for (const k of Object.keys(tags)) {
    for (const p of presetsByKey.get(k) ?? []) {
      if (best && p.score <= best.score) continue;
      if (Object.entries(p.tags).every(([pk, pv]) => pk in tags && (pv === '*' || tags[pk] === pv))) best = p;
    }
  }
  if (best) return best.name;
  return Object.keys(tags).some(k => k.startsWith('addr:')) ? ADDRESS_ONLY : null;
}

const top = (counts) => [...counts].sort((a, b) => b[1] - a[1]).slice(0, TOP);
const bump = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);

/**
 * { total, types: [[name, n]], lookedAt, untagged, presets: [[name, n]], tags: [[k=v, n]], keys: [[k, n]] }:
 * types count every element; the rest the first LOOKED_AT_MAX in the set's order.
 */
export async function summarize(engine, set) {
  await loadPresets();
  const types = [0, 0, 0, 0, 0];
  const presets = new Map(), tags = new Map(), keys = new Map();
  let lookedAt = 0, untagged = 0;
  for (const r of set) {
    types[engine.typeOf(r)]++;
    if (lookedAt >= LOOKED_AT_MAX) continue;
    lookedAt++;
    const t = engine.elem(r).tags();
    const ks = Object.keys(t);
    if (!ks.length) { untagged++; continue; }
    bump(presets, presetName(t) ?? OTHER);
    for (const k of ks) {
      bump(keys, k);
      if (!MINOR_KEYS.test(k)) bump(tags, `${k}=${t[k]}`);
    }
  }
  return {
    total: set.size, lookedAt, untagged,
    types: TYPE_NAMES.map((name, i) => [name, types[i]]).filter(([, n]) => n),
    presets: [...top([...presets].filter(([name]) => name !== OTHER)), ...(presets.has(OTHER) ? [[OTHER, presets.get(OTHER)]] : [])],
    tags: top(tags), keys: top(keys),
  };
}
