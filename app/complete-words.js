// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/complete-words.js: the words completion offers (complete.js), by where they can stand, each with a few
// words on what it does. What is accepted works as it stands: templates have values that run.
import { snippetCompletion } from "../vendor/codemirror-6/autocomplete.js";

// ---- what can stand where. `boost` puts the usual one first among equals; `again` opens the next list at once
export const word = (label, detail, boost = 0, more = {}) => ({ label, detail, type: "keyword", boost, ...more });
export const snippet = (template, label, detail, boost = 0, more = {}) => snippetCompletion(template, { label, detail, type: "keyword", boost, ...more });

export const SETTINGS = [
  word("out:json", "results as JSON", 5), word("timeout:25", "seconds the query may take", 4),
  word("bbox:{{bbox}}", "search only in the map view", 3),
  snippet("out:csv(${::type,::id,name})", "out:csv(…)", "results as a table", 2),
  word("out:xml", "results as XML", 1), word("out:popup", "results as HTML, grouped for a map popup"), word("maxsize:536870912", "bytes the query may use"),
];
export const CSV_FIELDS = [word("::id", "the element's ID"), word("::type", "node, way or relation"), word("::lat", "latitude"),
  word("::lon", "longitude"), word("::count", "for out count"), word("::otype", "0, 1 or 2 for node, way or relation"),
  ...["nodes", "ways", "relations", "areas"].map(w => word(`::"count:${w}"`, `how many ${w}, for out count`, -1))];
export const CSV_HEADER = [word("true", "a first row with the names (the default)"), word("false", "no first row")];

export const TYPES = [
  word("nwr", "nodes, ways and relations", 9), word("node", "points", 8), word("way", "lines and areas", 8),
  word("relation", "relations", 8), word("area", "areas: boundaries, closed ways and multipolygons", 8),
  word("nw", "nodes and ways"), word("nr", "nodes and relations"), word("wr", "ways and relations"),
  word("derived", "elements from make or convert", -5),
];
const OUTS = [
  word("out geom;", "print with full geometry", 9), word("out center;", "print a point for each", 8), word("out;", "print the set", 7),
  word("out tags;", "print tags only", 6), word("out count;", "print how many", 5),
];
export const RECURSIONS = [word(">;", "their nodes and members", 2), word("<;", "the ways and relations they're part of", 1),
  word(">>;", "members, all levels down"), word("<<;", "what they're part of, all levels up")];
// Statements that work in a union too; the rest can't (out and if have no result to add)
export const ANYWHERE = [
  snippet("(\n\t${}\n);", "union", "several queries together: ( a; b; );"),
  snippet("(${nwr[key]}; - ${nwr[key=value]};);", "difference", "the first without the second: ( a; - b; );"),
  snippet("foreach {\n\t${}\n}", "foreach", "once for each element of the set"),
  snippet("for (t[\"${key}\"]) {\n\t${}\n}", "for", "once for each group with the same value"),
  snippet("make ${stat} ${count}=${count(nwr)};", "make", "a new element from values"),
  snippet("convert ${item} ::=::, ::id=id();", "convert", "copy each element with changed tags"),
  snippet("complete {\n\t${}\n}", "complete", "repeat until the set stops growing"),
  word("is_in;", "the areas that contain each node"),
  snippet("is_in(${52.52},${13.4});", "is_in(…)", "the areas that contain a point (lat,lon)"), word("map_to_area;", "the areas of boundary relations"),
  word("local;", "pieces of each element, with their own geometry", -3),
  word("(._;>;);", "add the nodes of ways and members of relations"),
];
export const OUTSIDE_UNIONS = [...OUTS,
  snippet("if (${count(nwr) > 0}) {\n\t${}\n}", "if", "run statements only if a condition holds"),
  snippet("{{geocodeArea:${place}}}->.searchArea;\nnwr[${key}=${value}](area.searchArea);\nout center;", "area by name", "find things inside a named place"),
];
export const ELSE = snippet("else {\n\t${}\n}", "else", "if the condition doesn't hold", 9);
// After `.set `
export const AFTER_SET = [...OUTS, ...ANYWHERE.filter(o => ["convert", "is_in;", "map_to_area;"].includes(o.label)), ...RECURSIONS];
/** In a for loop that puts each group in `set`: one new element per group, with its value and count. */
export const makeGroup = (set) => snippet(`make \${stat} value=${set}.val, count=${set === "_" ? "" : set + "."}count(nwr);`, "make", "a new element with the group's value and count", 1);
// After `out`: at most one of each group
export const OUT_WORDS = [
  [word("geom", "full geometry", 9), word("center", "a point for each", 8), word("bb", "a bounding box"), word("geom({{bbox}})", "geometry in the map view only", -1)],
  [word("tags", "tags only"), word("body", "everything but geometry (the default)"), word("skel", "IDs, nodes and members, no tags"), word("ids", "IDs only"), word("count", "how many")],
  [word("qt", "faster order (by place, not by ID)"), word("asc", "ordered by ID (the default)")],
  [word("noids", "without IDs")],
];

