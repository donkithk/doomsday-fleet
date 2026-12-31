import { PART_BY_ID } from '../data/parts';
import { shadeHex } from './sprites';
import type { LoadOut, SpriteUnitLike, UnitClass } from '../types';

/* =========================================================
 * 共用 3D 低多邊形透視單位繪製引擎（地圖 / 戰鬥 / 機庫統一）
 * 支援依部件（骨架、裝甲、主/副武器、引擎、艦橋、核心、配件）
 * 動態組裝不同立體幾何與配色
 * ========================================================= */

export type Vec3 = [number, number, number];

interface Face3D {
  pts: Vec3[];
  color: string;
  stroke?: string;
  emissive?: boolean;
  doubleSided?: boolean;
  center: Vec3;
  depthBias?: number;
}

interface ExtraLine3D {
  a: Vec3;
  b: Vec3;
  color: string;
  width: number;
}

interface ExtraDot3D {
  p: Vec3;
  r: number;
  color: string;
}

interface ModelBuildCtx {
  faces: Face3D[];
  lines: ExtraLine3D[];
  dots: ExtraDot3D[];
  lineCol: string;
}

export interface DrawUnit3DOptions {
  /** 相機俯仰傾斜角（度，0=正俯視，45=斜視，60=低仰角） */
  pitch?: number;
  /** 相機水平旋轉（弧度） */
  yaw?: number;
  /** 單位朝向（弧度，0=朝右，-PI/2=朝北，PI=朝左） */
  heading?: number;
  /** 整體縮放倍率 */
  scale?: number;
  /** 透視焦距（越大透視畸變越小） */
  perspectiveD?: number;
  /** 動畫時間（秒） */
  t?: number;
  /** 離地懸浮高度（世界單位） */
  hover?: number;
  /** 是否畫地面投影陰影 */
  showShadow?: boolean;
  /** 陰影半徑倍率 */
  shadowScale?: number;
  /** 當前護盾值（>0 時顯示 3D 護盾光環） */
  shield?: number;
  /** 精細度（大量蜂群戰鬥時降低細節以保持流暢） */
  detail?: 'high' | 'medium' | 'low';
  /** 描邊寬度倍率 */
  strokeWidth?: number;
}

export function buildUnitVisualFromLoadOut(cls: UnitClass, loadOut?: LoadOut): SpriteUnitLike {
  const isBot = cls === 'bot';
  const lo = loadOut || {};
  const hullP = lo.hull ? PART_BY_ID[lo.hull] : null;
  const armorP = lo.armor ? PART_BY_ID[lo.armor] : null;
  const w1P = lo.weapon1 ? PART_BY_ID[lo.weapon1] : null;
  const w2P = lo.weapon2 ? PART_BY_ID[lo.weapon2] : null;
  const engP = lo.engine ? PART_BY_ID[lo.engine] : null;
  const brP = lo.bridge ? PART_BY_ID[lo.bridge] : null;
  const coreP = lo.core ? PART_BY_ID[lo.core] : null;
  const gadP = lo.gadget ? PART_BY_ID[lo.gadget] : null;

  return {
    cls,
    hullColor: hullP ? hullP.color : (isBot ? '#ffbe3b' : (cls === 'capital' ? '#6ea8fe' : '#7ee787')),
    hullStyle: hullP ? hullP.style : (isBot ? 'drone' : (cls === 'capital' ? 'ark' : 'frigate')),
    size: hullP?.stats?.size || 1,
    armorColor: armorP ? armorP.color : null,
    armorStyle: armorP ? armorP.style : null,
    weaponColor: w1P ? w1P.color : '#00e5ff',
    weaponStyle: w1P ? w1P.style : (isBot ? 'mg' : 'beam'),
    subWeaponColor: w2P ? w2P.color : null,
    subWeaponStyle: w2P ? w2P.style : null,
    engineColor: engP ? engP.color : '#38b6ff',
    engineStyle: engP ? engP.style : 'ion',
    bridgeColor: brP ? brP.color : '#90e0ef',
    bridgeStyle: brP ? brP.style : 'std',
    coreColor: coreP ? coreP.color : '#ffbe3b',
    coreStyle: coreP ? coreP.style : (isBot ? 'cell' : 'fission'),
    gadgetColor: gadP ? gadP.color : null,
    gadgetStyle: gadP ? gadP.style : null,
  };
}

function addBox(
  b: ModelBuildCtx,
  x0: number, x1: number,
  y0: number, y1: number,
  z0: number, z1: number,
  color: string,
  opts: { stroke?: string; emissive?: boolean; depthBias?: number; doubleSided?: boolean } = {}
): void {
  const c: Vec3 = [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5];
  const v: Vec3[] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads: Array<[number, number, number, number]> = [
    [0, 1, 2, 3], // bottom
    [4, 5, 6, 7], // top
    [0, 1, 5, 4], // port (-y)
    [2, 3, 7, 6], // starboard (+y)
    [1, 2, 6, 5], // front (+x)
    [3, 0, 4, 7], // rear (-x)
  ];
  const stroke = opts.stroke === undefined ? (opts.emissive ? undefined : b.lineCol) : opts.stroke;
  for (const [i0, i1, i2, i3] of quads) {
    b.faces.push({
      pts: [v[i0], v[i1], v[i2], v[i3]],
      color,
      stroke,
      emissive: opts.emissive,
      doubleSided: opts.doubleSided,
      center: c,
      depthBias: opts.depthBias,
    });
  }
}

function addPrism(
  b: ModelBuildCtx,
  bot: [Vec3, Vec3, Vec3, Vec3],
  top: [Vec3, Vec3, Vec3, Vec3],
  color: string,
  opts: { stroke?: string; emissive?: boolean; depthBias?: number; doubleSided?: boolean } = {}
): void {
  const all = [...bot, ...top];
  const c: Vec3 = [0, 0, 0];
  for (const p of all) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  c[0] /= 8; c[1] /= 8; c[2] /= 8;
  const stroke = opts.stroke === undefined ? (opts.emissive ? undefined : b.lineCol) : opts.stroke;
  b.faces.push({ pts: [bot[0], bot[1], bot[2], bot[3]], color, stroke, emissive: opts.emissive, doubleSided: opts.doubleSided, center: c, depthBias: opts.depthBias });
  b.faces.push({ pts: [top[0], top[1], top[2], top[3]], color, stroke, emissive: opts.emissive, doubleSided: opts.doubleSided, center: c, depthBias: opts.depthBias });
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    b.faces.push({ pts: [bot[i], bot[j], top[j], top[i]], color, stroke, emissive: opts.emissive, doubleSided: opts.doubleSided, center: c, depthBias: opts.depthBias });
  }
}


/** 沿 XY 平面方向 (a→b) 嘅細長樑（砲管 / 天線 / 能量條），z0..z1 為高度 */
function addBeam(
  b: ModelBuildCtx,
  ax: number, ay: number, bx: number, by: number,
  w: number, z0: number, z1: number,
  color: string,
  opts: { stroke?: string; emissive?: boolean; depthBias?: number; doubleSided?: boolean } = {}
): void {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * w * 0.5, ny = (dx / len) * w * 0.5;
  addPrism(
    b,
    [[ax - nx, ay - ny, z0], [bx - nx, by - ny, z0], [bx + nx, by + ny, z0], [ax + nx, ay + ny, z0]],
    [[ax - nx, ay - ny, z1], [bx - nx, by - ny, z1], [bx + nx, by + ny, z1], [ax + nx, ay + ny, z1]],
    color, opts
  );
}

/** 可旋轉炮塔：底座 + 旋轉砲塔 + 雙砲管 */
function addTurret(
  b: ModelBuildCtx, x: number, y: number, z: number, r: number, aim: number,
  baseCol: string, gunCol: string, glow: string
): void {
  addBox(b, x - r, x + r, y - r, y + r, z, z + r * 0.55, baseCol);
  addBox(b, x - r * 0.7, x + r * 0.7, y - r * 0.7, y + r * 0.7, z + r * 0.55, z + r * 1.1, shadeHex(baseCol, 16));
  const ca = Math.cos(aim), sa = Math.sin(aim);
  for (const off of [-r * 0.32, r * 0.32]) {
    const ox = -sa * off, oy = ca * off;
    addBeam(b, x + ox, y + oy, x + ox + ca * r * 2.6, y + oy + sa * r * 2.6, r * 0.3, z + r * 0.72, z + r * 0.98, gunCol);
  }
  addBox(b, x + ca * r * 2.5 - 0.3, x + ca * r * 2.5 + 0.3, y + sa * r * 2.5 - 0.3, y + sa * r * 2.5 + 0.3, z + r * 0.76, z + r * 0.96, glow, { emissive: true, depthBias: 0.45 });
}

