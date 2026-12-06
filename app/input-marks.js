// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/input-marks.js: where a statement's input comes from (src/flow.js inputsOf). For the statement under the
// mouse (on touch screens, the one holding the cursor), where it reads a set is tinted, and the statement that wrote
// that set gets a lighter tint. Colours only: text that comes and goes with the mouse would move the lines under it.
import { CAN_HOVER } from "./core.js";
import { outlineField } from "./outline-field.js";
import { inputsOf } from "../src/flow.js";
import { statementAt } from "../src/outline.js";
import { StateEffect, StateField } from "../vendor/codemirror-6/state.js";
import { Decoration, EditorView } from "../vendor/codemirror-6/view.js";

const hoverEffect = StateEffect.define();          // the seq of the statement under the mouse, or null
const inputsField = StateField.define({
  create: (state) => ({ inputs: inputsOf(state.field(outlineField)), hover: null }),
  update(v, tr) {
    let { inputs, hover } = v;
    if (tr.docChanged) { inputs = inputsOf(tr.state.field(outlineField)); hover = null; }
    for (const e of tr.effects) if (e.is(hoverEffect)) hover = e.value;
    return inputs === v.inputs && hover === v.hover ? v : { inputs, hover };
  },
});
const inputMarks = EditorView.decorations.compute([inputsField, "selection"], (state) => {
  const { inputs, hover } = state.field(inputsField), o = state.field(outlineField);
  const seq = CAN_HOVER ? hover : statementAt(o, state.selection.main.head)?.seq ?? null;
  const doc = state.doc, ranges = [];
  for (const r of inputs.get(seq) ?? []) {
    if (!r.from || r.end > doc.length) continue;
    ranges.push(Decoration.mark({ class: "cm-reads" }).range(r.at, r.end));
    if (r.from.end <= doc.length && r.from.seq !== seq) ranges.push(Decoration.mark({ class: "cm-source" }).range(r.from.at, r.from.end));
  }
  return Decoration.set(ranges, true);
});
const inputHandlers = EditorView.domEventHandlers({
  mousemove(ev, v) {
    const pos = v.posAtCoords({ x: ev.clientX, y: ev.clientY }, false);
    const line = pos === null ? null : v.state.doc.lineAt(pos);
    // past the end of a line's text (the counts and notes) is no statement
    const inText = !!line && (pos < line.to || v.coordsAtPos(line.to)?.right >= ev.clientX);
    const seq = inText ? statementAt(v.state.field(outlineField), pos)?.seq ?? null : null;
    if (seq !== v.state.field(inputsField).hover) v.dispatch({ effects: hoverEffect.of(seq) });
    return false;
  },
  mouseleave(ev, v) { if (v.state.field(inputsField).hover !== null) v.dispatch({ effects: hoverEffect.of(null) }); return false; },
});

export const inputMarking = [inputsField, inputMarks, inputHandlers];
