import type { Part, Rarity, RarityMeta, SlotDef, SlotKey, UnitClass } from '../types';

export const RARITY_META: Record<Rarity, RarityMeta> = {
  common:   { label: '標準', color: '#9fb3c8', mult: 1.0, weight: 52 },
  uncommon: { label: '優良', color: '#38f28d', mult: 1.22, weight: 28 },
  rare:     { label: '稀有', color: '#38a8ff', mult: 1.48, weight: 15 },
  epic:     { label: '傳說', color: '#ffbe3b', mult: 1.82, weight: 5 }
};

export const PART_LEGEND_SKILLS: Record<string, string[]> = {
  sh_esc_epc: ['護盾再生', '能量擴容'],
  sc_ant:     ['超頻供電', '動能上限+1200'],
  sb_cmd:     ['全軍鎖定', '暴擊增幅'],
  sa_nno:     ['損耗減免', '自動修復'],
  sw1_spc:    ['貫穿射線', '灼燒核心']
};

export function getPartLegendSkills(part: Part | null | undefined): string[] {
  if (!part || part.rarity !== 'epic') return [];
  return PART_LEGEND_SKILLS[part.id] || ['核心超頻', '戰術共鳴'];
}

export const SHIP_SLOTS: SlotDef[] = [
  { key: 'hull',    label: '飛船骨架', required: true },
  { key: 'core',    label: '動力核心', required: true },
  { key: 'engine',  label: '引擎',     required: true },
  { key: 'bridge',  label: '艦橋',     required: true },
  { key: 'weapon1', label: '主武器',   required: true },
  { key: 'armor',   label: '裝甲板',   required: false },
  { key: 'weapon2', label: '副武器',   required: false }
];

export const BOT_SLOTS: SlotDef[] = [
  { key: 'hull',    label: '機械人骨架', required: true },
  { key: 'core',    label: '動力核心',   required: true },
  { key: 'weapon1', label: '主武器',     required: true },
  { key: 'armor',   label: '裝甲板',     required: false },
  { key: 'weapon2', label: '副武器',     required: false },
  { key: 'gadget',  label: '外掛配件',   required: false }
];

export const SLOT_LABEL_MAP: Record<SlotKey, string> = {
  hull: '骨架', core: '核心', engine: '引擎', bridge: '艦橋',
  weapon1: '主武器', armor: '裝甲', weapon2: '副武器', gadget: '輔助模塊'
};

export const SLOT_ORDER_MAP: Record<SlotKey, number> = {
  hull: 0, core: 1, engine: 2, bridge: 3, weapon1: 4, weapon2: 5, armor: 6, gadget: 7
};

