import {
  CAMPAIGN_SECTORS,
  generateSkirmishSector,
} from '../sim/sectors';
import type { Difficulty, SectorConfig, SkirmishOptions, VictoryMode } from '../sim/types';

export interface MenuCallbacks {
  onStartSector: (sector: SectorConfig) => void;
  onResumeCurrent: () => void;
}

type MenuTab = 'campaign' | 'skirmish' | 'manual';

export class TacticalMenu {
  private root: HTMLElement;
  private cb: MenuCallbacks;
  private activeTab: MenuTab = 'campaign';
  private selectedSectorId: string = CAMPAIGN_SECTORS[0]?.id ?? 'sector-1';
  private completedSectors = new Set<string>();
  private canResume = false;
  private open = true;

  private skirmish: SkirmishOptions = {
    seed: 4207,
    difficulty: 'tactical',
    fleetPoints: 760,
    victoryMode: 'destroy_command',
    asteroidDensity: 'medium',
    includeIonStorms: false,
    includeGravityWell: false,
  };

  constructor(root: HTMLElement, callbacks: MenuCallbacks) {
    this.root = root;
    this.cb = callbacks;
    this.loadProgress();
    this.attachListeners();
    this.render();
  }

  private loadProgress(): void {
    try {
      const raw = localStorage.getItem('signal-delay-completed');
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          for (const id of list) {
            if (typeof id === 'string') this.completedSectors.add(id);
          }
        }
      }
    } catch {
      // Ignore storage errors in sandboxed/private browsing
    }
  }

  markSectorCompleted(sectorId: string): void {
    this.completedSectors.add(sectorId);
    try {
      localStorage.setItem(
        'signal-delay-completed',
        JSON.stringify([...this.completedSectors]),
      );
    } catch {
      // Ignore
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  show(canResume: boolean): void {
    this.canResume = canResume;
    this.open = true;
    this.root.style.display = 'flex';
    this.render();
  }

  hide(): void {
    this.open = false;
    this.root.style.display = 'none';
  }

  private attachListeners(): void {
    this.root.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest('[data-menu-action]') as HTMLElement | null;
      if (!target) return;

      const action = target.dataset.menuAction;
      switch (action) {
        case 'tab':
          this.activeTab = target.dataset.tab as MenuTab;
          this.render();
          break;
        case 'pick-sector':
          this.selectedSectorId = target.dataset.sectorId ?? this.selectedSectorId;
          this.render();
          break;
        case 'launch-sector': {
          const id = target.dataset.sectorId ?? this.selectedSectorId;
          const sec = CAMPAIGN_SECTORS.find((s) => s.id === id) ?? CAMPAIGN_SECTORS[0];
          if (sec) {
            this.hide();
            this.cb.onStartSector(sec);
          }
          break;
        }
        case 'randomize-seed':
          this.skirmish.seed = Math.floor(1000 + Math.random() * 90000);
          this.render();
          break;
        case 'set-skirmish-diff':
          this.skirmish.difficulty = target.dataset.value as Difficulty;
          this.render();
          break;
        case 'set-skirmish-mode':
          this.skirmish.victoryMode = target.dataset.value as VictoryMode;
          this.render();
          break;
        case 'set-skirmish-density':
          this.skirmish.asteroidDensity = target.dataset.value as SkirmishOptions['asteroidDensity'];
          this.render();
          break;
        case 'toggle-ion':
          this.skirmish.includeIonStorms = !this.skirmish.includeIonStorms;
          this.render();
          break;
        case 'toggle-grav':
          this.skirmish.includeGravityWell = !this.skirmish.includeGravityWell;
          this.render();
          break;
        case 'launch-skirmish': {
          const sector = generateSkirmishSector({ ...this.skirmish });
          this.hide();
          this.cb.onStartSector(sector);
          break;
        }
        case 'resume':
          this.hide();
          this.cb.onResumeCurrent();
          break;
      }
    });

    this.root.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      if (target.id === 'skirmish-seed') {
        const parsed = parseInt(target.value, 10);
        if (!Number.isNaN(parsed)) this.skirmish.seed = parsed;
      } else if (target.id === 'skirmish-points') {
        this.skirmish.fleetPoints = Number(target.value) || 760;
        const out = this.root.querySelector('#skirmish-points-val');
        if (out) out.textContent = `${this.skirmish.fleetPoints} pts`;
      }
    });
  }

  private render(): void {
    const selectedSector =
      CAMPAIGN_SECTORS.find((s) => s.id === this.selectedSectorId) ?? CAMPAIGN_SECTORS[0];

    this.root.innerHTML = `
      <div class="menu-backdrop">
        <div class="menu-shell">
          <div class="menu-header">
            <div>
              <h1 class="brand-title">SIGNAL DELAY</h1>
              <p class="brand-subtitle">Light-Speed-Lag Space Tactics · Speed of Light c = 220 u/s</p>
            </div>
            <div class="menu-header-actions">
              ${
                this.canResume
                  ? `<button class="btn-secondary" data-menu-action="resume">Resume Sector</button>`
                  : ''
              }
            </div>
          </div>

          <nav class="menu-tabs" role="tablist">
            <button class="menu-tab ${this.activeTab === 'campaign' ? 'active' : ''}" data-menu-action="tab" data-tab="campaign">
              Campaign (${this.completedSectors.size}/${CAMPAIGN_SECTORS.length})
            </button>
            <button class="menu-tab ${this.activeTab === 'skirmish' ? 'active' : ''}" data-menu-action="tab" data-tab="skirmish">
              Skirmish Generator
            </button>
            <button class="menu-tab ${this.activeTab === 'manual' ? 'active' : ''}" data-menu-action="tab" data-tab="manual">
              Field Manual
            </button>
          </nav>

          <div class="menu-body">
            ${
              this.activeTab === 'campaign'
                ? this.renderCampaignTab(selectedSector)
                : this.activeTab === 'skirmish'
                  ? this.renderSkirmishTab()
                  : this.renderManualTab()
            }
          </div>
        </div>
      </div>
    `;
  }

  private renderCampaignTab(selected: SectorConfig): string {
    return `
      <div class="sector-grid">
        ${CAMPAIGN_SECTORS.map((sec) => {
          const done = this.completedSectors.has(sec.id);
          const isSel = sec.id === selected.id;
          return `
            <div
              class="sector-card ${isSel ? 'selected' : ''} ${done ? 'completed' : ''}"
              data-menu-action="pick-sector"
              data-sector-id="${sec.id}"
            >
              <div class="sector-card-top">
                <span class="sector-num">Sector 0${sec.index}</span>
                <span class="sector-mode-tag">
                  ${sec.victoryMode === 'control_points' ? 'Control Points' : 'Command Assault'}
                  ${done ? ' · Cleared' : ''}
                </span>
              </div>
              <h3>${sec.title}</h3>
              <p class="sector-sub">${sec.subtitle}</p>
            </div>
          `;
        }).join('')}
      </div>

      <div class="sector-briefing-bar">
        <div class="briefing-copy">
          <strong>Sector 0${selected.index}: ${selected.title}</strong>
          <p>${selected.briefing}</p>
          <span class="briefing-meta">${selected.width}×${selected.height}u · Difficulty: ${selected.difficulty}</span>
        </div>
        <button class="btn-primary" data-menu-action="launch-sector" data-sector-id="${selected.id}">
          Launch Sector
        </button>
      </div>
    `;
  }

  private renderSkirmishTab(): string {
    const sk = this.skirmish;
    return `
      <div class="skirmish-form">
        <div class="form-row">
          <label for="skirmish-seed">Sector Seed</label>
          <div class="seed-control">
            <input id="skirmish-seed" type="number" value="${sk.seed}" />
            <button class="btn-secondary btn-compact" data-menu-action="randomize-seed">Randomize</button>
          </div>
        </div>

        <div class="form-row">
          <label>AI Commander</label>
          <div class="segmented-row">
            ${(['cadet', 'tactical', 'admiral'] as Difficulty[])
              .map(
                (d) =>
                  `<button class="seg-btn ${sk.difficulty === d ? 'active' : ''}" data-menu-action="set-skirmish-diff" data-value="${d}">${d}</button>`,
              )
              .join('')}
          </div>
        </div>

        <div class="form-row">
          <label for="skirmish-points">Fleet Budget <span id="skirmish-points-val">${sk.fleetPoints} pts</span></label>
          <input id="skirmish-points" type="range" min="420" max="1400" step="60" value="${sk.fleetPoints}" />
        </div>

        <div class="form-row">
          <label>Victory Condition</label>
          <div class="segmented-row">
            <button class="seg-btn ${sk.victoryMode === 'destroy_command' ? 'active' : ''}" data-menu-action="set-skirmish-mode" data-value="destroy_command">Destroy Core</button>
            <button class="seg-btn ${sk.victoryMode === 'control_points' ? 'active' : ''}" data-menu-action="set-skirmish-mode" data-value="control_points">Control Transponders</button>
          </div>
        </div>

        <div class="form-row">
          <label>Ferrous Asteroid Belt</label>
          <div class="segmented-row">
            ${(['low', 'medium', 'high'] as const)
              .map(
                (d) =>
                  `<button class="seg-btn ${sk.asteroidDensity === d ? 'active' : ''}" data-menu-action="set-skirmish-density" data-value="${d}">${d}</button>`,
              )
              .join('')}
          </div>
        </div>

        <div class="form-row">
          <label>Sector Anomalies</label>
          <div class="segmented-row">
            <button class="seg-btn ${sk.includeIonStorms ? 'active' : ''}" data-menu-action="toggle-ion">Shifting Ion Storms</button>
            <button class="seg-btn ${sk.includeGravityWell ? 'active' : ''}" data-menu-action="toggle-grav">Central Gravity Well</button>
          </div>
        </div>

        <div class="skirmish-footer">
          <p>Enemy AI obeys the exact same speed-of-light delay, radio shadows, and decoy deception.</p>
          <button class="btn-primary" data-menu-action="launch-skirmish">Deploy Skirmish</button>
        </div>
      </div>
    `;
  }

  private renderManualTab(): string {
    return `
      <div class="manual-grid">
        <div class="manual-card">
          <h3>Relativistic Physics</h3>
          <ul>
            <li><strong>Delayed Orders:</strong> Every command leaves your Relay at <code>c = 220 u/s</code>. Ships only turn when the cyan wavefront reaches them.</li>
            <li><strong>Delayed Telemetry:</strong> Enemy silhouettes show where they <em>were</em> when light left them. Dashed cones show where they could be now.</li>
            <li><strong>Radio Shadows:</strong> Ferrous asteroids &amp; ion storms block radio waves. Deploy <strong>Relay Buoys</strong> with Scout Probes to route signals around obstacles.</li>
          </ul>
        </div>
        <div class="manual-card">
          <h3>Controls &amp; Shortcuts</h3>
          <ul>
            <li><strong>Left-Click / Drag Box / 1–5 / Tab:</strong> Select squadrons</li>
            <li><strong>Right-Click:</strong> Move / Intercept (leads predicted position)</li>
            <li><strong>Shift + Right-Click:</strong> Synchronized Strike (all selected squads receive orders simultaneously)</li>
            <li><strong>A + Right-Click:</strong> Fire Corridor (ballistic vector for Rail-Corvettes)</li>
            <li><strong>B / E / D / H:</strong> Drop Relay Buoy / Spoofer Decoys / Doctrines / Hold</li>
            <li><strong>Space / T / WASD / Wheel / F:</strong> Pause / 0.25× Slow-Mo / Pan / Zoom / Focus</li>
          </ul>
        </div>
      </div>
    `;
  }
}
