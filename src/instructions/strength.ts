import { SpatialHash, around, connsMate, grown, named, reach, resolve, touches, type Conn, type Finding, type Placed } from './check.ts';
import type { GeometrySource, PartGeom } from './geometry.ts';
import type { Placement, Section, StepModel } from './steps.ts';

/**
 * A joint is weak when it carries more than this much of the model per stud. One unit is the volume of
 * a 1 x 1 plate, so a 2 x 4 brick is 24.
 */
export const WEAK_LOAD = 40;   // official sets go past this in about 1 submodel in 7, mostly walls and roofs made to lift off
/** Groups smaller than this are trim: losing one does not break the model. In 1 x 1 plates. */
export const TRIM_VOLUME = 150;
/** A single piece such as a tree, or a pair, can sit on a few studs by design. */
const MIN_GROUP = 4;
const MAX_PER_SECTION = 5;
/** Two groups are one joint when they hang on the same part, or share more than this much of their volume. */
const SAME_JOINT = 0.5;

const CELL_VOLUME = 20 * 8 * 20;

export interface Joint {
  group: Placement[];         // the smaller side
  total: number;              // parts in the whole section
  studs: number;
  load: number;               // volume of the smaller side per stud
  hub: Placement | null;      // the one part every stud of the joint sits on, if there is one
  at: Placement;              // the part that carries the most of the joint's studs: the hub, if there is one
  ends: Placement[];          // every part the joint's studs run between
}

/** Volume in 1 x 1 plates. */
function volume(g: PartGeom | null): number {
  if (!g) return 0;
  if (g.grid) return g.grid.flat(2).reduce((n, v) => n + (v ? 1 : 0), 0);
  return g.bounds.max.reduce((n, v, k) => n * (v - g.bounds.min[k]!), 1) / CELL_VOLUME;
}

const studKey = (c: Conn) => c.pos.map(Math.round).join();

/** True when a stud of `a` that is not in `matched` stands inside `b`, so the two must fit together there somehow. */
function studInside(a: Placed, b: Placed, matched: Set<string> | undefined): boolean {
  return (a.conns ?? []).some((c) => c.type === 'stud' && !matched?.has(studKey(c))
    && c.pos.every((v, k) => { const tip = v + 2 * c.dir[k]!; return tip > b.hull.min[k]! && tip < b.hull.max[k]!; }));
}

class Union {
  parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(a: number): number {
    while (this.parent[a] !== a) a = this.parent[a] = this.parent[this.parent[a]!]!;
    return a;
  }
  join(a: number, b: number) { this.parent[this.find(a)] = this.find(b); }
}

/**
 * Max flow from the nodes `from` to the nodes `to`, stopping at `cap`. Below it, also the two extreme
 * minimum cuts: the fewest nodes on `from`'s side, and the most.
 */
function minCut(adj: Map<number, number>[], from: number[], to: Set<number>, cap: number): { flow: number; sides: Set<number>[] } {
  const left = adj.map((m) => new Map(m));
  let flow = 0;
  for (;;) {
    const prev = new Map<number, number>(from.map((s) => [s, s]));
    const queue = [...from];
    let end = -1;
    for (let i = 0; i < queue.length && end < 0; i++) {
      const u = queue[i]!;
      for (const [v, c] of left[u]!) {
        if (c <= 0 || prev.has(v)) continue;
        prev.set(v, u);
        queue.push(v);
        if (to.has(v)) { end = v; break; }
      }
    }
    if (end < 0) {
      const back = new Set(to);   // nodes that can still reach `to`
      for (const u of back) for (const v of left[u]!.keys()) if (!back.has(v) && left[v]!.get(u)! > 0) back.add(v);
      return { flow, sides: [new Set(prev.keys()), back] };
    }
    let push = Infinity;
    for (let v = end; prev.get(v)! !== v; v = prev.get(v)!) push = Math.min(push, left[prev.get(v)!]!.get(v)!);
    for (let v = end; prev.get(v)! !== v; v = prev.get(v)!) {
      const u = prev.get(v)!;
      left[u]!.set(v, left[u]!.get(v)! - push);
      left[v]!.set(u, (left[v]!.get(u) ?? 0) + push);
    }
    flow += push;
    if (flow >= cap) return { flow, sides: [] };
  }
}

