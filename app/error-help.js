// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/error-help.js: plain words and a fix for the syntax errors people often make (counted in
// forum and Q&A threads). Each rule below looks at one mistake; the first that
// knows the error answers. No DOM: it also runs in Node.
import { standIns } from "../src/outline.js";
import { tokenize } from "../src/parse.js";
import { contextAt } from "./complete-context.js";

/** Where the word an error names starts: the parser has already stepped past an unknown type or output word. */
export function wrongWordAt(error, text) {
  const at = Math.min(error.at, text.length);
  const named = /(?:Unknown type|Invalid parameter for print:) "(\w+)"$/.exec(error.message)?.[1]
    ?? /^out (meta|attribution):/.exec(error.message)?.[1];
  if (!named || text.startsWith(named, at)) return at;
  const before = text.slice(0, at).trimEnd();
  return before.endsWith(named) ? before.length - named.length : at;
}

/**
 * { message, actions } for an error of the query `text`: plain words with Overpass's own after them, and fixes
 * ({ name, apply(view) }); nothing ({}) for an error no rule knows.
 */
export function helpFor(error, text) {
  const at = wrongWordAt(error, text), open = text.lastIndexOf("[", at);
  const inTag = open >= 0 && !text.slice(open, at).includes("]");
  const e = { text, at, message: error.message, here: text.slice(at), before: text.slice(0, at), open,
    tag: inTag ? TAG_WRITTEN.exec(text.slice(open)) : null };
  for (const rule of RULES) {
    const help = rule(e);
    if (help) return help;
  }
  return {};
}

const say = (e, plain, ...actions) => ({ message: `${plain} (${e.message.replace(/[.!]$/, "")})`, actions });
const change = (name, changes) => ({ name, apply: (view) => view.dispatch({ changes }) });
const fix = (name, from, to, insert) => change(name, { from, to, insert });

