// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/query-language.js: Overpass QL's colours in the editor, with YAML front matter and Turbo shortcuts.
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "../vendor/codemirror-6/language.js";
import { tags } from "../vendor/codemirror-6/lezer-highlight.js";

const OVERPASS_KEYWORDS = /^(?:node|way|relation|rel|nwr|nw|nr|wr|area|derived|out|make|convert|foreach|for|if|else|complete|is_in|map_to_area|local|timeline|retro|compare)\b/;
const OVERPASS_WORDS = /^(?:body|skel|ids|tags|meta|count|geom|bb|center|qt|asc|noids|around|poly|pivot|bbox|timeout|maxsize|date|diff|adiff|csv|json|xml|popup)\b/;
const FRONT_MATTER_FENCE = /^---\s*$/;             // YAML front matter (styling, as in Overpass Ultra)
const language = StreamLanguage.define({
  name: "overpassql",
  languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } } },   // Mod-/ toggles comments
  startState: () => ({ mode: "query" }),            // "query", "comment" (inside /* */) or "front" (front matter)
  copyState: (st) => ({ mode: st.mode }),
  token(stream, st) {
    if (st.mode === "comment") {
      if (stream.skipTo("*/")) { stream.pos += 2; st.mode = "query"; } else stream.skipToEnd();
      return "comment";
    }
    if (st.mode === "front") {
      if (stream.sol() && stream.match(FRONT_MATTER_FENCE)) { st.mode = "query"; return "meta"; }
      if (stream.match(/^#.*/)) return "comment";
      if (stream.match(/^[\w-]+(?=:)/)) return "variable-2";
      if (stream.match(/^"(?:[^\\"]|\\.)*"?/)) return "string";
      stream.next();
      return null;
    }
    if (stream.sol() && stream.match(FRONT_MATTER_FENCE)) { st.mode = "front"; return "meta"; }
    if (stream.match("/*")) { st.mode = "comment"; return "comment"; }
    if (stream.match(/^\/\/.*/)) return "comment";
    if (stream.match(/^"(?:[^\\"]|\\.)*"?/) || stream.match(/^'(?:[^\\']|\\.)*'?/)) return "string";
    if (stream.match(/^\{\{[\s\S]*?\}\}/)) return "meta";
    if (stream.match(OVERPASS_KEYWORDS)) return "keyword";
    if (stream.match(OVERPASS_WORDS)) return "variable-2";
    if (stream.match(/^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/i)) return "number";
    if (stream.match(/^(?:->|!=|!~|=|~|<<|>>|<|>|\.|::|&&|\|\||!)/)) return "operator";
    if (stream.match(/^\w+/)) return null;            // a whole other word, so "layout" doesn't colour its "out"
    stream.next();
    return null;
  },
});
// The token colours are the page's own (.cm-keyword etc. in index.html, light and dark)
const colours = HighlightStyle.define([
  { tag: tags.keyword, class: "cm-keyword" }, { tag: tags.string, class: "cm-string" },
  { tag: tags.number, class: "cm-number" }, { tag: tags.comment, class: "cm-comment" },
  { tag: tags.operator, class: "cm-operator" }, { tag: tags.special(tags.variableName), class: "cm-variable-2" },
  { tag: tags.meta, class: "cm-meta" },
]);

export const overpassQL = [language, syntaxHighlighting(colours)];
