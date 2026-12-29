import {
  SIGNAL_SPEED,
  type HullClass,
  type PerceivedShip,
  type SimEvent,
  type SimEventKind,
  type Team,
  type Vec2,
} from '../sim/types';

export type ViewMode = 'commander' | 'truth' | 'dual';

// Palette from REQUIREMENTS.md §6 (Hard-Sci-Fi CIC Naval Chart)
const COLOR_CYAN = '#38BDF8';
const COLOR_MINT = '#34D399';
const COLOR_CRIMSON = '#F43F5E';
const COLOR_AMBER = '#FB923C';
const COLOR_SLATE = '#94A3B8';
const COLOR_CORE = '#F8FAFC';
const COLOR_CYAN_CORE = '#E0F2FE';
const COLOR_BG_OUTLINE = '#060A12';

// Performance caps (keeps frame draw well under 5ms on integrated GPUs)
const MAX_PARTICLES = 350;
const MAX_RINGS = 80;
const MAX_FLASHES = 48;
const MAX_MARKS = 24;
const MAX_CALLOUTS = 24;
const MAX_DELAYED_EVENTS = 256;
const MAX_TRAILS = 96;
const TRAIL_CAPACITY = 28;
const TRAIL_MAX_AGE = 3.2; // seconds
const TRAIL_MIN_DIST_SQ = 3.5 * 3.5;
const TRAIL_MAX_JUMP_SQ = 180 * 180;
const TRAIL_MAX_INTERVAL = 0.14;
const SEEN_ID_RING_SIZE = 512;

const MAX_SHAKE = 9.0;
const SHAKE_DECAY_RATE = 9.5;
const TWO_PI = Math.PI * 2;
const QUARTER_PI = Math.PI * 0.25;

// Particle style tags
const PARTICLE_SPARK = 0; // directional crisp velocity streak
const PARTICLE_SHARD = 1; // tumbling hull debris micro-segment
const PARTICLE_STATIC = 2; // jagged EW / radio-shadow glitch bar
const PARTICLE_PING_DOT = 3; // small glowing beacon / ember dot

// Ring style tags
const RING_CIRCLE = 0; // smooth expanding shockwave or radar ping
const RING_DASHED = 1; // dashed tactical / decoy / shadow ring
const RING_DIAMOND = 2; // rotated diamond relay / buoy pulse
const RING_DOUBLE = 3; // primary + outer harmonic ring (explosions)

// Flash style tags
const FLASH_STAR = 0; // crisp 4-point vector burst + core
const FLASH_LANCE = 1; // directional railgun muzzle lance
const FLASH_FLAK = 2; // tight 6-point point-defense airburst

interface DelayedEventEntry {
  active: boolean;
  triggerTime: number;
  kind: SimEventKind;
  team: Team;
  x: number;
  y: number;
  angle: number;
  hasAngle: boolean;
  magnitude: number;
  entityId: string;
  label: string;
}

interface Particle {
  active: boolean;
  style: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  drag: number;
  length: number;
  width: number;
  angle: number;
  spin: number;
  color: string;
  alpha: number;
}

interface Ring {
  active: boolean;
  style: number;
  x: number;
  y: number;
  age: number;
  life: number;
  startRadius: number;
  endRadius: number;
  lineWidth: number;
  color: string;
  alpha: number;
  rotation: number;
  spin: number;
}

interface Flash {
  active: boolean;
  style: number;
  x: number;
  y: number;
  age: number;
  life: number;
  radius: number;
  angle: number;
  color: string;
  coreColor: string;
  alpha: number;
}

interface TacticalMark {
  active: boolean;
  x: number;
  y: number;
  age: number;
  life: number;
  size: number;
  color: string;
  alpha: number;
}

interface Callout {
  active: boolean;
  x: number;
  y: number;
  vy: number;
  age: number;
  life: number;
  text: string;
  color: string;
  alpha: number;
}

interface ShipTrail {
  active: boolean;
  id: string;
  team: Team;
  hull: HullClass;
  thermal: number;
  xs: Float32Array;
  ys: Float32Array;
  ages: Float32Array;
  head: number; // next write slot
  count: number;
  lastX: number;
  lastY: number;
  timeSincePush: number;
  seenThisFrame: boolean;
  stale: boolean;
  orphanAge: number;
}

function createParticle(): Particle {
  return {
    active: false,
    style: PARTICLE_SPARK,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    age: 0,
    life: 0.4,
    drag: 2.5,
    length: 6,
    width: 1.5,
    angle: 0,
    spin: 0,
    color: COLOR_CYAN,
    alpha: 1,
  };
}

function createRing(): Ring {
  return {
    active: false,
    style: RING_CIRCLE,
    x: 0,
    y: 0,
    age: 0,
    life: 0.6,
    startRadius: 4,
    endRadius: 40,
    lineWidth: 1.5,
    color: COLOR_CYAN,
    alpha: 0.8,
    rotation: 0,
    spin: 0,
  };
}

function createFlash(): Flash {
  return {
    active: false,
    style: FLASH_STAR,
    x: 0,
    y: 0,
    age: 0,
    life: 0.16,
    radius: 14,
    angle: 0,
    color: COLOR_AMBER,
    coreColor: COLOR_CORE,
    alpha: 1,
  };
}

function createMark(): TacticalMark {
  return {
    active: false,
    x: 0,
    y: 0,
    age: 0,
    life: 1.1,
    size: 12,
    color: COLOR_CRIMSON,
    alpha: 0.95,
  };
}

function createCallout(): Callout {
  return {
    active: false,
    x: 0,
    y: 0,
    vy: -14,
    age: 0,
    life: 1.65,
    text: '',
    color: COLOR_MINT,
    alpha: 0.95,
  };
}

function createDelayedEntry(): DelayedEventEntry {
  return {
    active: false,
    triggerTime: 0,
    kind: 'hit',
    team: 'player',
    x: 0,
    y: 0,
    angle: 0,
    hasAngle: false,
    magnitude: 1,
    entityId: '',
    label: '',
  };
}

