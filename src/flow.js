// SPDX-License-Identifier: AGPL-3.0-or-later
// Statements whose result nothing uses, for the editor. A query reads `_` only when told to, so a statement that
// doesn't read `_` throws away what the one before put there:
//   area[name="West Princes Street Gardens"];
//   nwr[amenity=bench](area);              <- unused: line 4 replaces _ before anything reads it
//   node[amenity](poly:"…");
//   out center;
// and the area on line 2 is then unused too: only the unused line 3 reads it. From the parse alone (no data), so it
// shows while the query is written.
//
// A backward pass over the top-level statements, keeping the set names something later reads (an `out` reads its
// set). Blocks (foreach, for, complete, if) may run any number of times: they count as reading `_` and every set
// named inside them, replace nothing, and nothing in them is flagged. A query with no `out` prints nothing; it gets
// missingOut's offer instead of flags on every statement.
//
// Inside a union each item writes `_` (or its `->.x`) and the next item reads that, as at the top level (Overpass
// union.cc runs the items one after another in the same sets); the union writes its own result when it ends.

const BLOCKS = new Set(['foreach', 'for', 'complete', 'if']);

/**
 * The unused results of an outline (outline.js): [{ line, at, end, name, statement, reason, by, text, fix }],
 * `at`/`end` the span to mark: the statement, or (`statement` false) `.name` in `->.name` for a set a union item
 * writes that nothing reads. `fix`: see unionFixes. `reason`: 'replaced'
 * (statement `by` writes the set before anything reads it), 'onlyUnused' (only the unused statement `by` reads it)
 * or 'never' (nothing after it reads it).
 */
export function unusedResults(o) {
  if (o.error || !o.statements.some(s => s.kind === 'out')) return [];
  const top = o.statements.filter(s => s.depth === 0).map(s => s.st);
  const readsOf = (st) => {
    const names = new Set(o.refs.filter(r => !r.write && r.at >= st.at && r.at < st.end).map(r => r.name));
    if (st.from) names.add(st.from);
    if (st.kind === 'query') {
      for (const n of st.inputs) names.add(n);
      for (const f of st.filters) if (f.set) names.add(f.set);
    }
    if (BLOCKS.has(st.kind) || st.kind === 'union') names.add('_');       // a nested block or union: as a block
    return names;
  };
  const writesOf = (st) => (st.kind === 'out' || BLOCKS.has(st.kind) ? []
    : st.kind === 'union' ? [st.into ?? '_', ...st.items.map(x => x.st.into ?? '_')] : [st.into ?? '_']);
  const live = new Set();                // names a later statement reads
  const unusedReader = new Map();        // name -> line of the unused statement that reads it (when only such do)
  const found = [];
  const reads = (names) => { for (const n of names) { live.add(n); unusedReader.delete(n); } };
  const kill = (names) => { for (const n of names) { live.delete(n); unusedReader.delete(n); } };
  const why = (k, name) => {
    if (unusedReader.has(name)) return { reason: 'onlyUnused', by: unusedReader.get(name) };
    const next = top.slice(k + 1).find(st => writesOf(st).includes(name));
    return next ? { reason: 'replaced', by: next.line } : { reason: 'never', by: null };
  };
  const unused = (k, st, name, ref = null) => {
    const w = why(k, name);
    found.push({ line: st.line, at: ref?.at ?? st.at, end: ref?.end ?? st.end, name, statement: !ref, ...w, text: describe(name, w) });
  };

  for (let k = top.length - 1; k >= 0; k--) {
    const st = top[k];
    if (st.kind === 'out' || BLOCKS.has(st.kind)) { reads(readsOf(st)); continue; }
    const writes = writesOf(st), name = st.into ?? '_';
    if (!writes.some(n => live.has(n))) {                   // nothing later reads what it writes
      unused(k, st, name);
      const own = readsOf(st);
      kill(writes);
      for (const n of own) if (!live.has(n)) unusedReader.set(n, st.line);
      continue;
    }
    if (st.kind !== 'union') { kill(writes); reads(readsOf(st)); continue; }
    // a union in use: a set an item writes by name that nothing reads (a later item, or after); then what the
    // items read from before it
    st.items.forEach(({ st: item }, j) => {
      const n = item.into;
      const laterItem = st.items.slice(j + 1).some(x => readsOf(x.st).has(n));
      if (n && n !== '_' && n !== name && !live.has(n) && !laterItem) {
        const ref = o.refs.find(r => r.write && r.name === n && r.at >= item.at && r.at < item.end);
        if (ref) unused(k, item, n, ref);
      }
    });
    const outer = new Set(), written = new Set();
    for (const { st: item } of st.items) {
      for (const n of readsOf(item)) if (!written.has(n)) outer.add(n);
      written.add(item.into ?? '_');
    }
    kill(writes);
    reads(outer);
  }
  found.reverse();
  unionFixes(top, found, readsOf);
  return found;
}

/**
 * The commonest cause: queries in a row meant to add up (`node[…]; way[…]; relation[…]; out;`), each replacing `_`
 * before the next. When none after the first reads `_` and the last is used, a union keeps them all (its first item
 * still reads `_` as before): the first of them gets `fix` { from, to, lines: [first, last] }, the span to wrap in
 * `( … );`.
 */
function unionFixes(top, found, readsOf) {
  const at = new Map(found.filter(u => u.statement).map(u => [u.at, u]));
  for (let k = 0; k < top.length; k++) {
    let j = k;
    while (j + 1 < top.length && at.get(top[j].at)?.reason === 'replaced' && at.get(top[j].at).name === '_' &&
           at.get(top[j].at).by === top[j + 1].line && !readsOf(top[j + 1]).has('_')) j++;
    if (j === k || at.has(top[j].at)) continue;
    at.get(top[k].at).fix = { from: top[k].at, to: top[j].end, lines: [top[k].line, top[j].line] };
    k = j;
  }
}

