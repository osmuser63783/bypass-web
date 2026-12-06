// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/live-counts.js: the editor's counts while the query is written: a short run without printing once typing
// pauses (the worker's liveSets), and again when the saved area or the map view it depends on changes.
import { call } from "./core.js";
import { cm, showSetCounts } from "./editor.js";
import { info, onAreaChange, rmap } from "./map.js";
import { setActions } from "./picked-sets.js";
import { lastView, running, usesView } from "./run.js";
import { splitFrontMatter } from "../ui-map.js";

const LIVE_COUNTS_DELAY_MS = 400;        // after the last keystroke: one run per pause, not one per key
let liveCountsTimer = null, liveCountsBusy = false, liveCountsAgain = false;
cm.on("change", scheduleLiveCounts);
onAreaChange(scheduleLiveCounts);
function scheduleLiveCounts() { clearTimeout(liveCountsTimer); liveCountsTimer = setTimeout(liveCounts, LIVE_COUNTS_DELAY_MS); }
async function liveCounts() {
  if (running || !info?.tiles) return;
  if (liveCountsBusy) { liveCountsAgain = true; return; }
  const text = cm.getValue();
  let query;
  try { query = splitFrontMatter(text).query; } catch (e) { return; }
  if (!query.trim()) { showSetCounts(null); return; }
  const v = lastView || { bbox: null, center: null };
  liveCountsBusy = true;
  let res = null;
  try { res = await call("liveSets", { query, bbox: v.bbox, center: v.center }); } catch (e) { /* a stopped worker */ }
  liveCountsBusy = false;
  if (liveCountsAgain) { liveCountsAgain = false; liveCounts(); return; }
  // a query that doesn't parse (yet) keeps the last counts, dimmed; so does text changed meanwhile
  if (!res || res.error || text !== cm.getValue() || running) return;
  showSetCounts(res.sets, res.failure, setActions(res.run, v), res.hints);
}
rmap.on("moveend", () => { if (usesView(cm.getValue())) scheduleLiveCounts(); });
