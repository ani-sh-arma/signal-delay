import {
  DT,
  HULL_SPECS,
  type Asteroid,
  type Projectile,
  type Ship,
  type Vec2,
  type WorldState,
} from './types';
import {
  clamp,
  computeLeadPosition,
  dist,
  normalize,
} from './math';
import { checkLineOfSightOcclusion } from './telemetry';
import {
  computeAsteroidAvoidance,
  emitEvent,
  stepShipKinematics,
  type SteeringInput,
} from './physics';

const LOCAL_SENSOR_RANGE = 680;

function pickLocalTarget(ship: Ship, world: WorldState): Ship | null {
  const spec = HULL_SPECS[ship.hull];
  if (ship.doctrine.engage === 'hold_fire') return null;

  const searchRange = Math.max(spec.weaponRange + 140, LOCAL_SENSOR_RANGE);
  let best: Ship | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < world.ships.length; i++) {
    const cand = world.ships[i];
    if (!cand.alive || cand.team === ship.team) continue;

    // Respect target stealth (hold_fire lowers thermal signature by 70%)
    const effectiveRange = searchRange * (0.45 + 0.55 * cand.thermalSignature);
    const d = dist(ship.x, ship.y, cand.x, cand.y);
    if (d > effectiveRange) continue;

    // Local line-of-sight blocked by asteroids prevents firing straight into rocks
    const occ = checkLineOfSightOcclusion(
      ship.x,
      ship.y,
      cand.x,
      cand.y,
      world.asteroids,
      [], // ships see optically through ion storms at short range
    );
    if (occ.occluded && occ.blockedBy === 'asteroid') continue;

    let score = -d;
    if (ship.doctrine.engage === 'focus_heavy') {
      const weight =
        cand.hull === 'command'
          ? 700
          : cand.hull === 'frigate'
            ? 450
            : cand.hull === 'corvette'
              ? 300
              : cand.hull === 'spoofer'
                ? 220
                : 100;
      score = weight - d * 0.5;
    }

    // Slight preference if squad has an explicit intercept target
    if (ship.order?.kind === 'intercept' && ship.order.targetEntityId === cand.id) {
      score += 420;
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best;
}

function findNearestCoverPoint(ship: Ship, threat: Ship, asteroids: ReadonlyArray<Asteroid>): Vec2 | null {
  let bestPos: Vec2 | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    const dToAst = dist(ship.x, ship.y, ast.x, ast.y);
    if (dToAst > 420) continue;
    // Cover point is on the far side of the asteroid opposite the threat
    const dir = normalize(ast.x - threat.x, ast.y - threat.y);
    const coverX = ast.x + dir.x * (ast.radius + ship.radius + 26);
    const coverY = ast.y + dir.y * (ast.radius + ship.radius + 26);
    const dToCover = dist(ship.x, ship.y, coverX, coverY);
    if (dToCover < bestDist) {
      bestDist = dToCover;
      bestPos = { x: coverX, y: coverY };
    }
  }

  return bestPos;
}

function countLocalForces(ship: Ship, world: WorldState): { allies: number; enemies: number } {
  let allies = 0;
  let enemies = 0;
  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive || s.hull === 'command') continue;
    if (dist(ship.x, ship.y, s.x, s.y) <= 360) {
      if (s.team === ship.team) allies++;
      else enemies++;
    }
  }
  return { allies: Math.max(1, allies), enemies };
}

