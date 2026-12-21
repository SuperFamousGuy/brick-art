import type { DatabaseSync } from 'node:sqlite';
import { slideSpan } from '../ldraw/snaps.ts';
import type { Bounds, ConnectionType, Grid, Vec3 } from '../types.ts';

export interface PartGeom {
  /** Part-local LDU. */
  bounds: Bounds;
  /** [layer][z][x]; layer 0 = top (min y); cell = 20 x 8 x 20 LDU, anchored at bounds.min. */
  grid: Grid | null;
  /**
   * Null when the part has no connection data. `span` is set on a centred sliding cylinder (axle,
   * bar, pin): half its length in LDU, so a partner may sit that far along the axis.
   */
  connections: { type: ConnectionType; position: Vec3; direction: Vec3; span?: number }[] | null;
  /** Axes of the part's locking hinge knuckles, part-local. Absent when it has none. */
  knuckles?: { position: Vec3; direction: Vec3 }[];
  /** True for a part with hinge fingers, which may be the other half of a knuckle. */
  hinged?: boolean;
}

/**
 * The round knuckle two locking hinge parts form together: radius and half length, in LDU. On a
 * hinge plate it stands about half a plate above the plate, so it needs room in the parts around it.
 */
export const KNUCKLE = { radius: 6, half: 8 };

export interface GeometrySource {
  /** Null when the part is unknown or has no geometry. */
  get(ldrawFile: string): PartGeom | null;
  compatible(a: ConnectionType, b: ConnectionType): boolean;
}

type Row = Record<string, any>;

/** Knuckle axes: the hinge points of a locking hinge part whose knuckle lies inside the part's own bounds. */
function knuckleAxes(p: Row, conns: Row[]): { position: Vec3; direction: Vec3 }[] {
  if (!/\blocking\b/i.test(String(p.name ?? ''))) return [];
  const seen = new Set<string>();
  const out: { position: Vec3; direction: Vec3 }[] = [];
  for (const c of conns) {
    if (c.type !== 'hinge_m' && c.type !== 'hinge_f') continue;
    const at: Vec3 = [c.x, c.y, c.z];
    const dir: Vec3 = [c.dx, c.dy, c.dz];
    const fits = at.every((v, k) => Math.abs(dir[k]!) > 0.99
      || (v - KNUCKLE.radius >= [p.min_x, p.min_y, p.min_z][k] - 1 && v + KNUCKLE.radius <= [p.max_x, p.max_y, p.max_z][k] + 1));
    if (!fits || seen.has(at.join())) continue;
    seen.add(at.join());
    out.push({ position: at, direction: dir });
  }
  return out;
}

export function dbGeometry(db: DatabaseSync): GeometrySource {
  const byFile = db.prepare('SELECT * FROM parts WHERE lower(ldraw_file) = ?');
  const byNum = db.prepare('SELECT * FROM parts WHERE part_num = ?');
  const conns = db.prepare('SELECT type, x, y, z, dx, dy, dz, raw FROM connections WHERE part_num = ? ORDER BY id');
  const compat = new Set(
    (db.prepare('SELECT a, b FROM connection_compat').all() as Row[]).map((r) => `${r.a}|${r.b}`),
  );
  const cache = new Map<string, PartGeom | null>();

  function load(key: string): PartGeom | null {
    const p = ((byFile.get(key) ?? byNum.get(key.replace(/\.dat$/, ''))) as Row | undefined);
    if (!p || p.min_x == null || p.max_x == null) return null;
    const points = p.has_connections === 1 ? (conns.all(p.part_num) as Row[]) : null;
    const knuckles = points ? knuckleAxes(p, points) : [];
    return {
      bounds: { min: [p.min_x, p.min_y, p.min_z], max: [p.max_x, p.max_y, p.max_z] },
      grid: p.grid == null ? null : (JSON.parse(p.grid) as Grid),
      connections:
        points
          ? points.map((r) => {
              const span = typeof r.raw === 'string' ? slideSpan(r.raw) : 0;
              return {
                type: r.type as ConnectionType,
                position: [r.x, r.y, r.z] as Vec3,
                direction: [r.dx, r.dy, r.dz] as Vec3,
                ...(span > 0 ? { span } : {}),
              };
            })
          : null,
      ...(knuckles.length > 0 ? { knuckles } : {}),
      ...(/hinge|locking|finger/i.test(String(p.name ?? '')) || points?.some((c) => c.type === 'hinge_m' || c.type === 'hinge_f') ? { hinged: true } : {}),
    };
  }

  return {
    get(ldrawFile) {
      const key = ldrawFile.toLowerCase();
      if (!cache.has(key)) cache.set(key, load(key));
      return cache.get(key)!;
    },
    compatible: (a, b) => compat.has(`${a}|${b}`),
  };
}
