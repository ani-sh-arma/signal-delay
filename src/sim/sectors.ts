import { dist, nextRand } from './math';
import {
  HULL_SPECS,
  type HullClass,
  type SectorConfig,
  type SectorSpawnSpec,
  type SkirmishOptions,
} from './types';

export const CAMPAIGN_SECTORS: SectorConfig[] = [
  // ==========================================================================
  // SECTOR 1 — FIRST ECHO (Open space tutorial duel)
  // ==========================================================================
  {
    id: 'sector-1',
    index: 1,
    title: 'First Echo',
    subtitle: 'Light-Cone Tutorial',
    briefing:
      'An enemy vanguard has drifted into open space beyond the outer belt. No obstacles stand between your Command Relay and their Core—only the speed of light. Commands travel at c = 220 u/s, and enemy contacts show where ships were when their radar echo left them.',
    tacticalHint:
      'Check the ETA cursor (+s) before clicking to issue orders. Lead slow Aegis Frigates along their velocity vector—Rail-Corvette slugs travel at 0.6c and take seconds to cross the field.',
    width: 2400,
    height: 1600,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 0,
    difficulty: 'cadet',
    seed: 101,
    asteroids: [
      { x: 1060, y: 210, radius: 48, ferrous: false },
      { x: 1340, y: 1380, radius: 52, ferrous: false },
      { x: 760, y: 1410, radius: 36, ferrous: false },
      { x: 1640, y: 200, radius: 40, ferrous: false },
    ],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [],
    initialBuoys: [],
    spawns: [
      // Player fleet (left, facing right)
      { team: 'player', hull: 'command', x: 280, y: 800, angle: 0, callsign: 'CMD-1' },
      { team: 'player', hull: 'corvette', x: 460, y: 680, angle: 0, callsign: 'VANCE' },
      { team: 'player', hull: 'frigate', x: 500, y: 850, angle: 0, callsign: 'BASTION' },
      { team: 'player', hull: 'interceptor', x: 560, y: 560, angle: 0, callsign: 'VIPER' },
      { team: 'player', hull: 'scout', x: 540, y: 1020, angle: 0, callsign: 'ECHO', buoys: 2 },
      // Enemy fleet (right, facing left)
      { team: 'enemy', hull: 'command', x: 2120, y: 800, angle: Math.PI, callsign: 'CORE-1' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 660, angle: Math.PI, callsign: 'IRON-1' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 940, angle: Math.PI, callsign: 'IRON-2' },
      { team: 'enemy', hull: 'interceptor', x: 1750, y: 800, angle: Math.PI, callsign: 'FANG-1' },
    ],
  },

  // ==========================================================================
  // SECTOR 2 — DARK SIDE OF VESTA (Massive ferrous asteroid & Radio Shadows)
  // ==========================================================================
  {
    id: 'sector-2',
    index: 2,
    title: 'Dark Side of Vesta',
    subtitle: 'Radio Shadows & Relay Buoys',
    briefing:
      'A massive iron-core fragment of Vesta splits the sector in two, casting a deep Radio Shadow that severs direct line-of-sight orders and telemetry. Enemy pickets already hold an upper relay line.',
    tacticalHint:
      'Flank through the Radio Shadow where enemy radar cannot see you. Press [B] on a Scout Probe to drop Relay Buoys around the asteroid edge and bounce your signal pulses through with multi-hop routing.',
    width: 2400,
    height: 1600,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 0,
    difficulty: 'cadet',
    seed: 202,
    asteroids: [
      { x: 1200, y: 800, radius: 195, ferrous: true },
      { x: 1080, y: 400, radius: 92, ferrous: true },
      { x: 1320, y: 1200, radius: 92, ferrous: true },
      { x: 820, y: 1180, radius: 48, ferrous: false },
      { x: 1580, y: 420, radius: 48, ferrous: false },
    ],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [],
    initialBuoys: [{ team: 'enemy', x: 1520, y: 220 }],
    spawns: [
      // Player fleet
      { team: 'player', hull: 'command', x: 270, y: 800, angle: 0, callsign: 'CMD-2' },
      { team: 'player', hull: 'scout', x: 540, y: 480, angle: 0, callsign: 'RELAY-1', buoys: 2 },
      { team: 'player', hull: 'scout', x: 540, y: 1120, angle: 0, callsign: 'RELAY-2', buoys: 2 },
      { team: 'player', hull: 'interceptor', x: 610, y: 350, angle: 0, callsign: 'TALON-1' },
      { team: 'player', hull: 'interceptor', x: 610, y: 1250, angle: 0, callsign: 'TALON-2' },
      { team: 'player', hull: 'corvette', x: 490, y: 690, angle: 0, callsign: 'LANCE' },
      { team: 'player', hull: 'frigate', x: 500, y: 910, angle: 0, callsign: 'ANVIL' },
      // Enemy fleet
      { team: 'enemy', hull: 'command', x: 2130, y: 800, angle: Math.PI, callsign: 'CORE-2' },
      { team: 'enemy', hull: 'corvette', x: 1910, y: 720, angle: Math.PI, callsign: 'STING' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 560, angle: Math.PI, callsign: 'WARD-1' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 1040, angle: Math.PI, callsign: 'WARD-2' },
      { team: 'enemy', hull: 'interceptor', x: 1790, y: 800, angle: Math.PI, callsign: 'WASP-1' },
    ],
  },

  // ==========================================================================
  // SECTOR 3 — PHANTOM FLEET (Introduces Spoofer Drones & EW decoys)
  // ==========================================================================
  {
    id: 'sector-3',
    index: 3,
    title: 'Phantom Fleet',
    subtitle: 'Electronic Warfare & Decoys',
    briefing:
      'Hostile electronic-warfare drones are saturating delayed radar with phantom frigate signatures across a fractured ferrous belt. Both fleets deploy Spoofer Drones capable of projecting three ghost contacts for ten seconds.',
    tacticalHint:
      'Deploy your own Spoofer Drones to bait enemy salvos off-target. Combine Recon scouts, Hold Fire stealth doctrines, and Synchronized Strikes (Shift+Click) to collapse onto the real enemy Core.',
    width: 2400,
    height: 1600,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 0,
    difficulty: 'tactical',
    seed: 303,
    asteroids: [
      { x: 1200, y: 520, radius: 96, ferrous: true },
      { x: 1200, y: 1080, radius: 96, ferrous: true },
      { x: 900, y: 800, radius: 74, ferrous: true },
      { x: 1500, y: 800, radius: 74, ferrous: true },
      { x: 1010, y: 240, radius: 52, ferrous: false },
      { x: 1390, y: 1360, radius: 52, ferrous: false },
    ],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [],
    initialBuoys: [],
    spawns: [
      // Player fleet
      { team: 'player', hull: 'command', x: 270, y: 800, angle: 0, callsign: 'CMD-3' },
      { team: 'player', hull: 'spoofer', x: 540, y: 540, angle: 0, callsign: 'MIRAGE-1' },
      { team: 'player', hull: 'spoofer', x: 540, y: 1060, angle: 0, callsign: 'MIRAGE-2' },
      { team: 'player', hull: 'corvette', x: 460, y: 680, angle: 0, callsign: 'LONG-1' },
      { team: 'player', hull: 'corvette', x: 460, y: 920, angle: 0, callsign: 'LONG-2' },
      { team: 'player', hull: 'interceptor', x: 610, y: 800, angle: 0, callsign: 'DART-1' },
      { team: 'player', hull: 'frigate', x: 500, y: 800, angle: 0, callsign: 'AEGIS' },
      { team: 'player', hull: 'scout', x: 610, y: 390, angle: 0, callsign: 'WRAITH', buoys: 2 },
      // Enemy fleet
      { team: 'enemy', hull: 'command', x: 2130, y: 800, angle: Math.PI, callsign: 'CORE-3' },
      { team: 'enemy', hull: 'spoofer', x: 1860, y: 520, angle: Math.PI, callsign: 'SHADE-1' },
      { team: 'enemy', hull: 'spoofer', x: 1860, y: 1080, angle: Math.PI, callsign: 'SHADE-2' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 690, angle: Math.PI, callsign: 'BULWARK-1' },
      { team: 'enemy', hull: 'frigate', x: 1840, y: 910, angle: Math.PI, callsign: 'BULWARK-2' },
      { team: 'enemy', hull: 'interceptor', x: 1740, y: 440, angle: Math.PI, callsign: 'SCYTHE-1' },
      { team: 'enemy', hull: 'interceptor', x: 1740, y: 1160, angle: Math.PI, callsign: 'SCYTHE-2' },
      { team: 'enemy', hull: 'corvette', x: 1940, y: 800, angle: Math.PI, callsign: 'JAVELIN' },
    ],
  },

  // ==========================================================================
  // SECTOR 4 — THE ION CURTAIN (Shifting ion storms + central gravity well)
  // ==========================================================================
  {
    id: 'sector-4',
    index: 4,
    title: 'The Ion Curtain',
    subtitle: 'Storm Interference & Gravity Anomaly',
    briefing:
      'Three shifting ion storm fronts sweep across the mid-field, periodically blacking out radio links between your relay and forward squadrons. A dense binary moonlet at the center bends ballistic projectile arcs while radio waves pass straight through.',
    tacticalHint:
      'Open Autonomous Doctrines [D] early so your squads kite, focus heavy hulls, and fall back smartly while ion storms sever communications. Time railgun volleys to curve around the gravity anomaly.',
    width: 2400,
    height: 1600,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 0,
    difficulty: 'tactical',
    seed: 404,
    asteroids: [
      { x: 860, y: 310, radius: 68, ferrous: true },
      { x: 1540, y: 1290, radius: 68, ferrous: true },
      { x: 880, y: 1290, radius: 60, ferrous: false },
      { x: 1520, y: 310, radius: 60, ferrous: false },
    ],
    ionStorms: [
      {
        x: 960,
        y: 420,
        radius: 145,
        vx: 0,
        vy: 58,
        minX: 900,
        maxX: 1020,
        minY: 220,
        maxY: 1380,
      },
      {
        x: 1200,
        y: 1240,
        radius: 155,
        vx: 0,
        vy: -52,
        minX: 1140,
        maxX: 1260,
        minY: 260,
        maxY: 1340,
      },
      {
        x: 1440,
        y: 680,
        radius: 140,
        vx: 0,
        vy: 64,
        minX: 1380,
        maxX: 1500,
        minY: 220,
        maxY: 1380,
      },
    ],
    gravityWells: [{ x: 1200, y: 800, radius: 250, strength: 240000 }],
    controlPoints: [],
    initialBuoys: [],
    spawns: [
      // Player fleet
      { team: 'player', hull: 'command', x: 270, y: 800, angle: 0, callsign: 'CMD-4' },
      { team: 'player', hull: 'corvette', x: 490, y: 580, angle: 0, callsign: 'ARC-1' },
      { team: 'player', hull: 'corvette', x: 490, y: 1020, angle: 0, callsign: 'ARC-2' },
      { team: 'player', hull: 'frigate', x: 530, y: 800, angle: 0, callsign: 'SHIELD' },
      { team: 'player', hull: 'interceptor', x: 610, y: 660, angle: 0, callsign: 'PULSE-1' },
      { team: 'player', hull: 'interceptor', x: 610, y: 940, angle: 0, callsign: 'PULSE-2' },
      { team: 'player', hull: 'scout', x: 560, y: 400, angle: 0, callsign: 'PROBE-4', buoys: 2 },
      { team: 'player', hull: 'spoofer', x: 560, y: 1200, angle: 0, callsign: 'VEIL' },
      // Enemy fleet
      { team: 'enemy', hull: 'command', x: 2130, y: 800, angle: Math.PI, callsign: 'CORE-4' },
      { team: 'enemy', hull: 'corvette', x: 1910, y: 580, angle: Math.PI, callsign: 'LANCE-1' },
      { team: 'enemy', hull: 'corvette', x: 1910, y: 1020, angle: Math.PI, callsign: 'LANCE-2' },
      { team: 'enemy', hull: 'frigate', x: 1870, y: 800, angle: Math.PI, callsign: 'BASTION' },
      { team: 'enemy', hull: 'interceptor', x: 1790, y: 660, angle: Math.PI, callsign: 'NOVA-1' },
      { team: 'enemy', hull: 'interceptor', x: 1790, y: 940, angle: Math.PI, callsign: 'NOVA-2' },
      { team: 'enemy', hull: 'scout', x: 1840, y: 400, angle: Math.PI, callsign: 'EYE-4', buoys: 2 },
      { team: 'enemy', hull: 'spoofer', x: 1840, y: 1200, angle: Math.PI, callsign: 'GHOST' },
    ],
  },

  // ==========================================================================
  // SECTOR 5 — THREE-POINT LOCK (Wide 3000x1800 control-point race)
  // ==========================================================================
  {
    id: 'sector-5',
    index: 5,
    title: 'Three-Point Lock',
    subtitle: 'Deep-Space Transponder Race',
    briefing:
      'Three deep-space transponders—ALPHA, BRAVO, and GAMMA—anchor this 3000u expanse where cross-arena signals take up to nine seconds. Both commanders start with two forward Relay Hubs to route orders around flanking iron masses.',
    tacticalHint:
      'Capture and hold 2 of 3 Transponders for 45 seconds to win. Defend your forward Relay Hubs and push Scouts ahead to shorten telemetry loops on contested points.',
    width: 3000,
    height: 1800,
    victoryMode: 'control_points',
    controlHoldTargetSec: 45,
    difficulty: 'tactical',
    seed: 505,
    asteroids: [
      { x: 1180, y: 580, radius: 92, ferrous: true },
      { x: 1180, y: 1220, radius: 92, ferrous: true },
      { x: 1820, y: 580, radius: 92, ferrous: true },
      { x: 1820, y: 1220, radius: 92, ferrous: true },
      { x: 1500, y: 620, radius: 52, ferrous: false },
      { x: 1500, y: 1180, radius: 52, ferrous: false },
    ],
    ionStorms: [],
    gravityWells: [],
    controlPoints: [
      { id: 'cp-alpha', name: 'ALPHA', x: 1500, y: 340, radius: 130 },
      { id: 'cp-bravo', name: 'BRAVO', x: 1500, y: 900, radius: 135 },
      { id: 'cp-gamma', name: 'GAMMA', x: 1500, y: 1460, radius: 130 },
    ],
    initialBuoys: [
      { team: 'player', x: 960, y: 460 },
      { team: 'player', x: 960, y: 1340 },
      { team: 'enemy', x: 2040, y: 460 },
      { team: 'enemy', x: 2040, y: 1340 },
    ],
    spawns: [
      // Player fleet
      { team: 'player', hull: 'command', x: 260, y: 900, angle: 0, callsign: 'CMD-5' },
      { team: 'player', hull: 'scout', x: 580, y: 440, angle: 0, callsign: 'PATH-1', buoys: 2 },
      { team: 'player', hull: 'scout', x: 580, y: 1360, angle: 0, callsign: 'PATH-2', buoys: 2 },
      { team: 'player', hull: 'interceptor', x: 640, y: 620, angle: 0, callsign: 'SWIFT-1' },
      { team: 'player', hull: 'interceptor', x: 640, y: 1180, angle: 0, callsign: 'SWIFT-2' },
      { team: 'player', hull: 'corvette', x: 520, y: 790, angle: 0, callsign: 'SPEAR' },
      { team: 'player', hull: 'frigate', x: 540, y: 1010, angle: 0, callsign: 'ANCHOR-1' },
      { team: 'player', hull: 'frigate', x: 640, y: 900, angle: 0, callsign: 'ANCHOR-2' },
      { team: 'player', hull: 'spoofer', x: 500, y: 540, angle: 0, callsign: 'HAZE' },
      // Enemy fleet
      { team: 'enemy', hull: 'command', x: 2740, y: 900, angle: Math.PI, callsign: 'CORE-5' },
      { team: 'enemy', hull: 'scout', x: 2420, y: 440, angle: Math.PI, callsign: 'SEEK-1', buoys: 2 },
      { team: 'enemy', hull: 'scout', x: 2420, y: 1360, angle: Math.PI, callsign: 'SEEK-2', buoys: 2 },
      { team: 'enemy', hull: 'interceptor', x: 2360, y: 620, angle: Math.PI, callsign: 'BOLT-1' },
      { team: 'enemy', hull: 'interceptor', x: 2360, y: 1180, angle: Math.PI, callsign: 'BOLT-2' },
      { team: 'enemy', hull: 'corvette', x: 2480, y: 790, angle: Math.PI, callsign: 'SPIKE' },
      { team: 'enemy', hull: 'frigate', x: 2460, y: 1010, angle: Math.PI, callsign: 'WALL-1' },
      { team: 'enemy', hull: 'frigate', x: 2360, y: 900, angle: Math.PI, callsign: 'WALL-2' },
      { team: 'enemy', hull: 'spoofer', x: 2500, y: 1260, angle: Math.PI, callsign: 'MIST' },
    ],
  },

  // ==========================================================================
  // SECTOR 6 — COMMAND & CONQUER: RELATIVISTIC (Full Admiral fleet showdown)
  // ==========================================================================
  {
    id: 'sector-6',
    index: 6,
    title: 'Command & Conquer: Relativistic',
    subtitle: 'Full Fleet Showdown',
    briefing:
      'Every hull class, every tactic, every law of physics converges here. An Admiral-tier enemy Commander fields its own Relay Buoys, Spoofer Drones, and combined-arms strike groups across a ferrous belt warped by a central gravity anomaly and drifting ion storm.',
    tacticalHint:
      'Pause with [Space] to read uncertainty cones, stage decoys through Radio Shadows, program resilient Doctrines [D], and unleash a Synchronized Strike (Shift+Click) to overwhelm enemy point defense.',
    width: 2600,
    height: 1700,
    victoryMode: 'destroy_command',
    controlHoldTargetSec: 0,
    difficulty: 'admiral',
    seed: 606,
    asteroids: [
      { x: 1020, y: 420, radius: 105, ferrous: true },
      { x: 1580, y: 1280, radius: 105, ferrous: true },
      { x: 1020, y: 1280, radius: 95, ferrous: true },
      { x: 1580, y: 420, radius: 95, ferrous: true },
      { x: 1300, y: 240, radius: 64, ferrous: false },
      { x: 1300, y: 1460, radius: 64, ferrous: false },
      { x: 820, y: 850, radius: 70, ferrous: true },
      { x: 1780, y: 850, radius: 70, ferrous: true },
    ],
    ionStorms: [
      {
        x: 1300,
        y: 560,
        radius: 150,
        vx: 0,
        vy: 48,
        minX: 1180,
        maxX: 1420,
        minY: 260,
        maxY: 1440,
      },
    ],
    gravityWells: [{ x: 1300, y: 850, radius: 260, strength: 260000 }],
    controlPoints: [],
    initialBuoys: [
      { team: 'player', x: 760, y: 260 },
      { team: 'enemy', x: 1840, y: 1440 },
    ],
    spawns: [
      // Player fleet (all 5 combat hull classes)
      { team: 'player', hull: 'command', x: 270, y: 850, angle: 0, callsign: 'CMD-6' },
      { team: 'player', hull: 'scout', x: 550, y: 340, angle: 0, callsign: 'HAWK-1', buoys: 2 },
      { team: 'player', hull: 'scout', x: 550, y: 1360, angle: 0, callsign: 'HAWK-2', buoys: 2 },
      { team: 'player', hull: 'spoofer', x: 490, y: 560, angle: 0, callsign: 'PHANTOM-1' },
      { team: 'player', hull: 'spoofer', x: 490, y: 1140, angle: 0, callsign: 'PHANTOM-2' },
      { team: 'player', hull: 'corvette', x: 430, y: 690, angle: 0, callsign: 'RAIL-1' },
      { team: 'player', hull: 'corvette', x: 430, y: 1010, angle: 0, callsign: 'RAIL-2' },
      { team: 'player', hull: 'frigate', x: 530, y: 740, angle: 0, callsign: 'TITAN-1' },
      { team: 'player', hull: 'frigate', x: 530, y: 960, angle: 0, callsign: 'TITAN-2' },
      { team: 'player', hull: 'interceptor', x: 610, y: 480, angle: 0, callsign: 'BLADE-1' },
      { team: 'player', hull: 'interceptor', x: 610, y: 1220, angle: 0, callsign: 'BLADE-2' },
      // Enemy fleet (mirrored full fleet)
      { team: 'enemy', hull: 'command', x: 2330, y: 850, angle: Math.PI, callsign: 'CORE-6' },
      { team: 'enemy', hull: 'scout', x: 2050, y: 340, angle: Math.PI, callsign: 'VULTURE-1', buoys: 2 },
      { team: 'enemy', hull: 'scout', x: 2050, y: 1360, angle: Math.PI, callsign: 'VULTURE-2', buoys: 2 },
      { team: 'enemy', hull: 'spoofer', x: 2110, y: 560, angle: Math.PI, callsign: 'SPECTRE-1' },
      { team: 'enemy', hull: 'spoofer', x: 2110, y: 1140, angle: Math.PI, callsign: 'SPECTRE-2' },
      { team: 'enemy', hull: 'corvette', x: 2170, y: 690, angle: Math.PI, callsign: 'REAPER-1' },
      { team: 'enemy', hull: 'corvette', x: 2170, y: 1010, angle: Math.PI, callsign: 'REAPER-2' },
      { team: 'enemy', hull: 'frigate', x: 2070, y: 740, angle: Math.PI, callsign: 'WARDEN-1' },
      { team: 'enemy', hull: 'frigate', x: 2070, y: 960, angle: Math.PI, callsign: 'WARDEN-2' },
      { team: 'enemy', hull: 'interceptor', x: 1990, y: 480, angle: Math.PI, callsign: 'SHARK-1' },
      { team: 'enemy', hull: 'interceptor', x: 1990, y: 1220, angle: Math.PI, callsign: 'SHARK-2' },
    ],
  },
];

