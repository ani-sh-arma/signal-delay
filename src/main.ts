import './styles/main.css';
import {
  DT,
  HULL_SPECS,
  REPLAY_SAMPLE_STRIDE,
  TICK_RATE,
  type DoctrineConfig,
  type PerceivedPacket,
  type PerceivedProjectile,
  type PerceivedShip,
  type PerceivedWorld,
  type SectorConfig,
  type Vec2,
  type WorldSnapshot,
  type WorldState,
} from './sim/types';
import { clamp, dist } from './sim/math';
import { CAMPAIGN_SECTORS } from './sim/sectors';
import {
  createWorld,
  issueOrder,
  issueSynchronizedOrders,
  stepWorld,
} from './sim/engine';
import {
  computeRelayPath,
  computeTelemetryDelaySec,
  getCommandRelayPos,
  samplePerceivedWorld,
} from './sim/telemetry';
import { TacticalEffects, type ViewMode } from './render/effects';
import { TacticalRenderer, type HoverPreviewState } from './render/canvasRenderer';
import { TacticalAudio } from './audio/synth';
import { TacticalHud, type TimeScale } from './ui/hud';
import { TacticalMenu } from './ui/menus';

/**
 * Reconstructs a PerceivedWorld at any scrubbed frame index inside `world.replayArchive`
 * for the Post-Match Ground-Truth Replay scrubber (Commander View / Dual Compare / Ground Truth).
 */
