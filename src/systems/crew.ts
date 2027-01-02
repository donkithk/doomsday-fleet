import type { CrewMember, CrewPersonality, CrewRank, CrewRole, CrewSkill, FleetUnit } from '../types';
import { SFX } from './sfx';
import { Hooks, State, genUniqueId } from './state';
import { toast } from './ui';

export const CREW_RANK_META: Record<CrewRank, { label: string; color: string; mult: number; weight: number }> = {
  common:    { label: '普通', color: '#9ad1ff', mult: 1.0,  weight: 55 },
  rare:      { label: '稀有', color: '#38f28d', mult: 1.35, weight: 28 },
  epic:      { label: '史詩', color: '#c77dff', mult: 1.75, weight: 13 },
  legendary: { label: '傳說', color: '#ffbe3b', mult: 2.3,  weight: 4 }
};

export const CREW_ROLE_META: Record<CrewRole, { label: string; matchCls: 'capital' | 'escort' | 'bot'; short: string }> = {
  captain: { label: '艦長', matchCls: 'capital', short: '主艦適性' },
  crew:    { label: '船員', matchCls: 'escort',  short: '副艦適性' },
  pilot:   { label: '駕駛員', matchCls: 'bot',   short: '機械人適性' }
};

export interface PersonalityMeta {
  id: CrewPersonality;
  label: string;
  color: string;
  short: string;
  rangeFactor: number;        // 理想交戰距離倍率（<0.8 前壓近戰，>1.0 後縮遠攻）
  retreatHpRatio: number;     // 低於此血量比例時主動拉開距離後撤
  retreatSpeedMult: number;   // 後撤機動倍率
  moveSpeedMult: number;      // 整體機動推進倍率
  mainRateMult: number;       // 主武器／近距火力傾向
  subRateMult: number;        // 副武器／遠距飛彈傾向
  subRangeMult: number;       // 副武器遠距開火判定倍率
  targetMode: 'closest' | 'weakest' | 'capital';
}