/** A set as it is written in a query: `_`, `.name`. */
export const setName = (name) => (name === '_' ? '_' : '.' + name);

/** The sentence for an unused result. */
function describe(name, { reason, by }) {
  if (reason === 'replaced') return `Line ${by} replaces ${setName(name)} before anything reads it.`;
  if (reason === 'onlyUnused') return `Only line ${by} reads this, and line ${by} is unused.`;
  return name === '_' ? 'Nothing after this reads _ or prints it.' : `Nothing reads ${setName(name)}.`;
}

/** The `out` to add when the query has none (it runs and prints nothing), { from, insert }: after its last top-level
 *  statement, printing the set that one wrote, with geometry so every result can be drawn. Else null. */
export function missingOut(o) {
  if (o.error || !o.statements.length || o.statements.some(s => s.kind === 'out')) return null;
  const last = o.statements.filter(s => s.depth === 0).at(-1), set = BLOCKS.has(last.kind) ? null : last.into;
  return { from: last.end, insert: `\n${set && set !== '_' ? `.${set} ` : ''}out geom;` };
}

/**
 * Where each statement's input comes from, from the parse alone: Map seq -> [{ name, at, end, from }], one entry per
 * set the statement reads, `at`/`end` where it reads it (`.a`, `(area)`, `(around:…)`, or the first word of `out`,
 * `>`, `foreach`, … that read `_` without naming it), `from` the statement that last wrote that set before it
 * ({ seq, line, at, end, kind, inLoop }) or null when nothing did (the set is empty there). A read is resolved as
 * Overpass runs it: inside a union each item reads what the item before wrote; after a union, its result; inside
 * foreach and for, `_` (or the loop's set) is one element of the input at a time (`inLoop`); after a block,
 * a set written inside it comes from the block as a whole.
 */
export function inputsOf(o) {
  const inputs = new Map();
  if (o.error) return inputs;
  const writer = (st) => ({ seq: st.seq, line: st.line, at: st.at, end: st.end, kind: st.kind });
  const walk = (sts, env) => {
    for (const st of sts) {
      inputs.set(st.seq, readSpans(o, st).map(r => ({ ...r, from: env.get(r.name) ?? null })));
      if (st.kind === 'union') {
        for (const { st: item } of st.items) walk([item], env);          // each item writes `_` for the next
        env.set(st.into ?? '_', writer(st));
      } else if (BLOCKS.has(st.kind)) {
        const inner = new Map(env);
        if (st.kind !== 'if') inner.set(st.into ?? '_', { ...writer(st), inLoop: true });
        const bodies = st.kind === 'if' ? [st.then, st.orelse] : [st.body];
        const after = [];
        for (const body of bodies) { const e = new Map(inner); walk(body, e); after.push(e); }
        for (const e of after) for (const [n, w] of e) if (env.get(n) !== w) env.set(n, writer(st));
        if (st.kind === 'complete') env.set(st.into ?? '_', writer(st));
      } else if (st.kind !== 'out') env.set(st.into ?? '_', writer(st));
    }
  };
  walk(o.statements.filter(s => s.depth === 0).map(s => s.st), new Map());
  return inputs;
}

/** The reads ([{ name, at, end }]) of sets that are always empty there: nothing before writes them. In a loop's body
 *  only sets nothing in the query writes count: a later round may read what an earlier one wrote further down. */
export function emptyInputs(o) {
  const written = new Set(o.refs.filter(r => r.write).map(r => r.name)), bySeq = new Map(o.statements.map(s => [s.seq, s]));
  const looped = (s) => !!s && (['foreach', 'for', 'complete'].includes(bySeq.get(s.parent)?.kind) || looped(bySeq.get(s.parent)));
  return [...inputsOf(o)].flatMap(([seq, reads]) => reads.filter(r => !r.from && (!looped(bySeq.get(seq)) || (r.name !== '_' && !written.has(r.name)))));
}

const HEAD_WORD = /^(?:[A-Za-z_]+|[<>]{1,2})/;
// Statements that read `from` (default `_`); make reads `_` only through aggregates, so it isn't marked
const READS_FROM = new Set(['copy', 'recurse', 'out', 'is_in', 'map_to_area', 'local', 'complete', 'foreach', 'for', 'make']);

/** The sets a statement reads itself (not its items' or body's): its `.name` references, and `_` read without a
 *  name, at the filter or first word that reads it. */
function readSpans(o, st) {
  const inner = (st.kind === 'union' ? st.items.map(x => x.st) : st.kind === 'if' ? [...st.then, ...st.orelse] : st.body ?? []);
  const own = (at) => at >= st.at && at < st.end && !inner.some(c => at >= c.at && at < c.end);
  const reads = o.refs.filter(r => !r.write && own(r.at)).map(r => ({ name: r.name, at: r.at, end: r.end }));
  const named = (at, end) => reads.some(r => r.at >= at && r.end <= end);
  if (st.kind === 'query') {
    for (const f of st.filters) if (f.set === '_' && Number.isFinite(f.at) && !named(f.at, f.end)) reads.push({ name: '_', at: f.at, end: f.end });
  } else if (READS_FROM.has(st.kind) && st.from === '_' && st.kind !== 'make' && !reads.some(r => r.name === '_' && r.at < (st.body?.[0]?.at ?? st.end))) {
    const head = HEAD_WORD.exec(o.text.slice(st.at));
    if (head) reads.push({ name: '_', at: st.at, end: st.at + head[0].length });
  }
  return reads.sort((a, b) => a.at - b.at);
}
