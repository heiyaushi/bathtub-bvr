# 创建外部模组 (`external_modules`) 开发指南

中文 | [English](en/creating-external-modules.md)

项目中的所有内容——无论是内置默认模组（`default_modules/`）还是外部扩展模组（`external_modules/`）——都通过完全一致的 `GameModule` 协议加载。你无需改动引擎注册代码，只需在 `external_modules/` 下新建一个目录即可接入游戏。

---

## 1. 自动发现与加载规则

[`src/mods/registry.ts`](../src/mods/registry.ts) 在构建与启动时通过 Vite 自动扫描：

```ts
const DEFAULT_MOD_FILES = import.meta.glob('../../default_modules/*/index.ts', { eager: true });
const EXTERNAL_MOD_FILES = import.meta.glob('../../external_modules/*/index.ts', { eager: true });
```

加载规则要点：

1. **目录约定**：每个外部模组必须放在 `external_modules/<你的模组目录>/` 下，并提供入口文件 `index.ts`。
2. **导出要求**：`index.ts` 需通过 `export default mod`（或命名导出 `export const mod`）导出一个符合 `GameModule` 接口的对象。
3. **加载顺序**：先按 `manifest.order` 升序加载全部 `default_modules`，再按 `manifest.order` 升序加载全部已启用的 `external_modules`（`order` 相同时按目录名排序）。
4. **启用与禁用**：
   - `default_modules` 强制启用，不可禁用。
   - `external_modules` 可在主菜单「模组列表 (MODS)」中自由开关，状态保存在浏览器 `localStorage['missile-rush-mods-v1']`。
   - 若希望外部模组默认不开启（等待玩家手动勾选），请在 `manifest.json` 中设置 `"defaultEnabled": false`。

---

## 2. 最小模组目录结构

