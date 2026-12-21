import type { ConnectionType, Mat3, Vec3 } from '../types.ts';
import { KNUCKLE, type GeometrySource, type PartGeom } from './geometry.ts';
import type { Placement, StepModel } from './steps.ts';

export type FindingKind = 'floating' | 'overlap' | 'off-grid' | 'unverified' | 'large-step' | 'weak-joint';
export interface Finding {
  kind: FindingKind;
  blocking: boolean;          // true for floating, overlap, off-grid
  section: string; step: number;
  part: string; color: number; pos: Vec3;
  source: { file: string; line: number };
  message: string;            // one sentence naming the step, part, color, and position
}
export interface CheckResult { findings: Finding[]; accepted: Placement[]; blocked: boolean }
export const POS_TOLERANCE = 0.5;   // LDU
/**
 * LDU an axial connection (pin, axle, bar) may sit along its partner's axis: one stud-length
 * insertion. A sliding connection's `span` widens this to the two spans added together.
 */
export const AXIAL_REACH = 20;
const OVERLAP_SHARE = 0.5;          // shared cells / smaller part's cells for a blocking overlap
const OFF_GRID_REACH = 20;          // LDU, lateral reach of an off-grid near miss
const PARALLEL = 0.99;
const SAME_SIDE_EPS = 1e-6;          // LDU², centre-side product above this = same side of a mate
const CELL: Vec3 = [20, 8, 20];
const STUD_H = 4;                    // LDU, height of a stud
const CLUSTER_LIST = 5;             // parts named in a floating finding
/** Connection pairs that join along an axis: the points may sit apart along it, as a pin's middle sits off a hole's centre. */
const AXIAL = new Set([
  'pin|pin_hole', 'pin_hole|pin', 'axle|axle_hole', 'axle_hole|axle', 'axle|pin_hole', 'pin_hole|axle',
  'bar|bar_holder', 'bar_holder|bar', 'bar|clip', 'clip|bar',
]);
const AXIAL_TYPES = new Set<ConnectionType>(['pin', 'pin_hole', 'axle', 'axle_hole', 'bar', 'bar_holder', 'clip']);

export interface Box { min: Vec3; max: Vec3 }
export interface Conn { type: ConnectionType; pos: Vec3; dir: Vec3; span: number; owner: Placed }
/** A placement with its geometry resolved into the checking frame. */
export interface Placed {
  p: Placement; geom: PartGeom | null; conns: Conn[] | null;
  box: Box | null;   // world AABB shrunk by POS_TOLERANCE, null without geometry
  hull: Box;         // world AABB, or the origin point without geometry
  cells?: Box[];
  body?: Box[];
  knuckles: Knuckle[];
}
/** `points` spread over the knuckle, from its axis to just inside its surface. */
interface Knuckle { points: Vec3[]; box: Box }

const BLOCKING: Record<FindingKind, boolean> = {
  floating: true, overlap: true, 'off-grid': true, unverified: false, 'large-step': false, 'weak-joint': false,
};

function apply(rot: Mat3, pos: Vec3, v: Vec3): Vec3 {
  return [
    rot[0] * v[0] + rot[1] * v[1] + rot[2] * v[2] + pos[0],
    rot[3] * v[0] + rot[4] * v[1] + rot[5] * v[2] + pos[1],
    rot[6] * v[0] + rot[7] * v[1] + rot[8] * v[2] + pos[2],
  ];
}
const turn = (rot: Mat3, v: Vec3): Vec3 => apply(rot, [0, 0, 0], v);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3) => Math.sqrt(dot(a, a));
const parallel = (a: Vec3, b: Vec3) => {
  const n = norm(a) * norm(b);
  return n > 0 && Math.abs(dot(a, b)) / n > PARALLEL;
};
/** Offset of `d` along the axis `dir`, and its distance from that axis. */
function split(d: Vec3, dir: Vec3): { along: number; lateral: number } {
  const axis = dir.map((v) => v / norm(dir)) as Vec3;
  const along = dot(d, axis);
  return { along, lateral: norm(sub(d, axis.map((v) => v * along) as Vec3)) };
}

