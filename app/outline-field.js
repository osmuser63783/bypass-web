// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/outline-field.js: the outline of the query in the editor (src/outline.js), worked out once per edit for
// all that marks the query: clickable places, inputs, unused results.
import { outline } from "../src/outline.js";
import { StateField } from "../vendor/codemirror-6/state.js";

export const outlineField = StateField.define({
  create: (state) => outline(state.doc.toString()),
  update: (o, tr) => (tr.docChanged ? outline(tr.state.doc.toString()) : o),
});
