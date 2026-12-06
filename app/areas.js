// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/areas.js: Saved areas: the progress dialogue, opening an area, Load this area (target, estimate, download), and the Saved areas dialogue.
// An ES module, loaded through app/main.js; it imports what it uses from the other modules and ui-map.js.
import { button, call, DEFAULT_SOURCE, esc, fmtBytes, fmtDate, LS, setStatus, shownUrl, srcLabel, withClient, worker } from "./core.js";
import { coverageBounds, info, rmap, showInfo } from "./map.js";
import { refreshOtherAreas } from "./other-areas.js";
import { lastView, noteView, run, runBtn } from "./run.js";
import { takeRunOnOpen } from "./share.js";
import { areasToMerge, nearView } from "./near.js";

// ---- progress dialogue (shared by download, opening and import)
const dl = { ov: document.getElementById("dl"), box: null };
function dlButtons(primary, secondary) {
  const p = document.getElementById("dl-primary"), q = document.getElementById("dl-secondary");
  p.hidden = !primary; if (primary) { p.textContent = primary.label; p.disabled = !!primary.disabled; p.onclick = primary.fn; }
  q.hidden = !secondary; if (secondary) { q.textContent = secondary.label; q.disabled = !!secondary.disabled; q.onclick = secondary.fn; }
}
function dlClose() {
  dl.ov.hidden = true;
  rmap.setBox("download", null);
}
function dlShow(title, sub) {
  document.getElementById("dl-title").textContent = title;
  document.getElementById("dl-sub").textContent = sub || "";
  document.getElementById("dl-body").innerHTML = "";
  document.getElementById("dl-prog").hidden = true;
  dl.ov.hidden = false;
}
function progressView(note) {
  document.getElementById("dl-prog").hidden = false;
  document.getElementById("pg-note").textContent = note || "";
  const bar = document.getElementById("pg-bar");
  bar.classList.add("indet"); bar.firstElementChild.style.width = "";
  document.getElementById("pg-left").textContent = "Starting…";
  document.getElementById("pg-right").textContent = "";
  return p => {
    const frac = p.totalBytes ? p.bytes / p.totalBytes : p.total ? p.done / p.total : null;
    bar.classList.toggle("indet", frac == null);
    bar.firstElementChild.style.width = frac == null ? "" : (100 * frac).toFixed(1) + "%";
    const parts = [`${p.done} of ${p.total} tile${p.total === 1 ? "" : "s"}`];
    if (p.totalBytes) parts.push(`${fmtBytes(p.bytes)} of ${fmtBytes(p.totalBytes)}`);
    document.getElementById("pg-left").textContent = parts.join(" · ");
    document.getElementById("pg-right").textContent = p.elapsed != null ? Math.round(p.elapsed) + " s" : "";
  };
}
function dlResult(title, html) {
  document.getElementById("dl-title").textContent = title;
  document.getElementById("dl-prog").hidden = true;
  document.getElementById("dl-body").innerHTML = html;
  dlButtons(null, { label: "Close", fn: dlClose });
}

// ---- opening a saved area (decodes its tiles into memory)
async function openLibrary(id, name) {
  dlShow("Opening " + name, "Decoding tiles…");
  dlButtons(null, null);
  const onp = progressView("");
  runBtn.disabled = true;
  LS.set("opening", id);              // cleared below; still set at the next start means this open never finished
  try {
    showInfo(await call("open", { id }, onp));
    LS.set("opening", "");
    runBtn.disabled = false;
    LS.set("library", id);
    dlClose();
    setStatus(`Opened ${info.name}. ${info.features.toLocaleString()} features, ${info.tiles} tiles.`, "ok");
  } catch (e) {
    LS.set("opening", "");
    runBtn.disabled = false;
    dlResult("Couldn't open " + name, `<div class="dl-msg err">${esc(e.message)}</div>`);
  }
}

