import {
  HISTORY_FRAMES,
  HULL_SPECS,
  LOCAL_BUBBLE_RADIUS,
  MAX_TELEMETRY_AGE_SEC,
  RADIO_SHADOW_MEMORY_SEC,
  SIGNAL_SPEED,
  TICK_RATE,
  type Asteroid,
  type BuoySnapshot,
  type IonStorm,
  type PerceivedPacket,
  type PerceivedProjectile,
  type PerceivedShip,
  type PerceivedWorld,
  type RelayBuoy,
  type RelayPathResult,
  type Ship,
  type ShipSnapshot,
  type Team,
  type Vec2,
  type WorldSnapshot,
  type WorldState,
} from './types';
import { clamp, dist, segmentCircleIntersection } from './math';

export interface OcclusionCheckResult {
  occluded: boolean;
  blockedBy?: 'asteroid' | 'ion_storm';
  blockPoint?: Vec2;
  t: number;
}

/**
 * Checks whether direct line-of-sight between point A and point B is occluded
 * by any ferrous asteroid or active ion storm.
 */
export function checkLineOfSightOcclusion(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  asteroids: ReadonlyArray<Asteroid>,
  ionStorms: ReadonlyArray<IonStorm>,
): OcclusionCheckResult {
  let closestT = Infinity;
  let blockedBy: 'asteroid' | 'ion_storm' | undefined;
  let blockPoint: Vec2 | undefined;

  for (let i = 0; i < asteroids.length; i++) {
    const ast = asteroids[i];
    if (!ast.ferrous) continue;
    // Slight inset (0.96) avoids numerical false occlusion for ships grazing surface
    const hit = segmentCircleIntersection(ax, ay, bx, by, ast.x, ast.y, ast.radius * 0.96);
    if (hit && hit.t < closestT) {
      closestT = hit.t;
      blockedBy = 'asteroid';
      blockPoint = hit.point;
    }
  }

  for (let i = 0; i < ionStorms.length; i++) {
    const storm = ionStorms[i];
    if (storm.intensity <= 0.35) continue;
    const hit = segmentCircleIntersection(ax, ay, bx, by, storm.x, storm.y, storm.radius);
    if (hit && hit.t < closestT) {
      closestT = hit.t;
      blockedBy = 'ion_storm';
      blockPoint = hit.point;
    }
  }

  if (blockedBy && blockPoint) {
    return {
      occluded: true,
      blockedBy,
      blockPoint,
      t: closestT,
    };
  }
  return { occluded: false, t: 1 };
}

/**
 * Returns the position of the team's living Command Relay / Command Core, or null if destroyed.
 */
export function getCommandRelayPos(ships: ReadonlyArray<Ship>, team: Team): Vec2 | null {
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s.alive && s.team === team && s.hull === 'command') {
      return { x: s.x, y: s.y };
    }
  }
  return null;
}

/**
 * Computes the shortest unobstructed multi-hop radio path from `origin` (Command Relay)
 * through active friendly `RelayBuoy`s to `target` using Dijkstra's algorithm.
 */
