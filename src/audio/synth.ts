import { SIGNAL_SPEED, type SimEvent, type SimEventKind, type Vec2 } from '../sim/types';

interface ScheduledSound {
  triggerTime: number;
  kind: SimEventKind;
  magnitude: number;
  distance: number;
  team: SimEvent['team'];
}

interface AudioGlobal {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

const DEFAULT_COOLDOWNS_MS: Partial<Record<SimEventKind | 'ui_click' | 'victory', number>> = {
  order_sent: 40,
  order_received: 70,
  order_blocked: 140,
  relay_bounce: 90,
  rail_fire: 65,
  plasma_fire: 55,
  missile_fire: 80,
  flak_intercept: 50,
  hit: 55,
  explosion: 70,
  buoy_deployed: 120,
  spoofer_activated: 180,
  shadow_enter: 220,
  shadow_exit: 220,
  ui_click: 28,
  victory: 250,
};

const MAX_SCHEDULED_QUEUE = 512;
const MAX_SEEN_IDS = 1024;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  const scope = globalThis as unknown as AudioGlobal;
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Procedural Web Audio API sound engine for SIGNAL DELAY.
 *
 * All sound effects and the deep-space ambient drone are synthesized in real time
 * with zero external audio assets. Safely degrades to a no-op in headless or
 * non-browser environments where AudioContext is unavailable.
 */
export class TacticalAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private droneOscs: OscillatorNode[] = [];
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private volume = 0.7;
  private ambientThreat = 0;
  private ambientPaused = false;
  private disposed = false;

  private lastPlayedMs = new Map<string, number>();
  private scheduled: ScheduledSound[] = [];
  private seenEventIds = new Set<number>();
  private seenEventOrder: number[] = [];
  private lastProcessedTime = -Infinity;

