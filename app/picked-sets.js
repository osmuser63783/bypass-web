// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/picked-sets.js: a statement's set, or one element of it, picked in the editor (a count, or the query's
// text): drawn over the dimmed results and shown in the Table and Data tabs, with a way back to the results. Hovering
// previews it on the map. A filter's search region and what a recursion started from are drawn with it.
import { aroundRegion } from "./around.js";
import { button, call, MAP_LIMIT, setStatus } from "./core.js";
import { clearPicked } from "./editor.js";
import { rmap, showTab } from "./map.js";
import { isPicked, recursionText } from "./pick.js";
import { last, showData, showTable } from "./results.js";
import { setName as setRef } from "../src/flow.js";
import { toGeoJSON } from "../ui-map.js";

/** What the editor's picks of worker run `runNo` (run for map view `view`) do: pick(p) shows a pick, preview(p) and
 *  endPreview() show it on the map while hovered, describe(k) says what set k holds. A pick: { k, set, line, only,
 *  region, regionK } (pick.js resolveTarget; a count gives just k and set). */
export function setActions(runNo, view) {
  const summaries = new Map(), sets = new Map();
  const once = (cache, k, f) => {
    if (!cache.has(k)) cache.set(k, f().catch(e => { cache.delete(k); throw e; }));
    return cache.get(k);
  };
  const elements = (k) => once(sets, k, () => call("setElements", { run: runNo, k }));
  return {
    pick: (p) => showSet(elements, view, p),
    preview: (p) => previewSet(elements, view, p),
    endPreview,
    describe: (k) => once(summaries, k, () => call("setSummary", { run: runNo, k })),
  };
}
/** A set picked in the editor as map features: its elements, and its areas by the outlines they were made from
 *  (`@outline`, drawn as search regions). Untagged way nodes count, since the set holds them. */
function pickGeoJSON(elements, outlines = []) {
  const mark = (fc, outline) => fc.features.map(f => ({ ...f, properties: { ...f.properties, "@outline": outline } }));
  const features = [...mark(toGeoJSON(elements, { showUntagged: true, max: MAP_LIMIT }).fc, false),
                    ...mark(toGeoJSON(outlines, { max: MAP_LIMIT }).fc, true)];
  return { type: "FeatureCollection", features: features.map((f, id) => ({ ...f, id })) };
}
const NO_SET = { elements: [], outlines: [] };
const JSON_HEADER = { version: 0.6, generator: "osm-bypass browser" };
/** A pick as map features: the set's elements and area outlines (only the one element if `p.only`), a filter's
 *  search region (outlines, and around's in `fc.around`), and a recursion's input under it, drawn as a
 *  region's source. */
async function pickOf(elements, view, p) {
  const res = p.k === null || p.k === undefined ? NO_SET : await elements(p.k);
  const els = p.only ? res.elements.filter(e => isPicked(e, p.only)) : res.elements;
  const outlines = p.only ? res.outlines.filter(e => isPicked(e, p.only)) : res.outlines;
  const fc = pickGeoJSON(els, outlines);
  if (p.input) {
    const from = await elements(p.input.k);
    const under = asSources(toGeoJSON(from.elements, { showUntagged: true, max: MAP_LIMIT }).fc.features);
    fc.features = [...under, ...fc.features].map((f, id) => ({ ...f, id }));
  }
  if (p.region) {
    const from = p.regionK === null || p.regionK === undefined ? NO_SET : await elements(p.regionK);
    const r = regionFeatures(p.region, from, view);
    fc.features = [...fc.features, ...r.features].map((f, id) => ({ ...f, id }));
    fc.around = r.around;
  }
  return { res, elements: els, outlines, fc };
}
const AREA_PROPS = { "@outline": true, "@geometry": "area" };
const lonLat = ([lat, lon]) => [lon, lat];
const boxRing = ([s, w, n, e]) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
/** A filter's search region (pick.js regionOf) as features drawn like areas, and around's as `around` (around.js);
 *  `from` holds the set it's made of (around a set, areas), `view` the run's map view ({{bbox}}, {{center}}). */
