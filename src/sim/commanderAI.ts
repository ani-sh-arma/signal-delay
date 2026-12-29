import {
  HULL_SPECS,
  type CommandPacket,
  type OrderPayload,
  type PerceivedShip,
  type Team,
  type Vec2,
  type WorldState,
} from './types';
import { clamp, dist, nextRand, normalize } from './math';
import {
  computeRelayPath,
  getCommandRelayPos,
  predictShipPosition,
  samplePerceivedWorld,
} from './telemetry';

export type IssueOrderFn = (
  world: WorldState,
  team: Team,
  squadId: string,
  order: OrderPayload,
  options?: { releaseTick?: number; synchronizedGroupId?: string },
) => CommandPacket | null;

/**
 * Fair Light-Delayed Enemy Commander AI.
 *
 * CRITICAL INVARIANT:
 * This AI NEVER reads true player positions from `world.ships`.
 * It calls `samplePerceivedWorld(world, 'enemy')` — obeying the exact same speed-of-light delay,
 * radio shadow occlusion, and Spoofer Ghost deception as the human commander!
 * All orders are sent as real CommandPackets (visible as crimson pulses once their light reaches the player).
 */
export function stepEnemyCommanderAI(world: WorldState, issueOrder: IssueOrderFn): void {
  if (world.tick < world.aiNextThinkTick) return;

  const difficulty = world.sector.difficulty;
  const thinkIntervalTicks =
    difficulty === 'cadet' ? 195 : difficulty === 'tactical' ? 135 : 95;
  world.aiNextThinkTick = world.tick + thinkIntervalTicks;
  world.aiPhase++;

  const enemyRelay = getCommandRelayPos(world.ships, 'enemy');
  if (!enemyRelay) return;

  // Sample strictly delayed telemetry from the Enemy Command Core's light-cone!
  const perceived = samplePerceivedWorld(world, 'enemy', {
    showGroundTruth: false,
    updateMemory: true,
  });

  // Separate perceived contacts into own ships vs perceived player contacts (INCLUDING player Spoofer Ghosts!)
  const perceivedPlayerContacts: PerceivedShip[] = [];
  const perceivedOwnShips = new Map<string, PerceivedShip[]>();

  for (let i = 0; i < perceived.ships.length; i++) {
    const s = perceived.ships[i];
    if (s.team === 'player') {
      perceivedPlayerContacts.push(s);
    } else if (s.hull !== 'command') {
      let arr = perceivedOwnShips.get(s.squadId);
      if (!arr) {
        arr = [];
        perceivedOwnShips.set(s.squadId, arr);
      }
      arr.push(s);
    }
  }

  // Detect if enemy AI is reacting to a player Spoofer Ghost (for post-match stats!)
  const spooferGhostsVisible = perceivedPlayerContacts.filter((c) => c.id.startsWith('ghost_'));
  const enemySquads = world.squads.filter((sq) => sq.team === 'enemy' && sq.hull !== 'command');

  // Issue at most 2-3 squad orders per think cycle so crimson pulses read cleanly & look tactical
  const maxOrdersThisCycle = difficulty === 'cadet' ? 1 : difficulty === 'tactical' ? 2 : 3;
  let ordersSent = 0;

  for (let i = 0; i < enemySquads.length && ordersSent < maxOrdersThisCycle; i++) {
    const squad = enemySquads[(i + world.aiPhase) % enemySquads.length];
    const ownPerceived = perceivedOwnShips.get(squad.id);
    if (!ownPerceived || ownPerceived.length === 0) continue;

    // Centroid of own perceived squad
    let cx = 0;
    let cy = 0;
    for (const m of ownPerceived) {
      cx += m.x;
      cy += m.y;
    }
    cx /= ownPerceived.length;
    cy /= ownPerceived.length;

    const leadMember = ownPerceived[0];

    // Check if this squad's route is currently reachable from Enemy Command Core
    const route = computeRelayPath(
      enemyRelay,
      { x: cx, y: cy },
      world.buoys,
      'enemy',
      world.asteroids,
      world.ionStorms,
    );
    if (!route.reachable) continue;

    // 1) SCOUT PROBES: deploy Relay Buoys around mid-map flank lanes on tactical/admiral
    if (
      squad.hull === 'scout' &&
      leadMember.buoysRemaining > 0 &&
      difficulty !== 'cadet' &&
      world.aiPhase >= 2
    ) {
      const flankY = world.aiPhase % 2 === 0 ? world.height * 0.22 : world.height * 0.78;
      const buoySpot: Vec2 = {
        x: clamp(world.width * 0.52, 260, world.width - 260),
        y: clamp(flankY, 180, world.height - 180),
      };
      const alreadyHasBuoyNearby = world.buoys.some(
        (b) => b.alive && b.team === 'enemy' && dist(b.x, b.y, buoySpot.x, buoySpot.y) < 260,
      );
      if (!alreadyHasBuoyNearby) {
        issueOrder(world, 'enemy', squad.id, {
          kind: 'deploy_buoy',
          targetPos: buoySpot,
        });
        ordersSent++;
        continue;
      }
    }

    // 2) SPOOFER DRONES: deploy phantom fleet when contacts are within 1100u
    if (squad.hull === 'spoofer' && perceivedPlayerContacts.length > 0 && world.aiPhase % 3 === 0) {
      const nearestThreat = findNearestContact(cx, cy, perceivedPlayerContacts);
      if (nearestThreat && dist(cx, cy, nearestThreat.x, nearestThreat.y) < 1150) {
        issueOrder(world, 'enemy', squad.id, { kind: 'activate_spoofer' });
        ordersSent++;
        continue;
      }
    }

    // 3) CONTROL POINTS MODE: prioritize uncaptured or contested Transponders
    if (world.sector.victoryMode === 'control_points' && world.controlPoints.length > 0) {
      const targetCp = pickControlPointForEnemy(world, cx, cy, i);
      if (targetCp) {
        const dToCp = dist(cx, cy, targetCp.x, targetCp.y);
        if (dToCp > 90) {
          issueOrder(world, 'enemy', squad.id, {
            kind: 'move',
            targetPos: { x: targetCp.x, y: targetCp.y },
          });
          ordersSent++;
          continue;
        }
      }
    }

    // 4) COMBAT TARGETING (strictly using perceived delayed contacts — can be fooled by Spoofers!)
    const chosenTarget = pickTargetContactForSquad(
      squad.hull,
      cx,
      cy,
      perceivedPlayerContacts,
      enemyRelay,
      difficulty,
    );

    if (chosenTarget) {
      if (spooferGhostsVisible.some((g) => g.id === chosenTarget.id)) {
        world.stats.enemyFooledBySpooferCount++;
      }

      // Predict where the perceived contact will be when the order arrives + signal age
      const leadSeconds =
        difficulty === 'cadet'
          ? 0.6
          : clamp(chosenTarget.signalAgeSec + route.delaySeconds * 0.65, 0.5, 6.5);
      const predicted = predictShipPosition(chosenTarget, leadSeconds);

      const clampedPred: Vec2 = {
        x: clamp(predicted.x, 120, world.width - 120),
        y: clamp(predicted.y, 120, world.height - 120),
      };

      const spec = HULL_SPECS[squad.hull];
      const dToPred = dist(cx, cy, clampedPred.x, clampedPred.y);

      if (squad.hull === 'corvette' && dToPred < spec.weaponRange * 1.15 && dToPred > 280) {
        // Rail-Corvette fires down a predicted attack corridor!
        issueOrder(world, 'enemy', squad.id, {
          kind: 'attack_corridor',
          targetPos: clampedPred,
        });
      } else if (squad.hull === 'interceptor') {
        // Interceptors try to flank laterally around the target
        const dir = normalize(clampedPred.x - cx, clampedPred.y - cy);
        const flankSide = (i % 2 === 0 ? 1 : -1) * 140;
        const flankPos: Vec2 = {
          x: clamp(clampedPred.x - dir.y * flankSide, 110, world.width - 110),
          y: clamp(clampedPred.y + dir.x * flankSide, 110, world.height - 110),
        };
        issueOrder(world, 'enemy', squad.id, {
          kind: 'intercept',
          targetPos: flankPos,
          targetEntityId: chosenTarget.id,
        });
      } else {
        // Frigates & others advance to optimal weapon range of predicted contact
        const dir = normalize(cx - clampedPred.x, cy - clampedPred.y);
        const standoff = spec.optimalRange * 0.85;
        const movePos: Vec2 = {
          x: clamp(clampedPred.x + dir.x * standoff, 120, world.width - 120),
          y: clamp(clampedPred.y + dir.y * standoff, 120, world.height - 120),
        };
        issueOrder(world, 'enemy', squad.id, {
          kind: 'move',
          targetPos: movePos,
        });
      }
      ordersSent++;
    } else {
      // No player contacts currently on delayed radar (e.g. player is stealthed or in Radio Shadow!):
      // Patrol toward mid-field using deterministic PRNG
      const r1 = nextRand(world.rngState);
      world.rngState = r1.nextState;
      const r2 = nextRand(world.rngState);
      world.rngState = r2.nextState;
      const patrolPos: Vec2 = {
        x: clamp(world.width * (0.3 + r1.value * 0.35), 180, world.width - 180),
        y: clamp(world.height * (0.18 + r2.value * 0.64), 160, world.height - 160),
      };
      issueOrder(world, 'enemy', squad.id, {
        kind: 'move',
        targetPos: patrolPos,
      });
      ordersSent++;
    }
  }
}

