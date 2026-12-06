// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/around.js: `around`'s search region as shapes for the map: everything within the radius of its
// points and lines (Overpass measures to a way's line, so the middle of a large closed way is outside).
// { fill, outline }, GeoJSON: `fill` has one rounded box per segment, which overlap (the map's layer covers each
// pixel once, ui-map.js pick-around-fill); `outline` is the edge of all of them together.
// Worked out on the Mercator plane (in degrees, y stretched), where a small circle is a circle. No DOM.
const METRES_PER_DEGREE = 2e7 / 180;     // of latitude, as Overpass counts (src/engine-base.js EARTH_R)
const CAP_STEPS = 16;                    // points on each half circle
const COVERED = Math.cos(Math.PI / 2 / CAP_STEPS) - 1e-4;   // radii from a line that count as under its box: a half circle's
                                         // straight pieces dip this far in, and would be cut away at every bend
const SIDE_STEP = 0.2;                   // points along a side, in radii: close enough to find where others cross it
const MERGE = 0.02;                      // points of a line nearer than this, in radii, count as one
const MAX_EDGE_POINTS = 400000;          // beyond this only the fill (thousands of sources: the edge is all detail)
const RAD = Math.PI / 180;
const toY = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) / RAD;
const toLat = (y) => (2 * Math.atan(Math.exp(y * RAD)) - Math.PI / 2) / RAD;

/** The lines and points of a GeoJSON geometry, as arrays of [lon, lat] (a point: an array of one). */
function pathsOf(g, out = []) {
  if (g.geometries) g.geometries.forEach(x => pathsOf(x, out));
  else if (g.type === "Point") { if (g.coordinates.length) out.push([g.coordinates]); }
  else if (g.type === "MultiPoint") out.push(...g.coordinates.map(c => [c]));
  else if (g.type === "LineString") out.push(g.coordinates);
  else out.push(...(g.type === "MultiPolygon" ? g.coordinates.flat() : g.coordinates));
  return out;
}

/** The region within `radius` metres of GeoJSON `features`. */
export function aroundRegion(features, radius) {
  const segments = [], seen = new Set();                         // { a, b, r }: both ends and the radius on the plane
  for (const f of features) for (const path of pathsOf(f.geometry)) {
    const points = [];
    for (const [lon, lat] of path) {
      const p = [lon, toY(lat)], r = radius / METRES_PER_DEGREE / Math.cos(lat * RAD), last = points.at(-1);
      if (!last || Math.hypot(p[0] - last.p[0], p[1] - last.p[1]) > r * MERGE) points.push({ p, r });
    }
    for (let k = 0; k < Math.max(1, points.length - 1); k++) {
      const a = points[k], b = points[k + 1] ?? a, key = `${a.p} ${b.p}`;
      if (a && !seen.has(key)) { seen.add(key); segments.push({ a: a.p, b: b.p, r: Math.max(a.r, b.r) }); }
    }
  }
  const rings = segments.map(ringOf), lonLat = ([x, y]) => [x, toLat(y)];
  const feature = (geometry) => ({ type: "Feature", geometry, properties: {} });
  const collection = (fs) => ({ type: "FeatureCollection", features: fs });
  return { fill: collection(rings.map(r => feature({ type: "Polygon", coordinates: [r.map(lonLat)] }))),
    outline: collection([feature({ type: "MultiLineString", coordinates: edges(segments, rings).map(l => l.map(lonLat)) })]) };
}

/** The rounded box around a segment, closed, counter-clockwise; sides have points every SIDE_STEP radii. */
function ringOf({ a, b, r }) {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]), ring = [];
  const cap = (c, from) => { for (let k = 0; k <= CAP_STEPS; k++) { const t = from + k / CAP_STEPS * Math.PI; ring.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); } };
  const side = (to) => {
    const from = ring.at(-1), n = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / r / SIDE_STEP);
    for (let k = 1; k < n; k++) ring.push([from[0] + (to[0] - from[0]) * k / n, from[1] + (to[1] - from[1]) * k / n]);
  };
  cap(b, angle - Math.PI / 2);
  side([a[0] + r * Math.cos(angle + Math.PI / 2), a[1] + r * Math.sin(angle + Math.PI / 2)]);
  cap(a, angle + Math.PI / 2);
  side(ring[0]);
  ring.push(ring[0]);
  return ring;
}

/** The parts of the rings that lie in no other segment's box: lines. */
function edges(segments, rings) {
  if (rings.reduce((n, r) => n + r.length, 0) > MAX_EDGE_POINTS) return [];
  // the segments near a place: in a grid of squares two radii wide, each in those its line passes
  const size = 2 * Math.max(...segments.map(s => s.r)), grid = new Map(), cell = (x, y) => `${Math.floor(x / size)} ${Math.floor(y / size)}`;
  for (const s of segments) {
    const n = Math.ceil(Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) / size), cells = new Set();
    for (let k = 0; k <= n; k++) { const t = n && k / n; cells.add(cell(s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t)); }
    for (const c of cells) { if (!grid.has(c)) grid.set(c, []); grid.get(c).push(s); }
  }
  const covered = ([x, y]) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const s of grid.get(cell(x + i * size, y + j * size)) ?? []) if (distance(x, y, s) < s.r * COVERED) return true;
    }
    return false;
  };
  const lines = [];
  for (const ring of rings) {
    const out = ring.map(p => !covered(p));
    let line = null;
    for (let k = 0; k < ring.length; k++) {
      if (k && out[k] !== out[k - 1]) {                          // where the ring goes under another box
        let [inside, outside] = out[k] ? [ring[k - 1], ring[k]] : [ring[k], ring[k - 1]];
        for (let n = 0; n < 12; n++) {
          const mid = [(inside[0] + outside[0]) / 2, (inside[1] + outside[1]) / 2];
          if (covered(mid)) inside = mid; else outside = mid;
        }
        if (out[k]) lines.push(line = [outside]); else line.push(outside);
      }
      if (out[k]) { if (!line) lines.push(line = []); line.push(ring[k]); } else line = null;
    }
  }
  return lines.filter(l => l.length > 1);
}
/** From a point to a segment's line. */
function distance(x, y, { a, b }) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}
