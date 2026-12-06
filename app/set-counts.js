// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/set-counts.js: each statement's result set in the editor: its size at the end of the line the statement
// starts on, as a button that shows the set (picked-sets.js). Statements sharing a line share one group, in the order
// they ran; one that failed or ran out of time gets a marker instead. Hints (src/hints.js) sit beside the counts. New
// counts come after each Run and while the query is written; an edit moves them along and dims them until new ones come.
import { CAN_HOVER, setStatus } from "./core.js";
import { hintChanges } from "./hint-edits.js";
import { endPreview, markPicked, schedulePreview } from "./pick-preview.js";
import { hideSetPopover, scheduleSetPopover } from "./set-popover.js";
import { StateEffect, StateField } from "../vendor/codemirror-6/state.js";
import { Decoration, EditorView, WidgetType } from "../vendor/codemirror-6/view.js";

// { sets: [{ line, into, runs, count, … }] (Engine.keptSets), failure, hints, actions: picked-sets.js setActions, or null }
export const setCountsEffect = StateEffect.define();
class SetCountsWidget extends WidgetType {
  constructor(items) { super(); this.items = items; }
  eq(other) { return JSON.stringify(other.items) === JSON.stringify(this.items); }
  toDOM(view) {
    const group = document.createElement("span");
    group.className = "cm-setcounts";
    group.setAttribute("aria-label", "Result sets");
    group.textContent = "→";
    for (const s of this.items) group.append(s.failure ? failureMark(s) : s.hint ? hintButton(view, s) : countButton(view, s));
    return group;
  }
}
function countButton(view, s) {
  const actions = () => view.state.field(setCountsField).actions;      // those of the latest run: the button may outlive its own
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-setcount" + (s.count ? "" : " empty");
  const mark = typeMark(s.types);
  if (mark) b.append(mark);
  b.append((s.into === "_" ? "" : "." + s.into + " ") + s.count.toLocaleString());
  if (!CAN_HOVER) b.title = s.runs > 1 ? `Show on the map (last of ${s.runs.toLocaleString()} runs)` : "Show on the map";
  b.onclick = () => { hideSetPopover(); actions()?.pick({ k: s.k, set: s }); markPicked(view, null); };
  if (CAN_HOVER) {
    b.onmouseenter = b.onfocus = () => {
      scheduleSetPopover(b, s, () => actions()?.describe(s.k));
      schedulePreview(actions(), { k: s.k, set: s }, "count" + s.k);
    };
    b.onmouseleave = b.onblur = () => { hideSetPopover(); endPreview(); };
  }
  return b;
}
// ---- type marks: a set of one type gets its type's mark before its count, in the map's colours (the mark of an area
// is the map's area outline), so `rel[…]` → relation 1 and `(area)` → 0 on the next line already tell the story
const TYPE_NAMES = ["node", "way", "relation", "area", "derived"];
/** The mark for a set's types ([nodes, ways, relations, areas, derived] counts), or null for a mixed or uncounted set. */
function typeMark(types) {
  const present = types ? types.map((n, t) => (n ? t : -1)).filter(t => t >= 0) : [];
  if (present.length !== 1) return null;
  const name = TYPE_NAMES[present[0]], m = document.createElement("span");
  m.className = "cm-type t-" + name;
  m.title = name === "derived" ? "Derived elements (make, convert)" : `All ${name}s`;
  m.setAttribute("aria-label", m.title);
  return m;
}

/** A near variant that finds markedly more (worker hints.js): its count, and a click puts it in the query. */
function hintButton(view, h) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-setcount hint";
  b.textContent = `${h.label} ${h.count.toLocaleString()}`;
  b.title = h.text + (h.apply ? " Click to use it." : "");
  b.disabled = !h.apply;
  b.onclick = () => applyHint(view, h);
  return b;
}
/** Puts a hint's variant into the query, if the counts are current and it has one place to go. */
function applyHint(view, h) {
  if (view.state.field(setCountsField).stale) return;
  const changes = hintChanges(view.state.doc.toString(), h);
  if (changes) view.dispatch({ changes, userEvent: "input" });
  else setStatus(`Change it in line ${h.line} yourself: ${h.label}`);
}
function failureMark(f) {
  const m = document.createElement("span");
  m.className = "cm-setcount failed";
  m.textContent = f.timedOut ? "timed out" : "error";
  m.title = f.message;
  return m;
}
/** The widgets for a run's sets and failure, one group per line (lines past the end of the text are skipped). */
function setCountDecorations(doc, { sets, failure, hints }) {
  const byLine = new Map();
  const add = (line, item) => {
    if (!(line >= 1 && line <= doc.lines)) return;
    if (!byLine.has(line)) byLine.set(line, []);
    byLine.get(line).push(item);
  };
  sets.forEach((s, k) => { if (!s.loop) add(s.line, { ...s, k }); });     // one round's members say little as a count
  if (failure) add(failure.line, { failure: true, ...failure });
  for (const h of hints ?? []) add(h.line, { hint: true, ...h });
  const lines = [...byLine.keys()].sort((a, b) => a - b);
  return Decoration.set(lines.map(l => Decoration.widget({ widget: new SetCountsWidget(byLine.get(l)), side: 1 }).range(doc.line(l).to)));
}
export const setCountsField = StateField.define({
  create: () => ({ deco: Decoration.none, stale: false, sets: [], actions: null }),
  update(v, tr) {
    for (const e of tr.effects) {
      if (!e.is(setCountsEffect)) continue;
      const { sets, failure, actions } = e.value, any = sets.length || failure;
      return { deco: any ? setCountDecorations(tr.state.doc, e.value) : Decoration.none, stale: false, sets, actions };
    }
    return tr.docChanged ? { ...v, deco: v.deco.map(tr.changes), stale: true } : v;
  },
  provide: (f) => [
    EditorView.decorations.from(f, v => v.deco),
    EditorView.editorAttributes.from(f, v => (v.stale ? { class: "cm-sets-stale" } : v.sets.length ? { class: "cm-sets-live" } : {})),
    EditorView.updateListener.of(u => { if (u.startState.field(f) !== u.state.field(f)) hideSetPopover(); }),     // its count moved or went
  ],
});