function regionFeatures(region, from, view) {
  const feature = (geometry, props = AREA_PROPS) => ({ type: "Feature", geometry, properties: { ...props } });
  if (region.box || region.view) {
    const box = region.box ?? view?.bbox;
    return { features: box ? [feature({ type: "Polygon", coordinates: [boxRing(box)] })] : [] };
  }
  if (region.poly) return { features: [feature({ type: "Polygon", coordinates: [[...region.poly, region.poly[0]].map(lonLat)] })] };
  if (region.areas) {
    const closedWays = from.elements.filter(e => e.type === "way");
    const { features } = toGeoJSON([...from.outlines, ...closedWays]).fc;
    return { features: features.map(f => ({ ...f, properties: { ...f.properties, ...AREA_PROPS } })) };
  }
  // around: its sources (thin, in the region's colour) and the region within the radius of them
  let sources;
  if (region.set) sources = toGeoJSON(from.elements, { showUntagged: true, max: MAP_LIMIT }).fc.features;
  else {
    const pts = region.center ? (view?.center ? [view.center] : []) : region.points;
    const at = pts.map(lonLat);
    sources = !at.length ? [] : [feature(at.length === 1 ? { type: "Point", coordinates: at[0] } : { type: "LineString", coordinates: at }, {})];
  }
  return { features: asSources(sources), around: aroundRegion(sources, region.around) };
}
/** Features drawn thin in the region colour: what a region or a recursion was made from. */
const asSources = (features) => features.map(f => ({ ...f, properties: { ...f.properties, "@outline": true, "@source": true,
  "@geometry": f.geometry.type.includes("Point") ? "point" : "line" } }));
let picking = 0, previewing = 0;         // the latest pick and preview asked for: an older answer is dropped
async function showSet(elements, view, p) {
  const ask = ++picking;
  let shown;
  try { shown = await pickOf(elements, view, p); }
  catch (e) { setStatus(e.message, "err"); return; }
  if (ask !== picking) return;
  const { res, fc } = shown, any = fc.features.length || fc.around?.fill.features.length;
  rmap.setPick(any ? fc : null);
  if (any) rmap.revealPick(fc);
  const data = p.only ? { ...res, elements: shown.elements, body: JSON.stringify({ ...JSON_HEADER, elements: shown.elements }) } : res;
  if (p.k !== null && p.k !== undefined) { showData(data); showTable(data); }
  const st = setStatus(`Line ${p.line ?? p.set.line} · ${pickName(p, shown)}`);
  if (last) st.appendChild(button("Back to results", backToResults));
  showTab(any || !shown.elements.length ? "map" : "table");
}
/** What a pick shows, for the status line. */
function pickName(p, shown) {
  if (p.region) return regionName(p.region) + (p.set ? ` · ${p.set.count.toLocaleString()} found` : "");
  if (p.only) return elementName(shown, p.only);
  if (!p.input) return setName(p.set, shown.res);
  const { op, set: from, filter } = p.input;
  return `${setRef(p.set.into)} · ${recursionText(op, p.set, from, filter)} (line ${from.line}${from.count ? ", in teal" : ""})`;
}
const setName = (s, res) => `${setRef(s.into)} · ${s.count.toLocaleString()} element${s.count === 1 ? "" : "s"}` +
  (res.elements.length < s.count ? ` · first ${res.elements.length.toLocaleString()} shown` : "") +
  (s.runs > 1 ? ` · last of ${s.runs.toLocaleString()} runs` : "");
/** A search region in words: "within 100 m of .cafes", "inside the map view". */
function regionName(r) {
  if (r.global) return "inside [bbox:], the box the query statements search in";
  if (r.box) return "inside the box";
  if (r.view) return "inside the map view";
  if (r.poly) return "inside the polygon";
  if (r.areas) return `inside the areas of ${setRef(r.areas)}`;
  const of = r.set ? setRef(r.set) : r.center ? "the map centre" : r.points.length === 1 ? "the point" : "the line";
  return `within ${r.around.toLocaleString()} m of ${of}`;
}
/** The picked element as "way 233760765", an area as "area 3601920901 (relation 1920901)". */
function elementName(p, only) {
  const e = p.elements[0], o = p.outlines[0];
  if (!e) return `${only.id} isn't in this set`;
  return `${e.type} ${e.id}` + (o ? ` (${o.type} ${o.id})` : "");
}
async function previewSet(elements, view, p) {
  const ask = ++previewing;
  let shown;
  try { shown = await pickOf(elements, view, p); } catch (e) { return; }
  if (ask !== previewing) return;
  const { fc } = shown;
  rmap.previewPick(fc.features.length || fc.around?.fill.features.length ? fc : null);
}
function endPreview() { previewing++; rmap.previewPick(null); }
/** No pick on the map or in the editor (a new run's results replace the sets it came from). */
export function dropPick() { picking++; endPreview(); rmap.setPick(null); clearPicked(); }
let resultStatus = null;                 // { text, cls }: the status line of the last run's results, to go back to them
export function keepResultStatus(text, cls) { resultStatus = { text, cls }; }
function backToResults() {
  if (!last || !resultStatus) return;
  dropPick();
  showData(last); showTable(last);
  setStatus(resultStatus.text, resultStatus.cls);
}