/** 一排發光舷窗 / 燈條 */
function addLightRow(
  b: ModelBuildCtx, x0: number, x1: number, y: number, z: number, n: number,
  color: string, t: number, side: number
): void {
  for (let i = 0; i < n; i++) {
    const x = x0 + ((x1 - x0) * i) / Math.max(1, n - 1);
    const on = 0.55 + 0.45 * Math.sin(t * 3 + i * 1.7) > 0.35;
    addBox(b, x - 0.45, x + 0.45, y, y + 0.35 * side, z, z + 0.7, on ? color : '#33405c', { emissive: on, stroke: '', depthBias: 0.3 });
  }
}

/* ───────────────────── 我方 3D 主艦（依部件動態組裝） ───────────────────── */
function buildCapitalModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#6ea8fe';
  const hullStyle = unit.hullStyle || 'ark';
  const armorCol = unit.armorColor || shadeHex(hull, -34);
  const armorStyle = unit.armorStyle || null;
  const darkTrim = shadeHex(hull, -64);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'beam';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const engCol = unit.engineColor || '#38b6ff';
  const engStyle = unit.engineStyle || 'ion';
  const brCol = unit.bridgeColor || '#90e0ef';
  const brStyle = unit.bridgeStyle || 'std';
  const coreCol = unit.coreColor || '#ffbe3b';
  const flicker = 0.8 + 0.32 * Math.sin(t * 22);

  if (hullStyle === 'titan') {
    // ── 泰坦級堡壘雙艦艏重型結構 ──
    addBox(b, -17, 10, -8.8, 8.8, 0, 7.2, hull);
    // 雙分叉重裝艦艏（左/右裝甲衝角）
    addPrism(
      b,
      [[10, -8.8, 0.8], [23, -6.4, 2.0], [23, -2.0, 2.0], [10, -1.8, 0.8]],
      [[10, -8.8, 6.8], [23, -6.4, 5.2], [23, -2.0, 5.2], [10, -1.8, 6.8]],
      hull
    );
    addPrism(
      b,
      [[10, 1.8, 0.8], [23, 2.0, 2.0], [23, 6.4, 2.0], [10, 8.8, 0.8]],
      [[10, 1.8, 6.8], [23, 2.0, 5.2], [23, 6.4, 5.2], [10, 8.8, 6.8]],
      hull
    );
    // 中央凹槽能量光核
    addBox(b, 9.5, 19.5, -1.6, 1.6, 2.4, 4.6, coreCol, { emissive: true, depthBias: 0.4 });
    // 厚重寬舷翼 + 外側堡壘艙
    addPrism(
      b,
      [[-15, -8.8, 1.4], [6, -8.8, 1.4], [1, -17.2, 1.8], [-16, -17.2, 1.8]],
      [[-15, -8.8, 5.6], [6, -8.8, 5.6], [1, -17.2, 4.6], [-16, -17.2, 4.6]],
      armorCol
    );
    addPrism(
      b,
      [[6, 8.8, 1.4], [-15, 8.8, 1.4], [-16, 17.2, 1.8], [1, 17.2, 1.8]],
      [[6, 8.8, 5.6], [-15, 8.8, 5.6], [-16, 17.2, 4.6], [1, 17.2, 4.6]],
      armorCol
    );
    addBox(b, -17.5, 2.5, -20.0, -16.8, 1.0, 5.8, darkTrim);
    addBox(b, -17.5, 2.5, 16.8, 20.0, 1.0, 5.8, darkTrim);
    // 寬大上層堡壘甲板
    addBox(b, -13, 6.5, -6.2, 6.2, 7.2, 11.2, shadeHex(hull, 12));
  } else {
    // ── 方舟級標準楔形無畏艦 ──
    addBox(b, -16, 7, -6.8, 6.8, 0, 6.2, hull);
    addPrism(
      b,
      [[7, -6.8, 0.5], [22, -2.2, 1.8], [22, 2.2, 1.8], [7, 6.8, 0.5]],
      [[7, -6.8, 6.0], [22, -2.2, 4.4], [22, 2.2, 4.4], [7, 6.8, 6.0]],
      hull
    );
    addBox(b, 21.6, 22.8, -1.6, 1.6, 2.6, 3.8, wCol, { emissive: true, depthBias: 0.5 });
    // 後掠側翼
    addPrism(
      b,
      [[-12.5, -6.8, 1.5], [2.5, -6.8, 1.5], [-2.5, -15.2, 1.6], [-14.5, -15.2, 1.6]],
      [[-12.5, -6.8, 4.2], [2.5, -6.8, 4.2], [-2.5, -15.2, 3.5], [-14.5, -15.2, 3.5]],
      armorCol
    );
    addPrism(
      b,
      [[2.5, 6.8, 1.5], [-12.5, 6.8, 1.5], [-14.5, 15.2, 1.6], [-2.5, 15.2, 1.6]],
      [[2.5, 6.8, 4.2], [-12.5, 6.8, 4.2], [-14.5, 15.2, 3.5], [-2.5, 15.2, 3.5]],
      armorCol
    );
    // 翼尖短艙
    addBox(b, -16.2, -1.8, -18.2, -14.8, 0.9, 4.8, darkTrim);
    addBox(b, -16.2, -1.8, 14.8, 18.2, 0.9, 4.8, darkTrim);
    // 上層甲板
    addBox(b, -11.5, 4.5, -4.6, 4.6, 6.2, 10.0, shadeHex(hull, 12));
  }

  const deckZ = hullStyle === 'titan' ? 11.2 : 10.0;
  const hullHalfY = hullStyle === 'titan' ? 8.8 : 6.8;

  // ── 核心反應堆背鰭光條（依 core 變色）──
  addBox(b, -1.5, 5.2, -1.2, 1.2, deckZ, deckZ + 1.0, coreCol, { emissive: true, depthBias: 0.35 });

  // ── 裝甲模組（依 armorStyle 改變外掛幾何）──
  if (armorStyle === 'plate') {
    addBox(b, -11, 7, -hullHalfY - 1.3, -hullHalfY, 1.6, 5.4, armorCol);
    addBox(b, -11, 7, hullHalfY, hullHalfY + 1.3, 1.6, 5.4, armorCol);
  } else if (armorStyle === 'reactive') {
    // 分塊厚重反應裝甲塊 + 肩甲護牆
    for (const bx of [-10, -2, 6]) {
      addBox(b, bx - 3, bx + 2.2, -hullHalfY - 2.0, -hullHalfY, 1.4, 6.4, armorCol);
      addBox(b, bx - 3, bx + 2.2, hullHalfY, hullHalfY + 2.0, 1.4, 6.4, armorCol);
    }
    addBox(b, -10, 2, -6.2, -4.9, deckZ - 1.2, deckZ + 2.0, armorCol);
    addBox(b, -10, 2, 4.9, 6.2, deckZ - 1.2, deckZ + 2.0, armorCol);
  } else if (armorStyle === 'nano') {
    // 奈米晶格發光稜鰭裝甲
    addBox(b, -12, 9, -hullHalfY - 1.6, -hullHalfY, 2.2, 5.8, armorCol);
    addBox(b, -12, 9, hullHalfY, hullHalfY + 1.6, 2.2, 5.8, armorCol);
    addBox(b, -10, 8, -hullHalfY - 1.9, -hullHalfY - 1.3, 3.6, 4.8, '#f0d6ff', { emissive: true, depthBias: 0.4 });
    addBox(b, -10, 8, hullHalfY + 1.3, hullHalfY + 1.9, 3.6, 4.8, '#f0d6ff', { emissive: true, depthBias: 0.4 });
  }

  // ── 艦橋模組（依 bridgeStyle 改變塔樓造型）──
  if (brStyle === 'sniper') {
    // 高精準狙擊艦橋：低矮流線 + 雙翼長距雷達橫樑
    addBox(b, -10.5, -2.0, -2.8, 2.8, deckZ, deckZ + 4.4, shadeHex(hull, 24));
    addBox(b, -2.2, -1.5, -2.2, 2.2, deckZ + 2.0, deckZ + 3.4, brCol, { emissive: true, depthBias: 0.4 });
    addBox(b, -7.5, -5.2, -7.5, 7.5, deckZ + 4.4, deckZ + 5.7, darkTrim);
    addBox(b, -5.4, -4.8, -7.2, 7.2, deckZ + 4.7, deckZ + 5.4, brCol, { emissive: true, depthBias: 0.5 });
  } else if (brStyle === 'quantum') {
    // 量子指揮中樞：雙尖塔 + 懸浮光環冠
    addBox(b, -11.0, -3.0, -3.4, 3.4, deckZ, deckZ + 5.4, shadeHex(hull, 22));
    addBox(b, -3.2, -2.6, -2.6, 2.6, deckZ + 2.4, deckZ + 4.0, brCol, { emissive: true, depthBias: 0.4 });
    // 雙尖塔
    addBox(b, -8.5, -6.5, -3.2, -1.6, deckZ + 5.4, deckZ + 9.2, shadeHex(brCol, -20));
    addBox(b, -8.5, -6.5, 1.6, 3.2, deckZ + 5.4, deckZ + 9.2, shadeHex(brCol, -20));
    // 懸浮量子核心方環
    const qz = deckZ + 9.6 + Math.sin(t * 4) * 0.7;
    addBox(b, -9.2, -5.8, -1.6, 1.6, qz, qz + 1.8, brCol, { emissive: true, depthBias: 0.6 });
  } else {
    // 標準戰術艦橋
    addBox(b, -10.5, -2.5, -2.9, 2.9, deckZ, deckZ + 5.2, shadeHex(hull, 26));
    addBox(b, -2.6, -2.0, -2.2, 2.2, deckZ + 2.2, deckZ + 3.8, '#00f2ff', { emissive: true, depthBias: 0.4 });
    addBox(b, -10.8, -10.3, -2.0, 2.0, deckZ + 2.0, deckZ + 3.4, '#8ceeff', { emissive: true, depthBias: 0.4 });
    if (detail === 'high') {
      b.lines.push({ a: [-7.2, 0, deckZ + 5.2], b: [-7.2, 0, deckZ + 11.2], color: '#b9d4ff', width: 1.4 });
      if (Math.sin(t * 6) > 0) b.dots.push({ p: [-7.2, 0, deckZ + 11.4], r: 2.1, color: '#00f2ff' });
    }
  }

  // ── 主武器模組（依 weaponStyle 改變砲塔造型）──
  const gunBaseZ = hullStyle === 'titan' ? 7.2 : 6.2;
  if (wStyle === 'rail') {
    // 超長磁軌砲雙導軌（伸出艦首前方！）
    addBox(b, 0, 22, -5.2, -3.5, gunBaseZ, gunBaseZ + 1.8, darkTrim);
    addBox(b, 0, 22, 3.5, 5.2, gunBaseZ, gunBaseZ + 1.8, darkTrim);
    addBox(b, 6, 23.5, -4.7, -4.0, gunBaseZ + 0.6, gunBaseZ + 1.6, wCol, { emissive: true, depthBias: 0.5 });
    addBox(b, 6, 23.5, 4.0, 4.7, gunBaseZ + 0.6, gunBaseZ + 1.6, wCol, { emissive: true, depthBias: 0.5 });
  } else if (wStyle === 'plasma') {
    // 厚重雙聯離子巨砲炮座
    addBox(b, 1, 13, -6.0, -3.0, gunBaseZ, gunBaseZ + 3.0, darkTrim);
    addBox(b, 1, 13, 3.0, 6.0, gunBaseZ, gunBaseZ + 3.0, darkTrim);
    addBox(b, 9, 16.5, -5.3, -3.7, gunBaseZ + 0.6, gunBaseZ + 2.4, wCol, { emissive: true, depthBias: 0.5 });
    addBox(b, 9, 16.5, 3.7, 5.3, gunBaseZ + 0.6, gunBaseZ + 2.4, wCol, { emissive: true, depthBias: 0.5 });
  } else if (wStyle === 'omega') {
    // 星穹毀滅脊背超級光束砲（艦背正中大口徑核心砲！）
    addBox(b, -2, 18.5, -2.6, 2.6, deckZ, deckZ + 3.4, darkTrim);
    addBox(b, 1, 21.5, -1.6, 1.6, deckZ + 0.8, deckZ + 2.8, wCol, { emissive: true, depthBias: 0.6 });
    addBox(b, 4, 15, -5.5, -4.0, gunBaseZ, gunBaseZ + 1.6, wCol, { emissive: true, depthBias: 0.4 });
    addBox(b, 4, 15, 4.0, 5.5, gunBaseZ, gunBaseZ + 1.6, wCol, { emissive: true, depthBias: 0.4 });
  } else {
    // 標準雙聯裝光束砲
    addBox(b, 2.5, 14.0, -5.0, -3.5, gunBaseZ, gunBaseZ + 1.6, wCol);
    addBox(b, 2.5, 14.0, 3.5, 5.0, gunBaseZ, gunBaseZ + 1.6, wCol);
  }

  // ── 副武器模組（依 subWeaponStyle 加裝莢艙）──
  if (swStyle === 'missile') {
    addBox(b, -9.5, -3.5, -11.5, -7.8, 4.2, 7.6, swCol);
    addBox(b, -9.5, -3.5, 7.8, 11.5, 4.2, 7.6, swCol);
  } else if (swStyle === 'flak') {
    addBox(b, -4.5, 1.5, -10.8, -8.2, 4.2, 6.4, swCol);
    addBox(b, -4.5, 1.5, 8.2, 10.8, 4.2, 6.4, swCol);
  } else if (swStyle === 'torp') {
    addBox(b, -6, 4.5, -12.2, -9.4, 3.8, 6.2, darkTrim);
    addBox(b, -6, 4.5, 9.4, 12.2, 3.8, 6.2, darkTrim);
    addBox(b, 3.5, 6.0, -11.6, -10.0, 4.3, 5.7, swCol, { emissive: true, depthBias: 0.4 });
    addBox(b, 3.5, 6.0, 10.0, 11.6, 4.3, 5.7, swCol, { emissive: true, depthBias: 0.4 });
  }

  // ── 引擎模組（依 engineStyle 改變噴口與尾焰）──
  const rearX = hullStyle === 'titan' ? -17 : -16;
  const nozzleYs = engStyle === 'pulse' ? [-5.6, -2.0, 2.0, 5.6] : [-4.6, 0, 4.6];
  const flameCol = engStyle === 'warp' ? 'rgba(175, 110, 255, 0.82)' : (engStyle === 'pulse' ? 'rgba(0, 240, 255, 0.85)' : 'rgba(0, 215, 255, 0.78)');
  for (const ny of nozzleYs) {
    const rad = ny === 0 ? 1.8 : 1.4;
    addBox(b, rearX - 2.4, rearX + 0.2, ny - rad, ny + rad, 1.8, 1.8 + rad * 2.0, darkTrim);
    addBox(b, rearX - 3.1, rearX - 2.3, ny - rad * 0.7, ny + rad * 0.7, 2.2, 2.2 + rad * 1.4, engCol, { emissive: true, depthBias: 0.6 });
    const len = (ny === 0 ? 11 : 8.5) * flicker;
    addPrism(
      b,
      [[rearX - 2.8, ny - rad * 0.62, 2.2], [rearX - 2.8 - len, ny - 0.15, 3.0], [rearX - 2.8 - len, ny + 0.15, 3.0], [rearX - 2.8, ny + rad * 0.62, 2.2]],
      [[rearX - 2.8, ny - rad * 0.62, 2.2 + rad * 1.3], [rearX - 2.8 - len, ny - 0.15, 3.2], [rearX - 2.8 - len, ny + 0.15, 3.2], [rearX - 2.8, ny + rad * 0.62, 2.2 + rad * 1.3]],
      flameCol,
      { emissive: true, doubleSided: true, depthBias: 0.8 }
    );
  }
  if (engStyle === 'warp') {
    // 曲速翼引擎：翼尖外側曲速環短艙
    const wingY = hullStyle === 'titan' ? 19.2 : 17.5;
    addBox(b, -18.8, -15.5, -wingY - 1.8, -wingY + 1.8, 0.5, 6.2, engCol, { emissive: true, depthBias: 0.5 });
    addBox(b, -18.8, -15.5, wingY - 1.8, wingY + 1.8, 0.5, 6.2, engCol, { emissive: true, depthBias: 0.5 });
  } else {
    const podY = hullStyle === 'titan' ? 18.4 : 16.5;
    addBox(b, -17.0, -16.1, -podY - 0.8, -podY + 0.8, 2.0, 3.6, engCol, { emissive: true, depthBias: 0.5 });
    addBox(b, -17.0, -16.1, podY - 0.8, podY + 0.8, 2.0, 3.6, engCol, { emissive: true, depthBias: 0.5 });
  }

  if (detail !== 'low') {
    // ── 精細化：舷側舷窗 / 機庫 / 炮塔 / 雷達 / 翼緣能量條 ──
    const wy = hullHalfY;
    addLightRow(b, -9, 5, wy, 3.2, 6, brCol, t, 1);
    addLightRow(b, -9, 5, -wy, 3.2, 6, brCol, t, -1);
    // 艦腹兩側機庫凹槽（暗艙 + 琥珀指示燈）
    for (const sd of [-1, 1]) {
      addBox(b, -4, 3, sd * (wy + 0.05), sd * (wy + 0.5), 0.7, 2.3, '#0a1020', { stroke: '' });
      addBox(b, -4, -3.4, sd * (wy + 0.4), sd * (wy + 0.7), 0.9, 1.3, '#ffb347', { emissive: true, stroke: '', depthBias: 0.3 });
    }
    // 翼前緣能量條
    addBeam(b, -2.5, -15.0, -14.0, -15.0, 0.7, 3.5, 3.9, engCol, { emissive: true, depthBias: 0.35 });
    addBeam(b, -2.5, 15.0, -14.0, 15.0, 0.7, 3.5, 3.9, engCol, { emissive: true, depthBias: 0.35 });
    // 背部旋轉炮塔（自動追蹤）
    const aim = Math.sin(t * 1.3) * 0.6;
    addTurret(b, 1.5, -3.0, deckZ - 3.6, 1.7, aim, shadeHex(hull, -10), darkTrim, wCol);
    addTurret(b, 1.5, 3.0, deckZ - 3.6, 1.7, -aim, shadeHex(hull, -10), darkTrim, wCol);
    if (detail === 'high') {
      // 旋轉雷達盤
      const ra = t * 2.4;
      addBeam(b, -7.2 - Math.cos(ra) * 3.2, Math.sin(ra) * 3.2, -7.2 + Math.cos(ra) * 3.2, -Math.sin(ra) * 3.2, 1.0, deckZ + 11.0, deckZ + 11.4, '#b9d4ff', { emissive: true, depthBias: 0.3 });
      // 引擎環形光暈
      for (const ny of nozzleYs) {
        addBox(b, rearX - 3.5, rearX - 3.2, ny - 2.1, ny + 2.1, 1.4, 1.8, engCol, { emissive: true, stroke: '', depthBias: 0.7 });
      }
      // 艦首尖端指示光
      addBox(b, 21.0, 22.4, -0.5, 0.5, 4.4, 5.0, '#ffffff', { emissive: true, stroke: '', depthBias: 0.6 });
    }
  }

  if (detail === 'high') {
    const navY = hullStyle === 'titan' ? 18.4 : 16.5;
    b.dots.push({ p: [-4, -navY, 5.2], r: 1.7, color: '#ff3b5c' });
    b.dots.push({ p: [-4, navY, 5.2], r: 1.7, color: '#38f28d' });
  }
}

