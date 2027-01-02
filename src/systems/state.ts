import { CRYSTAL_BY_ID, CRYSTAL_UNSOCKET_COST, rollPartSockets } from '../data/crystals';
import { PART_BY_ID, getPartForgeCapBonus, getSlotsForClass } from '../data/parts';
import { TECH_BY_ID, getLevelUpTasks } from '../data/techTree';
import type {
  FleetUnit,
  GameState,
  LoadOut,
  LoadOutMeta,
  PartInstance,
  SlotKey,
  TechDef,
  UnitClass,
  UnitStats
} from '../types';
import { SFX } from './sfx';

export const FLEET_LIMITS: Record<UnitClass, number> = { capital: 2, escort: 8, bot: 20 };
// 鍛造動能（以計步取得）消耗標準
export const FORGE_COST_STEPS: Record<UnitClass, number> = { bot: 1000, escort: 5000, capital: 10000 };
export const BUILD_TIME_SEC: Record<UnitClass, number> = { bot: 600, escort: 1800, capital: 3600 }; // 10分 / 30分 / 60分
export const REFIT_COST_STEPS = 100;
export const BASE_FORGE_CAP = 1500;

let nextEntitySeq = 1;
let nextPartUidSeq = 1;
let lastCapWarnAt = 0;

export function genUniqueId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${(nextEntitySeq++).toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function allocJobId(): string {
  return genUniqueId('j');
}

export function dedupeEntityIds(state: GameState): void {
  const seenUnits = new Set<string>();
  const allUnits = [...state.fleet.capital, ...state.fleet.escort, ...state.fleet.bot];
  for (const u of allUnits) {
    if (!u.id || seenUnits.has(u.id)) {
      u.id = genUniqueId('u');
    }
    seenUnits.add(u.id);
  }

  const seenCrew = new Set<string>();
  for (const c of state.crew || []) {
    if (!c.id || seenCrew.has(c.id)) {
      c.id = genUniqueId('c');
    }
    seenCrew.add(c.id);
  }

  const seenPool = new Set<string>();
  for (const c of state.crewPool || []) {
    if (!c.id || seenPool.has(c.id) || seenCrew.has(c.id)) {
      c.id = genUniqueId('cp');
    }
    seenPool.add(c.id);
  }

  const seenJobs = new Set<string>();
  for (const j of state.buildQueue || []) {
    const sid = String(j.id || '');
    if (!sid || seenJobs.has(sid)) {
      j.id = genUniqueId('j');
    } else {
      j.id = sid;
    }
    seenJobs.add(j.id);
  }
}

export const DEFAULT_FLEET_NAME = '末日艦隊';
const FLEET_NAME_LOCAL_KEY = 'df_fleet_name_v1';

export function saveFleetNameLocal(): void {
  try {
    window.localStorage.setItem(FLEET_NAME_LOCAL_KEY, State.fleetName || DEFAULT_FLEET_NAME);
  } catch (_) {}
}

export function loadFleetNameLocal(): void {
  try {
    const saved = window.localStorage.getItem(FLEET_NAME_LOCAL_KEY);
    if (saved && saved.trim()) {
      State.fleetName = saved.trim().slice(0, 16);
    }
  } catch (_) {}
}

export function setFleetName(raw: string): string {
  const clean = raw.trim().slice(0, 16) || DEFAULT_FLEET_NAME;
  State.fleetName = clean;
  saveFleetNameLocal();
  Hooks.updateTopHUD();
  Hooks.scheduleAutoSave('fleet_rename');
  return clean;
}

export const State: GameState = {
  fleetName: DEFAULT_FLEET_NAME,
  metal: 420,
  coins: 150, // 贈送 150 初始金幣方便立刻體驗科技研發
  tech: { build_cost: 0, forge_cap: 0, fleet_cap: 0, radar_amp: 0, outpost_base: 0, build_time: 0, combat_core: 0, ruin_sensor: 0, crew_cap: 0, step_overflow: 0 },
  techLevel: 1,
  techExp: 0,
  techPoints: 2, // 初始贈送 2 點科技點（每升 1 級 +2 點）
  missionStats: { battleExp: 0, explored: 0, ruins: 0, wins: 0, stations: 0 },
  energy: 300,
  forgeSteps: 300, // 鍛造動能（預設送 300 步方便立刻體驗換裝）
  stepCarry: 0,    // 累計小數步數
  buildQueue: [],  // 進行中的建造佇列 { id, cls, name, loadOut, done, need }
  crew: [
    { id: 'c1', name: '艾琳', gender: 'female', rank: 'rare', role: 'captain', hp: 100, atk: 12, def: 10, spd: 8, skill: { name: '齊射增幅', desc: '主艦傷害 +8%' }, color: '#00e5ff', hair: '#4a235a', accent: '#ffbe3b', assignedUnitId: null },
    { id: 'c2', name: '巴特', gender: 'male', rank: 'common', role: 'crew', hp: 96, atk: 6, def: 9, spd: 7, skill: { name: '急修協議', desc: '維修效率提升' }, color: '#38f28d', hair: '#6c4f3d', accent: '#38f28d', assignedUnitId: null },
    { id: 'c3', name: '米娜', gender: 'female', rank: 'common', role: 'pilot', hp: 92, atk: 9, def: 6, spd: 11, skill: { name: '雷射過載', desc: '暴擊威力提升' }, color: '#ff5c7a', hair: '#1d1b2f', accent: '#c77dff', assignedUnitId: null }
  ],
  crewPool: [],        // 候補人員名單（最多 6 位）
  recruitSecLeft: 600, // 每 10 分鐘（600 秒）自動招募 1 位
  // 已組裝艦隊
  fleet: {
    capital: [],
    escort: [],
    bot: []
  },
  // 部件倉庫 (partId -> 數量，由 partInstances 自動同步)
  inventory: {},
  // 部件獨立實例清單（每件隨機 0-2 凹槽 + 鑲嵌晶石）
  partInstances: [],
  // 技術晶石庫存 (crystalId -> 數量)
  crystals: {},
  // 地圖與探索
  playerPos: { lat: 22.3027, lng: 114.1772 }, // 預設九龍維多利亞港星域
  exploredHexes: new Set<string>(),
  mapObjects: [],
  outposts: [],
  raidBosses: [],
  claimedAchievements: [],
  simMode: true, // true: 顯示虛擬方向鍵測試；false: 真實 GPS 定位
  gpsWatchId: null,
  playerHeading: -Math.PI / 2, // 目前船頭朝向（弧度，-PI/2 為朝北）
  targetHeading: -Math.PI / 2, // 目標朝向（平滑轉向用）
  radarPulse: 0, // 0~1 自動掃描波動畫進度
  // UI 狀態
  activeTab: 'explore',
  hangarTab: 'refit',
  buildClass: 'escort', // 'capital' | 'escort' | 'bot'
  buildDraft: {},
  buildDraftUids: {},
  refitUnitId: null,
  refitPreview: null, // { slot, partId, partUid }
  invFilter: 'all',
  invSlotFilter: 'all',
  invSort: 'rarity_desc',
  crewRoleFilter: 'all',
  crewSort: 'rank_desc'
};

export interface StateHooks {
  toast: (msg: string, type?: string) => void;
  updateTopHUD: () => void;
  updateQueueDom: () => void;
  renderHangar: () => void;
  updateMapHUD: () => void;
  switchTab: (tab: 'explore' | 'hangar' | 'battle' | 'settings') => void;
  startBattle: (opts?: { mode?: 'sim' | 'explore' | 'raid'; useMaxPreset?: boolean; sourceObjId?: string | null; level?: number; raidId?: string | null }) => void;
  isBattleActive: () => boolean;
  resizeBattleCanvas: () => void;
  scheduleAutoSave: (reason?: string) => void;
  showLevelUpModal: (info: { fromLv: number; toLv: number; gainedPoints: number }) => void;
  showCelebrateModal: (info: { kicker: string; title: string; subtitle: string; detailHtml: string; btnLabel?: string }) => void;
  showExploreEvent: (info: { kind: 'ruin' | 'station'; title: string; subtitle: string; detailHtml: string }) => void;
}

const noop = () => {};
export const Hooks: StateHooks = {
  toast: noop,
  updateTopHUD: noop,
  updateQueueDom: noop,
  renderHangar: noop,
  updateMapHUD: noop,
  switchTab: noop,
  startBattle: noop,
  isBattleActive: () => false,
  resizeBattleCanvas: noop,
  scheduleAutoSave: noop,
  showLevelUpModal: noop,
  showCelebrateModal: noop,
  showExploreEvent: noop
};

export function fmtSec(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

const SOCKETS_LOCAL_KEY = 'df_part_sockets_v1';

export function createPartInstance(partId: string, forcedSockets?: 0 | 1 | 2): PartInstance {
  const part = PART_BY_ID[partId];
  const sockets: 0 | 1 | 2 = forcedSockets !== undefined
    ? forcedSockets
    : (part ? rollPartSockets(part.rarity) : 0);
  const uid = `pi_${Date.now().toString(36)}_${(nextPartUidSeq++).toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  return {
    uid,
    partId,
    sockets,
    crystals: Array.from({ length: sockets }, () => null)
  };
}

export function normalizePartInstance(raw: Partial<PartInstance> | null | undefined, fallbackPartId: string): PartInstance {
  const partId = raw?.partId || fallbackPartId;
  const part = PART_BY_ID[partId];
  const maxSockets: 0 | 1 | 2 = part?.rarity === 'epic' ? 2 : 1;
  let sockets: 0 | 1 | 2;
  if (raw && typeof raw.sockets === 'number' && raw.sockets >= 0 && raw.sockets <= maxSockets) {
    sockets = raw.sockets as 0 | 1 | 2;
  } else {
    sockets = part ? rollPartSockets(part.rarity) : 0;
  }
  const crystals: Array<string | null> = Array.from({ length: sockets }, (_, i) => {
    const cid = Array.isArray(raw?.crystals) ? raw!.crystals[i] : null;
    return (typeof cid === 'string' && CRYSTAL_BY_ID[cid]) ? cid : null;
  });
  return {
    uid: (raw?.uid && typeof raw.uid === 'string')
      ? raw.uid
      : `pi_${Date.now().toString(36)}_${(nextPartUidSeq++).toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    partId,
    sockets,
    crystals
  };
}

export function syncInventoryFromInstances(): void {
  const next: Record<string, number> = {};
  for (const inst of State.partInstances) {
    if (!PART_BY_ID[inst.partId]) continue;
    next[inst.partId] = (next[inst.partId] || 0) + 1;
  }
  State.inventory = next;
}

export function saveSocketsLocal(): void {
  try {
    window.localStorage.setItem(SOCKETS_LOCAL_KEY, JSON.stringify({
      partInstances: State.partInstances || [],
      crystals: State.crystals || {}
    }));
  } catch (_) {}
}

export function ensureLoadOutMeta(loadOut: LoadOut, existing?: LoadOutMeta): LoadOutMeta {
  const meta: LoadOutMeta = {};
  for (const [k, pid] of Object.entries(loadOut)) {
    if (!pid || !PART_BY_ID[pid]) continue;
    const slot = k as SlotKey;
    const prev = existing?.[slot];
    if (prev && prev.partId === pid) {
      meta[slot] = normalizePartInstance(prev, pid);
    } else {
      meta[slot] = createPartInstance(pid);
    }
  }
  return meta;
}

export function migrateLegacyInventoryAndFleet(): void {
  // 若有舊版 inventory 但尚未實例化，依新機率補擲凹槽
  if (State.partInstances.length === 0 && Object.keys(State.inventory).length > 0) {
    for (const [pid, qty] of Object.entries(State.inventory)) {
      if (!PART_BY_ID[pid] || qty <= 0) continue;
      for (let i = 0; i < qty; i++) {
        State.partInstances.push(createPartInstance(pid));
      }
    }
  }
  // 舊版「高機動推進背包」(bg_thr, 外掛槽) 無損升級為推進器槽 be_jet（保留 uid / 凹槽 / 晶石）
  for (const inst of State.partInstances) {
    if (inst.partId === 'bg_thr') inst.partId = 'be_jet';
  }
  syncInventoryFromInstances();
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  for (const u of allUnits) {
    migrateBotEngineSlot(u);
    u.loadOutMeta = ensureLoadOutMeta(u.loadOut, u.loadOutMeta);
  }
  for (const j of State.buildQueue) {
    migrateBotEngineSlot(j);
    j.loadOutMeta = ensureLoadOutMeta(j.loadOut, j.loadOutMeta);
  }
}

function migrateBotEngineSlot(u: { cls: UnitClass; loadOut: LoadOut; loadOutMeta?: LoadOutMeta }): void {
  if (u.cls !== 'bot') return;
  const lo = u.loadOut;
  if (lo.gadget === 'bg_thr') {
    lo.engine = 'be_jet';
    const gm = u.loadOutMeta?.gadget;
    if (gm) {
      u.loadOutMeta!.engine = { ...gm, partId: 'be_jet' };
      delete u.loadOutMeta!.gadget;
    }
    delete lo.gadget;
  }
  if (!lo.engine || !PART_BY_ID[lo.engine]) {
    lo.engine = 'be_std';
    if (u.loadOutMeta) u.loadOutMeta.engine = createPartInstance('be_std', 0);
  }
}

export function addPart(partId: string, qty = 1): PartInstance[] {
  if (!PART_BY_ID[partId] || qty <= 0) return [];
  const created: PartInstance[] = [];
  for (let i = 0; i < qty; i++) {
    const inst = createPartInstance(partId);
    State.partInstances.push(inst);
    created.push(inst);
  }
  syncInventoryFromInstances();
  saveSocketsLocal();
  return created;
}

export function addPartInstance(inst: PartInstance): void {
  if (!PART_BY_ID[inst.partId]) return;
  State.partInstances.push(normalizePartInstance(inst, inst.partId));
  syncInventoryFromInstances();
  saveSocketsLocal();
}

export function consumePartInstanceByUid(uid: string): PartInstance | null {
  const idx = State.partInstances.findIndex(x => x.uid === uid);
  if (idx === -1) return null;
  const [removed] = State.partInstances.splice(idx, 1);
  syncInventoryFromInstances();
  saveSocketsLocal();
  return removed;
}

export function consumePart(partId: string, qty = 1): PartInstance[] | null {
  const matching = State.partInstances.filter(x => x.partId === partId);
  if (matching.length < qty) return null;
  // 批次消耗時優先消耗「無晶石、較少凹槽」嘅實例，避免誤消耗稀有多槽部件
  matching.sort((a, b) => {
    const ca = a.crystals.filter(Boolean).length;
    const cb = b.crystals.filter(Boolean).length;
    if (ca !== cb) return ca - cb;
    return a.sockets - b.sockets;
  });
  const picked = matching.slice(0, qty);
  const pickedUids = new Set(picked.map(x => x.uid));
  State.partInstances = State.partInstances.filter(x => !pickedUids.has(x.uid));
  syncInventoryFromInstances();
  saveSocketsLocal();
  return picked;
}

export function addCrystal(crystalId: string, qty = 1): void {
  if (!CRYSTAL_BY_ID[crystalId] || qty <= 0) return;
  State.crystals[crystalId] = (State.crystals[crystalId] || 0) + qty;
  saveSocketsLocal();
}

export function socketCrystal(inst: PartInstance, slotIdx: number, crystalId: string): { ok: boolean; error?: string } {
  if (slotIdx < 0 || slotIdx >= inst.sockets) return { ok: false, error: '無效的凹槽位置' };
  if (inst.crystals[slotIdx]) return { ok: false, error: '該凹槽已有晶石，請先卸下' };
  if (!CRYSTAL_BY_ID[crystalId] || (State.crystals[crystalId] || 0) < 1) {
    return { ok: false, error: '技術晶石庫存不足' };
  }
  State.crystals[crystalId] -= 1;
  if (State.crystals[crystalId] <= 0) delete State.crystals[crystalId];
  inst.crystals[slotIdx] = crystalId;
  saveSocketsLocal();
  Hooks.scheduleAutoSave('crystal_socket');
  return { ok: true };
}

export function unsocketCrystal(inst: PartInstance, slotIdx: number): { ok: boolean; crystalId?: string; error?: string } {
  if (slotIdx < 0 || slotIdx >= inst.sockets) return { ok: false, error: '無效的凹槽位置' };
  const cid = inst.crystals[slotIdx];
  if (!cid) return { ok: false, error: '該凹槽為空' };
  if (State.coins < CRYSTAL_UNSOCKET_COST) {
    return { ok: false, error: `金幣不足（卸下晶石需 ${CRYSTAL_UNSOCKET_COST} 金幣）` };
  }
  State.coins -= CRYSTAL_UNSOCKET_COST;
  inst.crystals[slotIdx] = null;
  State.crystals[cid] = (State.crystals[cid] || 0) + 1;
  saveSocketsLocal();
  Hooks.updateTopHUD();
  Hooks.scheduleAutoSave('crystal_unsocket');
  return { ok: true, crystalId: cid };
}

export function getTechLv(id: string): number {
  return (State.tech && State.tech[id]) || 0;
}

export function isTechUnlocked(td: TechDef): boolean {
  if (td.reqAny2 && td.reqAny2.length > 0) {
    const maxed = td.reqAny2.filter(rid => {
      const parent = TECH_BY_ID[rid];
      return parent && getTechLv(rid) >= parent.max;
    }).length;
    return maxed >= 2;
  }
  if (!td.req || td.req.length === 0) return true;
  return td.req.every(rid => {
    const parent = TECH_BY_ID[rid];
    return parent && getTechLv(rid) >= parent.max;
  });
}

export function isTechLevelUpReady(): boolean {
  const tasks = getLevelUpTasks(State.techLevel);
  return tasks.every(t => (State.missionStats[t.stat] || 0) >= t.target);
}

export function checkAutoTechLevelUp(): number {
  const fromLv = State.techLevel;
  let gained = 0;
  while (isTechLevelUpReady() && gained < 20) {
    State.techLevel += 1;
    State.techPoints += 2;
    gained += 1;
  }
  if (gained > 0) {
    const gainedPoints = gained * 2;
    Hooks.updateTopHUD();
    if (State.activeTab === 'hangar' && State.hangarTab === 'tech') {
      Hooks.renderHangar();
    }
    Hooks.scheduleAutoSave('tech_auto_levelup');
    Hooks.showLevelUpModal({ fromLv, toLv: State.techLevel, gainedPoints });
  }
  return gained;
}

export function addTechExp(amount: number): void {
  if (!amount || amount <= 0) return;
  State.techExp += amount;
  State.missionStats.battleExp = (State.missionStats.battleExp || 0) + amount;
  Hooks.updateTopHUD();
  checkAutoTechLevelUp();
}

export const HEX_METERS = 20; // 每格六角中心距 ≈ 20 米真實 GPS 步行距離
export const HEX_DISPLAY_KM = 20; // 遊戲內太空航行顯示距離：1 格 = 20 km
export function formatHexDistance(hexes: number): string {
  return `${Math.round(hexes * HEX_DISPLAY_KM)}km`;
}
export const OUTPOST_TECH_ID = 'outpost_base';
const OUTPOST_LOCAL_KEY = 'df_outposts_v1';

export function getOutpostLimit(): number {
  // 經科技樹 T2「星域駐點建設」解鎖：每級可建立 +1 個駐點（Lv1~Lv3 → 1~3 個）
  return getTechLv(OUTPOST_TECH_ID);
}

export function saveOutpostsLocal(): void {
  try {
    window.localStorage.setItem(OUTPOST_LOCAL_KEY, JSON.stringify(State.outposts || []));
  } catch (_) {}
}

export function loadOutpostsLocal(): void {
  try {
    const raw = window.localStorage.getItem(OUTPOST_LOCAL_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      State.outposts = parsed;
    }
  } catch (_) {}
}

export function getFleetLimit(cls: UnitClass): number {
  const lv = getTechLv('fleet_cap');
  if (cls === 'bot') return FLEET_LIMITS.bot + lv * 3;
  if (cls === 'escort') return FLEET_LIMITS.escort + lv;
  return FLEET_LIMITS.capital + (lv >= 3 ? 1 : 0);
}

export const BASE_CREW_LIMIT = 20;
export const CREW_LIMIT_PER_TECH = 10;

export function getCrewLimit(): number {
  return BASE_CREW_LIMIT + getTechLv('crew_cap') * CREW_LIMIT_PER_TECH;
}

export function getForgeCostSteps(cls: UnitClass): number {
  const mult = Math.max(0.4, 1 - getTechLv('build_cost') * 0.10);
  return Math.round(FORGE_COST_STEPS[cls] * mult);
}

export function getRefitCostSteps(): number {
  const mult = Math.max(0.4, 1 - getTechLv('build_cost') * 0.10);
  return Math.round(REFIT_COST_STEPS * mult);
}

export function getBuildTimeSec(cls: UnitClass): number {
  const mult = Math.max(0.35, 1 - getTechLv('build_time') * 0.15);
  return Math.round(BUILD_TIME_SEC[cls] * mult);
}

export function getForgeStepCap(): number {
  let cap = BASE_FORGE_CAP + getTechLv('forge_cap') * 1500;
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  for (const u of allUnits) {
    if (!u.loadOut) continue;
    for (const pid of Object.values(u.loadOut)) {
      if (pid && PART_BY_ID[pid]) {
        cap += getPartForgeCapBonus(PART_BY_ID[pid]);
      }
    }
  }
  return cap;
}

export function computeUnitStats(cls: UnitClass, loadOut: LoadOut, loadOutMeta?: LoadOutMeta): UnitStats {
  const isBot = cls === 'bot';
  const slots = getSlotsForClass(cls);
  let hp = 0, armor = 0, energyCap = 0, energyUse = 0;
  let speed = isBot ? 28 : 16;
  let evade = 0, accuracy = isBot ? 74 : 68, crit = 6, lockSpeed = 1, ecm = 0;
  let damage = 0, fireRate = 1, range = isBot ? 100 : 180, weaponType = isBot ? 'kinetic' : 'laser';
  let subDamage = 0, subRate = 0, subType: string | null = null, regen = 0, size = 1.0;
  let hullColor = isBot ? '#ffbe3b' : (cls === 'capital' ? '#6ea8fe' : '#7ee787');
  let armorColor: string | null = null;
  let armorStyle: string | null = null;
  let weaponColor = '#00e5ff';
  let weaponStyle = isBot ? 'mg' : 'beam';
  let subWeaponColor: string | null = null;
  let subWeaponStyle: string | null = null;
  let engineColor = '#38b6ff';
  let engineStyle = 'ion';
  let bridgeColor = '#90e0ef';
  let bridgeStyle = 'std';
  let coreColor = '#ffbe3b';
  let coreStyle = isBot ? 'cell' : 'fission';
  let gadgetColor: string | null = null;
  let gadgetStyle: string | null = null;
  let hullStyle = isBot ? 'drone' : (cls === 'capital' ? 'ark' : 'frigate');
  const missingRequired: string[] = [];

  let cryHpPct = 0;
  let cryDmgPct = 0;

  for (const s of slots) {
    const pid = loadOut[s.key];
    const part = pid ? PART_BY_ID[pid] : null;
    if (!part) {
      if (s.required) missingRequired.push(s.label);
      continue;
    }
    if (part.powerDelta >= 0) energyCap += part.powerDelta;
    else energyUse += -part.powerDelta;

    const st = part.stats || {};
    if (st.hp) hp += st.hp;
    if (st.armor) armor += st.armor;
    if (st.speed) speed += st.speed;
    if (st.evade) evade += st.evade;
    if (st.accuracy) accuracy = Math.max(accuracy, st.accuracy) + (s.key === 'gadget' ? st.accuracy : 0);
    if (st.crit) crit += st.crit;
    if (st.lockSpeed) lockSpeed = st.lockSpeed;
    if (st.ecm) ecm += st.ecm;
    if (st.damage) damage += st.damage;
    if (st.fireRate) fireRate = st.fireRate;
    if (st.range) range = st.range;
    if (st.weaponType) weaponType = st.weaponType;
    if (st.subDamage) subDamage += st.subDamage;
    if (st.subRate) subRate = st.subRate;
    if (st.subType) subType = st.subType;
    if (st.regen) regen += st.regen;
    if (s.key === 'hull') {
      hullColor = part.color;
      hullStyle = part.style;
      size = st.size || 1.0;
    }
    if (s.key === 'armor') { armorColor = part.color; armorStyle = part.style; }
    if (s.key === 'weapon1') { weaponColor = part.color; weaponStyle = part.style; }
    if (s.key === 'weapon2') { subWeaponColor = part.color; subWeaponStyle = part.style; }
    if (s.key === 'engine') { engineColor = part.color; engineStyle = part.style; }
    if (s.key === 'bridge') { bridgeColor = part.color; bridgeStyle = part.style; }
    if (s.key === 'core') { coreColor = part.color; coreStyle = part.style; }
    if (s.key === 'gadget') { gadgetColor = part.color; gadgetStyle = part.style; }

    // 累加該部件凹槽內鑲嵌嘅技術晶石加成
    const inst = loadOutMeta?.[s.key];
    if (inst && Array.isArray(inst.crystals)) {
      for (const cid of inst.crystals) {
        const cry = cid ? CRYSTAL_BY_ID[cid] : null;
        if (!cry) continue;
        const cs = cry.stats;
        if (cs.hpPct) cryHpPct += cs.hpPct;
        if (cs.damagePct) cryDmgPct += cs.damagePct;
        if (cs.armorFlat) armor += cs.armorFlat;
        if (cs.speedFlat) speed += cs.speedFlat;
        if (cs.evadeFlat) evade += cs.evadeFlat;
        if (cs.accuracyFlat) accuracy += cs.accuracyFlat;
        if (cs.critFlat) crit += cs.critFlat;
        if (cs.regenFlat) regen += cs.regenFlat;
        if (cs.powerDeltaFlat) energyUse = Math.max(1, energyUse + cs.powerDeltaFlat);
      }
    }
  }

  const hpTechMult = (1 + getTechLv('combat_core') * 0.15) * (1 + cryHpPct);
  const atkTechMult = (1 + getTechLv('combat_core') * 0.12) * (1 + cryDmgPct);
  const powerOver = energyUse > energyCap;
  return {
    hp: Math.max(10, Math.round(hp * hpTechMult)),
    armor: Math.round(armor),
    energyCap,
    energyUse,
    powerOver,
    speed: Math.round(speed),
    evade: Math.min(60, Math.round(evade)),
    accuracy: Math.min(99, Math.round(accuracy)),
    crit: Math.min(75, Math.round(crit)),
    lockSpeed,
    ecm,
    damage: Math.round(damage * atkTechMult),
    fireRate,
    range,
    weaponType,
    subDamage: Math.round(subDamage * atkTechMult),
    subRate,
    subType,
    regen,
    size,
    hullColor,
    armorColor,
    armorStyle,
    weaponColor,
    weaponStyle,
    subWeaponColor,
    subWeaponStyle,
    engineColor,
    engineStyle,
    bridgeColor,
    bridgeStyle,
    coreColor,
    coreStyle,
    gadgetColor,
    gadgetStyle,
    hullStyle,
    missingRequired
  };
}

export function createUnit(cls: UnitClass, name: string, loadOut: LoadOut, loadOutMeta?: LoadOutMeta): FleetUnit {
  return {
    id: genUniqueId('u'),
    cls,
    name,
    loadOut: { ...loadOut },
    loadOutMeta: ensureLoadOutMeta(loadOut, loadOutMeta),
    hpRatio: 1.0 // 0.0~1.0，戰鬥損耗持久保存，0→100% 需 30 分鐘或去補給站瞬修
  };
}

export function addWalkingSteps(rawSteps: number): void {
  State.stepCarry += rawSteps;
  const whole = Math.floor(State.stepCarry);
  if (whole <= 0) return;
  State.stepCarry -= whole;

  let rem = whole;
  // 優先注入仍在充能階段 (stage === 'fueling') 的建造任務
  for (const job of State.buildQueue) {
    if (rem <= 0) break;
    if (job.stage !== 'fueling') continue;
    const needMore = job.need - job.done;
    const put = Math.min(rem, needMore);
    job.done += put;
    rem -= put;
    if (job.done >= job.need) {
      job.stage = 'building';
      job.timeLeft = getBuildTimeSec(job.cls);
      SFX.shield();
      Hooks.toast(`⚡ ${job.name} 動能注滿！已進入開發倒數（${fmtSec(job.timeLeft)}）`, 'success');
    }
  }
  if (rem > 0) {
    const cap = getForgeStepCap();
    const before = State.forgeSteps;
    const room = Math.max(0, cap - State.forgeSteps);
    const absorbed = Math.min(room, rem);
    State.forgeSteps += absorbed;
    const overflow = rem - absorbed;
    if (overflow > 0 && getTechLv('step_overflow') > 0) {
      const mGain = Math.max(1, Math.floor(overflow / 10));
      const cGain = Math.max(1, Math.floor(overflow / 15));
      State.metal += mGain;
      State.coins += cGain;
      if (Date.now() - lastCapWarnAt > 6000) {
        lastCapWarnAt = Date.now();
        Hooks.toast(`超頻轉化：溢出 ${overflow} 步 → 金屬 +${mGain}、金幣 +${cGain}`, 'loot');
      }
    } else if (State.forgeSteps >= cap && before < cap && (Date.now() - lastCapWarnAt > 8000)) {
      lastCapWarnAt = Date.now();
      Hooks.toast(`鍛造動能已達上限（${cap.toLocaleString()} 步）！點滿 T4「步數超頻轉化」可把溢出轉成資源`, 'loot');
    }
  }
  Hooks.updateTopHUD();
  if (State.activeTab === 'hangar' && State.hangarTab === 'build') {
    Hooks.updateQueueDom();
  }
  Hooks.scheduleAutoSave('steps');
}

export function initGameData(createInitialCandidate?: () => GameState['crewPool'][number]): void {
  loadFleetNameLocal();
  // 初始艦隊：1 艘已組裝主艦
  const initFlagship = createUnit('capital', '曙光號 I', {
    hull: 'sh_cap_std',
    core: 'sc_sml',
    engine: 'se_std',
    bridge: 'sb_std',
    weapon1: 'sw1_las',
    armor: 'sa_lgt',
    weapon2: 'sw2_msl'
  });
  State.fleet.capital.push(initFlagship);
  if (State.crew[0]) State.crew[0].assignedUnitId = initFlagship.id;
  if (createInitialCandidate) {
    State.crewPool.push(createInitialCandidate());
  }

  // 初始倉庫：足夠組裝 1 艘副艦 + 2 台機械人 的必須部件，外加幾件選配
  addPart('sh_esc_std', 1);
  addPart('sc_std', 1);
  addPart('se_std', 1);
  addPart('sb_std', 1);
  addPart('sw1_las', 1);
  addPart('sa_lgt', 1);
  addPart('sw2_flk', 1);

  addPart('bh_std', 2);
  addPart('bc_std', 2);
  addPart('bw1_gun', 2);
  addPart('ba_std', 1);
  addPart('be_std', 2);
  addPart('be_jet', 1);
  addPart('be_agv', 1);
  addPart('bw1_rkt', 1);
  addPart('sw1_rkt', 1);
  addPart('se_agv', 1);
  addPart('bw1_swd', 1);
}
