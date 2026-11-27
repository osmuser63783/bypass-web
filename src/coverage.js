// SPDX-License-Identifier: AGPL-3.0-or-later
// Where a saved area's tiles hold complete data (src/worker.js's info): the map's outline and shade, Run's
// run-or-ask rule (app/near.js), and the bounds the map fits to.
import { lonFromX, latFromY, xFromLon, yFromLat, columnFromXZ, rowFromYZ } from './bundle.js';

const PLANET = 'download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob';
/** Whether a saved area's source is Open Planet Data's planet bundle (its URL, whatever the query string). */
export const isPlanet = (source) => source?.kind === 'url' && source.url.replace(/^https?:\/\//, '').split('?')[0] === PLANET;

/** The edges of the cells on the grid of zoom `z`: `lat(row)` the latitude of a row's north edge, `lon(col)` the
 *  longitude of a column's west edge (row + 1 and col + 1 give the other two). */
export function cellEdges(z) {
  const step = 2 ** (32 - z);
  return { lat: (row) => latFromY(2 ** 31 - row * step), lon: (col) => lonFromX(col * step - 2 ** 31) };
}

/**
 * Where the saved tiles hold complete data: every tile of the bundle that covers a point there is saved.
 * A saved tile with no child tiles counts whole; one with children counts where it has none, and its saved
 * children are followed down. From the planet bundle all of it counts: in a desert or at sea the finest tile
 * can be zoom 6 or coarser, and a gap with no finer tile holds no data. In another bundle or an imported file, a gap under a coarse tile (zoom < 8, up to 600 km wide)
 * may only be outside the extract, and the zoom-0 tile's gaps are the rest of the world (16 million cells): such
 * gaps count only inside the loaded boxes, and for imports, which have no boxes, not at all.
 * Returns cells on the finest tile grid (`z`, "col,row" keys), the outline of their union as rings, the shade
 * outside it as boxes, and `bounds` ([s, w, n, e]) of the saved tiles with no saved children: where the area's
 * finest data is, to fit the map to and to tell which area a view belongs to (the cells reach across oceans).
 */
export function coverage(b, saved, boxes = [], planet = false) {
  const levels = [...new Set(b.tiles.map(t => t.zoom))].sort((x, y) => x - y);
  const z = levels[levels.length - 1];
  const key = (zz, c, r) => `${zz}/${c}/${r}`;
  const byKey = new Map(b.tiles.map(t => [key(t.zoom, t.col, t.row), t]));
  const isSaved = (t) => String(t.tip) in saved || !b.entries.get(t.tip)?.size;
  const cells = new Set();
  const fill = (c, r, zz) => {
    const d = z - zz, n = 1 << d;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) cells.add(`${(c << d) + i},${(r << d) + j}`);
  };
  // loaded boxes as cell ranges on the finest grid
  const ranges = boxes.map(([w, s, e, n]) => [columnFromXZ(xFromLon(w), z), rowFromYZ(yFromLat(n), z),
                                              columnFromXZ(xFromLon(e), z), rowFromYZ(yFromLat(s), z)]);
  const fillClipped = (c, r, zz) => {
    const d = z - zz, c0 = c << d, r0 = r << d, c1 = c0 + (1 << d) - 1, r1 = r0 + (1 << d) - 1;
    for (const [bc0, br0, bc1, br1] of ranges) {
      for (let i = Math.max(c0, bc0); i <= Math.min(c1, bc1); i++)
        for (let j = Math.max(r0, br0); j <= Math.min(r1, br1); j++) cells.add(`${i},${j}`);
    }
  };
  let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  const finest = (t) => {
    const d = z - t.zoom;
    c0 = Math.min(c0, t.col << d); c1 = Math.max(c1, ((t.col + 1) << d) - 1);
    r0 = Math.min(r0, t.row << d); r1 = Math.max(r1, ((t.row + 1) << d) - 1);
  };
  const visit = (t) => {
    const cz = levels[levels.indexOf(t.zoom) + 1];
    const mine = String(t.tip) in saved;                 // saved, not only empty in the bundle
    if (cz === undefined) { fill(t.col, t.row, t.zoom); if (mine) finest(t); return; }
    const d = cz - t.zoom, n = 1 << d, kids = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const c = (t.col << d) + i, r = (t.row << d) + j;
      kids.push({ k: byKey.get(key(cz, c, r)), c, r });
    }
    if (kids.every(x => !x.k)) { fill(t.col, t.row, t.zoom); if (mine) finest(t); return; }
    const gap = planet || t.zoom >= 8 ? fill : fillClipped;
    let savedKids = 0;
    for (const x of kids) {
      if (!x.k) gap(x.c, x.r, cz);
      else if (isSaved(x.k)) { if (String(x.k.tip) in saved) savedKids++; visit(x.k); }
    }
    if (!savedKids && mine) finest(t);
  };
  for (const t of b.tiles) if (t.zoom === levels[0] && isSaved(t)) visit(t);
  const { lat, lon } = cellEdges(z);
  const bounds = c0 <= c1 ? [lat(r1 + 1), lon(c0), lat(r0), lon(c1 + 1)] : null;
  return { z, cells: [...cells], rings: outline(cells, z), shade: shadeBoxes(cells, z), bounds };
}