export function computeRelayPath(
  origin: Vec2 | null,
  target: Vec2,
  buoys: ReadonlyArray<Pick<RelayBuoy, 'x' | 'y' | 'team' | 'alive' | 'active'>>,
  team: Team,
  asteroids: ReadonlyArray<Asteroid>,
  ionStorms: ReadonlyArray<IonStorm>,
): RelayPathResult {
  if (!origin) {
    return {
      reachable: false,
      hops: [],
      totalDistance: Infinity,
      delaySeconds: Infinity,
      hopCount: 0,
      blockedBy: 'no_relay',
    };
  }

  // Fast path: check direct LOS first; even if direct LOS exists, note that triangle inequality
  // guarantees direct Euclidean path is strictly shortest among all multi-hop paths!
  const directCheck = checkLineOfSightOcclusion(
    origin.x,
    origin.y,
    target.x,
    target.y,
    asteroids,
    ionStorms,
  );

  if (!directCheck.occluded) {
    const d = dist(origin.x, origin.y, target.x, target.y);
    return {
      reachable: true,
      hops: [{ x: origin.x, y: origin.y }, { x: target.x, y: target.y }],
      totalDistance: d,
      delaySeconds: d / SIGNAL_SPEED,
      hopCount: 1,
    };
  }

  // Collect active friendly relays
  const nodes: Vec2[] = [{ x: origin.x, y: origin.y }];
  for (let i = 0; i < buoys.length; i++) {
    const b = buoys[i];
    if (b.alive && b.active && b.team === team) {
      nodes.push({ x: b.x, y: b.y });
    }
  }
  const targetIdx = nodes.length;
  nodes.push({ x: target.x, y: target.y });

  const n = nodes.length;
  if (n <= 2) {
    return {
      reachable: false,
      hops: [origin, directCheck.blockPoint ?? target],
      totalDistance: Infinity,
      delaySeconds: Infinity,
      hopCount: 0,
      blockedBy: directCheck.blockedBy,
      blockPoint: directCheck.blockPoint,
    };
  }

  // Dijkstra over small relay graph (typically 2..14 nodes)
  const distArr = new Float64Array(n).fill(Infinity);
  const prevArr = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  distArr[0] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && distArr[i] < bestD) {
        bestD = distArr[i];
        u = i;
      }
    }
    if (u === -1 || u === targetIdx) break;
    visited[u] = 1;

    const nu = nodes[u];
    for (let v = 1; v < n; v++) {
      if (visited[v] || v === u) continue;
      const nv = nodes[v];
      const edgeLen = dist(nu.x, nu.y, nv.x, nv.y);
      const cand = distArr[u] + edgeLen;
      if (cand >= distArr[v]) continue;

      const occ = checkLineOfSightOcclusion(nu.x, nu.y, nv.x, nv.y, asteroids, ionStorms);
      if (!occ.occluded) {
        distArr[v] = cand;
        prevArr[v] = u;
      }
    }
  }

  if (!Number.isFinite(distArr[targetIdx])) {
    return {
      reachable: false,
      hops: [origin, directCheck.blockPoint ?? target],
      totalDistance: Infinity,
      delaySeconds: Infinity,
      hopCount: 0,
      blockedBy: directCheck.blockedBy,
      blockPoint: directCheck.blockPoint,
    };
  }

  // Reconstruct hop chain
  const hops: Vec2[] = [];
  let cur = targetIdx;
  while (cur !== -1) {
    hops.push(nodes[cur]);
    cur = prevArr[cur];
  }
  hops.reverse();

  const totalDistance = distArr[targetIdx];
  return {
    reachable: true,
    hops,
    totalDistance,
    delaySeconds: totalDistance / SIGNAL_SPEED,
    hopCount: hops.length - 1,
  };
}

/**
 * Computes effective telemetry lag for a path distance, honoring the 180u Local Bubble
 * near-instant telemetry exception (<0.8s; scaled smoothly within 180u, exact d/c outside).
 */
export function computeTelemetryDelaySec(totalDistance: number, hopCount: number): number {
  if (!Number.isFinite(totalDistance)) return Infinity;
  if (hopCount === 1 && totalDistance <= LOCAL_BUBBLE_RADIUS) {
    // Near-instant local bubble (< 0.25s)
    return (totalDistance / SIGNAL_SPEED) * 0.25;
  }
  return clamp(totalDistance / SIGNAL_SPEED, 0, MAX_TELEMETRY_AGE_SEC);
}

/**
 * Records a compact WorldSnapshot into the 900-frame Ground Truth ring buffer.
 */
export function pushWorldSnapshot(world: WorldState, snapshot: WorldSnapshot): void {
  world.historyRing[world.historyHead] = snapshot;
  world.historyHead = (world.historyHead + 1) % HISTORY_FRAMES;
  if (world.historyCount < HISTORY_FRAMES) {
    world.historyCount++;
  }
}

/**
 * Looks up the Ground Truth WorldSnapshot from `delaySec` seconds in the past.
 * Clamps cleanly to the oldest available snapshot in the ring buffer.
 */