// ============================================================================
// HELPERS
// ============================================================================

export function getSectorById(id: string): SectorConfig | undefined {
  return CAMPAIGN_SECTORS.find((sector) => sector.id === id);
}

const COMBAT_HULLS: HullClass[] = ['scout', 'interceptor', 'corvette', 'frigate', 'spoofer'];

const HULL_WEIGHTS: Record<Exclude<HullClass, 'command'>, number> = {
  scout: 1.0,
  interceptor: 2.3,
  corvette: 2.2,
  frigate: 2.1,
  spoofer: 1.15,
};

const HULL_MAX_COUNT: Record<Exclude<HullClass, 'command'>, number> = {
  scout: 2,
  interceptor: 4,
  corvette: 3,
  frigate: 3,
  spoofer: 2,
};

const MIN_HULL_COST = Math.min(...COMBAT_HULLS.map((h) => HULL_SPECS[h].pointCost));
const MAX_COMBAT_SQUADS = 12;

function createRng(seed: number) {
  let state = (seed | 0) || 1;
  return {
    next(): number {
      const step = nextRand(state);
      state = step.nextState;
      return step.value;
    },
    range(min: number, max: number): number {
      return min + (max - min) * this.next();
    },
    int(min: number, maxInclusive: number): number {
      return min + Math.floor(this.next() * (maxInclusive - min + 1));
    },
  };
}

