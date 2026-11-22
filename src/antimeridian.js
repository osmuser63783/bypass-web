// SPDX-License-Identifier: AGPL-3.0-or-later
// The 180° meridian (antimeridian.py): Overpass reads a box with west > east as crossing it (bbox_query.h
// matches_bbox), and a polygon edge from west of -90° to east of +90°, or back, as crossing it the short way
// (core/type_area.h Area::calc_aligned_segments).

export const WORLD_WIDTH = 4294967294.9999;     // Mercator units per turn of longitude (bundle.js MAP_WIDTH)
const CROSSING_LON = 90;                        // an edge from below -90° to above +90° crosses the meridian

/** A box [s, w, n, e] as boxes that don't cross the meridian: west > east is the box across it. */
export function bboxParts(s, w, n, e) {
  return w <= e ? [[s, w, n, e]] : [[s, w, n, 180], [s, -180, n, e]];
}

/**
 * [lat, lon] vertices of a ring with longitudes made continuous across the meridian (some past ±180°), or null
 * when the ring crosses it an odd number of times (it goes round a pole).
 */
export function unwrapped(coords) {
  const out = [];
  let shift = 0, prev = null;
  for (const [la, lo] of coords) {
    if (prev !== null) {
      if (prev < -CROSSING_LON && lo > CROSSING_LON) shift -= 360;
      else if (prev > CROSSING_LON && lo < -CROSSING_LON) shift += 360;
    }
    out.push([la, lo + shift]);
    prev = lo;
  }
  const first = coords[0][1], last = coords[coords.length - 1][1];
  const closing = last < -CROSSING_LON && first > CROSSING_LON ? -360 : last > CROSSING_LON && first < -CROSSING_LON ? 360 : 0;
  return shift + closing === 0 ? out : null;
}

/**
 * The longitude spans [lo0, lo1] stands for: a segment `crossing` the meridian (from lo1 east over 180° to
 * lo0) as two spans past ±180°; any other span also shifted by 360° when it lies within `reach` degrees of
 * ±180°, so grid cells across the meridian meet.
 */
export function lonSpans(lo0, lo1, crossing, reach) {
  if (crossing) return [[lo1, lo0 + 360], [lo1 - 360, lo0]];
  const spans = [[lo0, lo1]];
  if (reach > 0 && lo1 > 180 - reach) spans.push([lo0 - 360, lo1 - 360]);
  if (reach > 0 && lo0 < -180 + reach) spans.push([lo0 + 360, lo1 + 360]);
  return spans;
}
