// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/saved-queries.js: the Examples menu, with the queries saved in this browser at its top, and Save.
import { button, flash, LS, setStatus, TOUCH } from "./core.js";
import { cm } from "./editor.js";

const sel = document.getElementById("examples");
/** The examples menu, by group, after the saved queries. */
function fillExamples() {
  sel.innerHTML = '<option value="">Examples…</option>';
  const saved = savedQueries();
  if (saved.length) {
    const g = document.createElement("optgroup"); g.label = "Saved queries";
    saved.forEach((x, i) => { const o = document.createElement("option"); o.value = "s" + i; o.textContent = x.name; g.appendChild(o); });
    const o = document.createElement("option"); o.value = "manage"; o.textContent = "Rename or delete saved queries…"; g.appendChild(o);
    sel.appendChild(g);
  }
  const groups = new Map();
  for (const [i, x] of EXAMPLES.entries()) {
    if (!groups.has(x.group)) { const g = document.createElement("optgroup"); g.label = x.group; groups.set(x.group, g); sel.appendChild(g); }
    const o = document.createElement("option"); o.value = i; o.textContent = x.name;
    groups.get(x.group).appendChild(o);
  }
}
// ---- saved queries (as Overpass Turbo's Save/Load): kept in this browser, listed at the top of Examples
function savedQueries() { try { return JSON.parse(LS.get("saved", "[]")); } catch (e) { return []; } }
function storeSaved(list) { LS.set("saved", JSON.stringify(list)); fillExamples(); }
/** A name for the editor's query: its first comment, or the date. */
function defaultQueryName(q) {
  const c = /^\s*\/\/\s*(.+)$/m.exec(q.replace(/^---[\s\S]*?\n---\s*\n/, ""));
  return c ? c[1].slice(0, 60) : "Query of " + new Date().toLocaleDateString();
}
document.getElementById("savebtn").onclick = (ev) => {
  const q = cm.getValue();
  if (!q.trim()) { setStatus("The editor is empty.", "err"); return; }
  const name = prompt("Name for this query:", defaultQueryName(q));
  if (name === null || !name.trim()) return;
  const list = savedQueries(), at = list.findIndex(x => x.name === name.trim());
  if (at >= 0 && !confirm(`Replace the saved query “${name.trim()}”?`)) return;
  const entry = { name: name.trim().slice(0, 80), query: q, saved: Date.now() };
  if (at >= 0) list[at] = entry; else list.unshift(entry);
  storeSaved(list);
  flash(ev.currentTarget, "Saved");
  setStatus(`Saved “${entry.name}” to Examples.`, "ok");
};
const savedov = document.getElementById("savedov");
function openSaved() {
  const list = savedQueries(), t = document.getElementById("sv-list");
  t.innerHTML = list.length ? "" : '<tr><td class="muted">None yet. Use Save to add one.</td></tr>';
  list.forEach((x, i) => {
    const tr = document.createElement("tr"), [name, when, acts] = ["td", "td", "td"].map(t => document.createElement(t));
    name.textContent = x.name; when.className = "muted"; when.textContent = new Date(x.saved).toLocaleDateString();
    const div = document.createElement("div"); div.className = "acts";
    div.append(button("Load", () => { cm.setValue(x.query); savedov.hidden = true; }),
      button("Rename", () => {
        const n = prompt("New name:", x.name)?.trim();
        if (n) { list[i].name = n.slice(0, 80); storeSaved(list); openSaved(); }
      }),
      button("Delete", () => { if (confirm(`Delete the saved query “${x.name}”?`)) { list.splice(i, 1); storeSaved(list); openSaved(); } }));
    acts.append(div); tr.append(name, when, acts); t.append(tr);
  });
  savedov.hidden = false;
}
document.getElementById("sv-close").onclick = () => { savedov.hidden = true; };
savedov.addEventListener("click", ev => { if (ev.target === savedov) savedov.hidden = true; });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") savedov.hidden = true; });
sel.onchange = () => {
  const v = sel.value; sel.value = "";
  if (v === "") return;
  if (v === "manage") { openSaved(); return; }
  cm.setValue(v[0] === "s" ? savedQueries()[+v.slice(1)]?.query ?? "" : EXAMPLES[+v].q);
  if (!TOUCH) cm.focus();                         // on a phone, focus would pop up the keyboard
};
fillExamples();
