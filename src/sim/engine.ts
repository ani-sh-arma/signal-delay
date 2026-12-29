import {
  DEFAULT_DOCTRINE,
  DT,
  HISTORY_FRAMES,
  HULL_SPECS,
  REPLAY_SAMPLE_STRIDE,
  SIGNAL_SPEED,
  TICK_RATE,
  type Asteroid,
  type CommandPacket,
  type ControlPoint,
  type DoctrineConfig,
  type GravityWell,
  type IonStorm,
  type OrderPayload,
  type RelayBuoy,
  type SectorConfig,
  type Ship,
  type Squad,
  type Team,
  type Vec2,
  type WorldState,
} from './types';
import { clamp, dist, generateAsteroidPolygon } from './math';
import {
  captureWorldSnapshot,
  checkLineOfSightOcclusion,
  computeRelayPath,
  getCommandRelayPos,
  pushWorldSnapshot,
} from './telemetry';
import {
  emitEvent,
  resolveShipCollisions,
  SpatialHash,
  stepProjectiles,
} from './physics';
import { stepShipDoctrine, triggerSpooferBroadcast } from './doctrine';
import { stepEnemyCommanderAI } from './commanderAI';

const INTERCEPTOR_OFFSETS: Vec2[] = [
  { x: 0, y: 0 },
  { x: -20, y: -22 },
  { x: -20, y: 22 },
];

