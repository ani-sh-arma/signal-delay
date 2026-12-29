import {
  HULL_SPECS,
  type ContingencyDoctrine,
  type DoctrineConfig,
  type EngageDoctrine,
  type EvasionDoctrine,
  type PerceivedWorld,
  type Squad,
  type WorldState,
} from '../sim/types';
import { computeRelayPath, getCommandRelayPos } from '../sim/telemetry';
import type { ViewMode } from '../render/effects';

export type TimeScale = 0 | 0.25 | 1 | 2;

export interface HudCallbacks {
  onSetTimeScale: (scale: TimeScale) => void;
  onSelectSquad: (squadId: string, additive: boolean) => void;
  onFocusSquad: (squadId: string) => void;
  onUpdateDoctrine: (patch: Partial<DoctrineConfig>) => void;
  onToggleSyncStrike: () => void;
  onToggleAttackCorridor: () => void;
  onDeployBuoy: () => void;
  onActivateSpoofer: () => void;
  onHoldPosition: () => void;
  onToggleMute: () => void;
  onOpenMenu: () => void;
  onRestartSector: () => void;
  onNextSector: () => void;
  // Replay controls
  onEnterReplay: () => void;
  onExitReplay: () => void;
  onReplayTogglePlay: () => void;
  onReplaySeek: (index: number) => void;
  onReplaySetSpeed: (speed: number) => void;
  onReplaySetViewMode: (mode: ViewMode) => void;
}

export interface HudRenderState {
  world: WorldState;
  perceived: PerceivedWorld;
  timeScale: TimeScale;
  selectedSquadIds: Set<string>;
  syncStrike: boolean;
  attackCorridorMode: boolean;
  doctrineOpen: boolean;
  muted: boolean;
  viewMode: ViewMode;
  // Replay state
  inReplay: boolean;
  replayPlaying: boolean;
  replayIndex: number;
  replayTotal: number;
  replaySpeed: number;
  replayTimeSec: number;
  replayDurationSec: number;
  hasNextSector: boolean;
}

const ENGAGE_OPTIONS: Array<{ value: EngageDoctrine; label: string; tip: string }> = [
  { value: 'aggro_nearest', label: 'Aggro Nearest', tip: 'Engage closest threat in range' },
  { value: 'focus_heavy', label: 'Focus Heavy', tip: 'Prioritize Cores, Frigates & Corvettes' },
  { value: 'hold_fire', label: 'Hold Fire (Stealth)', tip: '-70% thermal signature; weapons silent' },
];

const EVASION_OPTIONS: Array<{ value: EvasionDoctrine; label: string; tip: string }> = [
  { value: 'orbit_optimal', label: 'Orbit Optimal', tip: 'Circle targets at ideal weapon range' },
  { value: 'kite_low_shield', label: 'Kite <40% Shld', tip: 'Disengage while shields recharge' },
  { value: 'dive_cover', label: 'Dive Asteroid', tip: 'Duck behind nearest rock when targeted' },
];

