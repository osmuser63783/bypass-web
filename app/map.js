// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/map.js: The map (ui-map.js), the tabs, and the open saved area in the header and on the map.
// An ES module, loaded through app/main.js; it imports what it uses from the other modules and ui-map.js.
import { call, daysOld, esc, fmtBytes, fmtDate, fmtDay, LS, srcLabel, updateDue } from "./core.js";
import { cm } from "./editor.js";
import { addNote } from "./notes.js";
import { BASEMAPS, DEFAULT_BASEMAP, ResultMap } from "../ui-map.js";
import { allCovered, cellOf, mostlyCovered } from "./near.js";

// ---- map (ui-map.js: MapLibre with a vector basemap)
function savedView() {
  try { const v = JSON.parse(LS.get("view", "")); return v && v.z >= 3 ? v : null; } catch (e) { return null; }
}
// a first visit (or a saved view zoomed out past 3) opens on one of these places, picked at random, instead of
// the whole world (where Run would offer the planet). Each is mapped in detail and on another continent. The map
// opens zoomed so that all of it lies inside a box FIRST_VIEW_HALF_KM around the place, whatever the screen's
// size: Run's download for that box is 14–26 MB (planet bundle, November 2026), about zoom 13 on a desktop.
const FIRST_PLACES = [                   // [lat, lng]
  [-6.8160, 39.2800],                    // Dar es Salaam, Kariakoo
  [35.6600, 139.7000],                   // Tokyo, Shibuya
  [-37.8140, 144.9630],                  // Melbourne, the city centre
  [45.5230, -73.5800],                   // Montréal, Le Plateau
  [-34.9050, -56.1850],                  // Montevideo, Centro
];
const FIRST_VIEW_HALF_KM = 3;
const KM_PER_DEGREE = 111.32;            // of latitude, and of longitude at the equator
const WORLD_PX_AT_ZOOM_0 = 512;          // MapLibre draws the world 512 px wide (and 512 px tall, in Mercator) at zoom 0
const NO_SIZE_ZOOM = 13;                 // a page opened with no size yet (log2(0) would zoom out to the world)
const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));   // radians; the world is 2π tall
/** The zoom at which the whole map element fits in a box halfKm around [lat, lng]. */
function zoomInside([lat, lng], halfKm, el) {
  const wPx = el.clientWidth || window.innerWidth, hPx = el.clientHeight || window.innerHeight;
  if (!(wPx > 0 && hPx > 0)) return NO_SIZE_ZOOM;
  const dLat = halfKm / KM_PER_DEGREE, dLng = dLat / Math.cos(lat * Math.PI / 180);
  const zx = Math.log2(wPx / WORLD_PX_AT_ZOOM_0 * 360 / (2 * dLng));
  const zy = Math.log2(hPx / WORLD_PX_AT_ZOOM_0 * 2 * Math.PI / (mercY(lat + dLat) - mercY(lat - dLat)));
  return Math.max(zx, zy);
}
const sv = savedView();
const mapEl = document.getElementById("map");
const firstPlace = FIRST_PLACES[Math.floor(Math.random() * FIRST_PLACES.length)];
const first = sv ? null : { center: firstPlace, zoom: zoomInside(firstPlace, FIRST_VIEW_HALF_KM, mapEl) };
const rmap = new ResultMap(mapEl, {
  basemap: LS.get("basemap", DEFAULT_BASEMAP), center: sv ? [sv.lat, sv.lng] : first.center, zoom: sv ? sv.z : first.zoom,
  onError: (m) => { if (!/Failed to fetch|AbortError/.test(m)) console.warn("map:", m); },
  onStyleError: (m) => addNote(m),
  // a query's front matter style replaces the basemap: no menu while it does (the saved choice stays for later)
  onStyleSource: (fromQuery) => { document.getElementById("basemap").hidden = fromQuery; },
  placeSearch: { find: (name) => call("placeFind", { text: name }), where: "in the saved area",
    suggest: (prefix) => call("nameSuggest", { prefix }) },
});
{
  const bm = document.getElementById("basemap");
  for (const [k, b] of Object.entries(BASEMAPS)) { const o = document.createElement("option"); o.value = k; o.textContent = b.label; bm.appendChild(o); }
  bm.value = rmap.basemapName;
  bm.onchange = () => { rmap.setBasemap(bm.value); LS.set("basemap", bm.value); };
}
rmap.on("moveend", () => { const v = rmap.view(); if (v) LS.set("view", JSON.stringify({ lat: v.center[0], lng: v.center[1], z: v.zoom })); });

