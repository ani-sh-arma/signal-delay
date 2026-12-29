import {
  HULL_SPECS,
  LOCAL_BUBBLE_RADIUS,
  SIGNAL_SPEED,
  type Asteroid,
  type CommandPacket,
  type ControlPoint,
  type GravityWell,
  type HullClass,
  type IonStorm,
  type PerceivedPacket,
  type PerceivedProjectile,
  type PerceivedShip,
  type PerceivedWorld,
  type RelayPathResult,
  type Vec2,
  type WorldState,
} from '../sim/types';
import { clamp, dist, lerp } from '../sim/math';
import {
  computeAsteroidShadowPolygon,
  computeRelayPath,
  predictShipPosition,
} from '../sim/telemetry';
import { TacticalEffects, type ViewMode } from './effects';

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
  targetX: number;
  targetY: number;
  targetZoom: number;
}

export interface HoverPreviewState {
  worldPos: Vec2;
  screenPos: Vec2;
  visible: boolean;
  mode: 'normal' | 'attack_corridor' | 'deploy_buoy';
  syncStrike: boolean;
  selectedSquadIds: string[];
  boxSelectStart: Vec2 | null; // screen coords
  boxSelectCurrent: Vec2 | null; // screen coords
}

export interface RenderOptions {
  viewMode: ViewMode;
  selectedSquadIds: Set<string>;
  hover: HoverPreviewState;
  effects: TacticalEffects;
  truthWorld?: PerceivedWorld | null; // supplied in 'dual' compare mode
  isMenuBackground?: boolean;
}

const PALETTE = {
  bg: '#060A12',
  gridLine: 'rgba(56, 189, 248, 0.085)',
  gridLabel: 'rgba(148, 163, 184, 0.48)',
  cyan: '#38BDF8',
  cyanSoft: 'rgba(56, 189, 248, 0.25)',
  mint: '#34D399',
  mintSoft: 'rgba(52, 211, 153, 0.25)',
  crimson: '#F43F5E',
  amber: '#FB923C',
  shadowFill: 'rgba(15, 23, 42, 0.72)',
  shadowStroke: 'rgba(30, 41, 59, 0.9)',
  asteroidFill: '#111B2E',
  asteroidFerrousStroke: '#64748B',
  asteroidRockStroke: '#334155',
  white: '#F8FAFC',
};