/** The world AABB of the part-local box `min..max` under `rot`/`pos`. */
function worldBox(rot: Mat3, pos: Vec3, min: Vec3, max: Vec3): Box {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const c = apply(rot, pos, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, c[k]!); hi[k] = Math.max(hi[k]!, c[k]!); }
  }
  return { min: lo, max: hi };
}
const shrink = (b: Box): Box => ({
  min: b.min.map((v) => v + POS_TOLERANCE) as Vec3,
  max: b.max.map((v) => v - POS_TOLERANCE) as Vec3,
});
export const grown = (b: Box): Box => ({
  min: b.min.map((v) => v - POS_TOLERANCE) as Vec3,
  max: b.max.map((v) => v + POS_TOLERANCE) as Vec3,
});
const intersects = (a: Box, b: Box) =>
  a.min[0] < b.max[0] && b.min[0] < a.max[0] &&
  a.min[1] < b.max[1] && b.min[1] < a.max[1] &&
  a.min[2] < b.max[2] && b.min[2] < a.max[2];
/** Touch or intersect within POS_TOLERANCE. */
export const touches = (a: Box, b: Box) =>
  a.min[0] <= b.max[0] + POS_TOLERANCE && b.min[0] <= a.max[0] + POS_TOLERANCE &&
  a.min[1] <= b.max[1] + POS_TOLERANCE && b.min[1] <= a.max[1] + POS_TOLERANCE &&
  a.min[2] <= b.max[2] + POS_TOLERANCE && b.min[2] <= a.max[2] + POS_TOLERANCE;
const axisAligned = (rot: Mat3) => rot.every((v) => Math.abs(v) < 1e-6 || Math.abs(Math.abs(v) - 1) < 1e-6);
export const around = (v: Vec3, r: number): Box => ({ min: v.map((n) => n - r) as Vec3, max: v.map((n) => n + r) as Vec3 });
const center = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];

/** Shrunk world boxes of every filled grid cell. */
function cellBoxes(q: Placed): Box[] {
  if (q.cells) return q.cells;
  const { grid, bounds } = q.geom!;
  const out: Box[] = [];
  grid!.forEach((layer, y) => layer.forEach((row, z) => row.forEach((filled, x) => {
    if (!filled) return;
    const min: Vec3 = [bounds.min[0] + x * CELL[0], bounds.min[1] + y * CELL[1], bounds.min[2] + z * CELL[2]];
    const max: Vec3 = [min[0] + CELL[0], min[1] + CELL[1], min[2] + CELL[2]];
    out.push(shrink(worldBox(q.p.rot, q.p.pos, min, max)));
  })));
  q.cells = out;
  return out;
}

/**
 * Filled cells of a part in its own frame, fitted to its body. The grid has a whole number of cells,
 * so its last cell on each axis can stop short of the part's bounds (it stands for everything up to
 * them) or reach past them, and its top layer holds the studs. Without a grid, the body box.
 */
function bodyBoxes(q: Placed): Box[] {
  if (q.body) return q.body;
  const { grid, bounds, connections } = q.geom!;
  const studs = (connections ?? []).filter((c) => c.type === 'stud' && c.direction[1] < -PARALLEL).map((c) => c.position[1]);
  const topStud = Math.min(...studs);
  const min: Vec3 = [...bounds.min];
  if (studs.length > 0 && Math.abs(topStud - STUD_H - min[1]) <= 1) min[1] = topStud;
  const cells: Box[] = grid
    ? grid.flatMap((layer, y) => layer.flatMap((row, z) => row.flatMap((filled, x) => {
        if (!filled) return [];
        const lo: Vec3 = [bounds.min[0] + x * CELL[0], bounds.min[1] + y * CELL[1], bounds.min[2] + z * CELL[2]];
        const last = [x === row.length - 1, y === grid.length - 1, z === layer.length - 1];
        return [{ min: lo, max: lo.map((v, k) => last[k] ? Math.max(v + CELL[k]!, bounds.max[k]!) : v + CELL[k]!) as Vec3 }];
      })))
    : [{ min: bounds.min, max: bounds.max }];
  q.body = cells.map((c) => shrink({
    min: c.min.map((v, k) => Math.max(v, min[k]!)) as Vec3,
    max: c.max.map((v, k) => Math.min(v, bounds.max[k]!)) as Vec3,
  })).filter((c) => c.min.every((v, k) => v < c.max[k]!));
  return q.body;
}

