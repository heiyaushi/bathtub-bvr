# Architecture Guide

[中文](../architecture.md) | English

This project uses a layered architecture combining **decoupled simulation vs. rendering/UI** with a **unified module contract (`default_modules` / `external_modules`)**, built on TypeScript, Three.js, Vite, and Vitest.

---

## 1. Top-Level Directory Layout

```text
missile-rush/
├── index.html                 # Application shell and all HUD / menu DOM markup
├── public/                    # Static assets (logo.svg, etc.)
├── src/                       # Core engine code
│   ├── main.ts                # Entry point, main loop (RAF + fixed-timestep accumulator), UI/input bridge
│   ├── style.css              # Global HUD, menu, and modal styling
│   ├── core/                  # Shared types, math helpers, constants, callsign pool, settings storage
│   ├── mods/                  # Unified module contract and ModRegistry loader/merger
│   ├── sim/                   # Pure TypeScript physics & tactical simulation (no DOM / Three.js)
│   ├── render/                # Three.js scene, aircraft meshes, trails, instanced VFX, camera controller
│   ├── input/                 # Keyboard / mouse / pointer-lock input manager
│   ├── ui/                    # 2D Canvas displays (HUD/Radar/RWR/Map), menus, scoreboard, audio
│   └── i18n/                  # Runtime bilingual lookup and DOM synchronization
├── default_modules/           # 20 core default modules (auto-loaded, always enabled)
├── external_modules/          # Community/user extension modules (auto-loaded, toggleable)
├── tests/                     # Vitest unit tests and performance benchmarks
└── docs/                      # Architecture and module authoring documentation
```

---

## 2. Core Layers & Responsibilities

### 2.1 `src/core/` — Foundation Data Layer
- `types.ts`: Defines all runtime data structures (`Aircraft`, `Missile`, `RadarTrack`, `RwrContact`, `SamTurret`, `Airfield`, `CustomMatchConfig`, `GameSettings`, etc.).
- `constants.ts`: Fixed simulation timestep baseline, scoring constants, and references to default config parameters.
- `math.ts`: 3D vector helpers, angle normalization (`wrapAngle`), and terrain height query proxy (`getTerrainHeight`).
- `names.ts`: Callsign pool management and guaranteed-callsign sampling.
- `settingsStorage.ts`: Validation and `localStorage` persistence for player settings (graphics, frame rate, control mode, player aircraft/loadout, AI takeover order, etc.).

### 2.2 `src/mods/` — Unified Module Registry
- `types.ts`: Defines `GameModule`, `ModManifest`, and all 16 extensible contribution interfaces.
- `registry.ts`:
  - Scans `default_modules/*/index.ts` and `external_modules/*/index.ts` via Vite's `import.meta.glob` using the **exact same protocol**.
  - Tracks enable states, NPC callsign merge mode (`coexist` / `override`), and active map, rebuilding `ResolvedModState` and notifying subscribers on change.
  - Exposes read-only runtime getters (e.g., `getActiveMapModule()`, `getAircraftConfigById(type)`, `getAircraftModelById(type)`, `getActiveArm1dConfig()`, `getActiveAiStrategies()`).

### 2.3 `src/sim/` — Pure Logic Simulation Engine
`src/sim/` has zero dependency on the browser DOM or WebGL, allowing full 16v16 / 32v32 engagements to run inside Vitest far faster than real time.

- `world.ts` (`SimulationWorld`): Master match state container. Handles opening formations, Custom Match slot allocation, weapon launches, object pools (missiles / chaff & flares / explosions), and per-tick `step(dt)` orchestration.
- `atmosphere.ts`: Simplified ISA atmosphere model (density $\rho(h)$, speed of sound $a(h)$, TAS/IAS/Mach conversions).
- `flightPhysics.ts`: Aircraft aerodynamics and flight control (transonic drag curve, induced drag, lift- and structure-limited G turns, aerodynamic stall drop, dual airframe/engine damage penalties, 4-phase RTB landing and rearming).
- `radar.ts`: Air-to-air TWS radar and RWR system. Supports both:
  - **AESA radar** (Fighter 1, `150°×150°` continuous updates);
  - **Mechanical scanning radar** (Fighter 2, `50°×10°` instantaneous FOV, `0.75s` discrete refresh, limited gimbal angles, manual/AI slewing).
  - Handles pulse-Doppler notch gates (distinct look-down/look-up thresholds and chaff bonus), runway GMTI, close-range IR MAW warnings, and automatic chaff/flare release.