export class TacticalRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 1280;
  private height = 720;

  // Offscreen shadow compositing canvas + diagonal hatch pattern
  private shadowCanvas: HTMLCanvasElement;
  private shadowCtx: CanvasRenderingContext2D;
  private hatchPattern: CanvasPattern | null = null;

  public camera: CameraState = {
    x: 1200,
    y: 800,
    zoom: 0.55,
    targetX: 1200,
    targetY: 800,
    targetZoom: 0.55,
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not acquire 2D canvas context');
    this.ctx = ctx;

    this.shadowCanvas = document.createElement('canvas');
    const sctx = this.shadowCanvas.getContext('2d');
    if (!sctx) throw new Error('Could not acquire offscreen shadow context');
    this.shadowCtx = sctx;

    this.buildHatchPattern();
    this.resize();
  }

  private buildHatchPattern(): void {
    const pCanvas = document.createElement('canvas');
    pCanvas.width = 16;
    pCanvas.height = 16;
    const pCtx = pCanvas.getContext('2d');
    if (!pCtx) return;

    pCtx.fillStyle = 'rgba(15, 23, 42, 0.54)';
    pCtx.fillRect(0, 0, 16, 16);
    pCtx.strokeStyle = 'rgba(51, 65, 85, 0.55)';
    pCtx.lineWidth = 1.5;
    pCtx.beginPath();
    pCtx.moveTo(-4, 16);
    pCtx.lineTo(16, -4);
    pCtx.moveTo(4, 20);
    pCtx.lineTo(20, 4);
    pCtx.stroke();

    this.hatchPattern = this.shadowCtx.createPattern(pCanvas, 'repeat');
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(320, window.innerWidth);
    this.height = Math.max(320, window.innerHeight);

    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;

    // Shadow layer runs at half logical resolution for crisp performance + soft edges
    this.shadowCanvas.width = Math.max(160, Math.floor(this.width * 0.5));
    this.shadowCanvas.height = Math.max(160, Math.floor(this.height * 0.5));
  }

  fitWorld(worldWidth: number, worldHeight: number): void {
    const padX = 120;
    const padY = 170;
    const zx = (this.width - padX) / Math.max(worldWidth, 1);
    const zy = (this.height - padY) / Math.max(worldHeight, 1);
    const z = clamp(Math.min(zx, zy), 0.28, 1.15);
    this.camera.x = worldWidth * 0.5;
    this.camera.y = worldHeight * 0.5;
    this.camera.targetX = this.camera.x;
    this.camera.targetY = this.camera.y;
    this.camera.zoom = z;
    this.camera.targetZoom = z;
  }

  focusOn(worldX: number, worldY: number, zoom?: number): void {
    this.camera.targetX = worldX;
    this.camera.targetY = worldY;
    if (zoom !== undefined) {
      this.camera.targetZoom = clamp(zoom, 0.24, 2.2);
    }
  }

  panByScreenDelta(dx: number, dy: number): void {
    this.camera.targetX -= dx / this.camera.zoom;
    this.camera.targetY -= dy / this.camera.zoom;
    this.camera.x = this.camera.targetX;
    this.camera.y = this.camera.targetY;
  }

  zoomAtScreenPoint(screenX: number, screenY: number, zoomFactor: number): void {
    const before = this.screenToWorld(screenX, screenY);
    this.camera.targetZoom = clamp(this.camera.targetZoom * zoomFactor, 0.24, 2.25);
    // Shift camera target gently toward cursor so zooming feels anchored
    const afterZoom = this.camera.targetZoom;
    this.camera.targetX = before.x - (screenX - this.width * 0.5) / afterZoom;
    this.camera.targetY = before.y - (screenY - this.height * 0.5) / afterZoom;
  }

  updateCamera(dt: number, worldWidth: number, worldHeight: number): void {
    const smooth = 1 - Math.exp(-12 * dt);
    this.camera.x = lerp(this.camera.x, this.camera.targetX, smooth);
    this.camera.y = lerp(this.camera.y, this.camera.targetY, smooth);
    this.camera.zoom = lerp(this.camera.zoom, this.camera.targetZoom, smooth);

    // Keep camera roughly anchored around arena bounds
    const margin = 420;
    this.camera.targetX = clamp(this.camera.targetX, -margin, worldWidth + margin);
    this.camera.targetY = clamp(this.camera.targetY, -margin, worldHeight + margin);
  }

  screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: this.camera.x + (sx - this.width * 0.5) / this.camera.zoom,
      y: this.camera.y + (sy - this.height * 0.5) / this.camera.zoom,
    };
  }

  worldToScreen(wx: number, wy: number): Vec2 {
    return {
      x: (wx - this.camera.x) * this.camera.zoom + this.width * 0.5,
      y: (wy - this.camera.y) * this.camera.zoom + this.height * 0.5,
    };
  }

  render(world: WorldState, perceived: PerceivedWorld, opts: RenderOptions): void {
    const ctx = this.ctx;
    const shake = opts.effects.getShakeOffset();

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Deep cosmic navy-black background
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    // 2. Apply world-space camera transform
    ctx.save();
    ctx.translate(this.width * 0.5 + shake.x, this.height * 0.5 + shake.y);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    const relayPos = perceived.relayPos ?? { x: 220, y: world.height * 0.5 };

    // 3. Arena boundary & polar light-second naval chart grid
    this.drawNavalChartGrid(ctx, world, relayPos);

    // 4. Gravity Wells & Control Points
    for (const gw of world.gravityWells) {
      this.drawGravityWell(ctx, gw);
    }
    for (const cp of world.controlPoints) {
      this.drawControlPoint(ctx, cp);
    }

    // 5. Dynamic Radio Shadow polygons (carved away where Relay Buoys illuminate!)
    if (opts.viewMode !== 'truth' && perceived.relayPos) {
      this.drawRadioShadows(ctx, world, perceived, relayPos);
    }

    // 6. Ion Storms
    for (const st of world.ionStorms) {
      this.drawIonStorm(ctx, st, world.time);
    }

    // 7. Relay network sightlines & Relay Buoys
    this.drawRelayNetwork(ctx, world, perceived, relayPos);

    // 8. Asteroids
    for (const ast of world.asteroids) {
      this.drawAsteroid(ctx, ast);
    }

    // 9. Thermal trails (from TacticalEffects)
    opts.effects.renderTrails(ctx);

    // 10. Command signal pulses & multi-hop wavefronts
    this.drawCommandPackets(ctx, world, perceived, opts.viewMode);

    // 11. Dual-Compare Mode tethers & Ground-Truth ghosts
    if (opts.viewMode === 'dual' && opts.truthWorld) {
      this.drawDualTruthOverlay(ctx, perceived, opts.truthWorld);
    }

    // 12. Uncertainty cones for delayed contacts (rendered beneath ships)
    if (opts.viewMode !== 'truth') {
      for (const s of perceived.ships) {
        if (s.team === 'enemy' && !s.isGhost && s.uncertaintyRadius > 6) {
          this.drawUncertaintyCone(ctx, s);
        }
      }
    }

    // 13. Selected squad waypoints & predicted future positions on hover
    if (!opts.isMenuBackground) {
      this.drawOrderPreviews(ctx, world, perceived, opts);
    }

    // 14. Projectiles
    for (const p of perceived.projectiles) {
      this.drawProjectile(ctx, p);
    }

    // 15. Ships (perceived or truth)
    for (const s of perceived.ships) {
      const selected = opts.selectedSquadIds.has(s.squadId) && s.team === 'player' && !s.isGhost;
      this.drawShip(ctx, s, selected, world.time, opts.viewMode);
    }

    // 16. Explosions, sparks, ping rings, callouts
    opts.effects.renderEffects(ctx);

    ctx.restore(); // end world-space

    // 17. Screen-space overlays: box selection & tactical cursor ETA readout
    if (!opts.isMenuBackground) {
      this.drawScreenOverlays(ctx, world, perceived, opts);
    }

    ctx.restore();
  }

  private drawNavalChartGrid(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    relayPos: Vec2,
  ): void {
    // Subtle Cartesian background grid (every 200u)
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.35)';
    ctx.lineWidth = 1 / this.camera.zoom;
    ctx.beginPath();
    for (let x = 0; x <= world.width; x += 200) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, world.height);
    }
    for (let y = 0; y <= world.height; y += 200) {
      ctx.moveTo(0, y);
      ctx.lineTo(world.width, y);
    }
    ctx.stroke();

    // Arena tactical border
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.strokeRect(0, 0, world.width, world.height);

    // Polar light-second range rings centered on Command Relay (every 2.0s = 440u)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, world.width, world.height);
    ctx.clip();

    // Local Bubble (180u near-instant telemetry zone)
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.26)';
    ctx.setLineDash([6 / this.camera.zoom, 6 / this.camera.zoom]);
    ctx.lineWidth = 1.2 / this.camera.zoom;
    ctx.beginPath();
    ctx.arc(relayPos.x, relayPos.y, LOCAL_BUBBLE_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Azimuth spokes every 30 deg
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.06)';
    ctx.lineWidth = 1 / this.camera.zoom;
    const maxR = Math.hypot(world.width, world.height);
    ctx.beginPath();
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      ctx.moveTo(relayPos.x, relayPos.y);
      ctx.lineTo(relayPos.x + Math.cos(rad) * maxR, relayPos.y + Math.sin(rad) * maxR);
    }
    ctx.stroke();

    // Concentric light-second rings
    const fontSize = Math.max(10, 11 / this.camera.zoom);
    ctx.font = `500 ${fontSize}px "IBM Plex Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let sec = 2; sec <= 14; sec += 2) {
      const r = sec * SIGNAL_SPEED;
      if (r > maxR + 200) break;
      ctx.strokeStyle = PALETTE.gridLine;
      ctx.lineWidth = 1.1 / this.camera.zoom;
      ctx.beginPath();
      ctx.arc(relayPos.x, relayPos.y, r, 0, Math.PI * 2);
      ctx.stroke();

      // Label ring along horizontal right ray from relay
      const lx = relayPos.x + r + 8 / this.camera.zoom;
      const ly = relayPos.y - 10 / this.camera.zoom;
      if (lx < world.width - 40 && ly > 20 && ly < world.height - 20) {
        ctx.fillStyle = PALETTE.gridLabel;
        ctx.fillText(`+${sec}.0s`, lx, ly);
      }
    }

    // Label local bubble
    ctx.fillStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.fillText('LOCAL <0.2s', relayPos.x + LOCAL_BUBBLE_RADIUS + 6 / this.camera.zoom, relayPos.y + 12 / this.camera.zoom);

    ctx.restore();
  }

  private drawRadioShadows(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    perceived: PerceivedWorld,
    relayPos: Vec2,
  ): void {
    const ferrousAsteroids = world.asteroids.filter((a) => a.ferrous);
    if (ferrousAsteroids.length === 0) return;

    const sctx = this.shadowCtx;
    const sw = this.shadowCanvas.width;
    const sh = this.shadowCanvas.height;
    const scaleFactor = 0.5;

    sctx.save();
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, sw, sh);

    // Apply same world-to-screen transform scaled by 0.5
    sctx.translate(sw * 0.5, sh * 0.5);
    sctx.scale(this.camera.zoom * scaleFactor, this.camera.zoom * scaleFactor);
    sctx.translate(-this.camera.x, -this.camera.y);

    // Clip to arena bounds
    sctx.beginPath();
    sctx.rect(0, 0, world.width, world.height);
    sctx.clip();

    // 1. Paint shadow polygons cast by ferrous asteroids from Command Relay
    sctx.fillStyle = this.hatchPattern ?? PALETTE.shadowFill;
    for (const ast of ferrousAsteroids) {
      const poly = computeAsteroidShadowPolygon(relayPos, ast, Math.hypot(world.width, world.height));
      if (!poly) continue;
      sctx.beginPath();
      sctx.moveTo(poly[0].x, poly[0].y);
      for (let i = 1; i < poly.length; i++) {
        sctx.lineTo(poly[i].x, poly[i].y);
      }
      sctx.closePath();
      sctx.fill();
    }

    // 2. Dynamically carve away shadow wherever an active friendly Relay Buoy has clear LOS
    // (First verify the buoy itself is reachable from Command Relay!)
    const activePlayerBuoys = perceived.buoys.filter((b) => b.team === 'player' && b.active);
    if (activePlayerBuoys.length > 0) {
      sctx.globalCompositeOperation = 'destination-out';
      for (const buoy of activePlayerBuoys) {
        const buoyPath = computeRelayPath(
          relayPos,
          { x: buoy.x, y: buoy.y },
          world.buoys,
          'player',
          world.asteroids,
          world.ionStorms,
        );
        if (!buoyPath.reachable) continue;

        // Build visibility polygon around the buoy by casting rays (72 rays = crisp & fast)
        const rays = 72;
        const maxDist = Math.hypot(world.width, world.height);
        sctx.beginPath();
        for (let r = 0; r <= rays; r++) {
          const ang = (r / rays) * Math.PI * 2;
          const dx = Math.cos(ang);
          const dy = Math.sin(ang);
          let hitDist = maxDist;

          for (let a = 0; a < ferrousAsteroids.length; a++) {
            const ast = ferrousAsteroids[a];
            const fx = buoy.x - ast.x;
            const fy = buoy.y - ast.y;
            const b = 2 * (fx * dx + fy * dy);
            const c = fx * fx + fy * fy - (ast.radius * 0.96) ** 2;
            const disc = b * b - 4 * c;
            if (disc > 0) {
              const t = (-b - Math.sqrt(disc)) * 0.5;
              if (t > 0 && t < hitDist) hitDist = t;
            }
          }

          const px = buoy.x + dx * hitDist;
          const py = buoy.y + dy * hitDist;
          if (r === 0) sctx.moveTo(px, py);
          else sctx.lineTo(px, py);
        }
        sctx.closePath();
        sctx.fillStyle = '#FFFFFF';
        sctx.fill();
      }
      sctx.globalCompositeOperation = 'source-over';
    }

    sctx.restore();

    // Blit carved shadow layer onto main canvas in screen space
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.drawImage(this.shadowCanvas, 0, 0, this.width, this.height);
    ctx.restore();

    // Subtle crisp edge lines for asteroid shadows
    ctx.save();
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.22)';
    ctx.lineWidth = 1 / this.camera.zoom;
    ctx.setLineDash([8 / this.camera.zoom, 6 / this.camera.zoom]);
    for (const ast of ferrousAsteroids) {
      const poly = computeAsteroidShadowPolygon(relayPos, ast, 1200);
      if (!poly) continue;
      ctx.beginPath();
      ctx.moveTo(poly[0].x, poly[0].y);
      ctx.lineTo(poly[3].x, poly[3].y);
      ctx.moveTo(poly[1].x, poly[1].y);
      ctx.lineTo(poly[2].x, poly[2].y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawGravityWell(ctx: CanvasRenderingContext2D, gw: GravityWell): void {
    ctx.save();
    ctx.translate(gw.x, gw.y);

    const grad = ctx.createRadialGradient(0, 0, 8, 0, 0, gw.radius);
    grad.addColorStop(0, 'rgba(167, 139, 250, 0.34)');
    grad.addColorStop(0.45, 'rgba(139, 92, 246, 0.12)');
    grad.addColorStop(1, 'rgba(139, 92, 246, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, gw.radius, 0, Math.PI * 2);
    ctx.fill();

    // Lensing concentric dashed rings
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.32)';
    ctx.lineWidth = 1.2 / this.camera.zoom;
    for (let k = 1; k <= 3; k++) {
      const r = (gw.radius * k) / 3;
      ctx.save();
      ctx.rotate(gw.spinPhase * (k % 2 === 0 ? -0.5 : 0.65));
      ctx.setLineDash([12 / this.camera.zoom, 14 / this.camera.zoom]);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Binary anomaly core
    ctx.fillStyle = '#C4B5FD';
    const orbit = 12;
    ctx.beginPath();
    ctx.arc(Math.cos(gw.spinPhase * 2) * orbit, Math.sin(gw.spinPhase * 2) * orbit, 4.5, 0, Math.PI * 2);
    ctx.arc(-Math.cos(gw.spinPhase * 2) * orbit, -Math.sin(gw.spinPhase * 2) * orbit, 3.2, 0, Math.PI * 2);
    ctx.fill();

    const fs = Math.max(10, 10 / this.camera.zoom);
    ctx.font = `500 ${fs}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = 'rgba(196, 181, 253, 0.72)';
    ctx.textAlign = 'center';
    ctx.fillText('GRAV WELL', 0, gw.radius + 14 / this.camera.zoom);

    ctx.restore();
  }

  private drawControlPoint(ctx: CanvasRenderingContext2D, cp: ControlPoint): void {
    ctx.save();
    ctx.translate(cp.x, cp.y);

    const color =
      cp.owner === 'player'
        ? PALETTE.cyan
        : cp.owner === 'enemy'
          ? PALETTE.crimson
          : '#94A3B8';

    // Capture zone circle
    ctx.fillStyle =
      cp.owner === 'player'
        ? 'rgba(56, 189, 248, 0.08)'
        : cp.owner === 'enemy'
          ? 'rgba(244, 63, 94, 0.08)'
          : 'rgba(148, 163, 184, 0.05)';
    ctx.beginPath();
    ctx.arc(0, 0, cp.radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1.5 / this.camera.zoom;
    ctx.setLineDash([8 / this.camera.zoom, 6 / this.camera.zoom]);
    ctx.beginPath();
    ctx.arc(0, 0, cp.radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Progress arc
    if (Math.abs(cp.captureProgress) > 0.02) {
      ctx.strokeStyle = cp.captureProgress > 0 ? PALETTE.cyan : PALETTE.crimson;
      ctx.lineWidth = 3.2 / this.camera.zoom;
      ctx.beginPath();
      ctx.arc(
        0,
        0,
        cp.radius - 4,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * Math.abs(cp.captureProgress),
      );
      ctx.stroke();
    }

    // Center transponder diamond
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(14, 0);
    ctx.lineTo(0, 14);
    ctx.lineTo(-14, 0);
    ctx.closePath();
    ctx.stroke();

    const fs = Math.max(10, 11 / this.camera.zoom);
    ctx.font = `600 ${fs}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(`TRANSPONDER ${cp.name}`, 0, -cp.radius - 10 / this.camera.zoom);

    ctx.restore();
  }

  private drawIonStorm(ctx: CanvasRenderingContext2D, st: IonStorm, time: number): void {
    const blocking = st.intensity > 0.35;
    ctx.save();
    ctx.translate(st.x, st.y);

    const grad = ctx.createRadialGradient(0, 0, st.radius * 0.1, 0, 0, st.radius);
    const alpha = blocking ? 0.24 * st.intensity : 0.09;
    grad.addColorStop(0, `rgba(251, 146, 60, ${alpha})`);
    grad.addColorStop(0.65, `rgba(245, 158, 11, ${alpha * 0.7})`);
    grad.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, st.radius, 0, Math.PI * 2);
    ctx.fill();

    // Animated interference arcs
    ctx.strokeStyle = blocking ? 'rgba(251, 146, 60, 0.55)' : 'rgba(251, 146, 60, 0.2)';
    ctx.lineWidth = 1.5 / this.camera.zoom;
    ctx.setLineDash([10 / this.camera.zoom, 8 / this.camera.zoom]);
    ctx.beginPath();
    ctx.arc(0, 0, st.radius, time * 0.25, time * 0.25 + Math.PI * 1.7);
    ctx.stroke();
    ctx.setLineDash([]);

    // Label
    const fs = Math.max(10, 10 / this.camera.zoom);
    ctx.font = `500 ${fs}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = blocking ? 'rgba(251, 146, 60, 0.85)' : 'rgba(251, 146, 60, 0.45)';
    ctx.textAlign = 'center';
    ctx.fillText(blocking ? 'ION STORM [COMMS SEVERED]' : 'ION STORM [LOW]', 0, 4);

    ctx.restore();
  }

  private drawRelayNetwork(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    perceived: PerceivedWorld,
    relayPos: Vec2,
  ): void {
    const playerBuoys = perceived.buoys.filter((b) => b.team === 'player');

    // Draw clean sightline links between Command Relay and active friendly Relay Buoys
    ctx.save();
    for (const buoy of playerBuoys) {
      if (!buoy.active) continue;
      const path = computeRelayPath(
        relayPos,
        { x: buoy.x, y: buoy.y },
        world.buoys,
        'player',
        world.asteroids,
        world.ionStorms,
      );
      if (path.reachable && path.hops.length >= 2) {
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.24)';
        ctx.lineWidth = 1.2 / this.camera.zoom;
        ctx.setLineDash([5 / this.camera.zoom, 7 / this.camera.zoom]);
        ctx.beginPath();
        ctx.moveTo(path.hops[0].x, path.hops[0].y);
        for (let i = 1; i < path.hops.length; i++) {
          ctx.lineTo(path.hops[i].x, path.hops[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Draw all visible buoys
    for (const buoy of perceived.buoys) {
      const liveBuoy = world.buoys.find((b) => b.id === buoy.id);
      const flash = liveBuoy?.relayFlash ?? 0;
      const isPlayer = buoy.team === 'player';
      const col = isPlayer ? PALETTE.mint : PALETTE.amber;

      ctx.save();
      ctx.translate(buoy.x, buoy.y);

      if (flash > 0.02) {
        ctx.strokeStyle = col;
        ctx.globalAlpha = flash * 0.7;
        ctx.lineWidth = 2 / this.camera.zoom;
        ctx.beginPath();
        ctx.arc(0, 0, 12 + (1 - flash) * 32, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Octagonal relay node
      ctx.fillStyle = '#0B1324';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(10, 0);
      ctx.lineTo(0, 10);
      ctx.lineTo(-10, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner beacon dot
      ctx.fillStyle = buoy.active ? col : 'rgba(148, 163, 184, 0.5)';
      ctx.beginPath();
      ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
      ctx.fill();

      const fs = Math.max(9, 9.5 / this.camera.zoom);
      ctx.font = `500 ${fs}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.fillText(buoy.active ? 'RELAY' : 'BOOTING...', 0, -15);
      ctx.restore();
    }
    ctx.restore();
  }

  private drawAsteroid(ctx: CanvasRenderingContext2D, ast: Asteroid): void {
    ctx.save();
    ctx.translate(ast.x, ast.y);
    ctx.rotate(ast.rotation);

    ctx.beginPath();
    if (ast.vertices.length > 0) {
      ctx.moveTo(ast.vertices[0].x, ast.vertices[0].y);
      for (let i = 1; i < ast.vertices.length; i++) {
        ctx.lineTo(ast.vertices[i].x, ast.vertices[i].y);
      }
      ctx.closePath();
    } else {
      ctx.arc(0, 0, ast.radius, 0, Math.PI * 2);
    }

    ctx.fillStyle = ast.ferrous ? '#141E30' : '#0E1626';
    ctx.fill();
    ctx.strokeStyle = ast.ferrous ? '#64748B' : '#334155';
    ctx.lineWidth = (ast.ferrous ? 2.2 : 1.3) / this.camera.zoom;
    ctx.stroke();

    // Inner metallic contour rings for Ferrous (radio-blocking) asteroids
    if (ast.ferrous) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1 / this.camera.zoom;
      ctx.beginPath();
      ctx.arc(0, 0, ast.radius * 0.62, 0, Math.PI * 2);
      ctx.stroke();

      ctx.rotate(-ast.rotation);
      const fs = Math.max(9, 10 / this.camera.zoom);
      ctx.font = `500 ${fs}px "IBM Plex Mono", monospace`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.6)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Fe-OCCLUDER', 0, 0);
    }

    ctx.restore();
  }

  private drawCommandPackets(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    perceived: PerceivedWorld,
    viewMode: ViewMode,
  ): void {
    // Draw live queued Synchronized Strike countdown pips at player relay
    if (viewMode !== 'truth') {
      for (const pk of world.packets) {
        if (pk.team === 'player' && world.tick < pk.releaseTick) {
          const origin = pk.hops[0];
          if (!origin) continue;
          const remSec = (pk.releaseTick - world.tick) / 60;
          ctx.save();
          ctx.strokeStyle = PALETTE.mint;
          ctx.lineWidth = 1.6 / this.camera.zoom;
          ctx.setLineDash([4 / this.camera.zoom, 4 / this.camera.zoom]);
          ctx.beginPath();
          ctx.arc(origin.x, origin.y, 40 + remSec * 8, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }
    }

    for (const pk of perceived.packets) {
      this.drawSinglePacket(ctx, pk);
    }
  }

  private drawSinglePacket(ctx: CanvasRenderingContext2D, pk: PerceivedPacket): void {
    if (pk.wavefrontRadius <= 0.5) return;
    const isPlayer = pk.team === 'player';
    const baseColor = pk.blocked
      ? PALETTE.crimson
      : isPlayer
        ? pk.currentHop > 0
          ? PALETTE.mint
          : PALETTE.cyan
        : PALETTE.crimson;

    const nextTarget = pk.hops[Math.min(pk.currentHop + 1, pk.hops.length - 1)] ?? {
      x: pk.targetX,
      y: pk.targetY,
    };
    const aimAngle = Math.atan2(nextTarget.y - pk.originY, nextTarget.x - pk.originX);
    const arcHalf = isPlayer ? 0.36 : 0.42;

    ctx.save();

    // Subtle full faint ping ring
    ctx.strokeStyle = baseColor;
    ctx.globalAlpha = isPlayer ? 0.14 : 0.18;
    ctx.lineWidth = 1.2 / this.camera.zoom;
    ctx.beginPath();
    ctx.arc(pk.originX, pk.originY, pk.wavefrontRadius, 0, Math.PI * 2);
    ctx.stroke();

    // Bright directional wavefront beam arc with chromatic shimmer
    ctx.globalAlpha = 0.88;
    ctx.strokeStyle = baseColor;
    ctx.lineWidth = 3.2 / this.camera.zoom;
    ctx.beginPath();
    ctx.arc(pk.originX, pk.originY, pk.wavefrontRadius, aimAngle - arcHalf, aimAngle + arcHalf);
    ctx.stroke();

    // Secondary chromatic shimmer trail arc slightly behind wavefront
    if (pk.wavefrontRadius > 14) {
      ctx.globalAlpha = 0.38;
      ctx.strokeStyle = isPlayer ? '#A5F3FC' : '#FDA4AF';
      ctx.lineWidth = 1.6 / this.camera.zoom;
      ctx.beginPath();
      ctx.arc(
        pk.originX,
        pk.originY,
        pk.wavefrontRadius - 10,
        aimAngle - arcHalf * 0.78,
        aimAngle + arcHalf * 0.78,
      );
      ctx.stroke();
    }

    // Faint multi-hop route preview line for player pulses
    if (isPlayer && pk.hops.length >= 2) {
      ctx.globalAlpha = pk.blocked ? 0.35 : 0.18;
      ctx.strokeStyle = baseColor;
      ctx.lineWidth = 1.1 / this.camera.zoom;
      ctx.setLineDash([4 / this.camera.zoom, 6 / this.camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(pk.hops[0].x, pk.hops[0].y);
      for (let i = 1; i < pk.hops.length; i++) {
        ctx.lineTo(pk.hops[i].x, pk.hops[i].y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  private drawUncertaintyCone(ctx: CanvasRenderingContext2D, ship: PerceivedShip): void {
    ctx.save();
    ctx.translate(ship.x, ship.y);

    const alpha = clamp(0.28 - ship.signalAgeSec * 0.014, 0.07, 0.28);
    const fillCol = ship.stale
      ? `rgba(251, 146, 60, ${alpha * 0.75})`
      : `rgba(244, 63, 94, ${alpha * 0.65})`;
    const strokeCol = ship.stale
      ? `rgba(251, 146, 60, ${alpha * 1.9})`
      : `rgba(244, 63, 94, ${alpha * 1.8})`;

    // Dashed uncertainty wedge radiating along last known velocity
    ctx.fillStyle = fillCol;
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 1.2 / this.camera.zoom;
    ctx.setLineDash([5 / this.camera.zoom, 5 / this.camera.zoom]);

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(
      0,
      0,
      Math.max(ship.coneLength, ship.uncertaintyRadius),
      ship.coneAngle - ship.coneSpread,
      ship.coneAngle + ship.coneSpread,
    );
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner circular positional drift ring
    ctx.beginPath();
    ctx.arc(0, 0, ship.uncertaintyRadius * 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.restore();
  }

  private drawDualTruthOverlay(
    ctx: CanvasRenderingContext2D,
    perceived: PerceivedWorld,
    truth: PerceivedWorld,
  ): void {
    const truthById = new Map<string, PerceivedShip>();
    for (const ts of truth.ships) {
      if (!ts.isGhost) truthById.set(ts.id, ts);
    }

    ctx.save();
    for (const ps of perceived.ships) {
      if (ps.isGhost || ps.hull === 'command') continue;
      const ts = truthById.get(ps.id);
      if (!ts) continue;
      const delta = dist(ps.x, ps.y, ts.x, ts.y);
      if (delta < 4) continue;

      // Dashed light-cone tether linking Perceived (past) -> Ground Truth (now)
      ctx.strokeStyle =
        ps.team === 'enemy' ? 'rgba(251, 191, 36, 0.72)' : 'rgba(52, 211, 153, 0.65)';
      ctx.lineWidth = 1.4 / this.camera.zoom;
      ctx.setLineDash([4 / this.camera.zoom, 4 / this.camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(ps.x, ps.y);
      ctx.lineTo(ts.x, ts.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Ground-truth wireframe silhouette at actual present position
      ctx.save();
      ctx.translate(ts.x, ts.y);
      ctx.rotate(ts.angle);
      ctx.strokeStyle = ps.team === 'enemy' ? '#FBBF24' : '#34D399';
      ctx.lineWidth = 1.8 / this.camera.zoom;
      this.traceHullPath(ctx, ts.hull, HULL_SPECS[ts.hull].radius);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawOrderPreviews(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    perceived: PerceivedWorld,
    opts: RenderOptions,
  ): void {
    const relayPos = perceived.relayPos;
    const selectedShips = perceived.ships.filter(
      (s) => s.team === 'player' && !s.isGhost && opts.selectedSquadIds.has(s.squadId),
    );

    // 1. Existing active order vectors for selected squads
    ctx.save();
    for (const s of selectedShips) {
      if (s.orderTarget) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
        ctx.lineWidth = 1.4 / this.camera.zoom;
        ctx.setLineDash([6 / this.camera.zoom, 5 / this.camera.zoom]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.orderTarget.x, s.orderTarget.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = PALETTE.cyan;
        ctx.beginPath();
        ctx.arc(s.orderTarget.x, s.orderTarget.y, 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 2. Hover predicted future silhouettes & order vector preview!
    if (opts.hover.visible && selectedShips.length > 0 && relayPos) {
      const hoverPos = opts.hover.worldPos;
      // Group by squad to avoid duplicate lines for 3-ship Interceptor Wing
      const squadRep = new Map<string, PerceivedShip>();
      for (const s of selectedShips) {
        if (!squadRep.has(s.squadId)) squadRep.set(s.squadId, s);
      }

      // Compute delays for Synchronized Strike preview
      const delays = new Map<string, RelayPathResult>();
      let maxDelay = 0;
      for (const [sqId, rep] of squadRep.entries()) {
        const path = computeRelayPath(
          relayPos,
          { x: rep.x, y: rep.y },
          world.buoys,
          'player',
          world.asteroids,
          world.ionStorms,
        );
        delays.set(sqId, path);
        if (path.reachable && path.delaySeconds > maxDelay) {
          maxDelay = path.delaySeconds;
        }
      }

      for (const [sqId, rep] of squadRep.entries()) {
        const path = delays.get(sqId)!;
        const eta = path.reachable
          ? opts.hover.syncStrike
            ? maxDelay
            : path.delaySeconds
          : 0;

        // Predict where the friendly ship will be when our signal arrives!
        const futurePos = path.reachable
          ? predictShipPosition(rep, eta + rep.signalAgeSec)
          : { x: rep.x, y: rep.y };

        // Dotted tether from perceived position -> predicted future position on signal arrival
        if (dist(rep.x, rep.y, futurePos.x, futurePos.y) > 8) {
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
          ctx.lineWidth = 1.2 / this.camera.zoom;
          ctx.setLineDash([3 / this.camera.zoom, 4 / this.camera.zoom]);
          ctx.beginPath();
          ctx.moveTo(rep.x, rep.y);
          ctx.lineTo(futurePos.x, futurePos.y);
          ctx.stroke();
          ctx.setLineDash([]);

          // Ghosted future silhouette
          ctx.save();
          ctx.translate(futurePos.x, futurePos.y);
          ctx.rotate(rep.angle);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
          ctx.lineWidth = 1.4 / this.camera.zoom;
          ctx.setLineDash([3 / this.camera.zoom, 3 / this.camera.zoom]);
          this.traceHullPath(ctx, rep.hull, HULL_SPECS[rep.hull].radius);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        // Order preview ray from predicted future position to hovered cursor
        ctx.strokeStyle = !path.reachable
          ? 'rgba(244, 63, 94, 0.55)'
          : opts.hover.mode === 'attack_corridor'
            ? 'rgba(251, 146, 60, 0.75)'
            : opts.hover.syncStrike
              ? 'rgba(52, 211, 153, 0.6)'
              : 'rgba(56, 189, 248, 0.48)';
        ctx.lineWidth = (opts.hover.mode === 'attack_corridor' ? 2.2 : 1.3) / this.camera.zoom;
        ctx.setLineDash(
          opts.hover.mode === 'attack_corridor'
            ? [10 / this.camera.zoom, 4 / this.camera.zoom]
            : [5 / this.camera.zoom, 5 / this.camera.zoom],
        );
        ctx.beginPath();
        ctx.moveTo(futurePos.x, futurePos.y);
        ctx.lineTo(hoverPos.x, hoverPos.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }

  private drawProjectile(ctx: CanvasRenderingContext2D, p: PerceivedProjectile): void {
    const isPlayer = p.team === 'player';
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);

    if (p.kind === 'rail') {
      // Crisp hyper-velocity railgun lance
      ctx.strokeStyle = isPlayer ? '#7DD3FC' : '#FDA4AF';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.lineTo(10, 0);
      ctx.stroke();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-8, 0);
      ctx.lineTo(11, 0);
      ctx.stroke();
    } else if (p.kind === 'missile') {
      ctx.fillStyle = isPlayer ? PALETTE.mint : PALETTE.amber;
      ctx.beginPath();
      ctx.moveTo(7, 0);
      ctx.lineTo(-5, -3.5);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-5, 3.5);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.strokeStyle = isPlayer ? PALETTE.cyan : PALETTE.crimson;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-7, 0);
      ctx.lineTo(5, 0);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawShip(
    ctx: CanvasRenderingContext2D,
    ship: PerceivedShip,
    selected: boolean,
    time: number,
    viewMode: ViewMode,
  ): void {
    const spec = HULL_SPECS[ship.hull];
    const isPlayer = ship.team === 'player';
    const ageFade =
      viewMode === 'truth'
        ? 1
        : ship.stale
          ? clamp(0.65 - ship.signalAgeSec * 0.045, 0.22, 0.65)
          : isPlayer
            ? 1
            : clamp(1 - ship.signalAgeSec * 0.045, 0.45, 1);

    const primaryColor = ship.isGhost
      ? '#67E8F9'
      : isPlayer
        ? ship.inRadioShadow
          ? '#94A3B8'
          : PALETTE.cyan
        : ship.stale
          ? PALETTE.amber
          : PALETTE.crimson;

    ctx.save();
    ctx.translate(ship.x, ship.y);
    ctx.globalAlpha = ship.isGhost ? 0.58 + 0.15 * Math.sin(time * 9) : ageFade;

    // Aegis Frigate directional flak cone
    if (spec.hasFlakCone && ship.hull === 'frigate') {
      ctx.save();
      ctx.fillStyle = isPlayer ? 'rgba(56, 189, 248, 0.09)' : 'rgba(244, 63, 94, 0.09)';
      ctx.strokeStyle = isPlayer ? 'rgba(56, 189, 248, 0.26)' : 'rgba(244, 63, 94, 0.26)';
      ctx.lineWidth = 1 / this.camera.zoom;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, spec.flakRange, ship.flakConeAngle - spec.flakArc, ship.flakConeAngle + spec.flakArc);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Selection tactical corner brackets
    if (selected) {
      const r = spec.radius + 9;
      ctx.strokeStyle = PALETTE.mint;
      ctx.lineWidth = 2 / this.camera.zoom;
      const arm = 7;
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(sx * r, sy * (r - arm));
          ctx.lineTo(sx * r, sy * r);
          ctx.lineTo(sx * (r - arm), sy * r);
          ctx.stroke();
        }
      }
    }

    // Hull vector icon
    ctx.save();
    ctx.rotate(ship.angle);
    this.traceHullPath(ctx, ship.hull, spec.radius);
    ctx.fillStyle = ship.isGhost ? 'rgba(56, 189, 248, 0.18)' : '#0B1324';
    ctx.fill();
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = (ship.hull === 'command' ? 2.6 : 1.8) / this.camera.zoom;
    if (ship.isGhost || ship.stale) {
      ctx.setLineDash([4 / this.camera.zoom, 3 / this.camera.zoom]);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Accent core line
    ctx.fillStyle = primaryColor;
    ctx.beginPath();
    ctx.arc(0, 0, ship.hull === 'command' ? 6 : 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Compact HP & Shield bars beneath hull
    if (!ship.isGhost) {
      const barW = Math.max(22, spec.radius * 1.9);
      const barY = spec.radius + 7;
      const hpRatio = clamp(ship.hp / Math.max(ship.maxHp, 1), 0, 1);
      const shRatio = clamp(ship.shield / Math.max(ship.maxShield, 1), 0, 1);

      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(-barW * 0.5, barY, barW, 3.2);
      ctx.fillStyle = isPlayer ? PALETTE.mint : PALETTE.crimson;
      ctx.fillRect(-barW * 0.5, barY, barW * hpRatio, 3.2);

      if (ship.maxShield > 0 && shRatio > 0.01) {
        ctx.fillStyle = PALETTE.cyan;
        ctx.fillRect(-barW * 0.5, barY - 3, barW * shRatio, 1.8);
      }
    }

    // Signal age tag (`-3.4s`) or status badge
    const fs = Math.max(9.5, 10 / this.camera.zoom);
    ctx.font = `500 ${fs}px "IBM Plex Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    if (ship.isGhost) {
      ctx.fillStyle = '#67E8F9';
      ctx.fillText('PHANTOM DECOY', 0, -spec.radius - 6);
    } else if (ship.hull === 'command') {
      ctx.fillStyle = primaryColor;
      ctx.fillText(isPlayer ? 'CMD RELAY' : 'ENEMY CORE', 0, -spec.radius - 8);
    } else if (viewMode !== 'truth' && ship.signalAgeSec >= 0.4) {
      ctx.fillStyle = ship.stale
        ? PALETTE.amber
        : isPlayer
          ? 'rgba(148, 163, 184, 0.8)'
          : 'rgba(253, 164, 175, 0.92)';
      const tag = ship.stale
        ? `LOST -${ship.signalAgeSec.toFixed(1)}s`
        : `-${ship.signalAgeSec.toFixed(1)}s`;
      ctx.fillText(tag, 0, -spec.radius - 5);
    }

    ctx.restore();
  }

  private traceHullPath(ctx: CanvasRenderingContext2D, hull: HullClass, r: number): void {
    ctx.beginPath();
    switch (hull) {
      case 'command': {
        // Hexagonal armored command citadel
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        break;
      }
      case 'scout': {
        // Sleek recon dart
        ctx.moveTo(r * 1.25, 0);
        ctx.lineTo(-r * 0.9, -r * 0.72);
        ctx.lineTo(-r * 0.45, 0);
        ctx.lineTo(-r * 0.9, r * 0.72);
        ctx.closePath();
        break;
      }
      case 'interceptor': {
        // Sharp swept chevron striker
        ctx.moveTo(r * 1.35, 0);
        ctx.lineTo(-r * 0.85, -r * 0.95);
        ctx.lineTo(-r * 0.35, 0);
        ctx.lineTo(-r * 0.85, r * 0.95);
        ctx.closePath();
        break;
      }
      case 'corvette': {
        // Elongated twin-rail sniper lance
        ctx.moveTo(r * 1.45, -r * 0.22);
        ctx.lineTo(r * 1.45, r * 0.22);
        ctx.lineTo(r * 0.2, r * 0.62);
        ctx.lineTo(-r * 1.1, r * 0.55);
        ctx.lineTo(-r * 0.85, 0);
        ctx.lineTo(-r * 1.1, -r * 0.55);
        ctx.lineTo(r * 0.2, -r * 0.62);
        ctx.closePath();
        break;
      }
      case 'frigate': {
        // Heavy shield-prow Aegis cruiser
        ctx.moveTo(r * 1.05, -r * 0.45);
        ctx.lineTo(r * 1.2, 0);
        ctx.lineTo(r * 1.05, r * 0.45);
        ctx.lineTo(0, r * 0.92);
        ctx.lineTo(-r * 1.0, r * 0.68);
        ctx.lineTo(-r * 1.0, -r * 0.68);
        ctx.lineTo(0, -r * 0.92);
        ctx.closePath();
        break;
      }
      case 'spoofer': {
        // EW diamond antenna hull
        ctx.moveTo(r * 1.1, 0);
        ctx.lineTo(0, r * 0.95);
        ctx.lineTo(-r * 1.1, 0);
        ctx.lineTo(0, -r * 0.95);
        ctx.closePath();
        break;
      }
    }
  }

  private drawScreenOverlays(
    ctx: CanvasRenderingContext2D,
    world: WorldState,
    perceived: PerceivedWorld,
    opts: RenderOptions,
  ): void {
    // 1. Box-selection rectangle
    if (opts.hover.boxSelectStart && opts.hover.boxSelectCurrent) {
      const a = opts.hover.boxSelectStart;
      const b = opts.hover.boxSelectCurrent;
      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.abs(b.x - a.x);
      const rh = Math.abs(b.y - a.y);

      ctx.save();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.strokeStyle = PALETTE.cyan;
      ctx.lineWidth = 1.2;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    // 2. Live Cursor Light-Delay Readout (`+3.9s`, `858u`, or `RADIO SHADOW`)
    if (opts.hover.visible && perceived.relayPos) {
      const sp = opts.hover.screenPos;
      const wp = opts.hover.worldPos;
      if (wp.x < 0 || wp.x > world.width || wp.y < 0 || wp.y > world.height) return;

      const path = computeRelayPath(
        perceived.relayPos,
        wp,
        world.buoys,
        'player',
        world.asteroids,
        world.ionStorms,
      );

      ctx.save();
      const labelX = Math.min(sp.x + 16, this.width - 155);
      const labelY = Math.max(sp.y - 16, 68);

      let text: string;
      let accent: string;
      if (!path.reachable) {
        text = path.blockedBy === 'ion_storm' ? 'ION BLOCKED' : 'RADIO SHADOW';
        accent = PALETTE.crimson;
      } else {
        const hopPrefix = path.hopCount > 1 ? `${path.hopCount}-HOP ` : '';
        text = `${hopPrefix}+${path.delaySeconds.toFixed(1)}s · ${Math.round(path.totalDistance)}u`;
        accent = path.hopCount > 1 ? PALETTE.mint : PALETTE.cyan;
      }

      if (opts.hover.mode === 'attack_corridor') {
        text = `FIRE CORRIDOR · ${text}`;
        accent = PALETTE.amber;
      } else if (opts.hover.syncStrike && opts.selectedSquadIds.size > 1) {
        text = `SYNC STRIKE · ${text}`;
        accent = PALETTE.mint;
      }

      ctx.font = '500 11px "IBM Plex Mono", monospace';
      const tw = ctx.measureText(text).width;
      const padX = 7;
      const boxH = 22;

      ctx.fillStyle = 'rgba(6, 10, 18, 0.86)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(labelX, labelY - boxH + 4, tw + padX * 2, boxH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, labelX + padX, labelY - boxH * 0.5 + 4);
      ctx.restore();
    }
  }
}

export type { CommandPacket };