const CONTINGENCY_OPTIONS: Array<{ value: ContingencyDoctrine; label: string; tip: string }> = [
  { value: 'return_on_loss', label: 'Shadow → Relay', tip: 'If comms lost >5s, return to last relay' },
  { value: 'decoy_burnout', label: '2:1 → Decoy Run', tip: 'If outnumbered 2:1, drop flare & burn out' },
  { value: 'hold_position', label: 'Hold Ground', tip: 'Maintain station regardless of comms' },
];

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export class TacticalHud {
  private root: HTMLElement;
  private cb: HudCallbacks;

  private topBarEl!: HTMLElement;
  private hintBannerEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private bottomLeftEl!: HTMLElement;
  private bottomRightEl!: HTMLElement;
  private debriefEl!: HTMLElement;
  private replayBarEl!: HTMLElement;

  private toastTimeout: number | null = null;
  private hintDismissedSectorId = '';
  private lastRosterKey = '';
  private lastDebriefShown = false;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.cb = callbacks;
    this.mount();
  }

  private mount(): void {
    this.root.innerHTML = `
      <header class="hud-top"></header>
      <div class="hud-hint-banner" style="display:none"></div>
      <div class="hud-alert-toast" style="display:none"></div>
      <aside class="hud-bottom-left"></aside>
      <aside class="hud-bottom-right"></aside>
      <div class="debrief-modal" style="display:none"></div>
      <div class="replay-bar" style="display:none"></div>
    `;

    this.topBarEl = this.root.querySelector('.hud-top')!;
    this.hintBannerEl = this.root.querySelector('.hud-hint-banner')!;
    this.toastEl = this.root.querySelector('.hud-alert-toast')!;
    this.bottomLeftEl = this.root.querySelector('.hud-bottom-left')!;
    this.bottomRightEl = this.root.querySelector('.hud-bottom-right')!;
    this.debriefEl = this.root.querySelector('.debrief-modal')!;
    this.replayBarEl = this.root.querySelector('.replay-bar')!;

    this.attachDelegatedListeners();
  }

  private attachDelegatedListeners(): void {
    this.root.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
      if (!target) return;

      const action = target.dataset.action;
      switch (action) {
        case 'time-scale': {
          const val = Number(target.dataset.value) as TimeScale;
          this.cb.onSetTimeScale(val);
          break;
        }
        case 'toggle-mute':
          this.cb.onToggleMute();
          break;
        case 'open-menu':
          this.cb.onOpenMenu();
          break;
        case 'dismiss-hint':
          this.hintDismissedSectorId = target.dataset.sectorId ?? '';
          this.hintBannerEl.style.display = 'none';
          break;
        case 'select-squad': {
          const sqId = target.dataset.squadId;
          if (sqId) {
            this.cb.onSelectSquad(sqId, (e as MouseEvent).shiftKey);
          }
          break;
        }
        case 'focus-squad': {
          const sqId = target.dataset.squadId;
          if (sqId) this.cb.onFocusSquad(sqId);
          break;
        }
        case 'deploy-buoy':
          this.cb.onDeployBuoy();
          break;
        case 'activate-spoofer':
          this.cb.onActivateSpoofer();
          break;
        case 'hold-position':
          this.cb.onHoldPosition();
          break;
        case 'toggle-sync':
          this.cb.onToggleSyncStrike();
          break;
        case 'toggle-corridor':
          this.cb.onToggleAttackCorridor();
          break;
        case 'toggle-doctrine': {
          const panel = this.bottomRightEl.querySelector('.doctrine-panel');
          panel?.classList.toggle('open');
          break;
        }
        case 'set-doctrine': {
          const slot = target.dataset.slot as keyof DoctrineConfig | undefined;
          const val = target.dataset.value;
          if (slot && val) {
            this.cb.onUpdateDoctrine({ [slot]: val } as Partial<DoctrineConfig>);
          }
          break;
        }
        case 'enter-replay':
          this.cb.onEnterReplay();
          break;
        case 'exit-replay':
          this.cb.onExitReplay();
          break;
        case 'next-sector':
          this.cb.onNextSector();
          break;
        case 'restart-sector':
          this.cb.onRestartSector();
          break;
        case 'replay-toggle-play':
          this.cb.onReplayTogglePlay();
          break;
        case 'replay-speed':
          this.cb.onReplaySetSpeed(Number(target.dataset.value) || 1);
          break;
        case 'replay-view':
          this.cb.onReplaySetViewMode(target.dataset.value as ViewMode);
          break;
      }
    });

    this.replayBarEl.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      if (target && target.classList.contains('replay-scrubber')) {
        this.cb.onReplaySeek(Number(target.value) || 0);
      }
    });
  }

  showToast(message: string, variant: 'info' | 'warn' | 'good' = 'info'): void {
    this.toastEl.textContent = message;
    this.toastEl.className = `hud-alert-toast toast-${variant}`;
    this.toastEl.style.display = 'block';
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
    }
    this.toastTimeout = window.setTimeout(() => {
      this.toastEl.style.display = 'none';
      this.toastTimeout = null;
    }, 2400);
  }

  resetForSector(sectorId: string): void {
    this.hintDismissedSectorId = '';
    this.lastRosterKey = '';
    this.lastDebriefShown = false;
    this.debriefEl.style.display = 'none';
    this.replayBarEl.style.display = 'none';
    if (sectorId) {
      this.hintBannerEl.dataset.sectorId = sectorId;
    }
  }

  setDoctrineOpen(open: boolean): void {
    const panel = this.bottomRightEl.querySelector('.doctrine-panel');
    if (panel) {
      panel.classList.toggle('open', open);
    }
  }

  render(state: HudRenderState): void {
    this.renderTopBar(state);
    this.renderHintBanner(state);

    if (state.inReplay) {
      this.bottomLeftEl.style.display = 'none';
      this.bottomRightEl.style.display = 'none';
      this.debriefEl.style.display = 'none';
      this.replayBarEl.style.display = 'flex';
      this.renderReplayBar(state);
      return;
    }

    this.replayBarEl.style.display = 'none';
    this.bottomLeftEl.style.display = 'flex';
    this.bottomRightEl.style.display = 'flex';

    this.renderBottomLeft(state);
    this.renderBottomRight(state);

    if (state.world.outcome !== 'playing') {
      if (!this.lastDebriefShown) {
        this.renderDebrief(state);
        this.debriefEl.style.display = 'flex';
        this.lastDebriefShown = true;
      }
    } else {
      this.debriefEl.style.display = 'none';
      this.lastDebriefShown = false;
    }
  }

  private renderTopBar(state: HudRenderState): void {
    const { world, timeScale, muted, viewMode, inReplay } = state;
    const objectiveText =
      world.sector.victoryMode === 'control_points'
        ? `Hold 2/3 Transponders (${Math.floor(world.controlHoldPlayerSec)}s / ${world.sector.controlHoldTargetSec}s)`
        : 'Destroy Enemy Command Core';

    const transponderHtml =
      world.controlPoints.length > 0
        ? `<div class="hud-transponders">
            ${world.controlPoints
              .map(
                (cp) =>
                  `<span class="transponder-pill owner-${cp.owner}">${cp.name}</span>`,
              )
              .join('')}
            <span class="hold-progress">YOU ${Math.floor(world.controlHoldPlayerSec)}s · AI ${Math.floor(world.controlHoldEnemySec)}s</span>
          </div>`
        : '';

    const modeLabel =
      viewMode === 'truth'
        ? 'GROUND TRUTH'
        : viewMode === 'dual'
          ? 'DUAL COMPARE'
          : 'PERCEIVED TELEMETRY (c=220)';

    const timeControlsHtml = inReplay
      ? `<span class="hud-view-badge mode-${viewMode}">REPLAY · ${modeLabel}</span>`
      : `
        <div class="hud-time-controls" role="group" aria-label="Time scale">
          <button class="time-btn ${timeScale === 0 ? 'active' : ''}" data-action="time-scale" data-value="0" title="Pause [Space]">PAUSE</button>
          <button class="time-btn ${timeScale === 0.25 ? 'active' : ''}" data-action="time-scale" data-value="0.25" title="Tactical Slow-Mo [T]">0.25×</button>
          <button class="time-btn ${timeScale === 1 ? 'active' : ''}" data-action="time-scale" data-value="1" title="Real-Time">1×</button>
          <button class="time-btn ${timeScale === 2 ? 'active' : ''}" data-action="time-scale" data-value="2" title="Fast Forward">2×</button>
        </div>
        <span class="hud-view-badge mode-${viewMode}">${modeLabel}</span>
      `;

    this.topBarEl.innerHTML = `
      <div class="hud-sector-info">
        <span class="sector-tag">${world.sector.index > 0 ? `S0${world.sector.index}` : 'SKM'}</span>
        <div class="sector-titles">
          <strong class="sector-name">${world.sector.title}</strong>
          <span class="hud-objective">${objectiveText}</span>
        </div>
      </div>
      ${transponderHtml}
      <div class="hud-center-controls">
        <span class="hud-timer">${formatClock(inReplay ? state.replayTimeSec : world.time)}</span>
        ${timeControlsHtml}
      </div>
      <div class="hud-actions">
        <button class="icon-btn" data-action="toggle-mute" title="Toggle Audio">${muted ? 'SOUND OFF' : 'SOUND ON'}</button>
        <button class="icon-btn" data-action="restart-sector" title="Restart Sector">RETRY</button>
        <button class="icon-btn" data-action="open-menu" title="Sector Menu [Esc]">SECTORS</button>
      </div>
    `;
  }

  private renderHintBanner(state: HudRenderState): void {
    const { world, inReplay } = state;
    if (
      inReplay ||
      !world.sector.tacticalHint ||
      this.hintDismissedSectorId === world.sector.id ||
      world.time > 28
    ) {
      this.hintBannerEl.style.display = 'none';
      return;
    }

    if (this.hintBannerEl.style.display === 'none') {
      this.hintBannerEl.innerHTML = `
        <span class="hint-text">${world.sector.tacticalHint}</span>
        <button class="hint-close" data-action="dismiss-hint" data-sector-id="${world.sector.id}" aria-label="Dismiss hint">×</button>
      `;
      this.hintBannerEl.style.display = 'flex';
    }
  }

  private renderBottomLeft(state: HudRenderState): void {
    const { world, selectedSquadIds } = state;
    const playerSquads = world.squads.filter((sq) => sq.team === 'player' && sq.hull !== 'command');
    const relayPos = getCommandRelayPos(world.ships, 'player');

    // Roster strip
    const rosterHtml = playerSquads
      .map((sq) => {
        const ships = world.ships.filter((s) => s.squadId === sq.id && s.alive);
        const alive = ships.length > 0;
        const selected = selectedSquadIds.has(sq.id);
        const inShadow = alive && ships.every((s) => s.inRadioShadow);
        const hpSum = ships.reduce((acc, s) => acc + s.hp, 0);
        const hpMax = sq.shipIds.length * HULL_SPECS[sq.hull].maxHp;
        const hpPct = hpMax > 0 ? Math.round((hpSum / hpMax) * 100) : 0;

        return `
          <button
            class="squad-chip ${selected ? 'selected' : ''} ${inShadow ? 'in-shadow' : ''} ${!alive ? 'destroyed' : ''}"
            data-action="select-squad"
            data-squad-id="${sq.id}"
            ${!alive ? 'disabled' : ''}
            title="${sq.callsign} (${HULL_SPECS[sq.hull].label}) [${sq.hotkey}]"
          >
            <span class="chip-key">${sq.hotkey || '·'}</span>
            <span class="chip-code">${HULL_SPECS[sq.hull].shortLabel}</span>
            <span class="chip-hp-track"><span class="chip-hp-fill" style="width:${hpPct}%"></span></span>
          </button>
        `;
      })
      .join('');

    // Selected squad card
    const selectedSquads = playerSquads.filter((sq) => selectedSquadIds.has(sq.id));
    let cardHtml = '';

    if (selectedSquads.length === 1) {
      cardHtml = this.buildSingleSquadCard(world, selectedSquads[0], relayPos);
    } else if (selectedSquads.length > 1) {
      const totalShips = selectedSquads.reduce(
        (sum, sq) => sum + world.ships.filter((s) => s.squadId === sq.id && s.alive).length,
        0,
      );
      const hasBuoy = selectedSquads.some((sq) =>
        world.ships.some((s) => s.squadId === sq.id && s.alive && s.buoysRemaining > 0),
      );
      const hasSpoofer = selectedSquads.some((sq) => sq.hull === 'spoofer');
      cardHtml = `
        <div class="squad-card">
          <div class="squad-card-header">
            <div>
              <strong class="squad-callsign">${selectedSquads.length} SQUADRONS SELECTED</strong>
              <span class="squad-role">${totalShips} active vessels · Hold Shift + Right-Click for Sync Strike</span>
            </div>
            <span class="rtt-badge link-ok">GROUP</span>
          </div>
          <div class="squad-abilities">
            ${hasBuoy ? `<button class="ability-btn" data-action="deploy-buoy">Drop Buoy [B]</button>` : ''}
            ${hasSpoofer ? `<button class="ability-btn" data-action="activate-spoofer">Broadcast Decoys [E]</button>` : ''}
            <button class="ability-btn" data-action="hold-position">Hold [H]</button>
          </div>
        </div>
      `;
    } else {
      cardHtml = `
        <div class="squad-card empty">
          <span class="squad-role">Select a squadron (1–5 or drag box). Right-click space to transmit light-delayed orders.</span>
        </div>
      `;
    }

    const key = `${rosterHtml}|${cardHtml}`;
    if (key !== this.lastRosterKey) {
      this.lastRosterKey = key;
      this.bottomLeftEl.innerHTML = `
        <div class="squad-roster-strip">${rosterHtml}</div>
        ${cardHtml}
      `;
    }
  }

  private buildSingleSquadCard(
    world: WorldState,
    sq: Squad,
    relayPos: { x: number; y: number } | null,
  ): string {
    const ships = world.ships.filter((s) => s.squadId === sq.id && s.alive);
    if (ships.length === 0) {
      return `<div class="squad-card empty"><strong>${sq.callsign}</strong><span class="squad-role">Signal lost — hull destroyed.</span></div>`;
    }

    const spec = HULL_SPECS[sq.hull];
    const cx = ships.reduce((a, s) => a + s.x, 0) / ships.length;
    const cy = ships.reduce((a, s) => a + s.y, 0) / ships.length;
    const path = computeRelayPath(
      relayPos,
      { x: cx, y: cy },
      world.buoys,
      'player',
      world.asteroids,
      world.ionStorms,
    );

    const hp = ships.reduce((a, s) => a + s.hp, 0);
    const maxHp = ships.reduce((a, s) => a + s.maxHp, 0);
    const sh = ships.reduce((a, s) => a + s.shield, 0);
    const maxSh = ships.reduce((a, s) => a + s.maxShield, 0);
    const hpPct = Math.round((hp / Math.max(maxHp, 1)) * 100);
    const shPct = Math.round((sh / Math.max(maxSh, 1)) * 100);

    let rttClass = 'link-ok';
    let rttLabel = 'RTT 0.0s';
    if (!path.reachable) {
      rttClass = 'link-shadow';
      rttLabel = path.blockedBy === 'ion_storm' ? 'ION SEVERED' : 'RADIO SHADOW';
    } else if (path.hopCount > 1) {
      rttClass = 'link-relay';
      rttLabel = `${path.hopCount}-HOP RTT ${(path.delaySeconds * 2).toFixed(1)}s`;
    } else {
      rttLabel = `RTT ${(path.delaySeconds * 2).toFixed(1)}s`;
    }

    const lead = ships[0];
    const buoyCount = ships.reduce((a, s) => a + s.buoysRemaining, 0);
    const spooferReady = spec.hasSpoofer && lead.abilityCooldown <= 0;
    const spooferCd = Math.ceil(lead.abilityCooldown);

    const engLabel = ENGAGE_OPTIONS.find((o) => o.value === sq.doctrine.engage)?.label ?? sq.doctrine.engage;
    const evaLabel = EVASION_OPTIONS.find((o) => o.value === sq.doctrine.evasion)?.label ?? sq.doctrine.evasion;

    return `
      <div class="squad-card">
        <div class="squad-card-header">
          <div>
            <button class="squad-title-btn" data-action="focus-squad" data-squad-id="${sq.id}" title="Focus Camera [F]">
              <strong class="squad-callsign">${sq.callsign}</strong>
              <span class="squad-hull-name">${spec.label}${ships.length > 1 ? ` (${ships.length})` : ''}</span>
            </button>
            <span class="squad-role">${sq.lastOrderSummary}</span>
          </div>
          <span class="rtt-badge ${rttClass}">${rttLabel}</span>
        </div>

        <div class="squad-stats">
          <div class="stat-row">
            <span class="stat-label">HULL</span>
            <div class="stat-bar"><div class="stat-fill-hp" style="width:${hpPct}%"></div></div>
            <span class="stat-val">${Math.ceil(hp)}</span>
          </div>
          <div class="stat-row">
            <span class="stat-label">SHLD</span>
            <div class="stat-bar"><div class="stat-fill-shield" style="width:${shPct}%"></div></div>
            <span class="stat-val">${Math.ceil(sh)}</span>
          </div>
        </div>

        <div class="squad-doctrines-summary">
          <span class="doctrine-pill">${engLabel}</span>
          <span class="doctrine-pill">${evaLabel}</span>
        </div>

        <div class="squad-abilities">
          ${
            spec.buoyCapacity > 0
              ? `<button class="ability-btn" data-action="deploy-buoy" ${buoyCount <= 0 ? 'disabled' : ''}>Drop Buoy [B] (${buoyCount})</button>`
              : ''
          }
          ${
            spec.hasSpoofer
              ? `<button class="ability-btn" data-action="activate-spoofer" ${!spooferReady ? 'disabled' : ''}>${spooferReady ? 'Broadcast Decoys [E]' : `Spoofer (${spooferCd}s)`}</button>`
              : ''
          }
          <button class="ability-btn" data-action="hold-position">Hold [H]</button>
        </div>
      </div>
    `;
  }

  private renderBottomRight(state: HudRenderState): void {
    const { world, selectedSquadIds, syncStrike, attackCorridorMode, doctrineOpen } = state;

    // Pick first selected player squad's doctrine for active button highlighting
    const firstSelected = world.squads.find(
      (sq) => sq.team === 'player' && selectedSquadIds.has(sq.id),
    );
    const activeDoc = firstSelected?.doctrine;

    const existingPanel = this.bottomRightEl.querySelector('.doctrine-panel');
    const isPanelOpen = existingPanel ? existingPanel.classList.contains('open') : doctrineOpen;

    this.bottomRightEl.innerHTML = `
      <div class="doctrine-panel ${isPanelOpen ? 'open' : ''}">
        <div class="doctrine-panel-head">
          <strong>Autonomous Doctrines</strong>
          <span>Zero-lag local ship AI (transmitted via signal)</span>
        </div>
        <div class="doctrine-group">
          <span class="doctrine-group-label">Engage</span>
          <div class="doctrine-options">
            ${ENGAGE_OPTIONS.map(
              (o) => `
                <button
                  class="doc-option ${activeDoc?.engage === o.value ? 'active' : ''}"
                  data-action="set-doctrine"
                  data-slot="engage"
                  data-value="${o.value}"
                  title="${o.tip}"
                >${o.label}</button>
              `,
            ).join('')}
          </div>
        </div>
        <div class="doctrine-group">
          <span class="doctrine-group-label">Evasion</span>
          <div class="doctrine-options">
            ${EVASION_OPTIONS.map(
              (o) => `
                <button
                  class="doc-option ${activeDoc?.evasion === o.value ? 'active' : ''}"
                  data-action="set-doctrine"
                  data-slot="evasion"
                  data-value="${o.value}"
                  title="${o.tip}"
                >${o.label}</button>
              `,
            ).join('')}
          </div>
        </div>
        <div class="doctrine-group">
          <span class="doctrine-group-label">Contingency</span>
          <div class="doctrine-options">
            ${CONTINGENCY_OPTIONS.map(
              (o) => `
                <button
                  class="doc-option ${activeDoc?.contingency === o.value ? 'active' : ''}"
                  data-action="set-doctrine"
                  data-slot="contingency"
                  data-value="${o.value}"
                  title="${o.tip}"
                >${o.label}</button>
              `,
            ).join('')}
          </div>
        </div>
      </div>

      <div class="tactical-toolbar">
        <button
          class="toggle-btn ${syncStrike ? 'active' : ''}"
          data-action="toggle-sync"
          title="Auto-stagger pulses so all selected squads receive orders simultaneously [Shift]"
        >Sync Strike [Shift]</button>
        <button
          class="toggle-btn ${attackCorridorMode ? 'active' : ''}"
          data-action="toggle-corridor"
          title="Right-click to lock a fixed ballistic fire vector [A]"
        >Fire Corridor [A]</button>
        <button
          class="toggle-btn ${isPanelOpen ? 'active' : ''}"
          data-action="toggle-doctrine"
          title="Configure zero-lag ship doctrines [D]"
        >Doctrines [D]</button>
      </div>
    `;
  }

  private renderDebrief(state: HudRenderState): void {
    const { world, hasNextSector } = state;
    const won = world.outcome === 'victory';
    const st = world.stats;

    this.debriefEl.innerHTML = `
      <div class="debrief-card ${won ? 'victory' : 'defeat'}">
        <div class="debrief-header">
          <span class="debrief-tag">${won ? 'SECTOR SECURED' : 'SIGNAL LOST'}</span>
          <h2>${won ? 'Victory' : 'Defeat'}</h2>
          <p>${world.outcomeReason}</p>
        </div>

        <div class="stats-grid">
          <div class="stat-cell">
            <span>Engagement Time</span>
            <strong>${formatClock(world.time)}</strong>
          </div>
          <div class="stat-cell">
            <span>Orders Transmitted</span>
            <strong>${st.ordersIssuedPlayer}</strong>
          </div>
          <div class="stat-cell">
            <span>Avg Light Delay</span>
            <strong>+${st.avgPlayerDelaySec.toFixed(1)}s</strong>
          </div>
          <div class="stat-cell">
            <span>Enemy Hulls Lost</span>
            <strong>${st.shipsDestroyedEnemy}</strong>
          </div>
          <div class="stat-cell">
            <span>Relays Deployed</span>
            <strong>${st.buoysDeployedPlayer}</strong>
          </div>
          <div class="stat-cell">
            <span>AI Fooled by Decoys</span>
            <strong>${st.enemyFooledBySpooferCount}×</strong>
          </div>
        </div>

        <div class="debrief-actions">
          <button class="btn-primary" data-action="enter-replay">Watch Ground-Truth Replay</button>
          ${
            won && hasNextSector
              ? `<button class="btn-secondary" data-action="next-sector">Next Sector</button>`
              : ''
          }
          <button class="btn-secondary" data-action="restart-sector">Retry Sector</button>
          <button class="btn-secondary" data-action="open-menu">Sector Select</button>
        </div>
      </div>
    `;
  }

  private renderReplayBar(state: HudRenderState): void {
    const { replayPlaying, replayIndex, replayTotal, replaySpeed, replayTimeSec, replayDurationSec, viewMode, hasNextSector, world } = state;
    const maxIdx = Math.max(0, replayTotal - 1);

    this.replayBarEl.innerHTML = `
      <div class="replay-left">
        <button class="time-btn ${replayPlaying ? 'active' : ''}" data-action="replay-toggle-play">
          ${replayPlaying ? 'PAUSE' : 'PLAY'}
        </button>
        <div class="replay-speeds">
          ${[0.5, 1, 2, 4]
            .map(
              (sp) =>
                `<button class="time-btn ${replaySpeed === sp ? 'active' : ''}" data-action="replay-speed" data-value="${sp}">${sp}×</button>`,
            )
            .join('')}
        </div>
      </div>

      <div class="replay-scrub-wrap">
        <span class="replay-clock">${formatClock(replayTimeSec)} / ${formatClock(replayDurationSec)}</span>
        <input
          type="range"
          class="replay-scrubber"
          min="0"
          max="${maxIdx}"
          value="${Math.min(replayIndex, maxIdx)}"
          aria-label="Replay timeline"
        />
      </div>

      <div class="replay-right">
        <div class="view-mode-switch" role="group" aria-label="Telemetry replay view">
          <button class="time-btn ${viewMode === 'commander' ? 'active' : ''}" data-action="replay-view" data-value="commander">Commander View</button>
          <button class="time-btn ${viewMode === 'dual' ? 'active' : ''}" data-action="replay-view" data-value="dual">Dual Compare</button>
          <button class="time-btn ${viewMode === 'truth' ? 'active' : ''}" data-action="replay-view" data-value="truth">Ground Truth</button>
        </div>
        ${
          world.outcome === 'victory' && hasNextSector
            ? `<button class="btn-primary btn-compact" data-action="next-sector">Next Sector</button>`
            : ''
        }
        <button class="btn-secondary btn-compact" data-action="exit-replay">Exit Replay</button>
      </div>
    `;
  }
}