export function createWorld(sector: SectorConfig): WorldState {
  const world: WorldState = {
    sector,
    tick: 0,
    time: 0,
    width: sector.width,
    height: sector.height,
    rngState: sector.seed | 0,
    nextEntityNum: 1,
    nextEventId: 1,
    ships: [],
    squads: [],
    buoys: [],
    asteroids: [],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [],
    projectiles: [],
    ghosts: [],
    packets: [],
    recentEvents: [],
    historyRing: new Array(HISTORY_FRAMES).fill(null),
    historyHead: 0,
    historyCount: 0,
    lastKnownPlayer: new Map(),
    lastKnownEnemy: new Map(),
    controlHoldPlayerSec: 0,
    controlHoldEnemySec: 0,
    outcome: 'playing',
    outcomeReason: '',
    stats: {
      ordersIssuedPlayer: 0,
      ordersIssuedEnemy: 0,
      avgPlayerDelaySec: 0,
      totalPlayerDelayAcc: 0,
      buoysDeployedPlayer: 0,
      spoofersActivatedPlayer: 0,
      enemyFooledBySpooferCount: 0,
      damageDealtPlayer: 0,
      damageTakenPlayer: 0,
      shipsLostPlayer: 0,
      shipsDestroyedEnemy: 0,
    },
    replayArchive: [],
    aiNextThinkTick: 90,
    aiPhase: 0,
  };

  // Asteroids
  sector.asteroids.forEach((a, idx) => {
    const ast: Asteroid = {
      id: `ast_${idx + 1}`,
      x: a.x,
      y: a.y,
      radius: a.radius,
      ferrous: a.ferrous,
      vertices: generateAsteroidPolygon(a.radius, sector.seed + idx * 7919),
      rotation: ((idx * 1.17) % (Math.PI * 2)),
    };
    world.asteroids.push(ast);
  });

  // Ion storms
  sector.ionStorms.forEach((st, idx) => {
    const storm: IonStorm = {
      id: `ion_${idx + 1}`,
      x: st.x,
      y: st.y,
      radius: st.radius,
      vx: st.vx,
      vy: st.vy,
      minX: st.minX,
      maxX: st.maxX,
      minY: st.minY,
      maxY: st.maxY,
      pulsePhase: idx * 1.7,
      intensity: 0.75,
    };
    world.ionStorms.push(storm);
  });

  // Gravity wells
  sector.gravityWells.forEach((gw, idx) => {
    const well: GravityWell = {
      id: `gw_${idx + 1}`,
      x: gw.x,
      y: gw.y,
      radius: gw.radius,
      strength: gw.strength,
      spinPhase: idx * 0.9,
    };
    world.gravityWells.push(well);
  });

  // Control points
  sector.controlPoints.forEach((cp) => {
    const point: ControlPoint = {
      id: cp.id,
      name: cp.name,
      x: cp.x,
      y: cp.y,
      radius: cp.radius,
      owner: 'neutral',
      captureProgress: 0,
    };
    world.controlPoints.push(point);
  });

  // Initial Relay Buoys
  sector.initialBuoys.forEach((b) => {
    const buoy: RelayBuoy = {
      id: `buoy_${world.nextEntityNum++}`,
      team: b.team,
      x: b.x,
      y: b.y,
      radius: 10,
      hp: 65,
      maxHp: 65,
      alive: true,
      deployProgress: 1,
      active: true,
      relayFlash: 0,
    };
    world.buoys.push(buoy);
  });

  // Spawn fleets & squads
  let playerHotkey = 1;
  const teamRelayPositions: Record<Team, Vec2> = {
    player: { x: 220, y: sector.height / 2 },
    enemy: { x: sector.width - 220, y: sector.height / 2 },
  };
  for (const sp of sector.spawns) {
    if (sp.hull === 'command') {
      teamRelayPositions[sp.team] = { x: sp.x, y: sp.y };
    }
  }

  let squadIdx = 1;
  for (const sp of sector.spawns) {
    const spec = HULL_SPECS[sp.hull];
    const squadId = `sq_${sp.team}_${squadIdx++}`;
    const doctrine: DoctrineConfig = {
      ...DEFAULT_DOCTRINE,
      ...(sp.doctrine ?? {}),
    };
    const defaultAngle = sp.angle ?? (sp.team === 'player' ? 0 : Math.PI);
    const shipIds: string[] = [];

    for (let k = 0; k < spec.squadSize; k++) {
      const localOff = spec.squadSize === 3 ? INTERCEPTOR_OFFSETS[k] : { x: 0, y: 0 };
      const cos = Math.cos(defaultAngle);
      const sin = Math.sin(defaultAngle);
      const ox = localOff.x * cos - localOff.y * sin;
      const oy = localOff.x * sin + localOff.y * cos;
      const shipId = `ship_${world.nextEntityNum++}`;
      shipIds.push(shipId);

      const ship: Ship = {
        id: shipId,
        squadId,
        team: sp.team,
        hull: sp.hull,
        x: clamp(sp.x + ox, 40, sector.width - 40),
        y: clamp(sp.y + oy, 40, sector.height - 40),
        vx: 0,
        vy: 0,
        angle: defaultAngle,
        angularVel: 0,
        radius: spec.radius,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        shield: spec.maxShield,
        maxShield: spec.maxShield,
        shieldRegenDelay: 0,
        alive: true,
        doctrine: { ...doctrine },
        order: null,
        weaponCooldown: 0,
        flakCooldown: 0,
        abilityCooldown: 0,
        buoysRemaining: sp.buoys ?? spec.buoyCapacity,
        lastSignalTick: 0,
        signalLostSec: 0,
        inRadioShadow: false,
        lastKnownRelayPos: { ...teamRelayPositions[sp.team] },
        thermalSignature: spec.thermalBase,
        flakConeAngle: defaultAngle,
        targetId: null,
        decoyUsed: false,
        formationOffset: { x: ox, y: oy },
      };
      world.ships.push(ship);
    }

    const hotkey =
      sp.team === 'player' && sp.hull !== 'command' && playerHotkey <= 9
        ? playerHotkey++
        : 0;

    const squad: Squad = {
      id: squadId,
      name: spec.label,
      callsign: sp.callsign ?? `${spec.shortLabel}-${hotkey || squadIdx}`,
      team: sp.team,
      hull: sp.hull,
      shipIds,
      doctrine,
      hotkey,
      lastOrderSummary: 'Standing by',
    };
    world.squads.push(squad);
  }

  // Record initial tick-0 snapshot so telemetry and replay start clean
  const initialSnap = captureWorldSnapshot(world);
  pushWorldSnapshot(world, initialSnap);
  world.replayArchive.push({ snapshot: initialSnap, events: [] });

  return world;
}

export function getSquadShips(world: WorldState, squadId: string): Ship[] {
  return world.ships.filter((s) => s.alive && s.squadId === squadId);
}

export function getSquadCentroid(world: WorldState, squadId: string): Vec2 | null {
  const ships = getSquadShips(world, squadId);
  if (ships.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ships.length; i++) {
    sx += ships[i].x;
    sy += ships[i].y;
  }
  return { x: sx / ships.length, y: sy / ships.length };
}

/**
 * Issues a light-delayed CommandPacket from the team's Command Relay to `squadId`.
 */