export function getHistoricalSnapshot(world: WorldState, delaySec: number): WorldSnapshot | null {
  if (world.historyCount === 0) return null;
  const ticksBack = Math.round(clamp(delaySec, 0, MAX_TELEMETRY_AGE_SEC) * TICK_RATE);
  const clampedBack = clamp(ticksBack, 0, world.historyCount - 1);
  // Most recent frame is at (historyHead - 1)
  const idx =
    (((world.historyHead - 1 - clampedBack) % HISTORY_FRAMES) + HISTORY_FRAMES) % HISTORY_FRAMES;
  return world.historyRing[idx] ?? null;
}

/**
 * Creates a compact immutable snapshot of the current ground-truth world state.
 */
export function captureWorldSnapshot(world: WorldState): WorldSnapshot {
  const ships: ShipSnapshot[] = [];
  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive) continue;
    ships.push({
      id: s.id,
      squadId: s.squadId,
      team: s.team,
      hull: s.hull,
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      angle: s.angle,
      hp: s.hp,
      maxHp: s.maxHp,
      shield: s.shield,
      maxShield: s.maxShield,
      alive: s.alive,
      thermalSignature: s.thermalSignature,
      flakConeAngle: s.flakConeAngle,
      inRadioShadow: s.inRadioShadow,
      buoysRemaining: s.buoysRemaining,
      orderTargetX: s.order?.targetPos ? s.order.targetPos.x : null,
      orderTargetY: s.order?.targetPos ? s.order.targetPos.y : null,
    });
  }

  const projectiles = [];
  for (let i = 0; i < world.projectiles.length; i++) {
    const p = world.projectiles[i];
    if (!p.alive) continue;
    projectiles.push({
      id: p.id,
      team: p.team,
      kind: p.kind,
      x: p.x,
      y: p.y,
      vx: p.vx,
      vy: p.vy,
      angle: p.angle,
    });
  }

  const buoys: BuoySnapshot[] = [];
  for (let i = 0; i < world.buoys.length; i++) {
    const b = world.buoys[i];
    if (!b.alive) continue;
    buoys.push({
      id: b.id,
      team: b.team,
      x: b.x,
      y: b.y,
      hp: b.hp,
      maxHp: b.maxHp,
      alive: b.alive,
      active: b.active,
    });
  }

  const ghosts = [];
  for (let i = 0; i < world.ghosts.length; i++) {
    const g = world.ghosts[i];
    if (!g.alive) continue;
    ghosts.push({
      id: g.id,
      team: g.team,
      hull: g.hull,
      x: g.x,
      y: g.y,
      vx: g.vx,
      vy: g.vy,
      angle: g.angle,
      ttl: g.ttl,
    });
  }

  const packets = [];
  for (let i = 0; i < world.packets.length; i++) {
    const pk = world.packets[i];
    const origin = pk.hops[pk.currentHop] ?? pk.hops[0] ?? { x: 0, y: 0 };
    const target = pk.hops[pk.hops.length - 1] ?? origin;
    packets.push({
      id: pk.id,
      team: pk.team,
      squadId: pk.squadId,
      originX: origin.x,
      originY: origin.y,
      targetX: target.x,
      targetY: target.y,
      wavefrontRadius: pk.wavefrontRadius,
      delivered: pk.delivered,
      blocked: pk.blocked,
      hops: pk.hops.map((h) => ({ x: h.x, y: h.y })),
      currentHop: pk.currentHop,
    });
  }

  return {
    tick: world.tick,
    time: world.time,
    ships,
    projectiles,
    buoys,
    ghosts,
    packets,
    controlPoints: world.controlPoints.map((cp) => ({
      id: cp.id,
      owner: cp.owner,
      captureProgress: cp.captureProgress,
    })),
    ionStorms: world.ionStorms.map((st) => ({
      id: st.id,
      x: st.x,
      y: st.y,
      radius: st.radius,
      intensity: st.intensity,
    })),
  };
}