/* ───────────────────── 我方 3D 護衛艦 / 副艦 ───────────────────── */
function buildEscortModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#7ee787';
  const hullStyle = unit.hullStyle || 'frigate';
  const armorCol = unit.armorColor || shadeHex(hull, -34);
  const armorStyle = unit.armorStyle || null;
  const darkTrim = shadeHex(hull, -60);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'beam';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const engCol = unit.engineColor || '#38b6ff';
  const engStyle = unit.engineStyle || 'ion';
  const brCol = unit.bridgeColor || '#90e0ef';
  const brStyle = unit.bridgeStyle || 'std';
  const coreCol = unit.coreColor || '#ffd166';
  const flicker = 0.8 + 0.35 * Math.sin(t * 24);

  // 核心艦體
  addBox(b, -11, 5, -4.4, 4.4, 0, 4.6, hull);
  // 尖銳艦首
  const bowLen = hullStyle === 'striker' ? 17.5 : 14.5;
  addPrism(
    b,
    [[5, -4.4, 0.5], [bowLen, -1.1, 1.5], [bowLen, 1.1, 1.5], [5, 4.4, 0.5]],
    [[5, -4.4, 4.4], [bowLen, -1.1, 3.0], [bowLen, 1.1, 3.0], [5, 4.4, 4.4]],
    hull
  );

  // 翼型依骨架大改造型
  if (hullStyle === 'seraph') {
    // 熾天使前掠雙翼 + 優雅背鰭
    addPrism(
      b,
      [[-8, -4.4, 1.2], [2, -4.4, 1.2], [10.5, -13.5, 2.0], [2.5, -13.5, 2.0]],
      [[-8, -4.4, 3.4], [2, -4.4, 3.4], [10.5, -13.5, 3.4], [2.5, -13.5, 3.4]],
      armorCol
    );
    addPrism(
      b,
      [[2, 4.4, 1.2], [-8, 4.4, 1.2], [2.5, 13.5, 2.0], [10.5, 13.5, 2.0]],
      [[2, 4.4, 3.4], [-8, 4.4, 3.4], [2.5, 13.5, 3.4], [10.5, 13.5, 3.4]],
      armorCol
    );
    // 背部直立翼鰭
    addBox(b, -9, 1, -0.7, 0.7, 4.6, 10.2, shadeHex(hull, 24));
  } else if (hullStyle === 'striker') {
    // 獵隼銳利大三角突擊翼
    addPrism(
      b,
      [[-11, -4.4, 1.0], [7, -4.4, 1.0], [-7.5, -13.5, 1.4], [-12.5, -13.5, 1.4]],
      [[-11, -4.4, 3.0], [7, -4.4, 3.0], [-7.5, -13.5, 2.4], [-12.5, -13.5, 2.4]],
      armorCol
    );
    addPrism(
      b,
      [[7, 4.4, 1.0], [-11, 4.4, 1.0], [-12.5, 13.5, 1.4], [-7.5, 13.5, 1.4]],
      [[7, 4.4, 3.0], [-11, 4.4, 3.0], [-12.5, 13.5, 2.4], [-7.5, 13.5, 2.4]],
      armorCol
    );
  } else {
    // 標準護衛艦側翼 + 外掛短艙
    addPrism(
      b,
      [[-9, -4.4, 1.2], [2, -4.4, 1.2], [-2, -10.8, 1.4], [-10, -10.8, 1.4]],
      [[-9, -4.4, 3.2], [2, -4.4, 3.2], [-2, -10.8, 2.6], [-10, -10.8, 2.6]],
      armorCol
    );
    addPrism(
      b,
      [[2, 4.4, 1.2], [-9, 4.4, 1.2], [-10, 10.8, 1.4], [-2, 10.8, 1.4]],
      [[2, 4.4, 3.2], [-9, 4.4, 3.2], [-10, 10.8, 2.6], [-2, 10.8, 2.6]],
      armorCol
    );
    addBox(b, -10.5, 0.5, -12.6, -10.6, 0.8, 3.6, darkTrim);
    addBox(b, -10.5, 0.5, 10.6, 12.6, 0.8, 3.6, darkTrim);
  }

  // 裝甲覆蓋（選配）
  if (armorStyle === 'plate' || armorStyle === 'reactive' || armorStyle === 'nano') {
    const thick = armorStyle === 'reactive' ? 1.6 : 1.0;
    addBox(b, -7, 4.5, -4.4 - thick, -4.4, 1.2, 4.8, armorCol);
    addBox(b, -7, 4.5, 4.4, 4.4 + thick, 1.2, 4.8, armorCol);
    if (armorStyle === 'nano') {
      addBox(b, -6, 4, -5.6, -5.2, 2.6, 3.6, '#f0d6ff', { emissive: true, depthBias: 0.4 });
      addBox(b, -6, 4, 5.2, 5.6, 2.6, 3.6, '#f0d6ff', { emissive: true, depthBias: 0.4 });
    }
  }

  // 艦橋 / 駕駛艙
  addBox(b, -3.5, 3.5, -2.3, 2.3, 4.6, 7.6, shadeHex(hull, 20));
  addBox(b, 2.6, 4.0, -1.8, 1.8, 5.4, 6.8, brCol, { emissive: true, depthBias: 0.4 });
  if (brStyle === 'sniper') {
    addBox(b, -2.5, -1.0, -4.8, 4.8, 7.6, 8.6, brCol, { emissive: true, depthBias: 0.5 });
  } else if (brStyle === 'quantum') {
    addBox(b, -2.2, 0.8, -1.4, 1.4, 8.4 + Math.sin(t * 4) * 0.5, 9.8 + Math.sin(t * 4) * 0.5, brCol, { emissive: true, depthBias: 0.5 });
  }

  // 反應堆背光
  addBox(b, -8.5, -4.5, -1.1, 1.1, 4.6, 5.4, coreCol, { emissive: true, depthBias: 0.35 });

  // 主武器（雙側砲管 / 磁軌 / 離子 / 脊砲）
  const gunLen = wStyle === 'rail' ? 16 : (wStyle === 'plasma' ? 12.5 : 11);
  if (wStyle === 'omega') {
    addBox(b, -1, 13.5, -1.4, 1.4, 7.6, 9.4, wCol, { emissive: true, depthBias: 0.5 });
  } else {
    const gy = hullStyle === 'seraph' ? 10.5 : 8.2;
    addBox(b, 1, gunLen, -gy - 0.8, -gy + 0.8, 2.0, 3.4, wCol, { emissive: wStyle === 'plasma' });
    addBox(b, 1, gunLen, gy - 0.8, gy + 0.8, 2.0, 3.4, wCol, { emissive: wStyle === 'plasma' });
  }

  // 副武器莢艙
  if (swStyle && detail !== 'low') {
    addBox(b, -6.5, -2.0, -6.6, -4.6, 3.6, 5.8, swCol);
    addBox(b, -6.5, -2.0, 4.6, 6.6, 3.6, 5.8, swCol);
  }

  // 雙引擎噴口 + 尾焰
  const engYs = engStyle === 'pulse' ? [-3.4, 0, 3.4] : [-2.6, 2.6];
  const flameCol = engStyle === 'warp' ? 'rgba(180,115,255,0.82)' : 'rgba(0,225,255,0.8)';
  for (const ny of engYs) {
    addBox(b, -12.6, -11.0, ny - 1.1, ny + 1.1, 1.4, 3.6, darkTrim);
    addBox(b, -13.1, -12.5, ny - 0.7, ny + 0.7, 1.8, 3.2, engCol, { emissive: true, depthBias: 0.6 });
    const len = 7.2 * flicker;
    addPrism(
      b,
      [[-12.8, ny - 0.65, 1.8], [-12.8 - len, ny - 0.1, 2.4], [-12.8 - len, ny + 0.1, 2.4], [-12.8, ny + 0.65, 1.8]],
      [[-12.8, ny - 0.65, 3.1], [-12.8 - len, ny - 0.1, 2.6], [-12.8 - len, ny + 0.1, 2.6], [-12.8, ny + 0.65, 3.1]],
      flameCol,
      { emissive: true, doubleSided: true, depthBias: 0.8 }
    );
  }

  if (detail !== 'low') {
    // ── 精細化：舷窗 / 雙炮塔 / 翼緣光條 / 引擎環 ──
    addLightRow(b, -7, 3, 4.4, 2.6, 5, brCol, t, 1);
    addLightRow(b, -7, 3, -4.4, 2.6, 5, brCol, t, -1);
    addTurret(b, -2.5, 0, 4.4, 1.35, Math.sin(t * 1.7) * 0.7, shadeHex(hull, -8), darkTrim, wCol);
    addBeam(b, -1, -10.0, -9, -10.0, 0.6, 2.4, 2.8, engCol, { emissive: true, depthBias: 0.35 });
    addBeam(b, -1, 10.0, -9, 10.0, 0.6, 2.4, 2.8, engCol, { emissive: true, depthBias: 0.35 });
    if (detail === 'high') {
      for (const ny of engYs) {
        addBox(b, -13.5, -13.2, ny - 1.5, ny + 1.5, 1.2, 3.8, engCol, { emissive: true, stroke: '', depthBias: 0.7 });
      }
      addBox(b, bowLen - 1.0, bowLen + 0.3, -0.4, 0.4, 2.0, 2.5, '#ffffff', { emissive: true, stroke: '', depthBias: 0.6 });
      b.dots.push({ p: [-3, -10.6, 2.4], r: 1.3, color: '#ff3b5c' });
      b.dots.push({ p: [-3, 10.6, 2.4], r: 1.3, color: '#38f28d' });
    }
  }
}