function buildFleetComposition(fleetPoints: number, rng: ReturnType<typeof createRng>): HullClass[] {
  const roster: HullClass[] = ['scout'];
  const counts: Record<Exclude<HullClass, 'command'>, number> = {
    scout: 1,
    interceptor: 0,
    corvette: 0,
    frigate: 0,
    spoofer: 0,
  };

  let remaining = Math.max(0, fleetPoints - HULL_SPECS.scout.pointCost);

  while (remaining >= MIN_HULL_COST && roster.length < MAX_COMBAT_SQUADS) {
    const affordable = COMBAT_HULLS.filter(
      (h): h is Exclude<HullClass, 'command'> =>
        h !== 'command' &&
        HULL_SPECS[h].pointCost <= remaining &&
        counts[h] < HULL_MAX_COUNT[h],
    );

    if (affordable.length === 0) break;

    let totalWeight = 0;
    for (const hull of affordable) {
      // Slightly boost hulls not yet represented for a balanced combined-arms mix
      const diversityBoost = counts[hull] === 0 ? 1.45 : 1.0;
      totalWeight += HULL_WEIGHTS[hull] * diversityBoost;
    }

    let pickRoll = rng.next() * totalWeight;
    let chosen: Exclude<HullClass, 'command'> = affordable[0];
    for (const hull of affordable) {
      const diversityBoost = counts[hull] === 0 ? 1.45 : 1.0;
      pickRoll -= HULL_WEIGHTS[hull] * diversityBoost;
      if (pickRoll <= 0) {
        chosen = hull;
        break;
      }
    }

    roster.push(chosen);
    counts[chosen] += 1;
    remaining -= HULL_SPECS[chosen].pointCost;
  }

  return roster;
}

