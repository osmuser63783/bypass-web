// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/notes.js: the Notes tab: what a run has to say besides its results, with their number on the tab.
import { esc } from "./core.js";

/** A note added after a run (e.g. the front matter's style failing to load once the results are drawn). */
export function addNote(text) {
  const box = document.getElementById("notes");
  if ([...box.querySelectorAll(".note")].some(n => n.textContent === text)) return;
  if (box.querySelector(".empty")) box.innerHTML = "";
  box.insertAdjacentHTML("beforeend", `<div class="note">${esc(text)}</div>`);
  badge(box.querySelectorAll(".note").length);
}
/** The number on the tab. */
export function badge(n) { const b = document.getElementById("nbadge"); b.hidden = !n; b.textContent = n; }
export function showNotes(notes, expanded) {
  const box = document.getElementById("notes");
  let h = "";
  for (const t of notes || []) h += `<div class="note">${esc(t)}</div>`;
  if (expanded) h += `<div class="note info">Expanded query:<pre>${esc(expanded.replace(/^\s*\n/, ""))}</pre></div>`;
  box.innerHTML = h || '<div class="empty">No notes.</div>';
  badge((notes || []).length);
}