export function buildReplayPerceivedWorld(
  world: WorldState,
  frameIndex: number,
  showGroundTruth: boolean,
): PerceivedWorld {
  const archive = world.replayArchive;
  const safeIdx = clamp(frameIndex, 0, Math.max(0, archive.length - 1));
  const currentFrame = archive[safeIdx];
  if (!currentFrame) {
    return samplePerceivedWorld(world, 'player', { showGroundTruth, updateMemory: false });
  }

  const curSnap = currentFrame.snapshot;
  const relayShip = curSnap.ships.find((s) => s.team === 'player' && s.hull === 'command');
  const relayPos: Vec2 | null = relayShip ? { x: relayShip.x, y: relayShip.y } : null;

  const framesPerSec = TICK_RATE / REPLAY_SAMPLE_STRIDE; // 10 Hz

  const lookupSnapAtDelay = (delaySec: number): WorldSnapshot => {
    const backFrames = Math.round(clamp(delaySec, 0, 15) * framesPerSec);
    const idx = clamp(safeIdx - backFrames, 0, safeIdx);
    return archive[idx]?.snapshot ?? curSnap;
  };

  if (showGroundTruth) {
    const ships: PerceivedShip[] = curSnap.ships.map((s) => ({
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
      orderTarget:
        s.orderTargetX !== null && s.orderTargetY !== null
          ? { x: s.orderTargetX, y: s.orderTargetY }
          : null,
    }));

    for (const g of curSnap.ghosts) {
      ships.push({
        id: g.id,
        squadId: g.id,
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

    const projectiles: PerceivedProjectile[] = curSnap.projectiles.map((p) => ({
      ...p,
      signalAgeSec: 0,
    }));
    const packets: PerceivedPacket[] = curSnap.packets.map((pk) => ({
      ...pk,
      signalAgeSec: 0,
    }));

    return {
      observer: 'player',
      tick: curSnap.tick,
      time: curSnap.time,
      relayPos,
      ships,
      projectiles,
      buoys: curSnap.buoys,
      packets,
      lastKnownContacts: new Map(),
    };
  }

  // Light-delayed Commander View reconstructed from replay archive!
  const stormObjs = curSnap.ionStorms.map((st) => ({
    ...st,
    vx: 0,
    vy: 0,
    minX: 0,
    maxX: world.width,
    minY: 0,
    maxY: world.height,
    pulsePhase: 0,
  }));

  const ships: PerceivedShip[] = [];
  for (const s of curSnap.ships) {
    if (s.team === 'player' && s.hull === 'command') {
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
        signalAgeSec: 0,
        inRadioShadow: false,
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
        orderTarget: null,
      });
      continue;
    }

    const path = computeRelayPath(
      relayPos,
      { x: s.x, y: s.y },
      curSnap.buoys,
      'player',
      world.asteroids,
      stormObjs,
    );
    if (!path.reachable) continue;

    const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
    const histSnap = lookupSnapAtDelay(delaySec);
    const hs = histSnap.ships.find((cand) => cand.id === s.id);
    if (!hs) continue;

    const spec = HULL_SPECS[hs.hull];
    const spd = Math.hypot(hs.vx, hs.vy);
    const coneAngle = spd > 6 ? Math.atan2(hs.vy, hs.vx) : hs.angle;
    const coneLength = clamp((spd * 0.85 + Math.max(spec.maxSpeed, 15) * 0.25) * delaySec, 12, 480);
    const uncRadius = clamp(spec.radius + Math.max(spec.maxSpeed, 15) * 0.36 * delaySec, spec.radius, 320);

    ships.push({
      id: hs.id,
      squadId: hs.squadId,
      team: hs.team,
      hull: hs.hull,
      x: hs.x,
      y: hs.y,
      vx: hs.vx,
      vy: hs.vy,
      angle: hs.angle,
      hp: hs.hp,
      maxHp: hs.maxHp,
      shield: hs.shield,
      maxShield: hs.maxShield,
      signalAgeSec: delaySec,
      inRadioShadow: false,
      stale: false,
      uncertaintyRadius: hs.team === 'enemy' ? uncRadius : uncRadius * 0.4,
      coneAngle,
      coneSpread: 0.48,
      coneLength: hs.team === 'enemy' ? coneLength : coneLength * 0.3,
      isGhost: false,
      thermalSignature: hs.thermalSignature,
      flakConeAngle: hs.flakConeAngle,
      buoysRemaining: hs.buoysRemaining,
      hopCount: path.hopCount,
      orderTarget:
        hs.orderTargetX !== null && hs.orderTargetY !== null
          ? { x: hs.orderTargetX, y: hs.orderTargetY }
          : null,
    });
  }

  const projectiles: PerceivedProjectile[] = [];
  for (const p of curSnap.projectiles) {
    const path = computeRelayPath(
      relayPos,
      { x: p.x, y: p.y },
      curSnap.buoys,
      'player',
      world.asteroids,
      stormObjs,
    );
    if (!path.reachable) continue;
    const delaySec = computeTelemetryDelaySec(path.totalDistance, path.hopCount);
    const hp = lookupSnapAtDelay(delaySec).projectiles.find((cand) => cand.id === p.id);
    if (hp) projectiles.push({ ...hp, signalAgeSec: delaySec });
  }

  const packets: PerceivedPacket[] = curSnap.packets.map((pk) => ({
    ...pk,
    signalAgeSec: pk.team === 'player' ? 0 : 1.5,
  }));

  return {
    observer: 'player',
    tick: curSnap.tick,
    time: curSnap.time,
    relayPos,
    ships,
    projectiles,
    buoys: curSnap.buoys,
    packets,
    lastKnownContacts: new Map(),
  };
}

class SignalDelayApp {
  private canvas: HTMLCanvasElement;
  private renderer: TacticalRenderer;
  private effects: TacticalEffects;
  private audio: TacticalAudio;
  private hud: TacticalHud;
  private menu: TacticalMenu;

  private world: WorldState;
  private timeScale: TimeScale = 1;
  private lastNonZeroTimeScale: TimeScale = 1;
  private simAccumulator = 0;

  private selectedSquadIds = new Set<string>();
  private syncStrikeToggle = false;
  private shiftHeld = false;
  private attackCorridorMode = false;
  private doctrineOpen = false;
  private viewMode: ViewMode = 'commander';
  private hasStartedGame = false;
  private outcomeHandled = false;

  // Replay state
  private inReplay = false;
  private replayPlaying = true;
  private replayFloatIndex = 0;
  private replaySpeed = 1;

  // Input & camera pan state
  private keysDown = new Set<string>();
  private isMiddlePanning = false;
  private isLeftDragging = false;
  private leftDownScreen: Vec2 | null = null;
  private lastPanScreen: Vec2 = { x: 0, y: 0 };
  private hoverScreen: Vec2 = { x: 0, y: 0 };
  private pointerInsideCanvas = false;

  // Touch gestures
  private activeTouches = new Map<number, Vec2>();
  private lastPinchDist = 0;

  private lastFrameMs = 0;
  private hudFrameCounter = 0;

  constructor() {
    const canvas = document.getElementById('tactical-canvas') as HTMLCanvasElement | null;
    const hudRoot = document.getElementById('hud-root');
    const menuRoot = document.getElementById('menu-root');
    if (!canvas || !hudRoot || !menuRoot) {
      throw new Error('Missing root DOM elements');
    }

    this.canvas = canvas;
    this.renderer = new TacticalRenderer(canvas);
    this.effects = new TacticalEffects();
    this.audio = new TacticalAudio();

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.effects.setReducedMotion(Boolean(prefersReduced));

    // Boot background demo world for the title screen
    this.world = createWorld(CAMPAIGN_SECTORS[0]);
    this.renderer.fitWorld(this.world.width, this.world.height);

    this.hud = new TacticalHud(hudRoot, {
      onSetTimeScale: (scale) => this.setTimeScale(scale),
      onSelectSquad: (id, additive) => this.selectSquad(id, additive),
      onFocusSquad: (id) => this.focusSquad(id),
      onUpdateDoctrine: (patch) => this.issueDoctrineUpdate(patch),
      onToggleSyncStrike: () => {
        this.audio.playUiClick();
        this.syncStrikeToggle = !this.syncStrikeToggle;
        if (this.syncStrikeToggle) {
          this.hud.showToast('Synchronized Strike armed — orders will land simultaneously', 'good');
        }
      },
      onToggleAttackCorridor: () => {
        this.audio.playUiClick();
        this.attackCorridorMode = !this.attackCorridorMode;
        if (this.attackCorridorMode) {
          this.hud.showToast('Fire Corridor mode — right-click target bearing', 'info');
        }
      },
      onDeployBuoy: () => this.issueBuoyOrder(),
      onActivateSpoofer: () => this.issueSpooferOrder(),
      onHoldPosition: () => this.issueHoldOrder(),
      onToggleMute: () => {
        this.audio.unlock();
        this.audio.setMuted(!this.audio.isMuted());
      },
      onOpenMenu: () => {
        this.audio.playUiClick();
        this.menu.show(this.hasStartedGame);
      },
      onRestartSector: () => this.startSector(this.world.sector),
      onNextSector: () => this.launchNextSector(),
      onEnterReplay: () => this.enterReplay(),
      onExitReplay: () => this.exitReplay(),
      onReplayTogglePlay: () => {
        this.audio.playUiClick();
        this.replayPlaying = !this.replayPlaying;
      },
      onReplaySeek: (idx) => {
        this.replayFloatIndex = clamp(idx, 0, Math.max(0, this.world.replayArchive.length - 1));
        this.effects.clear();
      },
      onReplaySetSpeed: (sp) => {
        this.audio.playUiClick();
        this.replaySpeed = sp;
      },
      onReplaySetViewMode: (mode) => {
        this.audio.playUiClick();
        this.viewMode = mode;
        this.effects.clear();
      },
    });

    this.menu = new TacticalMenu(menuRoot, {
      onStartSector: (sector) => {
        this.audio.unlock();
        this.audio.playUiClick();
        this.startSector(sector);
      },
      onResumeCurrent: () => {
        this.audio.unlock();
        this.audio.playUiClick();
      },
    });

    // Hide HUD initially while title menu is open
    hudRoot.style.display = 'none';

    this.bindInputEvents();
    this.lastFrameMs = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  private startSector(sector: SectorConfig): void {
    this.hasStartedGame = true;
    this.inReplay = false;
    this.outcomeHandled = false;
    this.viewMode = 'commander';
    this.timeScale = 1;
    this.lastNonZeroTimeScale = 1;
    this.simAccumulator = 0;
    this.syncStrikeToggle = false;
    this.attackCorridorMode = false;
    this.doctrineOpen = false;

    this.world = createWorld(sector);
    this.effects.clear();
    this.audio.clearScheduled();
    this.renderer.fitWorld(this.world.width, this.world.height);

    // Auto-select first combat squad
    this.selectedSquadIds.clear();
    const firstCombat = this.world.squads.find(
      (sq) => sq.team === 'player' && sq.hull !== 'command',
    );
    if (firstCombat) {
      this.selectedSquadIds.add(firstCombat.id);
    }

    const hudRoot = document.getElementById('hud-root');
    if (hudRoot) hudRoot.style.display = 'block';
    this.hud.resetForSector(sector.id);
    this.hud.showToast(`Sector ${sector.index > 0 ? `0${sector.index}` : 'SKM'}: ${sector.title}`, 'info');
  }

  private launchNextSector(): void {
    const idx = this.world.sector.index;
    const next = CAMPAIGN_SECTORS.find((s) => s.index === idx + 1);
    if (next) {
      this.startSector(next);
    } else {
      this.menu.show(false);
    }
  }

  private setTimeScale(scale: TimeScale): void {
    this.audio.unlock();
    this.audio.playUiClick();
    if (scale > 0) this.lastNonZeroTimeScale = scale;
    this.timeScale = scale;
  }

  private selectSquad(squadId: string, additive: boolean): void {
    this.audio.unlock();
    this.audio.playUiClick();
    if (!additive) {
      this.selectedSquadIds.clear();
      this.selectedSquadIds.add(squadId);
    } else if (this.selectedSquadIds.has(squadId)) {
      this.selectedSquadIds.delete(squadId);
    } else {
      this.selectedSquadIds.add(squadId);
    }
  }

  private focusSquad(squadId: string): void {
    const ships = this.world.ships.filter((s) => s.alive && s.squadId === squadId);
    if (ships.length === 0) return;
    const cx = ships.reduce((a, s) => a + s.x, 0) / ships.length;
    const cy = ships.reduce((a, s) => a + s.y, 0) / ships.length;
    this.renderer.focusOn(cx, cy, Math.max(this.renderer.camera.targetZoom, 0.72));
  }

  private getActiveSelectedSquadIds(): string[] {
    return [...this.selectedSquadIds].filter((sqId) =>
      this.world.ships.some((s) => s.alive && s.team === 'player' && s.squadId === sqId),
    );
  }

  private issueDoctrineUpdate(patch: Partial<DoctrineConfig>): void {
    this.audio.unlock();
    const squadIds = this.getActiveSelectedSquadIds();
    if (squadIds.length === 0) {
      this.hud.showToast('Select a squadron to update doctrines', 'warn');
      return;
    }
    for (const sqId of squadIds) {
      issueOrder(this.world, 'player', sqId, { kind: 'set_doctrine', doctrine: patch });
    }
    this.hud.showToast('Doctrine update transmitted via radio pulse', 'good');
  }

  private issueBuoyOrder(targetPos?: Vec2): void {
    this.audio.unlock();
    const squadIds = this.getActiveSelectedSquadIds();
    let sent = 0;
    for (const sqId of squadIds) {
      const hasBuoys = this.world.ships.some(
        (s) => s.alive && s.squadId === sqId && s.buoysRemaining > 0,
      );
      if (hasBuoys) {
        issueOrder(this.world, 'player', sqId, { kind: 'deploy_buoy', targetPos });
        sent++;
      }
    }
    if (sent === 0) {
      this.hud.showToast('Select a Scout Probe with Relay Buoys remaining', 'warn');
    } else {
      this.hud.showToast('Relay Buoy deployment order transmitted', 'good');
    }
  }

  private issueSpooferOrder(): void {
    this.audio.unlock();
    const squadIds = this.getActiveSelectedSquadIds();
    let sent = 0;
    for (const sqId of squadIds) {
      const canSpoof = this.world.ships.some(
        (s) => s.alive && s.squadId === sqId && HULL_SPECS[s.hull].hasSpoofer && s.abilityCooldown <= 0,
      );
      if (canSpoof) {
        issueOrder(this.world, 'player', sqId, { kind: 'activate_spoofer' });
        sent++;
      }
    }
    if (sent === 0) {
      this.hud.showToast('Select a ready Spoofer Drone to broadcast phantoms', 'warn');
    } else {
      this.hud.showToast('Phantom Fleet broadcast order transmitted', 'good');
    }
  }

  private issueHoldOrder(): void {
    this.audio.unlock();
    const squadIds = this.getActiveSelectedSquadIds();
    for (const sqId of squadIds) {
      issueOrder(this.world, 'player', sqId, { kind: 'hold' });
    }
    if (squadIds.length > 0) {
      this.hud.showToast('Hold-position order transmitted', 'info');
    }
  }

  private issueSpatialRightClickOrder(worldPos: Vec2, perceived: PerceivedWorld): void {
    this.audio.unlock();
    const squadIds = this.getActiveSelectedSquadIds();
    if (squadIds.length === 0) {
      this.hud.showToast('Left-click a squadron first (or press 1–5)', 'warn');
      return;
    }

    const clampedPos: Vec2 = {
      x: clamp(worldPos.x, 40, this.world.width - 40),
      y: clamp(worldPos.y, 40, this.world.height - 40),
    };

    // Did player right-click near a perceived enemy contact? -> Intercept!
    const useAttackCorridor = this.attackCorridorMode || this.keysDown.has('KeyA');
    let clickedEnemyId: string | undefined;
    if (!useAttackCorridor) {
      for (const s of perceived.ships) {
        if (s.team === 'enemy' && dist(s.x, s.y, clampedPos.x, clampedPos.y) <= HULL_SPECS[s.hull].radius + 22) {
          clickedEnemyId = s.id;
          break;
        }
      }
    }

    const isSync = (this.syncStrikeToggle || this.shiftHeld) && squadIds.length > 1;
    const requests = squadIds.map((sqId, idx) => {
      // Spread multi-squad move destinations slightly so squads don't stack on 1 pixel
      const angleSpread = squadIds.length > 1 ? (idx - (squadIds.length - 1) * 0.5) * 46 : 0;
      const dest: Vec2 =
        useAttackCorridor || clickedEnemyId
          ? clampedPos
          : {
              x: clamp(clampedPos.x, 50, this.world.width - 50),
              y: clamp(clampedPos.y + angleSpread, 50, this.world.height - 50),
            };

      if (useAttackCorridor) {
        return {
          squadId: sqId,
          order: { kind: 'attack_corridor' as const, targetPos: dest },
        };
      }
      if (clickedEnemyId) {
        return {
          squadId: sqId,
          order: {
            kind: 'intercept' as const,
            targetPos: dest,
            targetEntityId: clickedEnemyId,
          },
        };
      }
      return {
        squadId: sqId,
        order: { kind: 'move' as const, targetPos: dest },
      };
    });

    const packets = isSync
      ? issueSynchronizedOrders(this.world, 'player', requests)
      : requests
          .map((r) => issueOrder(this.world, 'player', r.squadId, r.order))
          .filter((p): p is NonNullable<typeof p> => p !== null);

    const anyBlocked = packets.some((p) => p.blocked);
    if (anyBlocked) {
      this.hud.showToast('RADIO SHADOW — deploy a Scout Relay Buoy for LOS', 'warn');
    } else if (isSync) {
      this.hud.showToast(`Synchronized Strike queued for ${packets.length} squadrons`, 'good');
      this.syncStrikeToggle = false;
    }

    if (this.attackCorridorMode) {
      this.attackCorridorMode = false;
    }
  }

  private enterReplay(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.inReplay = true;
    this.replayPlaying = true;
    this.replayFloatIndex = 0;
    this.replaySpeed = 1;
    this.viewMode = 'dual';
    this.effects.clear();
    this.audio.clearScheduled();
    this.renderer.fitWorld(this.world.width, this.world.height);
  }

  private exitReplay(): void {
    this.audio.playUiClick();
    this.inReplay = false;
    this.viewMode = 'commander';
    this.effects.clear();
  }

  private bindInputEvents(): void {
    window.addEventListener('resize', () => this.renderer.resize());

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerenter', () => {
      this.pointerInsideCanvas = true;
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.pointerInsideCanvas = false;
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.menu.isOpen()) return;
      this.audio.unlock();

      if (e.button === 1 || (e.button === 0 && e.altKey)) {
        this.isMiddlePanning = true;
        this.lastPanScreen = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button === 0 && !this.inReplay) {
        this.isLeftDragging = true;
        this.leftDownScreen = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button === 2 && !this.inReplay && this.world.outcome === 'playing') {
        const wp = this.renderer.screenToWorld(e.clientX, e.clientY);
        const perceived = samplePerceivedWorld(this.world, 'player', {
          showGroundTruth: false,
          updateMemory: false,
        });
        this.issueSpatialRightClickOrder(wp, perceived);
      }
    });

    window.addEventListener('mousemove', (e) => {
      this.hoverScreen = { x: e.clientX, y: e.clientY };
      if (this.isMiddlePanning) {
        const dx = e.clientX - this.lastPanScreen.x;
        const dy = e.clientY - this.lastPanScreen.y;
        this.renderer.panByScreenDelta(dx, dy);
        this.lastPanScreen = { x: e.clientX, y: e.clientY };
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 1 || this.isMiddlePanning) {
        this.isMiddlePanning = false;
      }

      if (e.button === 0 && this.isLeftDragging && this.leftDownScreen) {
        const start = this.leftDownScreen;
        const end = { x: e.clientX, y: e.clientY };
        const dragDist = dist(start.x, start.y, end.x, end.y);
        this.isLeftDragging = false;
        this.leftDownScreen = null;

        if (!this.menu.isOpen() && !this.inReplay) {
          this.handleLeftSelection(start, end, dragDist, e.shiftKey);
        }
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.menu.isOpen()) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        this.renderer.zoomAtScreenPoint(e.clientX, e.clientY, factor);
      },
      { passive: false },
    );

    // Touch controls for mobile / tablet browsers
    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        if (this.menu.isOpen()) return;
        this.audio.unlock();
        for (const t of Array.from(e.changedTouches)) {
          this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
        if (this.activeTouches.size === 2) {
          const pts = [...this.activeTouches.values()];
          this.lastPinchDist = dist(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
        }
      },
      { passive: true },
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (this.menu.isOpen()) return;
        e.preventDefault();
        if (e.touches.length === 1) {
          const t = e.touches[0];
          const prev = this.activeTouches.get(t.identifier);
          if (prev) {
            this.renderer.panByScreenDelta(t.clientX - prev.x, t.clientY - prev.y);
          }
          this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        } else if (e.touches.length === 2) {
          const t0 = e.touches[0];
          const t1 = e.touches[1];
          const newDist = dist(t0.clientX, t0.clientY, t1.clientX, t1.clientY);
          if (this.lastPinchDist > 10) {
            const cx = (t0.clientX + t1.clientX) * 0.5;
            const cy = (t0.clientY + t1.clientY) * 0.5;
            this.renderer.zoomAtScreenPoint(cx, cy, newDist / this.lastPinchDist);
          }
          this.lastPinchDist = newDist;
          this.activeTouches.set(t0.identifier, { x: t0.clientX, y: t0.clientY });
          this.activeTouches.set(t1.identifier, { x: t1.clientX, y: t1.clientY });
        }
      },
      { passive: false },
    );

    this.canvas.addEventListener('touchend', (e) => {
      for (const t of Array.from(e.changedTouches)) {
        this.activeTouches.delete(t.identifier);
      }
      if (this.activeTouches.size < 2) {
        this.lastPinchDist = 0;
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === 'Shift') this.shiftHeld = true;

      if (e.key === 'Escape') {
        if (this.menu.isOpen() && this.hasStartedGame) {
          this.menu.hide();
        } else if (!this.menu.isOpen()) {
          if (this.attackCorridorMode) {
            this.attackCorridorMode = false;
          } else {
            this.menu.show(this.hasStartedGame);
          }
        }
        return;
      }

      if (this.menu.isOpen()) return;
      this.keysDown.add(e.code);

      if (e.code === 'Space') {
        e.preventDefault();
        if (this.inReplay) {
          this.replayPlaying = !this.replayPlaying;
        } else {
          this.setTimeScale(this.timeScale === 0 ? this.lastNonZeroTimeScale : 0);
        }
        return;
      }

      if (this.inReplay) {
        if (e.key.toLowerCase() === 'v') {
          const order: ViewMode[] = ['commander', 'dual', 'truth'];
          this.viewMode = order[(order.indexOf(this.viewMode) + 1) % order.length];
        }
        return;
      }

      const key = e.key.toLowerCase();

      if (key >= '1' && key <= '9') {
        const num = Number(key);
        const sq = this.world.squads.find((s) => s.team === 'player' && s.hotkey === num);
        if (sq) {
          this.selectSquad(sq.id, e.shiftKey);
        }
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        const playerSquads = this.world.squads.filter(
          (sq) =>
            sq.team === 'player' &&
            sq.hull !== 'command' &&
            this.world.ships.some((s) => s.alive && s.squadId === sq.id),
        );
        if (playerSquads.length > 0) {
          const firstSel = [...this.selectedSquadIds][0];
          const curIdx = playerSquads.findIndex((sq) => sq.id === firstSel);
          const next = playerSquads[(curIdx + 1) % playerSquads.length];
          this.selectSquad(next.id, false);
        }
        return;
      }

      switch (key) {
        case 't':
          this.setTimeScale(this.timeScale === 0.25 ? 1 : 0.25);
          break;
        case 'q':
          this.attackCorridorMode = !this.attackCorridorMode;
          if (this.attackCorridorMode) {
            this.hud.showToast('Fire Corridor armed — right-click target bearing', 'info');
          }
          break;
        case 'b':
          this.issueBuoyOrder();
          break;
        case 'e':
          this.issueSpooferOrder();
          break;
        case 'd':
          if (!e.repeat) {
            this.doctrineOpen = !this.doctrineOpen;
            this.hud.setDoctrineOpen(this.doctrineOpen);
          }
          break;
        case 'h':
          this.issueHoldOrder();
          break;
        case 'f': {
          const active = this.getActiveSelectedSquadIds();
          if (active[0]) this.focusSquad(active[0]);
          break;
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') this.shiftHeld = false;
      this.keysDown.delete(e.code);
    });
  }

  private handleLeftSelection(start: Vec2, end: Vec2, dragDist: number, additive: boolean): void {
    const perceived = samplePerceivedWorld(this.world, 'player', {
      showGroundTruth: false,
      updateMemory: false,
    });
    const playerShips = perceived.ships.filter(
      (s) => s.team === 'player' && !s.isGhost && s.hull !== 'command',
    );

    if (dragDist < 10) {
      // Single click pick
      const wp = this.renderer.screenToWorld(end.x, end.y);
      let pickedSquad: string | null = null;
      let bestDist = Infinity;
      for (const s of playerShips) {
        const d = dist(s.x, s.y, wp.x, wp.y);
        const hitR = HULL_SPECS[s.hull].radius + 18 / this.renderer.camera.zoom;
        if (d <= hitR && d < bestDist) {
          bestDist = d;
          pickedSquad = s.squadId;
        }
      }
      if (pickedSquad) {
        this.selectSquad(pickedSquad, additive);
      } else if (!additive) {
        this.selectedSquadIds.clear();
      }
    } else {
      // Box drag select
      const minX = Math.min(start.x, end.x);
      const maxX = Math.max(start.x, end.x);
      const minY = Math.min(start.y, end.y);
      const maxY = Math.max(start.y, end.y);

      if (!additive) this.selectedSquadIds.clear();
      for (const s of playerShips) {
        const sp = this.renderer.worldToScreen(s.x, s.y);
        if (sp.x >= minX && sp.x <= maxX && sp.y >= minY && sp.y <= maxY) {
          this.selectedSquadIds.add(s.squadId);
        }
      }
    }
  }

  private updateKeyboardPan(dt: number): void {
    if (this.menu.isOpen()) return;
    const speed = 720 / Math.max(this.renderer.camera.zoom, 0.35);
    let dx = 0;
    let dy = 0;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) dy -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) dy += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) dx -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) dx += 1;
    if (dx !== 0 || dy !== 0) {
      const len = Math.hypot(dx, dy);
      this.renderer.camera.targetX += (dx / len) * speed * dt;
      this.renderer.camera.targetY += (dy / len) * speed * dt;
    }
  }

  private loop(nowMs: number): void {
    const rawDt = clamp((nowMs - this.lastFrameMs) / 1000, 0, 0.1);
    this.lastFrameMs = nowMs;

    this.updateKeyboardPan(rawDt);
    this.renderer.updateCamera(rawDt, this.world.width, this.world.height);

    const isMenuBg = this.menu.isOpen() && !this.hasStartedGame;

    if (this.inReplay) {
      this.tickReplayFrame(rawDt);
    } else if (isMenuBg) {
      // Gentle animated background preview on the title menu
      this.simAccumulator += rawDt * 0.5;
      while (this.simAccumulator >= DT) {
        stepWorld(this.world);
        this.simAccumulator -= DT;
        if (this.world.outcome !== 'playing' || this.world.time > 45) {
          this.world = createWorld(CAMPAIGN_SECTORS[0]);
        }
      }
      const perceived = samplePerceivedWorld(this.world, 'player');
      this.effects.recordTrails(perceived.ships, rawDt);
      this.effects.update(rawDt, this.world.time);
      this.renderer.render(this.world, perceived, {
        viewMode: 'commander',
        selectedSquadIds: new Set(),
        hover: this.buildHoverState(),
        effects: this.effects,
        isMenuBackground: true,
      });
    } else if (!this.menu.isOpen()) {
      this.tickLiveGame(rawDt);
    } else {
      // Paused behind sector menu
      const perceived = samplePerceivedWorld(this.world, 'player', { updateMemory: false });
      this.renderer.render(this.world, perceived, {
        viewMode: this.viewMode,
        selectedSquadIds: this.selectedSquadIds,
        hover: this.buildHoverState(),
        effects: this.effects,
        isMenuBackground: true,
      });
    }

    requestAnimationFrame((t) => this.loop(t));
  }

  private tickLiveGame(rawDt: number): void {
    if (this.world.outcome === 'playing' && this.timeScale > 0) {
      this.simAccumulator += rawDt * this.timeScale;
      const maxSteps = 6;
      let steps = 0;
      const relayPos = getCommandRelayPos(this.world.ships, 'player');

      while (this.simAccumulator >= DT && steps < maxSteps) {
        stepWorld(this.world);
        if (this.world.recentEvents.length > 0) {
          this.effects.ingestEvents(this.world.recentEvents, this.world.time, relayPos, this.viewMode);
          this.audio.processDelayedEvents(
            this.world.recentEvents,
            this.world.time,
            relayPos,
            this.viewMode === 'truth',
          );
        }
        this.simAccumulator -= DT;
        steps++;
      }
    }

    // Handle Victory / Defeat transition once
    if (this.world.outcome !== 'playing' && !this.outcomeHandled) {
      this.outcomeHandled = true;
      const won = this.world.outcome === 'victory';
      this.audio.playVictory(won);
      if (won && this.world.sector.index > 0) {
        this.menu.markSectorCompleted(this.world.sector.id);
      }
    }

    const perceived = samplePerceivedWorld(this.world, 'player', {
      showGroundTruth: this.viewMode === 'truth',
      updateMemory: this.timeScale > 0,
    });

    // Modulate ambient deep-space drone based on nearest perceived enemy distance to Command Relay
    let threat = 0;
    if (perceived.relayPos) {
      let nearest = Infinity;
      for (const s of perceived.ships) {
        if (s.team === 'enemy' && !s.isGhost) {
          const d = dist(s.x, s.y, perceived.relayPos.x, perceived.relayPos.y);
          if (d < nearest) nearest = d;
        }
      }
      threat = clamp(1 - (nearest - 260) / 1100, 0, 1);
    }
    this.audio.updateAmbient(threat, this.timeScale === 0);

    const effDt = rawDt * Math.max(this.timeScale, 0);
    if (effDt > 0) {
      this.effects.recordTrails(perceived.ships, effDt);
      this.effects.update(effDt, this.world.time);
    }

    this.renderer.render(this.world, perceived, {
      viewMode: this.viewMode,
      selectedSquadIds: this.selectedSquadIds,
      hover: this.buildHoverState(),
      effects: this.effects,
    });

    this.hudFrameCounter++;
    if (this.hudFrameCounter % 4 === 0 || this.world.outcome !== 'playing') {
      this.hud.render({
        world: this.world,
        perceived,
        timeScale: this.timeScale,
        selectedSquadIds: this.selectedSquadIds,
        syncStrike: this.syncStrikeToggle || this.shiftHeld,
        attackCorridorMode: this.attackCorridorMode,
        doctrineOpen: this.doctrineOpen,
        muted: this.audio.isMuted(),
        viewMode: this.viewMode,
        inReplay: false,
        replayPlaying: false,
        replayIndex: 0,
        replayTotal: this.world.replayArchive.length,
        replaySpeed: 1,
        replayTimeSec: this.world.time,
        replayDurationSec: this.world.time,
        hasNextSector:
          this.world.sector.index > 0 &&
          this.world.sector.index < CAMPAIGN_SECTORS.length,
      });
    }
  }

  private tickReplayFrame(rawDt: number): void {
    const total = this.world.replayArchive.length;
    if (total === 0) return;

    const framesPerSec = TICK_RATE / REPLAY_SAMPLE_STRIDE; // 10 Hz
    if (this.replayPlaying) {
      this.replayFloatIndex += rawDt * framesPerSec * this.replaySpeed;
      if (this.replayFloatIndex >= total - 1) {
        this.replayFloatIndex = total - 1;
        this.replayPlaying = false;
      }
    }

    const idx = Math.floor(clamp(this.replayFloatIndex, 0, total - 1));
    const frame = this.world.replayArchive[idx];
    const primaryPerceived = buildReplayPerceivedWorld(
      this.world,
      idx,
      this.viewMode === 'truth',
    );
    const truthOverlay =
      this.viewMode === 'dual' ? buildReplayPerceivedWorld(this.world, idx, true) : null;

    if (this.replayPlaying) {
      this.effects.recordTrails(primaryPerceived.ships, rawDt * this.replaySpeed);
      this.effects.update(rawDt * this.replaySpeed, frame.snapshot.time);
    }

    this.renderer.render(this.world, primaryPerceived, {
      viewMode: this.viewMode,
      selectedSquadIds: new Set(),
      hover: {
        ...this.buildHoverState(),
        visible: false,
      },
      effects: this.effects,
      truthWorld: truthOverlay,
    });

    this.hudFrameCounter++;
    if (this.hudFrameCounter % 3 === 0) {
      const durationSec = this.world.replayArchive[total - 1]?.snapshot.time ?? this.world.time;
      this.hud.render({
        world: this.world,
        perceived: primaryPerceived,
        timeScale: 0,
        selectedSquadIds: new Set(),
        syncStrike: false,
        attackCorridorMode: false,
        doctrineOpen: false,
        muted: this.audio.isMuted(),
        viewMode: this.viewMode,
        inReplay: true,
        replayPlaying: this.replayPlaying,
        replayIndex: idx,
        replayTotal: total,
        replaySpeed: this.replaySpeed,
        replayTimeSec: frame.snapshot.time,
        replayDurationSec: durationSec,
        hasNextSector:
          this.world.sector.index > 0 &&
          this.world.sector.index < CAMPAIGN_SECTORS.length,
      });
    }
  }

  private buildHoverState(): HoverPreviewState {
    const worldPos = this.renderer.screenToWorld(this.hoverScreen.x, this.hoverScreen.y);
    return {
      worldPos,
      screenPos: this.hoverScreen,
      visible: this.pointerInsideCanvas && !this.menu.isOpen() && !this.inReplay,
      mode: this.attackCorridorMode || this.keysDown.has('KeyA') ? 'attack_corridor' : 'normal',
      syncStrike: this.syncStrikeToggle || this.shiftHeld,
      selectedSquadIds: [...this.selectedSquadIds],
      boxSelectStart: this.isLeftDragging ? this.leftDownScreen : null,
      boxSelectCurrent: this.isLeftDragging ? this.hoverScreen : null,
    };
  }
}

// Bootstrap only in browser environments (allows importing buildReplayPerceivedWorld in unit tests!)
if (typeof document !== 'undefined' && document.getElementById('tactical-canvas')) {
  new SignalDelayApp();
}
