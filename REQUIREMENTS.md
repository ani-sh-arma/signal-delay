# SIGNAL DELAY — Light-Speed-Lag Space Tactics

> **Category:** Unique-Concept Real-Time Strategy / Tactical Command  
> **Platform:** Modern Desktop & Mobile Browsers (60 FPS, WebGL/Canvas 2D)  
> **Target Session:** 4–8 minutes per skirmish (campaign of 6 handcrafted sectors + skirmish generator)

---

## 1. High Concept & Core Fantasy

You are the Fleet Commander seated inside an armored Command Relay at the edge of a contested asteroid belt. You command agile, autonomous drone squadrons against an enemy AI fleet—**except physics is strictly enforced: radio signals travel at a finite speed of light ($c$).**

- **Delayed Orders:** When you click to send an order to a squadron 800 units away, a visible glowing **Signal Pulse Ring** propagates outward from your Command Relay. The squadron does not receive or execute the order until the wave physically reaches them (2 to 8 seconds later).
- **Delayed Telemetry (Light-Cone Fog of War):** You never see the enemy *now*. You see where enemy ships and projectiles *were* when their light/radar echo left them. Every distant contact displays an **Uncertainty Cone** expanding based on signal age and last known velocity.
- **No Busywork:** No mining, no worker micro, no sprawling tech trees. Every click is a high-stakes prediction about where the battlefield will be 5 seconds from now.

---

## 2. Core Gameplay Loop

1. **Observe & Deduce:** Read stale radar contacts, signal-age rings (`-3.4s`), and faint gravitational/thermal trails to infer where enemy squads *actually* are right now.
2. **Plot Predictive Orders:** Queue waypoints, intercept vectors, fire corridors, and **Autonomous Doctrines** (standing orders that trigger locally on the ship with zero lag).
3. **Transmit & Wait:** Watch your command pulse travel across space. Use **Relay Buoys** to bounce signals around occluding metallic asteroids (which create **Radio Shadow Zones**).
4. **Adapt as Reality Arrives:** As delayed telemetry returns, discover whether your ambush connected, whether your decoy lured their destroyers into a minefield, or whether an enemy flank slipped through your blind spot.
5. **Victory / Defeat:**
   - **Win:** Destroy the enemy Command Core (or capture & hold 2 of 3 Deep-Space Transponders for 45 seconds in Control sectors).
   - **Lose:** Your Command Relay is destroyed, or all friendly combat vessels are lost.

---

## 3. Signature Mechanics & Systems

### 3.1 Finite Signal Propagation (`c`)
- **Signal Speed:** Default $c = 220\text{ world-units/sec}$ across a $2400 \times 1600$ tactical arena (edge-to-edge transit $\approx 10.9\text{s}$; typical engagement delay $2.5\text{s}–6.5\text{s}$).
- **Command Packets:** Issuing an order creates a `CommandPacket` object at the Command Relay with a target `squadId`, timestamp, and payload.
  - Visually rendered as an expanding cyan directional arc / beam pulse traveling toward the target's *predicted* intercept point (ships receive it when the wavefront crosses their actual position).
  - Players can see an exact ETA preview (`ETA +4.2s`) at the cursor before clicking, plus a ghosted silhouette showing where the friendly ship will be when the order arrives.
- **Telemetry Buffer (True State vs. Perceived State):**
  - The simulation maintains a **Ground Truth** ring buffer of snapshots (`60 Hz`, storing the last 15 seconds = 900 frames).
  - For any entity $E$ at distance $d$ from the Command Relay (or nearest active **Sensor Relay**), the player renders $E$'s state from timestamp $t_{\text{now}} - d / c$.
  - **Exception:** The Command Relay itself and ships within its immediate $180\text{u}$ Local Bubble have near-instant ($<0.8\text{s}$) telemetry.

### 3.2 Radio Shadows & Signal Occlusion
- Large **Ferrous Asteroids** and **Ion Storms** block direct line-of-sight radio waves.
- Ships inside a Radio Shadow cannot receive direct orders from the Command Relay and drop off telemetry until they exit—**unless** the player deploys a **Relay Buoy** that establishes a clean multi-hop line-of-sight path (total delay = sum of hop distances $/ c$).
- Visualized as soft dark hatching behind asteroids relative to the Command Relay (and dynamically carved away wherever Relay Buoys illuminate the shadow).

### 3.3 Autonomous Doctrines (Zero-Lag Local AI)
Because manual micro is impossible at 6 seconds of lag, commanders program simple **IF → THEN** behavioral chips per squadron (selectable in 1 click from a radial wheel or dock):
- **ENGAGE:** *Aggro Nearest* / *Focus Fire Heavy* / *Hold Fire (Stealth — reduces thermal signature by 70%)*.
- **EVASION:** *Orbit Target at Optimal Range* / *Kite Away if Shields < 40%* / *Dive Behind Nearest Asteroid if Targeted*.
- **CONTINGENCY:** *If Signal Lost > 5s → Return to Last Relay* / *If Outnumbered 2:1 → Drop Decoy & Burn Out*.

