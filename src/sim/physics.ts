import {
  DT,
  HULL_SPECS,
  type Asteroid,
  type Projectile,
  type RelayBuoy,
  type Ship,
  type SimEvent,
  type WorldState,
} from './types';
import { angleDiff, clamp, dist, distSq, moveAngleToward, normalize } from './math';

const CELL_SIZE = 160;

export class SpatialHash<T extends { x: number; y: number; radius: number }> {
  private cells = new Map<number, T[]>();

  clear(): void {
    this.cells.clear();
  }

  private key(cx: number, cy: number): number {
    return ((cx + 512) << 12) | (cy + 512);
  }

  insert(item: T): void {
    const minX = Math.floor((item.x - item.radius) / CELL_SIZE);
    const maxX = Math.floor((item.x + item.radius) / CELL_SIZE);
    const minY = Math.floor((item.y - item.radius) / CELL_SIZE);
    const maxY = Math.floor((item.y + item.radius) / CELL_SIZE);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const k = this.key(cx, cy);
        let bucket = this.cells.get(k);
        if (!bucket) {
          bucket = [];
          this.cells.set(k, bucket);
        }
        bucket.push(item);
      }
    }
  }

  query(x: number, y: number, radius: number): T[] {
    const minX = Math.floor((x - radius) / CELL_SIZE);
    const maxX = Math.floor((x + radius) / CELL_SIZE);
    const minY = Math.floor((y - radius) / CELL_SIZE);
    const maxY = Math.floor((y + radius) / CELL_SIZE);
    const seen = new Set<T>();
    const out: T[] = [];
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const bucket = this.cells.get(this.key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (!seen.has(item)) {
            seen.add(item);
            out.push(item);
          }
        }
      }
    }
    return out;
  }
}

export interface SteeringInput {
  desiredVx: number;
  desiredVy: number;
  desiredAngle: number;
  thrustScale: number; // 0..1
}

export function emitEvent(
  world: WorldState,
  event: Omit<SimEvent, 'id' | 'tick'>,
): void {
  world.recentEvents.push({
    ...event,
    id: world.nextEventId++,
    tick: world.tick,
  });
}

/**
 * Applies damped 2D Newtonian space flight for a single ship given its steering intent.
 */
export function stepShipKinematics(
  ship: Ship,
  steering: SteeringInput,
  world: WorldState,
): void {
  const spec = HULL_SPECS[ship.hull];

  // Stationary Command Relays only slowly rotate
  if (spec.maxSpeed <= 0) {
    ship.angle = moveAngleToward(ship.angle, steering.desiredAngle, spec.turnRate * DT);
    ship.vx *= 0.85;
    ship.vy *= 0.85;
    return;
  }

  // Smooth rotational turn toward desired heading
  const prevAngle = ship.angle;
  ship.angle = moveAngleToward(ship.angle, steering.desiredAngle, spec.turnRate * DT);
  ship.angularVel = angleDiff(prevAngle, ship.angle) / DT;

  // Desired acceleration vector with gentle Newtonian drift
  const dvx = steering.desiredVx - ship.vx;
  const dvy = steering.desiredVy - ship.vy;
  const dLen = Math.hypot(dvx, dvy);

  if (dLen > 0.5 && steering.thrustScale > 0) {
    const maxAccel = (spec.thrust / spec.mass) * clamp(steering.thrustScale, 0, 1);
    const accel = Math.min(dLen * 3.0, maxAccel);
    ship.vx += (dvx / dLen) * accel * DT;
    ship.vy += (dvy / dLen) * accel * DT;
  }

  // Gentle inertial dampening when near zero desired velocity
  const damping = Math.exp(-spec.linearDamping * 0.45 * DT);
  ship.vx *= damping;
  ship.vy *= damping;

  // Gentle gravity-well pull on ships (smaller than projectile bending so ships stay responsive)
  for (let i = 0; i < world.gravityWells.length; i++) {
    const gw = world.gravityWells[i];
    const dx = gw.x - ship.x;
    const dy = gw.y - ship.y;
    const d2 = dx * dx + dy * dy;
    const d = Math.sqrt(d2);
    if (d < gw.radius && d > 28) {
      const pull = (gw.strength * 0.12) / Math.max(d2, 2200);
      ship.vx += (dx / d) * pull * DT;
      ship.vy += (dy / d) * pull * DT;
    }
  }

  // Soft clamp to maxSpeed
  const spd = Math.hypot(ship.vx, ship.vy);
  if (spd > spec.maxSpeed) {
    const ratio = spec.maxSpeed / spd;
    ship.vx *= ratio;
    ship.vy *= ratio;
  }

  ship.x += ship.vx * DT;
  ship.y += ship.vy * DT;

  // Soft arena wall pushback
  const pad = ship.radius + 26;
  if (ship.x < pad) {
    ship.x = pad;
    if (ship.vx < 0) ship.vx *= -0.35;
  } else if (ship.x > world.width - pad) {
    ship.x = world.width - pad;
    if (ship.vx > 0) ship.vx *= -0.35;
  }
  if (ship.y < pad) {
    ship.y = pad;
    if (ship.vy < 0) ship.vy *= -0.35;
  } else if (ship.y > world.height - pad) {
    ship.y = world.height - pad;
    if (ship.vy > 0) ship.vy *= -0.35;
  }
}