/**
 * The weakest joints among parts that make up one rigid piece: groups of parts held to the rest by the
 * fewest studs. `solid` lists groups that count as one part, such as an inserted sub-assembly, which is
 * checked in its own section.
 *
 * Only studs are counted. Pins, axles, bars, clips, hinges, contact with a part that has no connection
 * data, and a stud inside a part with no socket recorded for it are of unknown strength, so a joint
 * that includes one is never reported.
 *
 * The search is a good one, not a complete one: it cuts between every pair of parts, and between chunks
 * big enough to matter. The second finds joints that the first misses because a single part near them
 * comes off more easily, as in a ring.
 */
export function weakJoints(parts: Placement[], solid: Placement[][], geom: GeometrySource, limit = { load: WEAK_LOAD, trim: TRIM_VOLUME }): Joint[] {
  const placed = parts.map((p) => resolve(p, geom));
  const n = placed.length;
  const index = new Map<Placed, number>(placed.map((q, i) => [q, i]));
  const ofPart = new Map(parts.map((p, i) => [p, i]));
  const weight = placed.map((q) => volume(q.geom));
  const rigid = new Union(n);
  for (const g of solid) for (const p of g) rigid.join(ofPart.get(p)!, ofPart.get(g[0]!)!);

  const touching: [number, number][] = [];   // to look for studs the data has no socket for
  // Studs between each pair of parts. A stud counts once per pair, however many of the
  // partner's connection points it meets.
  const studs = new Map<string, { a: number; b: number; at: Set<string> }>();
  const points = new SpatialHash<Conn>(20);
  const bodies = new SpatialHash<Placed>(40);
  let maxSpan = 0;
  for (const q of placed) for (const c of q.conns ?? []) maxSpan = Math.max(maxSpan, c.span);
  placed.forEach((q, i) => {
    for (const c of q.conns ?? []) {
      for (const o of points.query(around(c.pos, reach(c, maxSpan)))) {
        const j = index.get(o.owner)!;
        if (j === i || !connsMate(c, o, geom)) continue;
        const stud = c.type === 'stud' ? c : o.type === 'stud' ? o : null;
        if (!stud) { rigid.join(i, j); continue; }
        const key = `${j}|${i}`;
        const pair = studs.get(key) ?? { a: j, b: i, at: new Set<string>() };
        pair.at.add(studKey(stud));
        studs.set(key, pair);
      }
    }
    for (const c of q.conns ?? []) points.add(c, around(c.pos, 0));
    if (q.geom) {
      for (const o of bodies.query(grown(q.hull))) {
        if (!touches(q.hull, o.hull)) continue;
        const j = index.get(o)!;
        if (!q.conns || !o.conns || (q.geom.hinged && o.geom!.hinged)) rigid.join(i, j);
        else touching.push([i, j]);
      }
      bodies.add(q, q.hull);
    }
  });

  // A stud inside a part that has no socket recorded for it: the joint is there, its strength unknown.
  // That holds even when the pair's other studs are matched: sockets can be recorded for part of a joint.
  for (const [i, j] of touching) {
    const matched = studs.get(`${j}|${i}`)?.at;
    if (studInside(placed[i]!, placed[j]!, matched) || studInside(placed[j]!, placed[i]!, matched)) rigid.join(i, j);
  }

  // More studs than this carry even half of the section, so stronger joints need no search.
  const whole = weight.reduce((x, y) => x + y, 0);
  const cap = Math.ceil(whole / 2 / limit.load) + 1;
  for (const { a, b, at } of studs.values()) if (at.size >= cap) rigid.join(a, b);

  const nodes = [...new Set(placed.map((_, i) => rigid.find(i)))];
  const nodeOf = new Map(nodes.map((r, k) => [r, k]));
  const node = placed.map((_, i) => nodeOf.get(rigid.find(i))!);
  const members: number[][] = nodes.map(() => []);
  node.forEach((k, i) => members[k]!.push(i));
  const adj = nodes.map(() => new Map<number, number>());
  for (const { a, b, at } of studs.values()) {
    const [u, v] = [node[a]!, node[b]!];
    if (u === v) continue;
    adj[u]!.set(v, (adj[u]!.get(v) ?? 0) + at.size);
    adj[v]!.set(u, (adj[v]!.get(u) ?? 0) + at.size);
  }

  // Pieces no stud joins (attached by hand-checked CONNECTED marks) are measured one by one.
  const piece = new Union(nodes.length);
  adj.forEach((m, u) => { for (const v of m.keys()) piece.join(u, v); });
  const pieces = new Map<number, number[]>();
  nodes.forEach((_, k) => pieces.set(piece.find(k), [...(pieces.get(piece.find(k)) ?? []), k]));

  const found: { side: Set<number>; joint: Joint }[] = [];
  const bulk = members.map((m) => m.reduce((v, i) => v + weight[i]!, 0));
  const volumeOf = (ks: Iterable<number>) => { let v = 0; for (const k of ks) v += bulk[k]!; return v; };
  /** Each connected group on the smaller side of a cut that is weak in its own right. */
  const weakGroups = (ks: number[], all: number, side: Set<number>): typeof found => {
    const out: typeof found = [];
    const size = volumeOf(side);
    if (Math.min(size, all - size) < limit.trim) return out;
    const small = size <= all - size ? side : new Set(ks.filter((k) => !side.has(k)));
    const seen = new Set<number>();
    for (const start of small) {
      if (seen.has(start)) continue;
      const group = new Set([start]);
      let count = 0;
      for (const u of group) for (const [v, c] of adj[u]!) if (small.has(v)) group.add(v); else count += c;
      for (const k of group) seen.add(k);
      const size = volumeOf(group);
      if (size < limit.trim || size / count <= limit.load) continue;
      const inside = [...group].flatMap((k) => members[k]!).sort((x, y) => x - y);
      if (inside.length < MIN_GROUP) continue;
      const cut = [...studs.values()].filter((e) => group.has(node[e.a]!) !== group.has(node[e.b]!));
      // When both ends of a single pair qualify, the connector is the one with fewer studs in all.
      const grip = (i: number) => [...studs.values()].reduce((k, e) => k + (e.a === i || e.b === i ? e.at.size : 0), 0);
      const hub = [cut[0]!.a, cut[0]!.b].filter((i) => cut.every((e) => e.a === i || e.b === i)).sort((x, y) => grip(x) - grip(y))[0];
      const carried = new Map<number, number>();   // studs of the joint on each part
      for (const e of cut) for (const i of [e.a, e.b]) carried.set(i, (carried.get(i) ?? 0) + e.at.size);
      const most = [...carried].reduce((x, y) => (y[1] > x[1] ? y : x))[0];
      out.push({ side: group, joint: {
        group: inside.map((i) => parts[i]!), total: n, studs: count, load: size / count,
        hub: hub === undefined ? null : parts[hub]!, at: parts[hub ?? most]!,
        ends: [...carried.keys()].map((i) => parts[i]!),
      } });
    }
    return out;
  };
  /**
   * Gusfield's cut tree: with one node per terminal, a minimum cut between every pair from one flow
   * each. With chunks of nodes it is a guide to which pairs to cut.
   */
  const cutTree = (ks: number[], terminals: number[][]) => {
    const parent = terminals.map(() => 0);
    const all = volumeOf(ks);
    const worst = (g: typeof found) => Math.max(0, ...g.map((x) => x.joint.load));
    for (let s = 1; s < terminals.length; s++) {
      const { sides } = minCut(adj, terminals[s]!, new Set(terminals[parent[s]!]!), cap);
      if (sides.length === 0) continue;
      for (let k = s + 1; k < terminals.length; k++) if (parent[k] === parent[s] && terminals[k]!.every((x) => sides[0]!.has(x))) parent[k] = s;
      // Both sides are the same joint, cut in two places: keep the worse.
      const [near, far] = [weakGroups(ks, all, sides[0]!), weakGroups(ks, all, sides[1]!)];
      found.push(...(worst(far) > worst(near) ? far : near));
    }
  };
  /** Separate chunks of at least the trim volume, each grown along its strongest joints. */
  const chunks = (ks: number[]): number[][] => {
    const used = new Set<number>();
    const out: number[][] = [];
    for (const start of ks) {
      if (used.has(start)) continue;
      const chunk = [start];
      const pull = new Map<number, number>();
      let size = volumeOf(chunk);
      used.add(start);
      for (let last = start; size < limit.trim;) {
        for (const [v, c] of adj[last]!) if (!used.has(v)) pull.set(v, (pull.get(v) ?? 0) + c);
        if (pull.size === 0) break;
        last = [...pull].reduce((x, y) => (y[1] > x[1] ? y : x))[0];
        pull.delete(last);
        used.add(last);
        chunk.push(last);
        size += volumeOf([last]);
      }
      if (size >= limit.trim) out.push(chunk);
    }
    return out;
  };
  for (const ks of pieces.values()) {
    if (volumeOf(ks) < 2 * limit.trim) continue;   // no group in it is both big enough and the smaller side
    cutTree(ks, ks.map((k) => [k]));
    cutTree(ks, chunks(ks));
  }
  found.sort((x, y) => y.joint.load - x.joint.load);
  const kept: typeof found = [];
  for (const f of found) {
    const same = kept.some((k) => (k.joint.hub !== null && k.joint.hub === f.joint.hub)
      || volumeOf([...f.side].filter((x) => k.side.has(x))) > SAME_JOINT * Math.min(volumeOf(f.side), volumeOf(k.side)));
    if (!same) kept.push(f);
  }
  return kept.slice(0, MAX_PER_SECTION).map((f) => f.joint);
}