export function issueOrder(
  world: WorldState,
  team: Team,
  squadId: string,
  order: OrderPayload,
  options?: { releaseTick?: number; synchronizedGroupId?: string },
): CommandPacket | null {
  const squad = world.squads.find((sq) => sq.id === squadId && sq.team === team);
  if (!squad || squad.hull === 'command') return null;

  const centroid = getSquadCentroid(world, squadId);
  if (!centroid) return null;

  const relayPos = getCommandRelayPos(world.ships, team);
  if (!relayPos) return null;

  const path = computeRelayPath(
    relayPos,
    centroid,
    world.buoys,
    team,
    world.asteroids,
    world.ionStorms,
  );

  const releaseTick = Math.max(world.tick, options?.releaseTick ?? world.tick);

  if (!path.reachable) {
    const blockPt = path.blockPoint ?? centroid;
    const pkt: CommandPacket = {
      id: `pkt_${world.nextEntityNum++}`,
      team,
      squadId,
      issuedTick: world.tick,
      releaseTick,
      hops: [relayPos, blockPt],
      currentHop: 0,
      wavefrontRadius: 0,
      maxHopRadius: Math.max(8, dist(relayPos.x, relayPos.y, blockPt.x, blockPt.y)),
      deliveredShipIds: [],
      order,
      delivered: false,
      blocked: true,
      blockedPos: blockPt,
      estimatedArrivalTick: releaseTick,
      synchronizedGroupId: options?.synchronizedGroupId,
    };
    world.packets.push(pkt);
    emitEvent(world, {
      kind: 'order_blocked',
      team,
      x: blockPt.x,
      y: blockPt.y,
      entityId: squadId,
      label: path.blockedBy === 'ion_storm' ? 'ION INTERFERENCE' : 'RADIO SHADOW',
    });
    return pkt;
  }

  const firstHopDist = dist(path.hops[0].x, path.hops[0].y, path.hops[1].x, path.hops[1].y);
  const pkt: CommandPacket = {
    id: `pkt_${world.nextEntityNum++}`,
    team,
    squadId,
    issuedTick: world.tick,
    releaseTick,
    hops: path.hops,
    currentHop: 0,
    wavefrontRadius: 0,
    maxHopRadius: firstHopDist,
    deliveredShipIds: [],
    order,
    delivered: false,
    blocked: false,
    estimatedArrivalTick: releaseTick + Math.round(path.delaySeconds * TICK_RATE),
    synchronizedGroupId: options?.synchronizedGroupId,
  };

  world.packets.push(pkt);

  if (team === 'player') {
    world.stats.ordersIssuedPlayer++;
    world.stats.totalPlayerDelayAcc += path.delaySeconds;
    world.stats.avgPlayerDelaySec =
      world.stats.totalPlayerDelayAcc / world.stats.ordersIssuedPlayer;
  } else {
    world.stats.ordersIssuedEnemy++;
  }

  if (releaseTick === world.tick) {
    emitEvent(world, {
      kind: 'order_sent',
      team,
      x: relayPos.x,
      y: relayPos.y,
      magnitude: path.totalDistance,
      entityId: squadId,
    });
  }

  return pkt;
}

/**
 * Synchronized Strike (`Shift + Click`): automatically staggers transmission of orders to multiple
 * squads so that EVERY squad receives its command wavefront at the exact same future second!
 */
export function issueSynchronizedOrders(
  world: WorldState,
  team: Team,
  requests: Array<{ squadId: string; order: OrderPayload }>,
): CommandPacket[] {
  const relayPos = getCommandRelayPos(world.ships, team);
  if (!relayPos || requests.length === 0) return [];

  const computed = requests.map((req) => {
    const centroid = getSquadCentroid(world, req.squadId);
    if (!centroid) return { req, delayTicks: -1 };
    const path = computeRelayPath(
      relayPos,
      centroid,
      world.buoys,
      team,
      world.asteroids,
      world.ionStorms,
    );
    return {
      req,
      delayTicks: path.reachable ? Math.round(path.delaySeconds * TICK_RATE) : -1,
    };
  });

  const maxDelayTicks = computed.reduce((acc, item) => Math.max(acc, item.delayTicks), 0);
  const syncGroupId = `sync_${world.nextEntityNum++}`;
  const packets: CommandPacket[] = [];

  for (const item of computed) {
    const releaseTick =
      item.delayTicks >= 0 ? world.tick + Math.max(0, maxDelayTicks - item.delayTicks) : world.tick;
    const pkt = issueOrder(world, team, item.req.squadId, item.req.order, {
      releaseTick,
      synchronizedGroupId: syncGroupId,
    });
    if (pkt) packets.push(pkt);
  }

  return packets;
}