function buildUncertainty(
  hull: ShipSnapshot['hull'],
  vx: number,
  vy: number,
  angle: number,
  signalAgeSec: number,
  stale: boolean,
): { radius: number; coneAngle: number; coneSpread: number; coneLength: number } {
  const spec = HULL_SPECS[hull];
  const speed = Math.hypot(vx, vy);
  const maxSpd = Math.max(spec.maxSpeed, 15);
  const age = Math.max(0, signalAgeSec);
  const staleBoost = stale ? 1.45 : 1.0;

  // Cone points along velocity if moving, else hull heading
  const coneAngle = speed > 6 ? Math.atan2(vy, vx) : angle;
  const coneLength = clamp((speed * 0.85 + maxSpd * 0.25) * age * staleBoost, 12, 520);
  const radius = clamp(spec.radius + maxSpd * 0.36 * age * staleBoost, spec.radius, 340);
  // Wider cone when slow/stationary or stale, tighter directional wedge when cruising fast
  const speedRatio = clamp(speed / maxSpd, 0, 1);
  const coneSpread = clamp(0.28 + (1 - speedRatio) * 0.55 + age * 0.035, 0.25, Math.PI * 0.85);

  return { radius, coneAngle, coneSpread, coneLength };
}

/**
 * Samples the light-delayed world as perceived by `observer` ('player' or 'enemy').
 * Uses the Ground Truth ring buffer, multi-hop relay paths, radio shadow occlusion,
 * thermal stealth reductions, and spoofer phantom injection.
 */
