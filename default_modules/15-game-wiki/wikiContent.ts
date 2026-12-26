import type { AIStrategy, Language } from '../../src/core/types';
import { getLanguage, getStrategyLabel, t } from '../../src/i18n';
import { modRegistry } from '../../src/mods/registry';

// Static engine constants mirrored here to avoid circular top-level import with
// src/core/constants.ts while registry.ts eagerly loads default_modules/*.
const SIM_HZ = 30;
const RTB_HOLD_DURATION = 1.5;
const RTB_CANCEL_HOLD_DURATION = 0.5;
const AI_CANCEL_HOLD_DURATION = 0.5;
const DEATH_CAM_DURATION = 4.0;
const TAKEOVER_HOLD_DURATION = 0.9;
const SCORE_KILL = 500;
const SCORE_ASSIST = 220;
const SCORE_SEVERE_HIT = 120;
const SCORE_EVADE_MISSILE = 65;
const SCORE_RTB_REARM = 150;
const SCORE_SAM_INTERCEPT = 80;
const SCORE_MISSILE_INTERCEPT = 180;

export interface WikiKpi {
  label: string;
  value: string;
  sub?: string;
}

export interface WikiFlowStep {
  title: string;
  detail: string;
}

export interface WikiLinkChip {
  label: string;
  targetSectionId: string;
}