function buildSymmetricSpawns(
  roster: HullClass[],
  width: number,
  height: number,
  playerRelay: { x: number; y: number },
  enemyRelay: { x: number; y: number },
): SectorSpawnSpec[] {
  const spawns: SectorSpawnSpec[] = [
    { team: 'player', hull: 'command', x: playerRelay.x, y: playerRelay.y, angle: 0, callsign: 'CMD-1' },
    { team: 'enemy', hull: 'command', x: enemyRelay.x, y: enemyRelay.y, angle: Math.PI, callsign: 'CORE-1' },
  ];

  // Order combat hulls front-to-back so heavier lines anchor mid-column while fast wings flank out
  const roleOrder: Record<HullClass, number> = {
    command: 0,
    corvette: 1,
    frigate: 2,
    spoofer: 3,
    interceptor: 4,
    scout: 5,
  };
  const ordered = [...roster].sort((a, b) => roleOrder[a] - roleOrder[b]);

  const maxPerCol = ordered.length <= 5 ? 5 : Math.ceil(ordered.length / 2);
  const colCount = Math.ceil(ordered.length / maxPerCol);
  const halfHeightSpan = Math.min(height * 0.36, 560);
  const minY = Math.max(180, height / 2 - halfHeightSpan);
  const maxY = Math.min(height - 180, height / 2 + halfHeightSpan);

  const playerCallsignCount: Partial<Record<HullClass, number>> = {};
  const enemyCallsignCount: Partial<Record<HullClass, number>> = {};

  for (let i = 0; i < ordered.length; i++) {
    const hull = ordered[i];
    const col = Math.floor(i / maxPerCol);
    const row = i % maxPerCol;
    const rowsInThisCol = Math.min(maxPerCol, ordered.length - col * maxPerCol);

    const t = rowsInThisCol === 1 ? 0.5 : row / (rowsInThisCol - 1);
    const y = Math.round(minY + t * (maxY - minY));

    // Gently arc columns ahead of the Command Relay
    const arcPull = Math.abs(t - 0.5) * 2 * 55;
    const baseColX =
      colCount === 1
        ? 500
        : 440 + col * Math.min(130, 190 / Math.max(1, colCount - 1));
    const px = Math.round(baseColX + arcPull);
    const ex = Math.round(width - px);

    playerCallsignCount[hull] = (playerCallsignCount[hull] ?? 0) + 1;
    enemyCallsignCount[hull] = (enemyCallsignCount[hull] ?? 0) + 1;

    const short = HULL_SPECS[hull].shortLabel;
    const buoys = hull === 'scout' ? 2 : undefined;

    spawns.push({
      team: 'player',
      hull,
      x: px,
      y,
      angle: 0,
      callsign: `${short}-${playerCallsignCount[hull]}`,
      buoys,
    });
    spawns.push({
      team: 'enemy',
      hull,
      x: ex,
      y,
      angle: Math.PI,
      callsign: `E-${short}-${enemyCallsignCount[hull]}`,
      buoys,
    });
  }

  return spawns;
}

