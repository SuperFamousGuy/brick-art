import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GeometrySource, PartGeom } from '../../src/instructions/geometry.ts';
import type { Placement, Section, Step, StepModel } from '../../src/instructions/steps.ts';
import { strengthFindings, weakJoints } from '../../src/instructions/strength.ts';
import type { Vec3 } from '../../src/types.ts';

/** A w x 2 brick, 3 plates tall, with its origin at the top of its left end. */
const brick = (w: number, sockets = true): PartGeom => {
  const cols = Array.from({ length: w }, (_, i) => 10 + 20 * i).flatMap((x) => [-10, 10].map((z) => [x, z] as const));
  return {
    bounds: { min: [0, 0, -20], max: [20 * w, 24, 20] },
    grid: Array.from({ length: 3 }, () => Array.from({ length: 2 }, () => new Array<number>(w).fill(1))),
    connections: cols.flatMap(([x, z]) => [
      { type: 'stud' as const, position: [x, 0, z] as Vec3, direction: [0, -1, 0] as Vec3 },
      ...(sockets ? [{ type: 'stud_receptor' as const, position: [x, 24, z] as Vec3, direction: [0, 1, 0] as Vec3 }] : []),
    ]),
  };
};
const PARTS: Record<string, PartGeom> = {
  'b2.dat': brick(2), 'b4.dat': brick(4), 'b8.dat': brick(8), 'nosocket.dat': brick(2, false), 'nodata.dat': { ...brick(2), connections: null },
};
const geom: GeometrySource = {
  get: (f) => PARTS[f] ?? null,
  compatible: (a, b) => (a === 'stud' && b === 'stud_receptor') || (a === 'stud_receptor' && b === 'stud'),
};
let line = 0;
const at = (part: string, x: number, layer: number): Placement =>
  ({ part, color: 4, pos: [x, -24 * layer, 0], rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], source: { file: 'm.ldr', line: ++line }, accepted: false });
/** `n` layers of one 4-wide brick, all with the same seams. */
const tower = (x: number, n = 10) => Array.from({ length: n }, (_, i) => at('b4.dat', x, i));

test('two stacks joined by one part on top are a weak joint', () => {
  const cap = at('b2.dat', 60, 10);   // 2 studs on each tower
  const [j, ...more] = weakJoints([...tower(0), ...tower(80), cap], [], geom);
  assert.equal(more.length, 0);
  assert.equal(j!.studs, 2);
  assert.equal(j!.hub, cap);
  assert.ok(j!.group.length >= 10);
  assert.equal(j!.total, 21);
});

test('layers that cross the seam make it strong', () => {
  const wall = Array.from({ length: 10 }, (_, i) => (i % 2 ? [at('b8.dat', 0, i)] : [at('b4.dat', 0, i), at('b4.dat', 80, i)])).flat();
  assert.deepEqual(weakJoints(wall, [], geom), []);
});

test('small trim on a few studs is not reported', () => {
  assert.deepEqual(weakJoints([...tower(0), at('b2.dat', 60, 10), at('b2.dat', 80, 11), at('b2.dat', 80, 12), at('b2.dat', 80, 13)], [], geom), []);
});

test('a joint the data cannot measure is not reported', () => {
  for (const part of ['nodata.dat', 'nosocket.dat']) {
    assert.deepEqual(weakJoints([...tower(0), ...tower(80), at(part, 60, 10)], [], geom), [], part);
  }
});

test('a joint with sockets recorded for only some of its studs is not reported', () => {
  // The part has a socket for one of the two studs it covers on each tower; the others are inside it all the same.
  const whole = brick(2);
  const partial: PartGeom = { ...whole, connections: whole.connections!.filter((c) => c.type === 'stud' || c.position[2] < 0) };
  const source: GeometrySource = { ...geom, get: (p) => (p === 'partial.dat' ? partial : geom.get(p)) };
  assert.deepEqual(weakJoints([...tower(0), ...tower(80), at('partial.dat', 60, 10)], [], source), []);
});