function findNearestContact(x: number, y: number, contacts: PerceivedShip[]): PerceivedShip | null {
  let best: PerceivedShip | null = null;
  let bestD = Infinity;
  for (const c of contacts) {
    const d = dist(x, y, c.x, c.y);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

function pickControlPointForEnemy(world: WorldState, cx: number, cy: number, slot: number) {
  const unowned = world.controlPoints.filter((cp) => cp.owner !== 'enemy');
  const pool = unowned.length > 0 ? unowned : world.controlPoints;
  if (pool.length === 0) return null;
  // Distribute squads across control points rather than dogpiling one
  if (pool.length > 1 && slot % 2 === 1) {
    return pool[slot % pool.length];
  }
  let best = pool[0];
  let bestD = Infinity;
  for (const cp of pool) {
    const d = dist(cx, cy, cp.x, cp.y);
    if (d < bestD) {
      bestD = d;
      best = cp;
    }
  }
  return best;
}

function pickTargetContactForSquad(
  hull: PerceivedShip['hull'],
  cx: number,
  cy: number,
  contacts: PerceivedShip[],
  enemyRelay: Vec2,
  difficulty: WorldState['sector']['difficulty'],
): PerceivedShip | null {
  if (contacts.length === 0) return null;

  let best: PerceivedShip | null = null;
  let bestScore = -Infinity;

  for (const c of contacts) {
    const d = dist(cx, cy, c.x, c.y);
    const dToOwnRelay = dist(enemyRelay.x, enemyRelay.y, c.x, c.y);
    let score = -d;

    // Defend own Command Core aggressively if threat gets close (Spoofer phantoms look like threatening frigates!)
    if (dToOwnRelay < 820) {
      score += (820 - dToOwnRelay) * 1.4;
    }
    if (c.hull === 'frigate') {
      // Frigates look like high-priority armored threats — makes Spoofer phantoms genuinely effective!
      score += 260;
    } else if (c.hull === 'command') {
      score += difficulty === 'cadet' ? 120 : 320;
    } else if (c.hull === 'corvette' && hull === 'interceptor') {
      score += 280;
    }
    if (c.stale) {
      score -= 220;
    }

    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return best;
}