// 基礎部件藍圖定義 (可搭配稀有度實例化)
export const PART_CATALOG: Part[] = [
  // --- 艦艇骨架 (主艦級 / 副艦級) ---
  { id: 'sh_cap_std', name: '方舟級主艦骨架', category: 'ship', shipClass: 'capital', slot: 'hull', rarity: 'common', powerDelta: -8, stats: { hp: 520, slots: 7, size: 1.0 }, color: '#6ea8fe', style: 'ark' },
  { id: 'sh_cap_hvy', name: '泰坦級堡壘骨架', category: 'ship', shipClass: 'capital', slot: 'hull', rarity: 'rare', powerDelta: -12, stats: { hp: 780, armor: 10, slots: 7, size: 1.15 }, color: '#4cc9f0', style: 'titan' },
  { id: 'sh_esc_std', name: '護衛艦基礎骨架', category: 'ship', shipClass: 'escort', slot: 'hull', rarity: 'common', powerDelta: -4, stats: { hp: 165, slots: 6, size: 1.0 }, color: '#7ee787', style: 'frigate' },
  { id: 'sh_esc_int', name: '獵隼級突擊骨架', category: 'ship', shipClass: 'escort', slot: 'hull', rarity: 'uncommon', powerDelta: -5, stats: { hp: 205, speed: 12, slots: 6, size: 1.08 }, color: '#38f28d', style: 'striker' },
  { id: 'sh_esc_epc', name: '熾天使重巡骨架', category: 'ship', shipClass: 'escort', slot: 'hull', rarity: 'epic', powerDelta: -7, stats: { hp: 295, armor: 6, slots: 7, size: 1.2 }, color: '#c77dff', style: 'seraph' },

  // --- 艦艇動力核心 ---
  { id: 'sc_std', name: '裂變反應堆 Mk.I', category: 'ship', slot: 'core', rarity: 'common', powerDelta: 45, stats: { energyCap: 45 }, color: '#ffbe3b', style: 'fission' },
  { id: 'sc_sml', name: '高出力小型反應堆', category: 'ship', slot: 'core', rarity: 'uncommon', powerDelta: 60, stats: { energyCap: 60 }, color: '#ffd166', style: 'compact' },
  { id: 'sc_fus', name: '零點聚變核心', category: 'ship', slot: 'core', rarity: 'rare', powerDelta: 82, stats: { energyCap: 82, hp: 35 }, color: '#00f5d4', style: 'fusion' },
  { id: 'sc_ant', name: '反物質星核', category: 'ship', slot: 'core', rarity: 'epic', powerDelta: 110, stats: { energyCap: 110, hp: 60 }, color: '#f15bb5', style: 'antimatter' },

  // --- 艦艇引擎 ---
  { id: 'se_std', name: '離子推進陣列', category: 'ship', slot: 'engine', rarity: 'common', powerDelta: -8, stats: { speed: 42, evade: 8 }, color: '#38b6ff', style: 'ion' },
  { id: 'se_pls', name: '脈衝矢量引擎', category: 'ship', slot: 'engine', rarity: 'uncommon', powerDelta: -10, stats: { speed: 58, evade: 15 }, color: '#00e5ff', style: 'pulse' },
  { id: 'se_wrp', name: '微型曲速翼引擎', category: 'ship', slot: 'engine', rarity: 'rare', powerDelta: -13, stats: { speed: 74, evade: 24 }, color: '#9b5de5', style: 'warp' },

  // --- 艦橋 ---
  { id: 'sb_std', name: '標準戰術艦橋', category: 'ship', slot: 'bridge', rarity: 'common', powerDelta: -6, stats: { accuracy: 78, crit: 10, lockSpeed: 1.0, ecm: 10 }, color: '#90e0ef', style: 'std' },
  { id: 'sb_snp', name: '高精準狙擊艦橋', category: 'ship', slot: 'bridge', rarity: 'rare', powerDelta: -9, stats: { accuracy: 92, crit: 24, lockSpeed: 1.35, ecm: 22 }, color: '#38a8ff', style: 'sniper' },
  { id: 'sb_cmd', name: '量子指揮中樞', category: 'ship', slot: 'bridge', rarity: 'epic', powerDelta: -11, stats: { accuracy: 96, crit: 30, lockSpeed: 1.5, ecm: 35 }, color: '#c77dff', style: 'quantum' },

  // --- 艦艇裝甲 (選配) ---
  { id: 'sa_lgt', name: '複合裝甲板', category: 'ship', slot: 'armor', rarity: 'common', powerDelta: -3, stats: { hp: 85, armor: 8 }, color: '#7c8aa6', style: 'plate' },
  { id: 'sa_hvy', name: '重型反應裝甲', category: 'ship', slot: 'armor', rarity: 'rare', powerDelta: -6, stats: { hp: 185, armor: 18 }, color: '#ff9f1c', style: 'reactive' },
  { id: 'sa_nno', name: '奈米晶格重甲', category: 'ship', slot: 'armor', rarity: 'epic', powerDelta: -7, stats: { hp: 260, armor: 25 }, color: '#e0aaff', style: 'nano' },

  // --- 艦艇主武器 ---
  { id: 'sw1_las', name: '雙聯裝光束砲', category: 'ship', slot: 'weapon1', rarity: 'common', powerDelta: -12, stats: { damage: 24, fireRate: 1.0, range: 210, weaponType: 'laser' }, color: '#00e5ff', style: 'beam' },
  { id: 'sw1_kin', name: '磁軌實彈主砲', category: 'ship', slot: 'weapon1', rarity: 'uncommon', powerDelta: -14, stats: { damage: 34, fireRate: 0.78, range: 235, weaponType: 'kinetic' }, color: '#ffd166', style: 'rail' },
  { id: 'sw1_pls', name: '超重型離子巨砲', category: 'ship', slot: 'weapon1', rarity: 'rare', powerDelta: -19, stats: { damage: 48, fireRate: 0.85, range: 255, weaponType: 'heavyLaser' }, color: '#ff4d6d', style: 'plasma' },
  { id: 'sw1_spc', name: '星穹毀滅光束', category: 'ship', slot: 'weapon1', rarity: 'epic', powerDelta: -24, stats: { damage: 68, fireRate: 0.92, range: 270, weaponType: 'heavyLaser' }, color: '#f72585', style: 'omega' },

  // --- 艦艇副武器 (選配) ---
  { id: 'sw2_msl', name: '追蹤飛彈發射巢', category: 'ship', slot: 'weapon2', rarity: 'uncommon', powerDelta: -8, stats: { subDamage: 18, subRate: 0.45, subType: 'missile' }, color: '#ffbe3b', style: 'missile' },
  { id: 'sw2_flk', name: '自動防空機砲', category: 'ship', slot: 'weapon2', rarity: 'common', powerDelta: -6, stats: { subDamage: 9, subRate: 1.4, subType: 'pd' }, color: '#a8dadc', style: 'flak' },
  { id: 'sw2_swm', name: '微蜂群魚雷艙', category: 'ship', slot: 'weapon2', rarity: 'rare', powerDelta: -11, stats: { subDamage: 28, subRate: 0.62, subType: 'missile' }, color: '#ff5d8f', style: 'torp' },

  // --- 機械人骨架 ---
  { id: 'bh_std', name: '蜂群偵察骨架', category: 'bot', slot: 'hull', rarity: 'common', powerDelta: -2, stats: { hp: 46, speed: 68, evade: 18, size: 1.0 }, color: '#ffbe3b', style: 'drone' },
  { id: 'bh_ass', name: '刃鋒突襲骨架', category: 'bot', slot: 'hull', rarity: 'uncommon', powerDelta: -3, stats: { hp: 66, speed: 82, evade: 25, size: 1.1 }, color: '#38f28d', style: 'blade' },
  { id: 'bh_hvy', name: '神盾重裝機體', category: 'bot', slot: 'hull', rarity: 'rare', powerDelta: -4, stats: { hp: 96, speed: 58, armor: 8, evade: 14, size: 1.2 }, color: '#38a8ff', style: 'mech' },

  // --- 機械人動力核心 ---
  { id: 'bc_std', name: '微型核電池', category: 'bot', slot: 'core', rarity: 'common', powerDelta: 22, stats: { energyCap: 22 }, color: '#ffd166', style: 'cell' },
  { id: 'bc_hi',  name: '高密電容核心', category: 'bot', slot: 'core', rarity: 'uncommon', powerDelta: 30, stats: { energyCap: 30 }, color: '#00f5d4', style: 'cap' },
  { id: 'bc_arc', name: '微弧反應核', category: 'bot', slot: 'core', rarity: 'rare', powerDelta: 42, stats: { energyCap: 42 }, color: '#c77dff', style: 'arc' },

  // --- 機械人主武器 ---
  { id: 'bw1_gun', name: '高速脈衝機砲', category: 'bot', slot: 'weapon1', rarity: 'common', powerDelta: -6, stats: { damage: 9, fireRate: 1.55, range: 135, weaponType: 'kinetic' }, color: '#00e5ff', style: 'mg' },
  { id: 'bw1_swd', name: '近戰光束刀', category: 'bot', slot: 'weapon1', rarity: 'uncommon', powerDelta: -7, stats: { damage: 17, fireRate: 1.35, range: 52, weaponType: 'melee' }, color: '#ff3b5c', style: 'saber' },
  { id: 'bw1_lnc', name: '聚焦雷射刺針', category: 'bot', slot: 'weapon1', rarity: 'rare', powerDelta: -9, stats: { damage: 16, fireRate: 1.75, range: 155, weaponType: 'laser' }, color: '#c77dff', style: 'lance' },

  // --- 機械人裝甲 (選配) ---
  { id: 'ba_std', name: '輕量合金甲片', category: 'bot', slot: 'armor', rarity: 'common', powerDelta: -2, stats: { hp: 22, armor: 4 }, color: '#8d99ae', style: 'shell' },
  { id: 'ba_hvy', name: '偏導裝甲護殼', category: 'bot', slot: 'armor', rarity: 'rare', powerDelta: -4, stats: { hp: 46, armor: 10 }, color: '#38a8ff', style: 'deflect' },

  // --- 機械人副武器 (選配) ---
  { id: 'bw2_rkt', name: '微型火箭莢艙', category: 'bot', slot: 'weapon2', rarity: 'uncommon', powerDelta: -5, stats: { subDamage: 11, subRate: 0.55, subType: 'missile' }, color: '#ffbe3b', style: 'pod' },
  { id: 'bw2_zap', name: '點防禦電弧砲', category: 'bot', slot: 'weapon2', rarity: 'common', powerDelta: -4, stats: { subDamage: 5, subRate: 1.3, subType: 'pd' }, color: '#64dfdf', style: 'zap' },

  // --- 機械人外掛配件 (選配) ---
  { id: 'bg_thr', name: '高機動推進背包', category: 'bot', slot: 'gadget', rarity: 'uncommon', powerDelta: -4, stats: { speed: 24, evade: 12 }, color: '#38f28d', style: 'jet' },
  { id: 'bg_rep', name: '奈米維修工具組', category: 'bot', slot: 'gadget', rarity: 'rare', powerDelta: -5, stats: { regen: 3.5, hp: 16 }, color: '#00f5d4', style: 'repair' },
  { id: 'bg_hrv', name: '物資採集掃描儀', category: 'bot', slot: 'gadget', rarity: 'common', powerDelta: -3, stats: { accuracy: 8, crit: 5 }, color: '#ffbe3b', style: 'harvest' }
];