/** The parts of a finished section, the step each is added in, and its inserted sub-assemblies. */
function sectionParts(section: Section): { parts: Placement[]; solid: Placement[][]; step: Map<Placement, number> } {
  const parts: Placement[] = [];
  const solid: Placement[][] = [];
  const step = new Map<Placement, number>();
  for (const s of section.steps) {
    for (const p of s.added) { parts.push(p); step.set(p, s.number); }
    let offset = s.loose.length + s.callouts.reduce((k, c) => k + c.instances.flat().length, 0);
    for (const ins of s.inserts) {
      for (let k = 0; k < ins.quantity; k++, offset += ins.parts.length) solid.push(s.added.slice(offset, offset + ins.parts.length));
    }
  }
  return { parts, solid: solid.filter((g) => g.length > 0), step };
}

/** Warns about each weak joint in each finished section. These findings never block the booklet. */
export function strengthFindings(model: StepModel, geom: GeometrySource): Finding[] {
  return model.sections.flatMap((section) => {
    const { parts, solid, step } = sectionParts(section);
    const isMain = section === model.sections[model.sections.length - 1];
    return weakJoints(parts, solid, geom).map((j): Finding => {
      const n = j.ends.reduce((latest, p) => Math.max(latest, step.get(p)!), 0);   // the joint is complete here
      const count = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
      return {
        kind: 'weak-joint', blocking: false, section: section.id, step: n, part: j.at.part, color: j.at.color, pos: j.at.pos, source: j.at.source,
        message: `Step ${n}: ${j.group.length} of the ${count(j.total, 'part')} in ${isMain ? 'the model' : `sub-assembly ${section.id}`} are held to the rest by only ${count(j.studs, 'stud')}, `
          + `${j.hub ? `all on ${named(j.hub)}` : `the most on ${named(j.at)}`}; the group includes ${j.group.slice(0, 3).map(named).join(', ')}. Add parts that cross this joint, unless it is meant to come apart.`,
      };
    });
  });
}
