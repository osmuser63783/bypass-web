// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/complete.js: what the query editor offers while you type. complete-context.js says what the cursor is
// in; each such place has its function here and its words in complete-words.js, so only what can stand at the cursor is
// offered, and nothing where nothing can be known. Tags, values and place names come from the open saved area, through
// the worker's call(); names of sets only from the query.
// No DOM: it also runs in Node.
import { outline, setRefs, standIns } from "../src/outline.js";
import { escapeRegex } from "../src/text.js";
import { BLOCKS, contextAt, expressionKind, frontMatterEnd, QUERY } from "./complete-context.js";
import { AFTER_SET, ANYWHERE, COUNT_TYPES, CSV_FIELDS, CSV_HEADER, ELSE, FILTERS, GEOMETRY, IGNORE_CASE, KEYS, makeGroup, OF_ELEMENT,
  OF_GROUP, OF_MEMBER, OF_SET, OUT_WORDS, OUTSIDE_UNIONS, PROPERTIES, RECURSION_FILTERS, RECURSIONS, SETTINGS, SHORTCUTS, snippet,
  TYPES, word } from "./complete-words.js";

const SUGGESTIONS = 30;                 // tags, values
const PLAIN_WORD = /^[A-Za-z0-9_]+$/;   // keys and values that need no quotes in Overpass QL

/**
 * The completions at the cursor, or null; `call(cmd, args)` asks the worker for tags and places. The functions below take
 * `c`, the cursor's surroundings: what contextAt gives, the text before the cursor (front matter blanked), and in the
 * innermost open bracket (`top`, of `kind`) what is written so far: `raw`, up to an open string, and `inner`, with strings
 * and shortcuts masked; `typedString` the open string's text or null, `typedWord` the word at the cursor.
 */
export async function complete({ state, pos, explicit }, call) {
  const all = state.doc.toString(), skip = frontMatterEnd(all);
  if (pos < skip) return null;                                 // Overpass words mean nothing in front matter
  const text = all.slice(0, skip).replace(/[^\n]/g, " ") + all.slice(skip, pos);
  const at = contextAt(text);
  if (at.comment) return null;
  const ask = (cmd, args) => call(cmd, args).catch(() => []);
  if (at.shortcut !== undefined) return inShortcut(text.slice(at.shortcut), { pos, closed: all.startsWith("}}", pos), ask });

  const top = at.stack.at(-1), kind = top?.kind;
  const c = { ...at, all, text, pos, explicit, ask, top, kind,
    inner: top ? at.code.slice(top.at + 1) : "",
    raw: top ? text.slice(top.at + 1, at.string === null ? pos : at.string - 1) : "",
    typedString: at.string === null ? null : text.slice(at.string),
    typedWord: /\w*$/.exec(at.code)[0] };
  if (kind === "tag") return inTag(c);
  if (kind === "key") return inKey(c);
  if (c.typedString !== null) return null;                     // any other string
  if (kind === "setting") return inSetting(c);
  if (kind === "csv") return inCsv(c);
  if (kind === "count") return c.typedWord || explicit ? list(c, c.typedWord, COUNT_TYPES) : null;
  const of = expressionKind(top, at.code);
  if (of) return inExpressionBracket(c, of);
  if (kind === "brace") return inBrace(c);
  if (kind === "filter") return inFilter(c);
  return !top || BLOCKS.has(kind) ? inStatement(c) : null;
}

// ---- what is offered, as CodeMirror takes it
/** `options` in place of `typed`, the text just before the cursor. */
const list = ({ pos }, typed, options, validFor = /^\w*$/) => (options.length ? { from: pos - typed.length, options, validFor } : null);
/** The sets written before the cursor. */
const sets = (c, typed) => list(c, typed, ["_", ...setNames(c.text)].map(n =>
  ({ label: n, detail: n === "_" ? "the default set" : "set", type: "variable" })));
