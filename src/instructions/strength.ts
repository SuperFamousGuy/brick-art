import { SpatialHash, around, connsMate, grown, named, reach, resolve, touches, type Conn, type Finding, type Placed } from './check.ts';
import type { GeometrySource, PartGeom } from './geometry.ts';
import type { Placement, Section, StepModel } from './steps.ts';

/**
 * A joint is weak when it carries more than this much of the model per stud. One unit is the volume of
 * a 1 x 1 plate, so a 2 x 4 brick is 24.
 */
export const WEAK_LOAD = 40;   // official sets go past this in about 1 submodel in 8, mostly walls and roofs made to lift off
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
  at: Placement;              // a part of the joint, for the finding's position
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

/** Max flow from s to t, stopping at `cap`. Below it, also the nodes on s's side of the cut. */
function minCut(adj: Map<number, number>[], s: number, t: number, cap: number): { flow: number; side: Set<number> } {
  const left = adj.map((m) => new Map(m));
  let flow = 0;
  for (;;) {
    const prev = new Map<number, number>([[s, s]]);
    const queue = [s];
    for (let i = 0; i < queue.length && !prev.has(t); i++) {
      const u = queue[i]!;
      for (const [v, c] of left[u]!) if (c > 0 && !prev.has(v)) { prev.set(v, u); queue.push(v); }
    }
    if (!prev.has(t)) return { flow, side: new Set(prev.keys()) };
    let push = Infinity;
    for (let v = t; v !== s; v = prev.get(v)!) push = Math.min(push, left[prev.get(v)!]!.get(v)!);
    for (let v = t; v !== s; v = prev.get(v)!) {
      const u = prev.get(v)!;
      left[u]!.set(v, left[u]!.get(v)! - push);
      left[v]!.set(u, (left[v]!.get(u) ?? 0) + push);
    }
    flow += push;
    if (flow >= cap) return { flow, side: new Set() };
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
  const volumeOf = (ks: Iterable<number>) => { let v = 0; for (const k of ks) for (const i of members[k]!) v += weight[i]!; return v; };
  for (const ks of pieces.values()) {
    // Gusfield's cut tree: a minimum cut between every pair of nodes from one flow per node.
    const tree = new Map(ks.map((k) => [k, ks[0]!]));
    ks.slice(1).forEach((s, at) => {
      const t = tree.get(s)!;
      const { flow, side } = minCut(adj, s, t, cap);
      if (flow >= cap) return;
      for (const k of ks.slice(at + 2)) if (side.has(k) && tree.get(k) === t) tree.set(k, s);
      const rest = ks.filter((k) => !side.has(k));
      const [a, b] = [volumeOf(side), volumeOf(rest)];
      const small = a <= b ? side : new Set(rest);
      const size = Math.min(a, b);
      if (size < limit.trim || size / flow <= limit.load) return;
      if ([...small].reduce((k, x) => k + members[x]!.length, 0) < MIN_GROUP) return;
      const cut = [...studs.values()].filter((e) => small.has(node[e.a]!) !== small.has(node[e.b]!));
      // When both ends of a single pair qualify, the connector is the one with fewer studs in all.
      const grip = (i: number) => [...studs.values()].reduce((k, e) => k + (e.a === i || e.b === i ? e.at.size : 0), 0);
      const hub = [cut[0]!.a, cut[0]!.b].filter((i) => cut.every((e) => e.a === i || e.b === i)).sort((x, y) => grip(x) - grip(y))[0];
      const group = [...small].flatMap((k) => members[k]!).sort((x, y) => x - y).map((i) => parts[i]!);
      const widest = cut.reduce((x, y) => (y.at.size > x.at.size ? y : x));
      found.push({ side: small, joint: { group, total: n, studs: flow, load: size / flow, hub: hub === undefined ? null : parts[hub]!, at: parts[hub ?? widest.a]! } });
    });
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
      const group = new Set(j.group);
      const first = (inside: boolean) => Math.min(...parts.filter((p) => group.has(p) === inside).map((p) => step.get(p)!));
      const n = Math.max(first(true), first(false), step.get(j.at)!);
      const count = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
      return {
        kind: 'weak-joint', blocking: false, section: section.id, step: n, part: j.at.part, color: j.at.color, pos: j.at.pos, source: j.at.source,
        message: `Step ${n}: ${j.group.length} of the ${count(j.total, 'part')} in ${isMain ? 'the model' : `sub-assembly ${section.id}`} are held to the rest by only ${count(j.studs, 'stud')}, `
          + `${j.hub ? `all on ${named(j.hub)}` : `the most on ${named(j.at)}`}; the group includes ${j.group.slice(0, 3).map(named).join(', ')}. Add parts that cross this joint, unless it is meant to come apart.`,
      };
    });
  });
}