/** A part's knuckle in the checking frame. */
function placeKnuckle(p: Placement, k: { position: Vec3; direction: Vec3 }): Knuckle {
  const pos = apply(p.rot, p.pos, k.position);
  const n = norm(k.direction);
  const dir = turn(p.rot, k.direction.map((v) => v / n) as Vec3);
  const side: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const u = cross(dir, side).map((v, _, a) => v / norm(a as Vec3)) as Vec3;
  const w = cross(dir, u);
  const r = KNUCKLE.radius - POS_TOLERANCE;
  const h = KNUCKLE.half - POS_TOLERANCE;
  const points: Vec3[] = [];
  for (const along of [-h, -h / 2, 0, h / 2, h]) {
    for (const rad of [0, r / 2, r]) {
      for (let i = 0; i < (rad === 0 ? 1 : 24); i++) {
        const a = i * Math.PI / 12;
        points.push([0, 1, 2].map((c) => pos[c]! + along * dir[c]! + rad * (Math.cos(a) * u[c]! + Math.sin(a) * w[c]!)) as Vec3);
      }
    }
  }
  const reach = Math.hypot(KNUCKLE.radius, KNUCKLE.half);
  return { points, box: around(pos, reach) };
}

/**
 * True when a hinge knuckle runs into a part's body. Other hinge parts are left out: one of them is
 * the knuckle's own other half, and not all of them have the data to tell which.
 */
function knuckleHits(k: Knuckle, o: Placed): boolean {
  if (!o.box || o.geom!.hinged || !intersects(k.box, o.box)) return false;
  const [a, b, c, d, e, f, g, h, i] = o.p.rot;
  const inverse: Mat3 = [a, d, g, b, e, h, c, f, i];
  const cells = bodyBoxes(o);
  return k.points.some((v) => {
    const q = turn(inverse, sub(v, o.p.pos));
    return cells.some((m) => q.every((x, n) => x > m.min[n]! && x < m.max[n]!));
  });
}

/** Pairs of (hinge part, part its knuckle runs into) in one finished group of placements. */
export function findKnuckleClashes(parts: Placement[], geom: GeometrySource): [Placement, Placement][] {
  const placed = parts.map((p) => resolve(p, geom));
  return placed.flatMap((q) => q.knuckles.flatMap((k) =>
    placed.filter((o) => o !== q && knuckleHits(k, o)).map((o): [Placement, Placement] => [q.p, o.p])));
}

/**
 * True when two connection points join: compatible types and parallel directions, and either the
 * points coincide, or (for an axial pair) the axes line up and the points sit at most AXIAL_REACH
 * apart along them, or within both sliding spans for a long axle or bar.
 */
function connsJoin(a: Conn, b: Conn, geom: GeometrySource): boolean {
  if (!geom.compatible(a.type, b.type) || !parallel(a.dir, b.dir)) return false;
  const d = sub(a.pos, b.pos);
  if (!AXIAL.has(`${a.type}|${b.type}`)) return norm(d) <= POS_TOLERANCE;
  const { along, lateral } = split(d, b.dir);
  return lateral <= POS_TOLERANCE && Math.abs(along) <= Math.max(AXIAL_REACH, a.span + b.span) + POS_TOLERANCE;
}
/** Search radius for partners of `a`, given the longest sliding span among placed points. */
export const reach = (a: Conn, maxSpan: number) =>
  AXIAL_TYPES.has(a.type) ? Math.max(AXIAL_REACH, a.span + maxSpan) + POS_TOLERANCE : POS_TOLERANCE;

/**
 * True when two parts mate at these connection points. An axial pair that joins is a mate (the pin
 * sits inside the hole). Otherwise the points must touch and the parts sit on opposite sides of the
 * connection plane. The side test rejects a part turned over into its mate, and works whether the
 * data's mating directions are parallel or anti-parallel (the parts DB points studs and receptors
 * outward, so a real mate is anti-parallel). Only both centres strictly on the same side rejects a mate.
 */
export function connsMate(a: Conn, b: Conn, geom: GeometrySource): boolean {
  return connsJoin(a, b, geom) && (AXIAL.has(`${a.type}|${b.type}`)
    || dot(sub(center(a.owner.hull), a.pos), a.dir) * dot(sub(center(b.owner.hull), a.pos), a.dir) <= SAME_SIDE_EPS);
}

