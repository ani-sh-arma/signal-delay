export type Team = 'player' | 'enemy';

export type HullClass =
  | 'command'
  | 'scout'
  | 'interceptor'
  | 'corvette'
  | 'frigate'
  | 'spoofer';

export type EngageDoctrine = 'aggro_nearest' | 'focus_heavy' | 'hold_fire';
export type EvasionDoctrine = 'orbit_optimal' | 'kite_low_shield' | 'dive_cover';
export type ContingencyDoctrine = 'return_on_loss' | 'decoy_burnout' | 'hold_position';

export interface DoctrineConfig {
  engage: EngageDoctrine;
  evasion: EvasionDoctrine;
  contingency: ContingencyDoctrine;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface HullSpec {
  hull: HullClass;
  label: string;
  shortLabel: string;
  role: string;
  squadSize: number;
  radius: number;
  mass: number;
  thrust: number;
  maxSpeed: number;
  turnRate: number; // rad/s
  linearDamping: number;
  maxHp: number;
  maxShield: number;
  shieldRegen: number; // per sec after delay
  weaponRange: number;
  optimalRange: number;
  weaponCooldown: number; // sec
  weaponDamage: number;
  projectileKind: ProjectileKind | null;
  projectileSpeed: number;
  thermalBase: number; // 0..1
  buoyCapacity: number;
  hasFlakCone: boolean;
  flakRange: number;
  flakArc: number; // half-angle rad
  hasSpoofer: boolean;
  spooferCooldown: number;
  pointCost: number;
}

export type ProjectileKind = 'rail' | 'plasma' | 'missile' | 'flak';

export type OrderKind =
  | 'move'
  | 'attack_corridor'
  | 'intercept'
  | 'deploy_buoy'
  | 'activate_spoofer'
  | 'set_doctrine'
  | 'hold';

export interface OrderPayload {
  kind: OrderKind;
  targetPos?: Vec2;
  corridorDir?: Vec2; // normalized firing vector for attack_corridor
  targetEntityId?: string;
  doctrine?: Partial<DoctrineConfig>;
  append?: boolean;
}

export interface ShipOrderState {
  kind: OrderKind;
  targetPos?: Vec2;
  corridorDir?: Vec2;
  targetEntityId?: string;
  waypoints: Vec2[];
  issuedAtTick: number;
}

export interface Ship {
  id: string;
  squadId: string;
  team: Team;
  hull: HullClass;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angularVel: number;
  radius: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  shieldRegenDelay: number;
  alive: boolean;
  doctrine: DoctrineConfig;
  order: ShipOrderState | null;
  weaponCooldown: number;
  flakCooldown: number;
  abilityCooldown: number;
  buoysRemaining: number;
  lastSignalTick: number;
  signalLostSec: number;
  inRadioShadow: boolean;
  lastKnownRelayPos: Vec2;
  thermalSignature: number;
  flakConeAngle: number;
  targetId: string | null;
  decoyUsed: boolean;
  formationOffset: Vec2;
}

export interface Squad {
  id: string;
  name: string;
  callsign: string;
  team: Team;
  hull: HullClass;
  shipIds: string[];
  doctrine: DoctrineConfig;
  hotkey: number; // 1..9, 0 = none
  lastOrderSummary: string;
}

export interface RelayBuoy {
  id: string;
  team: Team;
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  deployProgress: number; // 0..1 (active when >= 1)
  active: boolean;
  relayFlash: number; // visual flash 0..1 when bouncing a pulse
}

export interface Asteroid {
  id: string;
  x: number;
  y: number;
  radius: number;
  ferrous: boolean; // blocks radio signals
  vertices: Vec2[]; // local polygon vertices
  rotation: number;
}

export interface IonStorm {
  id: string;
  x: number;
  y: number;
  radius: number;
  vx: number;
  vy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  pulsePhase: number;
  intensity: number; // 0..1; blocks radio when > 0.35
}

export interface GravityWell {
  id: string;
  x: number;
  y: number;
  radius: number;
  strength: number; // gravitational parameter GM
  spinPhase: number;
}

export interface ControlPoint {
  id: string;
  name: string;
  x: number;
  y: number;
  radius: number;
  owner: Team | 'neutral';
  captureProgress: number; // -1 (enemy) to +1 (player)
}

export interface Projectile {
  id: string;
  team: Team;
  kind: ProjectileKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  damage: number;
  radius: number;
  ttl: number;
  maxTtl: number;
  targetId: string | null;
  sourceShipId: string;
  alive: boolean;
}

export interface SpooferGhost {
  id: string;
  team: Team; // deploying team (fools the opposing team)
  sourceShipId: string;
  hull: HullClass;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  ttl: number;
  maxTtl: number;
  alive: boolean;
}

export interface CommandPacket {
  id: string;
  team: Team;
  squadId: string;
  issuedTick: number;
  releaseTick: number; // >= issuedTick; supports Synchronized Strike stagger!
  hops: Vec2[]; // [relay, ...buoys, predictedTargetPos]
  currentHop: number;
  wavefrontRadius: number; // expands from hops[currentHop] at SIGNAL_SPEED
  maxHopRadius: number; // distance to next hop or squad bound
  deliveredShipIds: string[];
  order: OrderPayload;
  delivered: boolean;
  blocked: boolean;
  blockedPos?: Vec2;
  estimatedArrivalTick: number;
  synchronizedGroupId?: string;
}

export type SimEventKind =
  | 'order_sent'
  | 'order_received'
  | 'order_blocked'
  | 'relay_bounce'
  | 'rail_fire'
  | 'plasma_fire'
  | 'missile_fire'
  | 'flak_intercept'
  | 'hit'
  | 'explosion'
  | 'buoy_deployed'
  | 'spoofer_activated'
  | 'shadow_enter'
  | 'shadow_exit';

export interface SimEvent {
  id: number;
  tick: number;
  kind: SimEventKind;
  team: Team;
  x: number;
  y: number;
  angle?: number;
  magnitude?: number;
  entityId?: string;
  label?: string;
}

export interface ShipSnapshot {
  id: string;
  squadId: string;
  team: Team;
  hull: HullClass;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  alive: boolean;
  thermalSignature: number;
  flakConeAngle: number;
  inRadioShadow: boolean;
  buoysRemaining: number;
  orderTargetX: number | null;
  orderTargetY: number | null;
}

export interface ProjectileSnapshot {
  id: string;
  team: Team;
  kind: ProjectileKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
}

export interface BuoySnapshot {
  id: string;
  team: Team;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  active: boolean;
}

export interface GhostSnapshot {
  id: string;
  team: Team;
  hull: HullClass;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  ttl: number;
}

export interface PacketSnapshot {
  id: string;
  team: Team;
  squadId: string;
  originX: number;
  originY: number;
  targetX: number;
  targetY: number;
  wavefrontRadius: number;
  delivered: boolean;
  blocked: boolean;
  hops: Vec2[];
  currentHop: number;
}

export interface WorldSnapshot {
  tick: number;
  time: number;
  ships: ShipSnapshot[];
  projectiles: ProjectileSnapshot[];
  buoys: BuoySnapshot[];
  ghosts: GhostSnapshot[];
  packets: PacketSnapshot[];
  controlPoints: Array<{
    id: string;
    owner: Team | 'neutral';
    captureProgress: number;
  }>;
  ionStorms: Array<{
    id: string;
    x: number;
    y: number;
    radius: number;
    intensity: number;
  }>;
}

export interface RelayPathResult {
  reachable: boolean;
  hops: Vec2[];
  totalDistance: number;
  delaySeconds: number;
  hopCount: number; // 1 = direct, 2+ = via buoy(s)
  blockedBy?: 'asteroid' | 'ion_storm' | 'no_relay';
  blockPoint?: Vec2;
}

export interface PerceivedShip {
  id: string;
  squadId: string;
  team: Team;
  hull: HullClass;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  signalAgeSec: number;
  inRadioShadow: boolean;
  stale: boolean; // true if currently occluded and showing last known contact
  uncertaintyRadius: number;
  coneAngle: number; // velocity direction for uncertainty cone
  coneSpread: number; // half-angle of uncertainty cone
  coneLength: number;
  isGhost: boolean; // true if spoofer phantom (hidden from enemy logic, shown only to owner or Ground Truth)
  thermalSignature: number;
  flakConeAngle: number;
  buoysRemaining: number;
  hopCount: number;
  orderTarget: Vec2 | null;
}

export interface PerceivedProjectile {
  id: string;
  team: Team;
  kind: ProjectileKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  signalAgeSec: number;
}

export interface PerceivedPacket {
  id: string;
  team: Team;
  squadId: string;
  originX: number;
  originY: number;
  targetX: number;
  targetY: number;
  wavefrontRadius: number;
  hops: Vec2[];
  currentHop: number;
  signalAgeSec: number;
  blocked: boolean;
  delivered: boolean;
}

export interface PerceivedWorld {
  observer: Team;
  tick: number;
  time: number;
  relayPos: Vec2 | null;
  ships: PerceivedShip[];
  projectiles: PerceivedProjectile[];
  buoys: BuoySnapshot[];
  packets: PerceivedPacket[];
  lastKnownContacts: Map<string, PerceivedShip>;
}

export type VictoryMode = 'destroy_command' | 'control_points';

export type Difficulty = 'cadet' | 'tactical' | 'admiral';

export interface SectorSpawnSpec {
  team: Team;
  hull: HullClass;
  x: number;
  y: number;
  angle?: number;
  callsign?: string;
  doctrine?: Partial<DoctrineConfig>;
  buoys?: number;
}

export interface SectorConfig {
  id: string;
  index: number; // 1..6 for campaign, 0 for skirmish
  title: string;
  subtitle: string;
  briefing: string;
  tacticalHint: string;
  width: number;
  height: number;
  victoryMode: VictoryMode;
  controlHoldTargetSec: number;
  difficulty: Difficulty;
  seed: number;
  asteroids: Array<{ x: number; y: number; radius: number; ferrous: boolean }>;
  ionStorms: Array<{
    x: number;
    y: number;
    radius: number;
    vx: number;
    vy: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }>;
  gravityWells: Array<{ x: number; y: number; radius: number; strength: number }>;
  controlPoints: Array<{ id: string; name: string; x: number; y: number; radius: number }>;
  initialBuoys: Array<{ team: Team; x: number; y: number }>;
  spawns: SectorSpawnSpec[];
}

export interface SkirmishOptions {
  seed: number;
  difficulty: Difficulty;
  fleetPoints: number;
  victoryMode: VictoryMode;
  asteroidDensity: 'low' | 'medium' | 'high';
  includeIonStorms: boolean;
  includeGravityWell: boolean;
}

export interface MatchStats {
  ordersIssuedPlayer: number;
  ordersIssuedEnemy: number;
  avgPlayerDelaySec: number;
  totalPlayerDelayAcc: number;
  buoysDeployedPlayer: number;
  spoofersActivatedPlayer: number;
  enemyFooledBySpooferCount: number;
  damageDealtPlayer: number;
  damageTakenPlayer: number;
  shipsLostPlayer: number;
  shipsDestroyedEnemy: number;
}

export type MatchOutcome = 'playing' | 'victory' | 'defeat';

export interface ReplayFrame {
  snapshot: WorldSnapshot;
  events: SimEvent[];
}

export interface WorldState {
  sector: SectorConfig;
  tick: number;
  time: number;
  width: number;
  height: number;
  rngState: number;
  nextEntityNum: number;
  nextEventId: number;
  ships: Ship[];
  squads: Squad[];
  buoys: RelayBuoy[];
  asteroids: Asteroid[];
  ionStorms: IonStorm[];
  gravityWells: GravityWell[];
  controlPoints: ControlPoint[];
  projectiles: Projectile[];
  ghosts: SpooferGhost[];
  packets: CommandPacket[];
  recentEvents: SimEvent[];
  // Ring buffer of 900 snapshots (15s at 60Hz) for exact light-delay telemetry
  historyRing: Array<WorldSnapshot | null>;
  historyHead: number;
  historyCount: number;
  // Last-known contact memory per team for entities that duck into radio shadow
  lastKnownPlayer: Map<string, PerceivedShip>;
  lastKnownEnemy: Map<string, PerceivedShip>;
  // Control point hold timers
  controlHoldPlayerSec: number;
  controlHoldEnemySec: number;
  // Match status & stats
  outcome: MatchOutcome;
  outcomeReason: string;
  stats: MatchStats;
  // Post-match replay archive (sampled every 6 ticks = 10 Hz)
  replayArchive: ReplayFrame[];
  // Enemy AI internal cooldown state
  aiNextThinkTick: number;
  aiPhase: number;
}

// ============================================================================
// SIMULATION CONSTANTS
// ============================================================================

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const SIGNAL_SPEED = 220; // world units / sec (c)
export const RAIL_SPEED = SIGNAL_SPEED * 0.6; // 0.6c = 132 u/s
export const HISTORY_FRAMES = 900; // 15 seconds at 60 Hz
export const LOCAL_BUBBLE_RADIUS = 180;
export const REPLAY_SAMPLE_STRIDE = 6; // 10 Hz replay archive
export const MAX_TELEMETRY_AGE_SEC = 14.9;
export const RADIO_SHADOW_MEMORY_SEC = 12;

export const DEFAULT_DOCTRINE: DoctrineConfig = {
  engage: 'aggro_nearest',
  evasion: 'orbit_optimal',
  contingency: 'return_on_loss',
};

export const HULL_SPECS: Record<HullClass, HullSpec> = {
  command: {
    hull: 'command',
    label: 'Command Relay',
    shortLabel: 'CMD',
    role: 'Armored Fleet Command & Signal Origin',
    squadSize: 1,
    radius: 30,
    mass: 1000,
    thrust: 0,
    maxSpeed: 0,
    turnRate: 0.4,
    linearDamping: 5,
    maxHp: 900,
    maxShield: 450,
    shieldRegen: 14,
    weaponRange: 300,
    optimalRange: 220,
    weaponCooldown: 0.75,
    weaponDamage: 18,
    projectileKind: 'plasma',
    projectileSpeed: 210,
    thermalBase: 1.0,
    buoyCapacity: 0,
    hasFlakCone: true,
    flakRange: 170,
    flakArc: Math.PI, // 360 point defense
    hasSpoofer: false,
    spooferCooldown: 0,
    pointCost: 0,
  },
  scout: {
    hull: 'scout',
    label: 'Scout Probe',
    shortLabel: 'SCT',
    role: 'Fast recon & Relay Buoy layer',
    squadSize: 1,
    radius: 10,
    mass: 1.0,
    thrust: 250,
    maxSpeed: 155,
    turnRate: 4.8,
    linearDamping: 1.45,
    maxHp: 75,
    maxShield: 45,
    shieldRegen: 7,
    weaponRange: 200,
    optimalRange: 155,
    weaponCooldown: 0.85,
    weaponDamage: 8,
    projectileKind: 'plasma',
    projectileSpeed: 220,
    thermalBase: 0.35,
    buoyCapacity: 2,
    hasFlakCone: false,
    flakRange: 0,
    flakArc: 0,
    hasSpoofer: false,
    spooferCooldown: 0,
    pointCost: 80,
  },
  interceptor: {
    hull: 'interceptor',
    label: 'Interceptor Wing',
    shortLabel: 'INT',
    role: '3x Swarm Striker & Flanker',
    squadSize: 3,
    radius: 8,
    mass: 0.85,
    thrust: 235,
    maxSpeed: 138,
    turnRate: 5.2,
    linearDamping: 1.55,
    maxHp: 62,
    maxShield: 36,
    shieldRegen: 6,
    weaponRange: 235,
    optimalRange: 165,
    weaponCooldown: 0.52,
    weaponDamage: 12,
    projectileKind: 'plasma',
    projectileSpeed: 250,
    thermalBase: 0.65,
    buoyCapacity: 0,
    hasFlakCone: false,
    flakRange: 0,
    flakArc: 0,
    hasSpoofer: false,
    spooferCooldown: 0,
    pointCost: 130,
  },
  corvette: {
    hull: 'corvette',
    label: 'Rail-Corvette',
    shortLabel: 'RLC',
    role: 'Long-range 0.6c kinetic sniper',
    squadSize: 1,
    radius: 14,
    mass: 2.3,
    thrust: 180,
    maxSpeed: 94,
    turnRate: 2.4,
    linearDamping: 1.3,
    maxHp: 175,
    maxShield: 95,
    shieldRegen: 9,
    weaponRange: 640,
    optimalRange: 500,
    weaponCooldown: 2.45,
    weaponDamage: 62,
    projectileKind: 'rail',
    projectileSpeed: RAIL_SPEED,
    thermalBase: 0.85,
    buoyCapacity: 0,
    hasFlakCone: false,
    flakRange: 0,
    flakArc: 0,
    hasSpoofer: false,
    spooferCooldown: 0,
    pointCost: 160,
  },
  frigate: {
    hull: 'frigate',
    label: 'Aegis Frigate',
    shortLabel: 'AEG',
    role: 'Point-defense flak anchor & brawler',
    squadSize: 1,
    radius: 19,
    mass: 4.5,
    thrust: 185,
    maxSpeed: 64,
    turnRate: 1.5,
    linearDamping: 1.4,
    maxHp: 340,
    maxShield: 210,
    shieldRegen: 15,
    weaponRange: 340,
    optimalRange: 250,
    weaponCooldown: 1.4,
    weaponDamage: 28,
    projectileKind: 'missile',
    projectileSpeed: 125,
    thermalBase: 1.0,
    buoyCapacity: 0,
    hasFlakCone: true,
    flakRange: 145,
    flakArc: Math.PI * 0.34,
    hasSpoofer: false,
    spooferCooldown: 0,
    pointCost: 200,
  },
  spoofer: {
    hull: 'spoofer',
    label: 'Spoofer Drone',
    shortLabel: 'EW',
    role: 'Broadcasts 3 phantom frigates for 10s',
    squadSize: 1,
    radius: 11,
    mass: 1.4,
    thrust: 210,
    maxSpeed: 108,
    turnRate: 3.4,
    linearDamping: 1.5,
    maxHp: 115,
    maxShield: 85,
    shieldRegen: 11,
    weaponRange: 210,
    optimalRange: 180,
    weaponCooldown: 1.2,
    weaponDamage: 9,
    projectileKind: 'plasma',
    projectileSpeed: 210,
    thermalBase: 0.45,
    buoyCapacity: 0,
    hasFlakCone: false,
    flakRange: 0,
    flakArc: 0,
    hasSpoofer: true,
    spooferCooldown: 16,
    pointCost: 140,
  },
};