// ---- loading areas from the bundle
document.getElementById("loadarea").onclick = () => { noteView(); if (lastView) loadArea(lastView.bbox); };
async function storageLeft() {
  try { const s = await navigator.storage.estimate(); return s.quota - s.usage; } catch (e) { return null; }
}
const LARGE_AREA_BYTES = 100e6;           // above this, say that opening it takes a while and a lot of memory
/** [s, w, n, e] clamped to the map's real extent (a zoomed-out MapLibre view reaches past ±180°). */
function clampBox([s, w, n, e]) {
  return [Math.max(s, -85.05), Math.max(w, -180), Math.min(n, 85.05), Math.min(e, 180)];
}
/**
 * Which saved area a view's tiles go into: the open one if it covers this place, else another saved area of
 * the same bundle that does, else a new one. One saved area per place keeps each small enough to open fast;
 * the dialogue can override it. Returns { kind: "open" | "other" | "new", id?, name? }.
 */
async function pickTarget(bbox, url, libs) {
  if (info && info.canLoad && nearView(info.boxes, bbox)) return { kind: "open" };
  const other = libs.find(f => !f.broken && f.id !== info?.id && f.source?.url === url && nearView(f.boxes, bbox));
  if (other) return { kind: "other", id: other.id, name: other.name };
  return info && info.canLoad && !info.tiles ? { kind: "open" } : { kind: "new" };   // an empty open area is filled first
}
async function listLibraries() {
  try { return (await call("libraries")).libraries; } catch (e) { return []; }
}
/** "A", "A and B", "A, B and C" */
function names(list) {
  const n = list.map(x => x.name);
  return n.length < 2 ? n.join("") : n.slice(0, -1).join(", ") + " and " + n[n.length - 1];
}
let runAfterDownload = false;             // the dialogue came from Run: the query runs once the area is in
/**
 * Load this area's dialogue for a view box. `lead`: a first line saying why it opened (from Run: no saved data here),
 * and `runAfter`: run the query once the tiles are in, or once the saved area that has them is open. `update`: Saved
 * areas' Update for the area `forced` (with its `url`), `bbox` one of its own boxes: offers the update when the
 * bundle is newer (the whole area comes again), else says it's up to date.
 */