function deployBuoyAtShip(world: WorldState, ship: Ship): boolean {
  if (ship.buoysRemaining <= 0) return false;
  ship.buoysRemaining--;
  const buoy: RelayBuoy = {
    id: `buoy_${world.nextEntityNum++}`,
    team: ship.team,
    x: ship.x,
    y: ship.y,
    radius: 10,
    hp: 65,
    maxHp: 65,
    alive: true,
    deployProgress: 0,
    active: false,
    relayFlash: 1.0,
  };
  world.buoys.push(buoy);
  if (ship.team === 'player') {
    world.stats.buoysDeployedPlayer++;
  }
  emitEvent(world, {
    kind: 'buoy_deployed',
    team: ship.team,
    x: ship.x,
    y: ship.y,
    entityId: buoy.id,
  });
  return true;
}

function applyOrderToShip(world: WorldState, ship: Ship, order: OrderPayload): void {
  ship.lastSignalTick = world.tick;
  ship.signalLostSec = 0;

  const squad = world.squads.find((sq) => sq.id === ship.squadId);

  switch (order.kind) {
    case 'set_doctrine': {
      if (order.doctrine) {
        ship.doctrine = { ...ship.doctrine, ...order.doctrine };
        if (squad) {
          squad.doctrine = { ...squad.doctrine, ...order.doctrine };
          squad.lastOrderSummary = 'Doctrine updated';
        }
      }
      return;
    }
    case 'deploy_buoy': {
      if (
        !order.targetPos ||
        dist(ship.x, ship.y, order.targetPos.x, order.targetPos.y) <= 45
      ) {
        deployBuoyAtShip(world, ship);
        if (squad) squad.lastOrderSummary = 'Relay Buoy deployed';
      } else {
        ship.order = {
          kind: 'deploy_buoy',
          targetPos: { ...order.targetPos },
          waypoints: [{ ...order.targetPos }],
          issuedAtTick: world.tick,
        };
        if (squad) squad.lastOrderSummary = 'Moving to drop Relay Buoy';
      }
      return;
    }
    case 'activate_spoofer': {
      triggerSpooferBroadcast(ship, world);
      if (squad) squad.lastOrderSummary = 'Phantom fleet broadcast active';
      return;
    }
    case 'hold': {
      ship.order = {
        kind: 'hold',
        waypoints: [],
        issuedAtTick: world.tick,
      };
      if (squad) squad.lastOrderSummary = 'Holding position';
      return;
    }
    case 'move': {
      if (!order.targetPos) return;
      if (order.append && ship.order && ship.order.waypoints.length > 0) {
        ship.order.waypoints.push({ ...order.targetPos });
      } else {
        ship.order = {
          kind: 'move',
          targetPos: { ...order.targetPos },
          waypoints: [{ ...order.targetPos }],
          issuedAtTick: world.tick,
        };
      }
      if (squad) squad.lastOrderSummary = 'Maneuvering to waypoint';
      return;
    }
    case 'intercept': {
      ship.order = {
        kind: 'intercept',
        targetPos: order.targetPos ? { ...order.targetPos } : undefined,
        targetEntityId: order.targetEntityId,
        waypoints: order.targetPos ? [{ ...order.targetPos }] : [],
        issuedAtTick: world.tick,
      };
      if (squad) squad.lastOrderSummary = 'Intercept vector locked';
      return;
    }
    case 'attack_corridor': {
      ship.order = {
        kind: 'attack_corridor',
        targetPos: order.targetPos ? { ...order.targetPos } : undefined,
        corridorDir: order.corridorDir ? { ...order.corridorDir } : undefined,
        waypoints: [],
        issuedAtTick: world.tick,
      };
      if (squad) squad.lastOrderSummary = 'Firing down attack corridor';
      return;
    }
  }
}