function fireWeapon(ship: Ship, targetPos: Vec2, targetId: string | null, world: WorldState): void {
  const spec = HULL_SPECS[ship.hull];
  if (!spec.projectileKind) return;

  const dir = normalize(targetPos.x - ship.x, targetPos.y - ship.y);
  const muzzleDist = ship.radius + 7;
  const mx = ship.x + dir.x * muzzleDist;
  const my = ship.y + dir.y * muzzleDist;

  // Projectiles inherit partial ship velocity (25%) for authentic Newtonian feel
  const vx = dir.x * spec.projectileSpeed + ship.vx * 0.25;
  const vy = dir.y * spec.projectileSpeed + ship.vy * 0.25;
  const angle = Math.atan2(vy, vx);

  const proj: Projectile = {
    id: `proj_${world.nextEntityNum++}`,
    team: ship.team,
    kind: spec.projectileKind,
    x: mx,
    y: my,
    vx,
    vy,
    angle,
    damage: spec.weaponDamage,
    radius: spec.projectileKind === 'rail' ? 4.5 : spec.projectileKind === 'missile' ? 4 : 3,
    ttl: (spec.weaponRange * 1.25) / Math.max(spec.projectileSpeed, 1),
    maxTtl: (spec.weaponRange * 1.25) / Math.max(spec.projectileSpeed, 1),
    targetId: spec.projectileKind === 'missile' ? targetId : null,
    sourceShipId: ship.id,
    alive: true,
  };

  world.projectiles.push(proj);
  ship.weaponCooldown = spec.weaponCooldown;

  const evKind =
    spec.projectileKind === 'rail'
      ? 'rail_fire'
      : spec.projectileKind === 'missile'
        ? 'missile_fire'
        : 'plasma_fire';
  emitEvent(world, {
    kind: evKind,
    team: ship.team,
    x: mx,
    y: my,
    angle,
    entityId: ship.id,
    magnitude: spec.projectileKind === 'rail' ? 1.0 : 0.4,
  });
}

/**
 * Triggers a Spoofer Drone's electronic warfare broadcast: 3 phantom frigates that fly out
 * in convincing flank vectors for 10 seconds to fool enemy delayed telemetry.
 */
export function triggerSpooferBroadcast(ship: Ship, world: WorldState): boolean {
  const spec = HULL_SPECS[ship.hull];
  if (!spec.hasSpoofer || ship.abilityCooldown > 0) return false;

  ship.abilityCooldown = spec.spooferCooldown;
  const offsets = [-0.55, 0, 0.55];
  const baseAngle = ship.angle;

  for (let i = 0; i < offsets.length; i++) {
    const ang = baseAngle + offsets[i];
    const lateral = (i - 1) * 42;
    const perpX = -Math.sin(baseAngle) * lateral;
    const perpY = Math.cos(baseAngle) * lateral;
    world.ghosts.push({
      id: `ghost_${world.nextEntityNum++}`,
      team: ship.team,
      sourceShipId: ship.id,
      hull: 'frigate',
      x: ship.x + perpX + Math.cos(ang) * 28,
      y: ship.y + perpY + Math.sin(ang) * 28,
      vx: Math.cos(ang) * 58,
      vy: Math.sin(ang) * 58,
      angle: ang,
      ttl: 10.0,
      maxTtl: 10.0,
      alive: true,
    });
  }

  if (ship.team === 'player') {
    world.stats.spoofersActivatedPlayer++;
  }
  emitEvent(world, {
    kind: 'spoofer_activated',
    team: ship.team,
    x: ship.x,
    y: ship.y,
    entityId: ship.id,
  });
  return true;
}

/**
 * Executes zero-lag local autonomous ship AI (Doctrines + active orders + weapons) for one tick.
 */