async function loadArea(bbox, forced = null, opts = {}) {
  const { lead = null, runAfter = false, update = false } = opts;
  runAfterDownload = runAfter;
  bbox = clampBox(bbox);
  const [s, w, n, e] = bbox;
  const hkm = (n - s) * 111.32, wkm = (e - w) * 111.32 * Math.cos((s + n) / 2 * Math.PI / 180);
  const km = v => v.toFixed(v < 10 ? 1 : 0);
  const url = update ? forced.url : info?.canLoad ? info.source.url : LS.get("source", DEFAULT_SOURCE);
  dlShow(update ? `Update ${forced.name}` : "Download this area", "Reading tile index (about 770 KB)…");
  if (!update) rmap.setBox("download", [s, w, n, e]);
  const body = document.getElementById("dl-body");
  dlButtons({ label: "Download", disabled: true }, { label: "Cancel", fn: dlClose });
  const libs = await listLibraries();
  const target = forced ?? await pickTarget(bbox, url, libs);
  const targetName = target.kind === "open" ? info.name : target.kind === "other" ? target.name : "a new saved area";
  // the other saved areas this view touches are merged into the target (not into a new area: that's asked for apart)
  const merge = update || target.kind === "new" ? [] : areasToMerge(libs, target.kind === "open" ? info.id : target.id, url, bbox);
  let host = url;
  try { host = new URL(url).host; } catch (e) { /* a typed URL that doesn't parse: shown as it is */ }
  document.getElementById("dl-sub").textContent = update ? `All of ${targetName}, from ${host}` : `${km(wkm)} × ${km(hkm)} km into ${targetName}, from ${host}`;
  let est;
  try { est = await call("estimate", { bbox, url, target: target.kind === "open" ? undefined : target.kind === "new" ? "new" : target.id, merge: merge.map(m => m.id) }); }
  catch (ex) { dlResult(update ? `Update ${targetName}` : "Download this area", `<div class="dl-msg err">${esc(ex.message)}</div>`); return; }
  if (update) LS.set("checked-" + (target.kind === "open" ? info.id : target.id), String(Date.now()));
  if (update && !est.stale) {
    dlResult("Up to date", `<div class="dl-msg ok">${esc(targetName)} has the latest data, from ${fmtDate(est.timestamp).slice(0, 10)}.</div>`);
    return;
  }
  const left = await storageLeft();
  let h = `<dl class="dl-grid"><dt>Tiles</dt><dd>${est.tiles.toLocaleString()}</dd>` +
          `<dt>Download size</dt><dd>${fmtBytes(est.bytes)}</dd>` +
          (est.copies ? `<dt>Tiles copied</dt><dd>${est.copies.toLocaleString()} (${fmtBytes(est.copyBytes)})</dd>` : "") +
          (target.kind !== "new" ? `<dt>Area size after</dt><dd>${fmtBytes(est.total)}</dd>` : "") +
          (left != null ? `<dt>Storage left after</dt><dd>${fmtBytes(Math.max(left - est.bytes, 0))}</dd>` : "") +
          `<dt>Data from</dt><dd title="Revision ${esc(est.revision)}">${fmtDate(est.timestamp)}</dd></dl>` +
          (update ? "" : '<p class="muted">Data may reach a little beyond the dashed box.</p>');
  if (est.stale) h += `<div class="dl-msg">Newer data from ${fmtDate(est.timestamp).slice(0, 10)}. All of ${esc(targetName)} is downloaded again.</div>`;
  else if (!est.tiles && !est.merge.length) h += '<div class="dl-msg ok">Already saved.</div>';
  if (est.merge.length) {
    const m = est.merge, old = m.filter(x => x.stale);
    h += `<div class="dl-msg">${esc(names(m))} will be merged into ${esc(targetName)}.` +
         (old.length ? ` ${esc(names(old))} ${old.length === 1 ? "is" : "are"} downloaded again (older data).` : "") + "</div>";
  }
  const skipped = est.mergeSkipped ? merge.filter(x => est.mergeSkipped.ids.includes(x.id)) : [];
  if (est.mergeSkipped) h += `<div class="dl-msg">${esc(names(skipped))} ${skipped.length === 1 ? "stays" : "stay"} separate. ` +
                             `Together they'd be ${fmtBytes(est.mergeSkipped.total)}, over the ${fmtBytes(est.limit)} limit.</div>`;
  const tooBig = est.total > est.limit, noRoom = left != null && est.bytes + est.copyBytes > left;   // copies are made before the merged areas go
  if (tooBig) h += `<div class="dl-msg err">${fmtBytes(est.total)} is over the ${fmtBytes(est.limit)} limit. Zoom in, or load one place at a time.</div>`;
  else if (noRoom) h += '<div class="dl-msg err">Not enough browser storage. Delete areas in Saved areas to make room.</div>';
  else if (est.total > LARGE_AREA_BYTES) h += `<div class="dl-msg">Large area. Opening it takes a while and about ${fmtBytes(5 * est.total)} of memory.</div>`;
  // the other choices, if the guess was wrong
  // Over the limit, adding to an area only makes it bigger: the one choice left is a new area, if the view alone fits
  const alts = [];
  if (!update && !tooBig && target.kind !== "open" && info?.canLoad && info.source.url === url) alts.push([`Add to ${info.name} instead`, { kind: "open" }]);
  if (!update && target.kind !== "new" && (!tooBig || est.bytes <= est.limit)) alts.push(["New saved area instead", { kind: "new" }]);
  body.innerHTML = (lead ? `<p>${esc(lead)}</p>` : "") + h;
  if (alts.length) { const row = document.createElement("div"); row.className = "row"; row.style.marginTop = "10px"; for (const [label, t] of alts) row.appendChild(button(label, () => loadArea(bbox, t, opts))); body.appendChild(row); }
  if (!est.tiles && !est.stale && !est.merge.length && target.kind === "other") {   // another saved area has it all: just open that one
    dlButtons({ label: `Open ${target.name}`, fn: async () => { await openLibrary(target.id, target.name); if (runAfterDownload && info?.id === target.id) run(); } },
              { label: "Cancel", fn: dlClose });
    return;
  }
  const nothing = (!est.tiles && !est.stale && !est.merge.length) || tooBig || noRoom;
  const mergeIds = est.merge.map(x => x.id);
  dlButtons({ label: est.stale ? "Update and download" : !est.tiles && mergeIds.length ? "Merge" : "Download", disabled: nothing, fn: () => startDownload(bbox, url, target, mergeIds, !!est.stale) },
            { label: nothing ? "Close" : "Cancel", fn: dlClose });
}
function warnLeaving(ev) { ev.preventDefault(); ev.returnValue = ""; }
/** Downloads the view's tiles. A plain download pauses (its tiles are kept, and downloading the area again fetches
 *  only the rest); an `update` to a new release is cancelled (nothing is kept until all its tiles are in). */
