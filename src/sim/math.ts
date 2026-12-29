import type { Vec2 } from './types';

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

export function vecDist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function normalize(x: number, y: number): Vec2 {
  const len = Math.hypot(x, y);
  if (len < 1e-8) return { x: 1, y: 0 };
  return { x: x / len, y: y / len };
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function angleDiff(from: number, to: number): number {
  return wrapAngle(to - from);
}

export function moveAngleToward(current: number, target: number, maxDelta: number): number {
  const diff = angleDiff(current, target);
  if (Math.abs(diff) <= maxDelta) return wrapAngle(target);
  return wrapAngle(current + Math.sign(diff) * maxDelta);
}

/**
 * Deterministic Mulberry32 PRNG step.
 * Returns { value in [0, 1), nextState }.
 */
export function nextRand(state: number): { value: number; nextState: number } {
  let t = (state + 0x6d2b79f5) | 0;
  const nextState = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

/**
 * Returns the closest point on segment AB to point P, plus parameter t in [0, 1].
 */
export function closestPointOnSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): { x: number; y: number; t: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq < 1e-9) {
    return { x: ax, y: ay, t: 0 };
  }
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / abLenSq, 0, 1);
  return { x: ax + abx * t, y: ay + aby * t, t };
}

/**
 * Segment-circle intersection test.
 * Returns intersection parameter t in [0, 1] of the entry point if intersecting, else null.
 * Strictly ignores tangent grazing with tiny epsilon so buoys just outside asteroid radii work cleanly.
 */
export function segmentCircleIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  radius: number,
): { t: number; point: Vec2 } | null {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;

  const a = dx * dx + dy * dy;
  if (a < 1e-9) {
    const inside = fx * fx + fy * fy < radius * radius;
    return inside ? { t: 0, point: { x: ax, y: ay } } : null;
  }

  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - radius * radius;
  let disc = b * b - 4 * a * c;
  if (disc <= 1e-6) return null;

  disc = Math.sqrt(disc);
  const t1 = (-b - disc) / (2 * a);
  const t2 = (-b + disc) / (2 * a);

  // Intersects if segment overlaps [t1, t2] within (0, 1)
  if (t2 < 0 || t1 > 1) return null;
  const hitT = clamp(t1, 0, 1);
  return {
    t: hitT,
    point: { x: ax + dx * hitT, y: ay + dy * hitT },
  };
}

/**
 * Compute lead-intercept position for a projectile of speed `projSpeed` fired from (sx, sy)
 * toward a target at (tx, ty) moving at (tvx, tvy).
 */
export function computeLeadPosition(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  tvx: number,
  tvy: number,
  projSpeed: number,
): Vec2 {
  const rx = tx - sx;
  const ry = ty - sy;
  const a = tvx * tvx + tvy * tvy - projSpeed * projSpeed;
  const b = 2 * (rx * tvx + ry * tvy);
  const c = rx * rx + ry * ry;

  let t = 0;
  if (Math.abs(a) < 1e-5) {
    t = b < 0 ? -c / b : 0;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      const t1 = (-b - sqrtD) / (2 * a);
      const t2 = (-b + sqrtD) / (2 * a);
      const candidates = [t1, t2].filter((v) => v > 0);
      t = candidates.length > 0 ? Math.min(...candidates) : 0;
    } else {
      t = Math.hypot(rx, ry) / Math.max(projSpeed, 1);
    }
  }
  t = clamp(t, 0, 8);
  return {
    x: tx + tvx * t,
    y: ty + tvy * t,
  };
}

/**
 * Generate a jagged deterministic asteroid polygon in local coordinates.
 */
export function generateAsteroidPolygon(radius: number, seed: number): Vec2[] {
  const count = 11 + (Math.abs(seed) % 5);
  const verts: Vec2[] = [];
  let s = seed | 0;
  for (let i = 0; i < count; i++) {
    const r = nextRand(s);
    s = r.nextState;
    const angle = (i / count) * Math.PI * 2;
    const rad = radius * (0.82 + r.value * 0.24);
    verts.push({
      x: Math.cos(angle) * rad,
      y: Math.sin(angle) * rad,
    });
  }
  return verts;
}