- `missilePhysics.ts`: Propulsion, drag, proportional navigation (PN), lofting, datalink extrapolation, low-altitude multipath, gate-narrowing IRCCM flare rejection, and swept-segment proximity detonation for all three missile types (`ARM1D` active BVR, `IRS1M` all-aspect TVC IRCCM dogfight, `SAM` airfield interceptor).
- `samSystem.ts`: Main-airfield 360° air-defense radar and pure-datalink SAM turret control (prioritizes intercepting incoming enemy missiles).
- `damage.ts`: Proximity fragmentation falloff, dual-module damage, kill/assist/critical/intercept/evasion scoring, and killfeed events.
- `ai.ts`: Built-in tactical strategies (`BVR_SNIPER`, `MISSILE_INTERCEPTOR`, `DEFENSIVE_NOTCHER`, `DECK_HUGGER`, `FLANKER`, `RTB_OPPORTUNIST`, `TARGET_DRONE`) plus the dispatch entry point for modded AI strategies (all AI jets update in 4 staggered slices, ~`7.5 Hz` per aircraft).

### 2.4 `src/render/` — 3D Rendering Layer
- `sceneManager.ts`: Three.js renderer, logarithmic depth buffer (sized for a 190 km battlefield), lighting, and active map scene mounting.
- `aircraftMesh.ts`: Builds and caches aircraft meshes per airframe (`FIGHTER_1` / `FIGHTER_2`), dorsal tail numbers, AI strategy liveries/decals, afterburner plumes, and distant LOD markers.
- `instancedEffects.ts`: Uses `InstancedMesh` to batch-render hundreds of missiles, SAM turrets, chaff/flare clouds, and explosion spheres for high 32v32 framerates.
- `trailSystem.ts`: Aircraft wingtip/contrails and missile smoke trails (with eco-mode toggle).
- `cameraController.ts`: Third-person free-look, inertial chase camera, and smooth death/spectator transitions.

### 2.5 `src/input/` & `src/ui/` — Input, Instrumentation & Audio Layer
- `input/inputManager.ts`: Keyboard/mouse state, pointer lock, hold-progress actions (`J` RTB, `I` AI takeover, `SPACE` ally takeover), and Arrow-key mechanical radar slewing.
- `ui/hudOverlay.ts`: Fullscreen 2D tactical HUD (crosshair, radar scan-box projection, IFF boxes, IR seeker reticle, alerts, and guidance cues).
- `ui/radarDisplay.ts` / `ui/rwrDisplay.ts` / `ui/mapOverlay.ts`: B-Scope/PPI radar scope (including mechanical radar window and 0.75s sweep bar), AN/ALR-94 RWR scope, and pre-baked tactical map.
- `ui/customMatchMenu.ts` & `customPresetStorage.ts`: Custom Match configuration, strategy card assignment, and JSON preset import/export.
- `ui/modManagerMenu.ts` / `pauseMenu.ts` / `aiOrderMenu.ts` / `scoreboard.ts` / `statusBars.ts` / `audio.ts`: Mod Manager, pause/settings menu, AI cycle ordering, War Thunder-style scoreboard, status bars, and Web Audio synthesized sound effects.

---

## 3. Main Loop & Data Flow