export const CREW_PERSONALITY_META: Record<CrewPersonality, PersonalityMeta> = {
  brave: {
    id: 'brave', label: '勇猛', color: '#ff5c7a',
    short: '前壓近戰 · 主砲強攻',
    rangeFactor: 0.62, retreatHpRatio: 0, retreatSpeedMult: 0.15, moveSpeedMult: 1.12,
    mainRateMult: 1.14, subRateMult: 0.88, subRangeMult: 1.25, targetMode: 'closest'
  },
  timid: {
    id: 'timid', label: '膽小', color: '#7ec8ff',
    short: '後縮保命 · 遠程牽制',
    rangeFactor: 1.14, retreatHpRatio: 0.68, retreatSpeedMult: 1.28, moveSpeedMult: 1.06,
    mainRateMult: 0.90, subRateMult: 1.26, subRangeMult: 1.55, targetMode: 'closest'
  },
  calm: {
    id: 'calm', label: '冷靜', color: '#38f28d',
    short: '中距穩守 · 精準收割',
    rangeFactor: 0.88, retreatHpRatio: 0.32, retreatSpeedMult: 0.72, moveSpeedMult: 1.0,
    mainRateMult: 1.05, subRateMult: 1.06, subRangeMult: 1.38, targetMode: 'weakest'
  },
  reckless: {
    id: 'reckless', label: '狂熱', color: '#ff9f43',
    short: '猛烈突進 · 全火力傾瀉',
    rangeFactor: 0.50, retreatHpRatio: 0, retreatSpeedMult: 0, moveSpeedMult: 1.18,
    mainRateMult: 1.20, subRateMult: 0.82, subRangeMult: 1.20, targetMode: 'closest'
  },
  cautious: {
    id: 'cautious', label: '謹慎', color: '#5da9ff',
    short: '低血後撤 · 遠距支援',
    rangeFactor: 1.04, retreatHpRatio: 0.56, retreatSpeedMult: 1.08, moveSpeedMult: 1.0,
    mainRateMult: 0.95, subRateMult: 1.18, subRangeMult: 1.48, targetMode: 'closest'
  },
  sniper: {
    id: 'sniper', label: '狙擊', color: '#c77dff',
    short: '極遠站位 · 點殺主力',
    rangeFactor: 1.18, retreatHpRatio: 0.45, retreatSpeedMult: 0.95, moveSpeedMult: 0.98,
    mainRateMult: 0.96, subRateMult: 1.24, subRangeMult: 1.58, targetMode: 'capital'
  },
  decisive: {
    id: 'decisive', label: '果斷', color: '#ff6b9d',
    short: '迅捷前壓 · 速斬殘血',
    rangeFactor: 0.72, retreatHpRatio: 0.18, retreatSpeedMult: 0.40, moveSpeedMult: 1.10,
    mainRateMult: 1.12, subRateMult: 1.02, subRangeMult: 1.32, targetMode: 'weakest'
  },
  cunning: {
    id: 'cunning', label: '狡猾', color: '#ffd166',
    short: '游走拉距 · 副武收尾',
    rangeFactor: 1.06, retreatHpRatio: 0.52, retreatSpeedMult: 1.15, moveSpeedMult: 1.12,
    mainRateMult: 0.94, subRateMult: 1.22, subRangeMult: 1.50, targetMode: 'weakest'
  },
  steady: {
    id: 'steady', label: '沉穩', color: '#4cc9f0',
    short: '穩固陣線 · 均衡輸出',
    rangeFactor: 0.90, retreatHpRatio: 0.25, retreatSpeedMult: 0.50, moveSpeedMult: 0.96,
    mainRateMult: 1.04, subRateMult: 1.08, subRangeMult: 1.40, targetMode: 'closest'
  },
  aggressive: {
    id: 'aggressive', label: '激進', color: '#ff4d6d',
    short: '強襲主力 · 高頻主砲',
    rangeFactor: 0.58, retreatHpRatio: 0.10, retreatSpeedMult: 0.20, moveSpeedMult: 1.15,
    mainRateMult: 1.16, subRateMult: 0.92, subRangeMult: 1.26, targetMode: 'capital'
  },
  guardian: {
    id: 'guardian', label: '守衛', color: '#2ec4b6',
    short: '前中堅守 · 穩健抗壓',
    rangeFactor: 0.78, retreatHpRatio: 0.15, retreatSpeedMult: 0.30, moveSpeedMult: 0.95,
    mainRateMult: 1.02, subRateMult: 1.12, subRangeMult: 1.36, targetMode: 'closest'
  },
  skirmisher: {
    id: 'skirmisher', label: '游擊', color: '#a8f07a',
    short: '高速繞襲 · 靈活牽制',
    rangeFactor: 0.95, retreatHpRatio: 0.42, retreatSpeedMult: 1.18, moveSpeedMult: 1.20,
    mainRateMult: 1.03, subRateMult: 1.15, subRangeMult: 1.46, targetMode: 'weakest'
  }
};

export const CREW_PERSONALITY_LIST: CrewPersonality[] = [
  'brave', 'timid', 'calm', 'reckless', 'cautious', 'sniper',
  'decisive', 'cunning', 'steady', 'aggressive', 'guardian', 'skirmisher'
];

export const CREW_STAT_BAR_SCALE = 36; // 能力條視覺基準上限（涵蓋傳說潛力上限）

const RANK_CAP_RANGE: Record<CrewRank, { minBonus: number; maxBonus: number; hardCap: number }> = {
  common:    { minBonus: 3, maxBonus: 12, hardCap: 22 },
  rare:      { minBonus: 5, maxBonus: 14, hardCap: 28 },
  epic:      { minBonus: 7, maxBonus: 16, hardCap: 34 },
  legendary: { minBonus: 9, maxBonus: 18, hardCap: 42 }
};

function hashCrewSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rollCrewPersonality(): CrewPersonality {
  return CREW_PERSONALITY_LIST[Math.floor(Math.random() * CREW_PERSONALITY_LIST.length)];
}

export function rollCrewStatCap(baseVal: number, rank: CrewRank, rng: () => number = Math.random): number {
  const cfg = RANK_CAP_RANGE[rank] || RANK_CAP_RANGE.common;
  const bonus = cfg.minBonus + Math.floor(rng() * (cfg.maxBonus - cfg.minBonus + 1));
  return Math.max(baseVal + 2, Math.min(cfg.hardCap, baseVal + bonus));
}