function stepCommandPackets(world: WorldState): void {
  const stepDist = SIGNAL_SPEED * DT;

  for (let i = 0; i < world.packets.length; i++) {
    const pk = world.packets[i];
    if (pk.delivered) continue;

    // Wait if staggered by Synchronized Strike
    if (world.tick < pk.releaseTick) {
      continue;
    }
    if (world.tick === pk.releaseTick && pk.releaseTick > pk.issuedTick && !pk.blocked) {
      const origin = pk.hops[0];
      if (origin) {
        emitEvent(world, {
          kind: 'order_sent',
          team: pk.team,
          x: origin.x,
          y: origin.y,
          magnitude: pk.maxHopRadius,
          entityId: pk.squadId,
        });
      }
    }

    pk.wavefrontRadius += stepDist;

    if (pk.blocked) {
      if (pk.wavefrontRadius >= pk.maxHopRadius) {
        pk.delivered = true;
      }
      continue;
    }

    // Intermediate relay hop?
    while (pk.currentHop < pk.hops.length - 2 && pk.wavefrontRadius >= pk.maxHopRadius) {
      const overshoot = pk.wavefrontRadius - pk.maxHopRadius;
      pk.currentHop++;
      pk.wavefrontRadius = overshoot;
      const hopNode = pk.hops[pk.currentHop];
      const nextNode = pk.hops[pk.currentHop + 1];
      pk.maxHopRadius = dist(hopNode.x, hopNode.y, nextNode.x, nextNode.y);

      // Flash the relay buoy at hopNode
      for (let b = 0; b < world.buoys.length; b++) {
        const buoy = world.buoys[b];
        if (buoy.alive && buoy.team === pk.team && dist(buoy.x, buoy.y, hopNode.x, hopNode.y) < 18) {
          buoy.relayFlash = 1.0;
          break;
        }
      }
      emitEvent(world, {
        kind: 'relay_bounce',
        team: pk.team,
        x: hopNode.x,
        y: hopNode.y,
        entityId: pk.squadId,
      });
    }

    // Final hop: wavefront crosses living ships in the target squad!
    if (pk.currentHop >= pk.hops.length - 2) {
      const hopOrigin = pk.hops[pk.currentHop];
      const squadShips = getSquadShips(world, pk.squadId);

      for (let sIdx = 0; sIdx < squadShips.length; sIdx++) {
        const ship = squadShips[sIdx];
        if (pk.deliveredShipIds.includes(ship.id)) continue;

        const d = dist(hopOrigin.x, hopOrigin.y, ship.x, ship.y);
        if (pk.wavefrontRadius + 1e-4 >= d) {
          const occ = checkLineOfSightOcclusion(
            hopOrigin.x,
            hopOrigin.y,
            ship.x,
            ship.y,
            world.asteroids,
            world.ionStorms,
          );
          if (!occ.occluded) {
            applyOrderToShip(world, ship, pk.order);
            pk.deliveredShipIds.push(ship.id);
            emitEvent(world, {
              kind: 'order_received',
              team: pk.team,
              x: ship.x,
              y: ship.y,
              entityId: ship.id,
              magnitude: pk.hops.length - 1,
            });
          } else {
            // Ship ducked into radio shadow while pulse was in transit!
            pk.deliveredShipIds.push(ship.id);
            emitEvent(world, {
              kind: 'order_blocked',
              team: pk.team,
              x: occ.blockPoint?.x ?? ship.x,
              y: occ.blockPoint?.y ?? ship.y,
              entityId: ship.id,
              label: 'LOST IN TRANSIT',
            });
          }
        }
      }

      if (
        squadShips.length === 0 ||
        pk.deliveredShipIds.length >= squadShips.length ||
        pk.wavefrontRadius > pk.maxHopRadius + 380
      ) {
        pk.delivered = true;
      }
    }
  }

  // Prune delivered packets
  world.packets = world.packets.filter((pk) => !pk.delivered);
}