/* ───────────────────── 我方 3D 人形裝甲機械人 / 蜂群機 ───────────────────── */
function buildBotModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#ffbe3b';
  const hullStyle = unit.hullStyle || 'drone';
  const armorCol = unit.armorColor || shadeHex(hull, -28);
  const armorStyle = unit.armorStyle || null;
  const darkTrim = shadeHex(hull, -60);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'mg';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const coreCol = unit.coreColor || '#ffd166';
  const gadCol = unit.gadgetColor || '#38f28d';
  const gadStyle = unit.gadgetStyle || null;
  const isHeavy = hullStyle === 'mech';
  const isBlade = hullStyle === 'blade';
  const flicker = 0.75 + 0.35 * Math.sin(t * 28);

  // 雙腿推進器（略呈衝鋒姿態）
  const legW = isHeavy ? 2.4 : 1.7;
  addBox(b, -2.5, 1.5, -3.8 - legW * 0.3, -1.2, 0, 5.2, darkTrim);
  addBox(b, -0.5, 3.5, 1.2, 3.8 + legW * 0.3, 0, 5.2, shadeHex(hull, -20));

  // 軀幹裝甲
  const torsoY = isHeavy ? 5.2 : 4.0;
  addBox(b, -3.6, 3.6, -torsoY, torsoY, 5.2, 12.2, hull);
  // 胸口發光反應堆核心（依 core 變色）
  addBox(b, 3.3, 4.1, -1.6, 1.6, 7.6, 10.2, coreCol, { emissive: true, depthBias: 0.4 });

  // 頭部 + 發光護目鏡
  addBox(b, -2.4, 2.8, -2.4, 2.4, 12.2, 16.0, shadeHex(hull, 18));
  addBox(b, 2.5, 3.2, -1.9, 1.9, 13.4, 14.8, isBlade ? '#ff3b5c' : '#00f2ff', { emissive: true, depthBias: 0.45 });
  // 刃鋒 V 型天線 / 重裝護領
  if (isBlade) {
    addBox(b, 1.4, 2.4, -3.8, -0.8, 15.8, 17.6, '#ffbe3b', { emissive: true, depthBias: 0.4 });
    addBox(b, 1.4, 2.4, 0.8, 3.8, 15.8, 17.6, '#ffbe3b', { emissive: true, depthBias: 0.4 });
  } else if (isHeavy) {
    addBox(b, -3.2, 1.2, -3.8, 3.8, 12.2, 14.4, armorCol);
  }

  // 雙肩裝甲（裝甲零件會加大護肩）
  const shExtra = armorStyle ? 1.5 : 0;
  const shH = isHeavy || armorStyle ? 4.4 : 3.2;
  addBox(b, -3.0, 3.0, -torsoY - 2.8 - shExtra, -torsoY, 9.2, 9.2 + shH, armorCol);
  addBox(b, -3.0, 3.0, torsoY, torsoY + 2.8 + shExtra, 9.2, 9.2 + shH, armorCol);

  // 左臂（裝備偏導護甲或重裝骨架時持大型防禦光盾！）
  if (armorStyle === 'deflect' || isHeavy) {
    addBox(b, 1.5, 5.2, -torsoY - 4.2, -torsoY - 1.2, 4.6, 12.6, armorCol);
    addBox(b, 4.8, 5.6, -torsoY - 3.6, -torsoY - 1.8, 5.8, 11.4, '#00e5ff', { emissive: true, depthBias: 0.45 });
  } else if (detail !== 'low') {
    addBox(b, -1.0, 4.0, -torsoY - 2.8, -torsoY - 0.8, 6.8, 9.2, darkTrim);
  }

  // 右臂主武器（機砲 / 近戰光束刀 / 雷射刺針）
  const armY = torsoY + 1.8;
  if (wStyle === 'saber') {
    addBox(b, 0.5, 5.5, armY - 1.0, armY + 1.0, 7.4, 9.4, darkTrim);
    // 超長高熱光束軍刀
    addBox(b, 5.0, 17.5, armY - 0.6, armY + 0.6, 7.8, 10.6, wCol, { emissive: true, depthBias: 0.6 });
  } else if (wStyle === 'lance') {
    addBox(b, -0.5, 6.5, armY - 1.1, armY + 1.1, 7.4, 9.6, darkTrim);
    addBox(b, 6.2, 18.5, armY - 0.5, armY + 0.5, 8.0, 9.2, wCol, { emissive: true, depthBias: 0.6 });
  } else {
    // 高速脈衝機砲
    addBox(b, 0.5, 11.5, armY - 1.0, armY + 1.0, 7.4, 9.4, darkTrim);
    addBox(b, 7.0, 12.8, armY - 0.6, armY + 0.6, 7.9, 9.0, wCol, { emissive: true, depthBias: 0.5 });
  }

  // 副武器（肩掛火箭莢艙 / 電弧砲）
  if (swStyle === 'pod') {
    addBox(b, -2.5, 3.2, -torsoY - 2.6, -torsoY + 0.4, 13.0, 15.8, swCol);
  } else if (swStyle === 'zap') {
    addBox(b, -2.0, 4.5, torsoY - 0.2, torsoY + 2.4, 13.0, 15.2, swCol, { emissive: true, depthBias: 0.5 });
  }

  // 背部推進背包 + 外掛配件
  if (gadStyle === 'jet') {
    // 高機動雙翼推進背包
    addBox(b, -6.8, -3.6, -4.2, 4.2, 6.6, 12.8, darkTrim);
    addPrism(
      b,
      [[-5.5, -4.2, 8.4], [-3.8, -4.2, 8.4], [-9.5, -11.5, 11.2], [-11.5, -11.5, 11.2]],
      [[-5.5, -4.2, 10.6], [-3.8, -4.2, 10.6], [-9.5, -11.5, 12.6], [-11.5, -11.5, 12.6]],
      gadCol
    );
    addPrism(
      b,
      [[-3.8, 4.2, 8.4], [-5.5, 4.2, 8.4], [-11.5, 11.5, 11.2], [-9.5, 11.5, 11.2]],
      [[-3.8, 4.2, 10.6], [-5.5, 4.2, 10.6], [-11.5, 11.5, 12.6], [-9.5, 11.5, 12.6]],
      gadCol
    );
  } else {
    addBox(b, -6.2, -3.6, -2.8, 2.8, 7.0, 11.8, darkTrim);
    if (gadStyle === 'repair') {
      addBox(b, -7.2, -4.2, -1.6, 1.6, 12.0, 15.2, gadCol, { emissive: true, depthBias: 0.5 });
    } else if (gadStyle === 'harvest') {
      addBox(b, -6.4, -4.0, -3.8, 3.8, 12.2, 14.2, gadCol);
    }
  }

  if (detail !== 'low') {
    // ── 精細化：手掌 / 膝甲 / 腳掌 / 胸口格柵 / 肩燈 / 背包散熱 ──
    // 雙腳掌 + 膝甲
    addBox(b, -2.0, 3.4, -4.4 - legW * 0.3, -0.8, -0.8, 0.6, shadeHex(hull, -34));
    addBox(b, 0.0, 4.6, 0.8, 4.4 + legW * 0.3, -0.8, 0.6, shadeHex(hull, -34));
    addBox(b, -1.4, 1.6, -3.9 - legW * 0.3, -1.1, 2.6, 3.8, armorCol);
    addBox(b, 0.4, 3.4, 1.1, 3.9 + legW * 0.3, 2.6, 3.8, armorCol);
    // 胸口進氣格柵
    for (let i = 0; i < 3; i++) {
      addBox(b, 3.4, 3.8, -2.6, 2.6, 5.9 + i * 0.75, 6.25 + i * 0.75, darkTrim, { stroke: '' });
    }
    // 腰帶 + 腰燈
    addBox(b, -3.9, 3.9, -torsoY - 0.3, torsoY + 0.3, 4.9, 5.5, darkTrim);
    addBox(b, 3.9, 4.3, -0.8, 0.8, 5.0, 5.4, coreCol, { emissive: true, stroke: '', depthBias: 0.4 });
    // 右手掌（握武器）
    addBox(b, -0.2, 1.6, armY - 1.5, armY + 1.5, 6.9, 9.9, shadeHex(hull, -40));
    // 肩部警示燈
    b.dots.push({ p: [0, -torsoY - 2.6 - shExtra, 9.2 + shH + 0.4], r: 1.0, color: '#ff3b5c' });
    b.dots.push({ p: [0, torsoY + 2.6 + shExtra, 9.2 + shH + 0.4], r: 1.0, color: '#38f28d' });
    if (detail === 'high') {
      // 背包散熱鰭
      for (let i = 0; i < 3; i++) {
        addBox(b, -6.5, -6.1, -2.4, 2.4, 7.6 + i * 1.4, 8.2 + i * 1.4, shadeHex(coreCol, -30), { stroke: '' });
      }
      // 頭部天線 + 護目鏡橫條光
      addBeam(b, -1.2, 1.6, -3.8, 2.4, 0.4, 16.0, 16.3, '#b9d4ff');
      addBox(b, 2.55, 2.9, -2.3, 2.3, 12.9, 13.2, '#8ceeff', { emissive: true, stroke: '', depthBias: 0.45 });
      // 腿部噴口微光
      addBox(b, -2.9, -2.5, -3.2, -2.0, 0.4, 1.4, '#00e5ff', { emissive: true, stroke: '', depthBias: 0.5 });
      addBox(b, -0.9, -0.5, 2.0, 3.2, 0.4, 1.4, '#00e5ff', { emissive: true, stroke: '', depthBias: 0.5 });
    }
  }

  // 噴射尾焰
  const flen = (gadStyle === 'jet' ? 8.5 : 5.5) * flicker;
  addBox(b, -6.2 - flen, -6.2, -2.2, -0.6, 7.4, 9.2, '#00e5ff', { emissive: true, doubleSided: true, depthBias: 0.7 });
  addBox(b, -6.2 - flen, -6.2, 0.6, 2.2, 7.4, 9.2, '#00e5ff', { emissive: true, doubleSided: true, depthBias: 0.7 });
}

