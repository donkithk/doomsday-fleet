import { renderSocketPipsHtml } from '../data/crystals';
import { RARITY_META, rollRandomPart } from '../data/parts';
import { RAID_ENTRY_ENERGY, RAID_SORTIE_DURATION_SEC, RAID_TIER_SPECS } from '../data/raids';
import {
  CREW_PERSONALITY_META,
  CREW_RANK_META,
  CREW_ROLE_META,
  addCrewCandidate,
  applyBattleCrewGrowth,
  ensureCrewTraits,
  getUnitPilot
} from '../systems/crew';
import { drawUnit3D } from '../systems/models3d';
import { formatDurationMs } from '../systems/outpost';
import {
  claimRaidReward,
  drawRaidBossBattleEntity,
  formatRaidRewardHtml,
  getRaidById,
  getRaidSyncStatus,
  getRaidTimeLeftMs,
  markRaidDefeatedLocal,
  refreshRaidStatusLocal,
  syncRaidDamage
} from '../systems/raid';
import { SFX } from '../systems/sfx';
import {
  Hooks,
  State,
  addPart,
  addTechExp,
  checkAutoTechLevelUp,
  computeUnitStats,
  createUnit
} from '../systems/state';
import { toast, updateTopHUD } from '../systems/ui';
import type { BattleOptions, Fighter, FleetUnit, UnitClass } from '../types';

/* =========================================================
 * 8. 全螢幕 HTML5 2D Canvas 像素艦隊即時對戰引擎
 * ========================================================= */
interface Star { x: number; y: number; s: number; c: string; v: number; tw: number; }
interface Bokeh { x: number; y: number; r: number; v: number; c: string; }
interface Debris { x: number; y: number; w: number; h: number; v: number; shade: string; }
interface Shockwave { x: number; y: number; r: number; maxR: number; color: string; life: number; maxLife: number; }
type ProjectileFx = 'bullet' | 'rocket' | 'gatling' | 'rail' | 'plasma' | 'torp' | 'grenade';
type BeamFx = 'laser' | 'omega' | 'saber' | 'zap' | 'funnel' | 'pd';
interface Projectile {
  x: number; y: number; vx: number; vy: number; color: string; damage: number;
  team: 'ally' | 'enemy'; attacker: Fighter; target?: Fighter | null; homing: boolean;
  life: number; trail: Array<{ x: number; y: number }>;
  fxKind?: ProjectileFx;
  smokeTick?: number;
}
interface Beam {
  x1: number; y1: number; x2: number; y2: number; color: string; width: number; life: number;
  maxLife?: number;
  fxKind?: BeamFx;
}
interface Particle { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; size: number; color: string; }
interface FloatText { x: number; y: number; txt: string; color: string; life: number; }

let bOverlay!: HTMLElement;
let bCanvas!: HTMLCanvasElement;
let bCtx!: CanvasRenderingContext2D;

const RAID_BOSS_FIGHTER_ID = 'raid_boss_main';

export const Battle = {
  active: false,
  mode: 'sim' as 'sim' | 'explore' | 'raid',
  useMaxPreset: true,
  sourceObjId: null as string | null,
  raidId: null as string | null,
  raidSessionDamage: 0,
  raidPendingSyncDamage: 0,
  raidSyncTimer: 0,
  raidSyncInFlight: false,
  raidSyncPromise: null as Promise<unknown> | null,
  raidNovaTimer: 12,
  raidNovaWarned: false,
  raidDroneTimer: 17,
  level: 1,
  rafId: null as number | null,
  lastTs: 0,
  elapsed: 0,
  shake: 0,
  screenFlash: 0,
  flashColor: '#00e5ff',
  stars: [] as Star[],
  bokeh: [] as Bokeh[],
  debris: [] as Debris[],
  shockwaves: [] as Shockwave[],
  allies: [] as Fighter[],
  enemies: [] as Fighter[],
  projectiles: [] as Projectile[],
  beams: [] as Beam[],
  particles: [] as Particle[],
  floats: [] as FloatText[],
  cdSalvo: 0,
  cdShield: 0,
  finished: false,
  width: 360,
  height: 460
};

export function resizeBattleCanvas(): void {
  const wrap = document.getElementById('battle-canvas-wrap');
  if (!wrap || !bCanvas || !bCtx) return;
  const r = wrap.getBoundingClientRect();
  if (!r.width || !r.height) return;
  // 以清晰像素比率呈現銳利風格
  Battle.width = Math.max(280, Math.floor(r.width));
  Battle.height = Math.max(300, Math.floor(r.height));
  bCanvas.width = Battle.width;
  bCanvas.height = Battle.height;
  bCtx.imageSmoothingEnabled = true;
  Battle.stars = Array.from({ length: 110 }, () => ({
    x: Math.random() * Battle.width,
    y: Math.random() * Battle.height,
    s: Math.random() > 0.82 ? 2 : 1,
    c: Math.random() > 0.8 ? '#6ef2ff' : (Math.random() > 0.5 ? '#dbeafe' : '#637ea8'),
    v: 6 + Math.random() * 28,
    tw: Math.random() * Math.PI * 2
  }));
  // HD-2D 景深光暈微塵 (Bokeh)
  Battle.bokeh = Array.from({ length: 22 }, () => ({
    x: Math.random() * Battle.width,
    y: Math.random() * Battle.height,
    r: 8 + Math.random() * 20,
    v: 4 + Math.random() * 11,
    c: Math.random() > 0.55 ? 'rgba(0, 229, 255, 0.055)' : (Math.random() > 0.5 ? 'rgba(180, 108, 255, 0.06)' : 'rgba(255, 190, 59, 0.04)')
  }));
  // HD-2D 遠景小行星與殘骸視差剪影
  Battle.debris = Array.from({ length: 9 }, () => ({
    x: Math.random() * Battle.width,
    y: Math.random() * Battle.height,
    w: 14 + Math.random() * 22,
    h: 8 + Math.random() * 12,
    v: 2.5 + Math.random() * 5,
    shade: Math.random() > 0.5 ? '#16203a' : '#211938'
  }));
}

function buildMaxPresetFleet(): FleetUnit[] {
  const units: FleetUnit[] = [];
  for (let i = 0; i < 2; i++) {
    units.push(createUnit('capital', `測試主艦 ${i + 1}`, {
      hull: i === 0 ? 'sh_cap_car' : 'sh_cap_drd',
      core: 'sc_fus', engine: i === 0 ? 'se_agv' : 'se_chem', bridge: 'sb_snp',
      weapon1: i === 0 ? 'sw1_rkt' : 'sw1_pls',
      armor: i === 0 ? 'sa_hvy' : 'sa_lgt',
      weapon2: 'sw2_msl'
    }));
  }
  for (let i = 0; i < 8; i++) {
    units.push(createUnit('escort', `測試副艦 ${i + 1}`, {
      hull: ['sh_esc_epc', 'sh_esc_int', 'sh_esc_gun', 'sh_esc_stl', 'sh_esc_std'][i % 5],
      core: 'sc_sml', engine: i % 3 === 0 ? 'se_agv' : 'se_pls', bridge: i % 2 ? 'sb_aeg' : 'sb_std',
      weapon1: i % 4 === 0 ? 'sw1_kin' : (i % 4 === 1 ? 'sw1_gat' : (i % 4 === 2 ? 'sw1_rkt' : 'sw1_las')),
      armor: i % 2 === 0 ? 'sa_lgt' : '',
      weapon2: i % 2 === 0 ? 'sw2_msl' : 'sw2_flk'
    }));
  }
  for (let i = 0; i < 20; i++) {
    units.push(createUnit('bot', `蜂群機 ${i + 1}`, {
      hull: ['bh_hvy', 'bh_ass', 'bh_sni', 'bh_epc', 'bh_std'][i % 5],
      core: 'bc_std',
      engine: ['be_std', 'be_jet', 'be_agv', 'be_std'][i % 4],
      weapon1: i % 5 === 1 ? 'bw1_rkt' : (i % 5 === 3 ? 'bw1_gat' : (i % 3 === 0 ? 'bw1_swd' : (i % 2 === 0 ? 'bw1_lnc' : 'bw1_gun'))),
      armor: i % 3 === 0 ? 'ba_std' : '',
      weapon2: i % 4 === 0 ? 'bw2_rkt' : '',
      gadget: i % 5 === 0 ? 'bg_rep' : ''
    }));
  }
  return units;
}

interface FighterStatsInput {
  hp: number;
  armor?: number;
  damage?: number;
  fireRate?: number;
  range?: number;
  speed?: number;
  evade?: number;
  accuracy?: number;
  crit?: number;
  weaponType?: string;
  subDamage?: number;
  subRate?: number;
  subType?: string | null;
  regen?: number;
  hullColor?: string;
  hullStyle?: string;
  armorColor?: string | null;
  armorStyle?: string | null;
  weaponColor?: string;
  weaponStyle?: string;
  subWeaponColor?: string | null;
  subWeaponStyle?: string | null;
  engineColor?: string;
  engineStyle?: string;
  bridgeColor?: string;
  bridgeStyle?: string;
  coreColor?: string;
  coreStyle?: string;
  gadgetColor?: string | null;
  gadgetStyle?: string | null;
  size?: number;
}

function makeFighter(unit: { id: string; cls: UnitClass; name: string }, st: FighterStatsInput, team: 'ally' | 'enemy', x: number, y: number): Fighter {
  return {
    id: unit.id,
    cls: unit.cls,
    name: unit.name,
    team,
    x, y,
    homeX: x, homeY: y,
    heading: team === 'ally' ? 0 : Math.PI,
    hp: st.hp,
    maxHp: st.hp,
    shield: 0,
    armor: st.armor || 0,
    damage: st.damage || 8,
    fireRate: st.fireRate || 1,
    range: st.range || 160,
    speed: Math.max(12, st.speed || 25),
    evade: st.evade || 0,
    accuracy: st.accuracy || 75,
    crit: st.crit || 8,
    weaponType: st.weaponType || 'laser',
    subDamage: st.subDamage || 0,
    subRate: st.subRate || 0,
    subType: st.subType || null,
    regen: st.regen || 0,
    hullColor: st.hullColor,
    hullStyle: st.hullStyle || '',
    armorColor: st.armorColor,
    armorStyle: st.armorStyle,
    weaponColor: st.weaponColor || '#00e5ff',
    weaponStyle: st.weaponStyle,
    subWeaponColor: st.subWeaponColor,
    subWeaponStyle: st.subWeaponStyle,
    engineColor: st.engineColor,
    engineStyle: st.engineStyle,
    bridgeColor: st.bridgeColor,
    bridgeStyle: st.bridgeStyle,
    coreColor: st.coreColor,
    coreStyle: st.coreStyle,
    gadgetColor: st.gadgetColor,
    gadgetStyle: st.gadgetStyle,
    size: st.size || 1,
    cdMain: Math.random() * 0.6,
    cdSub: 0.4 + Math.random() * 1.1,
    target: null,
    phase: Math.random() * Math.PI * 2,
    alive: true
  };
}