export function stepShipDoctrine(ship: Ship, world: WorldState): void {
  if (!ship.alive) return;
  const spec = HULL_SPECS[ship.hull];

  // Cooldowns & shield regen
  ship.weaponCooldown = Math.max(0, ship.weaponCooldown - DT);
  ship.abilityCooldown = Math.max(0, ship.abilityCooldown - DT);
  if (ship.shieldRegenDelay > 0) {
    ship.shieldRegenDelay = Math.max(0, ship.shieldRegenDelay - DT);
  } else if (ship.shield < ship.maxShield) {
    ship.shield = Math.min(ship.maxShield, ship.shield + spec.shieldRegen * DT);
  }

  // Thermal signature: Hold Fire stealth doctrine reduces thermal signature by 70%!
  const stealthMult = ship.doctrine.engage === 'hold_fire' ? 0.3 : 1.0;
  const speedRatio = spec.maxSpeed > 0 ? Math.hypot(ship.vx, ship.vy) / spec.maxSpeed : 0;
  ship.thermalSignature = clamp(spec.thermalBase * stealthMult * (0.75 + 0.35 * speedRatio), 0.1, 1.0);

  // Pick local target using ship's own zero-lag sensors
  const target = pickLocalTarget(ship, world);
  ship.targetId = target ? target.id : null;

  // Point-defense flak cone tracks nearest incoming threat or target
  if (spec.hasFlakCone) {
    if (target) {
      ship.flakConeAngle = Math.atan2(target.y - ship.y, target.x - ship.x);
    } else {
      ship.flakConeAngle = ship.angle;
    }
  }

  // Determine steering intent
  let desiredVx = 0;
  let desiredVy = 0;
  let desiredAngle = ship.angle;
  let thrustScale = 0.0;
  let overrideByContingency = false;

  // 1) CONTINGENCY DOCTRINE (Zero-lag local safety triggers)
  if (spec.maxSpeed > 0) {
    if (ship.doctrine.contingency === 'return_on_loss' && ship.signalLostSec > 5.0) {
      const toRelay = normalize(ship.lastKnownRelayPos.x - ship.x, ship.lastKnownRelayPos.y - ship.y);
      desiredVx = toRelay.x * spec.maxSpeed * 0.9;
      desiredVy = toRelay.y * spec.maxSpeed * 0.9;
      desiredAngle = Math.atan2(toRelay.y, toRelay.x);
      thrustScale = 1.0;
      overrideByContingency = true;
    } else if (ship.doctrine.contingency === 'decoy_burnout' && target) {
      const counts = countLocalForces(ship, world);
      if (counts.enemies >= counts.allies * 2) {
        if (!ship.decoyUsed) {
          ship.decoyUsed = true;
          // Drop an emergency mini-decoy flare ghost
          world.ghosts.push({
            id: `ghost_${world.nextEntityNum++}`,
            team: ship.team,
            sourceShipId: ship.id,
            hull: ship.hull === 'command' ? 'frigate' : ship.hull,
            x: ship.x,
            y: ship.y,
            vx: -ship.vx * 0.5,
            vy: -ship.vy * 0.5,
            angle: ship.angle,
            ttl: 6.0,
            maxTtl: 6.0,
            alive: true,
          });
        }
        const away = normalize(ship.x - target.x, ship.y - target.y);
        desiredVx = away.x * spec.maxSpeed;
        desiredVy = away.y * spec.maxSpeed;
        desiredAngle = Math.atan2(away.y, away.x);
        thrustScale = 1.0;
        overrideByContingency = true;
      }
    }
  }

  // 2) EXPLICIT ORDER MOVEMENT (Move / Waypoints / Intercept / Attack Corridor)
  let executingMoveOrder = false;
  if (!overrideByContingency && spec.maxSpeed > 0 && ship.order) {
    if (ship.order.kind === 'move' || ship.order.kind === 'deploy_buoy' || ship.order.kind === 'activate_spoofer') {
      const wp = ship.order.waypoints[0] ?? ship.order.targetPos;
      if (wp) {
        const tx = wp.x + ship.formationOffset.x;
        const ty = wp.y + ship.formationOffset.y;
        const d = dist(ship.x, ship.y, tx, ty);
        if (d > 18) {
          const dir = normalize(tx - ship.x, ty - ship.y);
          const arrivalFactor = clamp(d / 75, 0.25, 1.0);
          desiredVx = dir.x * spec.maxSpeed * arrivalFactor;
          desiredVy = dir.y * spec.maxSpeed * arrivalFactor;
          desiredAngle = Math.atan2(dir.y, dir.x);
          thrustScale = 1.0;
          executingMoveOrder = true;
        } else {
          // Arrived at waypoint
          if (ship.order.waypoints.length > 1) {
            ship.order.waypoints.shift();
            ship.order.targetPos = ship.order.waypoints[0];
          } else {
            ship.order.targetPos = undefined;
            ship.order.waypoints = [];
          }
        }
      }
    } else if (ship.order.kind === 'intercept' && ship.order.targetPos) {
      const aimTarget = target ?? { x: ship.order.targetPos.x, y: ship.order.targetPos.y };
      const d = dist(ship.x, ship.y, aimTarget.x, aimTarget.y);
      if (d > spec.optimalRange * 0.9) {
        const dir = normalize(aimTarget.x - ship.x, aimTarget.y - ship.y);
        desiredVx = dir.x * spec.maxSpeed;
        desiredVy = dir.y * spec.maxSpeed;
        desiredAngle = Math.atan2(dir.y, dir.x);
        thrustScale = 1.0;
        executingMoveOrder = true;
      }
    } else if (ship.order.kind === 'attack_corridor' && ship.order.targetPos) {
      // Face the corridor and fire down the fixed vector (especially lethal for Rail-Corvettes!)
      const dir = normalize(ship.order.targetPos.x - ship.x, ship.order.targetPos.y - ship.y);
      desiredAngle = Math.atan2(dir.y, dir.x);
      desiredVx = 0;
      desiredVy = 0;
      thrustScale = 0.2;
      if (ship.weaponCooldown <= 0 && spec.projectileKind) {
        fireWeapon(ship, ship.order.targetPos, null, world);
      }
    }
  }

  // 3) EVASION DOCTRINE (When engaged and not overridden by a hard move order)
  if (!overrideByContingency && !executingMoveOrder && target && spec.maxSpeed > 0) {
    const dToTarget = dist(ship.x, ship.y, target.x, target.y);
    const shieldRatio = ship.maxShield > 0 ? ship.shield / ship.maxShield : 1;

    if (ship.doctrine.evasion === 'kite_low_shield' && shieldRatio < 0.4) {
      const away = normalize(ship.x - target.x, ship.y - target.y);
      desiredVx = away.x * spec.maxSpeed * 0.95;
      desiredVy = away.y * spec.maxSpeed * 0.95;
      desiredAngle = Math.atan2(target.y - ship.y, target.x - ship.x);
      thrustScale = 1.0;
    } else if (ship.doctrine.evasion === 'dive_cover' && (shieldRatio < 0.65 || ship.hp < ship.maxHp * 0.8)) {
      const cover = findNearestCoverPoint(ship, target, world.asteroids);
      if (cover) {
        const dCov = dist(ship.x, ship.y, cover.x, cover.y);
        if (dCov > 18) {
          const dir = normalize(cover.x - ship.x, cover.y - ship.y);
          desiredVx = dir.x * spec.maxSpeed;
          desiredVy = dir.y * spec.maxSpeed;
          desiredAngle = Math.atan2(dir.y, dir.x);
          thrustScale = 1.0;
        }
      }
    } else if (ship.doctrine.evasion === 'orbit_optimal') {
      // Orbit at optimal weapon range
      const toTgt = normalize(target.x - ship.x, target.y - ship.y);
      const orbitSign = (ship.id.charCodeAt(ship.id.length - 1) & 1) === 0 ? 1 : -1;
      const tangX = -toTgt.y * orbitSign;
      const tangY = toTgt.x * orbitSign;
      const radialError = clamp((dToTarget - spec.optimalRange) / 140, -1, 1);
      const vxDir = normalize(tangX * 0.8 + toTgt.x * radialError, tangY * 0.8 + toTgt.y * radialError);
      desiredVx = vxDir.x * spec.maxSpeed * 0.82;
      desiredVy = vxDir.y * spec.maxSpeed * 0.82;
      desiredAngle = Math.atan2(target.y - ship.y, target.x - ship.x);
      thrustScale = 0.88;
    }
  }

  // Asteroid avoidance bias
  if (spec.maxSpeed > 0) {
    const avoid = computeAsteroidAvoidance(ship, world.asteroids);
    desiredVx += avoid.x;
    desiredVy += avoid.y;
    if (Math.hypot(avoid.x, avoid.y) > 8) {
      thrustScale = Math.max(thrustScale, 0.9);
    }
  }

  const steering: SteeringInput = {
    desiredVx,
    desiredVy,
    desiredAngle,
    thrustScale,
  };
  stepShipKinematics(ship, steering, world);

  // 4) ZERO-LAG LOCAL WEAPON EXECUTION
  if (target && ship.weaponCooldown <= 0 && spec.projectileKind && ship.order?.kind !== 'attack_corridor') {
    const d = dist(ship.x, ship.y, target.x, target.y);
    if (d <= spec.weaponRange) {
      // Ships compute lead solution against locally observed target kinematics
      const lead = computeLeadPosition(
        ship.x,
        ship.y,
        target.x,
        target.y,
        target.vx,
        target.vy,
        spec.projectileSpeed,
      );
      fireWeapon(ship, lead, target.id, world);
    }
  }
}