  /**
   * Lazily initializes or resumes the AudioContext and starts the ambient drone.
   * Safe to call repeatedly from pointer/key handlers.
   */
  public unlock(): void {
    if (this.disposed) return;

    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return;

    try {
      if (!this.ctx) {
        const ctx = new AudioCtx();
        this.ctx = ctx;

        const master = ctx.createGain();
        master.gain.value = this.muted ? 0 : this.volume;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.knee.value = 18;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.18;

        const sfxGain = ctx.createGain();
        sfxGain.gain.value = 0.85;

        const ambientGain = ctx.createGain();
        ambientGain.gain.value = 0.0001;

        sfxGain.connect(compressor);
        ambientGain.connect(compressor);
        compressor.connect(master);
        master.connect(ctx.destination);

        this.masterGain = master;
        this.sfxGain = sfxGain;
        this.ambientGain = ambientGain;

        this.noiseBuffer = this.createNoiseBuffer(ctx, 2.0);
        this.initAmbientDrone(ctx, ambientGain);
        this.applyAmbientParams(true);
      }

      if (this.ctx.state === 'suspended') {
        const maybePromise = this.ctx.resume();
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {
            // Browser autoplay policies may block resume until a valid gesture.
          });
        }
      }
    } catch {
      // Ignore audio initialization failures in restricted/headless contexts.
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(vol: number): void {
    this.volume = clamp(vol, 0, 1);
    this.applyMasterGain();
  }

  public getVolume(): number {
    return this.volume;
  }

  /**
   * Cleanly stops ambient oscillators, clears scheduled events, and closes the AudioContext.
   */
  public dispose(): void {
    this.disposed = true;
    this.clearScheduled();

    for (const osc of this.droneOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Oscillator may already be stopped.
      }
    }
    this.droneOscs = [];

    if (this.ctx) {
      try {
        const maybePromise = this.ctx.close();
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {
            // Ignore close errors.
          });
        }
      } catch {
        // Ignore close errors.
      }
      this.ctx = null;
    }

    this.masterGain = null;
    this.sfxGain = null;
    this.ambientGain = null;
    this.droneFilter = null;
    this.noiseBuffer = null;
  }

  /**
   * Clears any pending delayed sound triggers and event deduplication history.
   * Call when restarting/resetting a sector or scrubbing the replay timeline.
   */
  public clearScheduled(): void {
    this.scheduled.length = 0;
    this.seenEventIds.clear();
    this.seenEventOrder.length = 0;
    this.lastProcessedTime = -Infinity;
  }

  /**
   * Smoothly modulates the deep-space ambient drone cutoff & level based on enemy
   * proximity/threat (0..1) and pause state.
   */
  public updateAmbient(enemyThreatLevel: number, isPaused: boolean): void {
    this.ambientThreat = clamp(Number.isFinite(enemyThreatLevel) ? enemyThreatLevel : 0, 0, 1);
    this.ambientPaused = isPaused;
    this.applyAmbientParams(false);
  }

  /**
   * Schedules incoming simulation events with physically accurate speed-of-light delay
   * relative to the player's Command Relay, then plays any triggers due at `currentTime`.
   *
   * `order_sent` and `order_blocked` from the Command Relay play immediately (delay 0),
   * and `isGroundTruthMode = true` bypasses all acoustic delay for post-match replay.
   */
  public processDelayedEvents(
    events: SimEvent[],
    currentTime: number,
    relayPos: Vec2 | null,
    isGroundTruthMode: boolean
  ): void {
    if (this.disposed) return;

    // Guard against timeline rewind/scrub without an explicit clearScheduled().
    if (currentTime < this.lastProcessedTime - 0.15) {
      this.clearScheduled();
    }
    this.lastProcessedTime = currentTime;

    for (const event of events) {
      if (this.seenEventIds.has(event.id)) continue;
      this.markEventSeen(event.id);

      // Shadow entry/exit notifications belong to friendly telemetry state.
      if (
        (event.kind === 'shadow_enter' || event.kind === 'shadow_exit') &&
        event.team !== 'player'
      ) {
        continue;
      }

      const dist = relayPos ? Math.hypot(event.x - relayPos.x, event.y - relayPos.y) : 0;
      const isImmediateCommand =
        (event.kind === 'order_sent' || event.kind === 'order_blocked') &&
        event.team === 'player';

      const delaySec =
        isGroundTruthMode || isImmediateCommand || !relayPos ? 0 : dist / SIGNAL_SPEED;

      this.scheduled.push({
        triggerTime: currentTime + delaySec,
        kind: event.kind,
        magnitude: event.magnitude ?? 1,
        distance: dist,
        team: event.team,
      });
    }

    if (this.scheduled.length > MAX_SCHEDULED_QUEUE) {
      this.scheduled.sort((a, b) => a.triggerTime - b.triggerTime);
      this.scheduled.splice(0, this.scheduled.length - MAX_SCHEDULED_QUEUE);
    }

    if (this.scheduled.length === 0) return;

    const remaining: ScheduledSound[] = [];
    const due: ScheduledSound[] = [];

    for (const item of this.scheduled) {
      if (item.triggerTime <= currentTime) {
        due.push(item);
      } else {
        remaining.push(item);
      }
    }

    this.scheduled = remaining;
    if (due.length === 0) return;

    due.sort((a, b) => a.triggerTime - b.triggerTime);
    for (const item of due) {
      this.dispatchEventSound(item);
    }
  }

  // --------------------------------------------------------------------------
  // Procedural Sound Palette (REQUIREMENTS.md §7)
  // --------------------------------------------------------------------------

  /** Crisp high-tech sonar chirp + carrier-wave sweep pitched by distance. */
  public playOrderSent(distance: number, syncCount = 1): void {
    const ready = this.preparePlayback('order_sent');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const distNorm = clamp(distance / 2200, 0, 1);
    const pingFreq = lerp(1320, 740, distNorm);
    const sweepStart = lerp(560, 310, distNorm);
    const sweepEnd = lerp(980, 520, distNorm);

    // Primary resonant sonar ping
    const pingOsc = ctx.createOscillator();
    const pingGain = ctx.createGain();
    pingOsc.type = 'sine';
    pingOsc.frequency.setValueAtTime(pingFreq * 1.03, now);
    pingOsc.frequency.exponentialRampToValueAtTime(pingFreq, now + 0.045);

    pingGain.gain.setValueAtTime(0.0001, now);
    pingGain.gain.linearRampToValueAtTime(0.16, now + 0.004);
    pingGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

    pingOsc.connect(pingGain);
    pingGain.connect(out);
    pingOsc.start(now);
    pingOsc.stop(now + 0.36);

    // Subtle carrier-wave sweep
    const sweepOsc = ctx.createOscillator();
    const sweepFilter = ctx.createBiquadFilter();
    const sweepGain = ctx.createGain();
    sweepOsc.type = 'triangle';
    sweepOsc.frequency.setValueAtTime(sweepStart, now);
    sweepOsc.frequency.exponentialRampToValueAtTime(sweepEnd, now + 0.11);

    sweepFilter.type = 'bandpass';
    sweepFilter.frequency.setValueAtTime(lerp(1100, 620, distNorm), now);
    sweepFilter.Q.value = 3.2;

    sweepGain.gain.setValueAtTime(0.0001, now);
    sweepGain.gain.linearRampToValueAtTime(0.09, now + 0.006);
    sweepGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    sweepOsc.connect(sweepFilter);
    sweepFilter.connect(sweepGain);
    sweepGain.connect(out);
    sweepOsc.start(now);
    sweepOsc.stop(now + 0.15);

    // Delicate harmonic accent for Synchronized Strikes
    if (syncCount > 1) {
      const shimmerAt = now + 0.038;
      const shimmerOsc = ctx.createOscillator();
      const shimmerGain = ctx.createGain();
      const shimmerPeak = clamp(0.055 + Math.min(syncCount, 5) * 0.012, 0.055, 0.12);

      shimmerOsc.type = 'sine';
      shimmerOsc.frequency.setValueAtTime(pingFreq * 1.498, shimmerAt);

      shimmerGain.gain.setValueAtTime(0.0001, shimmerAt);
      shimmerGain.gain.linearRampToValueAtTime(shimmerPeak, shimmerAt + 0.004);
      shimmerGain.gain.exponentialRampToValueAtTime(0.0001, shimmerAt + 0.28);

      shimmerOsc.connect(shimmerGain);
      shimmerGain.connect(out);
      shimmerOsc.start(shimmerAt);
      shimmerOsc.stop(shimmerAt + 0.3);
    }
  }

  /** Soft muted dual-tone confirmation tick arriving seconds after transmission. */
  public playOrderReceived(hopCount = 1): void {
    const ready = this.preparePlayback('order_received');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const hopBoost = clamp((hopCount - 1) * 55, 0, 220);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1850;
    filter.connect(out);

    const tones = [
      { offset: 0, freq: 640 + hopBoost, dur: 0.065, gain: 0.075 },
      { offset: 0.058, freq: 960 + hopBoost, dur: 0.11, gain: 0.085 },
    ];

    for (const tone of tones) {
      const t = now + tone.offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freq, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(tone.gain, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + tone.dur);

      osc.connect(gain);
      gain.connect(filter);
      osc.start(t);
      osc.stop(t + tone.dur + 0.02);
    }
  }

  /** Terse low radar rejection buzz + short static click. */
  public playOrderBlocked(): void {
    const ready = this.preparePlayback('order_blocked');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const buzzOsc = ctx.createOscillator();
    const buzzFilter = ctx.createBiquadFilter();
    const buzzGain = ctx.createGain();

    buzzOsc.type = 'sawtooth';
    buzzOsc.frequency.setValueAtTime(148, now);
    buzzOsc.frequency.linearRampToValueAtTime(112, now + 0.15);

    buzzFilter.type = 'lowpass';
    buzzFilter.frequency.setValueAtTime(460, now);
    buzzFilter.Q.value = 2.0;

    buzzGain.gain.setValueAtTime(0.0001, now);
    buzzGain.gain.linearRampToValueAtTime(0.11, now + 0.006);
    buzzGain.gain.setValueAtTime(0.085, now + 0.07);
    buzzGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);

    buzzOsc.connect(buzzFilter);
    buzzFilter.connect(buzzGain);
    buzzGain.connect(out);
    buzzOsc.start(now);
    buzzOsc.stop(now + 0.18);

    this.playNoiseBurst(ctx, out, now, 0.032, 'bandpass', 2100, 1.8, 0.09);
  }

  /** Crystalline short harmonic blip when a signal pulse bounces off a Relay Buoy. */
  public playRelayBounce(): void {
    const ready = this.preparePlayback('relay_bounce');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const baseFreq = 1568 * (0.98 + Math.random() * 0.04);
    const overtoneFreq = baseFreq * 1.5;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq, now);

    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.linearRampToValueAtTime(0.075, now + 0.003);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    osc1.connect(gain1);
    gain1.connect(out);
    osc1.start(now);
    osc1.stop(now + 0.18);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(overtoneFreq, now + 0.012);

    gain2.gain.setValueAtTime(0.0001, now + 0.012);
    gain2.gain.linearRampToValueAtTime(0.038, now + 0.015);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);

    osc2.connect(gain2);
    gain2.connect(out);
    osc2.start(now + 0.012);
    osc2.stop(now + 0.17);
  }

  /** Subtle analog static hiss & low-pass filter sweep for Radio Shadow transitions. */
  public playShadowTransition(entering: boolean): void {
    const ready = this.preparePlayback(entering ? 'shadow_enter' : 'shadow_exit');
    if (!ready) return;
    const { ctx, out, now } = ready;

    if (this.noiseBuffer) {
      const dur = 0.34;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 1.6;
      if (entering) {
        filter.frequency.setValueAtTime(2600, now);
        filter.frequency.exponentialRampToValueAtTime(260, now + dur);
      } else {
        filter.frequency.setValueAtTime(280, now);
        filter.frequency.exponentialRampToValueAtTime(2800, now + dur);
      }

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(entering ? 0.085 : 0.065, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      src.start(now, Math.random() * 0.5, dur + 0.02);
    }

    // Subtle link-lock tone when exiting a Radio Shadow
    if (!entering) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now + 0.16);

      gain.gain.setValueAtTime(0.0001, now + 0.16);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.17);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.31);

      osc.connect(gain);
      gain.connect(out);
      osc.start(now + 0.16);
      osc.stop(now + 0.33);
    }
  }

  /** Punchy filtered noise thump + rapid downward sub-sweep (hyper-velocity kinetic crack). */
  public playRailgun(intensity = 1): void {
    const ready = this.preparePlayback('rail_fire');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const amp = clamp(intensity, 0.25, 1.35);

    // Downward sub-bass punch
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(215, now);
    subOsc.frequency.exponentialRampToValueAtTime(38, now + 0.22);

    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.26 * amp, now + 0.004);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    subOsc.connect(subGain);
    subGain.connect(out);
    subOsc.start(now);
    subOsc.stop(now + 0.27);

    // Kinetic metallic snap
    const snapOsc = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snapOsc.type = 'triangle';
    snapOsc.frequency.setValueAtTime(1760, now);
    snapOsc.frequency.exponentialRampToValueAtTime(390, now + 0.045);

    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.11 * amp, now + 0.002);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    snapOsc.connect(snapGain);
    snapGain.connect(out);
    snapOsc.start(now);
    snapOsc.stop(now + 0.065);

    // Filtered noise crack
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1450, now);
      filter.frequency.exponentialRampToValueAtTime(360, now + 0.14);
      filter.Q.value = 1.1;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.2 * amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      src.start(now, Math.random() * 0.5, 0.18);
    }
  }

  /** Crisp short synth zap, rate-limited so combat swarms stay clean. */
  public playPlasma(intensity = 1): void {
    const ready = this.preparePlayback('plasma_fire');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const amp = clamp(intensity, 0.2, 1.2);
    const jitter = 0.94 + Math.random() * 0.12;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(980 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(220 * jitter, now + 0.085);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(680, now + 0.085);
    filter.Q.value = 1.8;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.075 * amp, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.092);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.105);
  }

  /** Soft filtered thruster whoosh for missile launches. */
  public playMissile(intensity = 1): void {
    const ready = this.preparePlayback('missile_fire');
    if (!ready) return;
    const { ctx, out, now } = ready;

    if (!this.noiseBuffer) return;

    const amp = clamp(intensity, 0.25, 1.25);
    const dur = 0.28;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(1320, now + 0.09);
    filter.frequency.exponentialRampToValueAtTime(620, now + dur);
    filter.Q.value = 1.3;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11 * amp, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(now, Math.random() * 0.5, dur + 0.02);
  }

  /** Tight crisp metallic tick/pop for point-defense flak intercepts. */
  public playFlakIntercept(): void {
    const ready = this.preparePlayback('flak_intercept');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const jitter = 0.92 + Math.random() * 0.16;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(2150 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(760 * jitter, now + 0.032);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.045);

    this.playNoiseBurst(ctx, out, now, 0.024, 'highpass', 3000, 1.0, 0.06);
  }

  /** Hull or shield impact thud. */
  public playHit(heavy = false): void {
    const ready = this.preparePlayback('hit');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(heavy ? 138 : 225, now);
    osc.frequency.exponentialRampToValueAtTime(heavy ? 36 : 74, now + (heavy ? 0.18 : 0.09));

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(heavy ? 0.2 : 0.095, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + (heavy ? 0.2 : 0.105));

    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + (heavy ? 0.22 : 0.12));

    this.playNoiseBurst(
      ctx,
      out,
      now,
      heavy ? 0.11 : 0.055,
      'lowpass',
      heavy ? 700 : 1200,
      0.9,
      heavy ? 0.14 : 0.07
    );
  }

  /** Layered filtered white-noise boom + low sub-bass drop. */
  public playExplosion(scale = 1): void {
    const ready = this.preparePlayback('explosion');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const s = clamp(scale, 0.35, 2.2);
    const dur = lerp(0.45, 1.15, clamp((s - 0.35) / 1.65, 0, 1));
    const amp = clamp(0.18 + s * 0.12, 0.16, 0.42);

    // Sub-bass drop
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(lerp(110, 68, clamp(s - 0.5, 0, 1)), now);
    subOsc.frequency.exponentialRampToValueAtTime(24, now + dur * 0.78);

    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(amp * 0.85, now + 0.012);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.88);

    subOsc.connect(subGain);
    subGain.connect(out);
    subOsc.start(now);
    subOsc.stop(now + dur * 0.92);

    if (this.noiseBuffer) {
      // Sweeping low-pass boom
      const boomSrc = ctx.createBufferSource();
      boomSrc.buffer = this.noiseBuffer;

      const boomFilter = ctx.createBiquadFilter();
      boomFilter.type = 'lowpass';
      boomFilter.frequency.setValueAtTime(lerp(1250, 820, clamp(s - 0.5, 0, 1)), now);
      boomFilter.frequency.exponentialRampToValueAtTime(105, now + dur);
      boomFilter.Q.value = 0.85;

      const boomGain = ctx.createGain();
      boomGain.gain.setValueAtTime(0.0001, now);
      boomGain.gain.linearRampToValueAtTime(amp, now + 0.015);
      boomGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      boomSrc.connect(boomFilter);
      boomFilter.connect(boomGain);
      boomGain.connect(out);
      boomSrc.start(now, Math.random() * 0.4, dur + 0.05);

      // Mid debris crackle
      const midSrc = ctx.createBufferSource();
      midSrc.buffer = this.noiseBuffer;

      const midFilter = ctx.createBiquadFilter();
      midFilter.type = 'bandpass';
      midFilter.frequency.setValueAtTime(520, now);
      midFilter.Q.value = 1.4;

      const midGain = ctx.createGain();
      midGain.gain.setValueAtTime(0.0001, now);
      midGain.gain.linearRampToValueAtTime(amp * 0.45, now + 0.008);
      midGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.52);

      midSrc.connect(midFilter);
      midFilter.connect(midGain);
      midGain.connect(out);
      midSrc.start(now, Math.random() * 0.5, dur * 0.55 + 0.02);
    }
  }

  /** Ascending 3-note beacon lock chime when a Relay Buoy comes online. */
  public playBuoyDeployed(): void {
    const ready = this.preparePlayback('buoy_deployed');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const notes = [523.25, 659.25, 783.99]; // C5, E5, G5
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.075;
      const dur = idx === notes.length - 1 ? 0.34 : 0.16;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.095, t + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(gain);
      gain.connect(out);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    });
  }

  /** Shimmering FM electronic warfare warble for Spoofer Drone activation. */
  public playSpooferActivated(): void {
    const ready = this.preparePlayback('spoofer_activated');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const dur = 0.54;

    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(420, now);
    carrier.frequency.exponentialRampToValueAtTime(780, now + dur * 0.6);
    carrier.frequency.exponentialRampToValueAtTime(510, now + dur);

    mod.type = 'sine';
    mod.frequency.setValueAtTime(14, now);
    mod.frequency.exponentialRampToValueAtTime(34, now + dur);

    modGain.gain.setValueAtTime(45, now);
    modGain.gain.linearRampToValueAtTime(190, now + dur * 0.45);
    modGain.gain.exponentialRampToValueAtTime(20, now + dur);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(1650, now + dur * 0.6);
    filter.Q.value = 1.6;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.035);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(filter);
    filter.connect(gain);
    gain.connect(out);

    carrier.start(now);
    mod.start(now);
    carrier.stop(now + dur + 0.03);
    mod.stop(now + dur + 0.03);
  }

  /** Ultra-subtle crisp tactile click for HUD buttons. */
  public playUiClick(): void {
    const ready = this.preparePlayback('ui_click');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1850, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.018);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.048, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);

    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.028);
  }

  /** Restrained sci-fi tactical chord (ascending triad on victory, descending fifth on defeat). */
  public playVictory(won: boolean): void {
    const ready = this.preparePlayback('victory');
    if (!ready) return;
    const { ctx, out, now } = ready;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(won ? 2100 : 900, now);
    filter.frequency.exponentialRampToValueAtTime(won ? 1200 : 380, now + 2.2);
    filter.Q.value = 0.7;
    filter.connect(out);

    const chord = won
      ? [
          { freq: 220.0, offset: 0.0, dur: 2.2, type: 'triangle' as OscillatorType, gain: 0.09 }, // A3
          { freq: 277.18, offset: 0.14, dur: 2.05, type: 'sine' as OscillatorType, gain: 0.095 }, // C#4
          { freq: 329.63, offset: 0.28, dur: 1.9, type: 'sine' as OscillatorType, gain: 0.095 }, // E4
          { freq: 440.0, offset: 0.44, dur: 1.8, type: 'sine' as OscillatorType, gain: 0.075 }, // A4
        ]
      : [
          { freq: 164.81, offset: 0.0, dur: 1.8, type: 'triangle' as OscillatorType, gain: 0.10 }, // E3
          { freq: 110.0, offset: 0.28, dur: 2.1, type: 'triangle' as OscillatorType, gain: 0.115 }, // A2
          { freq: 55.0, offset: 0.28, dur: 2.3, type: 'sine' as OscillatorType, gain: 0.12 }, // A1
        ];

    for (const note of chord) {
      const t = now + note.offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.freq, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(note.gain, t + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + note.dur);

      osc.connect(gain);
      gain.connect(filter);
      osc.start(t);
      osc.stop(t + note.dur + 0.05);
    }
  }

  // --------------------------------------------------------------------------
  // Internal Helpers
  // --------------------------------------------------------------------------

  private initAmbientDrone(ctx: AudioContext, destination: AudioNode): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 115;
    filter.Q.value = 1.4;
    filter.connect(destination);
    this.droneFilter = filter;

    const specs: Array<{ type: OscillatorType; freq: number; gain: number }> = [
      { type: 'sine', freq: 44.0, gain: 0.42 },
      { type: 'sawtooth', freq: 55.0, gain: 0.16 },
      { type: 'sawtooth', freq: 55.38, gain: 0.15 },
      { type: 'triangle', freq: 82.41, gain: 0.09 },
    ];

    for (const spec of specs) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = spec.type;
      osc.frequency.value = spec.freq;
      g.gain.value = spec.gain;
      osc.connect(g);
      g.connect(filter);
      osc.start();
      this.droneOscs.push(osc);
    }

    // Subtle slow LFO breathing on the drone filter cutoff
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.085;
    lfoGain.gain.value = 18;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    this.droneOscs.push(lfo);
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  private applyAmbientParams(immediate: boolean): void {
    if (!this.ctx || !this.droneFilter || !this.ambientGain) return;
    const now = this.ctx.currentTime;

    const baseCutoff = lerp(110, 305, this.ambientThreat);
    const targetCutoff = this.ambientPaused ? baseCutoff * 0.72 : baseCutoff;

    const baseGain = lerp(0.11, 0.24, this.ambientThreat);
    const targetGain = this.ambientPaused ? baseGain * 0.62 : baseGain;

    if (immediate) {
      this.droneFilter.frequency.setValueAtTime(targetCutoff, now);
      this.ambientGain.gain.setValueAtTime(targetGain, now);
    } else {
      this.droneFilter.frequency.setTargetAtTime(targetCutoff, now, 0.35);
      this.ambientGain.gain.setTargetAtTime(targetGain, now, 0.35);
    }
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private playNoiseBurst(
    ctx: AudioContext,
    out: AudioNode,
    startTime: number,
    durationSec: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    peakGain: number
  ): void {
    if (!this.noiseBuffer) return;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(startTime, Math.random() * 0.5, durationSec + 0.02);
  }

  private preparePlayback(
    key: SimEventKind | 'ui_click' | 'victory'
  ): { ctx: AudioContext; out: GainNode; now: number } | null {
    if (this.disposed || this.muted || this.volume <= 0.0001) return null;
    if (!this.ctx || !this.sfxGain) return null;
    if (this.ctx.state !== 'running') return null;

    const cooldown = DEFAULT_COOLDOWNS_MS[key] ?? 40;
    const tMs = nowMs();
    const last = this.lastPlayedMs.get(key) ?? -Infinity;
    if (tMs - last < cooldown) return null;
    this.lastPlayedMs.set(key, tMs);

    return { ctx: this.ctx, out: this.sfxGain, now: this.ctx.currentTime };
  }

  private markEventSeen(id: number): void {
    this.seenEventIds.add(id);
    this.seenEventOrder.push(id);
    if (this.seenEventOrder.length > MAX_SEEN_IDS) {
      const oldest = this.seenEventOrder.shift();
      if (oldest !== undefined) {
        this.seenEventIds.delete(oldest);
      }
    }
  }

  private dispatchEventSound(item: ScheduledSound): void {
    const distanceAtten = clamp(1 - item.distance / 3200, 0.35, 1.0);
    const scaledMag = item.magnitude * distanceAtten;

    switch (item.kind) {
      case 'order_sent':
        this.playOrderSent(item.magnitude > 20 ? item.magnitude : item.distance);
        break;
      case 'order_received':
        this.playOrderReceived(Math.max(1, Math.round(item.magnitude)));
        break;
      case 'order_blocked':
        this.playOrderBlocked();
        break;
      case 'relay_bounce':
        this.playRelayBounce();
        break;
      case 'rail_fire':
        this.playRailgun(scaledMag);
        break;
      case 'plasma_fire':
        this.playPlasma(scaledMag);
        break;
      case 'missile_fire':
        this.playMissile(scaledMag);
        break;
      case 'flak_intercept':
        this.playFlakIntercept();
        break;
      case 'hit':
        this.playHit(item.magnitude >= 24);
        break;
      case 'explosion':
        this.playExplosion(clamp(item.magnitude, 0.4, 2.2) * lerp(0.55, 1.0, distanceAtten));
        break;
      case 'buoy_deployed':
        this.playBuoyDeployed();
        break;
      case 'spoofer_activated':
        this.playSpooferActivated();
        break;
      case 'shadow_enter':
        this.playShadowTransition(true);
        break;
      case 'shadow_exit':
        this.playShadowTransition(false);
        break;
    }
  }
}
