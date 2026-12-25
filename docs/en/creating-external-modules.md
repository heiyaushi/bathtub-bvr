# Creating External Modules (`external_modules`)

[中文](../creating-external-modules.md) | English

Everything in this project—both built-in default modules (`default_modules/`) and community/user extensions (`external_modules/`)—is loaded through the exact same `GameModule` contract. You do not need to touch engine registration code; simply create a new directory under `external_modules/` to plug into the game.

---

## 1. Auto-Discovery & Loading Rules

At build and startup time, [`src/mods/registry.ts`](../../src/mods/registry.ts) scans both directories automatically via Vite:

```ts
const DEFAULT_MOD_FILES = import.meta.glob('../../default_modules/*/index.ts', { eager: true });
const EXTERNAL_MOD_FILES = import.meta.glob('../../external_modules/*/index.ts', { eager: true });
```

Key loading rules:

1. **Directory convention**: Every external module must live in `external_modules/<your-mod-dir>/` and provide an entry file `index.ts`.
2. **Export requirement**: `index.ts` must export an object conforming to `GameModule` via `export default mod` (or a named `export const mod`).
3. **Load order**: All `default_modules` load first in ascending `manifest.order`, followed by all enabled `external_modules` in ascending `manifest.order` (ties are broken by directory name).
4. **Enabling & disabling**:
   - `default_modules` are always enabled and cannot be disabled.
   - `external_modules` can be toggled in the main menu under **MODS**, persisted in `localStorage['missile-rush-mods-v1']`.
   - To ship an external module disabled by default (waiting for players to opt in), set `"defaultEnabled": false` in `manifest.json`.

---

## 2. Minimal Module Directory Structure