/**
 * Where two cells touch only at a corner, two edges leave that point. Taking the sharpest right turn (the
 * interior is on the right) keeps each ring on its own side, so rings touch there but never cross or loop
 * through each other: a ring that crosses itself makes MapLibre draw rays across the map.
 */
function rightmostTurn(outs, x, y, dx, dy) {
  let best = 0, bestScore = -Infinity;
  outs.forEach(([ox, oy], i) => {
    const cross = dx * (oy - y) - dy * (ox - x);        // rows grow southwards, so > 0 is a right turn
    const score = cross > 0 ? 2 : cross === 0 ? 1 : 0;
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

const SHADE_LAT = 85.0511;                       // Web Mercator's edge

/**
 * The map outside a set of grid cells as [w, s, e, n] boxes in degrees: four around the cells' bounding box,
 * and inside it, per row, the runs of empty cells (merged down while the next row has the same run). Boxes
 * have no holes and nothing that can cross, so the shade can't fall apart into rays the way one world polygon
 * with the outline rings as holes does when cells touch only at corners.
 */
function shadeBoxes(cells, z) {
  if (!cells.size) return [[-180, -SHADE_LAT, 180, SHADE_LAT]];
  const { lat, lon } = cellEdges(z);
  let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (const cell of cells) {
    const [c, r] = cell.split(',').map(Number);
    if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r;
  }
  const out = [[-180, lat(r0), 180, SHADE_LAT], [-180, -SHADE_LAT, 180, lat(r1 + 1)],
               [-180, lat(r1 + 1), lon(c0), lat(r0)], [lon(c1 + 1), lat(r1 + 1), 180, lat(r0)]];
  let open = new Map();                          // "a,b" (a run of empty columns) -> the row it started in
  const close = (key, rowEnd) => { const [a, b] = key.split(',').map(Number); out.push([lon(a), lat(rowEnd), lon(b + 1), lat(open.get(key))]); };
  for (let r = r0; r <= r1 + 1; r++) {
    const runs = new Set();
    if (r <= r1) for (let c = c0; c <= c1; c++) {
      if (cells.has(`${c},${r}`)) continue;
      const a = c; while (c + 1 <= c1 && !cells.has(`${c + 1},${r}`)) c++;
      runs.add(`${a},${c}`);
    }
    for (const key of [...open.keys()]) if (!runs.has(key)) { close(key, r); open.delete(key); }
    for (const key of runs) if (!open.has(key)) open.set(key, r);
  }
  return out;
}

/** Rings ([lat, lon] lists) around a set of grid cells "col,row" (row grows southwards). */
function outline(cells, z) {
  const has = (c, r) => cells.has(`${c},${r}`);
  const next = new Map();                         // "x,y" -> [x2, y2][], interior on the right
  const edge = (x1, y1, x2, y2) => {
    const k = `${x1},${y1}`;
    if (!next.has(k)) next.set(k, []);
    next.get(k).push([x2, y2]);
  };
  for (const cell of cells) {
    const [c, r] = cell.split(',').map(Number);
    if (!has(c, r - 1)) edge(c, r, c + 1, r);
    if (!has(c + 1, r)) edge(c + 1, r, c + 1, r + 1);
    if (!has(c, r + 1)) edge(c + 1, r + 1, c, r + 1);
    if (!has(c - 1, r)) edge(c, r + 1, c, r);
  }
  const { lat, lon } = cellEdges(z);
  const ll = (x, y) => [lat(y), lon(x)];
  const rings = [];
  for (const [k, outs] of next) {
    while (outs.length) {
      let [x, y] = k.split(',').map(Number);
      const pts = [[x, y]];
      let [nx, ny] = outs.pop();
      while (nx !== pts[0][0] || ny !== pts[0][1]) {
        pts.push([nx, ny]);
        const o = next.get(`${nx},${ny}`);
        if (!o?.length) break;
        const [px, py] = pts[pts.length - 2];
        [nx, ny] = o.splice(rightmostTurn(o, nx, ny, nx - px, ny - py), 1)[0];
      }
      // drop the points in the middle of straight runs
      const keep = pts.filter((p, i) => {
        const a = pts[(i - 1 + pts.length) % pts.length], c = pts[(i + 1) % pts.length];
        return !((a[0] === p[0] && p[0] === c[0]) || (a[1] === p[1] && p[1] === c[1]));
      });
      rings.push(keep.map(([px, py]) => ll(px, py)));
    }
  }
  return rings;
}
