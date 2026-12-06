// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/complete-context.js: what the cursor is in, from a scan of the text before it, which need not parse: a
// setting, a tag filter, a filter in brackets, an expression, a union, a statement. For complete.js and error-help.js.

export const QUERY = /^\s*(?:-\s*)?(node|way|relation|rel|nwr|nw|nr|wr|area|derived)\b/;
const OF_SETS = new Set(["count", "set", "u", "min", "max", "sum"]);                  // functions of a whole set …
const MEMBER_FUNCTIONS = new Set(["per_member", "per_vertex"]);
const SHAPE_FUNCTIONS = new Set(["center", "trace", "hull"]);
const EXPRESSIONS = new Set(["element", "group", "member", "shape", "shapes"]);
const KEY_ARGUMENT = new Set(["is_tag"]);                                         // … and one whose argument is a key
export const BLOCKS = new Set(["union", "block"]);                                        // brackets that hold statements

/**
 * What the text up to the cursor is in the middle of: { comment: true }, { shortcut: from }, or { stack, start, code,
 * string }: the open brackets from the outside in ({ at, kind, start }), where the statement it's in starts, the text
 * with comments, strings and shortcuts masked (same length), and where an open string's text starts (or null).
 * Kinds: setting, csv, tag, filter, brace ({ in a filter), expressions (element: on one element, group: on a set,
 * member: on one member, shape and shapes: a geometry of one element or of a set), count, key (t[…] and is_tag(…)),
 * union, block, other.
 */
export function contextAt(text) {
  let code = "", start = 0, after = null;            // after: the word that began the block closed last (for else)
  const stack = [], top = () => stack.at(-1);
  const skipTo = (end, mark) => { code += mark === " " ? text.slice(code.length, end).replace(/[^\n]/g, " ") : mark.repeat(end - code.length); };
  while (code.length < text.length) {
    const i = code.length, c = text[i];
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      if (end < 0) return { comment: true };
      skipTo(end, " ");
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return { comment: true };
      skipTo(end + 2, " ");
    } else if (text.startsWith("{{", i)) {
      const nothing = /^\{\{(?:(?:style|data)\b[\s\S]*?|\w+=[^\n]*?)\}\}/.exec(text.slice(i));     // these put nothing in the query
      const rest = nothing ?? /^\{\{[^\n]*?(\}\}|\n|$)/.exec(text.slice(i));
      if (!nothing && rest[1] === "") return { shortcut: i + 2 };
      skipTo(i + (nothing || rest[1] === "}}" ? rest[0].length : 2), nothing ? " " : "@");
    } else if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) { skipTo(text.length, "_"); return { stack, start, code, string: i + 1, after }; }
      skipTo(end + 1, "_");
    } else {
      if (c === "(" || c === "[" || c === "{") {
        const b = { at: i, kind: kindOf(c, code.slice(start), top(), code), start };
        stack.push(b);
        if (BLOCKS.has(b.kind)) { start = i + 1; after = null; }
      } else if (c === ")" || c === "]" || c === "}") {
        const k = stack.findLastIndex(b => text[b.at] === { ")": "(", "]": "[", "}": "{" }[c]);
        if (k >= 0) {
          const b = stack[k];
          stack.length = k;
          if (BLOCKS.has(b.kind)) start = b.start;
          if (b.kind === "block") { after = /[a-z]+/.exec(code.slice(b.start))?.[0] ?? null; start = i + 1; }   // a block needs no `;`
        }
      } else if (c === ";" && !["setting", "csv"].includes(top()?.kind)) {      // also ends what was left open in the statement
        while (stack.length && !BLOCKS.has(top().kind)) stack.pop();
        start = i + 1;
        after = null;
      }
      code += c;
    }
  }
  return { stack, start, code, string: null, after };
}

/** The kind of a bracket opened after `head` (the statement so far), inside `outer`. */
function kindOf(c, head, outer, code) {
  const inside = expressionKind(outer, code);
  if (inside) {
    if (c === "[") return "key";
    return kindInFunction(/([a-z_]+)\s*$/.exec(code)?.[1], inside);
  }
  if (outer?.kind === "setting") return "csv";
  if (c === "{") return outer?.kind === "filter" ? "brace" : /^\s*(foreach|for|if|else|complete)\b/.test(head) ? "block" : "other";
  if (c === "[") return !outer && /^(\s*\[[^\]]*\])*\s*$/.test(code) ? "setting" : "tag";
  const h = head.trim();
  if (h === "" || h === "-") return "union";
  if (/^(else|foreach|complete\s*\()/.test(h) || /^(for|if)\b[^(]*\(.*\)$/s.test(h)) return "block";
  if (/^for\b/.test(h)) return "element";
  if (/^if\b/.test(h)) return "group";
  const made = /^(?:\.\w+\s+)?(make|convert)\b/.exec(h);
  if (made) {
    return kindInFunction(/([a-z_]+)\s*$/.exec(h)?.[1], made[1] === "convert" ? "element" : "group");
  }
  return QUERY.test(h) || h.startsWith("@") ? "filter" : "other";
}
/** What stands in the brackets of function `f` (or of none), in an expression of kind `inside`. */
function kindInFunction(f, inside) {
  if (f === "count") return "count";
  if (KEY_ARGUMENT.has(f)) return "key";
  if (MEMBER_FUNCTIONS.has(f)) return "member";
  if (f === "gcat") return "shape";
  if (SHAPE_FUNCTIONS.has(f)) return inside === "group" || inside === "shapes" ? "shapes" : "shape";
  return OF_SETS.has(f) ? "element" : inside;
}
/** The kind of expression when `b` holds an expression ((if: …) too), else null. */
export function expressionKind(b, code) {
  if (!b) return null;
  if (EXPRESSIONS.has(b.kind)) return b.kind;
  return b.kind === "filter" && /^\s*if\s*:/.test(code.slice(b.at + 1)) ? "element" : null;
}

const FRONT_MATTER_OPEN = /^---[ \t]*\r?\n/;
/** Where the YAML front matter ends: 0 without any, Infinity while it isn't closed. */
export function frontMatterEnd(text) {
  if (!FRONT_MATTER_OPEN.test(text)) return 0;
  const close = /\r?\n---[ \t]*(\r?\n|$)/.exec(text.slice(3));
  return close ? 3 + close.index + close[0].length : Infinity;
}
