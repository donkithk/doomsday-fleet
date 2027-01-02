import type { Rarity, RaidTier } from '../types';

/* =========================================================
 * Phase 3：多人合作 Raid Boss 規格與區域刷新規則
 * - 每 2 小時於各區域固定刷新 1 隻（同區所有玩家座標同步）
 * - 佔地 4 格（2×2 斜向平行四邊形），須撥開迷霧且 3 格內方可互動
 * - 首次開啟／交戰後啟動 10 分鐘限時，限時內擊破方為勝利
 * - 每次出擊限時 60 秒、消耗 30⚡ 能量，可反覆入場無冷卻
 * ========================================================= */

export const RAID_ENTRY_ENERGY = 30;
export const RAID_SORTIE_DURATION_SEC = 60;
export const RAID_ACTIVE_DURATION_MS = 10 * 60 * 1000;     // 出場後限時 10 分鐘
export const RAID_SPAWN_WINDOW_MS = 2 * 60 * 60 * 1000;    // 每 2 小時一個刷新週期
export const RAID_PRECURSOR_WINDOW_MS = 30 * 60 * 1000;    // 出現前 30 分鐘顯示黑洞預告
export const RAID_INTERACT_HEX_RANGE = 3;                   // 3 格（60km）內可點擊互動
export const RAID_OFFSCREEN_INDICATOR_MAX_HEX = 20;         // 畫面外邊緣標記限 20 格（400km）內顯示
export const RAID_SECTOR_STRIDE = 14;                       // 每 14×14 格區域生成 1 隻共享 Boss
export const RAID_TOP_RANK_THRESHOLD = 3;                   // 前 3 名獲額外獎
export const RAID_SHARE_BONUS_THRESHOLD = 0.20;             // 或傷害佔比 ≥20% 獲額外獎

export interface RaidTierSpec {
  tier: RaidTier;
  stars: string;
  label: string;
  name: string;
  color: string;
  accent: string;
  maxHp: number;
  armor: number;
  damage: number;
  subDamage: number;
  droneCount: number;
  novaDamage: number;
  baseCrystals: number;
  bonusCrystals: number;
  baseMetal: number;
  baseCoins: number;
  baseExp: number;
  bonusPartRarities: Rarity[];
}

export const RAID_TIER_SPECS: Record<RaidTier, RaidTierSpec> = {
  1: {
    tier: 1,
    stars: '★',
    label: '精英級',
    name: '虛空獵殺巨艦「阿瑞斯」',
    color: '#ffbe3b',
    accent: '#ff6b35',
    maxHp: 5000,
    armor: 10,
    damage: 16,
    subDamage: 8,
    droneCount: 2,
    novaDamage: 22,
    baseCrystals: 1,
    bonusCrystals: 1,
    baseMetal: 220,
    baseCoins: 140,
    baseExp: 90,
    bonusPartRarities: ['uncommon', 'rare']
  },
  2: {
    tier: 2,
    stars: '★★',
    label: '霸主級',
    name: '星淵審判母艦「尼祿」',
    color: '#ff5c7a',
    accent: '#ff9f1c',
    maxHp: 15000,
    armor: 14,
    damage: 22,
    subDamage: 12,
    droneCount: 3,
    novaDamage: 32,
    baseCrystals: 2,
    bonusCrystals: 1,
    baseMetal: 420,
    baseCoins: 240,
    baseExp: 170,
    bonusPartRarities: ['rare', 'epic']
  },
  3: {
    tier: 3,
    stars: '★★★',
    label: '末日巨獸',
    name: '末日吞星巨獸「利維坦」',
    color: '#c77dff',
    accent: '#ff3b5c',
    maxHp: 35000,
    armor: 18,
    damage: 30,
    subDamage: 16,
    droneCount: 4,
    novaDamage: 45,
    baseCrystals: 2,
    bonusCrystals: 2,
    baseMetal: 680,
    baseCoins: 380,
    baseExp: 280,
    bonusPartRarities: ['epic']
  }
};

function deterministicHash(a: number, b: number, c: number): number {
  let h = (a * 374761393) ^ (b * 668265263) ^ (c * 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface DeterministicRaidSeed {
  id: string;
  tier: RaidTier;
  name: string;
  q: number;
  r: number;
  maxHp: number;
  windowIdx: number;
}

export function getCurrentRaidWindowIdx(nowMs = Date.now()): number {
  return Math.floor(nowMs / RAID_SPAWN_WINDOW_MS);
}

/**
 * 判斷未曾開打（dormant）嘅區域 Boss 係咪已過 2 小時刷新週期
 * （已開戰 active 或待領獎 defeated 唔受影響）
 */
export function isExpiredDormantRegionalRaid(
  raid: { id: string; status: string; isTest?: boolean },
  nowMs = Date.now()
): boolean {
  if (raid.isTest || raid.status !== 'dormant') return false;
  const match = /_w(\d+)$/.exec(raid.id);
  if (!match) return true;
  const win = Number(match[1]);
  return !Number.isFinite(win) || win < getCurrentRaidWindowIdx(nowMs);
}

/**
 * 依區域宏格與 2 小時週期決定性計算共享 Boss 座標與階級
 * （同區所有玩家計出完全一致嘅 id、4 格座標同階級）
 */
export function getRegionalRaidSeeds(curQ: number, curR: number, nowMs = Date.now()): DeterministicRaidSeed[] {
  const windowIdx = getCurrentRaidWindowIdx(nowMs);
  const baseRq = Math.floor(curQ / RAID_SECTOR_STRIDE);
  const baseRr = Math.floor(curR / RAID_SECTOR_STRIDE);
  const out: DeterministicRaidSeed[] = [];

  for (let dr = -1; dr <= 1; dr++) {
    for (let dq = -1; dq <= 1; dq++) {
      const rq = baseRq + dq;
      const rr = baseRr + dr;
      const h1 = deterministicHash(rq, rr, windowIdx * 3 + 1);
      const h2 = deterministicHash(rq, rr, windowIdx * 3 + 2);
      const h3 = deterministicHash(rq, rr, windowIdx * 3 + 3);
      // 保留邊界緩衝，避免 2×2 佔地跨越宏格過邊
      const offQ = 2 + Math.floor(h1 * (RAID_SECTOR_STRIDE - 4));
      const offR = 2 + Math.floor(h2 * (RAID_SECTOR_STRIDE - 4));
      const q = rq * RAID_SECTOR_STRIDE + offQ;
      const r = rr * RAID_SECTOR_STRIDE + offR;
      const tier: RaidTier = h3 < 0.15 ? 3 : (h3 < 0.50 ? 2 : 1);
      const spec = RAID_TIER_SPECS[tier];
      out.push({
        id: `raid_s${rq}_${rr}_w${windowIdx}`,
        tier,
        name: spec.name,
        q,
        r,
        maxHp: spec.maxHp,
        windowIdx
      });
    }
  }
  return out;
}