function spawnBattleEntities(sourceUnits: FleetUnit[], enemyLevel: number): void {
  const W = Battle.width;
  const H = Battle.height;
  Battle.allies = [];
  Battle.enemies = [];
  Battle.projectiles = [];
  Battle.beams = [];
  Battle.particles = [];
  Battle.floats = [];
  Battle.shockwaves = [];
  Battle.screenFlash = 0;
  Battle.elapsed = 0;
  Battle.cdSalvo = 0;
  Battle.cdShield = 0;
  Battle.finished = false;

  // 左側我方陣型佈置
  const caps = sourceUnits.filter(u => u.cls === 'capital');
  const escs = sourceUnits.filter(u => u.cls === 'escort');
  const bots = sourceUnits.filter(u => u.cls === 'bot');

  const spawnAlly = (u: FleetUnit, x: number, y: number) => {
    const ratio = Battle.useMaxPreset ? 1.0 : (u.hpRatio === undefined ? 1.0 : u.hpRatio);
    if (ratio <= 0.005) return; // 0 血停擺單位暫時無法出擊
    const st = computeUnitStats(u.cls, u.loadOut, u.loadOutMeta);
    const f = makeFighter(u, st, 'ally', x, y);
    const pilot = Battle.useMaxPreset ? null : getUnitPilot(u.id);
    if (pilot) {
      ensureCrewTraits(pilot);
      const roleMeta = CREW_ROLE_META[pilot.role];
      const matchMult = (roleMeta && roleMeta.matchCls === u.cls) ? 1.15 : 1.0;
      const atkBonus = ((pilot.atk || 0) * matchMult) / 100;
      const defBonus = ((pilot.def || 0) * matchMult) / 100;
      const spdBonus = ((pilot.spd || 0) * matchMult) / 100;
      f.damage = Math.max(1, Math.round(f.damage * (1 + atkBonus)));
      if (f.subDamage > 0) f.subDamage = Math.max(1, Math.round(f.subDamage * (1 + atkBonus)));
      f.armor = Math.round(f.armor + Math.max(1, f.armor * defBonus));
      f.maxHp = Math.round(f.maxHp * (1 + defBonus * 0.4));
      f.speed = Math.round(f.speed * (1 + spdBonus));
      f.personality = pilot.personality;
      f.pilotId = pilot.id;
    }
    f.hp = Math.max(1, Math.round(f.maxHp * ratio));
    Battle.allies.push(f);
  };
  caps.forEach((u, i) => {
    const y = H * (caps.length === 1 ? 0.5 : (i === 0 ? 0.34 : 0.66));
    spawnAlly(u, W * 0.14, y);
  });
  escs.forEach((u, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const rows = Math.ceil(escs.length / 2) || 1;
    const y = H * (0.14 + (row + 0.5) / rows * 0.72);
    spawnAlly(u, W * (0.24 + col * 0.07), y);
  });
  bots.forEach((u, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const rows = Math.ceil(bots.length / 3) || 1;
    const y = H * (0.08 + (row + 0.5) / rows * 0.84);
    spawnAlly(u, W * (0.35 + col * 0.045), y);
  });

  // 右側敵方艦隊（合作 Raid Boss 或一般未知生物艦隊）
  if (Battle.mode === 'raid' && Battle.raidId) {
    const raid = getRaidById(Battle.raidId);
    const spec = RAID_TIER_SPECS[raid?.tier || 1];
    const bossHp = Math.max(1, raid?.hp ?? spec.maxHp);
    const bossMaxHp = Math.max(bossHp, raid?.maxHp ?? spec.maxHp);
    const boss = makeFighter(
      { id: RAID_BOSS_FIGHTER_ID, cls: 'capital', name: raid?.name || spec.name },
      {
        hp: bossMaxHp,
        armor: spec.armor,
        damage: spec.damage,
        fireRate: 0.9,
        range: 290,
        speed: 14,
        evade: 4,
        accuracy: 80,
        crit: 12,
        weaponType: 'heavyLaser',
        subDamage: spec.subDamage,
        subRate: 0.6,
        subType: 'missile',
        hullColor: spec.color,
        hullStyle: 'titan',
        armorColor: '#2c1342',
        weaponColor: spec.accent,
        weaponStyle: 'prism',
        engineColor: spec.color,
        size: 2.05
      },
      'enemy',
      W * 0.72,
      H * 0.50
    );
    boss.hp = bossHp;
    Battle.enemies.push(boss);

    // 護衛無人機群
    for (let i = 0; i < spec.droneCount; i++) {
      const y = H * (0.18 + (i + 0.5) / Math.max(1, spec.droneCount) * 0.64);
      Battle.enemies.push(makeFighter(
        { id: `rd_${i}`, cls: 'bot', name: '深淵護衛機' },
        {
          hp: Math.round(35 + spec.tier * 12),
          armor: 1,
          damage: Math.round(3 + spec.tier * 1.5),
          fireRate: 1.0,
          range: 130,
          speed: 44,
          evade: 10,
          accuracy: 68,
          crit: 4,
          weaponType: 'kinetic',
          hullColor: spec.accent,
          weaponColor: spec.color,
          size: 0.95
        },
        'enemy',
        W * 0.68,
        y
      ));
    }
    return;
  }

  const scaleMult = 0.85 + (enemyLevel - 1) * 0.22;
  const isMax = Battle.useMaxPreset;
  const eCaps = isMax ? 2 : Math.min(2, Math.max(1, Math.floor(caps.length + (enemyLevel >= 3 ? 1 : 0))));
  const eEscs = isMax ? 7 : Math.min(8, Math.max(2, Math.round(escs.length * 0.8 + enemyLevel)));
  const eBots = isMax ? 16 : Math.min(18, Math.max(4, Math.round(bots.length * 0.7 + enemyLevel * 2)));

  for (let i = 0; i < eCaps; i++) {
    const y = H * (eCaps === 1 ? 0.5 : (i === 0 ? 0.34 : 0.66));
    Battle.enemies.push(makeFighter(
      { id: 'ec' + i, cls: 'capital', name: '異星母艦' },
      { hp: Math.round(620 * scaleMult), armor: 10, damage: Math.round(30 * scaleMult), fireRate: 0.75, range: 230, speed: 18, evade: 6, accuracy: 76, crit: 10, weaponType: 'heavyLaser', subDamage: 14, subRate: 0.4, subType: 'missile', hullColor: '#9b2fc9', weaponColor: '#ff3b5c', size: 1 },
      'enemy', W * 0.86, y
    ));
  }
  for (let i = 0; i < eEscs; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const rows = Math.ceil(eEscs / 2) || 1;
    const y = H * (0.14 + (row + 0.5) / rows * 0.72);
    Battle.enemies.push(makeFighter(
      { id: 'ee' + i, cls: 'escort', name: '異星巡洋' },
      { hp: Math.round(150 * scaleMult), armor: 4, damage: Math.round(16 * scaleMult), fireRate: 0.9, range: 195, speed: 30, evade: 12, accuracy: 74, crit: 8, weaponType: 'laser', subDamage: 0, subRate: 0, hullColor: '#c43e7b', weaponColor: '#ff9e00', size: 1 },
      'enemy', W * (0.76 - col * 0.065), y
    ));
  }
  for (let i = 0; i < eBots; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const rows = Math.ceil(eBots / 3) || 1;
    const y = H * (0.09 + (row + 0.5) / rows * 0.82);
    Battle.enemies.push(makeFighter(
      { id: 'eb' + i, cls: 'bot', name: '孢子蜂群' },
      { hp: Math.round(42 * scaleMult), armor: 0, damage: Math.round(7 * scaleMult), fireRate: 1.35, range: 115, speed: 54, evade: 16, accuracy: 72, crit: 6, weaponType: 'kinetic', subDamage: 0, subRate: 0, hullColor: '#ff4d6d', weaponColor: '#ffbe3b', size: 1 },
      'enemy', W * (0.65 - col * 0.04), y
    ));
  }
}

export function startBattle(opts: BattleOptions = {}): void {
  Battle.mode = opts.mode || 'sim';
  Battle.sourceObjId = opts.sourceObjId || null;
  Battle.raidId = opts.raidId || null;
  Battle.raidSessionDamage = 0;
  Battle.raidPendingSyncDamage = 0;
  Battle.raidSyncTimer = 0;
  Battle.raidSyncInFlight = false;
  Battle.raidSyncPromise = null;
  Battle.raidNovaTimer = 11;
  Battle.raidNovaWarned = false;
  Battle.raidDroneTimer = 17;
  Battle.level = opts.level || 1;
  Battle.useMaxPreset = Battle.mode === 'raid'
    ? false
    : (opts.useMaxPreset !== undefined ? opts.useMaxPreset : (Battle.mode === 'sim'));

  bOverlay?.classList.add('active');
  document.getElementById('battle-result-modal')?.classList.remove('active');
  setResultCardTheme('none');
  resizeBattleCanvas();

  const myUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const sourceUnits = Battle.useMaxPreset ? buildMaxPresetFleet() : (myUnits.length ? myUnits : buildMaxPresetFleet());
  spawnBattleEntities(sourceUnits, Battle.level);

  const presetMy = document.getElementById('b-preset-my');
  const presetMax = document.getElementById('b-preset-max');
  const isRaid = Battle.mode === 'raid';
  if (presetMy) {
    presetMy.style.display = isRaid ? 'none' : '';
    presetMy.classList.toggle('primary', !Battle.useMaxPreset);
  }
  if (presetMax) {
    presetMax.style.display = isRaid ? 'none' : '';
    presetMax.classList.toggle('primary', Battle.useMaxPreset);
  }
  const titleEl = document.getElementById('battle-title');
  if (titleEl) {
    if (isRaid && Battle.raidId) {
      const raid = getRaidById(Battle.raidId);
      const spec = RAID_TIER_SPECS[raid?.tier || 1];
      titleEl.textContent = `👹 ${spec.stars} ${raid?.name || '合作 Raid Boss'}`;
    } else {
      titleEl.textContent = Battle.mode === 'explore' ? `⚔ 遭遇未知生物 Lv.${Battle.level}` : '⚔ 像素艦隊即時對戰';
    }
  }
  const logEl = document.getElementById('battle-log');
  if (logEl) {
    logEl.textContent = isRaid
      ? `限時 ${RAID_SORTIE_DURATION_SEC} 秒合作討伐！每 5 秒同步伺服器共享血量與友軍支援`
      : '艦隊接戰中，可使用下方艦長技能支援！';
  }

  Battle.active = true;
  Battle.lastTs = performance.now();
  if (Battle.rafId !== null) cancelAnimationFrame(Battle.rafId);
  Battle.rafId = requestAnimationFrame(battleLoop);
}

function persistFleetDamage(): void {
  if (Battle.useMaxPreset) return; // 滿編模擬測試不影響真實艦隊血量
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  for (const f of Battle.allies) {
    const u = allUnits.find(x => x.id === f.id);
    if (u) {
      u.hpRatio = Math.max(0, Math.min(1, f.alive ? f.hp / (f.maxHp || 1) : 0));
    }
  }
}

export function closeBattle(): void {
  persistFleetDamage();
  if (Battle.mode === 'raid' && Battle.raidId && !Battle.finished && Battle.raidPendingSyncDamage > 0) {
    const flushDmg = Battle.raidPendingSyncDamage;
    Battle.raidPendingSyncDamage = 0;
    void syncRaidDamage(Battle.raidId, flushDmg, true);
  }
  Battle.active = false;
  if (Battle.rafId !== null) cancelAnimationFrame(Battle.rafId);
  bOverlay?.classList.remove('active');
  document.getElementById('battle-result-modal')?.classList.remove('active');
  setResultCardTheme('none');
  document.getElementById('battle-result-modal')?.querySelector('.modal-card')?.scrollTo(0, 0);
  Hooks.updateMapHUD();
  if (State.activeTab === 'battle') {
    Hooks.switchTab('explore');
  } else if (State.activeTab === 'hangar') {
    Hooks.renderHangar();
  }
}

