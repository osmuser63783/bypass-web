// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/assist.js: help while writing a query: brackets and quotes that close themselves, completion
// (complete.js), and syntax errors underlined where they are, by the engine's own parser (src/outline.js), with plain
// words and a fix (error-help.js). An ES module without the page: editor.js passes the worker's call().
import { outline } from "../src/outline.js";
import { complete } from "./complete.js";
import { helpFor, wrongWordAt } from "./error-help.js";
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap,
  completionStatus } from "../vendor/codemirror-6/autocomplete.js";
import { linter } from "../vendor/codemirror-6/lint.js";

const LINT_DELAY_MS = 500;              // after typing pauses: no red while a word is half written
const REGEX_CHARS = /[\^$|*]|\.\*/;     // in a value after `=`: special only with `~`
const KEY_WRITTEN = /^\[\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\w:]+)/;

const syntaxNotes = linter((view) => {
  const text = view.state.doc.toString();
  if (!text.trim()) return [];
  const o = outline(text);
  if (o.error) {
    const from = wrongWordAt(o.error, text);
    const word = /^(?:\w+|[^\s;]*)/.exec(text.slice(from))[0];
    return [{ from, to: from + word.length, severity: "error", message: o.error.message, ...helpFor(o.error, text) }];
  }
  return notesFor(o, text);
}, { delay: LINT_DELAY_MS });

const edit = (from, to, insert) => (view) => view.dispatch({ changes: { from, to, insert } });

/** Notes on a query that parses: things it does that people seldom mean. (A query with no out: query-notes.js says so.) */
export function notesFor(o, text) {
  const notes = [];
  for (const s of o.statements) {
    if (s.kind !== "query") continue;
    for (const f of s.st.filters) {
      if ((f.kind !== "eq" && f.kind !== "ne") || !REGEX_CHARS.test(f.value) || f.at === undefined) continue;
      const written = text.slice(f.at, f.end), op = /!?=/.exec(written);
      if (!op) continue;
      if (f.value === "*") {                                         // [shop="*"]: meant "any value"
        const key = KEY_WRITTEN.exec(written)?.[1] ?? f.key;
        const fix = f.kind === "eq" ? `[${key}]` : `[!${key}]`;
        notes.push({ from: f.at, to: f.end, severity: "info",
          message: `${op[0]} "*" looks for the value * itself. For ${f.kind === "eq" ? "any value" : "no value"}, write ${fix}.`,
          actions: [{ name: `Use ${fix}`, apply: edit(f.at, f.end, fix) }] });
        continue;
      }
      notes.push({ from: f.at, to: f.end, severity: "info",
        message: `${op[0]} compares the whole value as written; ^ $ | * are only special after ~.`,
        actions: [{ name: `Use ${op[0] === "=" ? "~" : "!~"}`, apply: edit(f.at + op.index, f.at + op.index + op[0].length, op[0] === "=" ? "~" : "!~") }] });
    }
  }
  return notes;
}

/** The editor's extensions for all of this, with `call` for the worker. */
export const assist = (call) => [closeBrackets(), syntaxNotes,
  autocompletion({ override: [(c) => complete(c, call)], icons: false, activateOnCompletion: (o) => !!o.again })];
/** Tab takes the suggestion while the list is open. The list ignores keys for a moment after it opens (so a key meant for
 *  the text doesn't pick one); Tab then does nothing rather than indent the line. */
const takeSuggestion = { key: "Tab", run: (view) => completionStatus(view.state) === "active" && (acceptCompletion(view), true) };
/** The keys that go before the page's own (Backspace in an empty pair; arrows, Enter and Tab in the completion list). */
export const assistKeys = [...closeBracketsKeymap, ...completionKeymap, takeSuggestion];
