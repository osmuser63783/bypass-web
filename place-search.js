// SPDX-License-Identifier: AGPL-3.0-or-later
// The map's place search: a box that finds a place by name, for ui-map.js. The page looks the name up in its own data, as
// its geocode shortcuts do (`find(name)` → [{ name, kind, bbox: [s, w, n, e], regions, is }], best first); one hit is
// shown at once, several are listed to pick from. `suggest(text)` → [[name, kind, is]], if given, lists names while
// typing. One picked is looked up like a name typed in full, but if it is a place or street (`is`), only among those: a
// stop or a shop may have the name too. The arrow keys move through either list. `where`: "in the saved area".

const REGIONS = 2;                       // regions under a hit: the two largest that differ ("Tasmania, Australia")
export const PLACE_MAX_ZOOM = 16;        // a place that is a point (or tiny) is shown at this zoom
const POINT_ZOOM = { city: 12, town: 13, municipality: 13, borough: 14, suburb: 14, village: 14, quarter: 15,
  neighbourhood: 15, hamlet: 15 };       // a place mapped only as a point, by its place=*
const isPoint = ([s, w, n, e]) => s === n && w === e;
const within = (a, b) => b[0] <= a[0] && b[1] <= a[1] && a[2] <= b[2] && a[3] <= b[3];
const element = (tag, props) => Object.assign(document.createElement(tag), props);

/** A MapLibre control; `go(bbox, zoom)` shows a hit, at most that close. */
export class PlaceSearch {
  constructor({ find, suggest = null, where }, go) { Object.assign(this, { find, suggest, where, go }); }

  onAdd() {
    const el = this.el = element("div", { className: "maplibregl-ctrl maplibregl-ctrl-group ol-search" });
    el.innerHTML = '<form role="search"><input type="search" placeholder="Find a place" aria-label="Find a place by name" ' +
      'autocomplete="off" spellcheck="false" enterkeyhint="search"></form><div class="ol-search-out" hidden></div>';
    this.input = el.querySelector("input");
    this.out = el.querySelector(".ol-search-out");
    this.turn = 0;                       // counts what was typed or looked up, so a late answer is dropped
    this.suggesting = false;
    el.querySelector("form").onsubmit = (ev) => { ev.preventDefault(); this.look(); };
    this.input.addEventListener("input", () => this.typed());
    el.addEventListener("keydown", (ev) => this.key(ev));
    this.outside = (ev) => { if (this.suggesting && !el.contains(ev.target)) this.close(); };
    document.addEventListener("pointerdown", this.outside);
    return el;
  }
  onRemove() { this.el.remove(); document.removeEventListener("pointerdown", this.outside); }

  close() { this.turn++; this.suggesting = false; this.out.hidden = true; this.out.replaceChildren(); }
  show(...rows) { this.out.replaceChildren(...rows); this.out.hidden = false; }
  say(text) { this.show(element("div", { className: "ol-search-msg", textContent: text })); }
  row(name, kind, pick) {
    const b = element("button", { type: "button", onclick: pick });
    b.append(name, element("span", { textContent: kind }));
    return b;
  }

  /** Lists names for what is typed so far. */
  async typed() {
    const text = this.input.value.trim(), mine = ++this.turn;
    if (!text) { this.close(); return; }
    if (!this.suggest) return;
    const names = await this.suggest(text).catch(() => []);
    if (this.turn !== mine) return;
    if (!names.length) { this.close(); return; }
    this.show(...names.map(([name, kind, is]) => this.row(name, kind, () => { this.input.value = name; this.look(is); })));
    this.out.scrollTop = 0;
    this.suggesting = true;
  }
  /** Looks up the name in the box; `is`: only among places, or streets, if there are some. */
  async look(is = null) {
    const name = this.input.value.trim();
    this.close();
    if (!name) return;
    const mine = this.turn;
    this.say("Looking…");
    let hits;
    try { hits = await this.find(name); } catch (e) { if (this.turn === mine) this.say(e.message); return; }
    if (this.turn !== mine) return;      // typed on meanwhile
    // a place node inside an area of the same name is that place twice: the area is kept
    hits = hits.filter(h => !isPoint(h.bbox) || !hits.some(o => o.name === h.name && !isPoint(o.bbox) && within(h.bbox, o.bbox)));
    if (is && hits.some(h => h.is === is)) hits = hits.filter(h => h.is === is);
    if (!hits.length) this.say(`No place called “${name}” ${this.where}.`);
    else if (hits.length === 1) this.pick(hits[0]);
    else this.list(hits);
  }
  /** Several hits, each with the regions that tell it from the others: not those all share, nor its own name. */
  list(hits) {
    const shared = new Set((hits[0].regions ?? []).filter(r => hits.every(h => h.regions?.includes(r))));
    this.show(...hits.map(h => {
      const b = this.row(h.name, h.kind, () => this.pick(h));
      const where = (h.regions ?? []).filter(r => !shared.has(r) && r !== h.name).slice(0, REGIONS).reverse();
      if (where.length) b.append(element("small", { textContent: where.join(", ") }));
      return b;
    }));
  }
  pick({ kind, bbox }) { this.close(); this.go(bbox, (isPoint(bbox) && POINT_ZOOM[kind]) || PLACE_MAX_ZOOM); }

  key(ev) {
    if (ev.key === "Escape") { this.close(); this.input.blur(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key], stops = [this.input, ...this.out.querySelectorAll("button")];
    if (!step || stops.length < 2) return;
    ev.preventDefault();
    stops[(stops.indexOf(document.activeElement) + step + stops.length) % stops.length].focus();
  }
}
