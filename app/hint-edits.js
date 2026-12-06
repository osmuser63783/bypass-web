// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/hint-edits.js: what a click on a hint (src/hints.js) changes in the query, as text changes
// [{ from, to, insert }]. No DOM: it also runs in Node.

/** Where each line of a text starts and what it holds: line numbers count from 1. */
function lineOf(text, number) {
  const lines = text.split("\n");
  if (!(number >= 1 && number <= lines.length)) return null;
  const from = lines.slice(0, number - 1).reduce((n, l) => n + l.length + 1, 0);
  return { from, text: lines[number - 1] };
}

/** The changes for a hint, or null when its line has no single place it fits. */
export function hintChanges(text, hint) {
  if (!hint.apply) return null;
  return hint.apply.edits ? severalLines(text, hint.apply.edits) : oneLine(text, hint.line, [hint.apply].flat());
}

/** The first of the alternatives ({ pattern, replacement }) that matches the line exactly once. */
function oneLine(text, number, alternatives) {
  const line = lineOf(text, number);
  if (!line) return null;
  for (const { pattern, replacement } of alternatives) {
    const matches = [...line.text.matchAll(new RegExp(pattern, "g"))];
    if (matches.length !== 1) continue;
    // replaced in the whole line: a pattern may look at what comes after its match, and $1 is the hint's to use
    const replaced = line.text.replace(new RegExp(pattern), replacement);
    const start = matches[0].index, end = start + matches[0][0].length;
    return [{ from: line.from + start, to: line.from + end, insert: replaced.slice(start, replaced.length - (line.text.length - end)) }];
  }
  return null;
}

/** A fix in several lines ([{ line, pattern, replacement, optional }]): every match on each line is replaced, but a line
 *  that isn't optional must match exactly once, else nothing changes. */
function severalLines(text, edits) {
  const changes = [];
  for (const { line: number, pattern, replacement, optional } of edits) {
    const line = lineOf(text, number);
    const matches = line ? [...line.text.matchAll(new RegExp(pattern, "g"))] : [];
    if (!line || (!optional && matches.length !== 1)) return null;
    for (const m of matches) changes.push({ from: line.from + m.index, to: line.from + m.index + m[0].length, insert: replacement });
  }
  return changes;
}