建议目录结构如下（例如独立的扩展呼号包模组 [`bbvr_more_npc_name`](https://github.com/heiyaushi/bbvr_more_npc_name)）：

```text
external_modules/
└── ext02-my-mod/
    ├── manifest.json   # 模组元信息（展示在模组管理器中）
    ├── index.ts        # 必须：导出 GameModule 对象
    └── ...             # 可选：JSON 配置、模型代码、AI 逻辑等
```

### `manifest.json` 字段说明

完整类型见 [`src/mods/types.ts`](../src/mods/types.ts) 中的 `ModManifest`：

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

- `id`：**全局唯一字符串**（建议以 `ext.` 开头），用于启用状态持久化与地图标识。
- `number`：可选短编号，显示在模组列表和百科表格中（如 `"Ext2"`）。
- `category`：分类标签，可选值：`map` | `weapon` | `aircraft` | `model` | `sam` | `ai` | `i18n` | `names` | `wiki` | `replay` | `mixed`。
- `order`：排序权重，外部模组建议使用 `>= 100` 的数字，确保在默认模组之后应用。
- `defaultEnabled`：默认是否启用（缺省为 `true`，建议改为 `false` 由玩家在模组列表中开启）。
- `supportsNpcNameMode` / `defaultNpcNameMode`：仅用于呼号包模组，开启后玩家可在模组列表中切换与 13 号默认呼号包「共存 (`coexist`)」或「覆盖 (`override`)」。

---

## 3. `GameModule` 可扩展贡献项与合并规则

一个外部模组可以在 `GameModule` 中同时提供一项或多项贡献（全部字段均为可选，除 `manifest` 外）：

| 字段 | 作用 | 与默认模组的生效规则 |
| :--- | :--- | :--- |
| `arm1dConfig` | 修改主动-1D 导弹数值与雷达导引头 | **浅合并**（只写需要改的字段即可） |
| `irs1mConfig` | 修改红外-1M 格斗弹与 IRCCM 参数 | **浅合并** |
| `aircraftConfig` | 修改默认战机一（`FIGHTER_1`）及雷达数值 | **合并**（`radar` 子对象单独浅合并） |
| `aircraftVariant` / `aircraftVariants` | 新增全新战机 ID（或覆写已有战机）的完整气动/雷达配置 | 按 `variant.id` **动态注册或覆写**（主界面、自定义对战与回放自动识别） |
| `aircraftModel` | 替换战机一 3D 细节模型 | **整体替换** |
| `aircraftModelVariant` / `aircraftModelVariants` | 为指定战机 ID（含新增战机）注册或替换 3D 模型 | 按 `aircraftId` **动态绑定** |
| `missileModel` | 替换导弹 3D 几何、尾焰与配色 | **整体替换** |
| `samMissileConfig` | 修改机场防空导弹参数 | **浅合并** |
| `samTurretConfig` | 修改机场防空炮塔参数 | **浅合并** |
| `samTurretModel` | 替换防空炮塔 3D 模型 | **整体替换** |
| `map` | 新增一张可选战场地图 | **追加注册**到地图列表（在自定义对战地图下拉框可选） |
| `aiStrategies` | 新增全新 AI 策略 ID 或覆写已有策略（含 `label`/`shortLabel`/`description` 与自定义机背徽标） | 按 `strat.id` **动态注册或覆写**（自动接入自定义对战、随机池、AI 接管排序、记分板、百科与回放） |
| `i18n` | 修改或补充中文/英文界面文案 | 按语言键 **深度合并**（`deepMergeRecord`） |
| `npcNames` | 扩充或替换 NPC 呼号池 | 遵循 `coexist`（合并去重）或 `override`（完全替换） |
| `wiki` | 替换游戏百科页面实现 | **整体替换** |
| `replay` | 替换战斗录制与回放实现 | **整体替换** |

---

## 4. 常见外部模组开发示例

### 示例 A：数值平衡补丁（修改导弹与战机参数）

只需在 `arm1dConfig` / `aircraftConfig` 中写出要改动的字段，其余字段自动继承默认模组：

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

### 示例 B：NPC 呼号包模组

支持 `coexist`（与默认 13 号呼号包合并）或 `override`（替换默认呼号包），并可自行支持 `guaranteedCallsigns`（必出呼号）：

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

> 若需要支持 `*必出呼号` 语法，可在加载 `callsigns.json` 时自行解析首字符为 `*` 的条目，将去掉 `*` 后的名称同时加入 `callsigns` 与 `guaranteedCallsigns`（参见独立外部模组 [`bbvr_more_npc_name`](https://github.com/heiyaushi/bbvr_more_npc_name)）。

### 示例 C：新增自定义地图模组

导出 `map` 后，地图会自动出现在「自定义对战 → 战场地图」下拉列表中：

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
  // 跑道区域务必平整为 0m，避免起降/滑跑异常
  if (Math.abs(x) < 4200 && (Math.abs(Math.abs(z) - 58000) < 4200 || Math.abs(Math.abs(z) - 29000) < 4200)) {
    return 0;
  }
  const h = Math.sin(x * 0.00012) * Math.cos(z * 0.00012) * 450;
  return Math.max(0, h);
}

function buildScene(scene: THREE.Scene) {
  // 构建天空穹顶、地形网格、机场跑道等 Three.js 对象并加入 scene
  // 完整实现可参考 default_modules/01-map-tactical/ 或 default_modules/18-map-desert-oasis/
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

> 如需让 4 座机场随地图种子动态偏移与旋转，可同时实现 `configureLayout(seed)` 与 `getAirfieldLayout(seed)`，详见 [`default_modules/17-map-mountain-ridge/index.ts`](../default_modules/17-map-mountain-ridge/index.ts)。

### 示例 D：新增全新战机与专属 3D 模型（零改动核心文件）

外部模组可以直接注册全新的战机 ID（如 `'FIGHTER_3'`），无需改动 `src/` 或 `index.html`：启用后主界面、自定义对战玩家栏、自定义 AI 策略卡片与回放系统（v4 动态字符串表）都会自动识别该机型；禁用模组时会自动回退到 `FIGHTER_1`。

```ts
// external_modules/ext05-heavy-interceptor/index.ts
import type { AircraftConfig, GameModule, ModManifest } from '../../src/mods/types';
import { getAircraftConfigById } from '../../src/mods/registry';
import manifest from './manifest.json';

// 基于战机一参数派生一架 12 弹重型截击机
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
  // 可选：如提供专属 3D 模型则绑定至同 ID，否则自动复用默认战机模型
  // aircraftModelVariant: { id: 'ext.heavy-model', aircraftId: 'FIGHTER_3', model: myModel },
};

export default mod;
```

> 若需要一次注册多架战机或多个模型，可使用复数字段 `aircraftVariants` / `aircraftModelVariants`。`createDetailModel` 只负责近景细节网格、加力尾焰与背标挂点，远距 LOD 由引擎 [`src/render/aircraftMesh.ts`](../src/render/aircraftMesh.ts) 统一管理。

### 示例 E：新增全新 AI 策略（含自定义名称、默认机型与徽标）

外部模组可以直接注册全新的 AI 策略 ID（如 `'EXT_ACE_INTERCEPTOR'`），通过 `label` / `shortLabel` / `badgeText` / `description` 自带中英文展示文本，无需修改核心或 `i18n` 默认包：

```ts
// external_modules/ext06-ace-ai/index.ts
import type { AiStepContext, GameModule, ModManifest } from '../../src/mods/types';
import manifest from './manifest.json';

function stepAceAI(ctx: AiStepContext): void {
  const { ac, helpers } = ctx;
  const cfg = helpers.getAircraftConfig(ac.aircraftType);
  // 编写你的 BVR 飞行、机械/AESA 雷达与发射控制逻辑（参考 default_modules/10-ai-gemini/）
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
      // createLogoTexture: () => myCanvasTexture(), // 可选自定义机背徽标
      step: stepAceAI,
    },
  ],
};

export default mod;
```

---

## 5. 调试、测试与注意事项

1. **严格自包含原则**：编写外部模组时，**只增改 `external_modules/<你的模组目录>/` 内部的文件**，不要修改 `src/`、`default_modules/` 或其他模组目录下的任何文件，确保模组可即插即用、随时卸载且无痛升级。
2. **热更新与验证**：
   - 开发模式下保存 `external_modules/<dir>/index.ts` 后，刷新页面即可在主菜单「模组列表 (MODS)」中看到新模组；开启/关闭模组时，主界面战机下拉框、自定义对战卡片、AI 接管排序菜单和百科均会实时刷新。
   - 提交或发布前请运行：
     ```bash
     npm run build   # 验证 TypeScript 类型与打包无误
     npm test        # 验证核心仿真与现有模组测试全部通过
     ```
3. **重置模组状态**：若调试过程中浏览器缓存了旧状态，可在游戏内「模组列表」底部点击 **恢复默认模组状态**，或清除 `localStorage['missile-rush-mods-v1']`。
