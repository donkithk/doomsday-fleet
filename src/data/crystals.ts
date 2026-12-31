import crystalAtkIcon from '../assets/crystal-atk.jpg';
import crystalCrtIcon from '../assets/crystal-crt.jpg';
import crystalHpIcon from '../assets/crystal-hp.jpg';
import crystalPwrIcon from '../assets/crystal-pwr.jpg';
import crystalSpdIcon from '../assets/crystal-spd.jpg';
import type { PartInstance, Rarity, TechCrystal } from '../types';

/* =========================================================
 * 技術晶石目錄與零件凹槽機率（數據驅動，之後可隨時擴充／調數）
 * ========================================================= */

export const CRYSTAL_UNSOCKET_COST = 50; // 拆下 1 顆晶石消耗 50 金幣（退回倉庫）

export const CRYSTAL_ICON_BY_ID: Record<string, string> = {
  cry_atk: crystalAtkIcon,
  cry_hp: crystalHpIcon,
  cry_spd: crystalSpdIcon,
  cry_pwr: crystalPwrIcon,
  cry_crt: crystalCrtIcon
};

export function renderCrystalIconHtml(crystalId: string, size = 18): string {
  const src = CRYSTAL_ICON_BY_ID[crystalId];
  const cry = CRYSTAL_BY_ID[crystalId];
  if (!src) {
    return `<span style="color:${cry?.color || '#00e5ff'}">◆</span>`;
  }
  const color = cry?.color || '#00e5ff';
  return `<img class="crystal-ico" src="${src}" alt="${cry?.name || crystalId}" width="${size}" height="${size}" style="--cry-glow:${color};width:${size}px;height:${size}px">`;
}

export const CRYSTAL_CATALOG: TechCrystal[] = [
  {
    id: 'cry_atk',
    name: '赤焰火力晶石',
    color: '#ff5c7a',
    rarity: 'rare',
    stats: { damagePct: 0.08 },
    desc: '主／副武傷害 +8%'
  },
  {
    id: 'cry_hp',
    name: '蒼穹裝甲晶石',
    color: '#38a8ff',
    rarity: 'uncommon',
    stats: { hpPct: 0.10, armorFlat: 2 },
    desc: '裝甲 HP +10%｜減傷 +2'
  },
  {
    id: 'cry_spd',
    name: '疾風推進晶石',
    color: '#38f28d',
    rarity: 'uncommon',
    stats: { speedFlat: 8, evadeFlat: 4 },
    desc: '航速 +8｜閃避 +4%'
  },
  {
    id: 'cry_pwr',
    name: '脈衝節能晶石',
    color: '#ffbe3b',
    rarity: 'common',
    stats: { accuracyFlat: 6, powerDeltaFlat: -3 },
    desc: '命中 +6%｜耗電 -3⚡'
  },
  {
    id: 'cry_crt',
    name: '裂空暴擊晶石',
    color: '#c77dff',
    rarity: 'epic',
    stats: { critFlat: 6, damagePct: 0.05 },
    desc: '暴擊 +6%｜主武傷 +5%'
  }
];

export const CRYSTAL_BY_ID: Record<string, TechCrystal> = Object.fromEntries(
  CRYSTAL_CATALOG.map(c => [c.id, c])
);

export function rollRandomCrystal(): TechCrystal {
  return CRYSTAL_CATALOG[Math.floor(Math.random() * CRYSTAL_CATALOG.length)];
}

/**
 * 依零件稀有度隨機擲出凹槽數（0–2 槽，僅傳說零件有 10% 機會出 2 槽）
 * - common:   0 槽 85% / 1 槽 15%
 * - uncommon: 0 槽 65% / 1 槽 35%
 * - rare:     0 槽 40% / 1 槽 60%
 * - epic:     0 槽 25% / 1 槽 65% / 2 槽 10%
 */
export function rollPartSockets(rarity: Rarity): 0 | 1 | 2 {
  const r = Math.random();
  if (rarity === 'epic') {
    if (r < 0.10) return 2;
    if (r < 0.75) return 1;
    return 0;
  }
  if (rarity === 'rare') return r < 0.60 ? 1 : 0;
  if (rarity === 'uncommon') return r < 0.35 ? 1 : 0;
  return r < 0.15 ? 1 : 0;
}

export function formatSocketText(inst?: PartInstance | null): string {
  if (!inst || inst.sockets <= 0) return '';
  let out = '';
  for (let i = 0; i < inst.sockets; i++) {
    out += inst.crystals[i] ? '◆' : '◇';
  }
  return out;
}

export interface SocketPipOptions {
  dataAttr?: string;
  dataVal?: string;
}

export function renderSocketPipsHtml(inst?: PartInstance | null, opts?: SocketPipOptions): string {
  if (!inst || inst.sockets <= 0) return '';
  const interactive = !!(opts?.dataAttr && opts?.dataVal);
  const pips: string[] = [];
  for (let i = 0; i < inst.sockets; i++) {
    const cid = inst.crystals[i];
    const cry = cid ? CRYSTAL_BY_ID[cid] : null;
    const pipClass = cry ? 'socket-pip filled' : 'socket-pip empty';
    const style = cry ? ` style="color:${cry.color}"` : '';
    const title = cry ? `${cry.name}（${cry.desc}）· 點擊管理凹槽 #${i + 1}` : `空凹槽 #${i + 1} · 點擊鑲嵌技術晶石`;
    const glyph = cry ? renderCrystalIconHtml(cry.id, interactive ? 14 : 12) : '◇';
    if (interactive) {
      pips.push(
        `<button type="button" class="${pipClass} clickable" ${opts!.dataAttr}="${opts!.dataVal}" data-pip-idx="${i}"${style} title="${title}">${glyph}</button>`
      );
    } else {
      pips.push(`<span class="${pipClass}"${style} title="${title}">${glyph}</span>`);
    }
  }
  return `<span class="socket-pips">${pips.join('')}</span>`;
}