/** 確保任何新舊人員皆具備性格、個別潛力上限與出戰場次（舊存檔以 ID 穩定推導，唔會跳動） */
export function ensureCrewTraits(cr: CrewMember): CrewMember {
  let seed = hashCrewSeed(`${cr.id}|${cr.name}|${cr.rank}`);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  if (!cr.personality || !CREW_PERSONALITY_META[cr.personality]) {
    cr.personality = CREW_PERSONALITY_LIST[Math.floor(nextRand() * CREW_PERSONALITY_LIST.length)];
  }
  if (typeof cr.atkMax !== 'number' || !Number.isFinite(cr.atkMax)) {
    cr.atkMax = rollCrewStatCap(cr.atk, cr.rank, nextRand);
  }
  if (typeof cr.defMax !== 'number' || !Number.isFinite(cr.defMax)) {
    cr.defMax = rollCrewStatCap(cr.def, cr.rank, nextRand);
  }
  if (typeof cr.spdMax !== 'number' || !Number.isFinite(cr.spdMax)) {
    cr.spdMax = rollCrewStatCap(cr.spd, cr.rank, nextRand);
  }
  cr.atkMax = Math.max(cr.atk, Math.round(cr.atkMax));
  cr.defMax = Math.max(cr.def, Math.round(cr.defMax));
  cr.spdMax = Math.max(cr.spd, Math.round(cr.spdMax));
  if (typeof cr.battles !== 'number' || !Number.isFinite(cr.battles) || cr.battles < 0) {
    cr.battles = 0;
  }
  return cr;
}

export interface CrewGrowthGain {
  stat: 'atk' | 'def' | 'spd';
  label: string;
  from: number;
  to: number;
  max: number;
}

export interface CrewGrowthReport {
  crewId: string;
  name: string;
  battles: number;
  gains: CrewGrowthGain[];
}

/** 戰後依參戰場次提升出戰人員能力（各自受個人上限 atkMax/defMax/spdMax 約束） */
export function applyBattleCrewGrowth(unitIds: string[], victory: boolean): CrewGrowthReport[] {
  const unitSet = new Set(unitIds);
  const reports: CrewGrowthReport[] = [];
  const statDefs: Array<{ stat: 'atk' | 'def' | 'spd'; maxKey: 'atkMax' | 'defMax' | 'spdMax'; label: string }> = [
    { stat: 'atk', maxKey: 'atkMax', label: '攻' },
    { stat: 'def', maxKey: 'defMax', label: '防' },
    { stat: 'spd', maxKey: 'spdMax', label: '速' }
  ];

  for (const cr of State.crew) {
    if (!cr.assignedUnitId || !unitSet.has(cr.assignedUnitId)) continue;
    ensureCrewTraits(cr);
    cr.battles = (cr.battles || 0) + 1;

    const uncapped = statDefs.filter(d => cr[d.stat] < (cr[d.maxKey] ?? cr[d.stat]));
    if (uncapped.length === 0) continue;

    // 勝利必升 1 項（35% 機率再升第 2 項）；敗退／討伐出擊每 2 場或 50% 機率升 1 項
    const rolls = victory
      ? (uncapped.length > 1 && Math.random() < 0.35 ? 2 : 1)
      : ((cr.battles % 2 === 0 || Math.random() < 0.5) ? 1 : 0);

    const gains: CrewGrowthGain[] = [];
    const pool = [...uncapped];
    for (let r = 0; r < rolls && pool.length > 0; r++) {
      const idx = Math.floor(Math.random() * pool.length);
      const pick = pool.splice(idx, 1)[0];
      const maxVal = cr[pick.maxKey] ?? cr[pick.stat];
      if (cr[pick.stat] < maxVal) {
        const from = cr[pick.stat];
        cr[pick.stat] = Math.min(maxVal, from + 1);
        gains.push({ stat: pick.stat, label: pick.label, from, to: cr[pick.stat], max: maxVal });
      }
    }
    if (gains.length > 0) {
      reports.push({ crewId: cr.id, name: cr.name, battles: cr.battles, gains });
    }
  }
  return reports;
}

export const CREW_SKILLS: CrewSkill[] = [
  { name: '齊射增幅', desc: '砲火傷害 +8%' },
  { name: '護盾偏轉', desc: '裝甲 HP +10%' },
  { name: '急修協議', desc: '維修速度加快' },
  { name: '雷射過載', desc: '暴擊傷害提升' },
  { name: '精準鎖定', desc: '命中率 +6%' },
  { name: '能量節流', desc: '武器耗能下降' }
];

