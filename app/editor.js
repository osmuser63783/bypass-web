// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/editor.js: the query editor: CodeMirror 6 on every screen (it edits through the browser's own text input,
// so phones keep their selection handles, copy and paste and keyboard), put together from its parts: the language's
// colours, completion and error help (assist.js), counts and hints (set-counts.js), and marks on the text.
import { call, DEFAULT_QUERY, LS } from "./core.js";
import { assist, assistKeys } from "./assist.js";
import { inputMarking } from "./input-marks.js";
import { outlineField } from "./outline-field.js";
import { pickMarking } from "./pick-marks.js";
import { clearPicked as clearPickedIn } from "./pick-preview.js";
import { overpassQL } from "./query-language.js";
import { queryNotes } from "./query-notes.js";
import { setCountsEffect, setCountsField } from "./set-counts.js";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "../vendor/codemirror-6/commands.js";
import { bracketMatching, indentUnit } from "../vendor/codemirror-6/language.js";
import { EditorState } from "../vendor/codemirror-6/state.js";
import { drawSelection, EditorView, highlightSpecialChars, keymap, lineNumbers } from "../vendor/codemirror-6/view.js";

const handlers = { change: [], run: [] };            // cm.on's
let queryLoads = 0;                       // queries put in the editor (examples, saved queries, links), for run.js
const view = new EditorView({
  parent: document.getElementById("editor"),
  state: EditorState.create({
    doc: LS.get("query", DEFAULT_QUERY),
    extensions: [
      lineNumbers(), highlightSpecialChars(), history(), drawSelection(), bracketMatching(),
      indentUnit.of("  "), EditorView.lineWrapping,
      overpassQL, outlineField, setCountsField, queryNotes, inputMarking, pickMarking, assist(call),
      keymap.of([{ key: "Mod-Enter", run: () => { for (const f of handlers.run) f(); return true; } },
        ...assistKeys, indentWithTab, ...defaultKeymap, ...historyKeymap]),
      EditorView.contentAttributes.of({ "aria-label": "Overpass query", autocapitalize: "off", autocorrect: "off", spellcheck: "false" }),
      EditorView.updateListener.of(u => {
        if (!u.docChanged) return;
        if (u.transactions.some(t => t.isUserEvent("setValue"))) queryLoads++;
        LS.set("query", cm.getValue());
        for (const f of handlers.change) f();
      }),
    ],
  }),
});
/** The editor as the rest of the page uses it. on("change", f): the text changed; on("run", f): Ctrl/Cmd+Enter. */
const cm = {
  getValue: () => view.state.doc.toString(),
  setValue: (text) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: "setValue" }),
  focus: () => view.focus(),
  refresh: () => view.requestMeasure(),
  on: (event, f) => { handlers[event].push(f); },
  view,
};
/** Shows a run's sets, the statement it failed in, if any, and its hints (no sets and no failure remove them);
 *  `actions` (picked-sets.js setActions): what a click or hover on a count or on the query does. */
function showSetCounts(sets, failure = null, actions = null, hints = []) {
  view.dispatch({ effects: setCountsEffect.of({ sets: sets ?? [], failure, actions, hints }) });
}
/** No clicked text marked. */
const clearPicked = () => clearPickedIn(view);

export { clearPicked, cm, queryLoads, showSetCounts };