/* ───────────────────── 敵方 3D 異星生物艦隊 ───────────────────── */
function buildAlienModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const body = unit.hullColor || '#a83bff';
  const dark = shadeHex(body, -58);
  const hi = shadeHex(body, 36);
  const core = unit.weaponColor || '#ff3b5c';

  if (unit.cls === 'capital') {
    // ── 異星母艦：多層穹頂甲殼 + 魔眼主核 + 雙巨螯 + 6 條波動觸手 ──
    addBox(b, -12, 12, -10.5, 10.5, 1.5, 8.0, dark);
    addBox(b, -10, 10, -8.5, 8.5, 8.0, 13.5, body);
    addBox(b, -6, 7, -5.2, 5.2, 13.5, 17.0, hi);
    // 脊背發光生物脈絡囊泡
    for (const bx of [-5, 1, 7]) {
      addBox(b, bx - 1.5, bx + 1.5, -2.2, 2.2, 16.8, 18.2, core, { emissive: true, depthBias: 0.4 });
    }
    // 正面魔眼生物主核（朝向 +x 前方）
    addBox(b, 10.5, 13.5, -4.4, 4.4, 4.5, 11.2, '#2d061c');
    addBox(b, 12.8, 14.6, -3.2, 3.2, 5.8, 10.0, core, { emissive: true, depthBias: 0.5 });
    addBox(b, 14.2, 15.2, -1.5, 1.5, 7.0, 8.8, '#fff3b0', { emissive: true, depthBias: 0.6 });
    // 雙前顎巨螯（夾向前方）
    addPrism(
      b,
      [[8, -11.5, 2.5], [21, -7.5, 3.2], [21, -4.5, 3.2], [11, -6.5, 2.5]],
      [[8, -11.5, 6.8], [21, -7.5, 5.8], [21, -4.5, 5.8], [11, -6.5, 6.8]],
      '#6a1b9a'
    );
    addPrism(
      b,
      [[11, 6.5, 2.5], [21, 4.5, 3.2], [21, 7.5, 3.2], [8, 11.5, 2.5]],
      [[11, 6.5, 6.8], [21, 4.5, 5.8], [21, 7.5, 5.8], [8, 11.5, 6.8]],
      '#6a1b9a'
    );
    addBox(b, 20.5, 23.0, -7.0, -5.0, 3.8, 5.4, core, { emissive: true, depthBias: 0.5 });
    addBox(b, 20.5, 23.0, 5.0, 7.0, 3.8, 5.4, core, { emissive: true, depthBias: 0.5 });

    // 後方波動觸手 + 發光胞囊
    const tentYs = detail === 'low' ? [-6, 0, 6] : [-8.5, -5.0, -1.6, 1.6, 5.0, 8.5];
    tentYs.forEach((ty, idx) => {
      const wave = Math.sin(t * 4.5 + idx * 1.1) * 2.4;
      const len = 10 + (idx % 2) * 3.5;
      addBox(b, -12 - len, -11.5, ty - 0.9 + wave * 0.4, ty + 0.9 + wave * 0.4, 3.5 + wave * 0.35, 5.5 + wave * 0.35, '#5c1475');
      addBox(b, -14.2 - len, -12 - len, ty - 1.0 + wave * 0.4, ty + 1.0 + wave * 0.4, 3.5 + wave * 0.35, 5.5 + wave * 0.35, idx % 2 === 0 ? core : '#fff3b0', { emissive: true, depthBias: 0.5 });
    });
    if (detail !== 'low') {
      // 精細化：背棘 / 發光脈絡 / 螯齒 / 側面複眼
      for (let i = 0; i < 5; i++) {
        const sx = -9 + i * 4.2;
        addPrism(b,
          [[sx - 1.2, -1.2, 17.0], [sx + 1.2, -1.2, 17.0], [sx + 1.2, 1.2, 17.0], [sx - 1.2, 1.2, 17.0]],
          [[sx - 0.2, -0.2, 22.0 - (i % 2) * 2.2], [sx + 0.2, -0.2, 22.0 - (i % 2) * 2.2], [sx + 0.2, 0.2, 22.0 - (i % 2) * 2.2], [sx - 0.2, 0.2, 22.0 - (i % 2) * 2.2]],
          hi);
      }
      for (const sd of [-1, 1]) {
        addBeam(b, -10, sd * 8.6, 8, sd * 8.6, 0.9, 6.0, 6.6, core, { emissive: true, depthBias: 0.35 });
        addBox(b, 6, 9, sd * 9.4, sd * 10.7, 4.0, 6.0, '#ffe08a', { emissive: true, depthBias: 0.4 });
        // 螯尖利齒
        addBox(b, 19.5, 22.5, sd * 4.8 - 0.5, sd * 4.8 + 0.5, 3.0, 4.2, '#fff3d6');
        addBox(b, 17.0, 19.5, sd * 5.8 - 0.5, sd * 5.8 + 0.5, 3.0, 4.0, '#fff3d6');
      }
    }
  } else if (unit.cls === 'escort') {
    // ── 異星蝠翼巡洋生物（振翼骨膜 + 生物核心 + 尾刺）──
    const flap = Math.sin(t * 5.2 + (unit.size || 1) * 3) * 3.2;
    addBox(b, -8, 8, -4.0, 4.0, 1.5, 6.2, dark);
    addBox(b, -6, 7, -2.8, 2.8, 6.2, 8.8, body);
    // 雙側有機蝠翼
    addPrism(
      b,
      [[-5, -4.0, 3.2], [5, -4.0, 3.2], [-2, -14.5, 4.2 + flap], [-10, -13.0, 3.6 + flap]],
      [[-5, -4.0, 5.2], [5, -4.0, 5.2], [-2, -14.5, 5.4 + flap], [-10, -13.0, 4.8 + flap]],
      '#6a1b7a',
      { doubleSided: true }
    );
    addPrism(
      b,
      [[5, 4.0, 3.2], [-5, 4.0, 3.2], [-10, 13.0, 3.6 + flap], [-2, 14.5, 4.2 + flap]],
      [[5, 4.0, 5.2], [-5, 4.0, 5.2], [-10, 13.0, 4.8 + flap], [-2, 14.5, 5.4 + flap]],
      '#6a1b7a',
      { doubleSided: true }
    );
    // 前口器 + 複眼
    addBox(b, 7.5, 11.8, -2.0, 2.0, 2.8, 6.4, hi);
    addBox(b, 10.5, 12.6, -1.4, 1.4, 3.6, 5.6, core, { emissive: true, depthBias: 0.5 });
    // 尾刺
    addBox(b, -14.5, -8.0, -1.0, 1.0, 3.2, 4.8, '#ffb3c1', { emissive: true });
    if (detail !== 'low') {
      addBeam(b, -4, -2.0, -2, -11.0 + flap * 0.3, 0.6, 5.4, 5.9, core, { emissive: true, depthBias: 0.4 });
      addBeam(b, -4, 2.0, -2, 11.0 - flap * 0.3, 0.6, 5.4, 5.9, core, { emissive: true, depthBias: 0.4 });
      addBox(b, 8.0, 10.5, -2.4, -1.6, 2.2, 3.4, '#fff3d6');
      addBox(b, 8.0, 10.5, 1.6, 2.4, 2.2, 3.4, '#fff3d6');
      addBox(b, -1, 3, -1.2, 1.2, 8.8, 10.2, core, { emissive: true, depthBias: 0.4 });
    }
  } else {
    // ── 異星孢子蜂群（精簡立體振翅生物）──
    const buzz = Math.sin(t * 18) * 2.2;
    addBox(b, -4.5, 4.5, -2.8, 2.8, 1.5, 5.6, body);
    // 雙振翼膜
    addBox(b, -2.5, 2.5, -8.2, -2.8, 3.6 + buzz, 4.8 + buzz, 'rgba(255, 130, 185, 0.72)', { emissive: true, doubleSided: true });
    addBox(b, -2.5, 2.5, 2.8, 8.2, 3.6 + buzz, 4.8 + buzz, 'rgba(255, 130, 185, 0.72)', { emissive: true, doubleSided: true });
    // 發光複眼與尖銳口器
    addBox(b, 4.2, 6.8, -1.6, 1.6, 2.4, 4.8, core, { emissive: true, depthBias: 0.5 });
    addBox(b, -7.8, -4.5, -0.8, 0.8, 2.6, 4.0, '#ffb3c1', { emissive: true });

    if (detail !== 'low') {
      addBox(b, -1.5, 2.0, -1.0, 1.0, 5.6, 6.8, hi);
      addBeam(b, 1, -2.4, 5, -3.6, 0.5, 2.0, 2.5, dark);
      addBeam(b, 1, 2.4, 5, 3.6, 0.5, 2.0, 2.5, dark);
    }
  }
}