function stepEnvironment(world: WorldState): void {
  // Update Ion Storms
  for (let i = 0; i < world.ionStorms.length; i++) {
    const st = world.ionStorms[i];
    st.x += st.vx * DT;
    st.y += st.vy * DT;
    if (st.x < st.minX) {
      st.x = st.minX;
      st.vx = Math.abs(st.vx);
    } else if (st.x > st.maxX) {
      st.x = st.maxX;
      st.vx = -Math.abs(st.vx);
    }
    if (st.y < st.minY) {
      st.y = st.minY;
      st.vy = Math.abs(st.vy);
    } else if (st.y > st.maxY) {
      st.y = st.maxY;
      st.vy = -Math.abs(st.vy);
    }
    st.pulsePhase += DT * 0.45;
    // Periodic surge & lull so comms periodically sever and restore
    st.intensity = 0.55 + 0.45 * Math.sin(st.pulsePhase);
  }

  // Update Gravity Wells spin visual
  for (let i = 0; i < world.gravityWells.length; i++) {
    world.gravityWells[i].spinPhase += DT * 0.9;
  }

  // Update Relay Buoys deployment & flash
  for (let i = 0; i < world.buoys.length; i++) {
    const b = world.buoys[i];
    if (!b.alive) continue;
    if (!b.active) {
      b.deployProgress = Math.min(1, b.deployProgress + DT * 1.15);
      if (b.deployProgress >= 1) {
        b.active = true;
        b.relayFlash = 1.0;
      }
    }
    if (b.relayFlash > 0) {
      b.relayFlash = Math.max(0, b.relayFlash - DT * 2.2);
    }
  }

  // Update Spoofer Ghosts
  for (let i = 0; i < world.ghosts.length; i++) {
    const g = world.ghosts[i];
    if (!g.alive) continue;
    g.x += g.vx * DT;
    g.y += g.vy * DT;
    g.ttl -= DT;
    if (g.ttl <= 0) {
      g.alive = false;
    }
  }
  world.ghosts = world.ghosts.filter((g) => g.alive);

  // Check ship buoy-arrival deployment orders
  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive || s.order?.kind !== 'deploy_buoy' || !s.order.targetPos) continue;
    if (dist(s.x, s.y, s.order.targetPos.x, s.order.targetPos.y) <= 32) {
      deployBuoyAtShip(world, s);
      s.order = null;
    }
  }
}

function stepRadioShadowStatus(world: WorldState): void {
  // Check at 10 Hz for crisp responsiveness & minimal CPU overhead
  const checkNow = world.tick % 6 === 0;
  const playerRelay = getCommandRelayPos(world.ships, 'player');
  const enemyRelay = getCommandRelayPos(world.ships, 'enemy');

  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive || s.hull === 'command') continue;

    if (checkNow) {
      const origin = s.team === 'player' ? playerRelay : enemyRelay;
      const path = computeRelayPath(
        origin,
        { x: s.x, y: s.y },
        world.buoys,
        s.team,
        world.asteroids,
        world.ionStorms,
      );
      const wasInShadow = s.inRadioShadow;
      s.inRadioShadow = !path.reachable;

      if (path.reachable) {
        s.signalLostSec = 0;
        const lastRelay = path.hops[Math.max(0, path.hops.length - 2)];
        if (lastRelay) {
          s.lastKnownRelayPos = { x: lastRelay.x, y: lastRelay.y };
        }
        if (wasInShadow) {
          emitEvent(world, {
            kind: 'shadow_exit',
            team: s.team,
            x: s.x,
            y: s.y,
            entityId: s.id,
          });
        }
      } else if (!wasInShadow) {
        emitEvent(world, {
          kind: 'shadow_enter',
          team: s.team,
          x: s.x,
          y: s.y,
          entityId: s.id,
        });
      }
    }

    if (s.inRadioShadow) {
      s.signalLostSec += DT;
    }
  }
}