/** A placement with its geometry, box, and connection points in the checking frame. */
export function resolve(p: Placement, geom: GeometrySource): Placed {
  const g = geom.get(p.part);
  const q: Placed = {
    p, geom: g, conns: null,
    box: g ? shrink(worldBox(p.rot, p.pos, g.bounds.min, g.bounds.max)) : null,
    hull: g ? worldBox(p.rot, p.pos, g.bounds.min, g.bounds.max) : { min: p.pos, max: p.pos },
    knuckles: (g?.knuckles ?? []).map((k) => placeKnuckle(p, k)),
  };
  q.conns = g?.connections?.map((c) => ({
    type: c.type, pos: apply(p.rot, p.pos, c.position), dir: turn(p.rot, c.direction), span: c.span ?? 0, owner: q,
  })) ?? null;
  return q;
}

interface StepUnits {
  number: number;
  name: string;            // how a floating finding names this step, e.g. 'step 4'
  units: Placement[][];
  loose: number;           // units[0 .. loose) are loose parts; the rest are callout or insert groups
  free: boolean[];         // per unit: its own reference line was accepted, so its attachment is not checked
  label: (unit: number) => string;
}

/** Buckets items by the grid cells their box touches, for neighbourhood queries. */
export class SpatialHash<T> {
  private cells = new Map<string, T[]>();
  private size: number;
  constructor(size: number) { this.size = size; }
  private keys(b: Box): string[] {
    const lo = b.min.map((v) => Math.floor(v / this.size));
    const hi = b.max.map((v) => Math.floor(v / this.size));
    const out: string[] = [];
    for (let x = lo[0]!; x <= hi[0]!; x++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let z = lo[2]!; z <= hi[2]!; z++) out.push(`${x},${y},${z}`);
    return out;
  }
  add(item: T, b: Box) {
    for (const k of this.keys(b)) {
      const list = this.cells.get(k);
      if (list) list.push(item); else this.cells.set(k, [item]);
    }
  }
  /** Every item whose box shares a cell with `b`, each once. */
  query(b: Box): T[] {
    const seen = new Set<T>();
    for (const k of this.keys(b)) for (const item of this.cells.get(k) ?? []) seen.add(item);
    return [...seen];
  }
}

const fmt = (v: Vec3) => `(${v.map((n) => Math.round(n * 100) / 100).join(', ')})`;
/** True when the part's own line was preceded by CONNECTED, not just a submodel it sits in. */
const acceptedItself = (p: Placement) => p.accepted && !p.inherited;
export const named = (p: Placement) => `${p.part} (color ${p.color}) at ${fmt(p.pos)}`;

/**
 * Checks every build step: each new part (or callout / insert group) must connect to the model
 * built so far, must not overlap it, and must sit on the stud grid.
 */
