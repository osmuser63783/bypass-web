// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/run.js: Running a query: Run/Stop, the busy indicator, errors and notes.
// An ES module, loaded through app/main.js; it imports what it uses from the other modules and ui-map.js.
import { button, call, esc, LS, restartWorker, setStatus } from "./core.js";
import { cm, queryLoads, showSetCounts } from "./editor.js";
import { coverageBounds, inCoverage, info, outsideCoverage, rmap, showTab, viewCovered, viewMostlyCovered } from "./map.js";
import { loadArea, openLibrary } from "./areas.js";
import { draw, FM_IGNORED, setLast, showData, showTable } from "./results.js";
import { helpFor } from "./error-help.js";
import { badge, showNotes } from "./notes.js";
import { BBOX_SHORTCUT, CENTER_SHORTCUT } from "./pick.js";
import { dropPick, keepResultStatus, setActions } from "./picked-sets.js";
import { splitFrontMatter } from "../ui-map.js";
import { outline } from "../src/outline.js";
import { missingOut } from "../src/flow.js";

// ---- run
const runBtn = document.getElementById("run");
const RUN_BUSY_DELAY_MS = 250;           // quicker runs finish without an animation flashing up
const RUN_TICK_MS = 100;
let running = false, busyTimer = null;
// The front matter's view options (center, zoom, bounds, pitch, bearing) apply only when they're new: on the first
// Run of a query opened in the editor (an example, a saved query, a link) or after they were edited. Other Runs
// leave the map as the user set it. Overpass Ultra applies them only when the page loads.
let appliedOptions = null;               // the options last applied, as JSON, with the query load they came with
// A shared link's view (C and camera) is the view its sender had: the first Run of its query keeps it, without the
// front matter's options or zoom to data. Its options apply once they're edited, like any other Run's.
let linkViewLoad = null, linkViewNote = null;
const VIEW_OPTIONS = ["center", "zoom", "bounds", "pitch", "bearing", "roll"];
/** Called by share.js when a link set the map view, with the query now in the editor. */
function keepLinkView(text) {
  let options = null;
  try { options = splitFrontMatter(text).config?.options ?? null; } catch (e) { /* the Run shows the error */ }
  appliedOptions = queryLoads + " " + JSON.stringify(options);
  linkViewLoad = queryLoads;
  const set = options && typeof options === "object" ? VIEW_OPTIONS.filter(k => k in options) : [];
  linkViewNote = set.length ? `Showing the link's map view. The query's ${set.join(", ")} apply once you edit them.` : null;
}
/** Applies the front matter's view options if they're new; returns a note saying so, or null. */
function applyNewOptions(options) {
  const key = queryLoads + " " + JSON.stringify(options ?? null);
  if (key === appliedOptions) return null;
  appliedOptions = key;
  const o = options && typeof options === "object" ? options : {};
  rmap.applyOptions(o);                  // also with none: levels a tilt the last front matter set
  const set = VIEW_OPTIONS.filter(k => k in o);
  if (!set.length) return null;
  return `Map ${set.join(", ")} set by the query's options.`;
}
cm.on("run", () => run());
runBtn.onclick = () => showsStop() ? stopRun() : run();     // a quick re-run on pan shows Run: a click queues a Run
/** While a query runs, Run becomes Stop (a re-run on pan: only once it takes longer than RUN_BUSY_DELAY_MS). */
function setRunning(on) {
  running = on;
  runBtn.textContent = on ? "Stop" : "Run";
  runBtn.classList.toggle("primary", !on);
  runBtn.classList.toggle("stop", on);
  runBtn.title = on ? "Stop the query. The area takes a few seconds to reopen." : "Run (Ctrl/Cmd+Enter)";
  runBtn.disabled = false;
}
const showsStop = () => runBtn.classList.contains("stop");
/** The spinner, elapsed time and moving bar (and Stop, for a re-run on pan), once a run takes longer than RUN_BUSY_DELAY_MS. */
function showBusy(t0) {
  const tick = () => {
    if (!showsStop()) setRunning(true);
    const st = setStatus(`Running… ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const sp = document.createElement("span"); sp.className = "spinner"; st.prepend(sp);
    document.getElementById("busybar").hidden = false;
    busyTimer = setTimeout(tick, RUN_TICK_MS);
  };
  busyTimer = setTimeout(tick, RUN_BUSY_DELAY_MS);
}
function hideBusy() { clearTimeout(busyTimer); busyTimer = null; document.getElementById("busybar").hidden = true; }
function stopRun() { if (running) restartWorker(); }
document.addEventListener("keydown", ev => {      // Esc stops a running query (dialogues close on Esc instead)
  if (ev.key === "Escape" && showsStop() && !document.querySelector(".overlay:not([hidden])")) stopRun();
});        // the run's call fails with kind "stopped"
// {{bbox}}/{{center}} come from the last view the map had while visible (a hidden map has no size)
let lastView = null;
function noteView() {
  const v = rmap.view();
  if (v) lastView = { bbox: v.bbox, center: v.center };
}
rmap.on("moveend", noteView);
rmap.on("resize", noteView);

/** Whether a query's answer depends on the map view. */
const usesView = (query) => BBOX_SHORTCUT.test(query) || CENTER_SHORTCUT.test(query);
const NO_DATA_HERE = "No saved data here yet. The query runs after the download.";
/** Whether Run opens Load this area first: no saved area open, or a query about the map view that the open area's
 *  outlined part covers too little of (less than half its area and less than 80 % of its width and of its height,
 *  near.js's mostlyCovered: the served page's rule). */
function needsArea(query, v) {
  if (!v.bbox) return false;                       // no view to offer (the map has never been shown)
  if (!info?.tiles) return true;
  return usesView(query) && !viewMostlyCovered(v.bbox);
}
let runIsLive = false;                   // the run under way is a re-run on pan
let runAfter = false;                    // Run was asked for while a re-run on pan was under way

/**
 * Runs the editor's query, or with `live` (a view from liveView()) the last query run, again for that view:
 * a re-run on pan keeps the map where it is and the tab that's showing (unless it fails), and the front matter's
 * view options unused.
 */
async function run({ live = null } = {}) {
  if (running) { if (runIsLive && !live) runAfter = true; return; }
  const text = live ? lastRun.text : cm.getValue();
  let fm;
  try { fm = splitFrontMatter(text); } catch (e) { showError(e); return; }
  const optionsNote = live ? null : applyNewOptions(fm.config?.options);
  rmap.setBox("incomplete", null);
  noteView();
  const v = live || lastView || { bbox: null, center: null };
  const query = fm.query;
  if (!query.trim()) { setStatus("Write a query first, or pick one from Examples.", "err"); return; }
  const wrong = !live && !info?.tiles && outline(text).error;       // with no data yet: the mistake first, then the download
  if (wrong) { showError(Object.assign(new Error(wrong.message), { kind: "syntax" })); return; }
  if (!live && needsArea(query, v)) { loadArea(v.bbox, null, { lead: NO_DATA_HERE, runAfter: true }); return; }
  if (!live) lastRun = { text, bbox: BBOX_SHORTCUT.test(query), center: CENTER_SHORTCUT.test(query) };
  runIsLive = !!live;
  if (live) running = true;              // the button and status change only if it's slow (showBusy): no flashing on each pan
  else { setRunning(true); setStatus("Running…"); }
  const t0 = performance.now();
  showBusy(t0);
  let res;
  try { res = await call("run", { query, bbox: v.bbox, center: v.center }); }
  catch (e) {
    hideBusy(); setRunning(false);
    if (e.kind === "stopped") { runIsLive = runAfter = livePending = false; await reopenAfterStop((performance.now() - t0) / 1000); return; }
    showError(e); afterRun(); return;
  }
  hideBusy(); setRunning(false);
  showResult(res, { text, config: fm.config, v, live: !!live, optionsNote, total: Math.round(performance.now() - t0) });
  afterRun();
}

/** A run's answer on the map and in the tabs, the status line and the editor. `v`: the view it ran for; `total`: ms. */
function showResult(res, { text, config, v, live, optionsNote, total }) {
  setLast(res);
  const keepView = !live && linkViewLoad === queryLoads;
  if (!live) linkViewLoad = null;
  const n = res.elements.length, dimmed = res.elements.filter(e => outsideCoverage(e) === true).length;
  const outside = (lastRun.bbox || lastRun.center) && v.bbox && !viewCovered(v.bbox);
  const drawn = draw(res.elements, config, { fit: !live && !keepView, rerun: live });
  dropPick();                              // it was a set of an earlier run
  const addOut = n ? null : missingOut(outline(text)), current = text === cm.getValue();
  const status = statusText(n, res.ms, { total, dimmed, skipped: drawn.skipped, live, noOut: !!addOut });
  const cls = dimmed || addOut ? "" : "ok", st = setStatus(status, cls);
  keepResultStatus(status, cls);
  if (current) showSetCounts(res.sets, null, setActions(res.run, v), res.hints);
  if ((outside || dimmed) && info?.canLoad) addLoadButton(st, v.bbox);
  if (drawn.noGeometry && !live) addGeometryButton(st);
  if (addOut && current) {
    st.appendChild(button("Add out geom", () => { cm.view.dispatch({ changes: addOut }); run(); }, "Print every result with its geometry"));
  }
  showData(res); showTable(res);
  const ignored = FM_IGNORED.filter(k => config && k in config);
  showNotes([
    dimmed ? `${dimmed} of ${n} results are outside the outlined area and may be incomplete (dimmed). Load this area adds the rest.`
      : outside ? "Part of the view is outside the outlined area. Results there may be missing. Load this area adds it." : null,
    ...res.notes, optionsNote, keepView ? linkViewNote : null,
    ignored.length ? `Front matter ${ignored.join(", ")} ignored.` : null,
  ].filter(Boolean), res.expanded);
  if (live) return;
  if (drawn.count) showTab("map");
  else if (n) showTab("table");
}
function statusText(n, ms, { total, dimmed, skipped, live, noOut }) {
  return (noOut ? "Nothing printed: the query has no out" : `${n.toLocaleString()} element${n === 1 ? "" : "s"}`) +
    (dimmed ? ` (${dimmed.toLocaleString()} dimmed)` : "") +
    ` · ${ms} ms (${total} ms total)` +
    (skipped ? ` · ${skipped.toLocaleString()} not on the map` : "") +
    (live ? " · re-run" : "");
}

/** After a run: what the page asked for meanwhile. A Run's own view counts as done, so zoom to data doesn't re-run it. */
function afterRun() {
  if (!runIsLive) liveDone = liveKey(liveView());
  runIsLive = false;
  if (runAfter) { runAfter = livePending = false; run(); }
  else if (livePending) { livePending = false; liveRun(); }
}

// ---- re-run on pan: when the map stops, the last query runs again for the view, limited to the saved area
const LIVE_DEBOUNCE_MS = 400;            // after the map stops: one run per pan or zoom, not one per animation frame
const liveBox = document.getElementById("live");
liveBox.checked = LS.get("live", "0") === "1";
liveBox.onchange = () => { LS.set("live", liveBox.checked ? "1" : "0"); if (liveBox.checked) liveRun(); };
let lastRun = null;                      // { text, bbox, center } of the last Run: the query, and the shortcuts it uses
let liveTimer = null, livePending = false;
let liveDone = null;                     // liveKey() of the view the shown results are for
rmap.on("moveend", () => { clearTimeout(liveTimer); liveTimer = setTimeout(liveRun, LIVE_DEBOUNCE_MS); });

/**
 * The view to re-run for: the map's box cut to the saved area's bounds, and its centre. Null when there's nothing
 * to run on: no saved area, the map hidden, no overlap, or (for {{center}} queries) the centre outside the area.
 */
function liveView() {
  const v = rmap.view(), cb = coverageBounds();
  if (!v || !cb) return null;
  const [s, w, n, e] = v.bbox;
  const bbox = [Math.max(s, cb[0]), Math.max(w, cb[1]), Math.min(n, cb[2]), Math.min(e, cb[3])];
  if (bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) return null;
  if (lastRun?.center && !inCoverage(v.center[0], v.center[1])) return null;
  return { bbox, center: v.center };
}
/** What a re-run's answer depends on: only the parts of the view that the query uses. */
function liveKey(v) {
  if (!v || !lastRun) return null;
  return JSON.stringify([lastRun.bbox ? v.bbox : null, lastRun.center ? v.center : null]);
}
function liveRun() {
  if (!liveBox.checked || !lastRun || !(lastRun.bbox || lastRun.center)) return;
  if (running) { livePending = true; return; }
  const v = liveView(), key = liveKey(v);
  if (!v || key === liveDone) return;
  liveDone = key;
  run({ live: v });
}
/** After Stop: the new worker has nothing open, so the saved area is opened again. */
async function reopenAfterStop(seconds) {
  const stopped = `Stopped after ${seconds.toFixed(1)} s.`;
  if (!info) { setStatus(stopped); return; }
  await openLibrary(info.id, info.name);
  setStatus(stopped);
}
/** For results printed without geometry (`out;` on ways: their nodes aren't printed): a button that makes the
 *  query's last `out` print it (`out geom`) and runs again. */
function addGeometryButton(el) {
  const text = cm.getValue(), o = outline(text);
  const out = o.statements.filter(s => s.kind === "out" && s.depth === 0 && !s.st.geom && !s.st.count).at(-1);
  if (!out) return;
  const m = /\bout\b/.exec(text.slice(out.at, out.end));
  if (!m) return;
  const at = out.at + m.index + m[0].length;
  el.appendChild(button("Use out geom", () => { cm.view.dispatch({ changes: { from: at, to: at, insert: " geom" } }); run(); },
    "Print each result with its geometry, so it can be drawn"));
}
function addLoadButton(el, bbox) {
  const b = document.createElement("button"); b.textContent = "Load this area"; b.style.marginLeft = "6px";
  b.onclick = () => loadArea(bbox); el.appendChild(b);
}

/** An error in the status line and the Notes tab, which comes to the front (a re-run on pan's too: the results are gone). */
function showError(e) {
  rmap.clearResults();
  dropPick();
  const x = e.extra;                       // the counts up to the statement that failed, if it got that far
  showSetCounts(x?.sets, x?.failure, x && setActions(x.run, lastView), x?.hints);
  const text = cm.getValue(), wrong = ["syntax", "unsupported"].includes(e.kind) && outline(text).error;
  const help = wrong ? helpFor(wrong, text) : {};        // the editor's plain words and fixes, where it has some
  const prefix = help.message || e.kind === "unsupported" ? "" : e.kind === "syntax" ? "Syntax error: "
    : e.kind === "incomplete" ? "Incomplete data: " : "Error: ";
  const message = prefix + (help.message ?? e.message);
  const st = setStatus(message, "err");
  const box = document.getElementById("notes");
  box.innerHTML = `<div class="note err">${esc(message)}</div>`;
  if (e.kind === "incomplete" && e.extra?.bbox) {           // outline what to load, and offer it
    const [w, s, ea, n] = e.extra.bbox;
    rmap.setBox("incomplete", [s, w, n, ea]);
    if (info?.canLoad) { addLoadButton(st, [s, w, n, ea]); addLoadButton(box.firstChild, [s, w, n, ea]); }
  } else if (!info && !wrong) addLoadButton(st, lastView?.bbox);
  const note = box.firstChild;
  const fixes = note.appendChild(document.createElement("div"));
  for (const a of help.actions ?? []) fixes.appendChild(button(a.name, () => { a.apply(cm.view); run(); }));
  badge(1);
  showTab("notes");
}

export { keepLinkView, lastView, noteView, run, runBtn, running, usesView };