const ALL = ["node", "way", "relation", "nwr", "nw", "wr", "nr"];
// In a query's `( … )`: [option, the query types it works with (all, when not given)]
export const FILTERS = [
  [word("{{bbox}}", "in the map view", 9, { type: "constant" })],
  [snippet("around:${1:100}", "around:100", "metres around the set _", 5)],
  [word("area", "inside the area found just before", 6)],
  [snippet("if: ${t[\"name\"] == \"x\"}", "if:", "only those for which a condition holds")],
  [word("id:", "by ID"), [...ALL, "area"]],
  [snippet("poly:\"${55.9 -3.2 55.9 -3.1 56 -3.1}\"", "poly:", "inside a polygon (lat lon lat lon …)")],
  [word("w", "nodes of the ways in _ (w.a: in .a)"), ["node"]],
  [word("r", "members of the relations in _ (r.a: in .a)"), ALL],
  [word("bn", "with nodes from _ (bn.a: from .a)"), ["way", "relation"]],
  [word("bw", "with ways from _ (bw.a: from .a)"), ["relation"]],
  [word("br", "with relations from _ (br.a: from .a)"), ["relation"]],
  [word("pivot", "the element an area was made from (pivot.a: of .a)"), ALL],
  [snippet("way_cnt:${1:2}-", "way_cnt:", "in at least so many ways of _"), ["node"]],
  [snippet("way_link:${1:3}-", "way_link:", "where at least so many ways of _ meet"), ["node"]],
];
export const RECURSION_FILTERS = [word(">", "nodes and members of _", 2), word("<", "what the elements of _ are part of", 1),
  word(">>", "members, all levels down"), word("<<", "what they're part of, all levels up")];
export const IGNORE_CASE = word("i", "upper or lower case");              // ["name"~"…",i]

// In expressions: functions of any value (`v`: one that can stand there) …
const ofValue = (v, list) => [
  snippet(`number(\${${v}})`, "number(…)", "a value as a number", 4), snippet(`is_number(\${${v}})`, "is_number(…)", "whether a value is a number"),
  snippet(`date(\${${v}})`, "date(…)", "a value as a date"), snippet(`is_date(\${${v}})`, "is_date(…)", "whether a value is a date"),
  snippet(`suffix(\${${v}})`, "suffix(…)", "what follows the number, e.g. a unit"), snippet(`abs(\${number(${v})})`, "abs(…)", "without its sign"),
  snippet(`lrs_in(\${"value"}, \${${list}})`, "lrs_in(…)", "whether a value is in a list like a;b;c", -4),
  snippet(`lrs_isect(\${${list}}, \${"a;b"})`, "lrs_isect(…)", "what two lists a;b;c share", -4),
  snippet(`lrs_union(\${${list}}, \${"a;b"})`, "lrs_union(…)", "two lists a;b;c together", -4),
  snippet(`lrs_min(\${${list}})`, "lrs_min(…)", "the smallest in a list a;b;c", -4), snippet(`lrs_max(\${${list}})`, "lrs_max(…)", "the largest in a list a;b;c", -4),
];
// … what is asked of one element …
export const OF_ELEMENT = [
  snippet("t[\"${}\"]", "t[\"…\"]", "a tag's value", 9, { again: true }), snippet("is_tag(\"${}\")", "is_tag(…)", "whether it has the key", 5, { again: true }),
  word("id()", "its ID", 5), word("type()", "node, way or relation", 5), word("length()", "metres, of a way or a relation's ways", 5),
  word("count_tags()", "how many tags"), word("count_members()", "how many nodes or members"), word("is_closed()", "whether a way ends where it starts"),
  word("lat()", "a node's latitude"), word("lon()", "a node's longitude"), ...ofValue('t["key"]', 't["key"]'),
  snippet("count_by_role(\"${}\")", "count_by_role(…)", "how many members with a role", -2), word("count_distinct_members()", "how many different members", -2),
  snippet("count_distinct_by_role(\"${}\")", "count_distinct_by_role(…)", "how many different members with a role", -3),
  snippet("per_member(${role()})", "per_member(…)", "a value of each member, joined with ;", -2), snippet("per_vertex(${angle()})", "per_vertex(…)", "a value of each inner point of a way, joined with ;", -2),
];
// In per_member( ) and per_vertex( ): what is asked of one member
export const OF_MEMBER = [word("role()", "its role", 9), word("ref()", "its ID", 8), word("mtype()", "node, way or relation", 8), word("pos()", "its place, counted from 1", 8),
  word("angle()", "the turn at a point of a way, in degrees", 7)];