function createTrail(): ShipTrail {
  return {
    active: false,
    id: '',
    team: 'player',
    hull: 'interceptor',
    thermal: 0.7,
    xs: new Float32Array(TRAIL_CAPACITY),
    ys: new Float32Array(TRAIL_CAPACITY),
    ages: new Float32Array(TRAIL_CAPACITY),
    head: 0,
    count: 0,
    lastX: 0,
    lastY: 0,
    timeSincePush: 0,
    seenThisFrame: false,
    stale: false,
    orphanAge: 0,
  };
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeOutQuart(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
}

export class TacticalEffects {
  private readonly particles: Particle[];
  private readonly rings: Ring[];
  private readonly flashes: Flash[];
  private readonly marks: TacticalMark[];
  private readonly callouts: Callout[];
  private readonly delayedQueue: DelayedEventEntry[];
  private readonly trails: ShipTrail[];
  private readonly trailIndexById = new Map<string, number>();

  private particleCursor = 0;
  private ringCursor = 0;
  private flashCursor = 0;
  private markCursor = 0;
  private calloutCursor = 0;
  private delayedCursor = 0;

  // Bounded event deduplication ring (handles repeated recentEvents slices without GC)
  private readonly seenIds = new Set<number>();
  private readonly seenIdRing = new Int32Array(SEEN_ID_RING_SIZE);
  private seenRingCursor = 0;

  // Per-key callout cooldown map to prevent overlapping label spam
  private readonly calloutCooldowns = new Map<string, number>();

  // Screen shake state
  private shakeMagnitude = 0;
  private shakePhase = 0;
  private readonly shakeOffset: Vec2 = { x: 0, y: 0 };
  private reducedMotion = false;

  // Fast deterministic PRNG (xorshift32)
  private rngState = 0x9e3779b9;
  private lastTime = 0;

  constructor() {
    this.particles = Array.from({ length: MAX_PARTICLES }, createParticle);
    this.rings = Array.from({ length: MAX_RINGS }, createRing);
    this.flashes = Array.from({ length: MAX_FLASHES }, createFlash);
    this.marks = Array.from({ length: MAX_MARKS }, createMark);
    this.callouts = Array.from({ length: MAX_CALLOUTS }, createCallout);
    this.delayedQueue = Array.from({ length: MAX_DELAYED_EVENTS }, createDelayedEntry);
    this.trails = Array.from({ length: MAX_TRAILS }, createTrail);
    this.seenIdRing.fill(-1);
  }

  public clear(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) this.particles[i].active = false;
    for (let i = 0; i < MAX_RINGS; i++) this.rings[i].active = false;
    for (let i = 0; i < MAX_FLASHES; i++) this.flashes[i].active = false;
    for (let i = 0; i < MAX_MARKS; i++) this.marks[i].active = false;
    for (let i = 0; i < MAX_CALLOUTS; i++) this.callouts[i].active = false;
    for (let i = 0; i < MAX_DELAYED_EVENTS; i++) this.delayedQueue[i].active = false;
    for (let i = 0; i < MAX_TRAILS; i++) {
      const tr = this.trails[i];
      tr.active = false;
      tr.count = 0;
      tr.head = 0;
      tr.orphanAge = 0;
    }
    this.trailIndexById.clear();
    this.seenIds.clear();
    this.seenIdRing.fill(-1);
    this.seenRingCursor = 0;
    this.calloutCooldowns.clear();
    this.shakeMagnitude = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.lastTime = 0;
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.shakeMagnitude = 0;
      this.shakeOffset.x = 0;
      this.shakeOffset.y = 0;
    }
  }

  public ingestEvents(
    events: ReadonlyArray<SimEvent>,
    currentTime: number,
    relayPos: Vec2 | null,
    viewMode: ViewMode,
  ): void {
    const count = events.length;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const ev = events[i];
      if (this.seenIds.has(ev.id)) continue;
      this.markEventSeen(ev.id);

      if (
        viewMode !== 'commander' ||
        relayPos === null ||
        ev.kind === 'order_sent' ||
        ev.kind === 'order_blocked'
      ) {
        this.triggerEventVisuals(
          ev.kind,
          ev.team,
          ev.x,
          ev.y,
          ev.angle ?? 0,
          ev.angle !== undefined,
          ev.magnitude ?? 1,
          ev.entityId ?? '',
          ev.label ?? '',
          currentTime,
        );
      } else {
        const dx = ev.x - relayPos.x;
        const dy = ev.y - relayPos.y;
        const dist = Math.hypot(dx, dy);
        const delaySec = dist / SIGNAL_SPEED;
        this.enqueueDelayed(ev, currentTime + delaySec);
      }
    }
  }

  public recordTrails(ships: ReadonlyArray<PerceivedShip>, dt: number): void {
    const clampedDt = dt > 0 ? Math.min(dt, 0.1) : 0;

    // Reset frame seen flag
    for (let i = 0; i < MAX_TRAILS; i++) {
      const tr = this.trails[i];
      if (tr.active) tr.seenThisFrame = false;
    }

    const shipCount = ships.length;
    for (let i = 0; i < shipCount; i++) {
      const ship = ships[i];
      let idx = this.trailIndexById.get(ship.id);
      let tr: ShipTrail | null = idx !== undefined ? this.trails[idx] : null;

      if (tr === null) {
        idx = this.allocateTrailSlot();
        if (idx === -1) continue;
        tr = this.trails[idx];
        tr.active = true;
        tr.id = ship.id;
        tr.team = ship.team;
        tr.hull = ship.hull;
        tr.thermal = ship.thermalSignature;
        tr.head = 0;
        tr.count = 0;
        tr.lastX = ship.x;
        tr.lastY = ship.y;
        tr.timeSincePush = 0;
        tr.orphanAge = 0;
        tr.stale = ship.stale;
        tr.seenThisFrame = true;
        this.trailIndexById.set(ship.id, idx);
        // Seed first point
        this.pushTrailPoint(tr, ship.x, ship.y);
        continue;
      }

      tr.seenThisFrame = true;
      tr.orphanAge = 0;
      tr.team = ship.team;
      tr.hull = ship.hull;
      tr.thermal = ship.thermalSignature;
      tr.stale = ship.stale;

      // Skip sampling for stationary command relays or paused ticks
      if (ship.hull === 'command') continue;

      const dx = ship.x - tr.lastX;
      const dy = ship.y - tr.lastY;
      const distSq = dx * dx + dy * dy;

      // Reset trail on teleport (e.g. view-mode swap or replay jump)
      if (distSq > TRAIL_MAX_JUMP_SQ) {
        tr.head = 0;
        tr.count = 0;
        tr.lastX = ship.x;
        tr.lastY = ship.y;
        tr.timeSincePush = 0;
        this.pushTrailPoint(tr, ship.x, ship.y);
        continue;
      }

      if (clampedDt > 0) {
        tr.timeSincePush += clampedDt;
        const speedSq = ship.vx * ship.vx + ship.vy * ship.vy;
        if (
          distSq >= TRAIL_MIN_DIST_SQ ||
          (tr.timeSincePush >= TRAIL_MAX_INTERVAL && speedSq > 16 && distSq > 0.5)
        ) {
          this.pushTrailPoint(tr, ship.x, ship.y);
          tr.lastX = ship.x;
          tr.lastY = ship.y;
          tr.timeSincePush = 0;
        }
      }
    }

    // Age trail points and retire unseen ships gracefully
    if (clampedDt > 0) {
      for (let i = 0; i < MAX_TRAILS; i++) {
        const tr = this.trails[i];
        if (!tr.active) continue;

        let aliveCount = 0;
        for (let j = 0; j < tr.count; j++) {
          const slot = (tr.head - 1 - j + TRAIL_CAPACITY) % TRAIL_CAPACITY;
          const nextAge = tr.ages[slot] + clampedDt;
          tr.ages[slot] = nextAge;
          if (nextAge < TRAIL_MAX_AGE) {
            aliveCount = j + 1;
          }
        }
        tr.count = aliveCount;

        if (!tr.seenThisFrame) {
          tr.orphanAge += clampedDt;
          if (tr.count === 0 || tr.orphanAge >= TRAIL_MAX_AGE) {
            tr.active = false;
            this.trailIndexById.delete(tr.id);
          }
        }
      }
    }
  }

  public update(dt: number, currentTime: number): void {
    // Handle dramatic backwards jump (e.g. replay scrub without explicit clear)
    if (currentTime < this.lastTime - 1.0) {
      for (let i = 0; i < MAX_DELAYED_EVENTS; i++) {
        this.delayedQueue[i].active = false;
      }
    }
    this.lastTime = currentTime;

    // Drain delayed events whose light has reached the Command Relay
    for (let i = 0; i < MAX_DELAYED_EVENTS; i++) {
      const entry = this.delayedQueue[i];
      if (!entry.active) continue;
      if (entry.triggerTime <= currentTime) {
        entry.active = false;
        // Skip ancient events left behind by large forward seeks
        if (currentTime - entry.triggerTime <= 1.5) {
          this.triggerEventVisuals(
            entry.kind,
            entry.team,
            entry.x,
            entry.y,
            entry.angle,
            entry.hasAngle,
            entry.magnitude,
            entry.entityId,
            entry.label,
            currentTime,
          );
        }
      }
    }

    const clampedDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    if (clampedDt === 0) return;

    // Update particles
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.age += clampedDt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      const damp = Math.exp(-p.drag * clampedDt);
      p.vx *= damp;
      p.vy *= damp;
      p.x += p.vx * clampedDt;
      p.y += p.vy * clampedDt;
      if (p.style === PARTICLE_SHARD) {
        p.angle += p.spin * clampedDt;
      } else if (p.style === PARTICLE_SPARK && (p.vx !== 0 || p.vy !== 0)) {
        p.angle = Math.atan2(p.vy, p.vx);
      }
    }

    // Update rings
    for (let i = 0; i < MAX_RINGS; i++) {
      const r = this.rings[i];
      if (!r.active) continue;
      r.age += clampedDt;
      if (r.age >= r.life) {
        r.active = false;
        continue;
      }
      if (r.spin !== 0) {
        r.rotation += r.spin * clampedDt;
      }
    }

    // Update impact flashes
    for (let i = 0; i < MAX_FLASHES; i++) {
      const f = this.flashes[i];
      if (!f.active) continue;
      f.age += clampedDt;
      if (f.age >= f.life) {
        f.active = false;
      }
    }

    // Update tactical X marks
    for (let i = 0; i < MAX_MARKS; i++) {
      const m = this.marks[i];
      if (!m.active) continue;
      m.age += clampedDt;
      if (m.age >= m.life) {
        m.active = false;
      }
    }

    // Update floating callouts
    for (let i = 0; i < MAX_CALLOUTS; i++) {
      const c = this.callouts[i];
      if (!c.active) continue;
      c.age += clampedDt;
      if (c.age >= c.life) {
        c.active = false;
        continue;
      }
      c.y += c.vy * clampedDt;
      c.vy *= Math.exp(-1.4 * clampedDt);
    }

    // Update micro-screen-shake with smooth decay and prime-harmonic feel
    if (!this.reducedMotion && this.shakeMagnitude > 0.04) {
      this.shakePhase += clampedDt * 58;
      const mag = this.shakeMagnitude;
      this.shakeOffset.x =
        (Math.sin(this.shakePhase * 1.0) * 0.62 +
          Math.sin(this.shakePhase * 2.37 + 1.1) * 0.38) *
        mag;
      this.shakeOffset.y =
        (Math.cos(this.shakePhase * 1.31 + 0.7) * 0.62 +
          Math.sin(this.shakePhase * 2.89 + 2.4) * 0.38) *
        mag;
      this.shakeMagnitude = mag * Math.exp(-SHAKE_DECAY_RATE * clampedDt);
    } else {
      this.shakeMagnitude = 0;
      this.shakeOffset.x = 0;
      this.shakeOffset.y = 0;
    }

    // Opportunistic prune of callout cooldown map
    if (this.calloutCooldowns.size > 48) {
      for (const [key, expires] of this.calloutCooldowns) {
        if (expires <= currentTime) {
          this.calloutCooldowns.delete(key);
        }
      }
    }
  }

  public getShakeOffset(): Vec2 {
    return this.shakeOffset;
  }

  public renderTrails(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < MAX_TRAILS; i++) {
      const tr = this.trails[i];
      if (!tr.active || tr.count < 2) continue;

      const thermalScale = Math.max(0.28, Math.min(1.0, tr.thermal));
      const staleScale = tr.stale ? 0.55 : 1.0;
      const baseAlpha = (tr.team === 'player' ? 0.38 : 0.34) * thermalScale * staleScale;
      const baseWidth = tr.hull === 'frigate' ? 2.6 : tr.hull === 'corvette' ? 2.0 : 1.45;
      const hotColor = tr.team === 'player' ? COLOR_CYAN : COLOR_AMBER;
      const coolColor = tr.team === 'player' ? COLOR_MINT : COLOR_CRIMSON;

      // Render newest-to-oldest in 4 lean alpha-bucketed strokes for smooth fade + subtle glow
      const segments = tr.count - 1;
      for (let b = 0; b < 4; b++) {
        const startJ = Math.floor((segments * b) / 4);
        const endJ = Math.floor((segments * (b + 1)) / 4);
        if (endJ <= startJ) continue;

        const newestSlot = (tr.head - 1 - startJ + TRAIL_CAPACITY) % TRAIL_CAPACITY;
        const ageNorm = Math.min(1, tr.ages[newestSlot] / TRAIL_MAX_AGE);
        const fade = (1 - ageNorm) * (1 - b * 0.2);
        if (fade <= 0.03) continue;

        const alpha = baseAlpha * fade;
        const color = b < 2 ? hotColor : coolColor;

        // Soft outer thermal glow pass (cheaper & crisper than shadowBlur)
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha * 0.32;
        ctx.lineWidth = baseWidth * (2.6 - b * 0.35);
        ctx.beginPath();
        for (let j = startJ; j <= endJ; j++) {
          const slot = (tr.head - 1 - j + TRAIL_CAPACITY) % TRAIL_CAPACITY;
          if (j === startJ) {
            ctx.moveTo(tr.xs[slot], tr.ys[slot]);
          } else {
            ctx.lineTo(tr.xs[slot], tr.ys[slot]);
          }
        }
        ctx.stroke();

        // Crisp inner wake core
        ctx.globalAlpha = alpha * 0.92;
        ctx.lineWidth = Math.max(0.65, baseWidth * (1.0 - b * 0.16));
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  public renderEffects(ctx: CanvasRenderingContext2D): void {
    // Pass 1: Additive vector rings, flashes, and debris sparks
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    this.renderRings(ctx);
    this.renderFlashes(ctx);
    this.renderParticles(ctx);

    ctx.restore();

    // Pass 2: Crisp non-additive tactical markers & world-space callouts
    ctx.save();
    this.renderMarks(ctx);
    this.renderCallouts(ctx);
    ctx.restore();
  }

  private renderRings(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < MAX_RINGS; i++) {
      const r = this.rings[i];
      if (!r.active) continue;

      const t = r.age / r.life;
      const eased = easeOutCubic(t);
      const radius = r.startRadius + (r.endRadius - r.startRadius) * eased;
      const fade = (1 - t) * (1 - t * 0.35);
      const alpha = r.alpha * fade;
      if (alpha <= 0.01 || radius <= 0.5) continue;

      if (r.style === RING_DIAMOND) {
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.rotate(r.rotation);
        const s = radius;
        // Soft outer halo
        ctx.strokeStyle = r.color;
        ctx.globalAlpha = alpha * 0.3;
        ctx.lineWidth = r.lineWidth * 2.8;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s, 0);
        ctx.lineTo(0, s);
        ctx.lineTo(-s, 0);
        ctx.closePath();
        ctx.stroke();
        // Crisp inner diamond
        ctx.globalAlpha = alpha;
        ctx.lineWidth = r.lineWidth;
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (r.style === RING_DASHED) {
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.rotate(r.rotation);
        ctx.setLineDash([Math.max(4, radius * 0.16), Math.max(4, radius * 0.14)]);
        ctx.strokeStyle = r.color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = r.lineWidth;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, TWO_PI);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Circle or double harmonic ring
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = alpha * 0.28;
      ctx.lineWidth = r.lineWidth * 2.9;
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, TWO_PI);
      ctx.stroke();

      ctx.globalAlpha = alpha;
      ctx.lineWidth = r.lineWidth;
      ctx.stroke();

      if (r.style === RING_DOUBLE) {
        const innerR = radius * 0.72;
        if (innerR > 1.5) {
          ctx.globalAlpha = alpha * 0.65;
          ctx.lineWidth = Math.max(0.75, r.lineWidth * 0.7);
          ctx.beginPath();
          ctx.arc(r.x, r.y, innerR, 0, TWO_PI);
          ctx.stroke();
        }
      }
    }
  }

  private renderFlashes(ctx: CanvasRenderingContext2D): void {
    const motionScale = this.reducedMotion ? 0.55 : 1.0;

    for (let i = 0; i < MAX_FLASHES; i++) {
      const f = this.flashes[i];
      if (!f.active) continue;

      const t = f.age / f.life;
      const fade = (1 - t) * (1 - t) * motionScale;
      const alpha = f.alpha * fade;
      if (alpha <= 0.015) continue;

      const rad = f.radius * (0.45 + easeOutQuart(t) * 0.72);

      if (f.style === FLASH_LANCE) {
        const cos = Math.cos(f.angle);
        const sin = Math.sin(f.angle);
        const px = -sin;
        const py = cos;
        const fwd = rad * 2.15;
        const back = rad * 0.35;
        const side = rad * 0.55;

        // Outer muzzle glow
        ctx.strokeStyle = f.color;
        ctx.globalAlpha = alpha * 0.45;
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(f.x - cos * back, f.y - sin * back);
        ctx.lineTo(f.x + cos * fwd, f.y + sin * fwd);
        ctx.stroke();

        // Crisp rail core + side vent spikes
        ctx.strokeStyle = f.coreColor;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 1.65;
        ctx.beginPath();
        ctx.moveTo(f.x - cos * back * 0.6, f.y - sin * back * 0.6);
        ctx.lineTo(f.x + cos * fwd, f.y + sin * fwd);
        ctx.moveTo(f.x - px * side, f.y - py * side);
        ctx.lineTo(f.x + px * side, f.y + py * side);
        ctx.stroke();

        ctx.fillStyle = f.coreColor;
        ctx.beginPath();
        ctx.arc(f.x, f.y, Math.max(1.8, rad * 0.22), 0, TWO_PI);
        ctx.fill();
        continue;
      }

      if (f.style === FLASH_FLAK) {
        const inner = rad * 0.28;
        ctx.strokeStyle = f.color;
        ctx.globalAlpha = alpha * 0.9;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = f.angle + (k * TWO_PI) / 6;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          ctx.moveTo(f.x + ca * inner, f.y + sa * inner);
          ctx.lineTo(f.x + ca * rad, f.y + sa * rad);
        }
        ctx.stroke();

        ctx.fillStyle = f.coreColor;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(f.x, f.y, Math.max(1.5, rad * 0.2), 0, TWO_PI);
        ctx.fill();
        continue;
      }

      // FLASH_STAR: crisp 4-point vector impact burst + soft core disc
      const ca = Math.cos(f.angle);
      const sa = Math.sin(f.angle);
      const pa = -sa;
      const pb = ca;
      const diag = rad * 0.52;

      ctx.fillStyle = f.color;
      ctx.globalAlpha = alpha * 0.26;
      ctx.beginPath();
      ctx.arc(f.x, f.y, rad * 0.62, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = f.color;
      ctx.globalAlpha = alpha * 0.7;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(f.x - ca * rad, f.y - sa * rad);
      ctx.lineTo(f.x + ca * rad, f.y + sa * rad);
      ctx.moveTo(f.x - pa * rad * 0.78, f.y - pb * rad * 0.78);
      ctx.lineTo(f.x + pa * rad * 0.78, f.y + pb * rad * 0.78);
      ctx.stroke();

      ctx.strokeStyle = f.coreColor;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(f.x - (ca + pa) * diag * 0.68, f.y - (sa + pb) * diag * 0.68);
      ctx.lineTo(f.x + (ca + pa) * diag * 0.68, f.y + (sa + pb) * diag * 0.68);
      ctx.moveTo(f.x - (ca - pa) * diag * 0.68, f.y - (sa - pb) * diag * 0.68);
      ctx.lineTo(f.x + (ca - pa) * diag * 0.68, f.y + (sa - pb) * diag * 0.68);
      ctx.stroke();

      ctx.fillStyle = f.coreColor;
      ctx.beginPath();
      ctx.arc(f.x, f.y, Math.max(1.8, rad * 0.26), 0, TWO_PI);
      ctx.fill();
    }
  }

  private renderParticles(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      const t = p.age / p.life;
      const fade = 1 - t * t;
      const alpha = p.alpha * fade;
      if (alpha <= 0.02) continue;

      ctx.globalAlpha = alpha;

      if (p.style === PARTICLE_PING_DOT) {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.8, p.width * (1 - t * 0.45)), 0, TWO_PI);
        ctx.fill();
        continue;
      }

      const cos = Math.cos(p.angle);
      const sin = Math.sin(p.angle);
      if (p.style === PARTICLE_SPARK) {
        const speed = Math.hypot(p.vx, p.vy);
        const tailLen = Math.max(2.2, Math.min(p.length * 1.9, p.length * 0.45 + speed * 0.045));
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x - cos * tailLen, p.y - sin * tailLen);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      } else if (p.style === PARTICLE_SHARD) {
        const half = p.length * 0.5;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x - cos * half, p.y - sin * half);
        ctx.lineTo(p.x + cos * half, p.y + sin * half);
        ctx.stroke();
      } else {
        // PARTICLE_STATIC: crisp horizontal-ish signal-interference shard
        const half = p.length * (0.5 + 0.3 * (1 - t));
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x - half, p.y + sin * 1.5);
        ctx.lineTo(p.x + half, p.y - sin * 1.5);
        ctx.stroke();
      }
    }
  }

  private renderMarks(ctx: CanvasRenderingContext2D): void {
    ctx.lineCap = 'square';
    for (let i = 0; i < MAX_MARKS; i++) {
      const m = this.marks[i];
      if (!m.active) continue;

      const t = m.age / m.life;
      const fade = t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88;
      const alpha = m.alpha * Math.max(0, fade);
      if (alpha <= 0.02) continue;

      const pop = t < 0.14 ? 0.65 + (t / 0.14) * 0.42 : 1.0;
      const s = m.size * pop;

      // Dark subtle backing for crisp legibility on busy charts
      ctx.strokeStyle = COLOR_BG_OUTLINE;
      ctx.globalAlpha = alpha * 0.72;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(m.x - s, m.y - s);
      ctx.lineTo(m.x + s, m.y + s);
      ctx.moveTo(m.x + s, m.y - s);
      ctx.lineTo(m.x - s, m.y + s);
      ctx.stroke();

      // Crimson X vector stroke
      ctx.strokeStyle = m.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(m.x - s, m.y - s);
      ctx.lineTo(m.x + s, m.y + s);
      ctx.moveTo(m.x + s, m.y - s);
      ctx.lineTo(m.x - s, m.y + s);
      ctx.stroke();
    }
  }

  private renderCallouts(ctx: CanvasRenderingContext2D): void {
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    for (let i = 0; i < MAX_CALLOUTS; i++) {
      const c = this.callouts[i];
      if (!c.active) continue;

      const t = c.age / c.life;
      const fade = t < 0.1 ? t / 0.1 : t > 0.68 ? 1 - (t - 0.68) / 0.32 : 1;
      const alpha = c.alpha * Math.max(0, fade);
      if (alpha <= 0.02) continue;

      ctx.globalAlpha = alpha * 0.85;
      ctx.strokeStyle = COLOR_BG_OUTLINE;
      ctx.lineWidth = 3.0;
      ctx.strokeText(c.text, c.x, c.y);

      ctx.globalAlpha = alpha;
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, c.x, c.y);
    }
  }

  private triggerEventVisuals(
    kind: SimEventKind,
    team: Team,
    x: number,
    y: number,
    angle: number,
    hasAngle: boolean,
    magnitude: number,
    entityId: string,
    label: string,
    currentTime: number,
  ): void {
    const teamColor = team === 'player' ? COLOR_CYAN : COLOR_CRIMSON;
    const accentColor = team === 'player' ? COLOR_MINT : COLOR_AMBER;

    switch (kind) {
      case 'hit': {
        const heavy = magnitude >= 30;
        const impactAngle = hasAngle ? angle + Math.PI : this.randRange(0, TWO_PI);
        this.spawnFlash(
          FLASH_STAR,
          x,
          y,
          heavy ? 24 : 13,
          heavy ? 0.2 : 0.13,
          impactAngle,
          heavy ? COLOR_AMBER : accentColor,
          COLOR_CORE,
          heavy ? 1.0 : 0.85,
        );
        this.spawnRing(
          RING_CIRCLE,
          x,
          y,
          heavy ? 5 : 3,
          heavy ? 38 : 20,
          heavy ? 0.34 : 0.22,
          heavy ? 1.8 : 1.1,
          heavy ? COLOR_AMBER : teamColor,
          heavy ? 0.78 : 0.52,
          0,
          0,
        );
        const sparkCount = heavy ? 16 : 7;
        for (let i = 0; i < sparkCount; i++) {
          const spread = hasAngle ? this.randRange(-0.95, 0.95) : this.randRange(0, TWO_PI);
          const dir = (hasAngle ? impactAngle : 0) + spread;
          const speed = this.randRange(heavy ? 85 : 50, heavy ? 240 : 145);
          this.spawnParticle(
            PARTICLE_SPARK,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.18, heavy ? 0.42 : 0.28),
            3.2,
            this.randRange(6, heavy ? 15 : 10),
            heavy ? 1.6 : 1.15,
            dir,
            0,
            i % 3 === 0 ? COLOR_CORE : heavy ? COLOR_AMBER : accentColor,
            0.95,
          );
        }
        if (heavy) {
          this.addShake(Math.min(4.2, 1.4 + magnitude * 0.045));
        }
        break;
      }

      case 'explosion': {
        const mag = Math.max(0.7, Math.min(2.6, magnitude >= 10 ? magnitude / 24 : magnitude));
        const flashR = 26 * mag;
        const ringR = 54 * mag;

        this.spawnFlash(
          FLASH_STAR,
          x,
          y,
          flashR,
          0.26 + mag * 0.06,
          this.randRange(0, QUARTER_PI),
          COLOR_AMBER,
          COLOR_CORE,
          1.0,
        );
        this.spawnRing(
          RING_DOUBLE,
          x,
          y,
          6 * mag,
          ringR,
          0.56 + mag * 0.14,
          2.0,
          team === 'player' ? COLOR_CYAN : COLOR_CRIMSON,
          0.88,
          0,
          0,
        );
        this.spawnRing(
          RING_CIRCLE,
          x,
          y,
          4 * mag,
          ringR * 0.72,
          0.36 + mag * 0.08,
          1.4,
          COLOR_AMBER,
          0.82,
          0,
          0,
        );

        const sparks = Math.min(34, Math.round(16 * mag));
        for (let i = 0; i < sparks; i++) {
          const dir = (i / sparks) * TWO_PI + this.randRange(-0.22, 0.22);
          const speed = this.randRange(55, 220 * mag);
          this.spawnParticle(
            i % 4 === 0 ? PARTICLE_SHARD : PARTICLE_SPARK,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.32, 0.88),
            i % 4 === 0 ? 1.5 : 2.8,
            this.randRange(7, 16 * Math.min(1.5, mag)),
            i % 4 === 0 ? 1.9 : 1.35,
            dir,
            i % 4 === 0 ? this.randRange(-7, 7) : 0,
            i % 5 === 0 ? COLOR_CORE : i % 2 === 0 ? COLOR_AMBER : teamColor,
            0.96,
          );
        }

        // Core lingering ember dots
        const dots = Math.min(10, Math.round(5 * mag));
        for (let i = 0; i < dots; i++) {
          const dir = this.randRange(0, TWO_PI);
          const speed = this.randRange(16, 68 * mag);
          this.spawnParticle(
            PARTICLE_PING_DOT,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.45, 0.95),
            2.2,
            2,
            this.randRange(1.4, 2.6),
            0,
            0,
            i % 2 === 0 ? COLOR_AMBER : COLOR_CRIMSON,
            0.78,
          );
        }

        this.addShake(Math.min(8.5, 2.8 + mag * 2.4));
        if (label) {
          this.spawnCallout(x, y - 20 * mag, label, teamColor, 1.8, currentTime, `exp:${entityId}`);
        }
        break;
      }

      case 'flak_intercept': {
        this.spawnFlash(
          FLASH_FLAK,
          x,
          y,
          15,
          0.16,
          this.randRange(0, Math.PI / 3),
          COLOR_AMBER,
          COLOR_CORE,
          0.95,
        );
        this.spawnRing(
          RING_DASHED,
          x,
          y,
          4,
          24,
          0.32,
          1.2,
          team === 'player' ? COLOR_MINT : COLOR_AMBER,
          0.75,
          this.randRange(0, TWO_PI),
          2.2,
        );
        for (let i = 0; i < 6; i++) {
          const dir = this.randRange(0, TWO_PI);
          const speed = this.randRange(40, 120);
          this.spawnParticle(
            PARTICLE_SPARK,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.14, 0.28),
            3.8,
            5.5,
            1.1,
            dir,
            0,
            i % 2 === 0 ? COLOR_CORE : COLOR_AMBER,
            0.9,
          );
        }
        this.spawnCallout(x, y - 14, 'FLAK', COLOR_AMBER, 0.95, currentTime, 'flak', 0.95);
        break;
      }

      case 'rail_fire': {
        const dir = hasAngle ? angle : 0;
        const cos = Math.cos(dir);
        const sin = Math.sin(dir);
        this.spawnFlash(
          FLASH_LANCE,
          x + cos * 6,
          y + sin * 6,
          22,
          0.22,
          dir,
          team === 'player' ? COLOR_CYAN : COLOR_AMBER,
          COLOR_CYAN_CORE,
          1.0,
        );
        this.spawnRing(
          RING_CIRCLE,
          x,
          y,
          3,
          28,
          0.28,
          1.4,
          team === 'player' ? COLOR_CYAN : COLOR_AMBER,
          0.62,
          0,
          0,
        );
        // Forward rail sparks + lateral capacitor vents
        for (let i = 0; i < 10; i++) {
          const isVent = i < 4;
          const sparkDir = isVent
            ? dir + (i % 2 === 0 ? 1.25 : -1.25) + this.randRange(-0.2, 0.2)
            : dir + this.randRange(-0.18, 0.18);
          const speed = isVent ? this.randRange(65, 130) : this.randRange(160, 290);
          this.spawnParticle(
            PARTICLE_SPARK,
            x,
            y,
            Math.cos(sparkDir) * speed,
            Math.sin(sparkDir) * speed,
            this.randRange(0.16, 0.34),
            3.2,
            isVent ? 7 : 16,
            isVent ? 1.1 : 1.5,
            sparkDir,
            0,
            i % 2 === 0 ? COLOR_CORE : team === 'player' ? COLOR_CYAN : COLOR_AMBER,
            0.94,
          );
        }
        this.addShake(1.65);
        break;
      }

      case 'plasma_fire': {
        const dir = hasAngle ? angle : 0;
        this.spawnFlash(
          FLASH_STAR,
          x,
          y,
          7,
          0.09,
          dir,
          team === 'player' ? COLOR_CYAN : COLOR_AMBER,
          COLOR_CORE,
          0.7,
        );
        for (let i = 0; i < 2; i++) {
          const sd = dir + this.randRange(-0.35, 0.35);
          const speed = this.randRange(70, 130);
          this.spawnParticle(
            PARTICLE_SPARK,
            x,
            y,
            Math.cos(sd) * speed,
            Math.sin(sd) * speed,
            0.12,
            4.0,
            5.5,
            1.0,
            sd,
            0,
            team === 'player' ? COLOR_CYAN : COLOR_AMBER,
            0.8,
          );
        }
        break;
      }

      case 'missile_fire': {
        const dir = hasAngle ? angle + Math.PI : this.randRange(0, TWO_PI);
        this.spawnFlash(
          FLASH_STAR,
          x,
          y,
          10,
          0.14,
          dir,
          COLOR_AMBER,
          COLOR_CORE,
          0.75,
        );
        this.spawnRing(
          RING_CIRCLE,
          x,
          y,
          2,
          16,
          0.26,
          1.0,
          COLOR_AMBER,
          0.42,
          0,
          0,
        );
        for (let i = 0; i < 4; i++) {
          const sd = dir + this.randRange(-0.55, 0.55);
          const speed = this.randRange(35, 95);
          this.spawnParticle(
            PARTICLE_PING_DOT,
            x,
            y,
            Math.cos(sd) * speed,
            Math.sin(sd) * speed,
            this.randRange(0.22, 0.38),
            2.6,
            2,
            1.6,
            0,
            0,
            i % 2 === 0 ? COLOR_AMBER : COLOR_SLATE,
            0.65,
          );
        }
        break;
      }

      case 'order_received': {
        const ringColor = team === 'player' ? COLOR_MINT : COLOR_CRIMSON;
        this.spawnRing(RING_CIRCLE, x, y, 4, 42, 0.62, 1.8, ringColor, 0.9, 0, 0);
        this.spawnRing(RING_CIRCLE, x, y, 10, 26, 0.34, 1.1, team === 'player' ? COLOR_CYAN : COLOR_AMBER, 0.68, 0, 0);
        this.spawnFlash(FLASH_STAR, x, y, 11, 0.16, QUARTER_PI, ringColor, COLOR_CORE, 0.72);
        break;
      }

      case 'relay_bounce': {
        const bounceColor = team === 'player' ? COLOR_CYAN : COLOR_CRIMSON;
        const innerColor = team === 'player' ? COLOR_MINT : COLOR_AMBER;
        this.spawnRing(RING_DIAMOND, x, y, 5, 44, 0.58, 1.75, bounceColor, 0.92, 0, 0.35);
        this.spawnRing(RING_DIAMOND, x, y, 3, 28, 0.42, 1.25, innerColor, 0.85, QUARTER_PI, -0.4);
        this.spawnFlash(FLASH_STAR, x, y, 10, 0.15, 0, innerColor, COLOR_CORE, 0.82);
        break;
      }

      case 'order_sent': {
        const sentColor = team === 'player' ? COLOR_CYAN : COLOR_CRIMSON;
        this.spawnRing(RING_CIRCLE, x, y, 8, 36, 0.38, 1.25, sentColor, 0.55, 0, 0);
        break;
      }

      case 'order_blocked': {
        this.spawnMark(x, y, 12, COLOR_CRIMSON, 1.2, 0.98);
        this.spawnRing(RING_DASHED, x, y, 5, 32, 0.52, 1.5, COLOR_CRIMSON, 0.82, 0, 0.9);
        for (let i = 0; i < 10; i++) {
          const dir = this.randRange(0, TWO_PI);
          const speed = this.randRange(35, 115);
          this.spawnParticle(
            PARTICLE_STATIC,
            x + this.randRange(-6, 6),
            y + this.randRange(-6, 6),
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.24, 0.48),
            3.8,
            this.randRange(8, 16),
            this.randRange(1.2, 2.2),
            dir,
            0,
            i % 3 === 0 ? COLOR_AMBER : COLOR_CRIMSON,
            0.92,
          );
        }
        this.spawnCallout(
          x,
          y - 20,
          label || 'SIGNAL BLOCKED',
          COLOR_CRIMSON,
          1.45,
          currentTime,
          `blk:${Math.round(x / 80)}:${Math.round(y / 80)}`,
          0.9,
        );
        break;
      }

      case 'buoy_deployed': {
        this.spawnRing(RING_DIAMOND, x, y, 4, 48, 0.72, 1.8, COLOR_MINT, 0.95, 0, 0.55);
        this.spawnRing(RING_CIRCLE, x, y, 6, 64, 0.88, 1.3, COLOR_CYAN, 0.65, 0, 0);
        this.spawnFlash(FLASH_STAR, x, y, 14, 0.22, QUARTER_PI, COLOR_CYAN, COLOR_CORE, 0.9);
        for (let i = 0; i < 8; i++) {
          const dir = (i / 8) * TWO_PI;
          const speed = this.randRange(42, 85);
          this.spawnParticle(
            PARTICLE_PING_DOT,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            0.46,
            2.6,
            2,
            2.0,
            0,
            0,
            i % 2 === 0 ? COLOR_MINT : COLOR_CYAN,
            0.9,
          );
        }
        this.spawnCallout(
          x,
          y - 22,
          label || 'BUOY ONLINE',
          COLOR_MINT,
          1.75,
          currentTime,
          `buoy:${entityId}`,
          0.8,
        );
        break;
      }

      case 'spoofer_activated': {
        const ewColor = team === 'player' ? COLOR_CYAN : COLOR_AMBER;
        const ewAlt = team === 'player' ? COLOR_MINT : COLOR_CRIMSON;
        this.spawnRing(RING_DASHED, x, y, 6, 72, 0.95, 1.5, ewColor, 0.85, 0, 1.35);
        this.spawnRing(RING_DASHED, x, y, 12, 46, 0.68, 1.2, ewAlt, 0.75, 0.8, -1.7);
        this.spawnFlash(FLASH_STAR, x, y, 15, 0.2, 0, ewColor, COLOR_CORE, 0.82);
        for (let i = 0; i < 12; i++) {
          const dir = (i / 12) * TWO_PI + this.randRange(-0.15, 0.15);
          const speed = this.randRange(50, 125);
          this.spawnParticle(
            PARTICLE_STATIC,
            x,
            y,
            Math.cos(dir) * speed,
            Math.sin(dir) * speed,
            this.randRange(0.32, 0.56),
            2.8,
            this.randRange(8, 15),
            1.4,
            dir,
            0,
            i % 2 === 0 ? ewColor : ewAlt,
            0.85,
          );
        }
        this.spawnCallout(
          x,
          y - 22,
          label || 'DECOY ACTIVE',
          ewColor,
          1.75,
          currentTime,
          `spoofer:${entityId}`,
          1.0,
        );
        break;
      }

      case 'shadow_enter': {
        this.spawnRing(RING_DASHED, x, y, 6, 30, 0.52, 1.2, COLOR_CRIMSON, 0.62, 0, 0.6);
        for (let i = 0; i < 5; i++) {
          const dir = this.randRange(0, TWO_PI);
          this.spawnParticle(
            PARTICLE_STATIC,
            x + this.randRange(-8, 8),
            y + this.randRange(-8, 8),
            Math.cos(dir) * 28,
            Math.sin(dir) * 28,
            0.34,
            3.0,
            9,
            1.3,
            dir,
            0,
            COLOR_SLATE,
            0.78,
          );
        }
        this.spawnCallout(
          x,
          y - 22,
          label || 'RADIO SHADOW',
          COLOR_CRIMSON,
          1.55,
          currentTime,
          `sh_in:${entityId}`,
          2.2,
        );
        break;
      }

      case 'shadow_exit': {
        this.spawnRing(RING_CIRCLE, x, y, 5, 34, 0.52, 1.35, COLOR_MINT, 0.72, 0, 0);
        this.spawnCallout(
          x,
          y - 22,
          label || 'LINK RESTORED',
          COLOR_MINT,
          1.55,
          currentTime,
          `sh_out:${entityId}`,
          2.2,
        );
        break;
      }

      default: {
        // Exhaustive check guard
        const _exhaustive: never = kind;
        void _exhaustive;
      }
    }
  }

  private enqueueDelayed(ev: SimEvent, triggerTime: number): void {
    const entry = this.delayedQueue[this.delayedCursor];
    this.delayedCursor = (this.delayedCursor + 1) % MAX_DELAYED_EVENTS;

    entry.active = true;
    entry.triggerTime = triggerTime;
    entry.kind = ev.kind;
    entry.team = ev.team;
    entry.x = ev.x;
    entry.y = ev.y;
    entry.angle = ev.angle ?? 0;
    entry.hasAngle = ev.angle !== undefined;
    entry.magnitude = ev.magnitude ?? 1;
    entry.entityId = ev.entityId ?? '';
    entry.label = ev.label ?? '';
  }

  private spawnParticle(
    style: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    drag: number,
    length: number,
    width: number,
    angle: number,
    spin: number,
    color: string,
    alpha: number,
  ): void {
    const p = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

    p.active = true;
    p.style = style;
    p.x = x;
    p.y = y;
    p.vx = vx;
    p.vy = vy;
    p.age = 0;
    p.life = life;
    p.drag = drag;
    p.length = length;
    p.width = width;
    p.angle = angle;
    p.spin = spin;
    p.color = color;
    p.alpha = alpha;
  }

  private spawnRing(
    style: number,
    x: number,
    y: number,
    startRadius: number,
    endRadius: number,
    life: number,
    lineWidth: number,
    color: string,
    alpha: number,
    rotation: number,
    spin: number,
  ): void {
    const r = this.rings[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % MAX_RINGS;

    r.active = true;
    r.style = style;
    r.x = x;
    r.y = y;
    r.age = 0;
    r.life = life;
    r.startRadius = startRadius;
    r.endRadius = endRadius;
    r.lineWidth = lineWidth;
    r.color = color;
    r.alpha = alpha;
    r.rotation = rotation;
    r.spin = spin;
  }

  private spawnFlash(
    style: number,
    x: number,
    y: number,
    radius: number,
    life: number,
    angle: number,
    color: string,
    coreColor: string,
    alpha: number,
  ): void {
    const f = this.flashes[this.flashCursor];
    this.flashCursor = (this.flashCursor + 1) % MAX_FLASHES;

    f.active = true;
    f.style = style;
    f.x = x;
    f.y = y;
    f.age = 0;
    f.life = life;
    f.radius = radius;
    f.angle = angle;
    f.color = color;
    f.coreColor = coreColor;
    f.alpha = alpha;
  }

  private spawnMark(
    x: number,
    y: number,
    size: number,
    color: string,
    life: number,
    alpha: number,
  ): void {
    const m = this.marks[this.markCursor];
    this.markCursor = (this.markCursor + 1) % MAX_MARKS;

    m.active = true;
    m.x = x;
    m.y = y;
    m.age = 0;
    m.life = life;
    m.size = size;
    m.color = color;
    m.alpha = alpha;
  }

  private spawnCallout(
    x: number,
    y: number,
    text: string,
    color: string,
    life: number,
    currentTime: number,
    throttleKey: string,
    cooldownSec = 1.2,
  ): void {
    const nextAllowed = this.calloutCooldowns.get(throttleKey);
    if (nextAllowed !== undefined && currentTime < nextAllowed) {
      return;
    }
    this.calloutCooldowns.set(throttleKey, currentTime + cooldownSec);

    // Nudge upward slightly if another active callout sits right here
    let adjustedY = y;
    for (let i = 0; i < MAX_CALLOUTS; i++) {
      const other = this.callouts[i];
      if (!other.active) continue;
      if (Math.abs(other.x - x) < 62 && Math.abs(other.y - adjustedY) < 13) {
        adjustedY -= 14;
      }
    }

    const c = this.callouts[this.calloutCursor];
    this.calloutCursor = (this.calloutCursor + 1) % MAX_CALLOUTS;

    c.active = true;
    c.x = x;
    c.y = adjustedY;
    c.vy = -13;
    c.age = 0;
    c.life = life;
    c.text = text;
    c.color = color;
    c.alpha = 0.94;
  }

  private addShake(amount: number): void {
    if (this.reducedMotion || amount <= 0) return;
    this.shakeMagnitude = Math.min(MAX_SHAKE, Math.max(this.shakeMagnitude, amount));
  }

  private allocateTrailSlot(): number {
    for (let i = 0; i < MAX_TRAILS; i++) {
      if (!this.trails[i].active) return i;
    }
    // Evict oldest orphaned trail if full
    let oldestIdx = -1;
    let oldestAge = -1;
    for (let i = 0; i < MAX_TRAILS; i++) {
      const tr = this.trails[i];
      if (!tr.seenThisFrame && tr.orphanAge > oldestAge) {
        oldestAge = tr.orphanAge;
        oldestIdx = i;
      }
    }
    if (oldestIdx !== -1) {
      this.trailIndexById.delete(this.trails[oldestIdx].id);
    }
    return oldestIdx;
  }

  private pushTrailPoint(tr: ShipTrail, x: number, y: number): void {
    tr.xs[tr.head] = x;
    tr.ys[tr.head] = y;
    tr.ages[tr.head] = 0;
    tr.head = (tr.head + 1) % TRAIL_CAPACITY;
    if (tr.count < TRAIL_CAPACITY) {
      tr.count += 1;
    }
  }

  private markEventSeen(id: number): void {
    const oldId = this.seenIdRing[this.seenRingCursor];
    if (oldId !== -1) {
      this.seenIds.delete(oldId);
    }
    this.seenIdRing[this.seenRingCursor] = id;
    this.seenRingCursor = (this.seenRingCursor + 1) % SEEN_ID_RING_SIZE;
    this.seenIds.add(id);
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 0x100000000;
  }

  private randRange(min: number, max: number): number {
    return min + (max - min) * this.rand();
  }
}