export function samplePerceivedWorld(
  world: WorldState,
  observer: Team,
  options?: { showGroundTruth?: boolean; updateMemory?: boolean },
): PerceivedWorld {
  const showTruth = options?.showGroundTruth ?? false;
  const updateMemory = options?.updateMemory ?? true;
  const relayPos = getCommandRelayPos(world.ships, observer);
  const lastKnownMap = observer === 'player' ? world.lastKnownPlayer : world.lastKnownEnemy;

  const perceivedShips: PerceivedShip[] = [];
  const perceivedProjectiles: PerceivedProjectile[] = [];
  const perceivedPackets: PerceivedPacket[] = [];
  const perceivedBuoys: BuoySnapshot[] = [];

  if (showTruth || world.historyCount === 0) {
    // Ground-truth zero-delay view (used for replay Truth toggle or tick 0)
    for (const s of world.ships) {
      if (!s.alive) continue;
      perceivedShips.push({
        id: s.id,
        squadId: s.squadId,
        team: s.team,
        hull: s.hull,
        x: s.x,
        y: s.y,
        vx: s.vx,
        vy: s.vy,
        angle: s.angle,
        hp: s.hp,
        maxHp: s.maxHp,
        shield: s.shield,
        maxShield: s.maxShield,
        signalAgeSec: 0,
        inRadioShadow: s.inRadioShadow,
        stale: false,
        uncertaintyRadius: 0,
        coneAngle: s.angle,
        coneSpread: 0,
        coneLength: 0,
        isGhost: false,
        thermalSignature: s.thermalSignature,
        flakConeAngle: s.flakConeAngle,
        buoysRemaining: s.buoysRemaining,
        hopCount: 1,
        orderTarget: s.order?.targetPos ? { ...s.order.targetPos } : null,
      });
    }
    for (const g of world.ghosts) {
      if (!g.alive) continue;
      perceivedShips.push({
        id: g.id,
        squadId: g.sourceShipId,
        team: g.team,
        hull: g.hull,
        x: g.x,
        y: g.y,
        vx: g.vx,
        vy: g.vy,
        angle: g.angle,
        hp: HULL_SPECS[g.hull].maxHp,
        maxHp: HULL_SPECS[g.hull].maxHp,
        shield: HULL_SPECS[g.hull].maxShield,
        maxShield: HULL_SPECS[g.hull].maxShield,
        signalAgeSec: 0,
        inRadioShadow: false,
        stale: false,
        uncertaintyRadius: 0,
        coneAngle: g.angle,
        coneSpread: 0,
        coneLength: 0,
        isGhost: true,
        thermalSignature: 0.9,
        flakConeAngle: g.angle,
        buoysRemaining: 0,
        hopCount: 1,
        orderTarget: null,
      });
    }
    for (const p of world.projectiles) {
      if (!p.alive) continue;
      perceivedProjectiles.push({
        id: p.id,
        team: p.team,
        kind: p.kind,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        angle: p.angle,
        signalAgeSec: 0,
      });
    }
    for (const b of world.buoys) {
      if (!b.alive) continue;
      perceivedBuoys.push({
        id: b.id,
        team: b.team,
        x: b.x,
        y: b.y,
        hp: b.hp,
        maxHp: b.maxHp,
        alive: b.alive,
        active: b.active,
      });
    }
    for (const pk of world.packets) {
      const origin = pk.hops[pk.currentHop] ?? pk.hops[0] ?? { x: 0, y: 0 };
      const target = pk.hops[pk.hops.length - 1] ?? origin;
      perceivedPackets.push({
        id: pk.id,
        team: pk.team,
        squadId: pk.squadId,
        originX: origin.x,
        originY: origin.y,
        targetX: target.x,
        targetY: target.y,
        wavefrontRadius: pk.wavefrontRadius,
        hops: pk.hops.map((h) => ({ ...h })),
        currentHop: pk.currentHop,
        signalAgeSec: 0,
        blocked: pk.blocked,
        delivered: pk.delivered,
      });
    }
    return {
      observer,
      tick: world.tick,
      time: world.time,
      relayPos,
      ships: perceivedShips,
      projectiles: perceivedProjectiles,
      buoys: perceivedBuoys,
      packets: perceivedPackets,
      lastKnownContacts: lastKnownMap,
    };
  }

  // Helper to resolve a single entity's delayed position via fixed-point iteration (2 steps converges tightly!)
  const seenShipIds = new Set<string>();

  for (let i = 0; i < world.ships.length; i++) {
    const liveShip = world.ships[i];
    // Friendly Command Relay itself has 0 delay
    if (liveShip.team === observer && liveShip.hull === 'command') {
      if (!liveShip.alive) continue;
      seenShipIds.add(liveShip.id);
      perceivedShips.push({
        id: liveShip.id,
        squadId: liveShip.squadId,
        team: liveShip.team,
        hull: liveShip.hull,
        x: liveShip.x,
        y: liveShip.y,
        vx: liveShip.vx,
        vy: liveShip.vy,
        angle: liveShip.angle,
        hp: liveShip.hp,
        maxHp: liveShip.maxHp,
        shield: liveShip.shield,
        maxShield: liveShip.maxShield,
        signalAgeSec: 0,
        inRadioShadow: false,
        stale: false,
        uncertaintyRadius: 0,
        coneAngle: liveShip.angle,
        coneSpread: 0,
        coneLength: 0,
        isGhost: false,
        thermalSignature: liveShip.thermalSignature,
        flakConeAngle: liveShip.flakConeAngle,
        buoysRemaining: liveShip.buoysRemaining,
        hopCount: 1,
        orderTarget: null,
      });
      continue;
    }

    // Compute relay path to current approximate position, then refine once using historical snapshot
    let path = computeRelayPath(
      relayPos,
      { x: liveShip.x, y: liveShip.y },
      world.buoys,
      observer,
      world.asteroids,
      world.ionStorms,
    );

    if (path.reachable) {
      let delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
      let snap = getHistoricalSnapshot(world, delaySec);
      let histShip = snap?.ships.find((s) => s.id === liveShip.id);

      // Second iteration: check path & delay from the historical emission point
      if (histShip) {
        const refinedPath = computeRelayPath(
          relayPos,
          { x: histShip.x, y: histShip.y },
          world.buoys,
          observer,
          world.asteroids,
          world.ionStorms,
        );
        if (refinedPath.reachable) {
          path = refinedPath;
          delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
          snap = getHistoricalSnapshot(world, delaySec);
          histShip = snap?.ships.find((s) => s.id === liveShip.id);
        }
      }

      if (histShip && histShip.alive) {
        // Stealth (Hold Fire) reduces thermal signature by 70%: enemies beyond 950u + very low thermal fade out
        const isEnemy = histShip.team !== observer;
        const detectRange = isEnemy
          ? 700 + histShip.thermalSignature * 2600
          : Infinity;
        if (path.totalDistance <= detectRange) {
          const unc = buildUncertainty(
            histShip.hull,
            histShip.vx,
            histShip.vy,
            histShip.angle,
            delaySec,
            false,
          );
          const perceived: PerceivedShip = {
            id: histShip.id,
            squadId: histShip.squadId,
            team: histShip.team,
            hull: histShip.hull,
            x: histShip.x,
            y: histShip.y,
            vx: histShip.vx,
            vy: histShip.vy,
            angle: histShip.angle,
            hp: histShip.hp,
            maxHp: histShip.maxHp,
            shield: histShip.shield,
            maxShield: histShip.maxShield,
            signalAgeSec: delaySec,
            inRadioShadow: false,
            stale: false,
            uncertaintyRadius: isEnemy ? unc.radius : unc.radius * 0.45,
            coneAngle: unc.coneAngle,
            coneSpread: unc.coneSpread,
            coneLength: isEnemy ? unc.coneLength : unc.coneLength * 0.35,
            isGhost: false,
            thermalSignature: histShip.thermalSignature,
            flakConeAngle: histShip.flakConeAngle,
            buoysRemaining: histShip.buoysRemaining,
            hopCount: path.hopCount,
            orderTarget:
              histShip.orderTargetX !== null && histShip.orderTargetY !== null
                ? { x: histShip.orderTargetX, y: histShip.orderTargetY }
                : null,
          };
          perceivedShips.push(perceived);
          seenShipIds.add(histShip.id);
          if (updateMemory) {
            lastKnownMap.set(histShip.id, { ...perceived });
          }
          continue;
        }
      }
    }

    // If occluded (Radio Shadow) or stealthed out, show decaying last-known contact if recent
    const prev = lastKnownMap.get(liveShip.id);
    if (prev && liveShip.alive) {
      const aged = prev.signalAgeSec + (updateMemory ? 1 / TICK_RATE : 0);
      if (aged < RADIO_SHADOW_MEMORY_SEC) {
        const unc = buildUncertainty(prev.hull, prev.vx, prev.vy, prev.angle, aged, true);
        const staleContact: PerceivedShip = {
          ...prev,
          signalAgeSec: aged,
          inRadioShadow: true,
          stale: true,
          uncertaintyRadius: unc.radius,
          coneAngle: unc.coneAngle,
          coneSpread: unc.coneSpread,
          coneLength: unc.coneLength,
        };
        if (updateMemory) {
          lastKnownMap.set(liveShip.id, staleContact);
        }
        perceivedShips.push(staleContact);
        seenShipIds.add(liveShip.id);
      } else if (updateMemory) {
        lastKnownMap.delete(liveShip.id);
      }
    }
  }

  // Clean up dead/expired last-known contacts that weren't seen
  if (updateMemory) {
    for (const [id, entry] of lastKnownMap.entries()) {
      if (!seenShipIds.has(id)) {
        const stillExists = world.ships.some((s) => s.id === id && s.alive);
        if (!stillExists) {
          // Wait until destruction light would reach observer before clearing
          const aged = entry.signalAgeSec + 1 / TICK_RATE;
          if (aged > 2.5) {
            lastKnownMap.delete(id);
          }
        }
      }
    }
  }

  // Inject Spoofer Ghosts!
  // For the opposing team, spoofer ghosts look like real enemy frigates with light delay!
  // For the owning team, we also return them flagged `isGhost: true` so the player sees their own decoys.
  for (let i = 0; i < world.ghosts.length; i++) {
    const liveGhost = world.ghosts[i];
    if (!liveGhost.alive) continue;
    const path = computeRelayPath(
      relayPos,
      { x: liveGhost.x, y: liveGhost.y },
      world.buoys,
      observer,
      world.asteroids,
      world.ionStorms,
    );
    if (!path.reachable) continue;
    const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
    const snap = getHistoricalSnapshot(world, delaySec);
    const histGhost = snap?.ghosts.find((g) => g.id === liveGhost.id);
    if (!histGhost) continue;

    const unc = buildUncertainty(
      histGhost.hull,
      histGhost.vx,
      histGhost.vy,
      histGhost.angle,
      delaySec,
      false,
    );
    const isOwnDecoy = histGhost.team === observer;
    perceivedShips.push({
      id: histGhost.id,
      squadId: liveGhost.sourceShipId,
      team: histGhost.team,
      hull: histGhost.hull,
      x: histGhost.x,
      y: histGhost.y,
      vx: histGhost.vx,
      vy: histGhost.vy,
      angle: histGhost.angle,
      hp: HULL_SPECS[histGhost.hull].maxHp,
      maxHp: HULL_SPECS[histGhost.hull].maxHp,
      shield: HULL_SPECS[histGhost.hull].maxShield,
      maxShield: HULL_SPECS[histGhost.hull].maxShield,
      signalAgeSec: delaySec,
      inRadioShadow: false,
      stale: false,
      uncertaintyRadius: isOwnDecoy ? 0 : unc.radius,
      coneAngle: unc.coneAngle,
      coneSpread: unc.coneSpread,
      coneLength: isOwnDecoy ? 0 : unc.coneLength,
      isGhost: isOwnDecoy, // Enemy AI & enemy HUD cannot distinguish it from a real frigate!
      thermalSignature: 0.95,
      flakConeAngle: histGhost.angle,
      buoysRemaining: 0,
      hopCount: path.hopCount,
      orderTarget: null,
    });
  }

  // Delayed Projectiles
  for (let i = 0; i < world.projectiles.length; i++) {
    const liveProj = world.projectiles[i];
    if (!liveProj.alive) continue;
    const path = computeRelayPath(
      relayPos,
      { x: liveProj.x, y: liveProj.y },
      world.buoys,
      observer,
      world.asteroids,
      world.ionStorms,
    );
    if (!path.reachable) continue;
    const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
    const snap = getHistoricalSnapshot(world, delaySec);
    const histProj = snap?.projectiles.find((p) => p.id === liveProj.id);
    if (!histProj) continue;
    perceivedProjectiles.push({
      ...histProj,
      signalAgeSec: delaySec,
    });
  }

  // Buoys (friendly buoys always visible; enemy buoys visible with LOS + light delay)
  for (let i = 0; i < world.buoys.length; i++) {
    const b = world.buoys[i];
    if (!b.alive) continue;
    if (b.team === observer) {
      perceivedBuoys.push({
        id: b.id,
        team: b.team,
        x: b.x,
        y: b.y,
        hp: b.hp,
        maxHp: b.maxHp,
        alive: b.alive,
        active: b.active,
      });
    } else {
      const path = computeRelayPath(
        relayPos,
        { x: b.x, y: b.y },
        world.buoys,
        observer,
        world.asteroids,
        world.ionStorms,
      );
      if (!path.reachable) continue;
      const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
      const snap = getHistoricalSnapshot(world, delaySec);
      const histBuoy = snap?.buoys.find((hb) => hb.id === b.id);
      if (histBuoy && histBuoy.alive) {
        perceivedBuoys.push(histBuoy);
      }
    }
  }

  // Command Packets:
  // - Own team's outgoing pulses are rendered live (originated from your own relay!)
  // - Enemy team's command pulses are detected once their light reaches your relay!
  for (let i = 0; i < world.packets.length; i++) {
    const pk = world.packets[i];
    if (pk.team === observer) {
      const origin = pk.hops[pk.currentHop] ?? pk.hops[0] ?? { x: 0, y: 0 };
      const target = pk.hops[pk.hops.length - 1] ?? origin;
      perceivedPackets.push({
        id: pk.id,
        team: pk.team,
        squadId: pk.squadId,
        originX: origin.x,
        originY: origin.y,
        targetX: target.x,
        targetY: target.y,
        wavefrontRadius: pk.wavefrontRadius,
        hops: pk.hops.map((h) => ({ ...h })),
        currentHop: pk.currentHop,
        signalAgeSec: 0,
        blocked: pk.blocked,
        delivered: pk.delivered,
      });
    } else {
      const origin = pk.hops[pk.currentHop] ?? pk.hops[0];
      if (!origin) continue;
      const path = computeRelayPath(
        relayPos,
        origin,
        world.buoys,
        observer,
        world.asteroids,
        world.ionStorms,
      );
      if (!path.reachable) continue;
      const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
      const snap = getHistoricalSnapshot(world, delaySec);
      const histPk = snap?.packets.find((hp) => hp.id === pk.id);
      if (histPk) {
        perceivedPackets.push({
          ...histPk,
          signalAgeSec: delaySec,
        });
      }
    }
  }

  return {
    observer,
    tick: world.tick,
    time: world.time,
    relayPos,
    ships: perceivedShips,
    projectiles: perceivedProjectiles,
    buoys: perceivedBuoys,
    packets: perceivedPackets,
    lastKnownContacts: lastKnownMap,
  };
}