// … and of a whole set
const COUNTED = ["nwr", "nodes", "ways", "relations"];
export const OF_SET = [
  ...COUNTED.map((w, k) => word(`count(${w})`, w === "nwr" ? "how many elements" : `how many ${w}`, 9 - k)),
  snippet("set(${t[\"key\"]})", "set(…)", "all the different values", 4), snippet("u(${t[\"key\"]})", "u(…)", "the value they share", 4),
  snippet("sum(${length()})", "sum(…)", "values added up", 4), snippet("min(${t[\"key\"]})", "min(…)", "the smallest value", 3),
  snippet("max(${t[\"key\"]})", "max(…)", "the largest value", 3),
];
export const OF_GROUP = [...OF_SET, ...ofValue('u(t["key"])', 'set(t["key"])')];
export const KEYS = word("keys()", "its keys, for one round per key");                        // for (keys()): nowhere else a text
// What ::geom= and the geometry functions take: shapes of one element (convert) or of a whole set (make)
const POINTS = [snippet("pt(${52.52}, ${13.4})", "pt(…)", "a point (lat, lon)"), snippet("lstr(${pt(52.52, 13.39)}, ${pt(52.53, 13.4)})", "lstr(…)", "a line through points"),
  snippet("poly(${pt(52.52, 13.39)}, ${pt(52.53, 13.39)}, ${pt(52.53, 13.4)})", "poly(…)", "a polygon through points")];
const shapes = (of) => [snippet(`center(\${${of}})`, "center(…)", "its centre", 4), snippet(`hull(\${${of}})`, "hull(…)", "the shape around it", 3),
  snippet(`trace(\${${of}})`, "trace(…)", "its lines, each once", 2), ...POINTS];
export const GEOMETRY = { shape: [word("geom()", "the element's geometry", 5), ...shapes("geom()")],
  shapes: [word("gcat(geom())", "all geometries of the set", 5), ...shapes("gcat(geom())")] };
export const COUNT_TYPES = ["nwr", "nodes", "ways", "relations", "deriveds", "nw", "wr", "nr"].map(w => word(w, ""));
export const PROPERTIES = { convert: [word("::id=id()", "its ID", 5), word("::=::", "all its tags", 4), word("::geom=geom()", "its geometry", 3)],
  make: [word("::geom=gcat(geom())", "all geometries of the set")] };

// After `{{`: the shortcuts this page expands (src/turbo.js)
export const SHORTCUTS = [
  word("bbox", "the map view", 9, { type: "constant" }), word("center", "the map's centre", 0, { type: "constant" }),
  ...[["geocodeArea:", "an area by name", 8], ["geocodeId:", "a feature by name"], ["geocodeBbox:", "a place's box"],
    ["geocodeCoords:", "a place's point"], ["date:", "a time ago, e.g. 1 day"]].map(([l, d, b]) => word(l, d, b, { type: "function", again: true })),
];