/* ───────────────────── 統一 3D 投影與渲染入口 ───────────────────── */
export function drawUnit3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  unit: SpriteUnitLike,
  team: 'ally' | 'enemy',
  opts: DrawUnit3DOptions = {}
): void {
  const pitch = opts.pitch ?? 45;
  const yaw = opts.yaw ?? 0;
  const heading = opts.heading ?? (team === 'ally' ? 0 : Math.PI);
  const scale = (opts.scale ?? 1) * (unit.size || 1);
  const D = opts.perspectiveD ?? 260;
  const t = opts.t ?? 0;
  const hover = opts.hover ?? 7.5;
  const detail = opts.detail ?? 'high';
  const strokeW = opts.strokeWidth ?? 0.7;

  const pr = pitch * Math.PI / 180;
  const sinP = Math.sin(pr);
  const cosP = Math.cos(pr);
  const k = Math.max(0.32, cosP);

  const cosH = Math.cos(heading);
  const sinH = Math.sin(heading);
  const yawC = Math.cos(yaw);
  const yawS = Math.sin(yaw);

  ctx.save();
  ctx.translate(cx, cy);

  // 1. 地面投影陰影
  if (opts.showShadow !== false) {
    const shS = (opts.shadowScale ?? 1) * scale;
    const rx = (unit.cls === 'capital' ? 22 : (unit.cls === 'escort' ? 14 : 7.5)) * shS;
    const ry = (unit.cls === 'capital' ? 14 : (unit.cls === 'escort' ? 9.5 : 6.0)) * shS;
    ctx.save();
    ctx.scale(1, k);
    ctx.rotate(heading + yaw);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 2. 組裝模型多邊形
  const buildCtx: ModelBuildCtx = {
    faces: [],
    lines: [],
    dots: [],
    lineCol: team === 'enemy' ? 'rgba(22, 4, 30, 0.55)' : 'rgba(8, 18, 40, 0.52)',
  };

  if (team === 'enemy') {
    buildAlienModel(buildCtx, unit, t, detail);
  } else if (unit.cls === 'capital') {
    buildCapitalModel(buildCtx, unit, t, detail);
  } else if (unit.cls === 'escort') {
    buildEscortModel(buildCtx, unit, t, detail);
  } else {
    buildBotModel(buildCtx, unit, t, detail);
  }

  const project3D = (pt: Vec3) => {
    const [lx, ly, lz] = pt;
    const wx = (lx * cosH - ly * sinH) * scale;
    const wy = (lx * sinH + ly * cosH) * scale;
    const wz = (lz + hover) * scale;
    const rx = wx * yawC - wy * yawS;
    const ry = wx * yawS + wy * yawC;
    const depth = -ry * sinP - wz * cosP;
    const s = 1 / Math.max(0.28, 1 + depth / D);
    return {
      sx: rx * s,
      sy: (ry * cosP - wz * sinP) * s,
      cx: rx,
      cy: ry,
      cz: wz,
      depth,
    };
  };

  // 相機位置（用於背面剔除）與方向光向量
  const camY = D * sinP;
  const camZ = D * cosP;
  const lx = 0.45, ly = -0.55, lz = 0.70;

  const projected: Array<{
    pts: Array<{ sx: number; sy: number }>;
    avgDepth: number;
    fill: string;
    stroke?: string;
    emissive?: boolean;
    nz: number;
    ndotl: number;
  }> = [];

  for (const face of buildCtx.faces) {
    const ppts = face.pts.map(project3D);
    const pc = project3D(face.center);
    const p0 = ppts[0], p1 = ppts[1], p2 = ppts[2], p3 = ppts[3];

    // 計算面法線（確保朝外）
    const ux = p1.cx - p0.cx, uy = p1.cy - p0.cy, uz = p1.cz - p0.cz;
    const vx = p2.cx - p0.cx, vy = p2.cy - p0.cy, vz = p2.cz - p0.cz;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;

    const fmx = (p0.cx + p1.cx + p2.cx + p3.cx) * 0.25;
    const fmy = (p0.cy + p1.cy + p2.cy + p3.cy) * 0.25;
    const fmz = (p0.cz + p1.cz + p2.cz + p3.cz) * 0.25;
    if (nx * (fmx - pc.cx) + ny * (fmy - pc.cy) + nz * (fmz - pc.cz) < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    // 背面剔除（封閉盒體可安全省略背向鏡頭嘅面，提升效能兼消除雜線）
    if (!face.doubleSided) {
      const viewDot = nx * (-fmx) + ny * (camY - fmy) + nz * (camZ - fmz);
      if (viewDot <= 0) continue;
    }

    let avgDepth = (p0.depth + p1.depth + p2.depth + p3.depth) * 0.25;
    if (face.depthBias) avgDepth -= face.depthBias;

    let fill = face.color;
    const ndotl = nx * lx + ny * ly + nz * lz;
    if (!face.emissive && face.color.startsWith('#')) {
      fill = shadeHex(face.color, Math.round(ndotl * 46));
    }

    projected.push({ pts: ppts, avgDepth, fill, stroke: face.stroke, emissive: face.emissive, nz, ndotl });
  }

  // Painter's Algorithm（由遠到近繪製）
  projected.sort((a, b) => b.avgDepth - a.avgDepth);

  for (const pf of projected) {
    ctx.beginPath();
    ctx.moveTo(pf.pts[0].sx, pf.pts[0].sy);
    ctx.lineTo(pf.pts[1].sx, pf.pts[1].sy);
    ctx.lineTo(pf.pts[2].sx, pf.pts[2].sy);
    ctx.lineTo(pf.pts[3].sx, pf.pts[3].sy);
    ctx.closePath();
    ctx.fillStyle = pf.fill;
    ctx.fill();

    // 面積（鞋帶公式）→ 決定係咪加面板細節
    const q = pf.pts;
    const area = Math.abs(
      (q[0].sx * q[1].sy - q[1].sx * q[0].sy) + (q[1].sx * q[2].sy - q[2].sx * q[1].sy) +
      (q[2].sx * q[3].sy - q[3].sx * q[2].sy) + (q[3].sx * q[0].sy - q[0].sx * q[3].sy)
    ) * 0.5;

    if (!pf.emissive && detail !== 'low' && area > 26) {
      const mx = (q[0].sx + q[1].sx + q[2].sx + q[3].sx) * 0.25;
      const my = (q[0].sy + q[1].sy + q[2].sy + q[3].sy) * 0.25;
      // 受光面頂部漸層高光 → 金屬質感
      if (pf.ndotl > 0.15) {
        const g = ctx.createLinearGradient(q[0].sx, q[0].sy, q[2].sx, q[2].sy);
        g.addColorStop(0, `rgba(255,255,255,${Math.min(0.22, pf.ndotl * 0.2).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(0,6,20,${Math.min(0.2, -pf.ndotl * 0.25 + 0.05).toFixed(3)})`;
        ctx.fill();
      }
      // 內縮面板線（裝甲板拼縫）
      if (area > 60) {
        const k2 = 0.74;
        ctx.beginPath();
        ctx.moveTo(mx + (q[0].sx - mx) * k2, my + (q[0].sy - my) * k2);
        ctx.lineTo(mx + (q[1].sx - mx) * k2, my + (q[1].sy - my) * k2);
        ctx.lineTo(mx + (q[2].sx - mx) * k2, my + (q[2].sy - my) * k2);
        ctx.lineTo(mx + (q[3].sx - mx) * k2, my + (q[3].sy - my) * k2);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(0,8,24,0.28)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
        if (detail === 'high' && area > 110) {
          ctx.beginPath();
          ctx.moveTo((q[0].sx + q[1].sx) * 0.5, (q[0].sy + q[1].sy) * 0.5);
          ctx.lineTo((q[2].sx + q[3].sx) * 0.5, (q[2].sy + q[3].sy) * 0.5);
          ctx.strokeStyle = 'rgba(255,255,255,0.08)';
          ctx.stroke();
        }
      }
    }

    if (pf.stroke) {
      ctx.beginPath();
      ctx.moveTo(q[0].sx, q[0].sy);
      ctx.lineTo(q[1].sx, q[1].sy);
      ctx.lineTo(q[2].sx, q[2].sy);
      ctx.lineTo(q[3].sx, q[3].sy);
      ctx.closePath();
      ctx.strokeStyle = pf.stroke;
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }
    // 受光邊緣（面朝上嘅頂面描一條亮邊）
    if (!pf.emissive && detail === 'high' && pf.nz > 0.55 && area > 18) {
      ctx.beginPath();
      ctx.moveTo(q[0].sx, q[0].sy);
      ctx.lineTo(q[1].sx, q[1].sy);
      ctx.strokeStyle = 'rgba(190,225,255,0.30)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
    // 自發光面：加色疊加光暈
    if (pf.emissive && detail === 'high' && area > 5) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(q[0].sx, q[0].sy);
      ctx.lineTo(q[1].sx, q[1].sy);
      ctx.lineTo(q[2].sx, q[2].sy);
      ctx.lineTo(q[3].sx, q[3].sy);
      ctx.closePath();
      ctx.globalCompositeOperation = 'lighter';
      ctx.shadowColor = pf.fill;
      ctx.shadowBlur = Math.min(14, 4 + Math.sqrt(area));
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = pf.fill;
      ctx.fill();
      ctx.restore();
    }
  }

  // 額外細節線條（天線等）與航行信標燈
  for (const ln of buildCtx.lines) {
    const a = project3D(ln.a);
    const e = project3D(ln.b);
    ctx.strokeStyle = ln.color;
    ctx.lineWidth = ln.width;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(e.sx, e.sy);
    ctx.stroke();
  }
  for (const d of buildCtx.dots) {
    const p = project3D(d.p);
    ctx.fillStyle = d.color;
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, d.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. 3D 能量護盾光罩（雙層全息環）
  if ((opts.shield || 0) > 0) {
    const centerP = project3D([0, 0, unit.cls === 'bot' ? 8 : 5]);
    const r = (unit.cls === 'capital' ? 26 : (unit.cls === 'escort' ? 17 : 11.5)) * scale;
    ctx.save();
    ctx.translate(centerP.sx, centerP.sy);
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.82)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * (0.62 + 0.25 * cosP), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(0, 229, 255, 0.11)';
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}
