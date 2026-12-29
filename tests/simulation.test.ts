import { describe, expect, it } from 'vitest';
import {
  LOCAL_BUBBLE_RADIUS,
  SIGNAL_SPEED,
  TICK_RATE,
  type SectorConfig,
} from '../src/sim/types';
import {
  createWorld,
  issueOrder,
  issueSynchronizedOrders,
  stepWorld,
} from '../src/sim/engine';
import {
  checkLineOfSightOcclusion,
  computeRelayPath,
  getHistoricalSnapshot,
  samplePerceivedWorld,
} from '../src/sim/telemetry';
import { CAMPAIGN_SECTORS, generateSkirmishSector } from '../src/sim/sectors';
import { buildReplayPerceivedWorld } from '../src/main';
import { dist } from '../src/sim/math';

function makeTestSector(overrides: Partial<SectorConfig> = {}): SectorConfig {
  return {
    id: 'test-sector',
    index: 0,
    title: 'Test Arena',
    subtitle: 'Unit Verification',
    briefing: 'Test',
    tacticalHint: '',
    width: 2400,
    height: 1600,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 45,
    difficulty: 'tactical',
    seed: 1337,
    asteroids: [],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [],
    initialBuoys: [],
    spawns: [
      { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
      { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
    ],
    ...overrides,
  };
}

describe('SIGNAL DELAY — Relativistic Physics & Telemetry Acceptance Tests', () => {
  it('AC1: True Light Delay — ship 660u away begins turning/moving at t + 3.0s ± 0.05s', () => {
    const sector = makeTestSector({
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'scout', x: 860, y: 800, angle: 0 }, // exact distance = 660u
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const scout = world.ships.find((s) => s.team === 'player' && s.hull === 'scout')!;
    expect(dist(200, 800, scout.x, scout.y)).toBeCloseTo(660, 4);

    // Issue order to move north (perpendicular so turning & velocity change are unmistakable)
    const pkt = issueOrder(world, 'player', scout.squadId, {
      kind: 'move',
      targetPos: { x: 860, y: 300 },
    });
    expect(pkt).not.toBeNull();
    expect(pkt!.blocked).toBe(false);

    let receivedTime: number | null = null;
    let firstTurnTime: number | null = null;
    const initialAngle = scout.angle;

    for (let t = 0; t < 240; t++) {
      stepWorld(world, { skipAI: true });
      if (
        receivedTime === null &&
        world.recentEvents.some((e) => e.kind === 'order_received' && e.entityId === scout.id)
      ) {
        receivedTime = world.time;
      }
      if (firstTurnTime === null && Math.abs(scout.angle - initialAngle) > 1e-4) {
        firstTurnTime = world.time;
      }
    }

    // Must NOT have received or turned before 2.95s
    expect(receivedTime).not.toBeNull();
    expect(receivedTime!).toBeGreaterThanOrEqual(2.95);
    expect(receivedTime!).toBeLessThanOrEqual(3.05);

    expect(firstTurnTime).not.toBeNull();
    expect(firstTurnTime!).toBeGreaterThanOrEqual(2.95);
    expect(firstTurnTime!).toBeLessThanOrEqual(3.05);
  });

  it('AC2: Stale Telemetry & Ring Buffer — perceived enemy matches Ground Truth at t - d/c with uncertainty cones', () => {
    const sector = makeTestSector({
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'scout', x: 320, y: 800, angle: 0 }, // inside 180u Local Bubble
        { team: 'enemy', hull: 'frigate', x: 1080, y: 500, angle: Math.PI / 2 }, // ~930u away (>4s delay)
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const enemyFrigate = world.ships.find((s) => s.team === 'enemy' && s.hull === 'frigate')!;
    const localScout = world.ships.find((s) => s.team === 'player' && s.hull === 'scout')!;

    // Give enemy frigate a constant southern move order so its position clearly changes over time
    enemyFrigate.order = {
      kind: 'move',
      targetPos: { x: 1080, y: 1450 },
      waypoints: [{ x: 1080, y: 1450 }],
      issuedAtTick: 0,
    };

    // Advance 6.0 seconds (360 ticks)
    for (let i = 0; i < 360; i++) {
      stepWorld(world, { skipAI: true });
    }

    const perceived = samplePerceivedWorld(world, 'player');
    const seenEnemy = perceived.ships.find((s) => s.id === enemyFrigate.id)!;
    const seenLocal = perceived.ships.find((s) => s.id === localScout.id)!;

    expect(seenEnemy).toBeDefined();
    expect(seenLocal).toBeDefined();

    // Local Bubble (<180u) has near-instant telemetry (<0.8s)
    expect(dist(200, 800, localScout.x, localScout.y)).toBeLessThan(LOCAL_BUBBLE_RADIUS);
    expect(seenLocal.signalAgeSec).toBeLessThan(0.8);

    // Enemy perceived position MUST lag behind its current Ground Truth y position!
    expect(seenEnemy.y).toBeLessThan(enemyFrigate.y - 120);

    // Verify exact match against ring buffer snapshot at `seenEnemy.signalAgeSec`
    const expectedSnap = getHistoricalSnapshot(world, seenEnemy.signalAgeSec)!;
    const histEnemy = expectedSnap.ships.find((s) => s.id === enemyFrigate.id)!;
    expect(seenEnemy.x).toBeCloseTo(histEnemy.x, 3);
    expect(seenEnemy.y).toBeCloseTo(histEnemy.y, 3);

    // Uncertainty cone must be active and proportional to signal age
    expect(seenEnemy.signalAgeSec).toBeGreaterThan(3.5);
    expect(seenEnemy.uncertaintyRadius).toBeGreaterThan(20);
    expect(seenEnemy.coneLength).toBeGreaterThan(30);
  });

  it('AC3: Radio Shadows & Multi-Hop Relay Buoys Dijkstra Shortest Path', () => {
    const sector = makeTestSector({
      asteroids: [{ x: 600, y: 800, radius: 120, ferrous: true }],
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'corvette', x: 1000, y: 800, angle: 0 }, // directly behind ferrous asteroid!
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const corvette = world.ships.find((s) => s.team === 'player' && s.hull === 'corvette')!;

    // 1. Direct LOS must be occluded by the ferrous asteroid
    const occ = checkLineOfSightOcclusion(200, 800, 1000, 800, world.asteroids, world.ionStorms);
    expect(occ.occluded).toBe(true);
    expect(occ.blockedBy).toBe('asteroid');

    const blockedPath = computeRelayPath(
      { x: 200, y: 800 },
      { x: 1000, y: 800 },
      world.buoys,
      'player',
      world.asteroids,
      world.ionStorms,
    );
    expect(blockedPath.reachable).toBe(false);

    const blockedPkt = issueOrder(world, 'player', corvette.squadId, {
      kind: 'move',
      targetPos: { x: 1000, y: 500 },
    });
    expect(blockedPkt?.blocked).toBe(true);

    // 2. Add two competing Relay Buoys:
    //    Buoy A (shorter): (600, 500) -> dist(200,800 -> 600,500) = 500, dist(600,500 -> 1000,800) = 500 => total = 1000u
    //    Buoy B (longer):  (600, 1300) -> dist = 640.3 + 640.3 = 1280.6u
    world.buoys.push(
      {
        id: 'buoy_short',
        team: 'player',
        x: 600,
        y: 500,
        radius: 10,
        hp: 65,
        maxHp: 65,
        alive: true,
        deployProgress: 1,
        active: true,
        relayFlash: 0,
      },
      {
        id: 'buoy_long',
        team: 'player',
        x: 600,
        y: 1300,
        radius: 10,
        hp: 65,
        maxHp: 65,
        alive: true,
        deployProgress: 1,
        active: true,
        relayFlash: 0,
      },
    );

    const multiHop = computeRelayPath(
      { x: 200, y: 800 },
      { x: 1000, y: 800 },
      world.buoys,
      'player',
      world.asteroids,
      world.ionStorms,
    );
    expect(multiHop.reachable).toBe(true);
    expect(multiHop.hopCount).toBe(2);
    expect(multiHop.hops[1]).toEqual({ x: 600, y: 500 }); // Dijkstra chose shorter relay!
    expect(multiHop.totalDistance).toBeCloseTo(1000, 3);
    expect(multiHop.delaySeconds).toBeCloseTo(1000 / SIGNAL_SPEED, 4);

    // Issue order through the relay and verify delivery at ~1000 / 220 = 4.545s
    const pkt = issueOrder(world, 'player', corvette.squadId, {
      kind: 'move',
      targetPos: { x: 1000, y: 500 },
    });
    expect(pkt?.blocked).toBe(false);

    let bounceCount = 0;
    let deliveredAt: number | null = null;
    for (let i = 0; i < 340; i++) {
      stepWorld(world, { skipAI: true });
      if (world.recentEvents.some((e) => e.kind === 'relay_bounce')) bounceCount++;
      if (
        deliveredAt === null &&
        world.recentEvents.some((e) => e.kind === 'order_received' && e.entityId === corvette.id)
      ) {
        deliveredAt = world.time;
      }
    }

    expect(bounceCount).toBe(1);
    expect(deliveredAt).not.toBeNull();
    expect(deliveredAt!).toBeCloseTo(1000 / SIGNAL_SPEED, 1);
  });

  it('AC4: Fair Enemy AI — transmits crimson pulses and is fooled by Spoofer Ghosts', () => {
    const sector = makeTestSector({
      difficulty: 'admiral',
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'spoofer', x: 1250, y: 800, angle: 0 },
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
        { team: 'enemy', hull: 'frigate', x: 1850, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const spoofer = world.ships.find((s) => s.hull === 'spoofer')!;

    // Trigger spoofer broadcast immediately on tick 1
    spoofer.order = null;
    issueOrder(world, 'player', spoofer.squadId, { kind: 'activate_spoofer' });

    let sawEnemyPacket = false;
    let enemySawPhantomFrigates = false;

    // Step 10 seconds so spoofer pulse arrives, ghosts emit, light reaches enemy core, and AI responds
    for (let i = 0; i < 600; i++) {
      stepWorld(world, { skipAI: false });
      if (world.packets.some((p) => p.team === 'enemy')) {
        sawEnemyPacket = true;
      }
      if (world.ghosts.length > 0) {
        const enemyView = samplePerceivedWorld(world, 'enemy', { updateMemory: false });
        const phantomContacts = enemyView.ships.filter(
          (s) => s.id.startsWith('ghost_') && s.team === 'player' && !s.isGhost && s.hull === 'frigate',
        );
        if (phantomContacts.length >= 3) {
          enemySawPhantomFrigates = true;
        }
      }
    }

    expect(sawEnemyPacket).toBe(true);
    expect(world.stats.ordersIssuedEnemy).toBeGreaterThan(0);
    expect(enemySawPhantomFrigates).toBe(true);
  });

  it('AC5: Synchronized Strike — auto-staggers pulses so squads at different distances receive orders simultaneously', () => {
    const sector = makeTestSector({
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'scout', x: 640, y: 800, angle: 0 }, // 440u = 2.0s delay
        { team: 'player', hull: 'frigate', x: 1080, y: 800, angle: 0 }, // 880u = 4.0s delay
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const scout = world.ships.find((s) => s.hull === 'scout')!;
    const frigate = world.ships.find((s) => s.hull === 'frigate')!;

    const pkts = issueSynchronizedOrders(world, 'player', [
      { squadId: scout.squadId, order: { kind: 'move', targetPos: { x: 640, y: 400 } } },
      { squadId: frigate.squadId, order: { kind: 'move', targetPos: { x: 1080, y: 400 } } },
    ]);
    expect(pkts.length).toBe(2);

    const scoutPkt = pkts.find((p) => p.squadId === scout.squadId)!;
    const frigatePkt = pkts.find((p) => p.squadId === frigate.squadId)!;
    // Closer squad is staggered ~2.0s (120 ticks) later than farther squad
    expect(scoutPkt.releaseTick).toBeGreaterThanOrEqual(118);
    expect(frigatePkt.releaseTick).toBe(0);

    let scoutRecvTick: number | null = null;
    let frigateRecvTick: number | null = null;
    for (let i = 0; i < 300; i++) {
      stepWorld(world, { skipAI: true });
      for (const ev of world.recentEvents) {
        if (ev.kind === 'order_received' && ev.entityId === scout.id) scoutRecvTick = world.tick;
        if (ev.kind === 'order_received' && ev.entityId === frigate.id) frigateRecvTick = world.tick;
      }
    }

    expect(scoutRecvTick).not.toBeNull();
    expect(frigateRecvTick).not.toBeNull();
    expect(Math.abs(scoutRecvTick! - frigateRecvTick!)).toBeLessThanOrEqual(2);
    expect(scoutRecvTick! / TICK_RATE).toBeCloseTo(4.0, 1);
  });

  it('Autonomous Doctrines — Hold Fire reduces thermal signature by 70% & Shadow Contingency triggers return', () => {
    const sector = makeTestSector({
      asteroids: [{ x: 600, y: 800, radius: 130, ferrous: true }],
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        {
          team: 'player',
          hull: 'corvette',
          x: 980,
          y: 800,
          angle: 0,
          doctrine: { engage: 'hold_fire', contingency: 'return_on_loss' },
        },
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const corvette = world.ships.find((s) => s.hull === 'corvette')!;

    // Step 1 tick and check thermal stealth (base 0.85 * 0.3 * 0.75 = ~0.19)
    stepWorld(world, { skipAI: true });
    expect(corvette.thermalSignature).toBeLessThan(0.26);

    // Step 6 seconds inside radio shadow -> contingency must engage and steer back toward relay!
    const startX = corvette.x;
    for (let i = 0; i < 360; i++) {
      stepWorld(world, { skipAI: true });
    }
    expect(corvette.inRadioShadow).toBe(true);
    expect(corvette.signalLostSec).toBeGreaterThan(5.0);
    expect(corvette.x).toBeLessThan(startX - 5);
  });

  it('Campaign Sectors (1–6), Skirmish Determinism, and Replay Archive integrity', () => {
    expect(CAMPAIGN_SECTORS.length).toBe(6);

    for (const sec of CAMPAIGN_SECTORS) {
      const w = createWorld(sec);
      for (let i = 0; i < 90; i++) {
        stepWorld(w);
      }
      expect(w.replayArchive.length).toBeGreaterThan(10);
      for (const s of w.ships) {
        expect(Number.isFinite(s.x)).toBe(true);
        expect(Number.isFinite(s.y)).toBe(true);
      }
    }

    const sk1 = generateSkirmishSector({
      seed: 9988,
      difficulty: 'tactical',
      fleetPoints: 800,
      victoryMode: 'control_points',
      asteroidDensity: 'high',
      includeIonStorms: true,
      includeGravityWell: true,
    });
    const sk2 = generateSkirmishSector({
      seed: 9988,
      difficulty: 'tactical',
      fleetPoints: 800,
      victoryMode: 'control_points',
      asteroidDensity: 'high',
      includeIonStorms: true,
      includeGravityWell: true,
    });

    expect(sk1.asteroids).toEqual(sk2.asteroids);
    expect(sk1.spawns).toEqual(sk2.spawns);
    expect(sk1.controlPoints.length).toBe(3);
    expect(sk1.ionStorms.length).toBeGreaterThanOrEqual(2);
    expect(sk1.gravityWells.length).toBe(1);
  });

  it('AC6: Post-Match Replay Scrubber — Commander View lags behind Ground Truth at the same frame', () => {
    const sector = makeTestSector({
      spawns: [
        { team: 'player', hull: 'command', x: 200, y: 800, angle: 0 },
        { team: 'player', hull: 'scout', x: 300, y: 800, angle: 0 },
        { team: 'enemy', hull: 'frigate', x: 1120, y: 400, angle: Math.PI / 2 },
        { team: 'enemy', hull: 'command', x: 2200, y: 800, angle: Math.PI },
      ],
    });
    const world = createWorld(sector);
    const enemy = world.ships.find((s) => s.team === 'enemy' && s.hull === 'frigate')!;
    enemy.order = {
      kind: 'move',
      targetPos: { x: 1120, y: 1450 },
      waypoints: [{ x: 1120, y: 1450 }],
      issuedAtTick: 0,
    };

    for (let i = 0; i < 420; i++) {
      stepWorld(world, { skipAI: true });
    }

    const lastIdx = world.replayArchive.length - 1;
    const truthView = buildReplayPerceivedWorld(world, lastIdx, true);
    const commanderView = buildReplayPerceivedWorld(world, lastIdx, false);

    const enemyTruth = truthView.ships.find((s) => s.id === enemy.id)!;
    const enemyPerceived = commanderView.ships.find((s) => s.id === enemy.id)!;

    expect(enemyTruth.signalAgeSec).toBe(0);
    expect(enemyPerceived.signalAgeSec).toBeGreaterThan(3.5);
    expect(enemyTruth.y - enemyPerceived.y).toBeGreaterThan(120);
  });
});