### 3.4 Fleet Roster (5 Distinct Hulls)
| Unit | Role | Speed | Special Tactical Hook |
|---|---|---|---|
| **Scout Probe** | Fast recon & buoy layer | Very Fast | Low thermal signature; can drop 2 **Relay Buoys** to bend signals around asteroids |
| **Interceptor Wing (3x)** | Swarm striker | Fast | High acceleration; excels at exploiting blind spots and flanking artillery |
| **Rail-Corvette** | Long-range sniper | Medium | Fires hyper-velocity kinetic slugs (travels at $0.6c$) along a fixed vector—requires leading targets |
| **Aegis Frigate** | Point-defense & anchor | Slow | Projects directional flak cone; absorbs rail shots; carries heavy armor |
| **Spoofer Drone** | Electronic warfare | Medium | Broadcasts fake radar ghosts (shows 3 phantom frigates on enemy delayed telemetry for 10s) |

### 3.5 Tactical Time Controls
- **Real-Time (1x)** default, with **Tactical Slow-Mo (0.25x)** and **Full Pause (`Space`)** to inspect uncertainty cones, measure light-delay ETAs, and queue synchronized multi-vector strikes (e.g., launching orders to 3 squads at staggered times so all 3 pulses land simultaneously!).
- **Synchronized Strike Tool (`Shift + Click`):** Auto-staggers transmission of selected squads' orders so every squad receives its order at the exact same future second.

---

## 4. Physics & Simulation Specification

- **Deterministic Fixed-Timestep Simulation:** `60 Hz` (`dt = 1/60s`) decoupled cleanly from rendering.
- **2D Newtonian Space Flight (Damped):**
  - Ships have mass, thrust force, max speed, rotational inertia, and gentle inertial dampening so maneuvers have satisfying drift and overshoot without feeling uncontrollable.
  - Projectiles inherit partial ship velocity; railgun slugs travel in straight ballistic lines; missiles use proportional navigation guidance (locally smart, can be tricked by flares/asteroids).
- **Collision & Gravity Wells (Optional Sector Modifier):**
  - Circle/capsule spatial-hash broadphase for asteroids, ships, and projectiles.
  - Sector 4+ introduces a central binary anomaly / heavy moonlet that bends projectile arcs slightly while keeping signal paths straight.
- **Fair AI Opponent:**
  - The Enemy Commander AI **obeys the exact same speed-of-light delay** from its own Command Core! It sends visible crimson command pulses (which the player can detect once the light reaches them) and acts on delayed radar info—so feints, radio-shadow ambushes, and Spoofer Drones genuinely fool it.

---

## 5. Controls & Feel (Game Juice)

- **Selection:** Left-click squad, box-drag select, `1–5` hotkeys, `Tab` cycle squads.
- **Orders:** Right-click move/intercept, `A + Right-click` attack corridor, `B` drop Relay Buoy, `D` toggle doctrine wheel.
- **Camera:** `WASD` / middle-mouse drag pan, mouse-wheel zoom (smooth damped), `F` focus selected, `Space` tactical pause, `T` toggle 0.25x slow-mo.
- **Game Juice & Readability:**
  - Expanding radar ping rings with subtle chromatic shimmer.
  - Dotted "predicted future position" ghosts linked to stale solid silhouettes so the player immediately groks past vs. present vs. future.
  - Crisp impact flashes, directional debris sparks, subtle micro-screen-shake on railgun hits, and a dramatic **Post-Match Ground-Truth Replay** scrubber where you can toggle off light-delay to watch what *actually* happened vs. what you saw!

---

## 6. Visual Direction, UI & HUD

- **Aesthetic:** Clean tactical **Hard-Sci-Fi CIC Naval Chart** (inspired by *Homeworld* sensors manager, *Frozen Synapse*, and modern submarine sonar displays).
- **Palette:**
  - Deep cosmic navy-black background (`#060A12`) with faint polar coordinate grid centered on your Command Relay.
  - Friendly telemetry: crisp cyan (`#38BDF8`) & mint confirmation pulses (`#34D399`).
  - Enemy delayed contacts: amber-crimson (`#F43F5E` / `#FB923C`) fading in opacity as telemetry ages.
  - Radio shadows: diagonal slate hatching (`#1E293B`).
  - Uncertainty cones: translucent dashed wedges radiating along last known velocity.