const CREW_MALE_NAMES = ['卡洛', '雷克斯', '凱文', '諾亞', '傑克', '阿修', '達克', '馬克斯', '里昂', '泰德', '加百列', '賽門'];
const CREW_FEMALE_NAMES = ['露娜', '蘇菲', '星語', '維拉', '伊甸', '菲奧娜', '小葵', '克萊兒', '愛麗絲', '莎拉', '芙蕾', '莉莉'];
const CREW_SUITS = ['#00e5ff', '#38f28d', '#ff5c7a', '#ffbe3b', '#c77dff', '#5da9ff'];
const CREW_HAIRS = ['#2c3e50', '#6c4f3d', '#1d1b2f', '#b5651d', '#d9d9d9', '#4a235a'];
export const CREW_POOL_MAX = 6;
export const RECRUIT_INTERVAL_SEC = 600;

export function rollCrewRank(): CrewRank {
  const r = Math.random() * 100;
  if (r < 4) return 'legendary';
  if (r < 17) return 'epic';
  if (r < 45) return 'rare';
  return 'common';
}

export function generateCrewCandidate(): CrewMember {
  const rank = rollCrewRank();
  const rm = CREW_RANK_META[rank];
  const roles: CrewRole[] = ['captain', 'crew', 'pilot'];
  const role = roles[Math.floor(Math.random() * roles.length)];
  const gender: 'female' | 'male' = Math.random() < 0.5 ? 'female' : 'male';
  const namePool = gender === 'female' ? CREW_FEMALE_NAMES : CREW_MALE_NAMES;
  const name = namePool[Math.floor(Math.random() * namePool.length)];
  const poolCopy = [...CREW_SKILLS];
  const pickSkill = (): CrewSkill => {
    const i = Math.floor(Math.random() * poolCopy.length);
    return poolCopy.splice(i, 1)[0];
  };
  const skill = pickSkill();
  const skill2 = (rank === 'legendary') ? pickSkill() : null;
  const base = () => Math.round((4 + Math.random() * 6) * rm.mult);
  const atk = base();
  const def = base();
  const spd = base();
  return {
    id: genUniqueId('c'),
    name, gender, rank, role,
    hp: 100,
    atk, def, spd,
    atkMax: rollCrewStatCap(atk, rank),
    defMax: rollCrewStatCap(def, rank),
    spdMax: rollCrewStatCap(spd, rank),
    personality: rollCrewPersonality(),
    battles: 0,
    skill,
    skill2,
    color: CREW_SUITS[Math.floor(Math.random() * CREW_SUITS.length)],
    hair: CREW_HAIRS[Math.floor(Math.random() * CREW_HAIRS.length)],
    accent: rm.color,
    assignedUnitId: null
  };
}

export function addCrewCandidate(sourceLabel = '定期招募'): CrewMember | null {
  if (State.crewPool.length >= CREW_POOL_MAX) {
    toast(`候補人員名單已滿（${CREW_POOL_MAX}/${CREW_POOL_MAX}），暫時無法納入「${sourceLabel}」人員`, 'danger');
    return null;
  }
  const cand = generateCrewCandidate();
  State.crewPool.push(cand);
  const rm = CREW_RANK_META[cand.rank];
  SFX.pickup();
  toast(`👨‍🚀 [${sourceLabel}] 招募到 [${rm.label}] ${cand.name}（${CREW_ROLE_META[cand.role].label}）！已放入候補名單`, 'success');
  if (State.activeTab === 'hangar' && State.hangarTab === 'crew') Hooks.renderHangar();
  return cand;
}

export function getUnitPilot(unitId: string | null | undefined): CrewMember | null {
  if (!unitId) return null;
  return State.crew.find(c => c.assignedUnitId === unitId) || null;
}

export function autoAssignIdleCrew(unit: FleetUnit | null | undefined): CrewMember | null {
  if (!unit) return null;
  const roleMatch = State.crew.find(c => !c.assignedUnitId && CREW_ROLE_META[c.role].matchCls === unit.cls);
  const pick = roleMatch || State.crew.find(c => !c.assignedUnitId);
  if (pick) pick.assignedUnitId = unit.id;
  return pick || null;
}