// ---- what Bypass doesn't have
const OUT_META = /\bout(?:\s+\w+)*?\s+meta\b/g;
function outMeta({ message, text }) {
  if (!/^out meta:/.test(message)) return null;
  const metas = [...text.matchAll(OUT_META)].map(m => m.index + m[0].length);
  return { message: "Bypass has no metadata (version, date, user). out body prints everything else.",
    actions: [change("Use out body", metas.map(end => ({ from: end - "meta".length, to: end, insert: "body" })))] };
}
function historyOrUsers({ message }) {
  if (!/metadata|in a bundle|bundles have|edit history|map's history|bundle holds one date/.test(message)) return null;
  const what = /^[\w[]+[^:]*/.exec(message)?.[0].replace(/^filter \((\w+) …\)$/, "($1:…)").replace(/^\[\w+$/, "$&:…]") ?? "this";
  return { message: `Bypass has the current map only, without users, dates of edits or history, so ${what} can't be answered.` };
}

// ---- quotes
const CURLY = /[“”„‟‘’‚‛]/;
function curlyQuotes(e) {
  if (!CURLY.test(e.tag?.[0] ?? e.here.slice(0, 1))) return null;
  const straight = e.text.replace(/[“”„‟]/g, '"').replace(/[‘’‚‛]/g, "'");
  return say(e, 'Curly quotes don\'t count as quotes: use ".', fix('Use " everywhere', 0, e.text.length, straight));
}
function openQuote(e) {
  return /^expected a value/.test(e.message) && /^["']/.test(e.here) ? say(e, `This ${e.here[0]} isn't closed.`) : null;
}

// ---- tag filters
// A tag filter as written, right or wrong: the bracket, the key, the operator, the value
const TAG_WRITTEN = /^\[(\s*!?\s*)("[^"\n]*"|[^\s"=~!\]]+)\s*(?:(==|!=|!~|=|~)\s*([^\]\n;]*(?:;[^\]\n;]*)?))?\]/;
const PLAIN = /^[A-Za-z_]\w*$|^\d+$/;
const SETTING = /^\[(?:out|timeout|maxsize|bbox|date|diff|adiff):/;
const ONE_WORD_EACH = /^[^"'\\.*+?^$()[\]{}]+$/;
const quote = (s) => (PLAIN.test(s) ? s : JSON.stringify(s));
const quoted = (s) => (/^"/.test(s) ? s : quote(s));
function tagFilter(e) {
  if (!e.tag || /^(?:static|unknown)/.test(e.message)) return null;
  const [whole, before, key, op, value = ""] = e.tag;
  const t = { whole, before, key, op, value: value.trim(), bare: key.replace(/^"|"$/g, ""),
    use: (text) => fix(`Use ${text}`, e.open, e.open + whole.length, text) };
  return op === undefined ? keyAlone(e, t) : keyAndValue(e, t);
}
function keyAlone(e, { whole, before, key, bare, use }) {
  if (SETTING.test(whole)) return say(e, "Settings go at the start of the query, before everything else.");
  const two = /^([a-z_]+):([\w ]+)$/.exec(bare);
  if (key[0] === '"' || !two) return null;
  return say(e, "A key with : in it needs quotes; a key and its value are joined by =.",
    use(`[${two[1]}=${quote(two[2])}]`), { ...use(`[${before}"${bare}"]`), name: `Use ["${bare}"]` });
}
function keyAndValue(e, { before, key, op, value, bare, use }) {
  const k = quote(bare), not = op[0] === "!" ? "!" : "", written = (o, v) => use(`[${before}${k}${o}${v}]`);
  if (before.includes("!")) return say(e, "! goes in front of a key alone; for another value use !=.", use(`[${k}!=${quoted(value)}]`));
  if (op === "==") return say(e, "Tags are compared with a single =.", written("=", quoted(value)));
  if (value === "*") return say(e, not ? "For things without the key, write ! and the key." : "For any value, write the key alone.", use(`[${not}${k}]`));
  const several = value.split(/\s*[|,;]\s*/).map(x => x.replace(/^"|"$/g, ""));
  if (several.length > 1 && several.every(x => ONE_WORD_EACH.test(x)) && !/^"[^"]*"$/.test(value)) {
    return say(e, "For one of several values, use ~ with | between them.", written(`${not}~`, `"^(${several.join("|")})$"`));
  }
  if (/["']/.test(value.replace(/^"[^"]*"$/, ""))) return null;                       // a quote missing or too many: not ours to guess
  if (!PLAIN.test(bare) && key[0] !== '"') {
    return say(e, "A key with other characters than letters, digits and _ needs quotes.", written(op, quoted(value)));
  }
  if (value && !/^"/.test(value) && !PLAIN.test(value)) {
    return say(e, "A value with blanks or other characters needs quotes.", written(op, JSON.stringify(value)));
  }
  return null;
}
function tagInRoundBrackets(e) {
  const tag = /^unknown filter/.test(e.message) && /\(\s*$/.test(e.before) && /^(\w+)\s*=\s*([\w"]+)\s*\)/.exec(e.here);
  if (!tag) return null;
  const right = `[${tag[1]}=${tag[2]}]`;
  return say(e, "Tags go in square brackets.", fix(`Use ${right}`, e.text.lastIndexOf("(", e.at), e.at + tag[0].length, right));
}

// ---- boxes
const BOX_SHORTCUT = /^\{\{(?:bbox|(?:geocode|nominatim)Bbox:[^}\n]*)\}\}/;
function boxWithoutBrackets({ here, at }) {
  const box = BOX_SHORTCUT.exec(here)?.[0];
  return box ? { message: `A box goes in brackets: (${box}).`, actions: [fix("Add the brackets", at, at + box.length, `(${box})`)] } : null;
}
function boxWithoutBraces(e) {
  if (!/^\(?bbox\b/.test(e.here) || !/unknown filter/.test(e.message)) return null;
  return say(e, "The map view is {{bbox}}.", fix("Use {{bbox}}", e.at, e.at + "bbox".length, "{{bbox}}"));
}

// ---- words and sets
const STATEMENT_WORD = /^(?:node|way|rel|relation|nwr|nw|nr|wr|area|out|foreach|for|if|make|convert|is_in|map_to_area|complete|local)\b/;
const TYPE_MEANT = { nodes: "node", ways: "way", relations: "relation", rels: "relation", areas: "area" };
const OUT_MEANT = { centre: "center", centres: "center", centroid: "center", geometry: "geom", geo: "geom", tag: "tags",
  id: "ids", counts: "count", all: "body", bbox: "bb" };
function wrongType(e) {
  const type = /Unknown type "(\w+)"$/.exec(e.message)?.[1], low = type?.toLowerCase();
  const meant = type && (TYPE_MEANT[low] ?? (low !== type && STATEMENT_WORD.test(low) ? low : null));
  return meant ? say(e, `It's ${meant} here.`, fix(`Use ${meant}`, e.at, e.at + type.length, meant)) : null;
}
function wrongOutWord(e) {
  const word = /Invalid parameter for print: "(.+)"$/.exec(e.message)?.[1], meant = OUT_MEANT[word?.toLowerCase()];
  return meant ? say(e, `It's out ${meant}.`, fix(`Use ${meant}`, e.at, e.at + word.length, meant)) : null;
}
function setAfterOut(e) {
  const out = /Invalid parameter for print: "\."$/.test(e.message) && /\bout\s+$/.exec(e.before), set = out && /^\.\w+/.exec(e.here)?.[0];
  return set ? say(e, `The set goes first: ${set} out;`, fix(`Use ${set} out`, out.index, e.at + set.length, `${set} out`)) : null;
}
function setWithoutDot(e) {
  if (!/'\.' expected/.test(e.message) || !/->\s*$/.test(e.before) || !/^\w/.test(e.here)) return null;
  return say(e, "A set's name starts with a dot.", fix("Add the dot", e.at, e.at, "."));
}
// `.a nwr[…];`: a set name in front of a query, where people mean "inside the area in .a" or "the elements of .a"
const SET_BEFORE_QUERY = /^\.(\w+)\s+(nwr|node|way|relation|rel|nw|nr|wr|area)\b([^;]*);/;
function setBeforeQuery(e) {
  const name = /after \.(\w+)$/.exec(e.message)?.[1], from = name ? e.text.lastIndexOf("." + name, e.at) : -1;
  const query = from < 0 ? null : SET_BEFORE_QUERY.exec(e.text.slice(from));
  if (query?.[1] !== name || !query) return null;
  const [whole, set, type, rest] = query, to = from + whole.length;
  return say(e, `A set goes after the type: ${type}.${set}[…] keeps its elements, ${type}[…](area.${set}) searches inside its areas.`,
    fix(`Inside .${set}`, from, to, `${type}${rest}(area.${set});`), fix(`Elements of .${set}`, from, to, `${type}.${set}${rest};`));
}
function queryWithoutType(e) {
  if (e.message !== 'parse error: Unknown type "["' || e.here[0] !== "[") return null;
  return say(e, "A query starts with what it looks for: node, way, relation, or nwr for all three.", fix("Add nwr", e.at, e.at, "nwr"));
}

// ---- semicolons and brackets
// What follows a statement that lacks its `;`, besides a word (else the error is something else: `-` in an unquoted key, …)
const STATEMENT_SIGN = /^(?:\)|\(|\.|\{\{(?:geocode|nominatim)(?:Area|Id):)/;
function missingSemicolon(e) {
  if (!/^parse error: ';' expected/.test(e.message)) return null;
  if (e.here.trim() && !STATEMENT_SIGN.test(e.here) && !STATEMENT_WORD.test(e.here)) return null;
  const end = codeEnd(e.text, e.at);
  if (e.text[end - 1] === ";") return null;
  const where = e.here[0] === ")" ? "The last statement in brackets needs its ; too."
    : /^\s*(\[[^\]]*\]\s*)+$/.test(e.text.slice(0, end)) ? "The settings end with ; too." : "Every statement ends with ;.";
  return say(e, where, fix("Add ;", end, end, ";"));
}
function straySemicolon(e) {
  if (e.message !== 'parse error: Unknown type ";"' || e.here[0] !== ";") return null;
  return say(e, "There's a ; with no statement before it.", fix("Remove it", e.at, e.at + 1, ""));
}
const OPENING = { "]": "[", ")": "(" };
function openBracket(e) {
  const wanted = /'([\])])'\s+expected/.exec(e.message)?.[1], atEnd = /Unexpected end of input/.test(e.message);
  if (!wanted && !atEnd) return null;
  const innermost = contextAt(e.before).stack?.at(-1), bracket = innermost && e.text[innermost.at];
  if (!bracket || (wanted && bracket !== OPENING[wanted])) return null;
  const end = codeEnd(e.text, e.at);
  // a union open to the end of the query was probably meant to end before the first out after it
  const out = atEnd && innermost.kind === "union" ? e.text.slice(innermost.at).search(/(?<=[;\s])(?:\.\w+\s+)?out\b/) : -1;
  const action = wanted ? fix(`Add ${wanted}`, end, end, wanted)
    : bracket === "{" ? fix("Add }", end, end, "\n}")
    : out < 0 ? fix("Add );", end, end, "\n);") : fix("Add );", innermost.at + out, innermost.at + out, ");\n");
  return say(e, `The ${bracket} in line ${e.text.slice(0, innermost.at).split("\n").length} isn't closed.`, action);
}

/** Where the code before `at` ends: after its last token, so before blanks and comments. */
function codeEnd(text, at) {
  let tokens;
  try { tokens = tokenize(standIns(text)); } catch { return at; }
  const end = tokens.findLast(t => t.end <= at)?.end ?? 0;
  const inShortcut = text.lastIndexOf("{{", end) > text.lastIndexOf("}}", end - 2);       // its stand-in is shorter than the shortcut
  return inShortcut ? text.indexOf("}}", end - 1) + 2 : end;
}

const RULES = [outMeta, historyOrUsers, curlyQuotes, tagFilter, boxWithoutBrackets, boxWithoutBraces, tagInRoundBrackets, wrongType,
  wrongOutWord, setAfterOut, setWithoutDot, openQuote, setBeforeQuery, missingSemicolon, straySemicolon, queryWithoutType, openBracket];