export function checkModel(model: StepModel, geom: GeometrySource): CheckResult {
  const findings: Finding[] = [];
  const accepted = new Set<Placement>();
  const checkedCallouts = new Set<string>();

  const report = (kind: FindingKind, section: string, step: number, p: Placement, what: string): Finding => {
    const f: Finding = {
      kind, blocking: BLOCKING[kind], section, step, part: p.part, color: p.color, pos: p.pos, source: p.source,
      message: `Step ${step}: ${named(p)} ${what}.`,
    };
    findings.push(f);
    return f;
  };

  const joins = (a: Conn, b: Conn) => connsJoin(a, b, geom);
  const nearby = (a: Conn, b: Conn) => {
    if (!geom.compatible(a.type, b.type) || !parallel(a.dir, b.dir)) return false;
    const { along, lateral } = split(sub(a.pos, b.pos), b.dir);
    return Math.abs(along) <= POS_TOLERANCE && lateral < OFF_GRID_REACH;
  };

  const mated = (q: Placed, o: Placed) => !!q.conns && !!o.conns && q.conns.some((a) => o.conns!.some((b) => connsMate(a, b, geom)));

  /**
   * Classifies one colliding pair. Parts that mate with each other are exempt. With grids, a blocking
   * overlap needs the shared cells to cover OVERLAP_SHARE of the smaller part's filled cells.
   */
  const overlap = (q: Placed, o: Placed): 'overlap' | 'possible' | 'unchecked' | null => {
    if (!q.box || !o.box || !intersects(q.box, o.box) || mated(q, o)) return null;
    if (!q.geom!.grid || !o.geom!.grid || !axisAligned(q.p.rot) || !axisAligned(o.p.rot)) return 'unchecked';
    const mine = cellBoxes(q);
    const theirs = cellBoxes(o);
    const [small, large] = mine.length <= theirs.length ? [mine, theirs] : [theirs, mine];
    const near = large.filter((b) => intersects(b, q.box!) && intersects(b, o.box!));
    const shared = small.filter((a) => near.some((b) => intersects(a, b))).length;
    if (shared === 0) return null;
    return shared >= OVERLAP_SHARE * small.length ? 'overlap' : 'possible';
  };

  /**
   * Checks one sequence of steps in one frame. Each step is a list of units; a unit is a loose part
   * or one callout / insert instance, which passes when any member connects. Units that connect to
   * nothing are reported as clusters: the units of one step that connect to each other.
   */
  /** `whole` names what the steps build, for messages: 'the model', 'sub-assembly hull', 'callout pair.ldr'. */
  const checkSteps = (section: string, steps: StepUnits[], collect: Set<Placement>, whole: string) => {
    const conns = new SpatialHash<Conn>(OFF_GRID_REACH);   // connection points of placed parts
    let maxSpan = 0;                                       // longest sliding span among them
    const solids = new SpatialHash<Placed>(40);            // boxes of parts already overlap-checked
    const bodies = new SpatialHash<Placed>(40);            // hulls of placed parts
    // Connectivity of placed parts (union-find), to say when a floating cluster joins the model.
    const parent = new Map<Placed, Placed>();
    const find = (q: Placed): Placed => {
      let r = q;
      while (parent.get(r)! !== r) r = parent.get(r)!;
      parent.set(q, r);
      return r;
    };
    let ground: Placed | null = null;
    interface Cluster { finding: Finding; head: string; parts: Placement[]; rep: Placed; joined: { name: string; via: Placement } | null }
    const clusters: Cluster[] = [];

    for (const step of steps) {
      const units = step.units.map((parts, i) => ({ i, members: parts.map((p) => resolve(p, geom)) })).filter((u) => u.members.length > 0);
      type Unit = (typeof units)[number];
      type Link = [Placed, Placed];   // [member, placed part it attaches to]

      // Per-part overlap with everything placed earlier, including earlier units of this step (but
      // not members of the same unit).
      for (const u of units) {
        // A group accepted on its own reference line is exempt from these outside overlaps too, except
        // for hinge knuckles; its parts were checked against each other in its own steps.
        const groupAccepted = step.free[u.i] && u.i >= step.loose;
        for (const q of u.members) {
          if (q.p.accepted && collect.has(q.p)) accepted.add(q.p);
          if (!q.box || acceptedItself(q.p)) continue;
          for (const o of solids.query(q.box)) {
            // Checked even for parts that share a stud and for accepted groups: neither makes room for a
            // knuckle. Only a CONNECTED line on the part itself overrides it.
            const hinge = acceptedItself(o.p) ? null
              : q.knuckles.some((k) => knuckleHits(k, o)) ? q : o.knuckles.some((k) => knuckleHits(k, q)) ? o : null;
            if (hinge) {
              report('overlap', section, step.number, q.p, hinge === q
                ? `has a hinge knuckle that runs into ${named(o.p)}; a knuckle stands about half a plate above its plate, so leave that space open`
                : `runs into the hinge knuckle of ${named(o.p)}; a knuckle stands about half a plate above its plate, so leave that space open`);
              continue;
            }
            if (groupAccepted || q.p.accepted) continue;
            const kind = overlap(q, o);
            if (kind === 'overlap') report('overlap', section, step.number, q.p, `overlaps ${named(o.p)}`);
            if (kind === 'possible') report('unverified', section, step.number, q.p, `has a possible overlap with ${named(o.p)}, sharing less than half the smaller part's grid cells`);
            if (kind === 'unchecked') report('unverified', section, step.number, q.p, `has a possible overlap with ${named(o.p)}, which could not be checked cell by cell`);
          }
        }
        for (const q of u.members) if (q.box) solids.add(q, q.box);
      }

      /** Links from a unit's connection points to placed connection points they join. */
      const connLinks = (u: Unit): Link[] => {
        const out: Link[] = [];
        for (const q of u.members) {
          for (const a of q.conns ?? []) {
            for (const b of conns.query(around(a.pos, reach(a, maxSpan)))) if (joins(a, b)) out.push([q, b.owner]);
          }
        }
        return out;
      };
      /**
       * A contact that stands in for a connection: a member with connection points resting on a
       * placed part without connection data, or a member with geometry but no connection data
       * resting on any placed part.
       */
      const contactOf = (u: Unit): { q: Placed; hit: Placed } | null => {
        for (const q of u.members) {
          if (!q.geom) continue;
          const hit = bodies.query(grown(q.hull)).find((o) => (!q.conns || !o.conns) && touches(q.hull, o.hull));
          if (hit) return { q, hit };
        }
        return null;
      };
      const noData = new Set<Placed>();   // members already reported for their missing connection data
      const place = (u: Unit, links: Link[], toGround: boolean) => {
        const first = u.members[0]!;
        for (const q of u.members) parent.set(q, q);
        for (const q of u.members) parent.set(find(q), find(first));
        const joinCheck = (via: Placed) => {
          for (const c of clusters) {
            if (!c.joined && ground && find(c.rep) === find(ground)) c.joined = { name: step.name, via: via.p };
          }
        };
        for (const [q, o] of links) {
          const a = find(q);
          const b = find(o);
          if (a !== b) { parent.set(a, b); joinCheck(q); }
        }
        if (toGround) {
          if (!ground) ground = first;
          const a = find(first);
          const b = find(ground);
          if (a !== b) { parent.set(a, b); joinCheck(first); }
        }
        for (const q of u.members) {
          for (const c of q.conns ?? []) { conns.add(c, around(c.pos, 0)); maxSpan = Math.max(maxSpan, c.span); }
          bodies.add(q, q.hull);
        }
      };
      /** Reports each non-accepted member without connection data of a unit that was placed. */
      const reportNoData = (u: Unit) => {
        for (const q of u.members) {
          if (q.conns || q.p.accepted || noData.has(q)) continue;
          report('unverified', section, step.number, q.p, 'has no connection data, so its connection was not checked');
        }
      };

      let pending: Unit[] = [];
      for (const u of units) {
        // An accepted loose part, or a group whose own reference line was accepted, is declared
        // connected. A group's members never free it, accepted or not: only its reference line does.
        // A unit with no geometry at all has nothing to check.
        const free = ground === null || step.free[u.i]! || !u.members.some((q) => q.geom);
        if (step.free[u.i] && u.i >= step.loose) for (const q of u.members) accepted.add(q.p);   // accepted group
        if (free) { place(u, connLinks(u), true); reportNoData(u); } else pending.push(u);
      }
      // Real connections first; a unit that only rests against a part without connection data (or
      // whose own part has none) is placed as unverified, and the connection fixpoint then resumes.
      for (;;) {
        let progress = true;
        while (progress && pending.length > 0) {
          progress = false;
          pending = pending.filter((u) => {
            const links = connLinks(u);
            if (links.length === 0) return true;
            place(u, links, false);
            reportNoData(u);
            progress = true;
            return false;
          });
        }
        const rescued = pending.map((u) => ({ u, c: contactOf(u) })).filter((x) => x.c);
        if (rescued.length === 0) break;
        for (const { u, c } of rescued) {
          const { q, hit } = c!;
          noData.add(q);
          report('unverified', section, step.number, q.p, q.conns
            ? `${step.label(u.i)}does not connect through known connection points but touches ${named(hit.p)}, which has no connection data`
            : `${step.label(u.i)}has no connection data but touches ${named(hit.p)}, so its connection was not checked`);
          place(u, [[q, hit]], false);
          reportNoData(u);
        }
        pending = pending.filter((u) => !rescued.some((x) => x.u === u));
      }

      // What is left connects to nothing placed. Units that join each other form one cluster.
      const near = new Set(pending.filter((u) => u.members.some((q) =>
        q.conns?.some((a) => conns.query(around(a.pos, OFF_GRID_REACH)).some((b) => nearby(a, b))))));
      for (const u of pending) {
        const c = contactOf(u);
        place(u, c ? [...connLinks(u), [c.q, c.hit]] : connLinks(u), false);
      }
      const groups = new Map<Placed, Unit[]>();
      for (const u of pending) {
        const r = find(u.members[0]!);
        groups.set(r, [...(groups.get(r) ?? []), u]);
      }
      for (const [rep, group] of groups) {
        const parts = group.flatMap((u) => u.members.map((q) => q.p));
        const firstMember = group[0]!.members.find((q) => q.conns) ?? group[0]!.members.find((q) => q.geom) ?? group[0]!.members[0]!;
        const labels = new Set(group.map((u) => step.label(u.i)));
        const label = labels.size === 1 ? [...labels][0]! : '';
        const offGrid = group.some((u) => near.has(u));
        const count = parts.length === 1 ? '1 part' : `${parts.length} parts`;
        const listed = parts.slice(0, CLUSTER_LIST).map(named).join(', ')
          + (parts.length > CLUSTER_LIST ? `, and ${parts.length - CLUSTER_LIST} more` : '');
        const head = `Step ${step.number}: ${count} ${label}${parts.length === 1 ? 'does' : 'do'} not connect to ${whole}`
          + `${offGrid ? ' (off the stud grid by less than one stud)' : ''}: ${listed}`;
        const finding = report(offGrid ? 'off-grid' : 'floating', section, step.number, firstMember.p, '');
        clusters.push({ finding, head, parts, rep, joined: null });
      }
    }
    for (const c of clusters) {
      const subject = c.parts.length === 1 ? 'it' : 'this group';
      c.finding.message = c.joined
        ? `${c.head}; ${subject} first joins ${whole} in ${c.joined.name} via ${named(c.joined.via)}.`
        : `${c.head}; ${subject} never joins the finished ${whole.replace(/^the /, '')}.`;
    }
  };

  for (const section of model.sections) {
    const steps = section.steps.map((step): StepUnits => {
      const units: Placement[][] = step.loose.map((p) => [p]);
      const labels: string[] = step.loose.map(() => '');
      const free: boolean[] = step.loose.map((p) => p.accepted);
      step.callouts.forEach((c) => c.instances.forEach((inst, k) => {
        units.push(inst); labels.push(`(in callout ${c.file}) `); free.push(c.accepted[k]!);
      }));
      let offset = step.loose.length + step.callouts.reduce((n, c) => n + c.instances.flat().length, 0);
      for (const ins of step.inserts) {
        const n = ins.parts.length;
        for (let k = 0; k < ins.quantity; k++) {
          units.push(step.added.slice(offset, offset + n));
          labels.push(`(in sub-assembly ${ins.sectionId}) `);
          free.push(ins.accepted);
          offset += n;
        }
      }
      return { number: step.number, name: `step ${step.number}`, units, loose: step.loose.length, free, label: (u: number) => labels[u]! };
    });
    // Accepted parts are collected from loose parts and callout instances only, so each
    // build instruction counts once (inserts repeat a section already collected on its own).
    const collectable = new Set(section.steps.flatMap((s) => [...s.loose, ...s.callouts.flatMap((c) => c.instances.flat())]));
    const isMain = section === model.sections[model.sections.length - 1];
    checkSteps(section.id, steps, collectable, isMain ? 'the model' : `sub-assembly ${section.id}`);

    // Callout mini-steps, in the submodel's local frame, once per submodel file.
    for (const step of section.steps) {
      for (const c of step.callouts) {
        if (checkedCallouts.has(c.file)) continue;
        checkedCallouts.add(c.file);
        checkSteps(section.id, c.miniSteps.map((parts, k) => ({
          number: step.number, name: `mini-step ${k + 1} of callout ${c.file}`, units: parts.map((p) => [p]), loose: parts.length,
          free: parts.map((p) => p.accepted), label: () => `(in callout ${c.file}) `,
        })), new Set(), `callout ${c.file}`);
      }
    }
  }
  return { findings, accepted: [...accepted], blocked: findings.some((f) => f.blocking) };
}