async function startDownload(bbox, url, target = { kind: "open" }, merge = [], update = false) {
  runBtn.disabled = true;
  try {
    if (target.kind === "new") showInfo(await call("create", { name: null, url }));      // opens the new, empty area
    else if (target.kind === "other") { await openLibrary(target.id, target.name); dlShow("Downloading tiles", ""); }
  } catch (e) { runBtn.disabled = false; dlResult("Download failed", `<div class="dl-msg err">${esc(e.message)}</div>`); return; }
  if (info) LS.set("library", info.id);
  document.getElementById("dl-title").textContent = "Downloading tiles";
  document.getElementById("dl-body").innerHTML = "";
  const onp = progressView(update ? "Cancel leaves the area as it was." : "Pause keeps what's downloaded so far.");
  const [stop, stopping] = update ? ["Cancel update", "Cancelling…"] : ["Pause download", "Pausing…"];
  dlButtons(null, { label: stop, fn: () => { worker.postMessage({ cmd: "cancel" }); dlButtons(null, { label: stopping, disabled: true }); } });
  let r;
  window.addEventListener("beforeunload", warnLeaving);          // closing the tab would cut the download short
  try { r = await call("load", { bbox, merge }, onp); }
  catch (e) { runBtn.disabled = false; dlResult("Download failed", `<div class="dl-msg err">${esc(e.message)}</div>`); return; }
  finally { window.removeEventListener("beforeunload", warnLeaving); }
  runBtn.disabled = false;
  showInfo(r.info);
  if (info) LS.set("library", info.id);
  if (r.cancelled && update) dlResult("Update cancelled", '<div class="dl-msg">Nothing was changed.</div>');
  else if (r.cancelled) dlResult("Download paused", '<div class="dl-msg">Use Load this area to continue.</div>');
  else {
    const merged = r.merged?.length ? esc(names(r.merged)) : null;
    const got = r.updated ? `Updated ${r.added} tile${r.added === 1 ? "" : "s"} in ${r.seconds} s.`
      : r.added ? `Added ${r.added} tile${r.added === 1 ? "" : "s"} in ${r.seconds} s.` : null;
    dlResult(r.updated ? "Update complete" : "Download complete", '<div class="dl-msg ok">' +
      (got ? `${got} ${esc(info.name)} now has ${info.features.toLocaleString()} features.` + (merged ? ` ${merged} merged into it.` : "")
           : merged ? `${merged} merged into ${esc(info.name)}.` : "Already saved.") + "</div>");
    setStatus("Download complete. Press Run.", "ok");
    const again = runAfterDownload; runAfterDownload = false;
    if (takeRunOnOpen() || again) run();       // a link with R, or Run's own dialogue: the query runs once its area is in
  }
}

// ---- saved areas: list, open, export, import, delete, storage
const DAY_MS = 864e5;
/** Whether Update is shown as the main button: the area's data is a day old and Update hasn't checked for a day
 *  (as the server page's Map data, libraries.js updateDue). Nothing is asked of the bundle until Update is clicked. */