/**
 * Predicts where a ship (given its perceived kinematics) will be `etaSec` seconds in the future,
 * accounting for mild linear damping so the commander gets an accurate future ghost silhouette.
 */
export function predictShipPosition(
  ship: Pick<PerceivedShip, 'x' | 'y' | 'vx' | 'vy' | 'hull' | 'orderTarget'>,
  etaSec: number,
): Vec2 {
  if (etaSec <= 0) return { x: ship.x, y: ship.y };
  const spec = HULL_SPECS[ship.hull];
  if (spec.maxSpeed <= 0) return { x: ship.x, y: ship.y };

  // If the ship has an active move target, approximate cruise toward target
  if (ship.orderTarget) {
    const dx = ship.orderTarget.x - ship.x;
    const dy = ship.orderTarget.y - ship.y;
    const d = Math.hypot(dx, dy);
    if (d > 10) {
      const avgSpeed = Math.max(Math.hypot(ship.vx, ship.vy), spec.maxSpeed * 0.72);
      const travel = Math.min(d, avgSpeed * etaSec);
      return {
        x: ship.x + (dx / d) * travel,
        y: ship.y + (dy / d) * travel,
      };
    }
  }

  // Otherwise integrate damped coasting displacement: x(t) = x0 + v0 * (1 - e^(-k*t)) / k
  const k = Math.max(spec.linearDamping * 0.35, 0.25);
  const factor = (1 - Math.exp(-k * etaSec)) / k;
  return {
    x: ship.x + ship.vx * factor,
    y: ship.y + ship.vy * factor,
  };
}