// ============================================================================
// SEEDED PROCEDURAL SKIRMISH GENERATOR
// ============================================================================

export function generateSkirmishSector(options: SkirmishOptions): SectorConfig {
  const rng = createRng(options.seed);
  const isControl = options.victoryMode === 'control_points';
  const width = isControl ? 2800 : 2400;
  const height = isControl ? 1700 : 1600;
  const centerX = width / 2;
  const centerY = height / 2;

  const playerRelay = { x: 270, y: centerY };
  const enemyRelay = { x: width - 270, y: centerY };

  // Control points for domination mode
  const controlPoints = isControl
    ? [
        { id: 'cp-alpha', name: 'ALPHA', x: centerX, y: 320, radius: 130 },
        { id: 'cp-bravo', name: 'BRAVO', x: centerX, y: centerY, radius: 135 },
        { id: 'cp-gamma', name: 'GAMMA', x: centerX, y: height - 320, radius: 130 },
      ]
    : [];

  // Optional central gravity well
  const gravityWells = options.includeGravityWell
    ? [
        {
          x: centerX,
          y: centerY,
          radius: Math.round(rng.range(220, 270)),
          strength: Math.round(rng.range(220000, 280000)),
        },
      ]
    : [];

  // Optional moving ion storms oscillating across mid-field
  const ionStorms: SectorConfig['ionStorms'] = [];
  if (options.includeIonStorms) {
    const stormCount = rng.int(2, 3);
    const bandWidth = width * 0.24;
    const startX = centerX - bandWidth / 2;
    for (let i = 0; i < stormCount; i++) {
      const frac = stormCount === 1 ? 0.5 : i / (stormCount - 1);
      const sx = Math.round(startX + frac * bandWidth);
      const radius = Math.round(rng.range(130, 155));
      const sy = Math.round(rng.range(radius + 140, height - radius - 140));
      const speed = rng.range(44, 66) * (i % 2 === 0 ? 1 : -1);
      ionStorms.push({
        x: sx,
        y: sy,
        radius,
        vx: 0,
        vy: Math.round(speed),
        minX: sx - 55,
        maxX: sx + 55,
        minY: radius + 90,
        maxY: height - radius - 90,
      });
    }
  }

  // Symmetrical asteroid belt obeying spawn, relay, control-point, and gravity clearance
  const densityRange: [number, number] =
    options.asteroidDensity === 'low'
      ? [4, 6]
      : options.asteroidDensity === 'high'
        ? [14, 18]
        : [8, 12];
  const targetTotal = rng.int(densityRange[0], densityRange[1]);
  const asteroids: SectorConfig['asteroids'] = [];

  const isHighDensity = options.asteroidDensity === 'high';
  const minRockGap = isHighDensity ? 38 : 52;

  const canPlaceAsteroid = (x: number, y: number, radius: number): boolean => {
    if (x < 680 + radius || x > width - 680 - radius) return false;
    if (y < radius + 90 || y > height - radius - 90) return false;

    // Keep >= 260u clear around player & enemy Command Relays
    if (dist(x, y, playerRelay.x, playerRelay.y) < 260 + radius) return false;
    if (dist(x, y, enemyRelay.x, enemyRelay.y) < 260 + radius) return false;

    for (const well of gravityWells) {
      if (dist(x, y, well.x, well.y) < well.radius + radius + 95) return false;
    }
    for (const cp of controlPoints) {
      if (dist(x, y, cp.x, cp.y) < cp.radius + radius + 75) return false;
    }
    for (const other of asteroids) {
      if (dist(x, y, other.x, other.y) < other.radius + radius + minRockGap) return false;
    }
    return true;
  };

  // Optional centered rock when target count is odd and center is unoccupied
  if (targetTotal % 2 === 1 && !options.includeGravityWell && !isControl) {
    const cRadius = Math.round(rng.range(90, 140));
    if (canPlaceAsteroid(centerX, centerY, cRadius)) {
      asteroids.push({
        x: centerX,
        y: centerY,
        radius: cRadius,
        ferrous: rng.next() < 0.75,
      });
    }
  }

  let attempts = 0;
  const maxAttempts = 600;
  while (asteroids.length + 1 < targetTotal && attempts < maxAttempts) {
    attempts += 1;
    const ferrous = rng.next() < 0.6;
    const radius = Math.round(
      isHighDensity
        ? ferrous
          ? rng.range(48, 92)
          : rng.range(34, 64)
        : ferrous
          ? rng.range(58, 114)
          : rng.range(42, 78),
    );
    const ax = Math.round(rng.range(680 + radius, width - 680 - radius));
    const ay = Math.round(rng.range(radius + 95, height - radius - 95));
    const bx = width - ax;
    const by = height - ay;

    // Avoid overlapping its own mirrored twin
    if (dist(ax, ay, bx, by) < radius * 2 + minRockGap) continue;
    if (!canPlaceAsteroid(ax, ay, radius) || !canPlaceAsteroid(bx, by, radius)) continue;

    asteroids.push({ x: ax, y: ay, radius, ferrous });
    asteroids.push({ x: bx, y: by, radius, ferrous });
  }

  const fleetRoster = buildFleetComposition(options.fleetPoints, rng);
  const spawns = buildSymmetricSpawns(fleetRoster, width, height, playerRelay, enemyRelay);

  const densityLabel =
    options.asteroidDensity.charAt(0).toUpperCase() + options.asteroidDensity.slice(1);
  const modeLabel = isControl ? 'Control Points' : 'Elimination';
  const extras: string[] = [];
  if (options.includeIonStorms) extras.push('ion storms');
  if (options.includeGravityWell) extras.push('gravity anomaly');
  const hazardClause = extras.length > 0 ? ` with ${extras.join(' and ')}` : '';

  return {
    id: `skirmish-${options.seed >>> 0}`,
    index: 0,
    title: `Skirmish #${Math.abs(options.seed | 0) % 10000}`,
    subtitle: `${modeLabel} · ${densityLabel} Belt`,
    briefing: `Procedural symmetrical engagement (${options.fleetPoints} pts per side, ${options.difficulty.toUpperCase()} AI)${hazardClause}. Obey the speed of light and out-predict your rival commander.`,
    tacticalHint: isControl
      ? 'Hold 2 of 3 Transponders (ALPHA, BRAVO, GAMMA) for 45 seconds. Use Scout Relay Buoys to cut cross-map signal latency.'
      : 'Use Radio Shadows, Spoofer decoys, and Synchronized Strikes (Shift+Click) to destroy the enemy Command Core.',
    width,
    height,
    victoryMode: options.victoryMode,
    controlHoldTargetSec: isControl ? 45 : 0,
    difficulty: options.difficulty,
    seed: options.seed,
    asteroids,
    ionStorms,
    gravityWells,
    controlPoints,
    initialBuoys: [],
    spawns,
  };
}