Recommended directory layout (for example, the standalone callsign pack module [`bbvr_more_npc_name`](https://github.com/heiyaushi/bbvr_more_npc_name)):

```text
external_modules/
└── ext02-my-mod/
    ├── manifest.json   # Module metadata (shown in the Mod Manager)
    ├── index.ts        # Required: exports a GameModule object
    └── ...             # Optional: JSON configs, model geometry, AI logic, etc.
```

### `manifest.json` Fields

See `ModManifest` in [`src/mods/types.ts`](../../src/mods/types.ts) for the full type definition:

```json
{
  "id": "ext.my-mod",
  "number": "Ext2",
  "name": {
    "zh": "Ext2 · 我的示例模组",
    "en": "Ext2 · My Example Mod"
  },
  "description": {
    "zh": "简要说明该模组修改或新增的内容。",
    "en": "Short description of what this mod adds or changes."
  },
  "version": "1.0.0",
  "author": "Your Name",
  "category": "mixed",
  "order": 102,
  "defaultEnabled": false
}
```

- `id`: **Globally unique string** (prefixing with `ext.` is recommended), used for enable-state persistence and map identification.
- `number`: Optional short label displayed in the mod list and wiki table (e.g., `"Ext2"`).
- `category`: Category tag; one of `map` | `weapon` | `aircraft` | `model` | `sam` | `ai` | `i18n` | `names` | `wiki` | `replay` | `mixed`.
- `order`: Sort weight. External modules should use `>= 100` so they apply after default modules.
- `defaultEnabled`: Whether the module starts enabled (defaults to `true`; `false` is recommended so players enable it explicitly).
- `supportsNpcNameMode` / `defaultNpcNameMode`: Callsign-pack modules only; lets players switch between **`coexist`** and **`override`** with Default Module 13.

---

## 3. `GameModule` Contribution Fields & Merge Rules

An external module may supply one or more contributions on `GameModule` (every field except `manifest` is optional):

| Field | Purpose | Resolution Rule vs. Default Modules |
| :--- | :--- | :--- |
| `arm1dConfig` | Tune ARM-1D missile specs and radar seeker | **Shallow merge** (specify only overridden fields) |
| `irs1mConfig` | Tune IRS-1M dogfight missile and IRCCM specs | **Shallow merge** |
| `aircraftConfig` | Tune default Fighter 1 (`FIGHTER_1`) and radar specs | **Merge** (`radar` sub-object is shallow-merged separately) |
| `aircraftVariant` / `aircraftVariants` | Add a new aircraft ID (or override an existing one) with full aero/radar config | **Dynamically registered or overridden** by `variant.id` (auto-discovered by main menu, Custom Match, and replay) |
| `aircraftModel` | Replace Fighter 1's 3D detail model | **Full replacement** |
| `aircraftModelVariant` / `aircraftModelVariants` | Register or replace the 3D model for a specific aircraft ID (including new ones) | **Dynamically bound** by `aircraftId` |
| `missileModel` | Replace missile 3D geometry, plume, and team colors | **Full replacement** |
| `samMissileConfig` | Tune airfield SAM interceptor missile specs | **Shallow merge** |
| `samTurretConfig` | Tune airfield SAM turret specs | **Shallow merge** |
| `samTurretModel` | Replace SAM turret 3D model | **Full replacement** |
| `map` | Add a selectable battlefield map | **Appended** to the map list (available in the Custom Match map dropdown) |
| `aiStrategies` | Add a new AI strategy ID or override an existing one (with `label`/`shortLabel`/`description` and custom dorsal decal) | **Dynamically registered or overridden** by `strat.id` (wired into Custom Match, random pool, AI cycle order, scoreboard, wiki, and replay) |
| `i18n` | Modify or add Chinese/English UI strings | **Deep merge** per locale key (`deepMergeRecord`) |
| `npcNames` | Expand or replace the NPC callsign pool | Follows `coexist` (merge & deduplicate) or `override` (full replacement) |
| `wiki` | Replace the in-game wiki implementation | **Full replacement** |
| `replay` | Replace the battle recording & replay implementation | **Full replacement** |

---

## 4. Common External Module Examples

### Example A: Balance Patch (Missile & Aircraft Parameters)

Only specify the fields you want to change in `arm1dConfig` / `aircraftConfig`; everything else is inherited from the default modules:

```ts
// external_modules/ext02-long-range-arm1d/index.ts
import type { GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  arm1dConfig: {
    thrust: 16500,
    burnTime: 9.5,
    pitbullRange: 18500,
  },
  aircraftConfig: {
    missileCapacity: 12,
    radar: {
      maxRange: 95000,
    },
  },
};

export default mod;
```

### Example B: NPC Callsign Pack

Supports `coexist` (merge with Default Module 13) or `override` (replace default callsigns), plus optional `guaranteedCallsigns`:

```ts
// external_modules/ext03-custom-callsigns/index.ts
import type { GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

const mod: GameModule = {
  manifest: manifest as ModManifest,
  npcNames: {
    callsigns: ['Viper', 'Phoenix', 'Falcon', 'Mirage'],
    guaranteedCallsigns: ['Viper'],
    defaultMode: 'coexist',
  },
};

export default mod;
```

> To support `*guaranteed` callsign syntax, strip the leading `*` when loading `callsigns.json` and add the display name to both `callsigns` and `guaranteedCallsigns` (as done in the standalone [`bbvr_more_npc_name`](https://github.com/heiyaushi/bbvr_more_npc_name) external module).

### Example C: Custom Battlefield Map

Exporting `map` automatically adds the map to **Custom Match → Battlefield Map**:

```ts
// external_modules/ext04-archipelago-map/index.ts
import * as THREE from 'three';
import type { GameModule, MapConfig, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

const MAP_CONFIG: MapConfig = {
  mapHalfSize: 95000,
  spawnZOffset: 34000,
  spawnXSpread: 11000,
  spawnAltBase: 6600,
  spawnAltJitter: 650,
  spawnMachBase: 1.8,
  spawnMachJitter: 0.1,
  airfieldZOffset: 58000,
  forwardAirfieldZOffset: 29000,
  runwayLength: 2600,
  runwayWidth: 110,
  visualSpotRange: 8500,
};

function getTerrainHeight(x: number, z: number): number {
  // Keep runway areas flat at 0m to avoid takeoff/rollout glitches
  if (Math.abs(x) < 4200 && (Math.abs(Math.abs(z) - 58000) < 4200 || Math.abs(Math.abs(z) - 29000) < 4200)) {
    return 0;
  }
  const h = Math.sin(x * 0.00012) * Math.cos(z * 0.00012) * 450;
  return Math.max(0, h);
}

function buildScene(scene: THREE.Scene) {
  // Build sky dome, terrain mesh, runways, etc. as Three.js objects and add them to scene
  // See default_modules/01-map-tactical/ or default_modules/18-map-desert-oasis/ for full examples
  const root = new THREE.Group();
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(180000, 24, 16),
    new THREE.MeshBasicMaterial({ color: '#bae6fd', side: THREE.BackSide })
  );
  root.add(skyDome);
  scene.add(root);
  return { skyDome, root };
}

function bakeTacticalMap(resolution = 960): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = resolution;
  canvas.height = resolution;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, resolution, resolution);
  }
  return canvas;
}

const mod: GameModule = {
  manifest: manifest as ModManifest,
  map: {
    config: MAP_CONFIG,
    getTerrainHeight,
    buildScene,
    bakeTacticalMap,
  },
};

export default mod;
```

> To randomly offset and rotate the 4 airfields based on the map seed, also implement `configureLayout(seed)` and `getAirfieldLayout(seed)`. See [`default_modules/17-map-mountain-ridge/index.ts`](../../default_modules/17-map-mountain-ridge/index.ts).

### Example D: New Aircraft & Custom 3D Model (Zero Core Edits)

External modules can register brand-new aircraft IDs (e.g., `'FIGHTER_3'`) without touching `src/` or `index.html`. Once enabled, the main menu, Custom Match player selector, AI strategy cards, and replay system (v4 dynamic string table) recognize the airframe automatically. Disabling the module falls back cleanly to `FIGHTER_1`.

```ts
// external_modules/ext05-heavy-interceptor/index.ts
import type { AircraftConfig, GameModule, ModManifest } from '../../src/mods/types';
import { getAircraftConfigById } from '../../src/mods/registry';
import manifest from './manifest.json';

// Derive a 12-missile heavy interceptor from Fighter 1 specs
const baseCfg = getAircraftConfigById('FIGHTER_1');
const heavyCfg: AircraftConfig = {
  ...baseCfg,
  massEmpty: 25800,
  maxThrustSL: 295000,
  missileCapacity: 12,
  turnRateMult: 0.78,
  radar: {
    ...baseCfg.radar,
    maxRange: 105000,
    coldRange: 72000,
  },
};

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aircraftVariant: {
    id: 'FIGHTER_3',
    name: { zh: '战机三 · 重型截击机', en: 'Fighter 3 · Heavy Interceptor' },
    config: heavyCfg,
  },
  // Optional: bind a custom 3D model to the same ID; otherwise the default model is reused
  // aircraftModelVariant: { id: 'ext.heavy-model', aircraftId: 'FIGHTER_3', model: myModel },
};

export default mod;
```

> To register multiple aircraft or models at once, use the plural fields `aircraftVariants` / `aircraftModelVariants`. `createDetailModel` only builds the close-range detail mesh, afterburner plumes, and decal mount; distant LOD rendering is handled by [`src/render/aircraftMesh.ts`](../../src/render/aircraftMesh.ts).

### Example E: New AI Strategy (Custom Labels, Default Aircraft & Decal)

External modules can register brand-new AI strategy IDs (e.g., `'EXT_ACE_INTERCEPTOR'`) with inline Chinese/English text via `label`, `shortLabel`, `badgeText`, and `description`, without modifying core code or the default `i18n` pack:

```ts
// external_modules/ext06-ace-ai/index.ts
import type { AiStepContext, GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

function stepAceAI(ctx: AiStepContext): void {
  const { ac, helpers } = ctx;
  const cfg = helpers.getAircraftConfig(ac.aircraftType);
  // Implement your BVR flight, mechanical/AESA radar, and firing logic (see default_modules/10-ai-gemini/)
  ac.throttle = 1.0;
  void cfg;
}

const mod: GameModule = {
  manifest: manifest as ModManifest,
  aiStrategies: [
    {
      id: 'EXT_ACE_INTERCEPTOR',
      order: 100,
      inRandomPool: true,
      scansMissiles: true,
      initialVolley: 2,
      supportsMixedLoadout: true,
      defaultAircraft: 'FIGHTER_2',
      logoBrand: 'EXT_ACE',
      badgeClass: 'sb-ai-neon',
      label: { zh: '王牌截击手 (Ace)', en: 'Ace Interceptor' },
      shortLabel: { zh: '王牌截击', en: 'Ace' },
      badgeText: { zh: '社区扩展 AI', en: 'Community AI' },
      description: {
        zh: '完全自包含的外部 AI 策略示例。',
        en: 'Fully self-contained external AI strategy example.',
      },
      // createLogoTexture: () => myCanvasTexture(), // Optional custom dorsal decal
      step: stepAceAI,
    },
  ],
};

export default mod;
```

---

## 5. Debugging, Testing & Notes

1. **Strict self-containment**: When authoring an external module, **only add or edit files inside `external_modules/<your-mod-dir>/`**. Avoid modifying `src/`, `default_modules/`, or other module directories so modules remain plug-and-play, removable, and upgrade-safe.
2. **Hot reload & verification**:
   - In dev mode, save `external_modules/<dir>/index.ts` and reload the page to see your module in **MODS** on the main menu. Toggling modules refreshes the aircraft dropdown, Custom Match cards, AI takeover order menu, and wiki live.
   - Before committing or publishing, run:
     ```bash
     npm run build   # Verify TypeScript types and production bundle
     npm test        # Verify core simulation and existing module tests pass
     ```
3. **Resetting module state**: If cached browser state becomes stale during debugging, click the reset button at the bottom of the in-game **MODS** menu to restore defaults, or clear `localStorage['missile-rush-mods-v1']`.