/**
 * Computes the 2D shadow quadrilateral cast behind a circular ferrous asteroid from a radio emitter.
 */
export function computeAsteroidShadowPolygon(
  emitter: Vec2,
  asteroid: Pick<Asteroid, 'x' | 'y' | 'radius'>,
  castLength = 4200,
): Vec2[] | null {
  const dx = asteroid.x - emitter.x;
  const dy = asteroid.y - emitter.y;
  const d = Math.hypot(dx, dy);
  const r = asteroid.radius * 0.96;
  if (d <= r + 1) return null;

  const baseAngle = Math.atan2(dy, dx);
  const halfAngle = Math.asin(clamp(r / d, 0, 0.999));

  // Tangent points on asteroid perimeter
  const tDist = Math.sqrt(Math.max(1, d * d - r * r));
  const a1 = baseAngle - halfAngle;
  const a2 = baseAngle + halfAngle;

  const p1: Vec2 = {
    x: emitter.x + Math.cos(a1) * tDist,
    y: emitter.y + Math.sin(a1) * tDist,
  };
  const p2: Vec2 = {
    x: emitter.x + Math.cos(a2) * tDist,
    y: emitter.y + Math.sin(a2) * tDist,
  };
  const far2: Vec2 = {
    x: emitter.x + Math.cos(a2) * (tDist + castLength),
    y: emitter.y + Math.sin(a2) * (tDist + castLength),
  };
  const far1: Vec2 = {
    x: emitter.x + Math.cos(a1) * (tDist + castLength),
    y: emitter.y + Math.sin(a1) * (tDist + castLength),
  };

  return [p1, p2, far2, far1];
}
