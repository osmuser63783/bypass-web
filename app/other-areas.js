// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/other-areas.js: the saved areas that aren't open: drawn on the map, and offered when the open one is out of
// view and another is in it.
import { dl, openLibrary } from "./areas.js";
import { call, LS } from "./core.js";
import { coverageBounds, info, onAreaChange, rmap } from "./map.js";
import { running } from "./run.js";

onAreaChange(() => {
  if (info) rememberExtent(info.id, coverageBounds());
  refreshOtherAreas();
});
rmap.onAreaClick = (id, name) => { if (!running && dl.ov.hidden) openLibrary(id, name); };

let otherAreas = [];                     // [{ id, name, boxes: [[w, s, e, n]] }]
let dismissedArea = null;                // the area whose offer was closed with ×: not offered again until another is
/** An area's outline for when it isn't open: its downloaded boxes, or (imported areas have none) its extent
 *  as last seen open. Extents are kept per area in localStorage. */
function rememberExtent(id, bounds) {
  if (!bounds) return;
  const [s, w, n, e] = bounds, all = JSON.parse(LS.get("extents", "{}") || "{}");
  all[id] = [w, s, e, n]; LS.set("extents", JSON.stringify(all));
}
export async function refreshOtherAreas() {
  let libs = [];
  try { libs = (await call("libraries")).libraries; } catch (e) { return; }
  const extents = JSON.parse(LS.get("extents", "{}") || "{}");
  otherAreas = libs.filter(f => !f.broken && f.id !== info?.id)
    .map(f => ({ id: f.id, name: f.name, boxes: f.boxes?.length ? f.boxes : extents[f.id] ? [extents[f.id]] : [] }))
    .filter(a => a.boxes.length);
  rmap.setOtherAreas(otherAreas);
  offerOtherArea();
}
/**
 * When the open area is out of view and another saved area is in it, a banner at the top of the map offers that
 * one (the one covering most of the view). Clicking an area's outline or name opens it directly.
 */
function offerOtherArea() {
  const banner = document.getElementById("area-offer"), v = rmap.view();
  if (!v) return;
  const [s, w, n, e] = v.bbox, cb = info ? coverageBounds() : null;
  const openInView = cb && !(cb[3] < w || cb[1] > e || cb[2] < s || cb[0] > n);
  let best = null, bestOverlap = 0;
  for (const a of otherAreas) for (const [bw, bs, be, bn] of a.boxes) {
    const ow = Math.min(e, be) - Math.max(w, bw), oh = Math.min(n, bn) - Math.max(s, bs);
    if (ow > 0 && oh > 0 && ow * oh > bestOverlap) { best = a; bestOverlap = ow * oh; }
  }
  if (!best || openInView || running || !dl.ov.hidden || best.id === dismissedArea) { banner.hidden = true; return; }
  banner.querySelector("span").textContent = `${best.name} is saved here.`;
  banner.querySelector(".open").textContent = `Open ${best.name}`;
  banner.querySelector(".open").onclick = () => { banner.hidden = true; openLibrary(best.id, best.name); };
  banner.querySelector(".close").onclick = () => { banner.hidden = true; dismissedArea = best.id; };
  banner.hidden = false;
}
rmap.on("moveend", offerOtherArea);
