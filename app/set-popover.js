// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/set-popover.js: what a statement's set holds (the worker's setSummary), shown after a short hover on its
// count in the editor.
const POPOVER_DELAY_MS = 250;            // a pointer passing over a count doesn't open it
const POPOVER_GAP_PX = 6;
const popover = document.createElement("div");
popover.className = "setpop";
popover.hidden = true;
popover.setAttribute("role", "tooltip");
document.body.append(popover);
let popoverTimer = null, popoverFor = null;
/** Opens the popover under `anchor` for set `s`, once `describe()` has said what it holds. */
export function scheduleSetPopover(anchor, s, describe) {
  clearTimeout(popoverTimer);
  popoverFor = anchor;
  popoverTimer = setTimeout(async () => {
    let summary;
    try { summary = await describe(); } catch (e) { summary = { error: e.message }; }
    if (popoverFor !== anchor || !summary) return;           // the pointer left meanwhile
    popover.replaceChildren(...summaryRows(summary, s));
    popover.hidden = false;
    const a = anchor.getBoundingClientRect(), w = popover.offsetWidth;
    popover.style.left = Math.max(POPOVER_GAP_PX, Math.min(a.left, innerWidth - w - POPOVER_GAP_PX)) + "px";
    popover.style.top = (a.bottom + POPOVER_GAP_PX) + "px";
  }, POPOVER_DELAY_MS);
}
export function hideSetPopover() { clearTimeout(popoverTimer); popoverFor = null; popover.hidden = true; }
/** The popover's lines: size and types, what the elements are, common tags and keys, and what a click does. */
function summaryRows(m, s) {
  const row = (label, text, cls) => {
    const d = document.createElement("div");
    if (cls) d.className = cls;
    if (label) { const b = document.createElement("b"); b.textContent = label + " "; d.append(b); }
    d.append(text);
    return d;
  };
  const list = (pairs) => pairs.map(([what, n]) => `${what} ${n.toLocaleString()}`).join(" · ");
  if (m.error) return [row("", m.error, "muted")];
  const rows = [row("", [`${m.total.toLocaleString()} element${m.total === 1 ? "" : "s"}`, list(m.types)].filter(Boolean).join(" · "))];
  if (m.presets.length) rows.push(row("Objects", list(m.presets), "part"));
  if (m.tags.length) rows.push(row("Tags", list(m.tags), "part"));
  if (m.keys.length) rows.push(row("Keys", list(m.keys), "part"));
  if (m.untagged) rows.push(row("", `${m.untagged.toLocaleString()} without tags`));
  if (m.lookedAt < m.total) rows.push(row("", `Tags of the first ${m.lookedAt.toLocaleString()}.`, "muted"));
  if (s.runs > 1) rows.push(row("", `Last of ${s.runs.toLocaleString()} runs.`, "muted"));
  if (m.total) rows.push(row("", "Click to show on the map.", "part muted"));
  return rows;
}
