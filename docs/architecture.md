# 项目架构说明

中文 | [English](en/architecture.md)

本项目采用 **仿真逻辑与渲染/UI 解耦** + **统一模组协议（`default_modules` / `external_modules`）** 的分层架构，使用 TypeScript、Three.js、Vite 与 Vitest 构建。

---

## 1. 顶层目录结构

```text
missile-rush/
├── index.html                 # 应用壳与所有 HUD / 菜单 DOM 结构
├── public/                    # 静态资源（logo.svg 等）
├── src/                       # 引擎核心代码
│   ├── main.ts                # 应用入口、主循环（RAF + 固定步长累加器）、UI 与输入桥接
│   ├── style.css              # 全局 HUD、菜单与弹窗样式
│   ├── core/                  # 共享类型、数学工具、常量、呼号池与设置持久化
│   ├── mods/                  # 统一模组类型协议与 ModRegistry 加载/合并中心
│   ├── sim/                   # 纯 TypeScript 物理与战术仿真（无 DOM / Three.js 依赖）
│   ├── render/                # Three.js 场景、战机网格、尾迹、粒子/特效与相机控制
│   ├── input/                 # 键盘/鼠标/指针锁定输入管理
│   ├── ui/                    # 2D Canvas 仪表（HUD/雷达/RWR/地图）、菜单、记分板与音效
│   └── i18n/                  # 双语翻译运行期查找与 DOM 同步
├── default_modules/           # 20 个核心默认模组（自动加载，不可禁用）
├── external_modules/          # 社区/用户外部扩展模组（自动加载，可在模组列表中开关）
├── tests/                     # Vitest 单元测试与性能基准测试
└── docs/                      # 架构与模组开发文档
```

---

## 2. 核心分层与职责

### 2.1 `src/core/` — 基础数据层
- `types.ts`：定义全部运行时数据结构（`Aircraft`、`Missile`、`RadarTrack`、`RwrContact`、`SamTurret`、`Airfield`、`CustomMatchConfig`、`GameSettings` 等）。
- `constants.ts`：仿真固定步长基准常量、计分常量、基础默认参数引用。
- `math.ts`：3D 向量工具、角度归一化 `wrapAngle`、地形高度查询代理 `getTerrainHeight`。
- `names.ts`：呼号池管理与必出呼号抽签逻辑。
- `settingsStorage.ts`：玩家设置（画质、帧率、操控模式、玩家战机/挂载、AI 接管排序等）的清洗与 `localStorage` 持久化。

### 2.2 `src/mods/` — 统一模组注册中心
- `types.ts`：定义 `GameModule`、`ModManifest` 及全部 16 类可扩展贡献接口。
- `registry.ts`：
  - 通过 Vite 的 `import.meta.glob` **以完全相同的协议** 扫描 `default_modules/*/index.ts` 与 `external_modules/*/index.ts`。
  - 维护启用状态、NPC 呼号合并模式（`coexist` / `override`）、当前激活地图，并在变更时重建 `ResolvedModState` 通知监听者。
  - 对外暴露运行时只读 getter（如 `getActiveMapModule()`、`getAircraftConfigById(type)`、`getAircraftModelById(type)`、`getActiveArm1dConfig()`、`getActiveAiStrategies()` 等）。

### 2.3 `src/sim/` — 纯逻辑仿真引擎
`src/sim/` 不依赖浏览器 DOM 或 WebGL，因此可以在 Vitest 中以远超实时的速度直接运行整局 16v16 / 32v32 仿真测试。

- `world.ts` (`SimulationWorld`)：战局总状态容器。负责开局编队生成、自定义对战槽位分配、武器发射、对象池管理（导弹 / 箔条热诱 / 爆炸）以及每帧 `step(dt)` 调度。
- `atmosphere.ts`：ISA 简化大气模型（密度 $\rho(h)$、音速 $a(h)$、TAS/IAS/Mach 换算）。
- `flightPhysics.ts`：战机气动与飞行控制（跨音速阻力曲线、诱导阻力、基于升力与结构上限的 G 限转向、失速下坠、机身/引擎双模块损伤惩罚、RTB 四阶段返航着陆整备）。
- `radar.ts`：空空雷达 TWS 与 RWR 系统。同时支持：
  - **AESA 电子扫描雷达**（战机一，`150°×150°` 连续更新）；
  - **机械扫描雷达**（战机二，`50°×10°` 瞬时视场、`0.75s` 离散刷新、有限转台角度与手动/AI 调向）。
  - 负责脉冲多普勒三九线零陷（区分俯视/仰视门限与箔条增益）、跑道 GMTI、MAW 近距红外告警与自动抛洒箔条/热诱。