function updateDue(f) {
  if (Date.now() < Number(LS.get("checked-" + f.id, "0")) + DAY_MS) return false;
  const t = Date.parse(f.timestamp || "");
  return !isFinite(t) || Date.now() >= t + DAY_MS;
}
const dataov = document.getElementById("dataov");
document.getElementById("databtn").onclick = () => openData();
document.getElementById("dt-close").onclick = () => { dataov.hidden = true; };
dataov.addEventListener("click", ev => { if (ev.target === dataov) dataov.hidden = true; });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") dataov.hidden = true; });
let dataState = null;
function setDataState(d) { dataState = d; }                 // for start.js
async function openData() {
  dataov.hidden = false;
  const d = dataState = await call("libraries");
  let persisted = false;
  try { persisted = await navigator.storage.persisted(); } catch (e) {}
  const mine = d.libraries.reduce((a, f) => a + (f.bytes || 0), 0);
  const st = d.storage;
  document.getElementById("dt-disk").innerHTML = st ?
    `<div class="row" style="justify-content:space-between"><span>Storage: ${fmtBytes(st.usage)} of <strong>${fmtBytes(st.quota)}</strong> used</span>` +
    `<span class="muted">saved areas use ${fmtBytes(mine)}</span></div>` +
    `<div class="bar" style="margin-top:6px"><div style="width:${Math.min(100, 100 * st.usage / st.quota).toFixed(1)}%"></div></div>` +
    `<div class="row" style="margin-top:8px"><span class="muted" style="flex:1">${persisted
        ? "The browser won't clear this storage."
        : "The browser may clear this storage when disk space runs low."} ` +
    "The browser sets this limit. It isn't your free disk space.</span>" +
    (persisted ? "" : '<button id="dt-persist">Keep storage</button>') + "</div>" : '<p class="muted">Storage estimate not available.</p>';
  const pb = document.getElementById("dt-persist");
  if (pb) pb.onclick = async () => {
    let ok = false; try { ok = await navigator.storage.persist(); } catch (e) {}
    setStatus(ok ? "Storage is now persistent." : "The browser declined.", ok ? "ok" : "");
    openData();
  };
  const t = document.getElementById("dt-files");
  if (!d.libraries.length) t.innerHTML = '<tr><td class="muted">None yet. Load this area creates one, or Import a .gob file.</td></tr>';
  else {
    let h = '<tr><th>Name</th><th class="src">Source</th><th class="narrow-hide">Data</th><th class="num">Tiles</th><th class="num">Size</th><th></th></tr>';
    for (const f of d.libraries) {
      const open = f.id === d.current;
      if (f.broken) { h += `<tr><td>${esc(f.name)}</td><td colspan="4" class="${f.newer ? "muted" : "danger"}">${f.newer ? "saved by a newer version. Reload the page." : "unreadable"}</td><td><button class="danger" data-del="${esc(f.id)}">Delete…</button></td></tr>`; continue; }
      h += `<tr class="${open ? "active" : ""}"><td class="name">${esc(f.name)}${open ? '<span class="pill">open</span>' : ""}</td>` +
           `<td class="src" title="${esc(f.source.url ? shownUrl(f.source.url) : f.source.name)}">${esc(srcLabel(f.source))}</td>` +
           `<td class="narrow-hide">${fmtDate(f.timestamp).slice(0, 10)}</td><td class="num">${Object.keys(f.tiles).length}</td>` +
           `<td class="num">${fmtBytes(f.bytes)}</td>` +
           `<td><div class="acts">` +
           (open ? "" : `<button data-open="${esc(f.id)}">Open</button>`) +
           (f.source.kind === "url" && f.boxes?.length ? `<button data-upd="${esc(f.id)}"${updateDue(f) ? ' class="primary"' : ""} title="Check for newer data and download it">Update</button>` : "") +
           `<button data-ren="${esc(f.id)}">Rename</button>` +
           `<button data-exp="${esc(f.id)}">Export</button>` +
           `<button class="danger" data-del="${esc(f.id)}">Delete…</button></div></td></tr>`;
    }
    t.innerHTML = h;
  }
  const byId = (id) => d.libraries.find(x => x.id === id);
  t.querySelectorAll("[data-open]").forEach(b => b.onclick = async () => { dataov.hidden = true; await openLibrary(b.dataset.open, byId(b.dataset.open).name); });
  t.querySelectorAll("[data-upd]").forEach(b => b.onclick = () => {
    const f = byId(b.dataset.upd), [w, s, e, n] = f.boxes[0];          // an area's own box adds no tiles
    dataov.hidden = true;
    loadArea([s, w, n, e], { kind: f.id === d.current ? "open" : "other", id: f.id, name: f.name, url: f.source.url }, { update: true });
  });
  t.querySelectorAll("[data-ren]").forEach(b => b.onclick = async () => {
    const f = byId(b.dataset.ren);
    const name = prompt("New name for " + f.name, f.name);
    if (name === null || !name.trim() || name.trim() === f.name) return;
    try { const r = await call("rename", { id: f.id, name }); if (r.info) showInfo(r.info); setStatus(`Renamed to ${r.name}.`, "ok"); }
    catch (e) { alert(e.message); }
    openData();
  });
  t.querySelectorAll("[data-exp]").forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = "Exporting…";
    try {
      const { blob, filename } = await call("export", { id: b.dataset.exp });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      setStatus(`Exported ${filename} (${fmtBytes(blob.size)}).`, "ok");
    } catch (e) { alert(e.message); }
    b.disabled = false; b.textContent = "Export";
  });
  t.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
    const f = byId(b.dataset.del);
    if (!confirm(`Delete ${f.name}${f.bytes ? ` (${fmtBytes(f.bytes)})` : ""}?\n\nThis can't be undone. Export it first to keep a copy.`)) return;
    try { await call("delete", { id: f.id }); } catch (e) { alert(e.message); return; }
    if (f.id === d.current) { showInfo(null); rmap.clearResults(); }
    setStatus("Deleted " + f.name, "ok"); openData(); refreshOtherAreas();
  });
  document.getElementById("dt-note").textContent = d.current && info
    ? `${info.name} is open, ${info.features.toLocaleString()} features.` : "";
}
document.getElementById("dt-newbtn").onclick = () => {
  const f = document.getElementById("dt-form"); f.hidden = !f.hidden;
  document.getElementById("dt-newsrc").value = shownUrl(LS.get("source", DEFAULT_SOURCE));
  document.getElementById("dt-newname").focus();
};
document.getElementById("dt-create").onclick = async () => {
  const name = document.getElementById("dt-newname").value.trim(), url = withClient(document.getElementById("dt-newsrc").value.trim());
  const btn = document.getElementById("dt-create"); btn.disabled = true; btn.textContent = "Reading the bundle…";
  try {
    showInfo(await call("create", { name: name || null, url }));
    LS.set("library", info.id); LS.set("source", url);
    document.getElementById("dt-form").hidden = true; document.getElementById("dt-newname").value = "";
    setStatus(`Created ${info.name}. Pan to an area and click Load this area.`, "ok");
    openData();
  } catch (e) { alert(e.message); }
  btn.disabled = false; btn.textContent = "Create";
};
document.getElementById("dt-import").onclick = () => document.getElementById("dt-file").click();
document.getElementById("dt-file").onchange = async ev => {
  const file = ev.target.files[0]; ev.target.value = "";
  if (!file) return;
  const name = file.name.replace(/\.gob$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 80) || "Imported area";
  dataov.hidden = true;
  dlShow("Importing " + file.name, `${fmtBytes(file.size)} into a new saved area ${name}`);
  dlButtons(null, { label: "Cancel", fn: () => worker.postMessage({ cmd: "cancel" }) });
  const onp = progressView("Copying into browser storage…");
  try {
    const r = await call("import", { file, name }, onp);
    if (r.cancelled) { dlResult("Import cancelled", '<div class="dl-msg">Nothing was kept.</div>'); return; }
    showInfo(r.info); LS.set("library", info.id);
    const cb = coverageBounds(); if (cb) rmap.fit(cb);
    dlResult("Import complete", `<div class="dl-msg ok">${r.tiles} tiles, ${info.features.toLocaleString()} features in ${esc(info.name)}.</div>`);
  } catch (e) { dlResult("Import failed", `<div class="dl-msg err">${esc(e.message)}</div>`); }
};

export { dataState, dl, loadArea, openLibrary, setDataState };
