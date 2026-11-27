// Where a saved area's data is complete (src/coverage.js): from the planet bundle every gap under a saved tile
// counts, however coarse the tile (a desert's finest tile can be zoom 6), and `bounds` is where the finest saved
// tiles are. Then the view checks on those cells (app/near.js): whether Run just runs, and whether all of a view
// is complete.
// A tree of tiles on levels 0, 2 and 4: the zoom-2 tile (1, 1) has two children at zoom 4, (4, 4) and (7, 7).
// Usage: node test/coverage.mjs (exits 1 on a failure)
import { coverage, isPlanet } from '../src/coverage.js';
import { cellEdges } from '../src/coverage.js';
import { allCovered, cellOf, mostlyCovered } from '../app/near.js';

const tiles = [{ tip: 1, zoom: 0, col: 0, row: 0 }, { tip: 2, zoom: 2, col: 1, row: 1 },
               { tip: 3, zoom: 4, col: 4, row: 4 }, { tip: 4, zoom: 4, col: 7, row: 7 },
               { tip: 5, zoom: 4, col: 5, row: 5 }];       // in the index, but empty: complete, and no data
const b = { tiles, entries: new Map(tiles.map(t => [t.tip, { size: t.tip === 5 ? 0 : 100 }])) };
const box = (z, c, r) => { const { lat, lon } = cellEdges(z); return [lat(r + 1), lon(c), lat(r), lon(c + 1)]; };
let failed = 0;
const check = (what, got, want) => {
  const norm = (x) => x instanceof Set ? [...x].sort() : x;
  const ok = JSON.stringify(norm(got)) === JSON.stringify(norm(want));
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
};

// the town's tile (7, 7) isn't saved: everything else under the saved tiles is complete, the gaps under zoom 0 too
let c = coverage(b, { 1: 100, 2: 100, 3: 100 }, [], true);
const cells = new Set(c.cells);
check('cells', [c.z, cells.size], [4, 15 * 16 + 14 + 1]);
check('the unsaved tile is not complete', cells.has('7,7'), false);
check('a gap under the zoom-0 tile is', cells.has('0,0'), true);
check('bounds: the finest saved tile, not the empty one', c.bounds, box(4, 4, 4));

// only the coarse tiles saved (a download in a desert): their gaps are complete, bounds the zoom-2 tile
c = coverage(b, { 1: 100, 2: 100 }, [], true);
check('coarse only: cells', c.cells.length, 15 * 16 + 14);
check('coarse only: bounds', c.bounds, box(2, 1, 1));

check('nothing saved', [coverage(b, {}, [], true).cells.length, coverage(b, {}, [], true).bounds], [0, null]);

// another bundle or an imported file: a coarse gap may only be outside the extract, and zoom 0's gaps are the world
c = coverage(b, { 1: 100, 2: 100, 3: 100 });
check('not the planet: only the saved and the empty tile', new Set(c.cells), new Set(['4,4', '5,5']));
const [s, w, n, e] = box(4, 5, 5), inset = 1e-6;
c = coverage(b, { 1: 100, 2: 100, 3: 100 }, [[w + inset, s + inset, e - inset, n - inset]]);
check('not the planet: coarse gaps inside the loaded box', new Set(c.cells), new Set(['4,4', '5,5']));
check('not the planet: bounds the same', c.bounds, box(4, 4, 4));
check('the planet bundle by its URL', [
  isPlanet({ kind: 'url', url: 'https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob?client=osm-bypass-web' }),
  isPlanet({ kind: 'url', url: 'https://bundles.test/edi.gob' }), isPlanet({ kind: 'file', name: 'planet-latest.osm.gob' })],
  [true, false, false]);

// Run just runs when the outlined cells cover half the view's area, or reach across 80 % of its width or height
// (the served page's rule)
const Z = 12, view = [50, 0, 52, 4], continent = [30, -20, 60, 40];
/** The cells of a share of a view: columns fc0..fc1 from the west, rows fr0..fr1 from the north. */
const block = (v, fc0, fc1, fr0, fr1) => {
  const [c0, r0] = cellOf(v[2], v[1], Z), [c1, r1] = cellOf(v[0], v[3], Z), out = new Set();
  const col = f => c0 + Math.floor((c1 - c0 + 1) * f), row = f => r0 + Math.floor((r1 - r0 + 1) * f);
  for (let c = col(fc0); c < col(fc1); c++) for (let r = row(fr0); r < row(fr1); r++) out.add(`${c},${r}`);
  return out;
};
check('60 % of the area runs', mostlyCovered(block(view, 0, 0.6, 0, 1), Z, view), true);
check('a full-height band 30 % wide runs (80 % across its height)', mostlyCovered(block(view, 0, 0.3, 0, 1), Z, view), true);
check('a full-width band 30 % high runs (80 % across its width)', mostlyCovered(block(view, 0, 1, 0, 0.3), Z, view), true);
check('a block 40 % by 40 % asks', mostlyCovered(block(view, 0, 0.4, 0, 0.4), Z, view), false);
check('nothing outlined asks', mostlyCovered(new Set(), Z, view), false);
check('a continent-wide view, counted on a coarser step: 60 % runs', mostlyCovered(block(continent, 0, 0.6, 0, 1), Z, continent), true);
check('... 40 % by 40 % asks', mostlyCovered(block(continent, 0, 0.4, 0, 0.4), Z, continent), false);

// all of a view complete: every cell, so one missing cell (a small island's tile) is found
const all = block(view, 0, 1, 0, 1), [mc, mr] = cellOf(51, 2, Z);
check('a complete view is', allCovered(all, Z, view), true);
all.delete(`${mc},${mr}`);
check('one missing cell is found', allCovered(all, Z, view), false);
check('a complete continent-wide view is, on the coarser step', allCovered(block(continent, 0, 1, 0, 1), Z, continent), true);
process.exit(failed ? 1 : 0);