export type WikiBlock =
  | { type: 'p'; html: string }
  | { type: 'h3'; text: string }
  | { type: 'kpis'; items: WikiKpi[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'callout'; tone: 'info' | 'tip' | 'warn'; html: string }
  | { type: 'formula'; label: string; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'flow'; steps: WikiFlowStep[] }
  | { type: 'chips'; items: WikiLinkChip[] }
  | { type: 'ai-profiles' }
  | { type: 'mods-table' };

export interface WikiSection {
  id: string;
  num: string;
  title: string;
  lead: string;
  blocks: WikiBlock[];
}

export interface WikiUiStrings {
  badge: string;
  title: string;
  subtitle: string;
  searchPlaceholder: string;
  clearSearch: string;
  closeBtn: string;
  navHeader: string;
  sidebarFoot: string;
  noResults: string;
}

export interface WikiAiCardData {
  id: AIStrategy;
  styleClass: string;
  title: string;
  badge: string;
  descHtml: string;
  inRandomPool: boolean;
  scansMissiles: boolean;
  supportsMixedLoadout: boolean;
  initialVolley: number;
}

export function getWikiUiStrings(lang: Language): WikiUiStrings {
  const isZh = lang === 'zh';
  const totalMods = modRegistry.getAllMods().length;
  const activeMods = modRegistry.getActiveMods().length;
  return isZh
    ? {
        badge: 'MOD 15 · WIKI',
        title: '澡盆空战模拟器 游戏百科',
        subtitle: `实时同步当前启用模组参数（${activeMods}/${totalMods} 模组生效）· 30 Hz 物理引擎`,
        searchPlaceholder: '搜索机制、武器、按键、数值…',
        clearSearch: '清空搜索',
        closeBtn: '关闭 (ESC)',
        navHeader: '百科目录',
        sidebarFoot: '提示：按 ESC 关闭百科。本页武器、雷达、防空、气动及模组列表均直接读取当前已启用模组配置。',
        noResults: '未找到匹配的百科条目，请尝试其他关键词。',
      }
    : {
        badge: 'MOD 15 · WIKI',
        title: 'Bathtub BVR Simulator Game Wiki',
        subtitle: `Live-synced with active mods (${activeMods}/${totalMods} active) · 30 Hz physics`,
        searchPlaceholder: 'Search mechanics, weapons, keys, stats…',
        clearSearch: 'Clear search',
        closeBtn: 'Close (ESC)',
        navHeader: 'Contents',
        sidebarFoot: 'Tip: Press ESC to close. Weapon, radar, SAM, airframe, and mod tables reflect the live active mod configuration.',
        noResults: 'No matching wiki entries found. Try a different keyword.',
      };
}

function fmtKm(meters: number, digits = 0): string {
  const v = meters / 1000;
  return digits > 0 ? `${v.toFixed(digits)} km` : `${Math.round(v)} km`;
}

function fmtPct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

export function buildWikiSections(lang: Language): WikiSection[] {
  const isZh = lang === 'zh';
  const resolved = modRegistry.getResolved();
  const map = resolved.map.config;
  const arm = resolved.arm1d;
  const irs = resolved.irs1m;
  const jet = resolved.aircraft;
  const rdr = jet.radar;
  const sam = resolved.samMissile;
  const turret = resolved.samTurret;

  const arenaKm = Math.round((map.mapHalfSize * 2) / 1000);
  const sepKm = Math.round((map.spawnZOffset * 2) / 1000);
  const widthKm = Math.round((map.spawnXSpread * 2) / 1000);
  const irs1mRearWepKm = ((irs.lockRangeRear * irs.wepRangeMult) / 1000).toFixed(1);
  const irs1mFrontWepKm = ((irs.lockRangeFront * irs.wepRangeMult) / 1000).toFixed(1);
  const irs1mRearIdleKm = ((irs.lockRangeRear * irs.idleHeatMult) / 1000).toFixed(1);
  const irs1mIrccmHeadOnDeg = (irs.irccmFovDeg * 1.85).toFixed(2);
  const mixedAimCount = Math.max(0, jet.missileCapacity - 2);
  const callsignCount = resolved.npcCallsigns.length;
  const allAiCards = getWikiAiCards();
  const activeStratCount = allAiCards.length;
  const randomStratCount = allAiCards.filter((s) => s.inRandomPool).length;

  return [
    // -----------------------------------------------------------------------
    // 01. Overview & Game Modes
    // -----------------------------------------------------------------------
    {
      id: 'overview',
      num: '01',
      title: isZh ? '游戏概述与对战模式' : 'Overview & Game Modes',
      lead: isZh
        ? '澡盆空战模拟器 是一款面向顶级超视距（BVR）Fox-3 主动弹空战的 3D 实时模拟游戏，核心博弈围绕「AESA 数据链持续导引」「三九线多普勒零陷」「低空多径与红外格斗」以及「能量管理与返航整备」展开。'
        : 'Bathtub BVR Simulator is a 3D real-time top-tier BVR Fox-3 air combat simulator centered on AESA datalink guidance, 3-9 Doppler notching, low-altitude multipath, IRCCM dogfighting, energy management, and RTB rearming.',
      blocks: [
        {
          type: 'kpis',
          items: [
            {
              label: isZh ? '模拟频率' : 'Sim Tick Rate',
              value: `${SIM_HZ} Hz`,
              sub: isZh ? '固定步长物理引擎' : 'Fixed-timestep physics',
            },
            {
              label: isZh ? '标准规模' : 'Standard Sizes',
              value: '16v16 / 32v32',
              sub: isZh ? '最高 64 机同场' : 'Up to 64 jets simultaneously',
            },
            {
              label: isZh ? '战场尺寸' : 'Arena Size',
              value: `${arenaKm} × ${arenaKm} km`,
              sub: isZh ? `默认接敌间距 ${sepKm} km` : `Default merge sep ${sepKm} km`,
            },
            {
              label: isZh ? '单机载弹' : 'Loadout Capacity',
              value: `${jet.missileCapacity} ${isZh ? '枚' : 'MSL'}`,
              sub: isZh ? `可选混挂 2×红外-1M` : 'Optional 2× IRS-1M mix',
            },
            {
              label: isZh ? 'AI 策略数' : 'AI Profiles',
              value: `${activeStratCount}`,
              sub: isZh ? `${randomStratCount} 种默认随机池` : `${randomStratCount} in default pool`,
            },
            {
              label: isZh ? 'NPC 呼号池' : 'Callsign Pool',
              value: `${callsignCount}`,
              sub: isZh ? '受模组 13 / Ext1 控制' : 'Controlled by Mod 13 / Ext1',
            },
          ],
        },
        {
          type: 'h3',
          text: isZh ? '对战模式一览' : 'Available Match Modes',
        },
        {
          type: 'table',
          headers: isZh
            ? ['模式', '编队规模', '核心特点']
            : ['Mode', 'Team Size', 'Key Features'],
          rows: isZh
            ? [
                ['16v16 标准空战', '16 vs 16（32 机）', '均衡节奏与帧率表现，玩家为蓝方 #01，其余 31 机由随机池 AI 驾驶。'],
                ['32v32 超级大混战', '32 vs 32（64 机）', '高密度导弹雨（满挂最高 640 发主动弹），适合体验大规模 BVR 与性能极限。'],
                ['自定义对战', '1 / 4 / 8 / 16 / 32（可非对称）', '支持自定义队名、逐策略精确分配数量、接敌高度（1200–12000 m）、距中心距离、出生宽度、横向偏移 X 与阵型旋转角，并提供「⇄ 互换双方」。'],
                ['观战模式', '自定义模式内勾选', '全 AI 自主对战，不可控制任何战机；使用 <kbd>Q/E</kbd> 切换本队视角，<kbd>T</kbd> 切换蓝/红队伍。'],
              ]
            : [
                ['16v16 Standard', '16 vs 16 (32 jets)', 'Balanced pace and performance. Player flies Blue #01; 31 NPCs draw from the active random AI pool.'],
                ['32v32 Mega Brawl', '32 vs 32 (64 jets)', 'Extreme BVR missile density (up to 640 active missiles if full-rack).'],
                ['Custom Match', '1 / 4 / 8 / 16 / 32 (asymmetric)', 'Custom team names, exact per-strategy allocation, spawn altitude (1,200–12,000 m), distance from center, width, X offset, rotation angle, and one-click team swap.'],
                ['Spectator Mode', 'Toggle inside Custom Match', 'All-AI battle with read-only camera. Use <kbd>Q/E</kbd> to switch jets and <kbd>T</kbd> to switch teams.'],
              ],
        },
        {
          type: 'h3',
          text: isZh ? '挂载方案' : 'Weapon Loadout Options',
        },
        {
          type: 'list',
          items: isZh
            ? [
                `<strong>${mixedAimCount}× 主动-1D + 2× 红外-1M（混挂）</strong>：保留绝大部分超视距压制力，同时拥有 2 发全向矢量推力 IRCCM 格斗弹，可用于近距无 RWR 告警偷袭、三九线破锁目标补刀。`,
                `<strong>${jet.missileCapacity}× 主动-1D（全中距）</strong>：最大化中远距齐射波次、持续压制与迎头反导拦截能力。`,
                '<strong>NPC 挂载规则</strong>：标记为支持混挂的策略（如默认 <code>MAX</code>）每局开局有 <strong>50% 概率</strong> 携带混挂方案，其余策略默认全挂 主动-1D。',
              ]
            : [
                `<strong>${mixedAimCount}× ARM-1D + 2× IRS-1M (Mixed)</strong>: Keeps strong BVR salvo depth while adding two TVC IRCCM dogfight missiles for silent rear/off-boresight shots and killing 3-9 notching targets.`,
                `<strong>${jet.missileCapacity}× ARM-1D (Full BVR)</strong>: Maximizes volley depth, mid-course pressure, and anti-missile interception capacity.`,
                '<strong>NPC Rule</strong>: Strategies with <code>supportsMixedLoadout</code> (e.g. default <code>MAX</code>) have a <strong>50% chance</strong> to spawn with the mixed loadout; others carry full ARM-1D racks.',
              ],
        },
        {
          type: 'chips',
          items: isZh
            ? [
                { label: '查看按键说明 →', targetSectionId: 'controls' },
                { label: '查看武器数据 →', targetSectionId: 'weapons' },
                { label: `查看 ${activeStratCount} 大 AI 档案 →`, targetSectionId: 'ai-profiles' },
              ]
            : [
                { label: 'Jump to Controls →', targetSectionId: 'controls' },
                { label: 'Jump to Weapons →', targetSectionId: 'weapons' },
                { label: 'Jump to AI Profiles →', targetSectionId: 'ai-profiles' },
              ],
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 02. Controls & Keybinds
    // -----------------------------------------------------------------------
    {
      id: 'controls',
      num: '02',
      title: isZh ? '操作指南与快捷键' : 'Controls & Keybinds',
      lead: isZh
        ? '默认采用「按住转向（Hold-to-Steer）」与「反转俯仰（W 低头 / S 拉起）」手感，可在 ESC 暂停菜单随时切换为经典航向/俯仰保持模式。'
        : 'Defaults to Hold-to-Steer and inverted pitch (W nose down / S pull up). Both can be toggled anytime in the ESC Pause Menu.',
      blocks: [
        {
          type: 'table',
          headers: isZh
            ? ['按键 / 操作', '功能说明', '补充细节']
            : ['Input / Key', 'Action', 'Notes'],
          rows: isZh
            ? [
                ['<kbd>鼠标移动</kbd>', '自由观察视角', '进入战斗后自动锁定指针；打开菜单/地图时自动释放。'],
                ['<kbd>W</kbd> / <kbd>S</kbd>', '俯仰控制', '默认 W 低头、S 拉起（可在选项中取消反转）。'],
                ['<kbd>A</kbd> / <kbd>D</kbd>', '调整水平航向', '按住模式松开即锁定当前姿态；经典模式推进航向指示器。'],
                ['<kbd>Shift</kbd> / <kbd>Ctrl</kbd>', '增加 / 减小油门', '范围 0%（关机，抑制红外特征与受损引擎掉血）~ 100%（≥95% 为加力 WEP）。'],
                ['<kbd>SPACE</kbd>', '发射当前武器 / 接管友机', `阵亡观战存活友机时<strong>长按 ${TAKEOVER_HOLD_DURATION}s</strong> 可直接接管驾驶该机。`],
                ['<kbd>右键 (RMB)</kbd>', '准星切雷达锁 / 红外锁', '单击锁定准星附近的雷达目标；使用 红外-1M 时<strong>按住右键</strong>优先以红外导引头锁住中心圆环内的敌机（无视三九线丢雷达锁）。'],
                ['<kbd>F</kbd> / <kbd>1</kbd> / <kbd>2</kbd> / <kbd>滚轮</kbd>', '切换主副武器', '在 主动-1D 与 红外-1M 之间切换（仅在携带 红外-1M 且有余弹时生效）。'],
                ['<kbd>Q</kbd> / <kbd>E</kbd>', '顺序切换目标 / 观战切换', '雷达目标按相对方位角从左到右排序；阵亡、返航或 AI 托管时用于切换观战友机。'],
                ['<kbd>I</kbd>', 'AI 接管与切换策略', `短按开启 AI 托管或按自定义顺序切换下一策略（含 1.5s 准备期）；<strong>长按 ${AI_CANCEL_HOLD_DURATION}s</strong> 取消托管恢复手动。`],
                ['<kbd>U</kbd>', '返回本机视角', '在返航或 AI 托管观战队友期间，立即切回自己的战机。'],
                ['<kbd>J</kbd>', '返航（RTB）控制', `<strong>长按 ${RTB_HOLD_DURATION}s</strong> 启动返航（默认前往前线机场）；返航途中<strong>短按</strong>在前线/主机场间切换；<strong>长按 ${RTB_CANCEL_HOLD_DURATION}s</strong> 取消返航。`],
                ['<kbd>M</kbd>', '战术地图', `打开/关闭 ${arenaKm}×${arenaKm} km 预烘焙地形战术图，显示己方、目视点亮敌机、机场与 SAM 圈。`],
                ['<kbd>↑/↓/←/→</kbd>', '机械雷达指向', '驾驶 <strong>战机二</strong> 时手动偏转 50°×10° 机械扫描雷达天线方向（±50° 方位 / ±70° 俯仰），并自动退出自动吸附/STT。'],
                ['<kbd>C</kbd>', '机械雷达模式', '驾驶 <strong>战机二</strong> 时在 <code>MAN</code>（手动）→ <code>TWS-A</code>（自动吸附锁定目标，0.75s 刷新）→ <code>STT</code>（单目标硬锁，连续高频刷新、抗零陷更强但不扫其他目标）间切换。'],
                ['<kbd>N</kbd>', '雷达扫弹开关', '开启后雷达同时扫描并允许锁定敌方来袭导弹，用于主动拦截反导。'],
                ['<kbd>B</kbd>', '切换雷达显示模式', '在方形 <code>B-SCOPE</code>（默认）与扇形 <code>PPI</code> 之间实时切换。'],
                ['<kbd>R</kbd>', '切换雷达量程', '在 <code>80 km</code> / <code>40 km</code> / <code>20 km</code> 三档之间循环。'],
                ['<kbd>TAB</kbd>', '按住查看记分板', '展示双方存活状态、策略标签、击杀/助攻/规避与总分。'],
                ['<kbd>T</kbd>', '切换观战队伍', '仅在观战模式（Custom Spectator）下切换蓝方/红方视角。'],
                ['<kbd>/</kbd>', '展开/收起底部操作说明', '默认收起，按 <kbd>/</kbd> 在 RWR 与雷达之间的区域自动换行展开或收起。'],
                ['<kbd>F1</kbd>', '隐藏/显示外围 UI', '隐藏除 3D 画面与 2D 战术 HUD 画布外的全部面板（顶栏、武器遥测、击杀流、RWR、雷达、告警与操作提示），便于截图或沉浸飞行。'],
                ['<kbd>P</kbd>', '静默暂停', '冻结物理、音效与操作但不弹出暂停菜单（<strong>暂停期间仍可自由转动视角</strong>）；再按 <kbd>P</kbd> 恢复，按 <kbd>ESC</kbd> 则转为打开暂停菜单。'],
                ['<kbd>ESC</kbd>', '暂停菜单 / 关闭弹窗', '优先关闭当前打开的弹窗（模组/排序/百科/自定义/地图），否则开关暂停菜单。'],
              ]
            : [
                ['<kbd>Mouse</kbd>', 'Free look camera', 'Pointer locks automatically during combat and releases in menus.'],
                ['<kbd>W</kbd> / <kbd>S</kbd>', 'Pitch control', 'Default W nose down / S pull up (toggleable in options).'],
                ['<kbd>A</kbd> / <kbd>D</kbd>', 'Heading / yaw', 'Hold-to-steer snaps target attitude on release; classic mode advances the command bug.'],
                ['<kbd>Shift</kbd> / <kbd>Ctrl</kbd>', 'Throttle up / down', '0% (Engine OFF: reduces IR signature & stops damaged engine drain) to 100% (≥95% is WEP).'],
                ['<kbd>SPACE</kbd>', 'Fire / Take over ally', `When spectating a living ally after death, <strong>hold ${TAKEOVER_HOLD_DURATION}s</strong> to take control.`],
                ['<kbd>RMB</kbd>', 'Reticle radar lock / IR lock', 'Click to lock radar track near crosshair. With IRS-1M selected, <strong>hold RMB</strong> to boresight-lock IR seeker inside the center circle (even against notching jets).'],
                ['<kbd>F</kbd> / <kbd>1</kbd> / <kbd>2</kbd> / <kbd>Wheel</kbd>', 'Switch weapon', 'Toggle between ARM-1D and IRS-1M (when IRS-1M is equipped with ammo left).'],
                ['<kbd>Q</kbd> / <kbd>E</kbd>', 'Cycle target / spectate', 'Radar tracks are sorted left-to-right by azimuth. Cycles allies when dead, RTB, or under AI control.'],
                ['<kbd>I</kbd>', 'AI takeover / cycle strategy', `Tap to engage AI or advance to the next enabled strategy (1.5s warmup); <strong>hold ${AI_CANCEL_HOLD_DURATION}s</strong> to resume manual flight.`],
                ['<kbd>U</kbd>', 'Return to own jet', 'While spectating an ally during RTB or AI control, jumps camera back to your own aircraft.'],
                ['<kbd>J</kbd>', 'RTB autopilot', `<strong>Hold ${RTB_HOLD_DURATION}s</strong> to RTB to Forward Airfield; <strong>tap</strong> while RTB to toggle Forward/Main; <strong>hold ${RTB_CANCEL_HOLD_DURATION}s</strong> to cancel.`],
                ['<kbd>M</kbd>', 'Tactical map', `Toggles the ${arenaKm}×${arenaKm} km terrain map showing allies, spotted enemies, airfields, and SAM rings.`],
                ['<kbd>Arrow Keys</kbd>', 'Steer mech radar', 'When flying <strong>Fighter 2</strong>, manually slews the 50°×10° mechanical radar antenna (±50° Az / ±70° El) and exits auto-follow/STT.'],
                ['<kbd>C</kbd>', 'Mech radar mode', 'When flying <strong>Fighter 2</strong>, cycles <code>MAN</code> (manual) → <code>TWS-A</code> (auto-follow locked target, 0.75s update) → <code>STT</code> (single-target hard lock, continuous refresh & stronger notch resistance, stops scanning other targets).'],
                ['<kbd>N</kbd>', 'Missile radar scan', 'Lets radar detect and lock incoming enemy missiles for active anti-missile interception.'],
                ['<kbd>B</kbd>', 'Radar display mode', 'Toggles live between square <code>B-SCOPE</code> (default) and polar fan <code>PPI</code>.'],
                ['<kbd>R</kbd>', 'Radar range scale', 'Cycles between <code>80 km</code>, <code>40 km</code>, and <code>20 km</code>.'],
                ['<kbd>TAB</kbd>', 'Hold scoreboard', 'Displays team status, AI badges, kills, assists, evasions, and score.'],
                ['<kbd>T</kbd>', 'Switch spectated team', 'Available in Custom Match Spectator Mode to flip between Blue and Red.'],
                ['<kbd>/</kbd>', 'Toggle control hint', 'Collapsed by default; press <kbd>/</kbd> to expand/collapse the wrapped hint bar between RWR and Radar.'],
                ['<kbd>F1</kbd>', 'Toggle outer UI', 'Hides all panels except the 3D view and 2D tactical HUD canvas (top bar, telemetry, killfeed, RWR, radar, alerts, and hint bar).'],
                ['<kbd>P</kbd>', 'Quiet pause', 'Freezes simulation and audio without opening the pause menu (<strong>camera orbit stays active</strong>). Press <kbd>P</kbd> again to resume, or <kbd>ESC</kbd> to open the menu.'],
                ['<kbd>ESC</kbd>', 'Pause menu / close modal', 'Closes the topmost open overlay first (Wiki/Mods/AI Order/Custom/Map), otherwise toggles pause.'],
              ],
        },
        {
          type: 'callout',
          tone: 'tip',
          html: isZh
            ? '<strong>实用技巧</strong>：当敌机做 90° 三九线机动导致雷达脱锁时，切换到 <code>红外-1M</code> 并<strong>按住右键</strong>对准中心圆环即可绕过雷达直接完成红外锁定发射（不受多普勒零陷影响）。'
            : '<strong>Pro Tip</strong>: When an enemy notches 90° and breaks your radar lock, switch to <code>IRS-1M</code> and <strong>hold RMB</strong> over the center reticle to acquire a direct IR lock that ignores Doppler notching completely.',
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 03. Map, Terrain & Airfield SAM Defense
    // -----------------------------------------------------------------------
    {
      id: 'map-sam',
      num: '03',
      title: isZh ? '地图、地形与机场防空（SAM）' : 'Map, Terrain & Airfield SAMs',
      lead: isZh
        ? '战场由默认模组 01 提供程序化地形与预烘焙战术图，结合模组 06/08 提供的机场近程防空导弹系统，构成清晰的方位地标与风险纵深。'
        : 'The arena combines procedural terrain from Mod 01 with airfield SAM defenses from Mods 06 and 08 to create unmistakable spatial landmarks and risk-reward zones.',
      blocks: [
        {
          type: 'kpis',
          items: [
            { label: isZh ? '地图全尺寸' : 'Map Size', value: `${arenaKm} × ${arenaKm} km`, sub: `±${Math.round(map.mapHalfSize / 1000)} km` },
            { label: isZh ? '默认出生距' : 'Spawn Separation', value: `${sepKm} km`, sub: `Z = ±${fmtKm(map.spawnZOffset)}` },
            { label: isZh ? '默认出生高度' : 'Spawn Altitude', value: `${map.spawnAltBase} m`, sub: `±${map.spawnAltJitter} m` },
            { label: isZh ? '默认出生马赫' : 'Spawn Speed', value: `M ${map.spawnMachBase.toFixed(2)}`, sub: `±${map.spawnMachJitter.toFixed(2)}` },
            { label: isZh ? '编队横向展宽' : 'Formation Width', value: `${widthKm} km`, sub: `±${fmtKm(map.spawnXSpread, 1)}` },
            { label: isZh ? '目视点亮距离' : 'Visual Spot Range', value: fmtKm(map.visualSpotRange, 1), sub: isZh ? '战术图显示敌机' : 'Map enemy spotting' },
          ],
        },
        {
          type: 'h3',
          text: isZh ? '三大地标地形特征' : 'Major Terrain Landmarks',
        },
        {
          type: 'table',
          headers: isZh
            ? ['区域 / 地标', '坐标范围', '高度与战术影响']
            : ['Region / Landmark', 'Coordinates', 'Elevation & Tactical Impact'],
          rows: isZh
            ? [
                ['西侧高山山脉', 'X < -10 km', '高耸阿尔卑斯式山脊，峰值可达约 <strong>1,150 m</strong>。提供天然方位参照与地形遮蔽，但超低空贴地飞行时需谨防撞山。'],
                ['中央河谷湖盆', 'Z ≈ sin(X·0.00007)×5200', '贯穿东西的低洼河谷走廊，适合低空突防与贴地多径（&lt; 62 m AGL）接敌。'],
                ['东侧阶梯台地', 'X > +12 km', '起伏高地与台地，高度可达约 <strong>520 m</strong>，适合作为侧翼绕后与中空卡山走廊。'],
                ['四座机场平坦区', '各机场中心 4,200 m 半径内', '强制平整为 0 m 海拔，确保进近降落与滑跑安全；4.2–9.2 km 间平滑过渡至自然地形。'],
              ]
            : [
                ['West Alpine Ridge', 'X < -10 km', 'Tall mountain peaks up to ~<strong>1,150 m</strong>. Strong directional landmark and terrain masking, but dangerous for low-altitude deck huggers.'],
                ['Central River Basin', 'Z ≈ sin(X·0.00007)×5200', 'Low valley cutting east-to-west, ideal for multipath runs (&lt; 62 m AGL).'],
                ['East Stepped Mesas', 'X > +12 km', 'Rolling plateaus up to ~<strong>520 m</strong>, offering flank routes with moderate clearance.'],
                ['Airfield Flats', '4,200 m radius around all 4 strips', 'Flattened to 0 m elevation for safe glidepaths and rollouts; blends smoothly out to 9.2 km.'],
              ],
        },
        {
          type: 'h3',
          text: isZh ? '前后双机场布局与 SAM 防空网' : 'Airfield Layout & SAM Defense',
        },
        {
          type: 'table',
          headers: isZh
            ? ['机场类型', '位置（蓝 / 红）', '跑道尺寸', '防空配置', '战术定位']
            : ['Airfield', 'Location (Blue / Red)', 'Runway', 'SAM Coverage', 'Tactical Role'],
          rows: isZh
            ? [
                ['前线机场 (FORWARD)', `Z = +${fmtKm(map.forwardAirfieldZOffset)} / -${fmtKm(map.forwardAirfieldZOffset)}`, `${map.runwayLength} × ${map.runwayWidth} m`, '无 SAM 防空', '距战场仅一半航程，补弹周转极快，但进近与滑跑时易遭敌方偷袭。'],
                ['后方主机场 (MAIN)', `Z = +${fmtKm(map.airfieldZOffset)} / -${fmtKm(map.airfieldZOffset)}`, `${map.runwayLength} × ${map.runwayWidth} m`, `每座 <strong>${turret.perAirfield} 座</strong> SAM 炮塔`, '拥有密集防空反导保护网，适合残局或被敌机追尾时安全返航整备。'],
              ]
            : [
                ['Forward Airfield', `Z = +${fmtKm(map.forwardAirfieldZOffset)} / -${fmtKm(map.forwardAirfieldZOffset)}`, `${map.runwayLength} × ${map.runwayWidth} m`, 'No SAMs', 'Half the distance from battle for fast turnaround, but exposed during approach and rollout.'],
                ['Main Airfield', `Z = +${fmtKm(map.airfieldZOffset)} / -${fmtKm(map.airfieldZOffset)}`, `${map.runwayLength} × ${map.runwayWidth} m`, `<strong>${turret.perAirfield} turrets</strong> per strip`, 'Protected by layered SAMs and missile interception; safest option when pursued.'],
              ],
        },
        {
          type: 'callout',
          tone: 'warn',
          html: isZh
            ? `<strong>机场 SAM 运行机制</strong>：每座炮塔拥有 <strong>360° / ${fmtKm(turret.radarRange)}</strong> 搜索雷达，目标进入 <strong>${fmtKm(turret.fireRange)}</strong> 内触发发射（<strong>优先拦截敌方来袭导弹</strong>，其次攻击敌机）。采用<strong>纯发射架数据链（DATALINK）制导</strong>——只要目标留在 12 km 雷达罩内即可持续更新；备弹 <strong>${turret.ammoCapacity} 发</strong>，射速间隔 <strong>${turret.cooldown} s</strong>，打空后装填 <strong>${turret.reloadTime} s</strong>。防空导弹拥有 <strong>${sam.maxG}G</strong> 过载、<strong>${(sam.thrust / 1000).toFixed(0)} kN</strong> 推力（燃烧 ${sam.burnTime} s）与 <strong>${sam.proxRadius.toFixed(1)} m</strong> 近炸半径。`
            : `<strong>Airfield SAM Mechanics</strong>: Each turret scans <strong>360° out to ${fmtKm(turret.radarRange)}</strong> and fires once a live track enters <strong>${fmtKm(turret.fireRange)}</strong>, <strong>prioritizing incoming missiles over aircraft</strong>. SAMs rely on <strong>pure turret DATALINK guidance</strong> (updating while inside the 12 km dome). Magazine: <strong>${turret.ammoCapacity} rounds</strong>, <strong>${turret.cooldown} s</strong> shot cooldown, <strong>${turret.reloadTime} s</strong> reload. Missile specs: <strong>${sam.maxG}G</strong> limit, <strong>${(sam.thrust / 1000).toFixed(0)} kN</strong> thrust (${sam.burnTime} s burn), <strong>${sam.proxRadius.toFixed(1)} m</strong> proximity fuse.`,
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 04. Flight Physics & Atmosphere
    // -----------------------------------------------------------------------
    {
      id: 'physics',
      num: '04',
      title: isZh ? '战机气动与大气模型' : 'Flight Physics & Atmosphere',
      lead: isZh
        ? '所有战机与导弹共享简化国际标准大气（ISA）模型与真实诱导阻力/过载约束。高空空气稀薄利于超音速巡航与远程滑翔，中低空空气稠密提供更高瞬盘过载。'
        : 'Aircraft and missiles share a simplified ISA atmosphere model with realistic induced drag and aerodynamic G limits. High altitude favors supercruise and range; denser lower air increases instantaneous turn authority.',
      blocks: [
        {
          type: 'formula',
          label: isZh ? 'ISA 空气密度与声速模型' : 'ISA Density & Speed of Sound',
          text:
            'ρ(h) = 1.225 · exp(-h / 8500) kg/m³   [6,600 m ≈ 46% SL · 12,000 m ≈ 24% SL]\n' +
            'a(h) = max(295.1, 340.3 - 0.004 · h) m/s   [tropopause clamped ≈ 11.3 km]\n' +
            'IAS (km/h) = TAS (m/s) · √(ρ(h) / 1.225) · 3.6',
        },
        {
          type: 'table',
          headers: isZh
            ? ['机体参数（Mod 03）', '当前值', '说明']
            : ['Airframe Spec (Mod 03)', 'Value', 'Notes'],
          rows: isZh
            ? [
                ['空重（不含挂载）', `${jet.massEmpty.toLocaleString()} kg`, '实际总重 = 空重 + 当前 主动-1D 与 红外-1M 质量之和。'],
                ['海平面最大推力', `${(jet.maxThrustSL / 1000).toFixed(0)} kN`, '随高度与马赫缩放：<code>T = T_SL · (ρ/ρ₀)^0.72 · (1 + 0.35·M) · throttle</code>'],
                ['机翼面积 / C_Lmax', `${jet.wingArea} m² / ${jet.clMax}`, '最大升力 <code>L_max = q · S · C_Lmax · liftTurnMult</code>'],
                ['零升阻力系数 C_D0', `亚 ${jet.cd0Subsonic} / 跨音峰值 +${jet.cd0TransonicPeak} / 超 ${jet.cd0Supersonic}`, '音障区（M 0.85–1.15）阻力显著升高，M > 1.65 进入稳定超音速阻力。'],
                ['诱导阻力系数 K', `${jet.inducedK}`, '<code>C_Di = K · C_L²</code>：小角度连续大过载拉杆会指数级掉速！'],
                ['结构最大过载 / 滚转率', `${jet.maxGStructural} G / ${jet.rollRateDeg}°/s`, '实际可用 G 取气动最大 G 与结构上限的较小值。'],
                ['极速 / 实用升限', `${jet.maxSpeed} m/s / ${jet.maxAlt.toLocaleString()} m`, '高于升限自动柔和低头；距地图边缘 4 km 触发柔和回中引导。'],
                ['减速板 / 慢车阻力', 'throttle &lt; 25%', '低油门自动叠加气动减速阻力 <code>(0.25 - throttle) × 0.14</code>。'],
              ]
            : [
                ['Empty Mass', `${jet.massEmpty.toLocaleString()} kg`, 'Total mass adds each remaining ARM-1D and IRS-1M.'],
                ['Sea-Level Max Thrust', `${(jet.maxThrustSL / 1000).toFixed(0)} kN`, 'Scaled with altitude & ram recovery: <code>T = T_SL · (ρ/ρ₀)^0.72 · (1 + 0.35·M) · throttle</code>'],
                ['Wing Area / C_Lmax', `${jet.wingArea} m² / ${jet.clMax}`, 'Max lift: <code>L_max = q · S · C_Lmax · liftTurnMult</code>'],
                ['Zero-Lift Drag C_D0', `Sub ${jet.cd0Subsonic} / Trans +${jet.cd0TransonicPeak} / Super ${jet.cd0Supersonic}`, 'Transonic wave drag peaks between Mach 0.85–1.15, settling past Mach 1.65.'],
                ['Induced Drag K', `${jet.inducedK}`, '<code>C_Di = K · C_L²</code>: pulling unnecessary high G bleeds speed exponentially.'],
                ['Max Structural G / Roll Rate', `${jet.maxGStructural} G / ${jet.rollRateDeg}°/s`, 'Available G is capped by the lower of aerodynamic lift and structural limit.'],
                ['Max Speed / Ceiling', `${jet.maxSpeed} m/s / ${jet.maxAlt.toLocaleString()} m`, 'Soft nose-down above ceiling; soft turn-back within 4 km of map edge.'],
                ['Airbrake / Windmilling Drag', 'throttle &lt; 25%', 'Adds extra drag coefficient <code>(0.25 - throttle) × 0.14</code>.'],
              ],
        },
        {
          type: 'callout',
          tone: 'info',
          html: isZh
            ? '<strong>战机二（Mod 19 / Mod 20 单发低多边形战机）</strong>：相比战机一，空重、气动阻力与最大升力各降低 <strong>10%</strong>（极速与能量保持更优），转向速度降低 <strong>15%</strong>，最多挂载 <strong>7 枚导弹</strong>（可选 5×主动-1D + 2×红外-1M），并换装 <strong>50°×10° 机械扫描雷达</strong>（支持 <kbd>C</kbd> 切换手动 / <code>TWS-A</code> 自动吸附 / <code>STT</code> 单目标硬锁；普通搜索刷新频率 <strong>0.75s/次</strong>，STT 为连续高频刷新）。'
            : '<strong>Fighter 2 (Mod 19 / Mod 20 Low-Poly Single-Engine Fighter)</strong>: Compared to Fighter 1, reduces empty mass, aerodynamic drag, and max lift by <strong>10%</strong> each for superior supercruise and energy retention, lowers turn rate by <strong>15%</strong>, carries up to <strong>7 missiles</strong> (optional 5× ARM-1D + 2× IRS-1M), and equips a <strong>50°×10° mechanical scanning radar</strong> (press <kbd>C</kbd> to cycle Manual / <code>TWS-A</code> auto-follow / <code>STT</code> single-target hard lock; <strong>0.75s</strong> search updates, continuous updates in STT).',
        },
        {
          type: 'callout',
          tone: 'info',
          html: isZh
            ? '<strong>真实失速物理</strong>：当最大气动升力过载低于维持平飞所需过载（<code>L_max &lt; W·cos(γ)</code>）时，飞机进入失速状态——此时物理上<strong>禁止继续正仰角抬头</strong>，重力将机头强行向下拽落并触发抖动与失速警告，必须低头增速改出。'
            : '<strong>Aerodynamic Stall</strong>: Whenever max lift G falls below <code>W·cos(γ)</code>, upward pitch rate is physically clamped to zero, gravity drops the nose with stall buffet, and the stall warning sounds until airspeed recovers.',
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 05. Weapons & Guidance Systems
    // -----------------------------------------------------------------------
    {
      id: 'weapons',
      num: '05',
      title: isZh ? '武器系统与制导机制' : 'Weapons & Guidance Mechanics',
      lead: isZh
        ? '游戏包含三大导弹类型：主动雷达中距弹 主动-1D（Mod 02）、全向矢量推力红外格斗弹 红外-1M（Mod 14）与机场防空导弹 SAM（Mod 06），均采用比例导引（PN）与扫掠线段近炸判定（无高速穿模）。'
        : 'Three missile families exist: the ARM-1D active BVR missile (Mod 02), the IRS-1M TVC IRCCM dogfight missile (Mod 14), and airfield SAMs (Mod 06). All use proportional navigation (PN) and swept-segment proximity fusing.',
      blocks: [
        {
          type: 'table',
          headers: isZh
            ? ['参数', '主动-1D（Mod 02）', '红外-1M（Mod 14）', '机场 SAM（Mod 06）']
            : ['Stat', 'ARM-1D (Mod 02)', 'IRS-1M (Mod 14)', 'Airfield SAM (Mod 06)'],
          rows: isZh
            ? [
                ['制导体制', 'AESA 数据链中继 → 主动雷达（ARH）', '全向红外成像 + IRCCM 缩门限', '纯发射架雷达数据链（DATALINK）'],
                ['发射质量 / 燃尽质量', `${arm.massInit} kg / ${arm.massEnd} kg`, `${irs.massInit} kg / ${irs.massEnd} kg`, `${sam.massInit} kg / ${sam.massEnd} kg`],
                ['推力 / 燃烧时间', `${(arm.thrust / 1000).toFixed(2)} kN / ${arm.burnTime} s`, `${(irs.thrust / 1000).toFixed(2)} kN / ${irs.burnTime} s`, `${(sam.thrust / 1000).toFixed(1)} kN / ${sam.burnTime} s`],
                ['最大过载 / TVC 最低过载', `${arm.maxG} G / —`, `${irs.maxG} G / ${irs.tvcMinG} G（燃期内）`, `${sam.maxG} G / —`],
                ['比例导引系数 PN Gain', `${arm.pnGain}`, `${irs.pnGain}`, `${sam.pnGain}`],
                ['主动开机 / 锁定距离', `≤ ${fmtKm(arm.pitbullRange)}（Pitbull）`, `迎头 ${fmtKm(irs.lockRangeFront, 1)} / 尾追 ${fmtKm(irs.lockRangeRear, 1)}（基准）`, `依赖炮塔 ${fmtKm(turret.radarRange)} 雷达罩`],
                ['导引头万向节 / FOV', `±${arm.seekerGimbalDeg}° / 重捕 ±${arm.seekerFovDeg}°`, `±${irs.seekerGimbalDeg}° / IRCCM ${irs.irccmFovDeg}°`, '360° 发射架提供坐标'],
                ['解保时间 / 近炸半径', `${arm.armTime} s / ${arm.proxRadius.toFixed(1)} m（反导 ${arm.interceptProxRadius.toFixed(1)} m）`, `${irs.armTime} s / ${irs.proxRadius.toFixed(1)} m`, `${sam.armTime} s / ${sam.proxRadius.toFixed(1)} m`],
                ['最大寿命 / 最小动能速度', `${arm.maxLifetime} s / ${arm.minSpeed} m/s`, `${irs.maxLifetime} s / ${irs.minSpeed} m/s`, `${sam.lifetime} s / ${sam.minSpeed} m/s`],
                ['是否触发敌方 RWR', '主动开机后触发 <code>MSL</code>', '<strong>不触发 RWR</strong>（仅燃期内 &lt; 4.5 km 触发 MAW）', '触发 <code>SAM</code> 告警'],
                ['畏惧三九线 / 多径', '是（需持续 1.0 s 零陷；&lt; 62 m 多径）', '<strong>完全免疫</strong>（仅受热诱弹影响）', '不吃三九线/多径（靠离开 12 km 罩）'],
              ]
            : [
                ['Guidance', 'AESA Datalink → Active Radar (ARH)', 'All-aspect IR + Gatewidth IRCCM', 'Pure turret DATALINK'],
                ['Launch / Burnout Mass', `${arm.massInit} kg / ${arm.massEnd} kg`, `${irs.massInit} kg / ${irs.massEnd} kg`, `${sam.massInit} kg / ${sam.massEnd} kg`],
                ['Thrust / Burn Time', `${(arm.thrust / 1000).toFixed(2)} kN / ${arm.burnTime} s`, `${(irs.thrust / 1000).toFixed(2)} kN / ${irs.burnTime} s`, `${(sam.thrust / 1000).toFixed(1)} kN / ${sam.burnTime} s`],
                ['Max G / TVC Min G', `${arm.maxG} G / —`, `${irs.maxG} G / ${irs.tvcMinG} G (burning)`, `${sam.maxG} G / —`],
                ['PN Gain', `${arm.pnGain}`, `${irs.pnGain}`, `${sam.pnGain}`],
                ['Pitbull / Lock Range', `≤ ${fmtKm(arm.pitbullRange)}`, `Front ${fmtKm(irs.lockRangeFront, 1)} / Rear ${fmtKm(irs.lockRangeRear, 1)} (base)`, `Turret dome ${fmtKm(turret.radarRange)}`],
                ['Seeker Gimbal / FOV', `±${arm.seekerGimbalDeg}° / reacq ±${arm.seekerFovDeg}°`, `±${irs.seekerGimbalDeg}° / IRCCM ${irs.irccmFovDeg}°`, '360° turret feed'],
                ['Arm Time / Prox Fuse', `${arm.armTime} s / ${arm.proxRadius.toFixed(1)} m (intcpt ${arm.interceptProxRadius.toFixed(1)} m)`, `${irs.armTime} s / ${irs.proxRadius.toFixed(1)} m`, `${sam.armTime} s / ${sam.proxRadius.toFixed(1)} m`],
                ['Max Life / Min Speed', `${arm.maxLifetime} s / ${arm.minSpeed} m/s`, `${irs.maxLifetime} s / ${irs.minSpeed} m/s`, `${sam.lifetime} s / ${sam.minSpeed} m/s`],
                ['Triggers Enemy RWR', 'Yes, once ACTIVE (<code>MSL</code>)', '<strong>No</strong> (MAW only &lt; 4.5 km while burning)', 'Yes (<code>SAM</code> warning)'],
                ['Notch / Multipath', 'Yes (1.0 s break; &lt; 62 m multipath)', '<strong>Immune</strong> (countered by flares)', 'Uses turret radar dome'],
              ],
        },
        {
          type: 'h3',
          text: isZh ? '主动-1D 制导状态流转' : 'ARM-1D Guidance State Machine',
        },
        {
          type: 'flow',
          steps: isZh
            ? [
                { title: '1. DATALINK 中段', detail: `距目标 > ${fmtKm(arm.pitbullRange)} 时接收载机实时 TWS 轨迹；距目标 > ${fmtKm(arm.loftMinRange)} 自动高抛弹道（Loft）省能量。` },
                { title: '2. ACTIVE 主动开机', detail: `≤ ${fmtKm(arm.pitbullRange)} 自动开启自身雷达（Pitbull），进入敌方 RWR 告警并脱离对载机的强依赖。` },
                { title: '3. 零陷 / 箔条干扰', detail: `径向地速落入导引头门限（俯视 ${arm.seekerNotchSpeedDown} / 仰视 ${arm.seekerNotchSpeedUp} m/s，箔条 +${arm.seekerChaffNotchBonus} m/s）持续 ${arm.notchBreakDuration}s 即脱锁。` },
                { title: '4. 静默中继 / IOG', detail: '脱锁后若载机雷达仍未丢锁，会悄然回退至 DATALINK 引导重捕；完全失联则进入惯性外推（IOG）并以 ±16° 搜寻目标。' },
              ]
            : [
                { title: '1. DATALINK Mid-course', detail: `Beyond ${fmtKm(arm.pitbullRange)}, updates from shooter's live TWS track; lofts upward on shots > ${fmtKm(arm.loftMinRange)} to save energy.` },
                { title: '2. ACTIVE (Pitbull)', detail: `Inside ${fmtKm(arm.pitbullRange)}, switches on its own ARH seeker and lights up the target's RWR.` },
                { title: '3. Notch / Chaff Break', detail: `Drops lock if radial ground speed stays inside the Doppler gate (down ${arm.seekerNotchSpeedDown} / up ${arm.seekerNotchSpeedUp} m/s, +${arm.seekerChaffNotchBonus} m/s with chaff) for ${arm.notchBreakDuration}s.` },
                { title: '4. Silent DL / IOG Coast', detail: 'If the launcher still holds lock, falls back silently to datalink cueing; otherwise coasts on IOG and scans ±16° to reacquire.' },
              ],
        },
        {
          type: 'callout',
          tone: 'warn',
          html: isZh
            ? `<strong>低空多径效应（Multipath &lt; ${arm.multipathAlt} m AGL）</strong>：目标贴地飞行时，主动弹瞄准点会被地面镜像反射拉向地下，偏移量随<strong>俯冲角增大而急剧减弱</strong>（<code>shallowFactor = clamp(1 - diveAngle / 0.85, 0.12, 1.0)</code>）。因此在高空<strong>大俯角俯射</strong>贴地敌机可以有效压制多径规避！`
            : `<strong>Low-Altitude Multipath (&lt; ${arm.multipathAlt} m AGL)</strong>: Ground reflection pulls an active seeker's aimpoint downward. The pull weakens sharply at steep dive angles (<code>shallowFactor = clamp(1 - diveAngle / 0.85, 0.12, 1.0)</code>), so diving steeply from altitude counters deck huggers.`,
        },
        {
          type: 'h3',
          text: isZh ? '红外-1M 热特征锁定距离与 IRCCM 抗干扰' : 'IRS-1M Lock Ranges & IRCCM Flare Rejection',
        },
        {
          type: 'list',
          items: isZh
            ? [
                `<strong>油门热特征倍率</strong>：关机/慢车（≤${fmtPct(jet.engineOffThreshold)}）为 <strong>${irs.idleHeatMult}×</strong>（尾追仅 ${irs1mRearIdleKm} km），常规军推为 0.6–1.0×，加力 WEP（≥${fmtPct(jet.engineWepThreshold)}）暴涨至 <strong>${irs.wepRangeMult}×</strong>（迎头 ${irs1mFrontWepKm} km / 尾追 ${irs1mRearWepKm} km）。`,
                `<strong>缩门限 IRCCM</strong>：进入跟踪后视场收缩至尾后/侧向 <strong>${irs.irccmFovDeg}°</strong>、迎头约 <strong>${irs1mIrccmHeadOnDeg}°</strong>。只有 ${irs.flareDetectDist} m 内且<strong>位于该极窄锥角内</strong>的新鲜热诱弹才能与目标热源竞争诱偏。`,
                `<strong>实战反制方法</strong>：听到近距 MAW 告警（或发现尾后偷袭）时，立刻<strong>收掉加力（甚至短时关机）+ 自动热诱弹 + 大角度拉脱离热源轴线</strong>，可大幅提升诱偏概率。`,
              ]
            : [
                `<strong>Throttle Heat Multiplier</strong>: Idle/OFF (≤${fmtPct(jet.engineOffThreshold)}) is <strong>${irs.idleHeatMult}×</strong> (~${irs1mRearIdleKm} km rear); partial/mil power scales 0.6–1.0×; WEP (≥${fmtPct(jet.engineWepThreshold)}) jumps to <strong>${irs.wepRangeMult}×</strong> (${irs1mFrontWepKm} km front / ${irs1mRearWepKm} km rear).`,
                `<strong>Gatewidth IRCCM</strong>: Shrinks seeker FOV to <strong>${irs.irccmFovDeg}°</strong> rear/side and ~<strong>${irs1mIrccmHeadOnDeg}°</strong> head-on. Only fresh flares within ${irs.flareDetectDist} m and <strong>inside that narrow cone</strong> can compete with the aircraft's heat signature.`,
                `<strong>How to Defeat It</strong>: Cut afterburner (or briefly idle) so your auto-flares outshine your exhaust, and break away from the missile's narrow FOV cone.`,
              ],
        },
        {
          type: 'p',
          html: isZh
            ? `<strong>反导拦截（Missile Intercept）</strong>：主动-1D 锁定敌方导弹时采取平直弹道（不执行 Loft），近炸半径提升至 <strong>${arm.interceptProxRadius.toFixed(1)} m</strong>，成功击落可获得 <strong>+${SCORE_MISSILE_INTERCEPT}</strong> 分并消除威胁。ESC 菜单还提供硬核选项 <em>Friendly Pitbull</em>，开启后失锁重捕的主动弹可能误锁友机。`
            : `<strong>Missile Interception</strong>: When targeting an enemy missile, ARM-1D flies a direct flat intercept (no loft) with an enlarged <strong>${arm.interceptProxRadius.toFixed(1)} m</strong> fuse, awarding <strong>+${SCORE_MISSILE_INTERCEPT}</strong> pts. The optional <em>Friendly Pitbull</em> toggle in ESC allows re-acquiring active missiles to lock allies.`,
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 06. AESA Radar, RWR & Countermeasures
    // -----------------------------------------------------------------------
    {
      id: 'radar-rwr',
      num: '06',
      title: isZh ? '雷达、RWR 与对抗措施' : 'AESA Radar, RWR & Countermeasures',
      lead: isZh
        ? '每架战机搭载 150°×150° 大视场 AESA 脉冲多普勒边扫边跟（TWS）雷达、全向 AN/ALR-94 RWR 告警机与自动箔条/热诱抛洒系统。'
        : 'Every fighter carries a 150°×150° AESA Pulse-Doppler TWS radar, an AN/ALR-94 RWR receiver, and an automatic chaff/flare dispenser.',
      blocks: [
        {
          type: 'table',
          headers: isZh
            ? ['AESA 雷达参数（Mod 03）', '当前值', '战术说明']
            : ['AESA Radar Spec (Mod 03)', 'Value', 'Tactical Notes'],
          rows: isZh
            ? [
                ['扫描视场角', `±${rdr.halfAzDeg}° 方位 × ±${rdr.halfElDeg}° 俯仰`, '共 150°×150° 超大 F-Pole 偏航空间，发射后大角度 Crank 仍能维持数据链。'],
                ['对机探测距离（迎头 / 尾追）', `${fmtKm(rdr.maxRange)} / ${fmtKm(rdr.coldRange)}`, '随目标航向角（aspect）在热迎头与冷背离之间线性插值。'],
                ['对弹探测距离（迎头 / 尾追）', `${fmtKm(rdr.missileMaxRange)} / ${fmtKm(rdr.missileColdRange)}`, '需开启雷达扫弹（按 <kbd>N</kbd>）或使用 <code>MISSILE_INTERCEPTOR</code> / 扫描型 AI。'],
                ['轨迹记忆时间', `战机 ${rdr.trackMemory}s / 导弹 ${rdr.missileTrackMemory}s`, '丢锁后按最后速度向量外推记忆轨迹；数据链仅使用<strong>实时非记忆</strong>轨迹。'],
                ['多普勒零陷门限（俯视 / 仰视）', `${rdr.notchSpeedDown} m/s / ${rdr.notchSpeedUp} m/s`, `仰视清澈天空更难零陷；释放箔条后门限扩大 <strong>+${rdr.notchChaffBonus} m/s</strong>；需维持 <strong>${rdr.notchBreakDuration}s</strong> 才断锁。`],
                ['跑道 GMTI / 目视点亮', `${fmtKm(rdr.runwayGmtiRange)} / ${fmtKm(rdr.visualSpotRange, 1)}`, '在跑道滑跑减速（<code>ROLLOUT</code>）的目标在 25 km 内不会被多普勒零陷过滤。'],
              ]
            : [
                ['Scan Volume', `±${rdr.halfAzDeg}° Az × ±${rdr.halfElDeg}° El`, 'Huge 150°×150° cone allows aggressive F-Pole cranking while maintaining datalink.'],
                ['Aircraft Range (Hot / Cold)', `${fmtKm(rdr.maxRange)} / ${fmtKm(rdr.coldRange)}`, 'Linearly interpolated by target aspect between head-on and tail-on.'],
                ['Missile Range (Hot / Cold)', `${fmtKm(rdr.missileMaxRange)} / ${fmtKm(rdr.missileColdRange)}`, 'Requires <kbd>N</kbd> missile scan enabled (or missile-scanning AI).'],
                ['Track Memory', `Jets ${rdr.trackMemory}s / MSL ${rdr.missileTrackMemory}s`, 'Extrapolated after loss; datalink only feeds from <strong>live non-memory</strong> tracks.'],
                ['Doppler Notch Gate (Down / Up)', `${rdr.notchSpeedDown} m/s / ${rdr.notchSpeedUp} m/s`, `Harder to notch in look-up clear sky. Chaff adds <strong>+${rdr.notchChaffBonus} m/s</strong>; must hold <strong>${rdr.notchBreakDuration}s</strong> to break lock.`],
                ['Runway GMTI / Visual Spot', `${fmtKm(rdr.runwayGmtiRange)} / ${fmtKm(rdr.visualSpotRange, 1)}`, 'Targets rolling out on a runway ignore Doppler notching within 25 km.'],
              ],
        },
        {
          type: 'h3',
          text: isZh ? '雷达显示器连线含义' : 'Radar Scope Symbology',
        },
        {
          type: 'list',
          items: isZh
            ? [
                '<strong>B-SCOPE（默认）</strong>：横轴为相对方位角（-75° ~ +75°），纵轴为距离（0 ~ 当前量程）。目标密度高时读方位极直观。',
                '<strong>PPI（扇形）</strong>：极坐标 ±75° 扇形扫描视角，更贴近真实几何夹角。',
                '<strong>己方导弹引导线</strong>：<span style="color:#dc2626;font-weight:800">红色实线</span>代表导弹已进入 <code>ACTIVE</code> 主动开机；<span style="color:#0284c7;font-weight:800">青色虚线</span>代表仍依赖载机 <code>DATALINK</code> 中继导引。',
              ]
            : [
                '<strong>B-SCOPE (Default)</strong>: Horizontal axis = azimuth (-75° to +75°), vertical axis = range. Cleanest separation in crowded furballs.',
                '<strong>PPI (Fan)</strong>: Polar ±75° sector display reflecting true angular geometry.',
                '<strong>Own Missile Lines</strong>: <span style="color:#dc2626;font-weight:800">Solid red line</span> = missile is <code>ACTIVE</code> (pitbull); <span style="color:#0284c7;font-weight:800">dashed cyan line</span> = guided via <code>DATALINK</code>.',
              ],
        },
        {
          type: 'h3',
          text: isZh ? 'RWR 告警与自动对抗措施' : 'RWR Contacts & Auto-Countermeasures',
        },
        {
          type: 'table',
          headers: isZh
            ? ['告警类型', '来源', '是否触发自动箔条/热诱']
            : ['RWR / Alert Type', 'Source', 'Triggers Auto Chaff/Flare'],
          rows: isZh
            ? [
                ['<code>SEARCH</code>（扫描 / 锁）', '敌机 AESA 雷达照到本机；若被选为当前主目标会额外标记 <code>isRadarLock</code>。', '否（仅提示态势）'],
                ['<code>MSL</code>（主动弹告警）', '进入 <code>ACTIVE</code> 末制导并锁定本机的 主动-1D。', '<strong>是</strong>（每 0.65 s 抛洒）'],
                ['<code>SAM</code>（防空告警）', '处于 <code>DATALINK</code> 制导并追踪本机的机场防空导弹。', '<strong>是</strong>（每 0.65 s 抛洒）'],
                ['<code>MAW</code>（近距导弹逼近）', `正在燃烧且距本机 ≤ ${fmtKm(irs.mawWarningRange, 1)} 的被动红外 红外-1M。`, '<strong>是</strong>（仅近距触发，不显示 RWR 方位）'],
              ]
            : [
                ['<code>SEARCH</code> (Scan / Lock)', 'Enemy AESA radar illuminating you; flagged <code>isRadarLock</code> when actively selected.', 'No (situational awareness only)'],
                ['<code>MSL</code> (Active Missile)', 'ARM-1D currently in <code>ACTIVE</code> terminal guidance on your jet.', '<strong>Yes</strong> (every 0.65 s)'],
                ['<code>SAM</code> (Airfield SAM)', 'Airfield SAM tracking you under <code>DATALINK</code> guidance.', '<strong>Yes</strong> (every 0.65 s)'],
                ['<code>MAW</code> (Approach Warning)', `Burning IRS-1M within ≤ ${fmtKm(irs.mawWarningRange, 1)} of your aircraft.`, '<strong>Yes</strong> (short-range only; no RWR bearing)'],
              ],
        },
        {
          type: 'p',
          html: isZh
            ? `每架战机自动挂载 <strong>${jet.chaffCapacity} 箔条</strong>（存活 ${jet.chaffLifetime}s）+ <strong>${jet.flareCapacity} 热诱弹</strong>（存活 ${jet.flareLifetime}s）。受威胁时每 <strong>${jet.chaffBurstInterval}s</strong> 同步抛洒 1 发箔条与 1 发热诱，并激活 <code>1.65s</code> 的箔条零陷增益窗口。`
            : `Each jet carries <strong>${jet.chaffCapacity} chaff</strong> (${jet.chaffLifetime}s life) + <strong>${jet.flareCapacity} flares</strong> (${jet.flareLifetime}s life). When threatened, it drops 1 chaff + 1 flare every <strong>${jet.chaffBurstInterval}s</strong> and activates a <code>1.65s</code> chaff-expanded Doppler notch window.`,
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 07. Damage Model, RTB & Rearm
    // -----------------------------------------------------------------------
    {
      id: 'damage-rtb',
      num: '07',
      title: isZh ? '损伤模型、返航与整备（RTB）' : 'Damage Model, RTB & Rearming',
      lead: isZh
        ? '战机采用机身（Airframe）与引擎（Engine）双模块血量。近炸溅射会按距离衰减并产生持续热耗血与气动惩罚；返航降落完成后可完全修复并满弹重生。'
        : 'Aircraft track separate Airframe and Engine health pools. Proximity blasts apply distance-scaled damage, aerodynamic penalties, and thermal engine wear, all fully repaired upon RTB rearming.',
      blocks: [
        {
          type: 'formula',
          label: isZh ? '主动-1D 近炸爆轰伤害公式（damageMultiplier = ' + arm.damageMultiplier + '）' : 'Blast Damage Falloff (damageMultiplier = ' + arm.damageMultiplier + ')',
          text:
            `d ≤ 5.0 m  (direct lethal):  Airframe = (105..140) × ${arm.damageMultiplier},  Engine = (90..125) × ${arm.damageMultiplier}\n` +
            `5.0 < d < ${arm.blastMaxDist.toFixed(2)} m:  norm = 1 - (d - 4.5) / (${arm.blastMaxDist.toFixed(2)} - 4.5),  base = 115 × ${arm.damageMultiplier} × norm^1.35\n` +
            'Shrapnel split:  Airframe × (0.65..1.10),   Engine × (0.45..1.00)',
        },
        {
          type: 'list',
          items: isZh
            ? [
                '<strong>机身受损惩罚</strong>：废阻力乘以 <code>1 + (1 - hpRatio) × 1.25</code>；升力、转弯过载与滚转率乘以 <code>0.52 + 0.48 × hpRatio</code>。机身归零立即进入 <code>DYING</code> 失控翻滚坠毁状态（保留 ' + DEATH_CAM_DURATION.toFixed(1) + 's 坠毁镜头）。',
                '<strong>引擎受损与热耗血</strong>：推力乘以 <code>0.22 + 0.78 × hpRatio</code>（归零后无推力）。引擎低于 100% 且油门高于 2% 时每秒损耗 <strong>' + jet.engineDmgDrainPerSec + ' HP</strong>，开启加力 WEP（≥95%）则翻倍为 <strong>' + (jet.engineDmgDrainPerSec * jet.engineDmgWepMultiplier).toFixed(2) + ' HP/s</strong>！收油至 <strong>0% 关机</strong>可彻底停止热耗血并滑翔返航。',
                '<strong>坠山归属</strong>：触地坠毁时，击杀将自动判给最后伤害你的敌机（<code>lastDamagedBy</code>）。',
              ]
            : [
                '<strong>Airframe Penalties</strong>: Drag scales by <code>1 + (1 - hpRatio) × 1.25</code>; lift, turn rate, and roll rate scale by <code>0.52 + 0.48 × hpRatio</code>. At 0 HP the jet tumbles in the <code>DYING</code> state (' + DEATH_CAM_DURATION.toFixed(1) + 's wreck camera).',
                '<strong>Engine Penalties & Thermal Drain</strong>: Thrust scales by <code>0.22 + 0.78 × hpRatio</code> (zero thrust at 0 HP). Below 100% HP and throttle &gt; 2%, engine drains <strong>' + jet.engineDmgDrainPerSec + ' HP/s</strong> — doubled to <strong>' + (jet.engineDmgDrainPerSec * jet.engineDmgWepMultiplier).toFixed(2) + ' HP/s</strong> on WEP (≥95%). Cutting throttle to <strong>0% OFF</strong> halts wear.',
                '<strong>Terrain Crash Credit</strong>: Crashing into terrain awards the kill to the last enemy who damaged you.',
              ],
        },
        {
          type: 'h3',
          text: isZh ? '返航整备四阶段流程' : 'RTB Rearm Lifecycle',
        },
        {
          type: 'flow',
          steps: isZh
            ? [
                { title: 'EN_ROUTE 巡航返航', detail: '保持高速飞向目标机场；受损飞机自动降至 85% 军推（重伤 &lt;20% 且高速时关机滑翔）。' },
                { title: 'APPROACH 进近下滑', detail: `距机场 ≤ ${fmtKm(jet.rtbApproachDist)} 进入平滑下滑道，速度从巡航平滑减至 95 m/s 接地。` },
                { title: 'ROLLOUT 跑道滑跑', detail: '以 13.5 m/s² 刹车减速至静止。<strong>此阶段仍存活且可被击毁</strong>（并可被 25 km GMTI 雷达锁定）！' },
                { title: 'REARMING 整备重生', detail: `停稳后进入机库无敌状态 <strong>${jet.rtbRearmDuration}s</strong>，随后在 <strong>${jet.rtbRespawnAlt} m / M${jet.rtbRespawnMach.toFixed(1)}</strong> 满弹满血重生并奖励 +${SCORE_RTB_REARM} 分。` },
              ]
            : [
                { title: 'EN_ROUTE Cruise', detail: 'Flies fast toward chosen airfield. Damaged jets drop to 85% mil power (or glide OFF when critically hit).' },
                { title: 'APPROACH Glideslope', detail: `Inside ${fmtKm(jet.rtbApproachDist)}, aligns with runway centerline and decelerates smoothly to 95 m/s touchdown.` },
                { title: 'ROLLOUT Braking', detail: 'Brakes at 13.5 m/s² to full stop. <strong>Still ALIVE and vulnerable</strong> (and visible to GMTI within 25 km)!' },
                { title: 'REARMING & Respawn', detail: `Invulnerable for <strong>${jet.rtbRearmDuration}s</strong>, then respawns at <strong>${jet.rtbRespawnAlt} m / M${jet.rtbRespawnMach.toFixed(1)}</strong> fully repaired/rearmed (+${SCORE_RTB_REARM} pts).` },
              ],
        },
        {
          type: 'callout',
          tone: 'tip',
          html: isZh
            ? '<strong>手动应急迫降</strong>：无需长按 J 也可以手动降落——只要速度 <strong>&lt; 140 m/s</strong> 且俯仰角 <strong>|pitch| &lt; 0.25 rad（约 14°）</strong> 接触任意友方跑道，同样会自动转入 <code>ROLLOUT</code> 并完成整备重生！'
            : '<strong>Manual Belly Landing</strong>: Touching any friendly runway manually at <strong>&lt; 140 m/s</strong> and <strong>|pitch| &lt; 0.25 rad (~14°)</strong> transitions directly into <code>ROLLOUT</code> and rearms your jet.',
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 08. Scoring & Spectator System
    // -----------------------------------------------------------------------
    {
      id: 'scoring',
      num: '08',
      title: isZh ? '计分规则与观战接管' : 'Scoring & Spectator Mechanics',
      lead: isZh
        ? '记分板采用战雷空战历史风格，综合鼓励击杀、协作助攻、主动反导拦截、高质量三九机动规避与完整返航补弹。'
        : 'War Thunder Air RB-style scoring rewards kills, assists, active missile intercepts, evading pitbull missiles, and completing RTB rearms.',
      blocks: [
        {
          type: 'table',
          headers: isZh
            ? ['行为事件', '积分', '触发条件']
            : ['Scoring Event', 'Points', 'Condition'],
          rows: isZh
            ? [
                ['击杀敌机 (KILL)', `<strong>+${SCORE_KILL}</strong>`, '最后一击或造成敌机坠毁（友军误击不加分）。'],
                ['助攻 (ASSIST)', `<strong>+${SCORE_ASSIST}</strong>`, '曾伤害该敌机但非最终击杀者。'],
                ['拦截敌方导弹 (INTERCEPT)', `<strong>+${SCORE_MISSILE_INTERCEPT}</strong>`, '使用 主动-1D 主动反导击落敌方导弹。'],
                ['返航整备完成 (RTB)', `<strong>+${SCORE_RTB_REARM}</strong>`, '成功在友方机场停稳完成 10s 补弹修复重生。'],
                ['重创敌机 (SEVERE HIT)', `<strong>+${SCORE_SEVERE_HIT}</strong>`, '单发近炸造成机身伤害 ≥25 或引擎伤害 ≥30。'],
                ['规避主动弹 (EVADE)', `<strong>+${SCORE_EVADE_MISSILE}</strong>`, '锁定本机的来袭导弹耗尽能量、过期或撞地失效。'],
                ['SAM 拦截常量', `${SCORE_SAM_INTERCEPT}`, '引擎内置常量（机场防空击落来袭导弹不计入玩家个人分）。'],
              ]
            : [
                ['Kill', `<strong>+${SCORE_KILL}</strong>`, 'Destroying an enemy aircraft (or causing its final terrain crash).'],
                ['Assist', `<strong>+${SCORE_ASSIST}</strong>`, 'Damaging an enemy destroyed by a teammate.'],
                ['Missile Intercept', `<strong>+${SCORE_MISSILE_INTERCEPT}</strong>`, 'Shooting down an incoming enemy missile with ARM-1D.'],
                ['RTB Rearm', `<strong>+${SCORE_RTB_REARM}</strong>`, 'Completing landing, 10s rearm, and respawn at a friendly strip.'],
                ['Severe Hit', `<strong>+${SCORE_SEVERE_HIT}</strong>`, 'Single blast dealing ≥25 airframe or ≥30 engine damage.'],
                ['Evade Active Missile', `<strong>+${SCORE_EVADE_MISSILE}</strong>`, 'Enemy missile tracking you expires, loses speed, or hits terrain.'],
                ['SAM Intercept Constant', `${SCORE_SAM_INTERCEPT}`, 'Engine constant reserved for airfield SAM interceptions.'],
              ],
        },
        {
          type: 'list',
          items: isZh
            ? [
                `<strong>阵亡后接管友机</strong>：玩家阵亡后会进入存活友机观战视角，按 <kbd>Q/E</kbd> 挑选目标，<strong>长按 <kbd>SPACE</kbd> ${TAKEOVER_HOLD_DURATION}s</strong> 即可接管驾驶该队友继续战斗。`,
                '<strong>返航 / AI 托管观战</strong>：当本机处于返航自动驾驶或 <kbd>I</kbd> 键 AI 托管时，可随时按 <kbd>Q/E</kbd> 观看前线队友战况，按 <kbd>U</kbd> 一键切回本机。',
                '<strong>胜负判定</strong>：一方所有战机阵亡（且无整备中幸存机）时比赛结束，自动弹出战术记分板并评选 MVP。',
              ]
            : [
                `<strong>Post-Death Takeover</strong>: After being shot down, cycle living teammates with <kbd>Q/E</kbd> and <strong>hold <kbd>SPACE</kbd> for ${TAKEOVER_HOLD_DURATION}s</strong> to take over their jet.`,
                '<strong>Autopilot Spectating</strong>: During RTB or AI takeover (<kbd>I</kbd>), browse allies freely with <kbd>Q/E</kbd> and return to your aircraft with <kbd>U</kbd>.',
                '<strong>Victory Condition</strong>: The match ends when one team has zero living/rearming jets, displaying the full scoreboard and match MVP.',
              ],
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 09. AI Strategy Profiles (All 10)
    // -----------------------------------------------------------------------
    {
      id: 'ai-profiles',
      num: '09',
      title: isZh ? `AI 战术策略档案（${activeStratCount} 大策略）` : `AI Strategy Profiles (${activeStratCount} Profiles)`,
      lead: isZh
        ? `每局 NPC 默认从 ${randomStratCount} 种现役策略中随机分配；DS41F1214 v3 旧版保留在自定义对局供横向基准对比。AI 以约 7.5 Hz 分片错峰更新，战斗中按 <kbd>I</kbd> 键可随时让 AI 接管本机并按自定义顺序循环体验。`
        : `NPCs draw randomly from ${randomStratCount} active profiles by default; DS41F1214 v3 Legacy remains available in Custom Match for benchmarking. AI brains update staggered at ~7.5 Hz. Press <kbd>I</kbd> in flight to let AI fly and cycle through profiles.`,
      blocks: [
        { type: 'ai-profiles' },
        {
          type: 'callout',
          tone: 'info',
          html: t('aiGuide.footerHtml'),
        },
      ],
    },

    // -----------------------------------------------------------------------
    // 10. Mod Architecture & Active Modules
    // -----------------------------------------------------------------------
    {
      id: 'mods',
      num: '10',
      title: isZh ? '模组系统与当前已加载模组' : 'Mod Architecture & Active Modules',
      lead: isZh
        ? '项目采用统一的模组加载协议：default_modules 为核心默认模组（自动加载且不可禁用），external_modules 为外部扩展模组（可在「模组列表」随时启用/禁用并持久化至浏览器 localStorage）。'
        : 'Everything loads through a unified mod protocol: default_modules are locked core modules, while external_modules can be toggled freely and persist in localStorage.',
      blocks: [
        { type: 'mods-table' },
        {
          type: 'callout',
          tone: 'tip',
          html: isZh
            ? '<strong>关于本百科模组（Mod 15）</strong>：本页面本身就是通过 <code>default_modules/15-game-wiki</code> 以标准 <code>GameModule.wiki</code> 协议注册的默认模组。当你启用或禁用外部模组（例如 <code>Ext1</code> 梗呼号包）后，百科内的呼号池统计与模组表格会自动同步刷新。'
            : '<strong>About Mod 15 (This Wiki)</strong>: This entire page is registered as a standard default module (<code>default_modules/15-game-wiki</code>) via the <code>GameModule.wiki</code> hook. Toggling external mods (like <code>Ext1</code>) automatically refreshes the stats and table above.',
        },
      ],
    },
  ];
}

const AI_CARD_STYLE: Record<string, string> = {
  MAX: 'is-max',
  DS41F1214: 'is-ds41',
  DS41F1214_V3: 'is-ds41',
  GEMINI_NEON: 'is-neon',
  GEMINI_NEON_F2: 'is-neon',
  BVR_SNIPER: 'is-lottery',
  MISSILE_INTERCEPTOR: 'is-interceptor',
  DEFENSIVE_NOTCHER: 'is-defense',
  DECK_HUGGER: 'is-deck',
  FLANKER: 'is-flank',
  RTB_OPPORTUNIST: 'is-rtb',
  TARGET_DRONE: 'is-drone',
};

export function getWikiAiCards(): WikiAiCardData[] {
  const lang = getLanguage();
  const resolved = modRegistry.getResolved();
  const modStrats = resolved.aiStrategies;
  const orderedIds: AIStrategy[] = [...resolved.aiStrategyOrder];

  return orderedIds.map((id) => {
    const modded = modStrats.get(id);
    const inRandomPool = modded
      ? modded.inRandomPool
      : id !== 'DS41F1214_V3' && id !== 'TARGET_DRONE';
    const scansMissiles = modded ? modded.scansMissiles : id === 'MISSILE_INTERCEPTOR';
    const supportsMixedLoadout = modded
      ? Boolean(modded.supportsMixedLoadout ?? id === 'MAX')
      : id === 'MAX';
    const initialVolley = modded
      ? modded.initialVolley
      : id === 'BVR_SNIPER' || id === 'MISSILE_INTERCEPTOR'
        ? 2
        : 1;

    const titleKey = `aiGuide.cards.${id}.title`;
    const badgeKey = `aiGuide.cards.${id}.badge`;
    const descKey = `aiGuide.cards.${id}.descHtml`;
    const rawTitle = t(titleKey);
    const rawBadge = t(badgeKey);
    const rawDesc = t(descKey);

    return {
      id,
      styleClass: AI_CARD_STYLE[id] ?? '',
      title:
        rawTitle !== titleKey
          ? rawTitle
          : modded?.label?.[lang] ?? modded?.label?.zh ?? getStrategyLabel(id),
      badge:
        rawBadge !== badgeKey
          ? rawBadge
          : modded?.badgeText?.[lang] ?? modded?.badgeText?.zh ?? id,
      descHtml:
        rawDesc !== descKey
          ? rawDesc
          : modded?.description?.[lang] ?? modded?.description?.zh ?? '',
      inRandomPool,
      scansMissiles,
      supportsMixedLoadout,
      initialVolley,
    };
  });
}