/** The saved area's keys; `apply(key)` is what is put in. */
async function keys({ pos, ask }, prefix, apply) {
  const found = await ask("tagSuggest", { prefix, limit: SUGGESTIONS });
  return { from: pos - prefix.length, filter: false,
    options: found.map(([k, n]) => ({ label: k, detail: n.toLocaleString(), type: "property", apply: apply(k) })) };
}
/** Text to put in a tag filter: as typed after an opening quote, else quoted when it isn't a plain word. */
const tagText = (s, quoted) => (quoted ? s.replace(/["\\]/g, "\\$&") : PLAIN_WORD.test(s) ? s : JSON.stringify(s));

// ---- the sets the query has
/** The names of the sets written before the cursor, the latest first. */
const setNames = (text) => [...new Set(setRefs(standIns(text)).filter(r => r.write).map(r => r.name).reverse())];
/** Those of them that hold areas, from the statements that are complete before `end`. */
function areaSets(text, end) {
  const holds = new Map([["_", false]]);
  for (const { st, depth } of outline(text.slice(0, end)).statements) {
    if (depth || st.kind === "out") continue;
    holds.set(st.into ?? "_", st.kind === "is_in" || st.kind === "map_to_area" || (st.kind === "query" && st.typeName === "area"));
  }
  return new Set([...holds].filter(([, is]) => is).map(([name]) => name));
}

/** Whether a statement before `end` writes the default set, `_` (or they don't parse, so it can't be told). */
function defaultWritten(text, end) {
  const { statements, error } = outline(text.slice(0, end));
  return !!error || statements.some(({ st }) => st.kind !== "out" && (st.into ?? "_") === "_");
}
/** The set the innermost `for` loop around the cursor puts its groups in, or null. */
function groupSet({ stack, code }) {
  const loop = stack.findLast(b => b.kind === "block" && /^\s*for\b/.test(code.slice(b.start, b.at)));
  return loop ? /->\s*\.(\w+)/.exec(code.slice(loop.start, loop.at))?.[1] ?? "_" : null;
}

// ---- in brackets
/** After `{{`. */
async function inShortcut(typed, { pos, closed, ask }) {
  const m = /^(?:geocode|nominatim)(Area|Id|Bbox|Coords):(.*)$/.exec(typed);
  if (m) {
    const places = await ask("placeSuggest", { prefix: m[2], kind: "geocode" + m[1] });
    return { from: pos - m[2].length, filter: false, options: places.map(([name, kind, partly]) =>
      ({ label: name, detail: partly ? `${kind} · partly loaded` : kind, type: "text" })) };
  }
  if (!PLAIN_WORD.test(typed) && typed) return null;
  return list({ pos }, typed, SHORTCUTS.map(o => ({ ...o, apply: o.label.endsWith(":") || closed ? o.label : o.label + "}}" })));
}

/** In a query's `[ … ]`: a value after the operator, `i` after a regex, else a key. */
async function inTag(c) {
  const { raw, typedString, explicit } = c, quoted = typedString !== null;
  const value = /^\s*(?:"([^"]*)"|'([^']*)'|([\w:]+))\s*(=|!=|~|!~)\s*([^"']*)$/.exec(raw);
  if (value) return tagValues(c, value[1] ?? value[2] ?? value[3], typedString ?? value[5], value[4].includes("~"));
  const flag = !quoted && /["']\s*,\s*(\w*)$/.exec(raw);
  if (flag && raw.includes("~")) return list(c, flag[1], [IGNORE_CASE]);
  const key = /^\s*!?\s*([\w:]*)$/.exec(raw)?.[1];
  if (key === undefined || (quoted && key) || (!quoted && !key && !explicit)) return null;
  return keys(c, typedString ?? key, k => tagText(k, quoted));
}
async function tagValues({ pos, ask, typedString }, key, written, regex) {
  const quoted = typedString !== null;
  const prefix = regex && quoted ? /[^|(^]*$/.exec(written)[0] : written;                 // after the last | of cafe|pub
  const values = await ask("tagSuggest", { key, prefix, limit: SUGGESTIONS });
  return { from: pos - prefix.length, filter: false, options: values.map(([v, n]) =>
    ({ label: v, detail: n.toLocaleString(), type: "text", apply: tagText(regex ? escapeRegex(v) : v, quoted) })) };
}

/** t["…"], is_tag("…"). */
function inKey(c) {
  const { raw, typedString, explicit } = c;
  if (typedString !== null) return /^\s*$/.test(raw) ? keys(c, typedString, k => tagText(k, true)) : null;
  return /^\s*\w+$/.test(raw) || (explicit && !raw.trim()) ? keys(c, raw.trim(), k => JSON.stringify(k)) : null;
}

function inSetting(c) {
  const m = /^\s*([\w:]*)$/.exec(c.raw);
  return m && list(c, m[1], SETTINGS, /^[\w:]*$/);
}

/** [out:csv( … )]: fields, then after `;` whether there's a first row with their names. */
function inCsv(c) {
  const { raw, inner, explicit } = c, header = /^[^;]*;\s*(\w*)$/.exec(raw);
  if (header) return list(c, header[1], CSV_HEADER);
  const field = /(?:^|,)\s*((?:::)?[\w:]*)$/.exec(inner)?.[1];
  if (field === undefined || inner.includes(";") || !(field || explicit)) return null;
  return field[0] === ":" || !field ? list(c, field, CSV_FIELDS, /^[\w:]*$/) : keys(c, field, k => tagText(k, false));
}

/** `({` on the way to `({{bbox}})`, its `}` already put in or not. */
function inBrace({ inner, pos, all }) {
  return inner ? null : { from: pos - 1, to: all[pos] === "}" ? pos + 1 : pos, options: [FILTERS[0][0]], filter: false };
}

/** In a query's `( … )`. */
function inFilter(c) {
  const { inner, explicit, code, start, stack, text } = c;
  const set = /^\s*(?:[a-z_]+\s*)?\.(\w*)$/.exec(inner);
  if (set) return sets(c, set[1]);
  const recursion = /^\s*([<>]{1,2})$/.exec(inner);
  if (recursion) return list(c, recursion[1], RECURSION_FILTERS, /^[<>]*$/);
  const typed = /^\s*(\w*)$/.exec(inner)?.[1];
  if (typed === undefined || (!typed && !explicit)) return null;
  const type = QUERY.exec(code.slice(start))?.[1].replace(/^rel$/, "relation") ?? "area";
  const named = setNames(text), areas = areaSets(text, stack[0].start);
  return list(c, typed, [
    ...named.filter(n => areas.has(n)).map(n => word(`area.${n}`, `inside the areas in .${n}`, 8)),
    ...FILTERS.filter(([, types]) => !types || types.includes(type)).map(([o]) => o),
    ...named.filter(n => !areas.has(n)).map(n => snippet(`around.${n}:\${1:100}`, `around.${n}:100`, `metres around .${n}`, 4)),
  ]);
}

// ---- in an expression
function inExpressionBracket(c, kind) {
  const loop = /^\s*for\b[^(]*\($/.test(c.code.slice(c.start, c.top.at + 1));
  return inExpression(c, c.kind === "filter" ? c.inner.replace(/^\s*if\s*:/, "") : c.inner, loop ? "for" : kind);
}
/** `written`: the expression so far, masked; `kind`: complete-context.js's, or "for" for a loop's. */
function inExpression(c, written, kind) {
  if (/::\s*\w*$/.test(written)) return null;
  const ofSet = /(?:^|[^\w.])[A-Za-z_]\w*\.(\w*)$/.exec(written);
  if (ofSet) return list(c, ofSet[1], [...OF_SET, word("val", "the value a for loop groups by")]);
  if (/[\w.]\.\w*$|\d\w*$/.test(written) || (!c.typedWord && !c.explicit)) return null;
  return list(c, c.typedWord, expressionWords(kind, groupSet(c)));
}
function expressionWords(kind, group) {
  if (GEOMETRY[kind]) return GEOMETRY[kind];
  if (kind === "member") return [...OF_MEMBER, ...OF_ELEMENT];
  const value = group === null ? [] : [word(`${group}.val`, "the value of this group", 2)];
  if (kind === "group") return [...OF_GROUP, ...value];
  return [...OF_ELEMENT, ...value, ...(kind === "for" ? [KEYS] : []), ...OF_SET.map(o => ({ ...o, boost: -20 }))];
}

// ---- in a statement, outside its brackets
function inStatement(c) {
  const { explicit } = c, head = c.code.slice(c.start);        // what is written of it
  let m;
  if ((m = /^\s*(-\s*)?(\w*)$/.exec(head))) return atStart(c, m[2], !!m[1]);
  if ((m = /^\s*(?:\.\w+\s*)?([<>]{1,2})$/.exec(head))) return list(c, m[1], RECURSIONS, /^[<>]*$/);
  if ((m = /^\s*\.\w+\s+(\w*)$/.exec(head))) return m[1] || explicit ? list(c, m[1], AFTER_SET) : null;
  if ((m = /^\s*(?:\.\w+\s+)?out\b((?:\s+\w+)*)\s+(\w*)$/.exec(head))) {
    const used = new Set(m[1].trim().split(/\s+/));
    return list(c, m[2], OUT_WORDS.filter(g => !g.some(o => used.has(o.label))).flat());
  }
  if ((m = /^\s*(?:\.\w+\s+)?(make|convert)\s+\w+\s+([\s\S]*)$/.exec(head))) return inProperties(c, m[1], m[2]);
  if ((m = /(->\s*)?(?:^|[^\d.]|[A-Za-z_]\w*)\.(\w*)$/.exec(head))) return /->\s*\.\w*$/.test(head) ? null : sets(c, m[2]);
  return null;
}

/** At a statement's first word; `minus`: after a difference's `-`. */
function atStart(c, typed, minus) {
  const { text, top, start, explicit } = c;
  if ((!typed && !explicit) || /^\d/.test(typed)) return null;
  if (minus) return list(c, typed, TYPES);
  const names = setNames(text), group = groupSet(c);
  const loopsOver = names.flatMap(n => [
    snippet(`foreach.${n}->.one {\n\t\${}\n}`, `foreach.${n}`, `once for each element of .${n}, as .one`, -1),
    snippet(`for.${n} (t["\${key}"]) {\n\t\${}\n}`, `for.${n}`, `once for each group in .${n} with the same value`, -1),
  ]);
  const plainLoops = !names.length || top || defaultWritten(text, start);       // else a plain loop has nothing to go through
  return list(c, typed, [
    ...TYPES,
    ...(c.kind === "union" ? [] : OUTSIDE_UNIONS),
    ...ANYWHERE.filter(o => (plainLoops || !["foreach", "for"].includes(o.label)) && (group === null || o.label !== "make")),
    ...(group === null ? [] : [makeGroup(group)]),
    ...(explicit && !typed ? RECURSIONS : []),
    ...loopsOver,
    ...(c.after === "if" ? [ELSE] : []),
  ]);
}

/** In `make x …` and `convert x …`, after the type: a property's value, or a special property (`::id`). */
function inProperties(c, statement, written) {
  const flat = written.replace(/\([^()]*\)/g, (s) => "_".repeat(s.length)), part = flat.slice(flat.lastIndexOf(",") + 1);
  const ofOne = statement === "convert";
  const property = /^\s*(?:::)?\w*(?:::)?\s*=(?!=)/.exec(part)?.[0];
  if (property) {
    const kind = /::geom\s*=$/.test(property) ? (ofOne ? "shape" : "shapes") : ofOne ? "element" : "group";
    return inExpression(c, part.slice(property.length), kind);
  }
  const special = /^\s*(:{1,2}\w*)$/.exec(part);
  return special ? list(c, special[1], PROPERTIES[statement], /^[\w:]*$/) : null;
}