export const PART_BY_ID: Record<string, Part> = Object.fromEntries(PART_CATALOG.map(p => [p.id, p]));

export function getSlotsForClass(cls: UnitClass): SlotDef[] {
  return cls === 'bot' ? BOT_SLOTS : SHIP_SLOTS;
}

export function getPartForgeCapBonus(part: Part | null | undefined): number {
  if (!part) return 0;
  const rBonus: Record<Rarity, number> = { common: 50, uncommon: 100, rare: 200, epic: 350 };
  if (part.slot === 'core') {
    const coreBonus: Record<Rarity, number> = { common: 200, uncommon: 400, rare: 750, epic: 1200 };
    return coreBonus[part.rarity] || 200;
  }
  if (part.slot === 'bridge' || part.slot === 'gadget') {
    const brBonus: Record<Rarity, number> = { common: 100, uncommon: 200, rare: 350, epic: 550 };
    return brBonus[part.rarity] || 100;
  }
  return rBonus[part.rarity] || 50;
}

export function describePartShort(part: Part): string {
  const st = part.stats || {};
  const segs: string[] = [];
  if (st.hp) segs.push(`HP+${st.hp}`);
  if (st.armor) segs.push(`甲+${st.armor}`);
  if (st.energyCap) segs.push(`核${st.energyCap}`);
  if (st.damage) segs.push(`傷${st.damage}`);
  if (st.subDamage) segs.push(`副傷${st.subDamage}`);
  if (st.speed) segs.push(`速+${st.speed}`);
  if (st.evade) segs.push(`閃+${st.evade}%`);
  if (st.accuracy) segs.push(`命${st.accuracy}%`);
  if (st.crit) segs.push(`暴+${st.crit}%`);
  if (st.regen) segs.push(`修+${st.regen}/s`);
  const capB = getPartForgeCapBonus(part);
  if (capB > 0) segs.push(`上限+${capB}`);
  const leg = getPartLegendSkills(part);
  if (leg.length) segs.push(`★${leg.join('+')}`);
  return segs.join(' ');
}

export function rollRandomPart(bonusRare = false): Part {
  const roll = Math.random() * 100 - (bonusRare ? 16 : 0);
  let rarity: Rarity = 'common';
  if (roll < 6) rarity = 'epic';
  else if (roll < 22) rarity = 'rare';
  else if (roll < 52) rarity = 'uncommon';

  const pool = PART_CATALOG.filter(p => p.rarity === rarity);
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : PART_CATALOG[0];
}