- `missilePhysics.ts`：三类导弹（`ARM1D` 主动中距弹、`IRS1M` 全向 TVC IRCCM 格斗弹、`SAM` 机场防空弹）的推进、阻力、比例导引（PN）、高抛弹道（Loft）、数据链外推、低空多径效应、缩门限 IRCCM 抗诱饵与扫掠线段近炸判定。
- `samSystem.ts`：后方主机场 360° 防空雷达与纯数据链 SAM 炮塔控制（优先拦截敌方来袭导弹）。
- `damage.ts`：近炸破片衰减计算、双模块扣血、击杀/助攻/重创/反导/规避计分与击杀流。
- `ai.ts`：内置基础战术策略（`BVR_SNIPER`、`MISSILE_INTERCEPTOR`、`DEFENSIVE_NOTCHER`、`DECK_HUGGER`、`FLANKER`、`RTB_OPPORTUNIST`、`TARGET_DRONE`）以及模组 AI 策略分发入口（所有 AI 按 4 片错峰更新，单机约 `7.5 Hz`）。

### 2.4 `src/render/` — 3D 渲染层
- `sceneManager.ts`：Three.js 渲染器、对数深度缓冲（适配 190 km 大战场）、光照与当前地图场景挂载。
- `aircraftMesh.ts`：按机型（`FIGHTER_1` / `FIGHTER_2`）分别构建并缓存战机网格、机背编号与 AI 策略涂装徽标、加力尾焰与远距 LOD 标记。
- `instancedEffects.ts`：使用 `InstancedMesh` 批量渲染数百枚导弹、防空炮塔、箔条/热诱云与爆炸球，保障 32v32 帧率。
- `trailSystem.ts`：战机翼尖/尾迹与导弹烟雾带（带节能模式开关）。
- `cameraController.ts`：第三人称自由观察、惯性跟随与阵亡/观战切换平滑相机。

### 2.5 `src/input/` & `src/ui/` — 交互、仪表与音效层
- `input/inputManager.ts`：键鼠状态、指针锁定、长按进度（`J` 返航、`I` AI 接管、`SPACE` 接管友机）、方向键机械雷达调向。
- `ui/hudOverlay.ts`：2D 全屏战术 HUD（准星、雷达扫描框投影、敌友框、红外导引头圆环、告警与引导指示）。
- `ui/radarDisplay.ts` / `ui/rwrDisplay.ts` / `ui/mapOverlay.ts`：B-Scope/PPI 雷达屏（含机械雷达窗口与 0.75s 扫描条）、AN/ALR-94 RWR 告警盘、预烘焙战术地图。
- `ui/customMatchMenu.ts` & `customPresetStorage.ts`：自定义对战配置、策略卡片分配与 JSON 预设导入导出。
- `ui/modManagerMenu.ts` / `pauseMenu.ts` / `aiOrderMenu.ts` / `scoreboard.ts` / `statusBars.ts` / `audio.ts`：模组管理器、暂停设置、AI 循环排序、战雷风格记分板、状态条与 Web Audio 合成音效。

---

## 3. 主循环与数据流

```text
requestAnimationFrame (src/main.ts)
  │
  ├─ 1. 读取输入 (InputManager)
  │     └─ 玩家航向/俯仰/油门、武器切换、方向键机械雷达调向、快捷键
  │
  ├─ 2. 固定步长物理累加循环 (默认 30 Hz 或 60 Hz)
  │     └─ SimulationWorld.step(dt)
  │          ├─ updateAI()               # 错峰调用内置/模组 AI 策略
  │          ├─ stepAircraftFlight()     # 气动、G 限、损伤、RTB、撞地判定
  │          ├─ updateRadarsAndRWR()     # AESA / 机械雷达扫描、RWR、自动箔条热诱
  │          ├─ updateSamTurrets()       # 机场 SAM 扫描与发射
  │          ├─ stepAllMissiles()        # PN 制导、多径/零陷/IRCCM、近炸伤害
  │          └─ 通知回调（爆炸、音效、击杀流、回放录制）
  │
  └─ 3. 插值渲染与 UI 刷新
        ├─ SceneManager + AircraftMesh + InstancedEffects + TrailSystem (WebGL)
        └─ HudOverlay + RadarDisplay + RwrDisplay + MapOverlay + StatusBars (2D/DOM)
```