- **HUD Layout (Minimal & Non-Intrusive):**
  - **Top Bar:** Mission objective, sector timer, time-scale controls (`Pause / 0.25x / 1x / 2x`), and a **Truth vs. Perceived** indicator.
  - **Bottom-Left:** Selected squadron card (hull HP, current signal round-trip latency `RTT: 5.8s`, active doctrine chips).
  - **Bottom-Right:** Quick doctrine presets & Synchronized Strike toggle.
  - **Cursor Overlay:** Live distance & one-way light delay readout (`+3.9s`) wherever the pointer hovers.

---

## 7. Audio Design (Procedural WebAudio)

Zero external audio files required—synthesized cleanly via Web Audio API:
- **Order Transmission:** Crisp high-tech sonar chirp + subtle carrier-wave sweep pitched by distance.
- **Signal Received (Delayed):** Soft muted confirmation tick arriving seconds later.
- **Radio Shadow Entry:** Subtle analog static hiss / low-pass filter sweep.
- **Railgun / Explosions:** Filtered white-noise thump with distance-delayed playback (sound/telemetry hits your ears when the light reaches your relay!).
- **Ambient Bed:** Subtle generative deep-space drone that swells gently when enemy contacts enter close range.

---

## 8. Campaign Content Plan (6 Handcrafted Sectors + Skirmish)

1. **Sector 1 — *First Echo*:** Open space tutorial duel. Learn light-delay aiming, ETA cursor, and leading slow enemy frigates.
2. **Sector 2 — *Dark Side of Vesta*:** Massive ferrous asteroid splits the map. Deploy Scout Probes + Relay Buoys to maintain comms while flanking through the radio shadow.
3. **Sector 3 — *Phantom Fleet*:** Introduces Spoofer Drones. Enemy uses decoys; use doctrine chips and synchronized strikes to expose the real flagship.
4. **Sector 4 — *The Ion Curtain*:** Shifting storm bands periodically sever comms—forces reliance on smart Autonomous Doctrines.
5. **Sector 5 — *Three-Point Lock*:** Control-point race across a wide $3000\text{u}$ expanse where signals take up to 9 seconds; manage 2 forward Relay Hubs.
6. **Sector 6 — *Command & Conquer: Relativistic*:** Full fleet-vs-fleet showdown against an aggressive AI Commander with its own Relay Buoys and Spoofers.
- **Skirmish Generator:** Seeded procedural asteroid belts + fleet point budgets + difficulty selector.

---

## 9. Technical Architecture & Browser Stack

- **Stack:** Vite + TypeScript + HTML5 Canvas 2D (or PixiJS v8) + Web Audio API. Zero external image/sound assets needed—100% crisp vector + procedural glow rendering.
- **Recommended Directory Layout:**
  ```text
  src/
    sim/
      engine.ts           # Fixed-timestep 60Hz world loop & Ground Truth history ring buffer
      telemetry.ts        # Light-delay sampling, radio-shadow raycasts, relay-graph shortest paths
      doctrine.ts         # Local zero-lag ship AI state machines
      commanderAI.ts      # Fair light-delayed enemy commander AI
      physics.ts          # Damped Newtonian motion, projectiles, spatial hash
      sectors.ts          # 6 handcrafted missions + seeded skirmish generator
    render/
      canvasRenderer.ts   # Layered tactical chart, uncertainty cones, signal pulses, shadow polygons
      effects.ts          # Trails, explosions, screen shake, replay mode
    audio/
      synth.ts            # Procedural WebAudio soundscape & UI pings
    ui/
      hud.ts              # Squadron cards, doctrine selector, pause/slow-mo bar, debrief replay UI
    main.ts
  ```
- **Performance Budget:** Locked 60 FPS on integrated laptops (<4ms sim step, <5ms draw). Ring buffer stores compact typed structs (`Float32Array` or pooled snapshots) to avoid GC pauses.

---

## 10. Acceptance Criteria & Verification Checklist

- [ ] **True Light Delay Verified:** Issuing a move order to a ship $660\text{u}$ away visibly propagates a ring and the ship begins turning at $t + 3.0\text{s} \pm 0.05\text{s}$.
- [ ] **Stale Telemetry Verified:** Enemy positions displayed match their Ground Truth position from $t - d/c$, with accurate uncertainty cones.
- [ ] **Radio Shadows & Relay Buoys Work:** Asteroids block direct line-of-sight orders; placing a Relay Buoy with clear sightlines restores command routing with multi-hop delay.
- [ ] **Fair Enemy AI:** Enemy Commander visibly transmits crimson pulses from its own core and can be fooled by Spoofer Drones and shadow flanks.
- [ ] **Synchronized Strike & Pause Work:** Players can pause, queue orders to multiple squads, and sync arrival times.
- [ ] **Post-Match Replay Toggle:** After victory/defeat, players can scrub the match and toggle "Show Ground Truth" vs. "Commander View".
- [ ] **Automated Tests:** Unit tests covering light-delay ring buffer lookup, multi-hop relay graph Dijkstra latency, and shadow occlusion geometry.