function stepControlPointsAndVictory(world: WorldState): void {
  if (world.outcome !== 'playing') return;

  // Update Control Point capture progress
  if (world.controlPoints.length > 0) {
    let playerHeld = 0;
    let enemyHeld = 0;

    for (let i = 0; i < world.controlPoints.length; i++) {
      const cp = world.controlPoints[i];
      let pCount = 0;
      let eCount = 0;
      for (let s = 0; s < world.ships.length; s++) {
        const ship = world.ships[s];
        if (!ship.alive || ship.hull === 'command') continue;
        if (dist(ship.x, ship.y, cp.x, cp.y) <= cp.radius) {
          if (ship.team === 'player') pCount++;
          else eCount++;
        }
      }

      if (pCount > eCount) {
        cp.captureProgress = clamp(cp.captureProgress + (0.14 + 0.04 * (pCount - eCount)) * DT, -1, 1);
      } else if (eCount > pCount) {
        cp.captureProgress = clamp(cp.captureProgress - (0.14 + 0.04 * (eCount - pCount)) * DT, -1, 1);
      }

      if (cp.captureProgress >= 0.99) cp.owner = 'player';
      else if (cp.captureProgress <= -0.99) cp.owner = 'enemy';
      else if (Math.abs(cp.captureProgress) < 0.25) cp.owner = 'neutral';

      if (cp.owner === 'player') playerHeld++;
      if (cp.owner === 'enemy') enemyHeld++;
    }

    const needed = Math.min(2, world.controlPoints.length);
    if (playerHeld >= needed) {
      world.controlHoldPlayerSec += DT;
    }
    if (enemyHeld >= needed) {
      world.controlHoldEnemySec += DT;
    }

    if (world.controlHoldPlayerSec >= world.sector.controlHoldTargetSec) {
      world.outcome = 'victory';
      world.outcomeReason = 'Deep-Space Transponders locked and held.';
      return;
    }
    if (world.controlHoldEnemySec >= world.sector.controlHoldTargetSec) {
      world.outcome = 'defeat';
      world.outcomeReason = 'Enemy fleet secured the Deep-Space Transponders.';
      return;
    }
  }

  // Command Core / Fleet survival checks
  let playerCmdAlive = false;
  let enemyCmdAlive = false;
  let playerCombatAlive = 0;
  let enemyCombatAlive = 0;

  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive) continue;
    if (s.team === 'player') {
      if (s.hull === 'command') playerCmdAlive = true;
      else playerCombatAlive++;
    } else {
      if (s.hull === 'command') enemyCmdAlive = true;
      else enemyCombatAlive++;
    }
  }

  if (!enemyCmdAlive) {
    world.outcome = 'victory';
    world.outcomeReason = 'Enemy Command Core neutralized.';
    return;
  }
  if (!playerCmdAlive) {
    world.outcome = 'defeat';
    world.outcomeReason = 'Command Relay destroyed — fleet telemetry severed.';
    return;
  }
  if (playerCombatAlive === 0) {
    world.outcome = 'defeat';
    world.outcomeReason = 'All friendly combat squadrons lost.';
    return;
  }
  if (world.sector.victoryMode === 'destroy_command' && enemyCombatAlive === 0) {
    // Allow player to finish the enemy Command Core, or continue playing — Command Core has weapons
  }
}

const sharedShipHash = new SpatialHash<Ship>();

/**
 * Advances the deterministic simulation by exactly 1 fixed tick (1/60s).
 */
export function stepWorld(world: WorldState, options?: { skipAI?: boolean }): void {
  if (world.outcome !== 'playing') return;

  world.tick++;
  world.time = world.tick * DT;
  world.recentEvents = [];

  // 1. Advance signal packets and deliver orders arriving at ships this tick
  stepCommandPackets(world);

  // 2. Fair light-delayed Enemy Commander AI
  if (!options?.skipAI) {
    stepEnemyCommanderAI(world, issueOrder);
  }

  // 3. Environment: ion storms, buoys, spoofer ghosts
  stepEnvironment(world);

  // 4. Radio shadow status tracking
  stepRadioShadowStatus(world);

  // 5. Local zero-lag ship doctrines, movement & weapons
  for (let i = 0; i < world.ships.length; i++) {
    stepShipDoctrine(world.ships[i], world);
  }

  // 6. Rebuild spatial hash & resolve collisions + projectiles
  sharedShipHash.clear();
  const shipById = new Map<string, Ship>();
  for (let i = 0; i < world.ships.length; i++) {
    const s = world.ships[i];
    if (!s.alive) continue;
    sharedShipHash.insert(s);
    shipById.set(s.id, s);
  }

  resolveShipCollisions(world, sharedShipHash);
  stepProjectiles(world, sharedShipHash, shipById);

  // 7. Capture Ground Truth snapshot into 900-frame ring buffer
  const snap = captureWorldSnapshot(world);
  pushWorldSnapshot(world, snap);

  // 8. Sample into post-match replay archive at 10 Hz
  if (world.tick % REPLAY_SAMPLE_STRIDE === 0 || world.recentEvents.length > 0) {
    if (world.tick % REPLAY_SAMPLE_STRIDE === 0) {
      world.replayArchive.push({
        snapshot: snap,
        events: world.recentEvents.length > 0 ? [...world.recentEvents] : [],
      });
    }
  }

  // 9. Victory / defeat & control points
  stepControlPointsAndVictory(world);
  if (world.outcome !== 'playing') {
    world.replayArchive.push({
      snapshot: snap,
      events: [...world.recentEvents],
    });
  }
}