---

## 4. 默认模组清单 (`default_modules/`)

所有游戏核心内容均作为默认模组组织在 `default_modules/` 下，按 `manifest.order` 顺序加载且不可禁用：

| 编号 | 目录 | 类别 | 核心职责 |
| :--- | :--- | :--- | :--- |
| 01 | `01-map-tactical` | `map` | 默认阿尔卑斯河谷战术地图、地形高度函数与预烘焙战术图 |
| 02 | `02-arm1d-config` | `weapon` | 主动-1D（ARM-1D）中距弹与主动雷达导引头参数 |
| 03 | `03-default-aircraft-config` | `aircraft` | 战机一（`FIGHTER_1`）气动参数与 150°×150° AESA 雷达配置 |
| 04 | `04-missile-model` | `model` | 导弹 3D 模型、尾焰与阵营配色 |
| 05 | `05-default-aircraft-model` | `model` | 战机一 3D 低多边形双发战机模型与马赫环加力尾焰 |
| 06 | `06-sam-missile-config` | `sam` | 机场 SAM 防空导弹气动与制导参数 |
| 07 | `07-sam-turret-model` | `model` | 机场 SAM 发射车/炮塔 3D 模型 |
| 08 | `08-sam-turret-config` | `sam` | 机场 SAM 炮塔布局、雷达罩与备弹参数 |
| 09 | `09-ai-max` | `ai` | `MAX` 旗舰 AI 策略及机背徽标 |
| 10 | `10-ai-gemini` | `ai` | `GEMINI_NEON` 与战机二特化 `GEMINI_NEON_F2` AI 策略及徽标 |
| 11 | `11-ai-deepseek` | `ai` | `DS41F1214`（Apex）与 `DS41F1214_V3`（旧版）AI 策略及徽标 |
| 12 | `12-i18n-zh-en` | `i18n` | 简体中文与英文完整界面翻译包 |
| 13 | `13-npc-names-default` | `names` | 64 个默认非玩梗 NPC 呼号池 |
| 14 | `14-irs1m-config` | `weapon` | 红外-1M（IRS-1M）TVC 格斗弹与缩门限 IRCCM 导引头参数 |
| 15 | `15-game-wiki` | `wiki` | 内置游戏百科界面（实时读取当前生效模组数值） |
| 16 | `16-battle-replay` | `replay` | 战斗录制、紧凑二进制编解码（v4 动态机型/策略字符串表，兼容 v1–v3）、历史管理与回放控制 |
| 17 | `17-map-mountain-ridge` | `map` | 横贯高山山脊地图（含按种子随机偏移/旋转的机场布局） |
| 18 | `18-map-desert-oasis` | `map` | 沙漠绿洲湖盆地图（含随机偏移/旋转机场布局） |
| 19 | `19-fighter2-aircraft-config` | `aircraft` | 战机二（`FIGHTER_2`）8 弹轻型高速配置与 50°×10° / 0.75s 机械扫描雷达 |
| 20 | `20-fighter2-aircraft-model` | `model` | 战机二专属 Low-Poly 单发短翼战机 3D 模型 |

---

## 5. 浏览器本地持久化

应用在浏览器 `localStorage` 中保存以下独立键值：

- `missile-rush-settings-v1`：游戏选项、操控偏好、玩家战机/挂载与 AI 接管顺序。
- `missile-rush-mods-v1`：已禁用的外部模组 ID 与 NPC 呼号包合并模式。
- `missile-rush-custom-match-v1` / 预设键：自定义对战配置与保存的预设列表。
- IndexedDB（由 Mod 16 `16-battle-replay` 管理）：录制的战斗回放二进制文件。