```text
requestAnimationFrame (src/main.ts)
  │
  ├─ 1. Read input (InputManager)
  │     └─ Player heading/pitch/throttle, weapon switch, Arrow-key mech radar slew, hotkeys
  │
  ├─ 2. Fixed-timestep physics accumulator (30 Hz default or 60 Hz)
  │     └─ SimulationWorld.step(dt)
  │          ├─ updateAI()               # Staggered dispatch of built-in / modded AI strategies
  │          ├─ stepAircraftFlight()     # Aerodynamics, G limits, damage, RTB, terrain crashes
  │          ├─ updateRadarsAndRWR()     # AESA / mechanical radar sweeps, RWR, auto chaff/flare
  │          ├─ updateSamTurrets()       # Airfield SAM detection and launches
  │          ├─ stepAllMissiles()        # PN guidance, multipath/notch/IRCCM, proximity damage
  │          └─ Emit callbacks (explosions, audio, killfeed, replay recording)
  │
  └─ 3. Interpolated render & UI update
        ├─ SceneManager + AircraftMesh + InstancedEffects + TrailSystem (WebGL)
        └─ HudOverlay + RadarDisplay + RwrDisplay + MapOverlay + StatusBars (2D/DOM)
```

---

## 4. Default Module Manifest (`default_modules/`)

All core game content is organized as default modules under `default_modules/`, loaded in `manifest.order` sequence and always enabled:

| # | Directory | Category | Core Responsibility |
| :--- | :--- | :--- | :--- |
| 01 | `01-map-tactical` | `map` | Default alpine river-valley tactical map, terrain height function, and pre-baked map |
| 02 | `02-arm1d-config` | `weapon` | ARM-1D medium-range missile and active radar seeker parameters |
| 03 | `03-default-aircraft-config` | `aircraft` | Fighter 1 (`FIGHTER_1`) aerodynamics and 150°×150° AESA radar config |
| 04 | `04-missile-model` | `model` | Missile 3D geometry, plume, and team color styling |
| 05 | `05-default-aircraft-model` | `model` | Fighter 1 low-poly twin-engine 3D model and Mach-diamond afterburner plumes |
| 06 | `06-sam-missile-config` | `sam` | Airfield SAM interceptor aerodynamics and guidance parameters |
| 07 | `07-sam-turret-model` | `model` | Airfield SAM launcher / turret 3D model |
| 08 | `08-sam-turret-config` | `sam` | Airfield SAM turret layout, radar dome, and magazine parameters |
| 09 | `09-ai-max` | `ai` | `MAX` flagship AI strategy and dorsal decal |
| 10 | `10-ai-gemini` | `ai` | `GEMINI_NEON` and Fighter 2-specialized `GEMINI_NEON_F2` AI strategies & decals |
| 11 | `11-ai-deepseek` | `ai` | `DS41F1214` (Apex) and `DS41F1214_V3` (legacy) AI strategies & decals |
| 12 | `12-i18n-zh-en` | `i18n` | Complete Simplified Chinese and English UI translation packs |
| 13 | `13-npc-names-default` | `names` | 64 default non-meme NPC callsigns |
| 14 | `14-irs1m-config` | `weapon` | IRS-1M TVC dogfight missile and gate-narrowing IRCCM seeker parameters |
| 15 | `15-game-wiki` | `wiki` | Built-in game wiki UI (reads live values from active modules) |
| 16 | `16-battle-replay` | `replay` | Battle recording, compact binary codec (v4 dynamic aircraft/strategy string table, compatible with v1–v3), history manager, and playback controls |
| 17 | `17-map-mountain-ridge` | `map` | Transverse alpine ridge map (with seed-randomized airfield offset/rotation) |
| 18 | `18-map-desert-oasis` | `map` | Desert oasis basin map (with seed-randomized airfield offset/rotation) |
| 19 | `19-fighter2-aircraft-config` | `aircraft` | Fighter 2 (`FIGHTER_2`) lightweight 7-missile config with 50°×10° / 0.75s mechanical radar |
| 20 | `20-fighter2-aircraft-model` | `model` | Fighter 2 low-poly single-engine short-wing 3D model |

---

## 5. Browser Persistence

The app stores the following independent keys in browser `localStorage`:

- `missile-rush-settings-v1`: Game options, control preferences, player aircraft/loadout, and AI takeover order.
- `missile-rush-mods-v1`: Disabled external module IDs and NPC callsign pack merge mode.
- `missile-rush-custom-match-v1` / preset keys: Custom Match configuration and saved preset list.
- IndexedDB (managed by Mod 16 `16-battle-replay`): Recorded binary battle replay files.