// ---- the line between the query and the map: drag it, or focus it and use the arrow keys, to resize them.
// Side by side it moves left and right; on upright tablets (the query above the map) up and down; phones have
// tabs instead. The sizes are % of the page (CSS variables), so they follow the window, and are remembered.
const SPLIT_MIN_PX = 280;                // neither side smaller: the toolbar stays usable, the map keeps its controls
const SPLIT_KEY_STEP = 2;                // % per arrow key
const SPLIT_VAR = { cols: "--left-w", rows: "--top-h" };
const mainEl = document.querySelector("main"), split = document.getElementById("split");
/** "cols" (side by side), "rows" (one above the other), or null (phones: no line). */
function splitMode() {
  const cs = getComputedStyle(mainEl);
  if (cs.display !== "grid") return null;
  return cs.gridTemplateColumns.trim().split(/\s+/).length > 1 ? "cols" : "rows";
}
/** The query's share of the page in %, kept SPLIT_MIN_PX from either edge. */
function setSplit(mode, pct) {
  const r = mainEl.getBoundingClientRect(), size = mode === "cols" ? r.width : r.height;
  const min = Math.min(50, SPLIT_MIN_PX / size * 100);
  pct = Math.max(min, Math.min(100 - min, pct));
  mainEl.style.setProperty(SPLIT_VAR[mode], pct.toFixed(1) + "%");
  split.setAttribute("aria-valuenow", Math.round(pct));
  return pct;
}
// MapLibre follows its container only every 50 ms (its ResizeObserver is throttled): in between, a dragged map
// keeps its old canvas size, so it shifts or shows a strip of background, then jumps. Resizing and redrawing it
// (what MapLibre's own handler does) once per animation frame keeps it in step.
let mapFitFrame = 0;
function fitMapSoon() {
  if (!mapFitFrame) mapFitFrame = requestAnimationFrame(() => { mapFitFrame = 0; rmap.map.resize(); rmap.map.redraw(); });
}
function splitPct(mode) {
  const l = document.getElementById("left").getBoundingClientRect(), r = mainEl.getBoundingClientRect();
  return mode === "cols" ? l.width / r.width * 100 : l.height / r.height * 100;
}
for (const mode of Object.keys(SPLIT_VAR)) {
  const v = parseFloat(LS.get("split-" + mode, ""));
  if (isFinite(v)) mainEl.style.setProperty(SPLIT_VAR[mode], v + "%");
}
split.addEventListener("pointerdown", ev => {
  const mode = splitMode();
  if (!mode || ev.button !== 0) return;
  ev.preventDefault();
  split.setPointerCapture(ev.pointerId);
  split.classList.add("drag"); document.body.dataset.splitting = mode;
  let pct = splitPct(mode);
  const move = (e) => {
    const r = mainEl.getBoundingClientRect();
    pct = setSplit(mode, mode === "cols" ? (e.clientX - r.left) / r.width * 100 : (e.clientY - r.top) / r.height * 100);
    fitMapSoon();
  };
  const end = () => {
    split.removeEventListener("pointermove", move); split.removeEventListener("pointerup", end); split.removeEventListener("pointercancel", end);
    split.classList.remove("drag"); delete document.body.dataset.splitting;
    LS.set("split-" + mode, pct.toFixed(1));
  };
  split.addEventListener("pointermove", move);
  split.addEventListener("pointerup", end);
  split.addEventListener("pointercancel", end);
});
split.addEventListener("dblclick", () => {        // back to the stylesheet's sizes
  const mode = splitMode();
  if (!mode) return;
  mainEl.style.removeProperty(SPLIT_VAR[mode]); LS.set("split-" + mode, "");
  fitMapSoon();
});
split.addEventListener("keydown", ev => {
  const mode = splitMode(), keys = mode === "cols" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const k = keys.indexOf(ev.key);
  if (!mode || k < 0) return;
  ev.preventDefault();
  LS.set("split-" + mode, setSplit(mode, splitPct(mode) + (k ? 1 : -1) * SPLIT_KEY_STEP).toFixed(1));
  fitMapSoon();
});
/** For screen readers: the line runs up and down (vertical) side by side, across (horizontal) one above the other. */
function splitOrientation() {
  const mode = splitMode();
  if (mode) split.setAttribute("aria-orientation", mode === "rows" ? "horizontal" : "vertical");
}
splitOrientation();
addEventListener("resize", splitOrientation);

// ---- tabs
document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => showTab(b.dataset.v));
function showTab(v) {
  document.body.dataset.view = v;                  // narrow screens show the query (Query) or the results, not both
  document.querySelectorAll("#tabs button").forEach(x => x.classList.toggle("active", x.dataset.v === v));
  document.querySelectorAll(".view").forEach(x => x.classList.toggle("active", x.id === "v-" + v));
  if (v === "map") setTimeout(() => rmap.map.resize(), 0);
  if (v === "query") setTimeout(() => cm.refresh?.(), 0);   // CodeMirror measured its gutter while hidden: numbers overlapped the text
}

