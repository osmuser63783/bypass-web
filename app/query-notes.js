// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/query-notes.js: unused results and empty inputs (src/flow.js). A statement whose result nothing reads or
// prints is dimmed, with a note at the end of its line saying why; queries in a row that replace each other (a forgotten
// union) get a button that wraps them in ( … );. A set read where nothing has written it is marked, with a note at its
// first reader; a query with no `out` gets an offer to add one. From the text alone, so they show while the query is
// written, but only once typing pauses: a query is unfinished at every `;`. Those already shown follow each edit.
import { outlineField } from "./outline-field.js";
import { emptyInputs, missingOut, setName, unusedResults } from "../src/flow.js";
import { StateEffect, StateField } from "../vendor/codemirror-6/state.js";
import { Decoration, EditorView, WidgetType } from "../vendor/codemirror-6/view.js";

const UNUSED_DELAY_MS = 1500;
const pausedEffect = StateEffect.define();         // typing has paused
const unusedField = StateField.define({
  create: unusedOf,
  update: (v, tr) => ((tr.docChanged && v.size) || tr.isUserEvent("setValue") || tr.effects.some(e => e.is(pausedEffect)) ? unusedOf(tr.state) : v),
  provide: (f) => EditorView.decorations.from(f, v => v),
});
let unusedTimer = null;
const whenPaused = EditorView.updateListener.of(u => {
  if (!u.docChanged) return;
  clearTimeout(unusedTimer);
  unusedTimer = setTimeout(() => u.view.dispatch({ effects: pausedEffect.of(null) }), UNUSED_DELAY_MS);
});
function unusedOf(state) {
  const doc = state.doc, o = state.field(outlineField), found = unusedResults(o).filter(u => u.end <= doc.length);
  const marks = found.map(u => Decoration.mark({ class: "cm-unused", attributes: { title: u.text } }).range(u.at, u.end));
  const byLine = new Map();
  for (const u of found) {
    const line = doc.lineAt(u.at);
    if (!byLine.has(line.number)) byLine.set(line.number, { to: line.to, items: [] });
    byLine.get(line.number).items.push(u);
  }
  const notes = [...byLine.values()].map(({ to, items }) => Decoration.widget({ widget: new UnusedWidget(items), side: 2 }).range(to));
  const noted = new Set();
  for (const r of emptyInputs(o)) {
    if (r.end > doc.length) continue;
    marks.push(Decoration.mark({ class: "cm-reads-empty" }).range(r.at, r.end));
    if (!noted.has(r.name)) notes.push(Decoration.widget({ widget: new EmptyWidget(r.name), side: 2 }).range(doc.lineAt(r.at).to));
    noted.add(r.name);
  }
  const out = missingOut(o);
  if (out && out.from <= doc.length) notes.push(Decoration.widget({ widget: new NoOutWidget(out), side: 2 }).range(doc.lineAt(Math.max(0, out.from - 1)).to));
  return Decoration.set([...marks, ...notes], true);
}
/** A set read where nothing has written it. */
class EmptyWidget extends WidgetType {
  constructor(name) { super(); this.name = name; }
  eq(other) { return other.name === this.name; }
  toDOM() {
    const note = document.createElement("span");
    note.className = "cm-unused-note cm-empty-note";
    note.textContent = `${setName(this.name)} is empty here`;
    note.title = this.name === "_" ? "Nothing before this writes the default set. Results kept with ->.name are read as .name."
      : `Nothing before this writes .${this.name}.`;
    return note;
  }
}
/** A query with no `out`: it runs and prints nothing. A button adds `out geom;` after its last statement. */
class NoOutWidget extends WidgetType {
  constructor(out) { super(); this.out = out; }
  eq(other) { return other.out.from === this.out.from && other.out.insert === this.out.insert; }
  toDOM(view) {
    const group = document.createElement("span");
    group.className = "cm-unused-note";
    const note = document.createElement("span");
    note.textContent = "nothing printed";
    note.title = "This query has no out, so it prints nothing.";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cm-setcount hint";
    b.textContent = "+ out geom";
    b.title = "Add out geom; after the last statement: every result with its geometry.";
    b.onclick = () => view.dispatch({ changes: this.out, userEvent: "input" });
    group.append(note, b);
    return group;
  }
}
class UnusedWidget extends WidgetType {
  constructor(items) { super(); this.items = items; }
  eq(other) { return JSON.stringify(other.items) === JSON.stringify(this.items); }
  toDOM(view) {
    const group = document.createElement("span");
    group.className = "cm-unused-note";
    const note = document.createElement("span");
    note.textContent = "unused";
    note.title = this.items.map(u => u.text).join(" ");
    group.append(note);
    for (const u of this.items.filter(u => u.fix)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cm-setcount hint";
      b.textContent = "( … )";
      b.title = `Put lines ${u.fix.lines[0]}–${u.fix.lines[1]} in a union, ( … );, to keep all of them.`;
      b.onclick = () => wrapInUnion(view, u.fix);
      group.append(b);
    }
    return group;
  }
}
/** Wraps a span of statements in `(` and `);`, its lines indented. */
function wrapInUnion(view, { from, to }) {
  const doc = view.state.doc, changes = [{ from, insert: "(\n  " }];
  for (let l = doc.lineAt(from).number + 1; l <= doc.lineAt(to).number; l++) changes.push({ from: doc.line(l).from, insert: "  " });
  changes.push({ from: to, insert: "\n);" });
  view.dispatch({ changes, userEvent: "input" });
}

export const queryNotes = [unusedField, whenPaused];