/**
 * Resolves ship-asteroid and ship-ship soft separation collisions using a spatial hash.
 */
export function resolveShipCollisions(
  world: WorldState,
  shipHash: SpatialHash<Ship>,
): void {
  const asteroids = world.asteroids;

  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive) continue;

    // Asteroid collisions
    for (let j = 0; j < asteroids.length; j++) {
      const ast = asteroids[j];
      const minDist = s.radius + ast.radius + 2;
      const dx = s.x - ast.x;
      const dy = s.y - ast.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minDist * minDist) {
        const d = Math.max(Math.sqrt(d2), 0.001);
        const nx = dx / d;
        const ny = dy / d;
        const push = minDist - d;
        s.x += nx * push;
        s.y += ny * push;
        const vn = s.vx * nx + s.vy * ny;
        if (vn < 0) {
          s.vx -= nx * vn * 1.25;
          s.vy -= ny * vn * 1.25;
        }
      }
    }

    // Ship-to-ship separation
    const neighbors = shipHash.query(s.x, s.y, s.radius + 32);
    for (let j = 0; j < neighbors.length; j++) {
      const o = neighbors[j];
      if (o === s || !o.alive) continue;
      const minDist = s.radius + o.radius + 3;
      const dx = s.x - o.x;
      const dy = s.y - o.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < minDist * minDist) {
        const d = Math.max(Math.sqrt(d2), 0.001);
        const nx = dx / d;
        const ny = dy / d;
        const overlap = (minDist - d) * 0.5;
        if (HULL_SPECS[s.hull].maxSpeed > 0) {
          s.x += nx * overlap;
          s.y += ny * overlap;
          s.vx += nx * overlap * 1.5;
          s.vy += ny * overlap * 1.5;
        }
      }
    }
  }
}

/**
 * Applies damage to a ship (shields first, then hull), tracks match stats, and emits hit/explosion events.
 */
export function applyDamageToShip(
  world: WorldState,
  target: Ship,
  damage: number,
  attackerTeam: Ship['team'],
  hitX: number,
  hitY: number,
): void {
  if (!target.alive) return;

  let remaining = damage;
  target.shieldRegenDelay = 4.2;

  if (target.shield > 0) {
    const absorbed = Math.min(target.shield, remaining);
    target.shield -= absorbed;
    remaining -= absorbed;
  }

  if (remaining > 0) {
    target.hp = Math.max(0, target.hp - remaining);
  }

  if (attackerTeam === 'player') {
    world.stats.damageDealtPlayer += damage;
  } else {
    world.stats.damageTakenPlayer += damage;
  }

  emitEvent(world, {
    kind: 'hit',
    team: target.team,
    x: hitX,
    y: hitY,
    magnitude: damage >= 45 ? 1.0 : 0.45,
    entityId: target.id,
  });

  if (target.hp <= 0) {
    target.alive = false;
    if (target.team === 'player') {
      world.stats.shipsLostPlayer++;
    } else {
      world.stats.shipsDestroyedEnemy++;
    }
    emitEvent(world, {
      kind: 'explosion',
      team: target.team,
      x: target.x,
      y: target.y,
      magnitude: target.hull === 'command' ? 2.2 : target.hull === 'frigate' ? 1.3 : 0.85,
      entityId: target.id,
      label: HULL_SPECS[target.hull].label,
    });
  }
}