// ---- the open saved area
let info = null;
const areaListeners = [];
/** Calls `f` whenever another area is open, or the open one has new data. */
function onAreaChange(f) { areaListeners.push(f); }
/** The header's line on the open area. Data that's likely out of date is marked, with an Update button (areas.js). */
function showMeta() {
  const i = info, bits = [], meta = document.getElementById("meta");
  if (!i) bits.push("<strong>No saved area yet</strong>", "pan the map to your area and click Load this area");
  else {
    bits.push(`<strong>${esc(i.name)}</strong>`);
    if (!i.tiles) bits.push("empty · click Load this area");
    else {
      const day = fmtDay(i.timestamp);
      if (day && i.canLoad && i.boxes.length && updateDue(i)) bits.push(`<span class="old"><b aria-hidden="true">!</b> data from ${esc(day)}, ` +
        `${daysOld(i.timestamp)} <button title="Check for newer data and download it">Update</button></span>`);
      else if (day) bits.push("data as of " + esc(day));
      bits.push(`${i.tiles} tiles`);
    }
  }
  meta.innerHTML = bits.join(" · ");
  meta.title = i ? `From ${srcLabel(i.source)}` + (i.tiles ? `, revision ${i.revision} (${fmtDate(i.timestamp)}): ` +
    `${i.tiles} tiles, ${fmtBytes(i.bytes)}, ${i.features.toLocaleString()} features` : "") : "";
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) showMeta(); });   // a tab left open for days
function showInfo(i) {
  info = i;
  showMeta();
  document.title = i ? `${i.name} · Bypass Web` : "Bypass Web";
  covCells = new Set(i ? i.coverage.cells : []);
  // Where the saved tiles hold complete data: outlined; the map outside it is shaded.
  rmap.setCoverage(i ? i.coverage.rings : null, i ? i.coverage.shade : null);
  for (const f of areaListeners) f();
}

// ---- where the open area's data is complete
// complete-data cells on the finest tile grid (zoom info.coverage.z), as "col,row"
let covCells = new Set();
/** The cell [col, row] of a point on the coverage grid. */
const coverageCell = (lat, lon) => cellOf(lat, lon, info.coverage.z);
/** Whether the open area's outlined part covers the view enough for Run to just run (near.js, mostlyCovered). */
function viewMostlyCovered(bbox) {
  return !!info && mostlyCovered(covCells, info.coverage.z, bbox);
}
function inCoverage(lat, lon) {
  if (!info) return false;
  const [c, r] = coverageCell(lat, lon);
  return covCells.has(c + "," + r);
}
/** [s, w, n, e] of where the open area's finest data is (its saved tiles with no saved children), or null: the
 *  complete-data area itself can reach across an ocean, which the map shouldn't fit to. */
function coverageBounds() {
  return info?.coverage.bounds ?? null;
}
/** Whether the whole view has complete data (near.js, allCovered). */
function viewCovered(bbox) {
  return !!info && allCovered(covCells, info.coverage.z, bbox);
}
/** Every [lat, lon] in GeoJSON coordinates, however deeply nested (the geometry of make/convert output). */
function geoJSONPoints(c, pts) {
  if (typeof c[0] === "number") pts.push([c[1], c[0]]);
  else for (const x of c) geoJSONPoints(x, pts);
}
/** Whether an element lies outside the complete area (null: no coordinates to tell). */
function outsideCoverage(e) {
  const pts = [];
  if (e.lat !== undefined) pts.push([e.lat, e.lon]);
  if (e.center) pts.push([e.center.lat, e.center.lon]);
  if (e.bounds) pts.push([(e.bounds.minlat + e.bounds.maxlat) / 2, (e.bounds.minlon + e.bounds.maxlon) / 2]);
  if (Array.isArray(e.geometry)) { for (const p of e.geometry) if (p && p.lat !== undefined) pts.push([p.lat, p.lon]); }
  else if (e.geometry?.coordinates) geoJSONPoints(e.geometry.coordinates, pts);   // make/convert with ::geom
  else if (e.geometry?.geometries) for (const g of e.geometry.geometries) if (g.coordinates) geoJSONPoints(g.coordinates, pts);
  for (const m of e.members || []) {
    if (m.lat !== undefined) pts.push([m.lat, m.lon]);
    for (const p of m.geometry || []) if (p) pts.push([p.lat, p.lon]);
  }
  if (!pts.length) return null;
  return !pts.some(([la, lo]) => inCoverage(la, lo));
}

export { coverageBounds, inCoverage, info, onAreaChange, outsideCoverage, rmap, savedView, showInfo, showMeta, showTab,
  viewCovered, viewMostlyCovered };
