// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/pick-marks.js: click in the query, see it on the map. A set name, a statement's first word or shortcut, an
// element ID and a spatial filter (pick.js says where they are and what each shows) preview on the map when hovered; a
// click shows them there and in the Table and Data tabs. Only while the counts belong to the text as it is.
import { outlineField } from "./outline-field.js";
import { pickTargets, resolveTarget, targetAt } from "./pick.js";
import { endPreview, markPicked, pickedField, schedulePreview } from "./pick-preview.js";
import { setCountsField } from "./set-counts.js";
import { StateField } from "../vendor/codemirror-6/state.js";
import { Decoration, EditorView } from "../vendor/codemirror-6/view.js";

const pickMarks = Decoration.mark({ class: "cm-pick" });
const pickTargetsField = StateField.define({
  create: targetsOf,
  update: (v, tr) => (tr.docChanged ? targetsOf(tr.state) : v),
  provide: (f) => EditorView.decorations.from(f, v => v.deco),
});
function targetsOf(state) {
  const targets = pickTargets(state.doc.toString(), state.field(outlineField));
  return { targets, deco: Decoration.set(targets.filter(t => t.end > t.at).map(t => pickMarks.range(t.at, t.end)), true) };
}
/** What a target in the editor shows (pick.js resolveTarget, with its line), or null (no current counts, or nothing
 *  belongs to it). */
function resolved(state, target) {
  const counts = state.field(setCountsField);
  if (counts.stale || !counts.sets.length || !target) return null;
  const r = resolveTarget(target, counts.sets.map((s, k) => ({ ...s, k })), state.field(outlineField));
  return r && { ...r, line: state.doc.lineAt(target.at).number };
}
/** The target under a DOM element in the query, or null. */
function targetOfDom(view, el) {
  const span = el?.closest?.(".cm-pick");
  if (!span || !view.contentDOM.contains(span)) return null;
  return targetAt(view.state.field(pickTargetsField).targets, view.posAtDOM(span, 0));
}
const pickHandlers = EditorView.domEventHandlers({
  mouseover(ev, v) {
    if (ev.target.closest?.(".cm-setcounts")) return false;    // a count previews its own set
    const t = targetOfDom(v, ev.target), r = resolved(v.state, t);
    if (!r) { endPreview(); return false; }
    schedulePreview(v.state.field(setCountsField).actions, r, `text${t.at}`);
    return false;
  },
  mouseleave() { endPreview(); return false; },
  click(ev, v) {
    if (!v.state.selection.main.empty) return false;          // the end of a drag that selected text
    const t = targetOfDom(v, ev.target), r = resolved(v.state, t);
    if (!r) return false;
    endPreview();
    v.state.field(setCountsField).actions?.pick(r);
    markPicked(v, t);
    return false;                                            // the click still places the cursor
  },
});

export const pickMarking = [pickTargetsField, pickedField, pickHandlers];
