// Share links: the query, front matter included, comes back from a link unchanged; so does the map's camera
// (exact zoom, bearing, pitch, roll), while C stays Overpass Turbo's; and the check that stops a link's R (run on
// opening) lists every host the front matter would make the browser contact, in the forms a browser's URL parser
// accepts (//host, \\host, a tab inside https:).
// Usage: node test/share-links.mjs (exits 1 on a failure)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
globalThis.jsyaml = createRequire(import.meta.url)('../vendor/js-yaml-4.3.2/js-yaml.min.js');
const { frontMatterHosts, splitFrontMatter, viewFromLink, viewLinkParams } = await import('../ui-map.js');
const EXAMPLES = new Function(readFileSync(new URL('../examples.js', import.meta.url), 'utf8') + '; return EXAMPLES;')();

const PAGE = 'https://bypass-web.pages.dev/';
const DATA = 'an address inside the query (data:)';
const HOLD_CASES = [
  ['a style URL', 'style: https://x.example/s.json', ['x.example']],
  ['a protocol-relative style', 'style: //x.example/s.json', ['x.example']],
  ['backslashes for slashes', 'style: "\\\\\\\\x.example/s.json"', ['x.example']],
  ['a slash and a backslash', 'style: "/\\\\x.example/s.json"', ['x.example']],
  ['a tab inside https:', 'style: "ht\\ttps://x.example/s.json"', ['x.example']],
  ['a leading space', 'style: " //x.example/s.json"', ['x.example']],
  ['extends', 'style: {extends: //x.example/s.json, layers: []}', ['x.example']],
  ['GeoJSON source data', "style: {sources: {a: {type: geojson, data: '//x.example/a.geojson'}}, layers: [{type: circle, source: a}]}", ['x.example']],
  ['source tiles', "style: {sources: {a: {type: vector, tiles: ['//x.example/{z}/{x}/{y}.pbf']}}}", ['x.example']],
  ['a URL inside a URL', "style: {sources: {a: {type: vector, url: 'pmtiles://https://y.example/a.pmtiles'}}}", ['y.example']],
  ['an icon', "style: {layers: [{type: symbol, icon-image: 'https://z.example/i.png'}]}", ['z.example']],
  ['a data: URL', "style: {sources: {a: {type: geojson, data: 'data:application/json,{}'}}}", [DATA]],
  ['a relative URL (this host)', 'style: styles/s.json', []],
  ["this host's own URL", 'style: https://bypass-web.pages.dev/s.json', []],
  ['layers, popups and options only', "style: {layers: [{type: circle, circle-color: '#f00', text-field: '{name}', text-font: ['Noto Sans Regular']}]}\npopupOnHover: true\noptions: {center: [13.40, 52.52], zoom: 15, pitch: 40}", []],
  ['mailto: in a label', "style: {layers: [{type: symbol, text-field: 'mailto:a@b.c'}]}", []],
  ["front matter that doesn't parse (it doesn't run)", 'style: [', []],
];

let failures = 0;
const check = (ok, what, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`); };

for (const [what, yaml, want] of HOLD_CASES) {
  const got = frontMatterHosts(`---\n${yaml}\n---\nnode;out;`, PAGE);
  check(JSON.stringify(got) === JSON.stringify(want), `hold: ${what}`, JSON.stringify(got));
}
check(frontMatterHosts('node;out;', PAGE).length === 0, 'hold: no front matter');

/** A link as share.js shareLink() builds it, read back as readLink() does. */
function throughLink(q) {
  const p = new URLSearchParams();
  p.set('Q', q); p.set('C', '52.52001;13.40495;15');
  return new URLSearchParams(new URL(PAGE + '#' + p.toString()).hash.slice(1)).get('Q');
}
const TRICKY = "---\nstyle: {layers: [{type: circle, circle-color: '#f00'}]}\n---\nnode[name~\"a+b & c#d %20 é 🙂\"];out;";
check(throughLink(TRICKY) === TRICKY, 'link: + & # % and non-ASCII in the query');
let held = [];
for (const x of EXAMPLES) {
  const q = x.q.replaceAll('__PLACE__', 'Berlin');
  if (!/^---/.test(q)) continue;
  const back = throughLink(q);
  const same = back === q && JSON.stringify(splitFrontMatter(back).config) === JSON.stringify(splitFrontMatter(q).config);
  check(same, `link: example "${x.name ?? x.title ?? q.slice(0, 30)}" keeps its front matter`);
  const hosts = frontMatterHosts(q, PAGE);
  if (hosts.length) held.push(`${x.name ?? x.title}: ${hosts.join(', ')}`);
}

// the camera: a turned, tilted 3D view (the bug report: the shared view wasn't oriented like the sender's)
const linkOf = (v) => new URLSearchParams(viewLinkParams(v));
const TILTED = { center: [52.520008, 13.404954], zoom: 16.437, bearing: -37.25, pitch: 62.04, roll: 0 };
const p3d = viewLinkParams(TILTED);
check(p3d.C === '52.52001;13.40495;16', "camera: C stays Turbo's lat;lon;whole zoom", p3d.C);
check(p3d.camera === '16.44;-37.3;62', 'camera: exact zoom, bearing, pitch; no roll when level', p3d.camera);
const back3d = viewFromLink(linkOf(TILTED));
check(back3d.zoom === 16.44 && back3d.camera.bearing === -37.3 && back3d.camera.pitch === 62 && !('roll' in back3d.camera),
  'camera: read back as shared', JSON.stringify(back3d));
const rolled = viewLinkParams({ ...TILTED, roll: 12.3 });
check(rolled.camera.endsWith(';12.3') && viewFromLink(linkOf({ ...TILTED, roll: 12.3 })).camera.roll === 12.3, 'camera: a roll travels', rolled.camera);
check(viewLinkParams({ ...TILTED, bearing: -0.01, pitch: 0 }).camera === '16.44;0;0', 'camera: -0.0 written as 0');
const turbo = viewFromLink(new URLSearchParams('C=52.52;13.40;15'));
check(turbo.zoom === 15 && Object.keys(turbo.camera).length === 0, "camera: a Turbo link (C only) changes no bearing or pitch", JSON.stringify(turbo));
check(viewFromLink(new URLSearchParams('C=52.52;13.40')).zoom === 14, 'camera: C without a zoom opens at 14');
check(viewFromLink(new URLSearchParams('C=x;y;3')) === null && viewFromLink(new URLSearchParams('Q=a')) === null, 'camera: no usable C, no view');
check(Object.keys(viewFromLink(new URLSearchParams('C=52.52;13.40;15&camera=15.5;;40')).camera).join() === 'pitch',
  'camera: an empty field is left as it is');

console.log(held.length ? `Examples a link with R holds for a Run click:\n  ${held.join('\n  ')}` : 'No example is held.');
process.exit(failures ? 1 : 0);