export function drawCrewAvatarToCanvas(canvas: HTMLCanvasElement, cr: CrewMember): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const s = W / 24;
  const px = (x: number, y: number, w: number, h: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(Math.floor(x * s), Math.floor(y * s), Math.ceil(w * s), Math.ceil(h * s));
  };

  // 穩定雜湊種子：令每人臉型/髮型/膚色固定且有變化
  let seed = 0;
  const str = String(cr.id || cr.name || 'x');
  for (let i = 0; i < str.length; i++) seed = (seed * 31 + str.charCodeAt(i)) & 0xffff;
  const hairStyle = seed % 4;
  const skins = [
    { base: '#f5cfa3', hi: '#ffe4c4', sh: '#d4a373' },
    { base: '#eac096', hi: '#f7d8b5', sh: '#c68f65' },
    { base: '#d9a47a', hi: '#e8bd98', sh: '#b07850' },
    { base: '#b9835b', hi: '#cf9b74', sh: '#8c5d3c' }
  ];
  const skin = skins[(seed >> 2) % skins.length];
  const isLeg = cr.rank === 'legendary';
  const isEpic = cr.rank === 'epic';
  const accent = cr.accent || (CREW_RANK_META[cr.rank] ? CREW_RANK_META[cr.rank].color : '#00e5ff');
  const suit = cr.color || '#00e5ff';
  const hair = cr.hair || '#2c3e50';

  // 1. 分層星域背景 + 階級光暈
  px(0, 0, 24, 24, isLeg ? '#1d1404' : (isEpic ? '#140c24' : '#050c1d'));
  px(1, 1, 22, 22, isLeg ? '#2b1c07' : (isEpic ? '#1b1130' : '#091630'));
  px(3, 2, 18, 16, isLeg ? '#3a260a' : '#0e2042');
  // 背景微星點
  px(2 + (seed % 4), 2, 1, 1, '#ffffff');
  px(19 - (seed % 3), 4, 1, 1, accent);
  px(20, 12, 1, 1, 'rgba(255,255,255,0.65)');
  px(3, 10, 1, 1, accent);
  // 傳說級四角金輝
  if (isLeg) {
    px(0, 0, 3, 1, '#ffbe3b'); px(0, 0, 1, 3, '#ffbe3b');
    px(21, 0, 3, 1, '#ffbe3b'); px(23, 0, 1, 3, '#ffbe3b');
    px(0, 23, 3, 1, '#ffbe3b'); px(0, 21, 1, 3, '#ffbe3b');
    px(21, 23, 3, 1, '#ffbe3b'); px(23, 21, 1, 3, '#ffbe3b');
  }

  // 2. 太空制服肩甲 + 陰影 + 高光邊
  px(3, 18, 18, 6, '#141e30');
  px(4, 17, 16, 7, suit);
  px(4, 17, 16, 1, 'rgba(255,255,255,0.35)'); // 肩部高光
  px(2, 19, 3, 5, '#1e2c44'); px(19, 19, 3, 5, '#1e2c44'); // 護肩暗部
  px(3, 19, 2, 2, accent); px(19, 19, 2, 2, accent); // 肩章徽章
  px(9, 17, 6, 7, '#0b1426'); // 內領
  px(10, 18, 4, 1, accent);   // 領口光帶
  px(11, 20, 2, 4, 'rgba(255,255,255,0.18)');
  // 胸口階級條
  px(6, 21, 2, 1, '#ffd166');
  if (isLeg || isEpic || cr.rank === 'rare') px(6, 22, 2, 1, accent);

  // 3. 頸部與陰影
  px(10, 14, 4, 4, skin.sh);
  px(10, 14, 4, 1, '#6d4732');

  const isFemale = cr.gender === 'female';

  // 4. 後層長髮（女性）
  if (isFemale) {
    if (hairStyle % 2 === 0) {
      px(4, 6, 3, 12, hair); px(17, 6, 3, 12, hair); // 柔順披肩長髮
      px(5, 15, 2, 4, hair); px(17, 15, 2, 4, hair);
    } else {
      px(5, 6, 2, 9, hair); px(17, 6, 2, 9, hair);   // 俐落鮑伯頭
      px(18, 4, 3, 7, hair);                         // 側馬尾
    }
  }

  // 5. 臉部（男性方顎／女性尖柔下巴）
  px(7, 7, 10, 7, skin.base);
  if (isFemale) {
    px(8, 14, 8, 1, skin.base);
    px(9, 15, 6, 1, skin.sh);
  } else {
    px(7, 14, 10, 1, skin.base);
    px(8, 15, 8, 1, skin.sh);
    px(7, 12, 1, 2, skin.sh); px(16, 12, 1, 2, skin.sh); // 男性下顎線條
  }
  px(8, 8, 8, 2, skin.hi);
  px(6, 10, 1, 3, skin.sh); px(17, 10, 1, 3, skin.sh);
  // 腮紅與唇色
  if (isFemale) {
    px(8, 12, 2, 1, 'rgba(255,110,145,0.42)');
    px(14, 12, 2, 1, 'rgba(255,110,145,0.42)');
    px(11, 14, 2, 1, '#d96b7c');
  } else {
    px(10, 14, 4, 1, '#8e5148');
  }
  px(11, 12, 1, 1, skin.sh);

  // 6. 眼睛 / 崗位專屬裝備
  if (cr.role === 'pilot') {
    px(6, 9, 12, 3, '#0b1829');
    px(7, 10, 10, 2, isFemale ? '#ff7ab6' : '#00e5ff');
    px(8, 10, 3, 1, '#ffffff');
    px(13, 10, 2, 1, '#e0f7ff');
    px(8, 16, 8, 2, '#22334d');
    px(10, 16, 4, 1, isFemale ? '#ff7ab6' : '#00e5ff');
  } else {
    // 女性眼睫毛更明顯，男性眉型更厚實
    px(8, 10, 2, 2, '#ffffff'); px(14, 10, 2, 2, '#ffffff');
    px(9, 10, 1, 2, '#1a2639'); px(14, 10, 1, 2, '#1a2639');
    px(9, 10, 1, 1, '#ffffff'); px(14, 10, 1, 1, '#ffffff');
    if (isFemale) {
      px(7, 9, 3, 1, '#1a1020'); px(14, 9, 3, 1, '#1a1020'); // 眼線睫毛
      px(8, 8, 2, 1, hair); px(14, 8, 2, 1, hair);
    } else {
      px(7, 9, 4, 1, hair); px(13, 9, 4, 1, hair); // 粗眉
    }
    if (cr.role === 'crew') {
      px(5, 9, 2, 4, '#24344d');
      px(5, 10, 1, 2, '#38f28d');
      px(6, 13, 3, 1, '#38f28d');
    }
  }

  // 7. 前額瀏海與性別髮型高光
  px(6, 4, 12, 4, hair);
  px(7, 3, 10, 2, hair);
  px(8, 4, 6, 1, 'rgba(255,255,255,0.26)');
  if (isFemale) {
    px(6, 7, 2, 5, hair); px(16, 7, 2, 5, hair);
    px(8, 7, 3, 2, hair); px(12, 7, 2, 1, hair); // 空氣瀏海
    if (hairStyle % 2 === 1) px(17, 4, 1, 2, accent); // 髮夾/髮圈裝飾
  } else if (hairStyle % 2 === 0) {
    px(6, 7, 1, 3, hair); px(17, 7, 1, 3, hair); // 男性俐落短髮
    px(9, 6, 2, 2, hair);
  } else {
    px(7, 2, 2, 2, hair); px(12, 2, 3, 1, hair); // 男性刺髮
    px(6, 7, 2, 2, hair); px(16, 7, 2, 2, hair);
  }

  // 7. 艦長帽徽（僅艦長）
  if (cr.role === 'captain') {
    px(5, 2, 14, 3, '#101d36');
    px(6, 5, 12, 1, '#080e1a'); // 帽沿陰影
    px(11, 2, 2, 2, '#ffbe3b'); // 金色星徽
    px(7, 4, 10, 1, accent);    // 帽帶
  }
}

export function renderCrewPortraits(): void {
  const strip = document.getElementById('crew-strip');
  if (!strip) return;
  strip.innerHTML = '';
  State.crew.slice(0, 3).forEach((cr) => {
    const card = document.createElement('div');
    card.className = 'crew-card';
    const cv = document.createElement('canvas');
    cv.width = 24; cv.height = 24;
    cv.className = 'pixelated';
    drawCrewAvatarToCanvas(cv, cr);

    const meta = document.createElement('div');
    meta.className = 'crew-meta';
    meta.innerHTML = `<span class="crew-name">${cr.name}</span><div class="crew-bar"><i style="width:${cr.hp}%"></i></div>`;
    card.appendChild(cv);
    card.appendChild(meta);
    strip.appendChild(card);
  });
}