export function applyDamageToBuoy(world: WorldState, buoy: RelayBuoy, damage: number): void {
  if (!buoy.alive) return;
  buoy.hp -= damage;
  if (buoy.hp <= 0) {
    buoy.alive = false;
    buoy.active = false;
    emitEvent(world, {
      kind: 'explosion',
      team: buoy.team,
      x: buoy.x,
      y: buoy.y,
      magnitude: 0.55,
      entityId: buoy.id,
      label: 'Relay Buoy',
    });
  }
}

/**
 * Steps all projectiles: ballistic flight, proportional-navigation missiles, gravity well bending,
 * Aegis directional flak interception, asteroid collisions, and ship/buoy hits.
 */
export function stepProjectiles(
  world: WorldState,
  shipHash: SpatialHash<Ship>,
  shipById: Map<string, Ship>,
): void {
  const asteroids = world.asteroids;
  const gravityWells = world.gravityWells;

  // Step directional flak point-defense cones on Aegis Frigates & Command Relays
  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive) continue;
    const spec = HULL_SPECS[s.hull];
    if (!spec.hasFlakCone) continue;

    s.flakCooldown = Math.max(0, s.flakCooldown - DT);
    if (s.flakCooldown > 0) continue;

    // Look for incoming enemy missiles (and partially mitigate plasma) inside flak cone
    for (let j = 0; j < world.projectiles.length; j++) {
      const p = world.projectiles[j];
      if (!p.alive || p.team === s.team) continue;
      if (p.kind !== 'missile' && p.kind !== 'plasma') continue;
      const d = dist(s.x, s.y, p.x, p.y);
      if (d > spec.flakRange) continue;

      const angToProj = Math.atan2(p.y - s.y, p.x - s.x);
      if (Math.abs(angleDiff(s.flakConeAngle, angToProj)) <= spec.flakArc) {
        if (p.kind === 'missile') {
          p.alive = false;
          s.flakCooldown = 0.28;
          emitEvent(world, {
            kind: 'flak_intercept',
            team: s.team,
            x: p.x,
            y: p.y,
            entityId: s.id,
          });
          break;
        }
      }
    }
  }

  for (let i = 0; i < world.projectiles.length; i++) {
    const p: Projectile = world.projectiles[i];
    if (!p.alive) continue;

    p.ttl -= DT;
    if (p.ttl <= 0) {
      p.alive = false;
      continue;
    }

    // Proportional navigation guidance for missiles (locally smart, can be tricked by asteroids/decoys)
    if (p.kind === 'missile' && p.targetId) {
      const tgt = shipById.get(p.targetId);
      if (tgt && tgt.alive) {
        const rx = tgt.x - p.x;
        const ry = tgt.y - p.y;
        const d = Math.hypot(rx, ry);
        const speed = Math.hypot(p.vx, p.vy) || 125;
        if (d > 4) {
          const leadT = clamp(d / speed, 0, 1.5);
          const aimX = tgt.x + tgt.vx * leadT * 0.7 - p.x;
          const aimY = tgt.y + tgt.vy * leadT * 0.7 - p.y;
          const desiredAng = Math.atan2(aimY, aimX);
          const curAng = Math.atan2(p.vy, p.vx);
          const newAng = moveAngleToward(curAng, desiredAng, 2.9 * DT);
          const newSpd = Math.min(speed + 24 * DT, 165);
          p.vx = Math.cos(newAng) * newSpd;
          p.vy = Math.sin(newAng) * newSpd;
          p.angle = newAng;
        }
      }
    }

    // Gravity wells bend projectile arcs while radio signals remain straight!
    for (let g = 0; g < gravityWells.length; g++) {
      const gw = gravityWells[g];
      const dx = gw.x - p.x;
      const dy = gw.y - p.y;
      const d2 = dx * dx + dy * dy;
      const d = Math.sqrt(d2);
      if (d < gw.radius && d > 18) {
        const accel = gw.strength / Math.max(d2, 1400);
        p.vx += (dx / d) * accel * DT;
        p.vy += (dy / d) * accel * DT;
        p.angle = Math.atan2(p.vy, p.vx);
      }
    }

    p.x += p.vx * DT;
    p.y += p.vy * DT;

    // Out of bounds
    if (p.x < -80 || p.x > world.width + 80 || p.y < -80 || p.y > world.height + 80) {
      p.alive = false;
      continue;
    }

    // Asteroid impact
    let hitAst = false;
    for (let a = 0; a < asteroids.length; a++) {
      const ast: Asteroid = asteroids[a];
      const rSum = ast.radius + p.radius;
      if (distSq(p.x, p.y, ast.x, ast.y) <= rSum * rSum) {
        p.alive = false;
        hitAst = true;
        emitEvent(world, {
          kind: 'hit',
          team: p.team,
          x: p.x,
          y: p.y,
          magnitude: p.kind === 'rail' ? 0.6 : 0.25,
        });
        break;
      }
    }
    if (hitAst) continue;

    // Ship impact (broadphase via spatial hash)
    const candidates = shipHash.query(p.x, p.y, p.radius + 34);
    let hitShip = false;
    for (let c = 0; c < candidates.length; c++) {
      const s = candidates[c];
      if (!s.alive || s.team === p.team) continue;
      const rSum = s.radius + p.radius;
      if (distSq(p.x, p.y, s.x, s.y) <= rSum * rSum) {
        let finalDamage = p.damage;
        // Aegis Frigate absorbs 38% of railgun kinetic energy within its front flak/shield arc
        if (s.hull === 'frigate' && p.kind === 'rail') {
          const incomingFrom = Math.atan2(p.y - s.y, p.x - s.x);
          if (Math.abs(angleDiff(s.flakConeAngle, incomingFrom)) <= HULL_SPECS.frigate.flakArc) {
            finalDamage *= 0.62;
          }
        }
        applyDamageToShip(world, s, finalDamage, p.team, p.x, p.y);
        p.alive = false;
        hitShip = true;
        break;
      }
    }
    if (hitShip) continue;

    // Enemy Relay Buoy impact
    for (let b = 0; b < world.buoys.length; b++) {
      const buoy = world.buoys[b];
      if (!buoy.alive || buoy.team === p.team) continue;
      const rSum = buoy.radius + p.radius;
      if (distSq(p.x, p.y, buoy.x, buoy.y) <= rSum * rSum) {
        applyDamageToBuoy(world, buoy, p.damage);
        p.alive = false;
        break;
      }
    }
  }

  // Compact dead projectiles
  let write = 0;
  for (let i = 0; i < world.projectiles.length; i++) {
    if (world.projectiles[i].alive) {
      world.projectiles[write++] = world.projectiles[i];
    }
  }
  world.projectiles.length = write;
}

/**
 * Computes a smooth obstacle-avoidance steering bias away from nearby asteroids.
 */
export function computeAsteroidAvoidance(
  ship: Ship,
  asteroids: ReadonlyArray<Asteroid>,
): { x: number; y: number } {
  let ax = 0;
  let ay = 0;
  const spec = HULL_SPECS[ship.hull];
  const lookAhead = ship.radius + 46;
  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    const safeDist = ast.radius + lookAhead;
    const dx = ship.x - ast.x;
    const dy = ship.y - ast.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < safeDist * safeDist && d2 > 0.01) {
      const d = Math.sqrt(d2);
      const strength = ((safeDist - d) / safeDist) * spec.maxSpeed * 1.45;
      const n = normalize(dx, dy);
      ax += n.x * strength;
      ay += n.y * strength;
    }
  }
  return { x: ax, y: ay };
}