test('a section with a very large number of connection points is measured', () => {
  const points = Array.from({ length: 200_000 }, (_, i) => ({ type: 'stud' as const, position: [i * 20, 0, 0] as Vec3, direction: [0, -1, 0] as Vec3 }));
  const source: GeometrySource = { ...geom, get: (p) => (p === 'huge.dat' ? { ...brick(2), connections: points } : geom.get(p)) };
  assert.deepEqual(weakJoints([at('huge.dat', 0, 0)], [], source), []);
});

test('a weak joint in a ring is found, though every single brick comes off more easily', () => {
  // 16 bricks, each on 2 studs of the next: any half of the ring is held by 4 studs in all.
  const ring = [[0, 0], [60, 1], [120, 0], [180, 1], [240, 2], [180, 3], [240, 4], [180, 5], [120, 6], [60, 5], [0, 6], [-60, 5], [-120, 4], [-60, 3], [-120, 2], [-60, 1]]
    .map(([x, layer]) => at('b4.dat', x!, layer!));
  const [j, ...more] = weakJoints(ring, [], geom);
  assert.equal(more.length, 0);
  assert.equal(j!.studs, 4);
  assert.ok(j!.group.length >= 7 && j!.group.length <= 8, `${j!.group.length} bricks`);
});

test('without one shared part, a joint is placed at the part that carries the most studs in all', () => {
  // `most` stands on two bricks by 4 studs each; the largest single connection, 6 studs, is elsewhere.
  const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? [-120, 40, 200] : [-40, 120]).map((x) => at('b8.dat', x, from + i))).flat();
  const most = at('b4.dat', 0, 9);
  const [j] = weakJoints([
    ...rows(0, 8), at('b4.dat', -40, 8), at('b4.dat', 40, 8), at('b4.dat', 160, 8),
    most, at('b4.dat', 140, 9), ...rows(10, 8),
  ], [], geom);
  assert.equal(j!.studs, 14);
  assert.equal(j!.hub, null);
  assert.equal(j!.at, most);
});

test('stacks that nothing joins are left to the connection check', () => {
  assert.deepEqual(weakJoints([...tower(0), ...tower(200)], [], geom), []);
});

const step = (number: number, loose: Placement[], insert: Placement[] = []): Step => ({
  number, text: null, loose, callouts: [], added: [...loose, ...insert], view: { yaw: 0, pitch: 30 }, rotated: false,
  inserts: insert.length ? [{ sectionId: 'sub', quantity: 1, parts: insert, attach: [0, 0, 0], accepted: false }] : [],
});
const model = (...sections: [string, Step[]][]): StepModel => ({
  title: 'm', stem: 'm', parts: [], totalParts: 0,
  sections: sections.map(([id, steps]): Section => ({ id, title: id, file: `${id}.ldr`, quantity: 1, steps })),
});

test('a finding warns without blocking, and names the section, the joint and the step that completes it', () => {
  const cap = at('b2.dat', 60, 10);
  const [f, ...more] = strengthFindings(model(['hull', [step(1, tower(0)), step(2, tower(80)), step(3, [cap])]], ['main', []]), geom);
  assert.equal(more.length, 0);
  assert.deepEqual([f!.kind, f!.blocking, f!.section, f!.step], ['weak-joint', false, 'hull', 3]);
  assert.match(f!.message, /of the 21 parts in sub-assembly hull are held to the rest by only 2 studs, all on b2\.dat/);
});

test('an inserted sub-assembly counts as one piece: its own joints are checked in its own section', () => {
  const sub = [...tower(0), ...tower(80), at('b2.dat', 60, 10)];
  assert.deepEqual(strengthFindings(model(['main', [step(1, [], sub)]]), geom), []);
});

test('a joint built over several steps is reported at the step that adds its last part', () => {
  const [low, high] = [at('b2.dat', 60, 10), at('b2.dat', 60, -1)];
  const [f] = strengthFindings(model(['main', [step(1, tower(0)), step(2, tower(80)), step(3, [low]), step(4, [at('b2.dat', 200, 0)]), step(5, [high])]]), geom);
  assert.match(f!.message, /by only 4 studs/);
  assert.equal(f!.step, 5);
});