function findTarget(
  u: { x: number; y: number },
  list: Fighter[],
  preferBoss = false,
  targetMode: 'closest' | 'weakest' | 'capital' = 'closest'
): Fighter | null {
  if (preferBoss) {
    const boss = list.find(e => e.alive && e.id === RAID_BOSS_FIGHTER_ID);
    if (boss) return boss;
  }
  const alive = list.filter(e => e.alive);
  if (alive.length === 0) return null;
  if (targetMode === 'weakest') {
    let best = alive[0];
    let bestScore = best.hp / Math.max(1, best.maxHp);
    for (const e of alive) {
      const score = e.hp / Math.max(1, e.maxHp);
      if (score < bestScore) { bestScore = score; best = e; }
    }
    return best;
  }
  if (targetMode === 'capital') {
    const prio = alive.filter(e => e.cls === 'capital');
    const pool = prio.length ? prio : (alive.filter(e => e.cls === 'escort').length ? alive.filter(e => e.cls === 'escort') : alive);
    let best = pool[0];
    let bestD = Math.hypot(best.x - u.x, best.y - u.y);
    for (const e of pool) {
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }
  let best: Fighter | null = null;
  let bestD = Infinity;
  for (const e of alive) {
    const d = Math.hypot(e.x - u.x, e.y - u.y);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

function spawnExplosion(x: number, y: number, color = '#ffbe3b', count = 10): void {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const spd = 25 + Math.random() * 85;
    Battle.particles.push({
      x, y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      life: 0.25 + Math.random() * 0.35,
      maxLife: 0.6,
      size: Math.random() > 0.5 ? 3 : 2,
      color: i % 3 === 0 ? '#ffffff' : (i % 2 === 0 ? color : '#ff3b5c')
    });
  }
}

function applyDamage(target: Fighter, rawDmg: number, attacker: Fighter | null): void {
  if (!target.alive) return;
  // 命中與閃避判定
  const hitChance = Math.max(25, Math.min(98, (attacker ? attacker.accuracy : 95) - target.evade * 0.45));
  if (Math.random() * 100 > hitChance) {
    Battle.floats.push({ x: target.x, y: target.y - 8, txt: 'MISS', color: '#9fb3c8', life: 0.45 });
    return;
  }
  const isCrit = !!(attacker && Math.random() * 100 < attacker.crit);
  let dmg = rawDmg * (isCrit ? 1.65 : 1.0);
  // 裝甲減傷
  const reduce = target.armor / (target.armor + 45);
  dmg = Math.max(2, Math.round(dmg * (1 - reduce)));

  if (target.shield > 0) {
    const absorbed = Math.min(target.shield, dmg);
    target.shield -= absorbed;
    dmg -= absorbed;
  }
  const applied = Math.min(target.hp, Math.max(0, dmg));
  target.hp -= applied;
  if (Battle.mode === 'raid' && target.id === RAID_BOSS_FIGHTER_ID && applied > 0) {
    Battle.raidSessionDamage += applied;
    Battle.raidPendingSyncDamage += applied;
  }
  Battle.floats.push({
    x: target.x + (Math.random() - 0.5) * 6,
    y: target.y - 10,
    txt: isCrit ? `${dmg}!` : `${dmg}`,
    color: isCrit ? '#ffbe3b' : (target.team === 'enemy' ? '#ffffff' : '#ff8ea3'),
    life: 0.45
  });

  if (target.hp <= 0) {
    target.hp = 0;
    target.alive = false;
    SFX.boom();
    spawnExplosion(target.x, target.y, target.hullColor, target.cls === 'capital' ? 28 : (target.cls === 'escort' ? 14 : 7));
    Battle.shockwaves.push({
      x: target.x, y: target.y,
      r: target.cls === 'capital' ? 6 : 3,
      maxR: target.cls === 'capital' ? 62 : (target.cls === 'escort' ? 32 : 16),
      color: target.team === 'enemy' ? '#ff5c9c' : '#00e5ff',
      life: 0.42, maxLife: 0.42
    });
    if (target.cls === 'capital') { Battle.shake = 7; Battle.screenFlash = 0.28; Battle.flashColor = target.team === 'enemy' ? '#ffbe3b' : '#ff3b5c'; }
    else if (target.cls === 'escort') Battle.shake = 2.5;
  }
}

function stepBattle(dt: number): void {
  Battle.elapsed += dt;
  if (Battle.shake > 0) Battle.shake = Math.max(0, Battle.shake - dt * 18);
  if (Battle.screenFlash > 0) Battle.screenFlash = Math.max(0, Battle.screenFlash - dt * 1.4);
  for (const bk of Battle.bokeh) {
    bk.x -= bk.v * dt;
    if (bk.x < -bk.r) { bk.x = Battle.width + bk.r; bk.y = Math.random() * Battle.height; }
  }
  for (const db of Battle.debris) {
    db.x -= db.v * dt;
    if (db.x < -db.w) { db.x = Battle.width + db.w; db.y = Math.random() * Battle.height; }
  }
  for (let i = Battle.shockwaves.length - 1; i >= 0; i--) {
    const sw = Battle.shockwaves[i];
    sw.life -= dt;
    sw.r = sw.maxR * (1 - Math.max(0, sw.life / sw.maxLife));
    if (sw.life <= 0) Battle.shockwaves.splice(i, 1);
  }
  if (Battle.cdSalvo > 0) Battle.cdSalvo = Math.max(0, Battle.cdSalvo - dt);
  if (Battle.cdShield > 0) Battle.cdShield = Math.max(0, Battle.cdShield - dt);

  // 星塵捲動
  for (const st of Battle.stars) {
    st.x -= st.v * dt;
    if (st.x < 0) { st.x = Battle.width; st.y = Math.random() * Battle.height; }
  }

  const updateTeam = (team: Fighter[], foes: Fighter[]) => {
    for (const u of team) {
      if (!u.alive) continue;
      if (u.regen > 0 && u.hp < u.maxHp) u.hp = Math.min(u.maxHp, u.hp + u.regen * dt);
      const ai = u.personality ? CREW_PERSONALITY_META[u.personality] : null;
      const preferBoss = Battle.mode === 'raid' && u.team === 'ally' && u.cls !== 'bot';
      if (!u.target || !u.target.alive) {
        u.target = findTarget(u, foes, preferBoss, ai ? ai.targetMode : 'closest');
      }
      const t = u.target;
      if (!t) continue;

      const dx = t.x - u.x;
      const dy = t.y - u.y;
      const dist = Math.hypot(dx, dy) || 1;
      const effRange = t.id === RAID_BOSS_FIGHTER_ID ? u.range + 65 : u.range;
      const isMelee = u.weaponType === 'melee' || u.weaponStyle === 'saber';
      const baseRangeFactor = isMelee ? 0.55 : (ai ? ai.rangeFactor : 0.88);
      const desiredDist = Math.max(36, effRange * baseRangeFactor);

      // 平滑轉向目標（主艦保持穩重斜角，副艦與機械人靈活瞄準）
      let aimAngle = Math.atan2(dy, dx);
      if (u.cls === 'capital') {
        const baseDir = u.team === 'ally' ? 0 : Math.PI;
        let off = aimAngle - baseDir;
        while (off > Math.PI) off -= Math.PI * 2;
        while (off < -Math.PI) off += Math.PI * 2;
        aimAngle = baseDir + Math.max(-0.42, Math.min(0.42, off));
      }
      let hDiff = aimAngle - u.heading;
      while (hDiff > Math.PI) hDiff -= Math.PI * 2;
      while (hDiff < -Math.PI) hDiff += Math.PI * 2;
      u.heading += hDiff * Math.min(1, dt * (u.cls === 'capital' ? 3.5 : 7.5));

      // 性格影響陣型移動（勇猛／狂熱前壓近戰；膽小／謹慎／狙擊拉開距離或低血後撤）
      const moveSpd = u.speed * 0.9 * (ai ? ai.moveSpeedMult : 1);
      const hpRatio = u.hp / Math.max(1, u.maxHp);
      const wantsRetreat = !!(ai && ai.retreatHpRatio > 0 && hpRatio < ai.retreatHpRatio && dist < effRange * 1.18);
      if (wantsRetreat) {
        u.x -= (dx / dist) * moveSpd * Math.max(0.65, ai.retreatSpeedMult) * dt;
        u.y += Math.sin(Battle.elapsed * 3.1 + u.phase) * 14 * dt;
      } else if (dist > desiredDist) {
        u.x += (dx / dist) * moveSpd * dt;
        u.y += (dy / dist) * moveSpd * dt;
      } else if (dist < desiredDist * 0.65 && (u.cls !== 'bot' || (ai && ai.retreatSpeedMult >= 0.9))) {
        const backMult = ai ? ai.retreatSpeedMult : 0.45;
        if (backMult > 0) {
          u.x -= (dx / dist) * moveSpd * backMult * dt;
        }
      }
      // 微幅擺動避免重疊僵直
      u.y += Math.sin(Battle.elapsed * 2.2 + u.phase) * 10 * dt;
      u.x = Math.max(18, Math.min(Battle.width - 18, u.x));
      u.y = Math.max(30, Math.min(Battle.height - 20, u.y));

      // 主武器開火（勇猛／狂熱近距與主砲更積極；膽小／狙擊偏向遠距副武）
      u.cdMain -= dt;
      if (u.cdMain <= 0 && dist <= effRange * 1.15) {
        const mainRate = u.fireRate * (ai ? ai.mainRateMult : 1);
        u.cdMain = Math.max(0.22, 1 / Math.max(0.2, mainRate));
        const ws = u.weaponStyle || '';
        if (ws === 'rocket_pod' || ws === 'bazooka' || u.weaponType === 'rocket') {
          // 實體火箭彈（多管火箭巢 2 發齊射 / 肩扛火箭筒 1 發重型火箭）
          const salvo = ws === 'rocket_pod' ? 2 : 1;
          if (Math.random() < 0.45) SFX.missile();
          for (let k = 0; k < salvo; k++) {
            const spread = salvo === 2 ? (k === 0 ? -0.11 : 0.11) : (Math.random() - 0.5) * 0.05;
            const ang = Math.atan2(dy, dx) + spread;
            const spd = ws === 'bazooka' ? 215 : 225;
            Battle.projectiles.push({
              x: u.x + Math.cos(ang) * 8,
              y: u.y + Math.sin(ang) * 8,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd,
              color: u.weaponColor || '#ff6b35',
              damage: salvo === 2 ? Math.round(u.damage * 0.56) : u.damage,
              team: u.team,
              attacker: u,
              target: t,
              homing: false,
              life: 1.9,
              trail: [],
              fxKind: 'rocket',
              smokeTick: 0
            });
          }
        } else if (ws === 'gatling' || ws === 'bot_gatling') {
          // 旋轉格林機砲：3 連發散射黃銅曳光彈雨
          for (let k = 0; k < 3; k++) {
            const spread = (k - 1) * 0.08 + (Math.random() - 0.5) * 0.05;
            const ang = Math.atan2(dy, dx) + spread;
            const spd = 335 + k * 22;
            Battle.projectiles.push({
              x: u.x + Math.cos(ang) * (5 + k * 4),
              y: u.y + Math.sin(ang) * (5 + k * 4),
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd,
              color: '#ffe066',
              damage: Math.max(1, Math.round(u.damage * 0.36)),
              team: u.team,
              attacker: u,
              homing: false,
              life: 1.15,
              trail: [],
              fxKind: 'gatling'
            });
          }
        } else if (ws === 'rail') {
          // 磁軌實彈主砲：超高速金色穿甲長釘彈
          const ang = Math.atan2(dy, dx);
          const spd = 430;
          Battle.projectiles.push({
            x: u.x + Math.cos(ang) * 10,
            y: u.y + Math.sin(ang) * 10,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            color: u.weaponColor || '#ffd166',
            damage: u.damage,
            team: u.team,
            attacker: u,
            homing: false,
            life: 1.25,
            trail: [],
            fxKind: 'rail'
          });
          if (Math.random() < 0.35) SFX.laser();
        } else if (ws === 'plasma') {
          // 超重型離子巨砲：脈動電漿球彈
          const ang = Math.atan2(dy, dx);
          const spd = 250;
          Battle.projectiles.push({
            x: u.x + Math.cos(ang) * 9,
            y: u.y + Math.sin(ang) * 9,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            color: u.weaponColor || '#ff4d6d',
            damage: u.damage,
            team: u.team,
            attacker: u,
            homing: false,
            life: 1.8,
            trail: [],
            fxKind: 'plasma'
          });
          if (Math.random() < 0.35) SFX.laser();
        } else if (ws === 'saber' || u.weaponType === 'melee') {
          // 近戰光束刀：目標處揮出半月形弧光刀氣
          Battle.beams.push({
            x1: u.x, y1: u.y, x2: t.x, y2: t.y,
            color: u.weaponColor || '#ff3b5c',
            width: 3.0,
            life: 0.22,
            maxLife: 0.22,
            fxKind: 'saber'
          });
          applyDamage(t, u.damage, u);
          spawnExplosion(t.x, t.y, u.weaponColor || '#ff3b5c', 5);
          if (Math.random() < 0.35) SFX.laser();
        } else if (u.weaponType === 'laser' || u.weaponType === 'heavyLaser') {
          const isOmega = ws === 'omega';
          const beamLife = isOmega ? 0.24 : 0.14;
          Battle.beams.push({
            x1: u.x, y1: u.y, x2: t.x, y2: t.y,
            color: u.weaponColor || '#00e5ff',
            width: isOmega ? 4.4 : (u.weaponType === 'heavyLaser' ? 3 : 1.6),
            life: beamLife,
            maxLife: beamLife,
            fxKind: isOmega ? 'omega' : 'laser'
          });
          applyDamage(t, u.damage, u);
          if (Math.random() < 0.35) SFX.laser();
        } else {
          const spd = 295;
          Battle.projectiles.push({
            x: u.x, y: u.y,
            vx: (dx / dist) * spd,
            vy: (dy / dist) * spd,
            color: u.weaponColor || '#00e5ff',
            damage: u.damage,
            team: u.team,
            attacker: u,
            homing: false,
            life: 1.5,
            trail: [],
            fxKind: 'bullet'
          });
        }
      }

      // 副武器 & 浮游感應砲 (追蹤飛彈 / 魚雷 / 榴彈 / 電弧 / 浮游砲 / 防空；膽小／謹慎／狙擊更愛用遠程副武)
      if (u.subDamage > 0 && u.subRate > 0) {
        u.cdSub -= dt;
        const subRangeMult = ai ? ai.subRangeMult : 1.35;
        if (u.cdSub <= 0 && dist <= u.range * subRangeMult) {
          const subRate = u.subRate * (ai ? ai.subRateMult : 1);
          u.cdSub = Math.max(0.26, 1 / Math.max(0.15, subRate));
          const sws = u.subWeaponStyle || '';
          const gs = u.gadgetStyle || '';
          if (u.subType === 'missile') {
            if (Math.random() < 0.32) SFX.missile();
            const isTorp = sws === 'torp';
            const isGren = sws === 'grenade';
            Battle.projectiles.push({
              x: u.x, y: u.y,
              vx: (u.team === 'ally' ? (isTorp ? 120 : 95) : (isTorp ? -120 : -95)),
              vy: (Math.random() - 0.5) * (isGren ? 170 : 135),
              color: u.subWeaponColor || (isTorp ? '#ff5d8f' : (isGren ? '#ff9f1c' : '#ffbe3b')),
              damage: u.subDamage,
              team: u.team,
              attacker: u,
              target: t,
              homing: !isGren,
              life: isTorp ? 3.0 : 2.5,
              trail: [],
              fxKind: isTorp ? 'torp' : (isGren ? 'grenade' : 'rocket'),
              smokeTick: 0
            });
          } else if (sws === 'zap') {
            Battle.beams.push({
              x1: u.x, y1: u.y, x2: t.x, y2: t.y,
              color: u.subWeaponColor || '#64dfdf',
              width: 1.8,
              life: 0.16,
              maxLife: 0.16,
              fxKind: 'zap'
            });
            applyDamage(t, u.subDamage, u);
          } else if (gs === 'funnels') {
            const fOffX = (u.team === 'ally' ? 14 : -14) + Math.cos(Battle.elapsed * 3 + u.phase) * 8;
            const fOffY = Math.sin(Battle.elapsed * 3.6 + u.phase) * 16;
            Battle.beams.push({
              x1: u.x + fOffX, y1: u.y + fOffY, x2: t.x, y2: t.y,
              color: u.gadgetColor || '#5eead4',
              width: 1.6,
              life: 0.15,
              maxLife: 0.15,
              fxKind: 'funnel'
            });
            applyDamage(t, u.subDamage, u);
          } else {
            Battle.beams.push({
              x1: u.x, y1: u.y, x2: t.x, y2: t.y,
              color: sws === 'sub_laser' ? (u.subWeaponColor || '#5eead4') : '#a8dadc',
              width: sws === 'sub_laser' ? 1.5 : 1.0,
              life: 0.1,
              maxLife: 0.1,
              fxKind: 'pd'
            });
            applyDamage(t, u.subDamage, u);
          }
        }
      }
    }
  };

  updateTeam(Battle.allies, Battle.enemies);
  updateTeam(Battle.enemies, Battle.allies);

  // 投射物、實體火箭煙跡與命中爆風
  for (let i = Battle.projectiles.length - 1; i >= 0; i--) {
    const p = Battle.projectiles[i];
    p.life -= dt;
    const fx = p.fxKind || (p.homing ? 'rocket' : 'bullet');
    if (p.homing) {
      if (!p.target || !p.target.alive) {
        p.target = findTarget(p, p.team === 'ally' ? Battle.enemies : Battle.allies);
      }
      if (p.target) {
        const dx = p.target.x - p.x;
        const dy = p.target.y - p.y;
        const d = Math.hypot(dx, dy) || 1;
        const spd = fx === 'torp' ? 185 : 220;
        p.vx += ((dx / d) * spd - p.vx) * 5 * dt;
        p.vy += ((dy / d) * spd - p.vy) * 5 * dt;
      }
    } else if (fx === 'grenade' && p.target && p.target.alive) {
      const dx = p.target.x - p.x;
      const dy = p.target.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      p.vx += ((dx / d) * 210 - p.vx) * 2.2 * dt;
      p.vy += ((dy / d) * 210 - p.vy) * 2.2 * dt;
    }

    if (fx === 'rocket' || fx === 'torp' || fx === 'rail' || fx === 'plasma' || fx === 'grenade') {
      p.trail.push({ x: p.x, y: p.y });
      const maxTrail = fx === 'rocket' || fx === 'torp' ? 9 : 5;
      if (p.trail.length > maxTrail) p.trail.shift();
    }
    if (fx === 'rocket' || fx === 'grenade') {
      p.smokeTick = (p.smokeTick || 0) + dt;
      if (p.smokeTick >= 0.045) {
        p.smokeTick = 0;
        Battle.particles.push({
          x: p.x - p.vx * 0.015,
          y: p.y - p.vy * 0.015,
          vx: (Math.random() - 0.5) * 14,
          vy: (Math.random() - 0.5) * 14,
          life: 0.28,
          maxLife: 0.28,
          size: fx === 'rocket' ? 2.8 : 2.2,
          color: Math.random() > 0.35 ? 'rgba(215, 224, 236, 0.72)' : '#ff9f1c'
        });
      }
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;

    let hit = false;
    const foes = p.team === 'ally' ? Battle.enemies : Battle.allies;
    for (const f of foes) {
      if (!f.alive) continue;
      const r = f.id === RAID_BOSS_FIGHTER_ID ? 56 : (f.cls === 'capital' ? 17 : (f.cls === 'escort' ? 10 : 6));
      if (Math.hypot(p.x - f.x, p.y - f.y) <= r) {
        applyDamage(f, p.damage, p.attacker);
        const burstN = (fx === 'rocket' || fx === 'torp' || fx === 'plasma') ? 9 : (fx === 'grenade' ? 7 : 3);
        spawnExplosion(p.x, p.y, fx === 'rocket' ? '#ff7b25' : p.color, burstN);
        if (fx === 'rocket' || fx === 'torp' || fx === 'plasma' || fx === 'grenade') {
          Battle.shockwaves.push({
            x: p.x, y: p.y,
            r: 3,
            maxR: fx === 'torp' ? 26 : (fx === 'plasma' ? 20 : 17),
            color: fx === 'rocket' ? '#ff8c38' : p.color,
            life: 0.26,
            maxLife: 0.26
          });
        }
        hit = true;
        break;
      }
    }
    if (hit || p.life <= 0 || p.x < -10 || p.x > Battle.width + 10) {
      Battle.projectiles.splice(i, 1);
    }
  }

  for (let i = Battle.beams.length - 1; i >= 0; i--) {
    Battle.beams[i].life -= dt;
    if (Battle.beams[i].life <= 0) Battle.beams.splice(i, 1);
  }
  for (let i = Battle.particles.length - 1; i >= 0; i--) {
    const pt = Battle.particles[i];
    pt.x += pt.vx * dt; pt.y += pt.vy * dt;
    pt.vx *= 0.94; pt.vy *= 0.94;
    pt.life -= dt;
    if (pt.life <= 0) Battle.particles.splice(i, 1);
  }
  for (let i = Battle.floats.length - 1; i >= 0; i--) {
    Battle.floats[i].y -= 24 * dt;
    Battle.floats[i].life -= dt;
    if (Battle.floats[i].life <= 0) Battle.floats.splice(i, 1);
  }

  // 合作 Raid Boss 專屬機制（蓄力全體重砲、護衛機增援、每 5 秒同步共享血量與友軍軌道支援光束）
  if (Battle.mode === 'raid' && Battle.raidId && !Battle.finished) {
    const raid = getRaidById(Battle.raidId);
    const boss = Battle.enemies.find(e => e.id === RAID_BOSS_FIGHTER_ID);
    if (raid && boss && boss.alive) {
      const spec = RAID_TIER_SPECS[raid.tier];

      // 1. Boss 蓄力暗物質重砲（每 14 秒一次）
      Battle.raidNovaTimer -= dt;
      if (Battle.raidNovaTimer <= 2.4 && !Battle.raidNovaWarned) {
        Battle.raidNovaWarned = true;
        const logEl = document.getElementById('battle-log');
        if (logEl) logEl.textContent = `⚠ 警報：${boss.name} 暗物質主砲蓄力中！建議展開護盾！`;
        Battle.shockwaves.push({
          x: boss.x, y: boss.y, r: 8, maxR: 72,
          color: spec.color, life: 0.7, maxLife: 0.7
        });
      }
      if (Battle.raidNovaTimer <= 0) {
        Battle.raidNovaTimer = 14;
        Battle.raidNovaWarned = false;
        const targets = Battle.allies.filter(u => u.alive).slice(0, 3);
        if (targets.length > 0) {
          SFX.salvo();
          Battle.shake = 5;
          Battle.screenFlash = 0.24;
          Battle.flashColor = spec.color;
          for (const al of targets) {
            Battle.beams.push({ x1: boss.x, y1: boss.y, x2: al.x, y2: al.y, color: spec.color, width: 5, life: 0.34 });
            applyDamage(al, spec.novaDamage, boss);
            spawnExplosion(al.x, al.y, spec.accent, 8);
          }
        }
      }

      // 2. 護衛機週期增援
      Battle.raidDroneTimer -= dt;
      if (Battle.raidDroneTimer <= 0) {
        Battle.raidDroneTimer = 18;
        const aliveDrones = Battle.enemies.filter(e => e.alive && e.id !== RAID_BOSS_FIGHTER_ID).length;
        const toAdd = Math.min(2, Math.max(0, spec.droneCount - aliveDrones));
        for (let k = 0; k < toAdd; k++) {
          Battle.enemies.push(makeFighter(
            { id: `rd_${Date.now()}_${k}`, cls: 'bot', name: '深淵護衛機' },
            {
              hp: Math.round(55 + spec.tier * 25),
              armor: 2,
              damage: Math.round(8 + spec.tier * 3),
              fireRate: 1.2,
              range: 130,
              speed: 50,
              evade: 14,
              accuracy: 72,
              crit: 6,
              weaponType: 'kinetic',
              hullColor: spec.accent,
              weaponColor: spec.color,
              size: 0.95
            },
            'enemy',
            boss.x - 32,
            boss.y + (k === 0 ? -46 : 46)
          ));
        }
      }

      // 3. 每 5 秒與伺服器原子同步共享血量＋演出友軍軌道支援光束
      Battle.raidSyncTimer += dt;
      if (Battle.raidSyncTimer >= 5 && !Battle.raidSyncInFlight) {
        Battle.raidSyncTimer = 0;
        Battle.raidSyncInFlight = true;
        const sendDmg = Battle.raidPendingSyncDamage;
        Battle.raidPendingSyncDamage = 0;
        const p = syncRaidDamage(raid.id, sendDmg, false).then(res => {
          Battle.raidSyncInFlight = false;
          Battle.raidSyncPromise = null;
          if (!res) {
            Battle.raidPendingSyncDamage += sendDmg;
            return null;
          }
          if (!res.syncedCloud && getRaidSyncStatus().status === 'error') {
            Battle.raidPendingSyncDamage += sendDmg;
          }
          if (!Battle.active || Battle.finished) return res;
          if (res.syncedCloud || res.hp <= 0) {
            boss.hp = Math.min(boss.hp, res.hp);
          }
          if (res.externalAllyDamage > 0) {
            SFX.shield();
            Battle.beams.push({ x1: boss.x - 18, y1: 12, x2: boss.x - 6, y2: boss.y, color: '#00e5ff', width: 5, life: 0.42 });
            Battle.beams.push({ x1: boss.x + 18, y1: 12, x2: boss.x + 6, y2: boss.y, color: '#ffbe3b', width: 4, life: 0.42 });
            spawnExplosion(boss.x, boss.y, '#00e5ff', 14);
            Battle.floats.push({
              x: boss.x, y: boss.y - 36,
              txt: `🛰 友軍支援 -${res.externalAllyDamage}`,
              color: '#00e5ff',
              life: 1.1
            });
            const logEl = document.getElementById('battle-log');
            if (logEl) logEl.textContent = `🛰 友軍軌道支援命中！共計 ${res.totalPlayers} 支艦隊聯手集火中`;
          }
          if (res.status === 'defeated' || (res.syncedCloud && res.hp <= 0)) {
            boss.hp = 0;
            boss.alive = false;
            Battle.finished = true;
            void finishRaidSortie('defeated');
          } else if (res.status === 'expired') {
            Battle.finished = true;
            void finishRaidSortie('raid_expired');
          }
          return res;
        }).catch(() => {
          Battle.raidSyncInFlight = false;
          Battle.raidSyncPromise = null;
          Battle.raidPendingSyncDamage += sendDmg;
          return null;
        });
        Battle.raidSyncPromise = p;
      }
    }

    // 勝負／60 秒出擊時限／10 分鐘 Boss 撤離判定
    const aAliveRaid = Battle.allies.filter(u => u.alive).length;
    if (raid) refreshRaidStatusLocal(raid);
    if (!boss || !boss.alive || boss.hp <= 0) {
      Battle.finished = true;
      void finishRaidSortie('defeated');
    } else if (raid && raid.status === 'expired') {
      Battle.finished = true;
      void finishRaidSortie('raid_expired');
    } else if (Battle.elapsed >= RAID_SORTIE_DURATION_SEC) {
      Battle.finished = true;
      void finishRaidSortie('timeout_60s');
    } else if (aAliveRaid === 0) {
      Battle.finished = true;
      void finishRaidSortie('wiped');
    }
    return;
  }

  // 一般戰鬥勝負判定
  const aAlive = Battle.allies.filter(u => u.alive).length;
  const eAlive = Battle.enemies.filter(u => u.alive).length;
  if (!Battle.finished && (aAlive === 0 || eAlive === 0)) {
    Battle.finished = true;
    showBattleResult(aAlive > 0);
  }
}

function renderBattle(): void {
  const ctx = bCtx;
  const W = Battle.width, H = Battle.height;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if (Battle.shake > 0) {
    ctx.translate((Math.random() - 0.5) * Battle.shake * 2, (Math.random() - 0.5) * Battle.shake * 2);
  }

  // 45° 斜視戰場相機投影（與探索星圖統一視感）
  const BATTLE_PITCH = 45;
  const pitchRad = BATTLE_PITCH * Math.PI / 180;
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);
  const cx = W * 0.5;
  const cy = H * 0.56;
  const D = Math.max(360, H * 1.38);

  const projBattle = (bx: number, by: number, bz = 0): { sx: number; sy: number; s: number } => {
    const dx = (bx - W * 0.5) * 0.80;
    const dy = (by - H * 0.5) * 0.96;
    const denom = Math.max(0.45, 1 - (dy * sinP + bz * cosP) / D);
    const s = 1 / denom;
    return {
      sx: cx + dx * s,
      sy: cy + (dy * cosP - bz * sinP) * s,
      s,
    };
  };

  // 1. 深空星空與星雲漸層背景（上方留出星空地平線）
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0, '#02040d');
  bgGrad.addColorStop(0.28, '#070f28');
  bgGrad.addColorStop(0.65, '#0b1433');
  bgGrad.addColorStop(1, '#140c29');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // 雙側星雲柔光體積霧（左我方青藍 ↔ 右敵方暮紫）
  const leftNeb = ctx.createRadialGradient(W * 0.16, H * 0.34, 10, W * 0.16, H * 0.34, W * 0.55);
  leftNeb.addColorStop(0, 'rgba(0, 195, 255, 0.20)');
  leftNeb.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftNeb; ctx.fillRect(0, 0, W, H);

  const rightNeb = ctx.createRadialGradient(W * 0.86, H * 0.38, 10, W * 0.86, H * 0.38, W * 0.55);
  rightNeb.addColorStop(0, 'rgba(180, 60, 255, 0.24)');
  rightNeb.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = rightNeb; ctx.fillRect(0, 0, W, H);

  // 1b. 遠景巨型行星 + 光環 + 銀河塵帶（景深層次）
  {
    const pr = Math.min(W, H) * 0.30;
    const pcx = W * 0.80, pcy = H * 0.15;
    // 銀河塵帶
    ctx.save();
    ctx.translate(W * 0.5, H * 0.2);
    ctx.rotate(-0.38);
    const dust = ctx.createLinearGradient(0, -H * 0.12, 0, H * 0.12);
    dust.addColorStop(0, 'rgba(120,150,255,0)');
    dust.addColorStop(0.5, 'rgba(150,170,255,0.09)');
    dust.addColorStop(1, 'rgba(120,150,255,0)');
    ctx.fillStyle = dust;
    ctx.fillRect(-W, -H * 0.12, W * 2, H * 0.24);
    ctx.restore();
    // 行星本體（左上受光，右下陰影）
    const pg = ctx.createRadialGradient(pcx - pr * 0.4, pcy - pr * 0.4, pr * 0.1, pcx, pcy, pr);
    pg.addColorStop(0, '#8f6bd8');
    pg.addColorStop(0.45, '#4a2f8f');
    pg.addColorStop(0.85, '#160d38');
    pg.addColorStop(1, '#070415');
    ctx.fillStyle = pg;
    ctx.beginPath(); ctx.arc(pcx, pcy, pr, 0, Math.PI * 2); ctx.fill();
    // 大氣邊緣光
    const ag = ctx.createRadialGradient(pcx, pcy, pr * 0.92, pcx, pcy, pr * 1.12);
    ag.addColorStop(0, 'rgba(160,120,255,0.38)');
    ag.addColorStop(1, 'rgba(160,120,255,0)');
    ctx.fillStyle = ag;
    ctx.beginPath(); ctx.arc(pcx, pcy, pr * 1.12, 0, Math.PI * 2); ctx.fill();
    // 行星環（前後兩段）
    ctx.save();
    ctx.translate(pcx, pcy);
    ctx.rotate(-0.32);
    ctx.scale(1, 0.26);
    for (const [rr, a, lw] of [[1.55, 0.30, pr * 0.10], [1.78, 0.18, pr * 0.05]] as Array<[number, number, number]>) {
      ctx.strokeStyle = `rgba(210,190,255,${a})`;
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.arc(0, 0, pr * rr, Math.PI, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
    // 遠方小月亮
    ctx.fillStyle = 'rgba(120,200,255,0.55)';
    ctx.beginPath(); ctx.arc(W * 0.12, H * 0.10, Math.max(4, pr * 0.10), 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,20,0.45)';
    ctx.beginPath(); ctx.arc(W * 0.12 + 2, H * 0.10 + 2, Math.max(4, pr * 0.10), 0, Math.PI * 2); ctx.fill();
  }

  // 2. 遠景視差小行星 / 殘骸剪影
  for (const db of Battle.debris) {
    ctx.fillStyle = db.shade;
    ctx.fillRect(Math.round(db.x), Math.round(db.y * 0.35), Math.round(db.w), Math.round(db.h * 0.8));
    ctx.fillStyle = 'rgba(0, 229, 255, 0.14)';
    ctx.fillRect(Math.round(db.x), Math.round(db.y * 0.35), Math.round(db.w), 1);
  }

  // 3. 多層閃爍星空
  for (const st of Battle.stars) {
    const a = 0.45 + 0.55 * Math.sin(Battle.elapsed * 3 + st.tw);
    ctx.globalAlpha = a;
    ctx.fillStyle = st.c;
    ctx.beginPath();
    ctx.arc(st.x, st.y, st.s * 0.75, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 4. HD-2D 45° 傾斜戰術全息格網地面（與探索星圖呼應）
  const topLeft = projBattle(-W * 0.12, -H * 0.08, 0);
  const horizonY = Math.max(24, topLeft.sy);
  const floorGrad = ctx.createLinearGradient(0, horizonY, 0, H);
  floorGrad.addColorStop(0, 'rgba(8, 20, 48, 0.12)');
  floorGrad.addColorStop(0.25, 'rgba(10, 24, 58, 0.42)');
  floorGrad.addColorStop(1, 'rgba(8, 16, 40, 0.68)');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, horizonY, W, H - horizonY);

  // 星空地平線微光帶
  const hGlow = ctx.createLinearGradient(0, horizonY - 12, 0, horizonY + 26);
  hGlow.addColorStop(0, 'rgba(0, 229, 255, 0)');
  hGlow.addColorStop(0.45, 'rgba(0, 229, 255, 0.22)');
  hGlow.addColorStop(1, 'rgba(0, 229, 255, 0)');
  ctx.fillStyle = hGlow;
  ctx.fillRect(0, horizonY - 12, W, 38);

  // 透視經緯戰術線（隨星塵緩慢捲動增添太空巡航動感）
  const scrollX = (Battle.elapsed * 22) % (W * 0.125);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0, 229, 255, 0.14)';
  ctx.beginPath();
  for (let i = -1; i <= 9; i++) {
    const gx = i * (W * 0.125) - scrollX;
    const pTop = projBattle(gx, -H * 0.08, 0);
    const pBot = projBattle(gx, H * 1.12, 0);
    ctx.moveTo(pTop.sx, pTop.sy);
    ctx.lineTo(pBot.sx, pBot.sy);
  }
  for (let j = 0; j <= 8; j++) {
    const gy = -H * 0.06 + j * (H * 0.145);
    const pL = projBattle(-W * 0.18, gy, 0);
    const pR = projBattle(W * 1.18, gy, 0);
    ctx.moveTo(pL.sx, pL.sy);
    ctx.lineTo(pR.sx, pR.sy);
  }
  ctx.stroke();

  // 中央交戰分界線（淡淡青紫光帶）
  const midTop = projBattle(W * 0.5, -H * 0.06, 0);
  const midBot = projBattle(W * 0.5, H * 1.1, 0);
  ctx.strokeStyle = 'rgba(180, 108, 255, 0.22)';
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(midTop.sx, midTop.sy);
  ctx.lineTo(midBot.sx, midBot.sy);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // 5. HD-2D 景深柔焦光斑 (Bokeh Motes)
  for (const bk of Battle.bokeh) {
    const g = ctx.createRadialGradient(bk.x, bk.y, 1, bk.x, bk.y, bk.r);
    g.addColorStop(0, bk.c);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(bk.x, bk.y, bk.r, 0, Math.PI * 2); ctx.fill();
  }

  // 6. 體積光暈底層（引擎尾光 + 異星生物能量場 + 45° 衝擊波）
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const u of Battle.allies) {
    if (!u.alive) continue;
    const p = projBattle(u.x, u.y, u.cls === 'capital' ? 10 : 8);
    const gr = (u.cls === 'capital' ? 28 : (u.cls === 'escort' ? 15 : 8)) * p.s;
    const g = ctx.createRadialGradient(p.sx, p.sy, 1, p.sx, p.sy, gr);
    g.addColorStop(0, u.shield > 0 ? 'rgba(0, 229, 255, 0.34)' : 'rgba(0, 229, 255, 0.20)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(p.sx, p.sy, gr, 0, Math.PI * 2); ctx.fill();
  }
  for (const u of Battle.enemies) {
    if (!u.alive) continue;
    const p = projBattle(u.x, u.y, u.cls === 'capital' ? 10 : 8);
    const gr = (u.cls === 'capital' ? 30 : (u.cls === 'escort' ? 15 : 8)) * p.s;
    const g = ctx.createRadialGradient(p.sx, p.sy, 1, p.sx, p.sy, gr);
    g.addColorStop(0, 'rgba(255, 59, 130, 0.24)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(p.sx, p.sy, gr, 0, Math.PI * 2); ctx.fill();
  }

  // 45° 斜視爆炸衝擊波橢圓光環
  for (const sw of Battle.shockwaves) {
    const p = projBattle(sw.x, sw.y, 6);
    const a = Math.max(0, sw.life / sw.maxLife);
    ctx.strokeStyle = sw.color;
    ctx.globalAlpha = a * 0.78;
    ctx.lineWidth = (1.8 + a * 2) * p.s;
    const rx = sw.r * p.s * 0.85;
    const ry = rx * cosP;
    ctx.beginPath();
    ctx.ellipse(p.sx, p.sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // 7. 依深度（遠 → 近）繪製全部 3D 戰鬥單位（支援所有換裝部件造型）
  const renderList: Fighter[] = [];
  for (const u of Battle.allies) if (u.alive) renderList.push(u);
  for (const u of Battle.enemies) if (u.alive) renderList.push(u);
  renderList.sort((a, b) => a.y - b.y);

  for (const u of renderList) {
    const floorP = projBattle(u.x, u.y, 0);
    if (u.id === RAID_BOSS_FIGHTER_ID && Battle.mode === 'raid') {
      const raid = Battle.raidId ? getRaidById(Battle.raidId) : null;
      const tier = raid?.tier || 2;
      const spec = RAID_TIER_SPECS[tier];
      const bossScale = (tier === 3 ? 2.15 : (tier === 2 ? 1.98 : 1.82)) * floorP.s;
      drawRaidBossBattleEntity(
        ctx,
        floorP.sx,
        floorP.sy,
        bossScale,
        Battle.elapsed + u.phase,
        tier,
        u.hp / Math.max(1, u.maxHp),
        `${spec.stars} ${u.name}`
      );
      continue;
    }

    const isAlly = u.team === 'ally';
    const baseScale = u.cls === 'capital'
      ? (isAlly ? 0.92 : 0.95)
      : (u.cls === 'escort' ? 0.72 : (isAlly ? 0.50 : 0.58));
    const unitScale = baseScale * floorP.s;
    const hover = (u.cls === 'capital' ? 10 : (u.cls === 'escort' ? 8.5 : 7)) + Math.sin(Battle.elapsed * 2.6 + u.phase) * 1.4;
    const detail = u.cls === 'capital' ? 'high' : (u.cls === 'escort' ? 'medium' : 'low');

    drawUnit3D(ctx, floorP.sx, floorP.sy, u, u.team, {
      pitch: BATTLE_PITCH,
      yaw: 0,
      heading: u.heading,
      scale: unitScale,
      perspectiveD: Math.max(220, 260 * floorP.s),
      t: Battle.elapsed + u.phase,
      hover,
      showShadow: true,
      shield: u.shield,
      detail,
      strokeWidth: u.cls === 'capital' ? 0.65 : 0.45,
    });

    // 血量條（浮於 3D 船體上方）
    if (u.hp < u.maxHp || u.cls === 'capital') {
      const topZ = u.cls === 'capital' ? 28 : (u.cls === 'escort' ? 21 : 19);
      const barP = projBattle(u.x, u.y, topZ);
      const bw = Math.round((u.cls === 'capital' ? 32 : (u.cls === 'escort' ? 18 : 10)) * floorP.s);
      const bx = Math.round(barP.sx - bw / 2);
      const by = Math.round(barP.sy - 4);
      ctx.fillStyle = isAlly ? '#081122' : '#1b0b1f';
      ctx.fillRect(bx, by, bw, 3);
      ctx.fillStyle = isAlly ? (u.shield > 0 ? '#00e5ff' : '#38f28d') : '#ff3b5c';
      ctx.fillRect(bx, by, Math.max(1, Math.round(bw * (u.hp / u.maxHp))), 3);
    }
  }

  // 8. 3D 投影光束 / 弧光刀氣 / 鋸齒電弧 / 浮游感應砲光束
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const b of Battle.beams) {
    const p1 = projBattle(b.x1, b.y1, 11);
    const p2 = projBattle(b.x2, b.y2, 11);
    const avgS = (p1.s + p2.s) * 0.5;
    const fx = b.fxKind || 'laser';
    if (fx === 'saber') {
      // 半月形高熱光束斬擊弧光
      const ang = Math.atan2(p2.sy - p1.sy, p2.sx - p1.sx);
      const r = 13 * p2.s;
      const a = Math.max(0.15, b.life / (b.maxLife || 0.22));
      ctx.strokeStyle = b.color;
      ctx.globalAlpha = a * 0.55;
      ctx.lineWidth = 6.5 * p2.s;
      ctx.beginPath();
      ctx.arc(p2.sx, p2.sy, r, ang - 1.15, ang + 1.15);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = a * 0.95;
      ctx.lineWidth = 2.0 * p2.s;
      ctx.beginPath();
      ctx.arc(p2.sx, p2.sy, r, ang - 0.95, ang + 0.95);
      ctx.stroke();
      continue;
    }
    if (fx === 'zap') {
      // 鋸齒狀特斯拉閃電電弧
      const segs = 6;
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      const nx = -(p2.sy - p1.sy), ny = p2.sx - p1.sx;
      const nl = Math.hypot(nx, ny) || 1;
      for (let k = 1; k < segs; k++) {
        const t = k / segs;
        const jit = ((k % 2 === 0 ? 1 : -1) * (4 + Math.random() * 5)) * avgS;
        ctx.lineTo(p1.sx + (p2.sx - p1.sx) * t + (nx / nl) * jit, p1.sy + (p2.sy - p1.sy) * t + (ny / nl) * jit);
      }
      ctx.lineTo(p2.sx, p2.sy);
      ctx.strokeStyle = b.color;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 4.2 * avgS;
      ctx.stroke();
      ctx.strokeStyle = '#e8ffff';
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 1.4 * avgS;
      ctx.stroke();
      continue;
    }
    if (fx === 'funnel') {
      // 浮游感應砲懸浮發射點光暈
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(p1.sx, p1.sy, 2.6 * p1.s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = b.color;
    ctx.globalAlpha = fx === 'omega' ? 0.45 : 0.36;
    ctx.lineWidth = b.width * (fx === 'omega' ? 4.2 : 3.2) * avgS;
    ctx.beginPath();
    ctx.moveTo(p1.sx, p1.sy);
    ctx.lineTo(p2.sx, p2.sy);
    ctx.stroke();

    ctx.globalAlpha = 0.95;
    ctx.lineWidth = b.width * avgS;
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(0.8, b.width * 0.42 * avgS);
    ctx.stroke();

    if (fx === 'omega') {
      // 星穹主砲砲口聚能光球
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.65;
      ctx.beginPath();
      ctx.arc(p1.sx, p1.sy, 6.2 * p1.s, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // 9. 3D 投影實體火箭彈 / 格林曳光彈 / 磁軌穿甲彈 / 電漿球 / 重魚雷
  for (const p of Battle.projectiles) {
    const fx = p.fxKind || (p.homing ? 'rocket' : 'bullet');
    const alt = (p.homing || fx === 'rocket' || fx === 'grenade') ? 16 : 11;
    const pp = projBattle(p.x, p.y, alt);
    const pPrev = projBattle(p.x - p.vx * 0.035, p.y - p.vy * 0.035, alt);
    const ang = Math.atan2(pp.sy - pPrev.sy, pp.sx - pPrev.sx);

    if (fx === 'rocket' || fx === 'torp') {
      // 濃煙＋火光尾跡
      if (p.trail.length > 1) {
        ctx.save();
        ctx.strokeStyle = fx === 'torp' ? 'rgba(255, 110, 175, 0.72)' : 'rgba(220, 232, 245, 0.56)';
        ctx.lineWidth = (fx === 'torp' ? 3.2 : 2.6) * pp.s;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const first = projBattle(p.trail[0].x, p.trail[0].y, alt - 2);
        ctx.moveTo(first.sx, first.sy);
        for (let k = 1; k < p.trail.length; k++) {
          const tp = projBattle(p.trail[k].x, p.trail[k].y, alt);
          ctx.lineTo(tp.sx, tp.sy);
        }
        ctx.stroke();
        ctx.restore();
      }
      // 實體火箭彈身（銀白彈體 + 紅色尖彈頭 + 尾火）
      ctx.save();
      ctx.translate(pp.sx, pp.sy);
      ctx.rotate(ang);
      const sc = pp.s * (fx === 'torp' ? 1.25 : 1.0);
      // 尾焰
      ctx.fillStyle = fx === 'torp' ? '#00f5d4' : '#ff9f1c';
      ctx.beginPath();
      ctx.moveTo(-4.2 * sc, -1.6 * sc);
      ctx.lineTo(-9.2 * sc, 0);
      ctx.lineTo(-4.2 * sc, 1.6 * sc);
      ctx.closePath();
      ctx.fill();
      // 金屬圓筒彈身
      ctx.fillStyle = fx === 'torp' ? '#ffd6e8' : '#e6eef8';
      ctx.fillRect(-4.4 * sc, -1.5 * sc, 6.4 * sc, 3.0 * sc);
      // 紅色尖彈頭
      ctx.fillStyle = fx === 'torp' ? '#ff3b7f' : '#ff3b30';
      ctx.beginPath();
      ctx.moveTo(2.0 * sc, -1.6 * sc);
      ctx.lineTo(6.2 * sc, 0);
      ctx.lineTo(2.0 * sc, 1.6 * sc);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      continue;
    }

    if (fx === 'gatling') {
      // 高速拉長黃銅曳光彈
      ctx.save();
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 1.9 * pp.s;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pPrev.sx, pPrev.sy);
      ctx.lineTo(pp.sx, pp.sy);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.8 * pp.s;
      ctx.stroke();
      ctx.restore();
      continue;
    }

    if (fx === 'rail') {
      // 磁軌超高速穿甲長釘彈 + 金色破空尾跡
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.55)';
      ctx.lineWidth = 3.6 * pp.s;
      ctx.beginPath();
      ctx.moveTo(pPrev.sx - (pp.sx - pPrev.sx) * 1.4, pPrev.sy - (pp.sy - pPrev.sy) * 1.4);
      ctx.lineTo(pp.sx, pp.sy);
      ctx.stroke();
      ctx.strokeStyle = '#fff9d6';
      ctx.lineWidth = 1.5 * pp.s;
      ctx.stroke();
      ctx.restore();
      continue;
    }

    if (fx === 'plasma') {
      // 熾熱脈動電漿球
      const r = (4.2 + Math.sin(Battle.elapsed * 24) * 0.7) * pp.s;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(pp.sx, pp.sy, 0.5, pp.sx, pp.sy, r * 2.2);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.35, p.color);
      g.addColorStop(1, 'rgba(255, 50, 120, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(pp.sx, pp.sy, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }

    // 一般實彈 / 榴彈
    const r = (fx === 'grenade' ? 2.8 : 2.0) * pp.s;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(pp.sx, pp.sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(pp.sx, pp.sy, r * 0.48, 0, Math.PI * 2);
    ctx.fill();
  }

  // 10. 3D 投影發光爆炸火花
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const pt of Battle.particles) {
    const pp = projBattle(pt.x, pt.y, 12);
    const sz = Math.max(1.2, pt.size * pp.s);
    ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
    ctx.fillStyle = pt.color;
    ctx.fillRect(pp.sx - sz * 0.5, pp.sy - sz * 0.5, sz, sz);
  }
  ctx.restore();

  // 11. 傷害跳字（加黑描邊更清晰）
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  for (const fl of Battle.floats) {
    const fp = projBattle(fl.x, fl.y, 24);
    ctx.fillStyle = '#02040a';
    ctx.fillText(fl.txt, Math.round(fp.sx) + 1, Math.round(fp.sy) + 1);
    ctx.fillStyle = fl.color;
    ctx.fillText(fl.txt, Math.round(fp.sx), Math.round(fp.sy));
  }

  // 12. HD-2D Tilt-Shift 景深暗角與上下柔焦霧帶
  const topBand = ctx.createLinearGradient(0, 0, 0, H * 0.12);
  topBand.addColorStop(0, 'rgba(3, 6, 18, 0.65)');
  topBand.addColorStop(1, 'rgba(3, 6, 18, 0)');
  ctx.fillStyle = topBand; ctx.fillRect(0, 0, W, H * 0.12);

  const botBand = ctx.createLinearGradient(0, H * 0.88, 0, H);
  botBand.addColorStop(0, 'rgba(3, 6, 18, 0)');
  botBand.addColorStop(1, 'rgba(3, 6, 18, 0.72)');
  ctx.fillStyle = botBand; ctx.fillRect(0, H * 0.88, W, H * 0.12);

  const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.34, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(2, 5, 14, 0.58)');
  ctx.fillStyle = vig; ctx.fillRect(0, 0, W, H);

  // 技能/主艦爆炸全畫面微閃
  if (Battle.screenFlash > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = Battle.screenFlash * 0.45;
    ctx.fillStyle = Battle.flashColor;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  ctx.restore();

  // 更新戰鬥 HUD
  const aAlive = Battle.allies.filter(u => u.alive);
  const eAlive = Battle.enemies.filter(u => u.alive);
  const aHp = aAlive.reduce((s, u) => s + u.hp, 0);
  const aMax = Battle.allies.reduce((s, u) => s + u.maxHp, 0) || 1;

  const setTxt = (id: string, txt: string) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  const setW = (id: string, w: string) => { const el = document.getElementById(id); if (el) el.style.width = w; };

  setTxt('b-ally-cnt', String(aAlive.length));
  setW('b-ally-hp', `${Math.round(aHp / aMax * 100)}%`);
  setTxt('b-ally-hp-txt', `${Math.round(aHp / aMax * 100)}%`);

  if (Battle.mode === 'raid') {
    const boss = Battle.enemies.find(u => u.id === RAID_BOSS_FIGHTER_ID);
    const bHp = boss && boss.alive ? Math.max(0, Math.round(boss.hp)) : 0;
    const bMax = boss ? Math.max(1, Math.round(boss.maxHp)) : 1;
    const bPct = Math.round((bHp / bMax) * 100);
    setTxt('b-enemy-cnt', `BOSS`);
    setW('b-enemy-hp', `${bPct}%`);
    setTxt('b-enemy-hp-txt', `${bHp.toLocaleString()}/${bMax.toLocaleString()}`);

    const leftSec = Math.max(0, Math.ceil(RAID_SORTIE_DURATION_SEC - Battle.elapsed));
    setTxt('battle-time', `⏱${String(Math.floor(leftSec / 60)).padStart(2, '0')}:${String(leftSec % 60).padStart(2, '0')}`);
  } else {
    const eHp = eAlive.reduce((s, u) => s + u.hp, 0);
    const eMax = Battle.enemies.reduce((s, u) => s + u.maxHp, 0) || 1;
    setTxt('b-enemy-cnt', String(eAlive.length));
    setW('b-enemy-hp', `${Math.round(eHp / eMax * 100)}%`);
    setTxt('b-enemy-hp-txt', `${Math.round(eHp / eMax * 100)}%`);

    const sec = Math.floor(Battle.elapsed);
    setTxt('battle-time', `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`);
  }

  document.getElementById('skill-salvo')?.classList.toggle('cooling', Battle.cdSalvo > 0);
  document.getElementById('skill-shield')?.classList.toggle('cooling', Battle.cdShield > 0);
  setTxt('cd-salvo', `${Math.ceil(Battle.cdSalvo)}s`);
  setTxt('cd-shield', `${Math.ceil(Battle.cdShield)}s`);
}

function battleLoop(ts: number): void {
  if (!Battle.active) return;
  const dt = Math.min(0.05, (ts - Battle.lastTs) / 1000);
  Battle.lastTs = ts;
  stepBattle(dt);
  renderBattle();
  Battle.rafId = requestAnimationFrame(battleLoop);
}

function setResultCardTheme(theme: 'none' | 'victory' | 'defeat' | 'sortie'): void {
  const card = document.getElementById('battle-result-card');
  if (!card) return;
  card.classList.remove('result-victory', 'result-defeat', 'result-sortie');
  if (theme === 'none') return;
  // 重置動畫以確保每次結算只完整播放一次登場衝擊效果
  void card.offsetWidth;
  card.classList.add(`result-${theme}`);
}

async function finishRaidSortie(reason: 'defeated' | 'timeout_60s' | 'wiped' | 'raid_expired'): Promise<void> {
  persistFleetDamage();
  const raidGrowth = applyBattleCrewGrowth(Battle.allies.map(a => a.id), reason === 'defeated');
  const raidGrowthHtml = formatCrewGrowthHtml(raidGrowth);
  const raidId = Battle.raidId;
  await settleRaidSortie(reason, raidId, raidGrowthHtml, true);
}

async function settleRaidSortie(
  reason: 'defeated' | 'timeout_60s' | 'wiped' | 'raid_expired',
  raidId: string | null,
  raidGrowthHtml: string,
  incrementSortie: boolean
): Promise<void> {
  const modal = document.getElementById('battle-result-modal');
  const title = document.getElementById('res-title');
  const sub = document.getElementById('res-subtitle');
  const list = document.getElementById('res-loot-list');
  const replayBtn = document.getElementById('res-replay-btn') as HTMLButtonElement | null;
  setResultCardTheme('none');
  modal?.classList.add('active');
  if (!title || !sub || !list) return;

  title.textContent = '結算合作討伐傷害中…';
  title.style.color = 'var(--cyan)';
  sub.textContent = '正在同步伺服器共享血量與輸出貢獻';
  list.innerHTML = `<div style="color:var(--text-dim)">本輪累積對 Boss 輸出：${Battle.raidSessionDamage.toLocaleString()}</div>`;

  // 先等待任何進行中嘅 5 秒定時同步完成，避免遺失傷害或與尾刀結算互撞
  if (Battle.raidSyncPromise) {
    try { await Battle.raidSyncPromise; } catch (_) {}
  }
  const pending = Battle.raidPendingSyncDamage;
  Battle.raidPendingSyncDamage = 0;
  let sortieCounted = false;
  let syncRes = raidId ? await syncRaidDamage(raidId, pending, incrementSortie) : null;
  if (syncRes?.syncedCloud && incrementSortie) sortieCounted = true;
  // 若已登入但首次同步失敗，自動重試一次
  if (raidId && (!syncRes || (!syncRes.syncedCloud && getRaidSyncStatus().status === 'error'))) {
    await new Promise(r => setTimeout(r, 600));
    syncRes = await syncRaidDamage(raidId, pending, incrementSortie && !sortieCounted);
    if (syncRes?.syncedCloud && incrementSortie) sortieCounted = true;
  }
  const raid = raidId ? getRaidById(raidId) : null;
  const spec = RAID_TIER_SPECS[raid?.tier || 1];
  const syncState = getRaidSyncStatus();
  const isLocalOnly = syncState.status === 'local_not_signed_in' || syncState.status === 'local_no_table';

  // 若已登入雲端模式但本次結算同步失敗，切勿偽造本地勝利（會導致領獎時顯示「Boss 尚未擊破」），保留待同步傷害供一鍵重試
  if (raidId && !isLocalOnly && !syncRes?.syncedCloud) {
    Battle.raidPendingSyncDamage += pending;
    setResultCardTheme('sortie');
    if (replayBtn) replayBtn.style.display = 'none';
    title.textContent = '⚠ 雲端結算同步失敗';
    title.style.color = 'var(--amber)';
    sub.textContent = `${spec.stars} ${raid?.name || 'Raid Boss'} · 尚未收到伺服器確認`;
    list.innerHTML = `
      <div style="color:#ffbe3b">待同步對 Boss 傷害：<b>${Battle.raidPendingSyncDamage.toLocaleString()}</b></div>
      <div style="color:#ff8ca0;font-size:10.5px">原因：${syncState.error || '網絡連線逾時或異常'}</div>
      <div style="color:var(--text-dim);font-size:10px">系統已完整保留你今輪嘅輸出傷害，請按下方按鈕重試同步，避免出現假勝利／無法領獎。</div>
      ${raidGrowthHtml}
      <button type="button" id="res-retry-raid-sync-btn" class="px-btn primary" style="margin-top:6px;padding:7px;font-size:11px;width:100%">🔄 重試同步結算</button>
    `;
    document.getElementById('res-retry-raid-sync-btn')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      void settleRaidSortie(reason, raidId, raidGrowthHtml, incrementSortie && !sortieCounted);
    });
    updateTopHUD();
    Hooks.updateMapHUD();
    return;
  }

  const authoritativeCloud = syncState.status === 'cloud' && !!syncRes?.syncedCloud;
  const isVictory = authoritativeCloud
    ? (syncRes!.status === 'defeated' || syncRes!.hp <= 0)
    : (reason === 'defeated' || syncRes?.status === 'defeated' || raid?.status === 'defeated');
  const isExpired = !isVictory && (reason === 'raid_expired' || syncRes?.status === 'expired' || raid?.status === 'expired');

  if (isVictory && raid) {
    raid.status = 'defeated';
    raid.hp = 0;
    markRaidDefeatedLocal(raid.id, raid.defeatedAt || Date.now());
  }

  updateTopHUD();
  Hooks.updateMapHUD();
  Hooks.scheduleAutoSave('raid_sortie');

  if (isVictory && raid) {
    setResultCardTheme('victory');
    SFX.build();
    setTimeout(() => SFX.shield(), 140);
    title.textContent = '🏆 合作討伐勝利！';
    title.style.color = 'var(--green)';
    sub.textContent = `${spec.stars} ${raid.name} 已被限時內擊破！`;
    if (replayBtn) replayBtn.style.display = 'none';
    const canClaim = raid.myDamage > 0 && !raid.claimed;
    list.innerHTML = `
      <div style="color:#38f28d">本輪對 Boss 輸出：<b>${Battle.raidSessionDamage.toLocaleString()}</b></div>
      <div style="color:#00e5ff">本場累計總貢獻：<b>${raid.myDamage.toLocaleString()}</b>（參戰艦隊 ${Math.max(1, raid.totalPlayers)}）</div>
      ${raidGrowthHtml}
      ${canClaim
        ? `<button type="button" id="res-claim-raid-btn" class="px-btn success" style="margin-top:6px;padding:7px;font-size:11px;width:100%">🎁 領取討伐戰利品（技術晶石＋高稀有零件）</button>`
        : `<div style="color:var(--text-dim);margin-top:4px">${raid.claimed ? '✓ 已領取是次討伐獎勵' : '未造成有效傷害'}</div>`}
    `;
    document.getElementById('res-claim-raid-btn')?.addEventListener('click', async (e) => {
      SFX.unlock();
      const btn = e.currentTarget as HTMLButtonElement | null;
      if (btn) btn.disabled = true;
      const outcome = await claimRaidReward(raid);
      if (!outcome.ok) {
        if (btn) btn.disabled = false;
        SFX.err();
        toast(outcome.error || '領取失敗', 'danger');
        return;
      }
      SFX.build();
      list.innerHTML = formatRaidRewardHtml(outcome);
      toast(`🎉 已領取 Raid Boss 戰利品：${outcome.crystals.length} 粒技術晶石！`, 'loot');
    });
    return;
  }

  if (isExpired) {
    setResultCardTheme('defeat');
    SFX.boom();
    title.textContent = '⏳ 討伐逾時失敗';
    title.style.color = 'var(--red)';
    sub.textContent = '10 分鐘限時已過，Boss 已躍遷撤離星域';
    if (replayBtn) replayBtn.style.display = 'none';
    list.innerHTML = `
      <div style="color:#ffbe3b">本輪輸出：${Battle.raidSessionDamage.toLocaleString()}</div>
      ${raidGrowthHtml}
      <div style="color:var(--text-dim)">須於 Boss 出現後 10 分鐘內將其血量歸零方為獲勝，下次可號召附近艦隊一齊集火！</div>
    `;
    return;
  }

  const leftMs = raid ? getRaidTimeLeftMs(raid) : 0;
  const remHp = raid ? raid.hp : 0;
  const maxHp = raid ? raid.maxHp : spec.maxHp;
  setResultCardTheme(reason === 'wiped' ? 'defeat' : 'sortie');
  if (reason === 'wiped') SFX.boom();
  title.textContent = reason === 'wiped' ? '艦隊受創撤離' : (reason === 'defeated' ? 'Boss 尚餘殘血' : '⏱ 60 秒出擊結束');
  title.style.color = reason === 'wiped' ? 'var(--red)' : 'var(--amber)';
  sub.textContent = `${spec.stars} ${raid?.name || 'Raid Boss'} 仍在戰場（剩餘 ${formatDurationMs(leftMs)}）`;
  if (replayBtn) {
    replayBtn.style.display = '';
    replayBtn.textContent = `⚔ 再次出擊 (-${RAID_ENTRY_ENERGY}⚡)`;
  }
  list.innerHTML = `
    <div style="color:#38f28d">本輪成功削減 Boss 血量：<b>-${Battle.raidSessionDamage.toLocaleString()}</b></div>
    <div style="color:#ff8ca0">Boss 剩餘共享血量：<b>${remHp.toLocaleString()} / ${maxHp.toLocaleString()}</b></div>
    <div style="color:#00e5ff">本場累計輸出：<b>${(raid?.myDamage || Battle.raidSessionDamage).toLocaleString()}</b></div>
    ${raidGrowthHtml}
    <div style="color:var(--text-dim);margin-top:3px">可即刻無冷卻再次入場（耗 ${RAID_ENTRY_ENERGY}⚡），或先返回駐點／補給站修復後再戰！</div>
  `;
}

function formatCrewGrowthHtml(reports: ReturnType<typeof applyBattleCrewGrowth>): string {
  if (!reports.length) return '';
  const items = reports.slice(0, 6).map(r => {
    const gTxt = r.gains.map(g => `${g.label} ${g.from}%→${g.to}%`).join(' ');
    return `${r.name} ${gTxt}`;
  }).join(' · ');
  const extra = reports.length > 6 ? ` 等 ${reports.length} 人` : '';
  return `<div style="color:#ffd166">🌟 人員實戰成長：${items}${extra}</div>`;
}

function showBattleResult(victory: boolean): void {
  persistFleetDamage();
  const crewGrowth = !Battle.useMaxPreset
    ? applyBattleCrewGrowth(Battle.allies.map(a => a.id), victory)
    : [];
  const growthHtml = formatCrewGrowthHtml(crewGrowth);
  const modal = document.getElementById('battle-result-modal');
  const title = document.getElementById('res-title');
  const sub = document.getElementById('res-subtitle');
  const list = document.getElementById('res-loot-list');
  const replayBtn = document.getElementById('res-replay-btn') as HTMLButtonElement | null;
  if (replayBtn) {
    replayBtn.style.display = '';
    replayBtn.textContent = '再戰一場';
  }
  setResultCardTheme(victory ? 'victory' : 'defeat');
  modal?.classList.add('active');
  if (!title || !sub || !list) return;

  if (victory) {
    title.textContent = '戰鬥勝利！';
    title.style.color = 'var(--green)';
    sub.textContent = '異星艦隊已全數清除，戰利品已回收';
    const metalGain = 60 + Battle.level * 45;
    const energyGain = 40 + Battle.level * 30;
    State.metal += metalGain;
    State.energy += energyGain;
    const expGain = Battle.useMaxPreset ? 0 : (30 + Battle.level * 15);
    let rescuedCrew = null;
    if (!Battle.useMaxPreset) {
      State.missionStats.wins += 1;
      addTechExp(expGain);
      checkAutoTechLevelUp();
      if (Math.random() < 0.03) {
        rescuedCrew = addCrewCandidate('戰場營救');
      }
    }

    const drops: Array<{ part: ReturnType<typeof rollRandomPart>; inst?: ReturnType<typeof addPart>[number] }> = [];
    const dropCnt = Battle.useMaxPreset ? 2 : 1;
    let epicDualDrop: { name: string; sockets: number } | null = null;
    for (let i = 0; i < dropCnt; i++) {
      const p = rollRandomPart(true);
      const [inst] = addPart(p.id, 1);
      if (p.rarity === 'epic' && inst && inst.sockets >= 2) {
        epicDualDrop = { name: p.name, sockets: inst.sockets };
      }
      drops.push({ part: p, inst });
    }

    if (Battle.sourceObjId) {
      State.mapObjects = State.mapObjects.filter(o => o.id !== Battle.sourceObjId);
      Battle.sourceObjId = null;
    }
    updateTopHUD();
    Hooks.updateMapHUD();
    Hooks.scheduleAutoSave('battle_victory');

    list.innerHTML = `
        <div style="color:#9ad1ff">⬡ 金屬物資 +${metalGain}</div>
        <div style="color:var(--amber)">⚡ 能量補給 +${energyGain}</div>
        ${expGain > 0 ? `<div style="color:#00e5ff">🔬 科技經驗 +${expGain} EXP</div>` : ''}
        ${growthHtml}
        ${rescuedCrew ? `<div style="color:${CREW_RANK_META[rescuedCrew.rank].color}">👨‍🚀 營救人員：[${CREW_RANK_META[rescuedCrew.rank].label}] ${rescuedCrew.name}（已入候補名單）</div>` : ''}
        ${drops.map(({ part: p, inst }) => `<div style="color:${RARITY_META[p.rarity].color}">📦 掉落部件：[${RARITY_META[p.rarity].label}] ${p.name} ${renderSocketPipsHtml(inst)}</div>`).join('')}
      `;
    if (epicDualDrop) {
      Hooks.showCelebrateModal({
        kicker: 'LEGENDARY DROP!',
        title: '稀有雙凹槽傳說零件！',
        subtitle: `${epicDualDrop.name}（◇◇）`,
        detailHtml: `<div style="color:${RARITY_META.epic.color};font-weight:800">[傳說] ${epicDualDrop.name} ◇◇</div><div style="color:#9cb4d4;font-size:10px">極稀有 10% 雙凹槽！可鑲嵌 2 顆技術晶石發揮雙倍強化。</div>`,
        btnLabel: '太正！收下零件'
      });
    }
  } else {
    Hooks.scheduleAutoSave('battle_defeat');
    title.textContent = '艦隊受創撤離';
    title.style.color = 'var(--red)';
    sub.textContent = '建議前往「艦隊編組」強化部件或增加編制';
    list.innerHTML = `${growthHtml}<div style="color:var(--text-dim)">已啟動緊急躍遷脫離戰場。受損單位需前往「補給站」維修，或等待隨時間自動修復（0→100% 約 30 分鐘）。</div>`;
  }
}

export function initBattleView(): void {
  const ov = document.getElementById('battle-overlay');
  const cv = document.getElementById('battle-canvas') as HTMLCanvasElement | null;
  if (!ov || !cv) return;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  bOverlay = ov;
  bCanvas = cv;
  bCtx = ctx;

  // 艦長手動技能 1：主砲齊射
  document.getElementById('skill-salvo')?.addEventListener('click', () => {
    SFX.unlock();
    if (Battle.cdSalvo > 0 || Battle.finished) return;
    Battle.cdSalvo = 8;
    SFX.salvo();
    Battle.shake = 6;
    Battle.screenFlash = 0.32;
    Battle.flashColor = '#ff5c7a';
    const logEl = document.getElementById('battle-log');
    if (logEl) logEl.textContent = '指令：主砲齊射！全主力貫穿光束發射！';

    const shooters = Battle.allies.filter(u => u.alive && u.cls !== 'bot');
    const list = shooters.length ? shooters : Battle.allies.filter(u => u.alive).slice(0, 4);
    list.forEach(u => {
      const target = findTarget(u, Battle.enemies, Battle.mode === 'raid');
      if (!target) return;
      Battle.beams.push({ x1: u.x, y1: u.y, x2: target.x, y2: target.y, color: '#ff3b5c', width: u.cls === 'capital' ? 6 : 3, life: 0.32 });
      applyDamage(target, u.damage * 2.4 + 45, u);
      spawnExplosion(target.x, target.y, '#00e5ff', 10);
      // 附帶齊射追蹤飛彈
      Battle.projectiles.push({
        x: u.x, y: u.y, vx: 120, vy: (Math.random() - 0.5) * 160,
        color: '#ffbe3b', damage: 32, team: 'ally', attacker: u, target,
        homing: true, life: 2.5, trail: []
      });
    });
  });

  // 艦長手動技能 2：護盾超載 / 緊急維修
  document.getElementById('skill-shield')?.addEventListener('click', () => {
    SFX.unlock();
    if (Battle.cdShield > 0 || Battle.finished) return;
    Battle.cdShield = 10;
    SFX.shield();
    Battle.screenFlash = 0.28;
    Battle.flashColor = '#00e5ff';
    const logEl = document.getElementById('battle-log');
    if (logEl) logEl.textContent = '指令：護盾超載！全艦隊裝甲回復與護盾展開！';

    for (const u of Battle.allies) {
      if (!u.alive) continue;
      u.shield += Math.round(u.maxHp * 0.38);
      u.hp = Math.min(u.maxHp, u.hp + Math.round(u.maxHp * 0.22));
      spawnExplosion(u.x, u.y, '#38f28d', 4);
    }
  });

  document.getElementById('b-preset-my')?.addEventListener('click', () => {
    SFX.unlock();
    startBattle({ mode: Battle.mode, useMaxPreset: false, sourceObjId: Battle.sourceObjId, level: Battle.level });
  });
  document.getElementById('b-preset-max')?.addEventListener('click', () => {
    SFX.unlock();
    startBattle({ mode: Battle.mode, useMaxPreset: true, sourceObjId: Battle.sourceObjId, level: Battle.level });
  });
  document.getElementById('b-exit-btn')?.addEventListener('click', () => { SFX.unlock(); closeBattle(); });
  document.getElementById('res-replay-btn')?.addEventListener('click', () => {
    SFX.unlock();
    if (Battle.mode === 'raid' && Battle.raidId) {
      const raid = getRaidById(Battle.raidId);
      if (raid) refreshRaidStatusLocal(raid);
      if (!raid || raid.status !== 'active') {
        SFX.err();
        toast('此 Raid Boss 已結束，無法再次入場', 'danger');
        return;
      }
      const aliveFleet = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot]
        .filter(u => (u.hpRatio === undefined ? 1 : u.hpRatio) > 0.005);
      if (aliveFleet.length === 0) {
        SFX.err();
        toast('艦隊全數停擺！請先返回駐點或補給站修復後再入場', 'danger');
        return;
      }
      if (State.energy < RAID_ENTRY_ENERGY) {
        SFX.err();
        toast(`能量不足（需 ${RAID_ENTRY_ENERGY}⚡）`, 'danger');
        return;
      }
      State.energy -= RAID_ENTRY_ENERGY;
      updateTopHUD();
      startBattle({ mode: 'raid', useMaxPreset: false, raidId: raid.id, level: raid.tier + 2 });
      return;
    }
    startBattle({ mode: Battle.mode, useMaxPreset: Battle.useMaxPreset, level: Battle.level });
  });
  document.getElementById('res-return-btn')?.addEventListener('click', () => { SFX.unlock(); closeBattle(); });
}
