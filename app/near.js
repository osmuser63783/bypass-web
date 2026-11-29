// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/near.js: which saved areas count as near a view (where a download goes and what it merges), and
// whether the open area's outlined cells cover a view enough for Run to just run. No DOM: app/areas.js and app/map.js
// use it, and so do the Node tests (test/merge-areas.mjs, test/coverage.mjs).

export const NEAR_FRACTION = 0.5;         // a saved area within half a view's size of the view counts as "here"

/** Whether any of a saved area's boxes ([w, s, e, n]) lies within NEAR_FRACTION of the view box ([s, w, n, e]). */
export function nearView(boxes, [s, w, n, e]) {
  const dy = (n - s) * NEAR_FRACTION, dx = (e - w) * NEAR_FRACTION;
  return (boxes || []).some(([bw, bs, be, bn]) => bw <= e + dx && be >= w - dx && bs <= n + dy && bn >= s - dy);
}

/**
 * The other saved areas a download into `targetId` joins: those from the same bundle (`url`) with a box near the
 * view, in the order listed. They're merged into the target once the download is in. `libs`: the worker's
 * libraries list. Returns [{ id, name }].
 */
export function areasToMerge(libs, targetId, url, bbox) {
  return libs.filter(f => !f.broken && f.id !== targetId && f.source?.kind === "url" && f.source.url === url && nearView(f.boxes, bbox))
             .map(f => ({ id: f.id, name: f.name }));
}

// ---- whether Run just runs: the open area's complete data (the part the map outlines) covers the view enough
export const MOSTLY_COVERED = 0.5;        // at least this share of the view's area
export const ACROSS_COVERED = 0.8;        // or reaches across this share of its width or of its height
const MAX_COUNTED_CELLS = 250_000;        // a wider view (some 40° at zoom 12) is counted on every k-th cell

/** The cell [col, row] of a point on the tile grid of zoom `z` (Web Mercator, rows from the north). */
export function cellOf(lat, lon, z) {
  const n = 2 ** z, la = Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180;
  return [Math.max(0, Math.min(n - 1, Math.floor((lon + 180) / 360 * n))),
          Math.max(0, Math.min(n - 1, Math.floor((1 - Math.asinh(Math.tan(la)) / Math.PI) / 2 * n)))];
}

/** The view box's ([s, w, n, e]) cells on the grid of zoom `z`, from (c0, r0) to (c1, r1), and the step `k` that keeps
 *  the count under MAX_COUNTED_CELLS (1 for any view up to a large country's). */
export function viewCells(z, [s, w, n, e]) {
  const [c0, r0] = cellOf(n, w, z), [c1, r1] = cellOf(s, e, z);
  const k = Math.max(1, Math.ceil(Math.sqrt((c1 - c0 + 1) * (r1 - r0 + 1) / MAX_COUNTED_CELLS)));
  return { c0, r0, c1, r1, k };
}

/** Whether every cell the view touches has complete data. Counted cell by cell (samples could step over a small
 *  island's tile in an ocean view that is otherwise complete); a view wider than a large country on every k-th cell. */
export function allCovered(cells, z, bbox) {
  const { c0, r0, c1, r1, k } = viewCells(z, bbox);
  for (let c = c0; c <= c1; c += k) for (let r = r0; r <= r1; r += k) if (!cells.has(c + "," + r)) return false;
  return true;
}

/**
 * Whether the complete-data cells ("col,row" on the grid of zoom `z`) cover the view box ([s, w, n, e]) enough to
 * run without asking: MOSTLY_COVERED of its area, or ACROSS_COVERED of its width or of its height (the columns
 * or rows with any covered cell: a narrow country, or a city filling a wide view). The served page's rule
 * (bypass-py server.plan.mostly_covers), measured on what the map outlines.
 */
export function mostlyCovered(cells, z, bbox) {
  if (!cells.size) return false;
  const { c0, r0, c1, r1, k } = viewCells(z, bbox);
  const cols = c1 - c0 + 1, rows = r1 - r0 + 1;
  const colHit = new Set(), rowHit = new Set();
  let hit = 0, seen = 0;
  for (let c = c0; c <= c1; c += k) for (let r = r0; r <= r1; r += k) {
    seen++;
    if (cells.has(c + "," + r)) { hit++; colHit.add(c); rowHit.add(r); }
  }
  const sampledCols = Math.ceil(cols / k), sampledRows = Math.ceil(rows / k);
  return hit / seen >= MOSTLY_COVERED || colHit.size >= ACROSS_COVERED * sampledCols
      || rowHit.size >= ACROSS_COVERED * sampledRows;
}
