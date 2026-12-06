// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/pick-preview.js: hovering a count or a place in the query previews its set on the map, after a moment;
// the text clicked last stays marked until Back to results or the next Run.
import { StateEffect, StateField } from "../vendor/codemirror-6/state.js";
import { Decoration, EditorView } from "../vendor/codemirror-6/view.js";

const PREVIEW_DELAY_MS = 350;            // a pointer passing over the query doesn't flash the map
let previewTimer = null, previewFor = null, previewActions = null;
/** Previews `p` (picked-sets.js setActions) unless the pointer leaves first; `key` tells one place from another. */
export function schedulePreview(actions, p, key) {
  if (previewFor === key) return;
  endPreview();
  previewFor = key;
  previewActions = actions;
  previewTimer = setTimeout(() => actions?.preview(p), PREVIEW_DELAY_MS);
}
export function endPreview() {
  if (previewFor === null) return;
  clearTimeout(previewTimer);
  previewFor = null;
  previewActions?.endPreview();
}

const pickedEffect = StateEffect.define();         // { from, to } of the clicked text, or null
const pickedMark = Decoration.mark({ class: "cm-picked" });
export const pickedField = StateField.define({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(pickedEffect)) return e.value ? Decoration.set([pickedMark.range(e.value.from, e.value.to)]) : Decoration.none;
    }
    return v.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f, v => v),
});
export function markPicked(view, target) {
  view.dispatch({ effects: pickedEffect.of(target ? { from: target.at, to: target.end } : null) });
}
export function clearPicked(view) { if (view.state.field(pickedField).size) markPicked(view, null); }
