import type { GameIconId } from '../systems/icons';
import type { Rarity } from '../types';

export type AchievementCategory = 'explore' | 'combat' | 'ruin' | 'station' | 'fleet' | 'tech';

export interface AchievementReward {
  metal?: number;
  coins?: number;
  energy?: number;
  parts?: number;
  partMinRarity?: Rarity;
  crystals?: number;
}

export interface AchievementDef {
  id: string;
  category: AchievementCategory;
  title: string;
  desc: string;
  target: number;
  icon: GameIconId;
  reward: AchievementReward;
}

export const ACHIEVEMENT_CATEGORIES: Array<{ key: 'all' | 'claimable' | AchievementCategory; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'claimable', label: '可領取' },
  { key: 'explore', label: '星域探索' },
  { key: 'combat', label: '星際殲滅' },
  { key: 'ruin', label: '遺蹟補給' },
  { key: 'fleet', label: '艦隊科技' },
];

export const ACHIEVEMENT_DEFS: AchievementDef[] = [
  // ── 1. 星域探索（未知區域里程碑） ──
  {
    id: 'exp_100', category: 'explore', icon: 'explore',
    title: '星海初航', desc: '累計探索 100 個未知區域', target: 100,
    reward: { metal: 120, coins: 60, parts: 1, partMinRarity: 'uncommon' }
  },
  {
    id: 'exp_300', category: 'explore', icon: 'explore',
    title: '邊境測繪師', desc: '累計探索 300 個未知區域', target: 300,
    reward: { metal: 240, coins: 120, parts: 2, partMinRarity: 'uncommon' }
  },
  {
    id: 'exp_600', category: 'explore', icon: 'explore',
    title: '深空探路者', desc: '累計探索 600 個未知區域', target: 600,
    reward: { metal: 400, coins: 200, parts: 2, partMinRarity: 'rare', crystals: 1 }
  },
  {
    id: 'exp_1000', category: 'explore', icon: 'explore',
    title: '千域開拓者', desc: '累計探索 1,000 個未知區域', target: 1000,
    reward: { metal: 700, coins: 350, parts: 3, partMinRarity: 'rare', crystals: 2 }
  },
  {
    id: 'exp_2000', category: 'explore', icon: 'explore',
    title: '星系領航王', desc: '累計探索 2,000 個未知區域', target: 2000,
    reward: { metal: 1200, coins: 600, parts: 3, partMinRarity: 'epic', crystals: 3 }
  },
  {
    id: 'exp_5000', category: 'explore', icon: 'explore',
    title: '銀河征服傳奇', desc: '累計探索 5,000 個未知區域', target: 5000,
    reward: { metal: 2500, coins: 1200, parts: 5, partMinRarity: 'epic', crystals: 5 }
  },

  // ── 2. 星際殲滅（擊敗敵人） ──
  {
    id: 'win_5', category: 'combat', icon: 'battle',
    title: '初次接戰', desc: '累計擊敗 5 支異星敵軍', target: 5,
    reward: { metal: 100, coins: 60, parts: 1, partMinRarity: 'uncommon' }
  },
  {
    id: 'win_20', category: 'combat', icon: 'battle',
    title: '異星清道夫', desc: '累計擊敗 20 支異星敵軍', target: 20,
    reward: { metal: 260, coins: 140, parts: 2, partMinRarity: 'rare', crystals: 1 }
  },
  {
    id: 'win_50', category: 'combat', icon: 'battle',
    title: '星域守護者', desc: '累計擊敗 50 支異星敵軍', target: 50,
    reward: { metal: 520, coins: 280, parts: 2, partMinRarity: 'rare', crystals: 2 }
  },
  {
    id: 'win_150', category: 'combat', icon: 'battle',
    title: '末日無雙艦隊', desc: '累計擊敗 150 支異星敵軍', target: 150,
    reward: { metal: 1200, coins: 650, parts: 3, partMinRarity: 'epic', crystals: 3 }
  },

  // ── 3. 遺蹟考古（搜刮廢墟） ──
  {
    id: 'ruin_5', category: 'ruin', icon: 'tech_ruin_sensor',
    title: '廢墟尋寶人', desc: '累計搜刮 5 座太空廢墟', target: 5,
    reward: { metal: 100, coins: 80, parts: 1, partMinRarity: 'uncommon' }
  },
  {
    id: 'ruin_25', category: 'ruin', icon: 'tech_ruin_sensor',
    title: '古文明專家', desc: '累計搜刮 25 座太空廢墟', target: 25,
    reward: { metal: 300, coins: 200, parts: 2, partMinRarity: 'rare', crystals: 1 }
  },
  {
    id: 'ruin_80', category: 'ruin', icon: 'tech_ruin_sensor',
    title: '失落科技大師', desc: '累計搜刮 80 座太空廢墟', target: 80,
    reward: { metal: 750, coins: 450, parts: 3, partMinRarity: 'epic', crystals: 2 }
  },

  // ── 4. 後勤補給（造訪補給站） ──
  {
    id: 'sta_5', category: 'station', icon: 'outpost',
    title: '軌道補給線', desc: '累計造訪 5 次補給站', target: 5,
    reward: { energy: 100, coins: 60, metal: 100 }
  },
  {
    id: 'sta_25', category: 'station', icon: 'outpost',
    title: '星際後勤司令', desc: '累計造訪 25 次補給站', target: 25,
    reward: { energy: 250, coins: 180, parts: 2, partMinRarity: 'rare' }
  },

  // ── 5. 艦隊規模 ──
  {
    id: 'flt_4', category: 'fleet', icon: 'tech_fleet_cap',
    title: '特遣分隊成軍', desc: '艦隊同時擁有 4 個以上單位', target: 4,
    reward: { metal: 150, coins: 100, parts: 1, partMinRarity: 'rare' }
  },
  {
    id: 'flt_12', category: 'fleet', icon: 'tech_fleet_cap',
    title: '鋼鐵大艦隊', desc: '艦隊同時擁有 12 個以上單位', target: 12,
    reward: { metal: 500, coins: 300, parts: 2, partMinRarity: 'rare', crystals: 2 }
  },
  {
    id: 'flt_25', category: 'fleet', icon: 'tech_fleet_cap',
    title: '遮天蔽日軍團', desc: '艦隊同時擁有 25 個以上單位', target: 25,
    reward: { metal: 1200, coins: 600, parts: 3, partMinRarity: 'epic', crystals: 3 }
  },

  // ── 6. 科技突破 ──
  {
    id: 'tech_3', category: 'tech', icon: 'tech',
    title: '科技啟蒙', desc: '科技等級達到 Lv.3', target: 3,
    reward: { metal: 200, coins: 120, crystals: 1 }
  },
  {
    id: 'tech_6', category: 'tech', icon: 'tech',
    title: '尖端科研樞紐', desc: '科技等級達到 Lv.6', target: 6,
    reward: { metal: 600, coins: 360, parts: 2, partMinRarity: 'rare', crystals: 2 }
  },
  {
    id: 'tech_10', category: 'tech', icon: 'tech',
    title: '星際文明巔峰', desc: '科技等級達到 Lv.10', target: 10,
    reward: { metal: 1800, coins: 900, parts: 4, partMinRarity: 'epic', crystals: 4 }
  }
];

export const ACHIEVEMENT_BY_ID: Record<string, AchievementDef> = Object.fromEntries(
  ACHIEVEMENT_DEFS.map(a => [a.id, a])
);
