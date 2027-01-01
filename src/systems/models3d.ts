import texAlienChitinUrl from '../assets/tex/tex-alien-chitin.png';
import texCyberArmorUrl from '../assets/tex/tex-cyber-armor.png';
import texDeckMechUrl from '../assets/tex/tex-deck-mech.png';
import texFrameVentUrl from '../assets/tex/tex-frame-vent.png';
import texHullPanelUrl from '../assets/tex/tex-hull-panel.png';
import { PART_BY_ID } from '../data/parts';
import { shadeHex } from './sprites';
import type { LoadOut, SpriteUnitLike, UnitClass } from '../types';

/* =========================================================
 * 共用 3D 紋理貼圖透視單位繪製引擎（地圖 / 戰鬥 / 機庫統一）
 * - 參考《宇宙戰艦大和號》、《超時空要塞 Macross》、《高達 Gundam》流線機械結構
 * - 使用 4 張可無縫平鋪嘅 RGBA 機械紋理 PNG，經 Canvas 2D 仿射三角 UV 貼圖疊加
 * - 保留 360° 自由旋轉、背面剔除、方向光影，以及依部件動態換裝造型與配色
 * ========================================================= */

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];
type TextureId = 'hull' | 'deck' | 'frame' | 'alien' | 'cyber';

interface TextureEntry {
  img: HTMLImageElement;
  loaded: boolean;
}

const TEX_URLS: Record<TextureId, string> = {
  hull: texHullPanelUrl,
  deck: texDeckMechUrl,
  frame: texFrameVentUrl,
  alien: texAlienChitinUrl,
  cyber: texCyberArmorUrl,
};

const texCache: Partial<Record<TextureId, TextureEntry>> = {};

function getTexture(id: TextureId): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  let entry = texCache[id];
  if (!entry) {
    const img = new Image();
    const rec: TextureEntry = { img, loaded: false };
    img.onload = () => {
      rec.loaded = img.naturalWidth > 0 && img.naturalHeight > 0;
    };
    img.src = TEX_URLS[id];
    texCache[id] = rec;
    entry = rec;
  }
  return entry.loaded ? entry.img : null;
}

// 模組載入時即背景預熱 4 張小型紋理 PNG（合計 < 7KB）
if (typeof Image !== 'undefined') {
  (Object.keys(TEX_URLS) as TextureId[]).forEach(k => { getTexture(k); });
}

interface Face3D {
  pts: Vec3[];
  uv?: Vec2[];
  tex?: TextureId;
  texAlpha?: number;
  color: string;
  stroke?: string;
  emissive?: boolean;
  doubleSided?: boolean;
  center: Vec3;
  depthBias?: number;
  noShade?: boolean;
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
  defaultTex: TextureId;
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

interface FaceOpts {
  stroke?: string;
  emissive?: boolean;
  depthBias?: number;
  doubleSided?: boolean;
  tex?: TextureId | false;
  texAlpha?: number;
  uvScale?: number;
  noShade?: boolean;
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

/* ───────────────────── 幾何基礎原語（斜角 / 放樣 / 圓筒 / 機翼） ───────────────────── */

function faceTex(b: ModelBuildCtx, opts: FaceOpts): TextureId | undefined {
  if (opts.emissive || opts.tex === false) return undefined;
  return opts.tex || b.defaultTex;
}

function polyUv(pts: Vec3[], uvScale = 1): Vec2[] {
  if (pts.length < 3) return pts.map(() => [0, 0]);
  const p0 = pts[0];
  let ux = pts[1][0] - p0[0], uy = pts[1][1] - p0[1], uz = pts[1][2] - p0[2];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen; uy /= uLen; uz /= uLen;

  // Compute face normal using the first non-collinear edge
  let nx = 0, ny = 0, nz = 1;
  for (let i = 2; i < pts.length; i++) {
    const ex = pts[i][0] - p0[0], ey = pts[i][1] - p0[1], ez = pts[i][2] - p0[2];
    const cx = uy * ez - uz * ey;
    const cy = uz * ex - ux * ez;
    const cz = ux * ey - uy * ex;
    const cl = Math.hypot(cx, cy, cz);
    if (cl > 1e-4) {
      nx = cx / cl; ny = cy / cl; nz = cz / cl;
      break;
    }
  }
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const scale = uvScale / 24;
  return pts.map(p => {
    const dx = p[0] - p0[0], dy = p[1] - p0[1], dz = p[2] - p0[2];
    return [
      (dx * ux + dy * uy + dz * uz) * scale,
      (dx * vx + dy * vy + dz * vz) * scale,
    ];
  });
}

function pushFace(b: ModelBuildCtx, pts: Vec3[], color: string, center: Vec3, opts: FaceOpts = {}): void {
  const stroke = opts.stroke === undefined ? (opts.emissive ? undefined : b.lineCol) : opts.stroke;
  const tex = faceTex(b, opts);
  b.faces.push({
    pts,
    uv: tex ? polyUv(pts, opts.uvScale ?? 1) : undefined,
    tex,
    texAlpha: opts.texAlpha,
    color,
    stroke,
    emissive: opts.emissive,
    doubleSided: opts.doubleSided,
    center,
    depthBias: opts.depthBias,
    noShade: opts.noShade,
  });
}

function avgCenter(pts: Vec3[]): Vec3 {
  let x = 0, y = 0, z = 0;
  for (const p of pts) { x += p[0]; y += p[1]; z += p[2]; }
  const n = pts.length || 1;
  return [x / n, y / n, z / n];
}

function addBox(
  b: ModelBuildCtx,
  x0: number, x1: number,
  y0: number, y1: number,
  z0: number, z1: number,
  color: string,
  opts: FaceOpts = {}
): void {
  const c: Vec3 = [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5];
  const v: Vec3[] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads: Array<[number, number, number, number]> = [
    [0, 1, 2, 3], [4, 5, 6, 7],
    [0, 1, 5, 4], [2, 3, 7, 6],
    [1, 2, 6, 5], [3, 0, 4, 7],
  ];
  for (const [i0, i1, i2, i3] of quads) {
    pushFace(b, [v[i0], v[i1], v[i2], v[i3]], color, c, opts);
  }
}

function addPrism(
  b: ModelBuildCtx,
  bot: [Vec3, Vec3, Vec3, Vec3],
  top: [Vec3, Vec3, Vec3, Vec3],
  color: string,
  opts: FaceOpts = {}
): void {
  const c = avgCenter([...bot, ...top]);
  pushFace(b, [bot[0], bot[1], bot[2], bot[3]], color, c, opts);
  pushFace(b, [top[0], top[1], top[2], top[3]], color, c, opts);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    pushFace(b, [bot[i], bot[j], top[j], top[i]], color, c, opts);
  }
}

/** 帶斜角倒角裝甲盒（消除積木直角） */
function addBevelBox(
  b: ModelBuildCtx,
  x0: number, x1: number,
  y0: number, y1: number,
  z0: number, z1: number,
  color: string,
  bev = 0.7,
  opts: FaceOpts = {}
): void {
  const bx = Math.min(bev, (x1 - x0) * 0.28);
  const by = Math.min(bev, (y1 - y0) * 0.28);
  addPrism(
    b,
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
    [[x0 + bx, y0 + by, z1], [x1 - bx, y0 + by, z1], [x1 - bx, y1 - by, z1], [x0 + bx, y1 - by, z1]],
    color,
    opts
  );
}

/** 沿任意截面陣列放樣流線船體（大和號 / Macross / 異形生物母艦核心原語） */
function addLoft(
  b: ModelBuildCtx,
  rings: Vec3[][],
  color: string,
  opts: FaceOpts & { capStart?: boolean; capEnd?: boolean; sideColors?: string[]; capStartColor?: string; capEndColor?: string } = {}
): void {
  if (rings.length < 2) return;
  const all: Vec3[] = [];
  for (const r of rings) for (const p of r) all.push(p);
  const center = avgCenter(all);
  const sides = rings[0].length;

  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const segCol = opts.sideColors?.[s] ?? color;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      pushFace(b, [r0[i], r1[i], r1[j], r0[j]], segCol, center, opts);
    }
  }
  if (opts.capStart !== false && sides >= 3) {
    pushFace(b, rings[0], opts.capStartColor ?? shadeHex(color, -26), center, opts);
  }
  if (opts.capEnd !== false && sides >= 3) {
    pushFace(b, [...rings[rings.length - 1]].reverse(), opts.capEndColor ?? shadeHex(color, 10), center, opts);
  }
}

/** 建立 X 軸方向嘅六/八角形船體橫截面 */
function hullRingX(
  x: number,
  halfW: number,
  zBot: number,
  zTop: number,
  bevelTop = 0.68,
  bevelBot = 0.72,
  cy = 0
): Vec3[] {
  const zMid = zBot + (zTop - zBot) * 0.44;
  return [
    [x, cy - halfW * bevelBot, zBot],
    [x, cy + halfW * bevelBot, zBot],
    [x, cy + halfW, zMid],
    [x, cy + halfW * bevelTop, zTop],
    [x, cy - halfW * bevelTop, zTop],
    [x, cy - halfW, zMid],
  ];
}

/** 建立 X 軸方向圓筒 / 噴口 / 砲管（可選前後半徑縮放做喇叭口） */
function addCylinderX(
  b: ModelBuildCtx,
  x0: number,
  x1: number,
  cy: number,
  cz: number,
  r0: number,
  r1: number,
  segs: number,
  color: string,
  opts: FaceOpts & { capStart?: boolean; capEnd?: boolean; capStartColor?: string; capEndColor?: string } = {}
): void {
  const a: Vec3[] = [];
  const c: Vec3[] = [];
  for (let i = 0; i < segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    a.push([x0, cy + sa * r0, cz + ca * r0]);
    c.push([x1, cy + sa * r1, cz + ca * r1]);
  }
  addLoft(b, [a, c], color, opts);
}

/** 建立 Z 軸方向立體柱 / 裝甲腿 / 反應堆核心 */
function addCylinderZ(
  b: ModelBuildCtx,
  cx: number,
  cy: number,
  z0: number,
  z1: number,
  r0: number,
  r1: number,
  segs: number,
  color: string,
  opts: FaceOpts & { capStart?: boolean; capEnd?: boolean; rxScale?: number; ryScale?: number } = {}
): void {
  const rx = opts.rxScale ?? 1;
  const ry = opts.ryScale ?? 1;
  const a: Vec3[] = [];
  const c: Vec3[] = [];
  for (let i = 0; i < segs; i++) {
    const ang = (i / segs) * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    a.push([cx + ca * r0 * rx, cy + sa * r0 * ry, z0]);
    c.push([cx + ca * r1 * rx, cy + sa * r1 * ry, z1]);
  }
  addLoft(b, [a, c], color, opts);
}

/** 沿 XY 方向延伸嘅細長斜角樑（砲管 / 天線 / 光脈 / 能量條） */
function addBeam(
  b: ModelBuildCtx,
  ax: number, ay: number, bx: number, by: number,
  w: number, z0: number, z1: number,
  color: string,
  opts: FaceOpts = {}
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

/** 沿任意 3D 兩點畫立體裝甲肢段 / 砲管（機械人關節與大和號砲管） */
function addSegment3D(
  b: ModelBuildCtx,
  a: Vec3,
  e: Vec3,
  rA: number,
  rE: number,
  color: string,
  opts: FaceOpts = {}
): void {
  const dx = e[0] - a[0], dy = e[1] - a[1], dz = e[2] - a[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  // 構造兩組垂直正交軸
  const refX = Math.abs(uz) < 0.85 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(uz) < 0.85 ? 1 : 0;
  let vx = uy * refZ - uz * refY;
  let vy = uz * refX - ux * refZ;
  let vz = ux * refY - uy * refX;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl; vy /= vl; vz /= vl;
  const wx = uy * vz - uz * vy;
  const wy = uz * vx - ux * vz;
  const wz = ux * vy - uy * vx;

  const mkRing = (p: Vec3, r: number): Vec3[] => [
    [p[0] - vx * r - wx * r * 0.45, p[1] - vy * r - wy * r * 0.45, p[2] - vz * r - wz * r * 0.45],
    [p[0] + vx * r - wx * r * 0.45, p[1] + vy * r - wy * r * 0.45, p[2] + vz * r - wz * r * 0.45],
    [p[0] + vx * r * 0.72 + wx * r, p[1] + vy * r * 0.72 + wy * r, p[2] + vz * r * 0.72 + wz * r],
    [p[0] - vx * r * 0.72 + wx * r, p[1] - vy * r * 0.72 + wy * r, p[2] - vz * r * 0.72 + wz * r],
  ];
  addLoft(b, [mkRing(a, rA), mkRing(e, rE)], color, opts);
}

/** 帶翼型厚薄變化嘅後掠 / 前掠斜翼（自動對稱生成單邊） */
function addWing(
  b: ModelBuildCtx,
  rootFront: Vec3,
  rootRear: Vec3,
  tipFront: Vec3,
  tipRear: Vec3,
  rootThick: number,
  tipThick: number,
  color: string,
  opts: FaceOpts = {}
): void {
  const bot: [Vec3, Vec3, Vec3, Vec3] = [
    rootRear, rootFront, tipFront, tipRear
  ];
  const top: [Vec3, Vec3, Vec3, Vec3] = [
    [rootRear[0], rootRear[1], rootRear[2] + rootThick],
    [rootFront[0], rootFront[1], rootFront[2] + rootThick * 0.9],
    [tipFront[0], tipFront[1], tipFront[2] + tipThick * 0.85],
    [tipRear[0], tipRear[1], tipRear[2] + tipThick],
  ];
  addPrism(b, bot, top, color, { ...opts, tex: opts.tex ?? 'deck' });
}

/** 大和號式斜甲砲塔：圓形底座 + 多面體斜頂砲塔 + 雙/三聯裝圓砲管 */
function addTurret(
  b: ModelBuildCtx,
  x: number, y: number, z: number,
  r: number, aim: number,
  baseCol: string, gunCol: string, glow: string,
  barrels: 2 | 3 = 2,
  detail: 'high' | 'medium' | 'low' = 'high'
): void {
  // 圓柱砲座
  addCylinderZ(b, x, y, z, z + r * 0.42, r * 0.95, r * 0.88, 6, shadeHex(baseCol, -24), { tex: 'frame' });
  // 斜面裝甲砲塔殼
  addCylinderZ(b, x, y, z + r * 0.42, z + r * 1.15, r * 0.92, r * 0.64, 6, shadeHex(baseCol, 10), { tex: 'hull', depthBias: 0.2 });
  const ca = Math.cos(aim), sa = Math.sin(aim);
  const offs = barrels === 3 ? [-r * 0.36, 0, r * 0.36] : [-r * 0.26, r * 0.26];
  const gunLen = r * (barrels === 3 ? 2.9 : 2.55);
  for (const off of offs) {
    const ox = -sa * off, oy = ca * off;
    const gx0 = x + ox + ca * r * 0.35;
    const gy0 = y + oy + sa * r * 0.35;
    const gx1 = x + ox + ca * gunLen;
    const gy1 = y + oy + sa * gunLen;
    // 砲管套筒
    if (detail !== 'low') {
      addSegment3D(b, [gx0, gy0, z + r * 0.78], [gx0 + ca * r * 0.7, gy0 + sa * r * 0.7, z + r * 0.88], r * 0.22, r * 0.19, shadeHex(baseCol, -12), { tex: 'frame' });
    }
    // 主砲管
    addSegment3D(b, [gx0, gy0, z + r * 0.80], [gx1, gy1, z + r * 1.05], r * 0.14, r * 0.10, gunCol, { tex: false });
    // 砲口發光環
    addBox(b, gx1 - 0.28, gx1 + 0.28, gy1 - 0.28, gy1 + 0.28, z + r * 0.92, z + r * 1.16, glow, { emissive: true, stroke: '', depthBias: 0.45 });
  }
}

/** 喇叭口引擎噴口 + 內核光環 + 動態雙層離子尾焰 */
function addThrusterBell(
  b: ModelBuildCtx,
  rearX: number,
  y: number,
  z: number,
  rad: number,
  len: number,
  engCol: string,
  flameCol: string,
  housingCol: string,
  flicker: number,
  segs: number
): void {
  // 外置喇叭噴嘴
  addCylinderX(b, rearX - rad * 1.45, rearX + 0.6, y, z, rad * 1.08, rad * 0.84, segs, housingCol, {
    tex: 'frame',
    capStart: true,
    capStartColor: '#0c1626',
    depthBias: 0.15,
  });
  // 發光離子喉部環
  addCylinderX(b, rearX - rad * 1.65, rearX - rad * 1.38, y, z, rad * 0.82, rad * 0.82, segs, engCol, {
    emissive: true,
    stroke: '',
    depthBias: 0.55,
  });
  // 外層尾焰
  const fl = len * flicker;
  addPrism(
    b,
    [[rearX - rad * 1.5, y - rad * 0.65, z - rad * 0.48], [rearX - rad * 1.5 - fl, y - 0.16, z - 0.12], [rearX - rad * 1.5 - fl, y + 0.16, z - 0.12], [rearX - rad * 1.5, y + rad * 0.65, z - rad * 0.48]],
    [[rearX - rad * 1.5, y - rad * 0.65, z + rad * 0.48], [rearX - rad * 1.5 - fl, y - 0.16, z + 0.12], [rearX - rad * 1.5 - fl, y + 0.16, z + 0.12], [rearX - rad * 1.5, y + rad * 0.65, z + rad * 0.48]],
    flameCol,
    { emissive: true, doubleSided: true, stroke: '', depthBias: 0.72 }
  );
  // 白熱核心尾焰
  const coreL = fl * 0.52;
  addPrism(
    b,
    [[rearX - rad * 1.52, y - rad * 0.34, z - rad * 0.24], [rearX - rad * 1.52 - coreL, y, z], [rearX - rad * 1.52 - coreL, y, z], [rearX - rad * 1.52, y + rad * 0.34, z - rad * 0.24]],
    [[rearX - rad * 1.52, y - rad * 0.34, z + rad * 0.24], [rearX - rad * 1.52 - coreL, y, z], [rearX - rad * 1.52 - coreL, y, z], [rearX - rad * 1.52, y + rad * 0.34, z + rad * 0.24]],
    '#e8f9ff',
    { emissive: true, doubleSided: true, stroke: '', depthBias: 0.85 }
  );
}

/** 一排發光舷窗 / 燈條 */
function addLightRow(
  b: ModelBuildCtx, x0: number, x1: number, y: number, z: number, n: number,
  color: string, t: number, side: number
): void {
  for (let i = 0; i < n; i++) {
    const x = x0 + ((x1 - x0) * i) / Math.max(1, n - 1);
    const on = 0.55 + 0.45 * Math.sin(t * 2.8 + i * 1.7) > 0.32;
    addBox(b, x - 0.42, x + 0.42, y, y + 0.3 * side, z, z + 0.62, on ? color : '#2b3954', {
      emissive: on, stroke: '', depthBias: 0.32
    });
  }
}


/* ───────────────────── 拆件模組：推進器 / 武器（按零件 style 切換實體造型） ───────────────────── */
function hexA(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(120, 220, 255, ${a.toFixed(3)})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a.toFixed(3)})`;
}

/** 一圈圈向後擴散淡出嘅反重力光圈（無火焰）。 */
function addHaloRings(
  b: ModelBuildCtx, rearX: number, y: number, z: number, rad: number,
  col: string, t: number, n: number, spread: number, segs: number
): void {
  for (let i = 0; i < n; i++) {
    const ph = (t * 0.85 + i / n) % 1;
    const a = Math.max(0, 1 - ph) * 0.78;
    if (a < 0.05) continue;
    const r = rad * (0.62 + ph * 1.05);
    const x = rearX - 0.8 - ph * spread;
    addCylinderX(b, x - 0.22, x + 0.22, y, z, r, r, segs, hexA(col, a), {
      emissive: true, stroke: '', doubleSided: true, capStart: false, capEnd: false, depthBias: 0.7
    });
  }
}

/** 推進器模組：thruster / ion / rocket_burn / antigrav / warp / wing_jet / seraph_wings。 */
function addEngineModule(
  b: ModelBuildCtx, style: string, x: number, y: number, z: number, rad: number, len: number,
  col: string, dark: string, t: number, segs: number, flicker: number
): void {
  if (style === 'antigrav' || style === 'antigrav_halo' || style === 'seraph_wings') {
    // 發光反重力圓盤發生器（無噴嘴、無火光）
    addCylinderX(b, x - rad * 0.9, x + 0.5, y, z, rad * 1.18, rad * 1.02, segs, dark, { tex: 'frame', capStart: true, capStartColor: '#0c1626', depthBias: 0.15 });
    addCylinderX(b, x - rad * 1.0, x - rad * 0.82, y, z, rad * 0.98, rad * 0.98, segs, col, { emissive: true, stroke: '', depthBias: 0.58 });
    addCylinderX(b, x - rad * 1.02, x - rad * 0.92, y, z, rad * 0.5, rad * 0.5, segs, '#e8fffb', { emissive: true, stroke: '', depthBias: 0.66 });
    addHaloRings(b, x - rad, y, z, rad, col, t, 4, len * 0.9, segs + 4);
    return;
  }
  const flame = style === 'rocket_burn'
    ? 'rgba(255, 122, 30, 0.88)'
    : (style === 'warp' ? 'rgba(182, 118, 255, 0.84)' : (style === 'pulse' ? 'rgba(0, 242, 255, 0.88)' : (style === 'thruster' ? 'rgba(255, 168, 60, 0.85)' : 'rgba(20, 212, 255, 0.80)')));
  const l = style === 'rocket_burn' ? len * 1.25 : len;
  addThrusterBell(b, x, y, z, style === 'rocket_burn' ? rad * 1.18 : rad, l, col, flame, dark, flicker, segs);
  if (style === 'rocket_burn') {
    // 火星噴濺
    for (let k = 0; k < 3; k++) {
      const ph = (t * 3 + k * 0.33) % 1;
      b.dots.push({ p: [x - rad * 1.6 - l * (0.45 + ph * 0.7), y + Math.sin(k * 2.1 + t * 9) * rad * 0.5, z + Math.cos(k * 1.7 + t * 7) * rad * 0.4], r: 1.0 * (1 - ph) + 0.4, color: '#ffd166' });
    }
  }
  if (style === 'warp') {
    addHaloRings(b, x - rad * 1.6, y, z, rad * 0.95, '#b388ff', t, 3, len * 0.55, segs + 2);
  }
}

/** 多管火箭巢（箱式外殼 + 凹陷管口 + 紅白彈頭）。 */
function addRocketPod(
  b: ModelBuildCtx, x0: number, x1: number, y: number, z: number, w: number, h: number,
  col: string, dark: string, cols = 3, rows = 2
): void {
  addBevelBox(b, x0, x1, y - w / 2, y + w / 2, z - h / 2, z + h / 2, col, 0.35, { tex: 'deck' });
  addBox(b, x0 + 0.4, x1 - 0.4, y - w / 2 - 0.08, y + w / 2 + 0.08, z - 0.12, z + 0.12, dark, { tex: false, stroke: '' });
  for (let ci = 0; ci < cols; ci++) {
    for (let ri = 0; ri < rows; ri++) {
      const ty = y + (ci - (cols - 1) / 2) * (w / cols) * 0.92;
      const tz = z + (ri - (rows - 1) / 2) * (h / rows) * 0.92;
      const r = Math.min(w / cols, h / rows) * 0.36;
      addCylinderX(b, x1 - 0.5, x1 + 0.35, ty, tz, r * 1.05, r, 6, '#070c16', { tex: false, stroke: '', depthBias: 0.3 });
      addCylinderX(b, x1 - 0.2, x1 + 0.8, ty, tz, r * 0.72, r * 0.1, 5, '#ff3b30', { emissive: true, stroke: '', depthBias: 0.5 });
    }
  }
}

/** 旋轉多管格林機砲（彈鼓 + 旋轉砲管束）。 */
function addGatling(
  b: ModelBuildCtx, x: number, y: number, z: number, len: number, r: number,
  col: string, dark: string, t: number, glow: string
): void {
  addBevelBox(b, x - len * 0.35, x, y - r * 1.1, y + r * 1.1, z - r * 1.0, z + r * 1.0, dark, 0.3, { tex: 'frame' });
  addCylinderX(b, x - len * 0.2, x + len * 0.35, y, z, r * 1.25, r * 1.25, 8, col, { tex: 'hull' });
  const spin = t * 14;
  for (let i = 0; i < 6; i++) {
    const a = spin + (i / 6) * Math.PI * 2;
    const oy = Math.cos(a) * r * 0.82, oz = Math.sin(a) * r * 0.82;
    addSegment3D(b, [x + len * 0.3, y + oy, z + oz], [x + len, y + oy, z + oz], r * 0.2, r * 0.17, '#1a2335', { tex: false, stroke: '' });
  }
  addCylinderX(b, x + len * 0.96, x + len * 1.06, y, z, r * 1.0, r * 1.0, 8, glow, { emissive: true, stroke: '', capStart: false, depthBias: 0.5 });
  if (Math.sin(t * 40) > 0.2) b.dots.push({ p: [x + len * 1.12, y, z], r: 1.6, color: '#fff3a0' });
}

/** 機械人右肩重型火箭筒（喇叭尾 + 紅頭彈）。 */
function addBazooka(b: ModelBuildCtx, y: number, z: number, col: string, dark: string): void {
  addCylinderX(b, -5.4, -4.2, y, z, 1.55, 1.15, 8, dark, { tex: 'frame', depthBias: 0.2 });
  addCylinderX(b, -4.2, 7.8, y, z, 1.05, 1.05, 8, col, { tex: 'hull' });
  addCylinderX(b, 7.8, 9.0, y, z, 1.28, 1.2, 8, dark, { tex: 'frame' });
  addCylinderX(b, 8.6, 9.6, y, z, 0.95, 0.95, 8, '#05080f', { tex: false, stroke: '', depthBias: 0.35 });
  addCylinderX(b, 8.9, 10.8, y, z, 0.7, 0.08, 6, '#ff3b30', { emissive: true, stroke: '', depthBias: 0.55 });
  addBevelBox(b, 0.5, 3.6, y - 0.5, y + 0.5, z - 2.2, z - 0.9, dark, 0.2, { tex: 'frame' });
}

/* ───────────────────── 我方 3D 主艦（宇宙戰艦大和號 × Macross SDF-1） ───────────────────── */
function buildCapitalModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#6ea8fe';
  const hullStyle = unit.hullStyle || 'ark';
  const armorCol = unit.armorColor || shadeHex(hull, -26);
  const armorStyle = unit.armorStyle || null;
  const darkTrim = shadeHex(hull, -56);
  const hiTrim = shadeHex(hull, 24);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'beam';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const engCol = unit.engineColor || '#38b6ff';
  const engStyle = unit.engineStyle || 'ion';
  const brCol = unit.bridgeColor || '#90e0ef';
  const brStyle = unit.bridgeStyle || 'std';
  const coreCol = unit.coreColor || '#ffbe3b';
  const flicker = 0.84 + 0.28 * Math.sin(t * 21);
  const segs = detail === 'high' ? 8 : 6;
  const flameCol = engStyle === 'warp' ? 'rgba(182, 118, 255, 0.84)' : (engStyle === 'pulse' ? 'rgba(0, 242, 255, 0.88)' : 'rgba(20, 212, 255, 0.80)');

  const titanLike = hullStyle === 'titan' || hullStyle === 'dreadnought';
  let deckZ = 9.0;
  let hullHalfY = 6.8;
  let rearX = -17.5;
  let wingRootY = 17.5;

  if (titanLike) {
    // ── 泰坦級：Macross SDF-1 雙體分叉重裝航母 ──
    deckZ = 10.2;
    hullHalfY = 8.4;
    rearX = -18.0;
    wingRootY = 20.5;

    // 中央主機體放樣
    addLoft(b, [
      hullRingX(-18.0, 7.8, 0.6, 7.2, 0.78, 0.82),
      hullRingX(-6.0, 8.6, 0.0, 7.8, 0.80, 0.82),
      hullRingX(8.5, 8.4, 0.2, 7.2, 0.78, 0.82),
    ], hull, { tex: 'hull', uvScale: 1.0 });

    // 雙分叉裝甲機庫前艦艏（帶倒角斜甲＋發射軌道紋理）
    for (const sd of [-1, 1]) {
      addLoft(b, [
        hullRingX(7.5, 3.2, 0.4, 6.8, 0.84, 0.84, sd * 5.2),
        hullRingX(18.0, 3.0, 1.0, 6.0, 0.82, 0.86, sd * 5.0),
        hullRingX(24.5, 2.3, 1.6, 5.0, 0.78, 0.82, sd * 4.7),
      ], shadeHex(hull, 8), { tex: 'deck', uvScale: 1.15 });
      // 機庫開口發光導引槽
      addBox(b, 23.6, 25.0, sd * 4.7 - 1.3, sd * 4.7 + 1.3, 2.4, 4.2, coreCol, { emissive: true, stroke: '', depthBias: 0.55 });
      // 艦艏斜側進氣格柵
      addBox(b, 11.5, 19.5, sd * 8.1, sd * 8.65, 2.0, 4.6, darkTrim, { tex: 'frame', depthBias: 0.1 });
    }
    // 中央凹槽星核反應堆能量通道
    addBox(b, 7.8, 19.8, -1.65, 1.65, 2.2, 4.8, coreCol, { emissive: true, stroke: '', depthBias: 0.45 });
    addBox(b, 7.8, 11.0, -2.0, 2.0, 1.8, 5.6, '#142038', { tex: 'frame' });

    // 寬大雙層斜掠翼艙 + 飛彈匣
    for (const sd of [-1, 1]) {
      addWing(b, [5.5, sd * 8.0, 2.2], [-15.5, sd * 8.0, 2.0], [1.5, sd * 19.6, 2.0], [-16.0, sd * 19.6, 1.8], 3.2, 1.8, armorCol, { tex: 'deck', uvScale: 1.1 });
      // 外側重裝短艙
      addLoft(b, [
        hullRingX(-17.8, 1.8, 1.0, 5.6, 0.72, 0.76, sd * 19.8),
        hullRingX(-2.5, 1.9, 1.2, 5.4, 0.72, 0.76, sd * 19.8),
        hullRingX(3.8, 1.0, 2.0, 4.2, 0.65, 0.7, sd * 19.4),
      ], darkTrim, { tex: 'frame' });
      // 翼面飛彈發射陣列凹槽
      if (detail !== 'low') {
        addBox(b, -8.5, -1.5, sd * 13.0, sd * 16.5, 4.9, 5.6, darkTrim, { tex: 'frame', depthBias: 0.25 });
        addBox(b, -7.8, -2.2, sd * 13.5, sd * 16.0, 5.4, 5.75, '#ffbe3b', { emissive: true, stroke: '', depthBias: 0.35 });
      }
    }
    // 上層中央裝甲指揮甲板
    addBevelBox(b, -13.5, 6.2, -5.8, 5.8, 7.2, deckZ, hiTrim, 1.1, { tex: 'hull', uvScale: 1.1 });
  } else {
    // ── 方舟級：宇宙戰艦大和號（Yamato）流線尖艏主力艦 ──
    deckZ = 9.0;
    hullHalfY = 6.5;
    rearX = -17.5;
    wingRootY = 17.8;

    // 5 段多截面放樣流線戰艦艦身（徹底擺脫長方形積木！）
    addLoft(b, [
      hullRingX(-17.5, 5.4, 1.0, 5.8, 0.74, 0.66),
      hullRingX(-9.0, 6.8, 0.2, 6.4, 0.76, 0.70),
      hullRingX(2.0, 6.5, 0.0, 6.4, 0.76, 0.68),
      hullRingX(12.5, 4.6, 0.6, 6.2, 0.72, 0.62),
      hullRingX(21.0, 2.3, 1.8, 5.9, 0.66, 0.56),
      hullRingX(25.2, 0.9, 3.0, 5.5, 0.60, 0.50),
    ], hull, {
      tex: 'hull',
      uvScale: 1.05,
      sideColors: [shadeHex(hull, -10), hull, hull, shadeHex(hull, 6), shadeHex(hull, 14)],
    });

    // 紅/暗藍戰艦下龍骨裝甲帶（大和號經典上下雙色！）
    addLoft(b, [
      hullRingX(-16.0, 4.4, -0.3, 1.6, 0.95, 0.62),
      hullRingX(-2.0, 5.6, -0.5, 1.8, 0.96, 0.64),
      hullRingX(13.5, 3.6, 0.2, 2.2, 0.94, 0.60),
      hullRingX(22.5, 1.2, 1.6, 3.1, 0.85, 0.55),
    ], shadeHex(armorCol, -28), { tex: 'frame' });

    // 波動砲凹槽砲口（Wave-Motion Gun！）
    addCylinderX(b, 23.0, 25.8, 0, 3.8, 1.35, 1.75, 8, darkTrim, { tex: 'frame', capEnd: false, depthBias: 0.35 });
    addCylinderX(b, 23.4, 24.4, 0, 3.8, 1.15, 1.15, 8, wCol, { emissive: true, stroke: '', depthBias: 0.58 });

    // 上層長飛行甲板 + 艦首斜甲
    addLoft(b, [
      hullRingX(-12.5, 4.6, 5.8, deckZ, 0.78, 0.92),
      hullRingX(5.2, 4.2, 5.8, deckZ, 0.78, 0.92),
      hullRingX(13.5, 2.8, 5.8, 7.6, 0.70, 0.90),
    ], hiTrim, { tex: 'deck', uvScale: 1.2 });

    // 雙側後掠安定翼（大和號宇宙航行主翼）+ 翼下副推進莢艙
    for (const sd of [-1, 1]) {
      addWing(b, [3.0, sd * 6.0, 2.6], [-11.5, sd * 6.0, 2.4], [-3.8, sd * 17.8, 1.4], [-13.0, sd * 16.5, 1.2], 2.2, 1.0, armorCol, { tex: 'deck' });
      // 翼下副油箱/穩定莢艙
      addCylinderX(b, -12.0, 0.8, sd * 12.6, 1.2, 0.95, 0.55, 6, darkTrim, { tex: 'frame' });
      // 垂直安定尾鰭
      addWing(b, [-8.0, 0, deckZ - 0.5], [-16.8, 0, 5.2], [-12.5, 0, deckZ + 6.4], [-17.6, 0, 10.6], 0.65, 0.35, shadeHex(hull, 12), { tex: 'hull' });
    }
    // 尾部副水平翼
    for (const sd of [-1, 1]) {
      addWing(b, [-12.8, sd * 5.0, 2.8], [-17.5, sd * 4.8, 2.6], [-15.2, sd * 11.2, 2.0], [-18.4, sd * 10.4, 1.8], 1.2, 0.55, armorCol, { tex: 'deck' });
    }
  }

  if (hullStyle === 'carrier') {
    // 蒼穹級：不對稱斜角飛行甲板 + 藍光彈射跑道
    addBevelBox(b, -15.5, 19.5, 2.2, 14.5, deckZ - 2.6, deckZ - 1.4, hiTrim, 0.5, { tex: 'deck', uvScale: 1.2 });
    addBox(b, -13.5, 18.0, 8.2, 8.7, deckZ - 1.38, deckZ - 1.2, '#7df9ff', { emissive: true, stroke: '', depthBias: 0.5 });
    for (let k = 0; k < 6; k++) {
      const on = Math.sin(t * 5 - k * 0.9) > -0.2;
      addBox(b, -12 + k * 5, -11 + k * 5, 5.8, 6.4, deckZ - 1.38, deckZ - 1.2, on ? '#ffd166' : '#2b3954', { emissive: on, stroke: '', depthBias: 0.5 });
    }
    addBevelBox(b, -4.0, 4.0, 11.0, 14.2, deckZ - 1.4, deckZ + 2.2, shadeHex(hull, 14), 0.4, { tex: 'hull' });
  } else if (hullStyle === 'dreadnought') {
    // 神罰級：三叉戟重裝衝角 + 階梯重甲
    for (const sd of [-1, 0, 1]) {
      addSegment3D(b, [20, sd * 3.4, 3.0], [29.5, sd * (sd === 0 ? 0 : 2.2), 3.6], 1.0, 0.16, shadeHex(hull, 30), { tex: 'hull' });
    }
    addBevelBox(b, -8, 14, -7.8, 7.8, deckZ - 1.2, deckZ - 0.2, shadeHex(hull, -8), 0.8, { tex: 'deck', uvScale: 1.1 });
    addBevelBox(b, -5, 11, -5.6, 5.6, deckZ - 0.2, deckZ + 0.7, shadeHex(hull, 10), 0.7, { tex: 'cyber', uvScale: 1.1 });
  }

  // ── 核心反應堆背鰭光條（依 core 變色）──
  addBevelBox(b, -2.2, 4.6, -1.25, 1.25, deckZ - 0.1, deckZ + 0.95, coreCol, 0.3, { emissive: true, stroke: '', depthBias: 0.42 });

  // ── 裝甲模組（換裝即刻改外型）──
  if (armorStyle === 'plate') {
    for (const sd of [-1, 1]) {
      addBevelBox(b, -10.5, 6.8, sd * hullHalfY, sd * (hullHalfY + 1.4), 1.8, 5.4, armorCol, 0.5, { tex: 'hull' });
    }
  } else if (armorStyle === 'reactive') {
    for (const bx of [-10, -2.5, 5]) {
      for (const sd of [-1, 1]) {
        addBevelBox(b, bx - 2.6, bx + 2.2, sd * hullHalfY, sd * (hullHalfY + 2.1), 1.6, 6.2, armorCol, 0.45, { tex: 'hull' });
      }
    }
    addBevelBox(b, -10.5, 2.2, -6.0, -4.7, deckZ - 1.0, deckZ + 2.0, armorCol, 0.4, { tex: 'hull' });
    addBevelBox(b, -10.5, 2.2, 4.7, 6.0, deckZ - 1.0, deckZ + 2.0, armorCol, 0.4, { tex: 'hull' });
  } else if (armorStyle === 'nano') {
    for (const sd of [-1, 1]) {
      addBevelBox(b, -11.5, 8.8, sd * hullHalfY, sd * (hullHalfY + 1.6), 2.2, 5.8, armorCol, 0.5, { tex: 'cyber' });
      addBox(b, -9.8, 7.8, sd * (hullHalfY + 1.65), sd * (hullHalfY + 2.1), 3.6, 4.6, '#f0d6ff', { emissive: true, stroke: '', depthBias: 0.45 });
    }
  }

  // ── 艦橋塔樓（大和號式多層寶塔艦橋 / 狙擊 / 神盾 / 量子）──
  if (brStyle === 'sniper') {
    addBevelBox(b, -10.2, -1.5, -2.9, 2.9, deckZ, deckZ + 3.2, hiTrim, 0.6, { tex: 'hull' });
    addBevelBox(b, -8.5, -2.8, -2.1, 2.1, deckZ + 3.2, deckZ + 5.2, shadeHex(hull, 20), 0.5, { tex: 'hull' });
    addBox(b, -2.5, -1.7, -2.1, 2.1, deckZ + 1.8, deckZ + 2.9, brCol, { emissive: true, stroke: '', depthBias: 0.45 });
    addBeam(b, -6.2, -7.8, -6.2, 7.8, 1.8, deckZ + 5.2, deckZ + 6.3, darkTrim, { tex: 'frame' });
    addBox(b, -6.6, -5.8, -7.5, 7.5, deckZ + 5.5, deckZ + 6.1, brCol, { emissive: true, stroke: '', depthBias: 0.52 });
  } else if (brStyle === 'aegis') {
    // 神盾八角相位陣列雷達塔
    addCylinderZ(b, -6.2, 0, deckZ, deckZ + 4.8, 3.6, 2.6, 8, hiTrim, { tex: 'cyber' });
    addCylinderZ(b, -6.2, 0, deckZ + 4.8, deckZ + 7.4, 2.5, 1.6, 8, shadeHex(hull, 18), { tex: 'hull' });
    // 四面八角相位陣列發光板
    addBox(b, -3.5, -2.9, -1.8, 1.8, deckZ + 1.6, deckZ + 3.8, brCol, { emissive: true, stroke: '', depthBias: 0.48 });
    addBox(b, -7.4, -5.0, -3.3, -2.8, deckZ + 1.6, deckZ + 3.6, brCol, { emissive: true, stroke: '', depthBias: 0.48 });
    addBox(b, -7.4, -5.0, 2.8, 3.3, deckZ + 1.6, deckZ + 3.6, brCol, { emissive: true, stroke: '', depthBias: 0.48 });
    if (detail === 'high') {
      b.lines.push({ a: [-6.2, 0, deckZ + 7.4], b: [-6.2, 0, deckZ + 12.2], color: '#9eeeff', width: 1.4 });
      b.dots.push({ p: [-6.2, 0, deckZ + 12.4], r: 2.0, color: brCol });
    }
  } else if (brStyle === 'quantum') {
    addBevelBox(b, -10.8, -2.4, -3.5, 3.5, deckZ, deckZ + 4.4, hiTrim, 0.7, { tex: 'hull' });
    addBevelBox(b, -9.0, -3.8, -2.4, 2.4, deckZ + 4.4, deckZ + 6.2, shadeHex(hull, 22), 0.5, { tex: 'hull' });
    addBox(b, -3.0, -2.3, -2.6, 2.6, deckZ + 2.2, deckZ + 3.5, brCol, { emissive: true, stroke: '', depthBias: 0.45 });
    // 雙尖塔
    addCylinderZ(b, -7.2, -2.4, deckZ + 6.2, deckZ + 10.6, 0.9, 0.35, 6, shadeHex(brCol, -20), { tex: 'hull' });
    addCylinderZ(b, -7.2, 2.4, deckZ + 6.2, deckZ + 10.6, 0.9, 0.35, 6, shadeHex(brCol, -20), { tex: 'hull' });
    const qz = deckZ + 10.2 + Math.sin(t * 4) * 0.7;
    addCylinderZ(b, -7.2, 0, qz, qz + 1.8, 1.5, 1.5, 6, brCol, { emissive: true, stroke: '', depthBias: 0.6 });
  } else {
    // 經典大和號 3 層階梯寶塔艦橋
    addBevelBox(b, -10.5, -1.8, -3.2, 3.2, deckZ, deckZ + 2.8, hiTrim, 0.7, { tex: 'hull' });
    addBevelBox(b, -9.2, -3.0, -2.3, 2.3, deckZ + 2.8, deckZ + 5.2, shadeHex(hull, 22), 0.55, { tex: 'hull' });
    addBevelBox(b, -8.0, -4.4, -1.5, 1.5, deckZ + 5.2, deckZ + 7.2, shadeHex(hull, 30), 0.45, { tex: 'hull' });
    // 雙層艦橋觀測窗光帶
    addBox(b, -2.0, -1.3, -2.3, 2.3, deckZ + 1.3, deckZ + 2.2, '#00f2ff', { emissive: true, stroke: '', depthBias: 0.45 });
    addBox(b, -3.2, -2.5, -1.6, 1.6, deckZ + 3.8, deckZ + 4.6, '#7df9ff', { emissive: true, stroke: '', depthBias: 0.45 });
    addBox(b, -10.7, -10.1, -1.8, 1.8, deckZ + 1.4, deckZ + 2.3, '#8ceeff', { emissive: true, stroke: '', depthBias: 0.45 });
    if (detail === 'high') {
      // 主桅桿 + 旋轉十字雷達
      b.lines.push({ a: [-6.4, 0, deckZ + 7.2], b: [-6.4, 0, deckZ + 12.8], color: '#c4dcff', width: 1.3 });
      b.lines.push({ a: [-6.4, -2.2, deckZ + 9.2], b: [-6.4, 2.2, deckZ + 9.2], color: '#a8c7f5', width: 1.0 });
      const ra = t * 2.2;
      addBeam(b, -6.4 - Math.cos(ra) * 3.0, Math.sin(ra) * 3.0, -6.4 + Math.cos(ra) * 3.0, -Math.sin(ra) * 3.0, 0.7, deckZ + 11.4, deckZ + 11.9, '#b9d4ff', { emissive: true, stroke: '', depthBias: 0.35 });
      if (Math.sin(t * 6) > 0) b.dots.push({ p: [-6.4, 0, deckZ + 13.0], r: 1.9, color: '#00f2ff' });
    }
  }

  // ── 主武器砲塔群（大和號前二後一超射砲塔 / 磁軌 / 離子 / 星穹脊砲）──
  const aim = Math.sin(t * 1.15) * 0.48;
  const gunBaseZ = titanLike ? 7.4 : 6.4;
  if (wStyle === 'rocket_pod') {
    for (const sd of [-1, 1]) {
      addRocketPod(b, -1.5, 9.5, sd * 4.6, gunBaseZ + 1.6, 3.4, 3.2, hiTrim, darkTrim, 3, 2);
    }
    addTurret(b, -11.5, 0, deckZ - 0.1, 1.8, aim, hiTrim, darkTrim, wCol, 2, detail);
  } else if (wStyle === 'gatling') {
    addGatling(b, 2.0, -4.4, gunBaseZ + 1.4, 11, 1.25, hiTrim, darkTrim, t, wCol);
    addGatling(b, 2.0, 4.4, gunBaseZ + 1.4, 11, 1.25, hiTrim, darkTrim, t + 0.3, wCol);
    addTurret(b, -11.5, 0, deckZ - 0.1, 1.8, aim, hiTrim, darkTrim, wCol, 2, detail);
  } else if (wStyle === 'rail') {
    // 超長雙導軌磁軌砲
    for (const sd of [-1, 1]) {
      addBevelBox(b, -2, 23.0, sd * 3.4, sd * 5.2, gunBaseZ, gunBaseZ + 1.9, darkTrim, 0.35, { tex: 'frame' });
      addBox(b, 5.5, 24.4, sd * 4.0, sd * 4.6, gunBaseZ + 0.65, gunBaseZ + 1.55, wCol, { emissive: true, stroke: '', depthBias: 0.55 });
    }
    addTurret(b, -11.5, 0, deckZ - 0.1, 2.0, aim, hiTrim, darkTrim, wCol, 2, detail);
  } else if (wStyle === 'plasma') {
    // 重型雙聯裝離子巨砲砲塔
    addTurret(b, 4.0, -4.4, gunBaseZ, 2.2, aim, darkTrim, shadeHex(wCol, -25), wCol, 2, detail);
    addTurret(b, 4.0, 4.4, gunBaseZ, 2.2, -aim, darkTrim, shadeHex(wCol, -25), wCol, 2, detail);
    addTurret(b, 11.5, 0, gunBaseZ + 0.2, 2.1, aim * 0.6, hiTrim, darkTrim, wCol, 3, detail);
  } else if (wStyle === 'omega') {
    // 星穹毀滅超級脊背光束砲
    addBevelBox(b, -2.5, 19.5, -2.4, 2.4, deckZ - 0.2, deckZ + 3.0, darkTrim, 0.6, { tex: 'frame' });
    addCylinderX(b, 0, 22.8, 0, deckZ + 1.6, 1.15, 0.85, 8, wCol, { emissive: true, stroke: '', depthBias: 0.6 });
    addTurret(b, 4.5, -4.2, gunBaseZ, 1.75, aim, hiTrim, darkTrim, wCol, 2, detail);
    addTurret(b, 4.5, 4.2, gunBaseZ, 1.75, -aim, hiTrim, darkTrim, wCol, 2, detail);
  } else {
    // 大和號經典「前二超射＋後一」主砲塔配置！
    if (titanLike) {
      addTurret(b, 2.2, -4.8, deckZ - 0.1, 2.3, aim, hiTrim, darkTrim, wCol, 3, detail);
      addTurret(b, 2.2, 4.8, deckZ - 0.1, 2.3, -aim, hiTrim, darkTrim, wCol, 3, detail);
    } else {
      addTurret(b, 12.2, 0, gunBaseZ + 0.4, 2.0, aim * 0.7, hiTrim, darkTrim, wCol, 3, detail);
      addTurret(b, 5.2, 0, deckZ - 0.2, 2.2, aim, hiTrim, darkTrim, wCol, 3, detail);
      if (detail !== 'low') {
        addTurret(b, -12.0, 0, 6.2, 1.7, Math.PI + aim * 0.3, shadeHex(hull, 6), darkTrim, wCol, 2, detail);
      }
    }
  }

  // ── 副武器莢艙（飛彈巢 / 防空砲 / 魚雷）──
  if (swStyle === 'missile') {
    for (const sd of [-1, 1]) {
      addBevelBox(b, -9.0, -2.5, sd * 8.0, sd * 11.4, 3.8, 6.8, swCol, 0.45, { tex: 'deck' });
    }
  } else if (swStyle === 'flak') {
    for (const sd of [-1, 1]) {
      addTurret(b, -3.5, sd * 8.2, 5.0, 1.25, -aim * sd, swCol, darkTrim, '#a8f0ff', 2, detail);
    }
  } else if (swStyle === 'sub_laser') {
    for (const sd of [-1, 1]) {
      addBevelBox(b, -8.0, -1.0, sd * 8.2, sd * 10.2, 3.0, 4.4, darkTrim, 0.3, { tex: 'frame' });
      addCylinderX(b, -1.0, 3.2, sd * 9.2, 3.7, 0.5, 0.36, 6, swCol, { emissive: true, stroke: '', depthBias: 0.5 });
    }
  } else if (swStyle === 'torp') {
    for (const sd of [-1, 1]) {
      addCylinderX(b, -6.5, 5.0, sd * 10.2, 4.4, 1.15, 0.95, 6, darkTrim, { tex: 'frame' });
      addBox(b, 4.5, 6.2, sd * 9.5, sd * 10.9, 3.9, 4.9, swCol, { emissive: true, stroke: '', depthBias: 0.45 });
    }
  }

  // ── 集束圓形喇叭噴口陣列 ──
  const nozzles: Array<{ y: number; z: number; r: number; l: number }> = engStyle === 'pulse'
    ? [
        { y: -4.6, z: 3.4, r: 1.45, l: 9.0 },
        { y: -1.6, z: 3.6, r: 1.65, l: 10.5 },
        { y: 1.6, z: 3.6, r: 1.65, l: 10.5 },
        { y: 4.6, z: 3.4, r: 1.45, l: 9.0 },
      ]
    : [
        { y: 0, z: 3.5, r: 2.35, l: 12.2 },
        { y: -4.2, z: 3.3, r: 1.45, l: 8.8 },
        { y: 4.2, z: 3.3, r: 1.45, l: 8.8 },
      ];
  for (const nz of nozzles) {
    addEngineModule(b, engStyle, rearX, nz.y, nz.z, nz.r, nz.l, engCol, darkTrim, t, segs, flicker);
  }
  if (engStyle === 'warp') {
    for (const sd of [-1, 1]) {
      addCylinderX(b, -18.5, -14.8, sd * wingRootY, 3.0, 2.2, 1.8, segs, engCol, { emissive: true, stroke: '', depthBias: 0.55 });
      addHaloRings(b, -18.8, sd * wingRootY, 3.0, 2.2, engCol, t + 0.4, 3, 7, segs + 2);
    }
  }

  // ── 舷窗、機庫光縫、翼緣航行燈 ──
  if (detail !== 'low') {
    addLightRow(b, -9.5, 4.5, hullHalfY, 3.4, 6, brCol, t, 1);
    addLightRow(b, -9.5, 4.5, -hullHalfY, 3.4, 6, brCol, t, -1);
    for (const sd of [-1, 1]) {
      addBox(b, -3.5, 3.2, sd * (hullHalfY + 0.05), sd * (hullHalfY + 0.4), 0.9, 2.2, '#0a1224', { stroke: '', tex: false });
      addBox(b, -3.0, -2.2, sd * (hullHalfY + 0.35), sd * (hullHalfY + 0.58), 1.1, 1.9, '#ffb347', { emissive: true, stroke: '', depthBias: 0.32 });
      if (detail === 'high') {
        addBeam(b, -2.0, sd * (wingRootY * 0.85), -11.5, sd * (wingRootY * 0.85), 0.55, 2.6, 3.0, engCol, { emissive: true, stroke: '', depthBias: 0.38 });
      }
    }
    if (detail === 'high') {
      const navY = titanLike ? 19.8 : 17.5;
      b.dots.push({ p: [-4.5, -navY, 3.4], r: 1.5, color: '#ff3b5c' });
      b.dots.push({ p: [-4.5, navY, 3.4], r: 1.5, color: '#38f28d' });
    }
  }
}

/* ───────────────────── 我方 3D 護衛艦（箭頭護衛 / VF 戰機 / 大天使號） ───────────────────── */
function buildEscortModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#7ee787';
  const hullStyle = unit.hullStyle || 'frigate';
  const armorCol = unit.armorColor || shadeHex(hull, -28);
  const armorStyle = unit.armorStyle || null;
  const darkTrim = shadeHex(hull, -56);
  const hiTrim = shadeHex(hull, 24);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'beam';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const engCol = unit.engineColor || '#38b6ff';
  const engStyle = unit.engineStyle || 'ion';
  const brCol = unit.bridgeColor || '#90e0ef';
  const brStyle = unit.bridgeStyle || 'std';
  const coreCol = unit.coreColor || '#ffd166';
  const flicker = 0.82 + 0.30 * Math.sin(t * 24);
  const segs = detail === 'high' ? 8 : 6;
  const flameCol = engStyle === 'warp' ? 'rgba(182, 118, 255, 0.84)' : 'rgba(0, 228, 255, 0.82)';

  const bowLen = hullStyle === 'striker' ? 19.5 : 16.5;

  // 多截面流線艦身放樣
  addLoft(b, [
    hullRingX(-12.2, 4.0, 0.8, 4.6, 0.72, 0.72),
    hullRingX(-2.5, 4.8, 0.3, 5.0, 0.74, 0.70),
    hullRingX(7.5, 3.6, 0.8, 4.4, 0.72, 0.68),
    hullRingX(bowLen, 0.9, 1.8, 3.2, 0.60, 0.56),
  ], hull, { tex: 'hull', uvScale: 1.05 });

  if (hullStyle === 'seraph') {
    // ── 熾天使重巡：高達大天使號前掠雙翼 + 雙鉗艦艏 + 高聳背鰭 ──
    for (const sd of [-1, 1]) {
      // 前掠雙翼
      addWing(b, [2.0, sd * 4.2, 1.6], [-8.2, sd * 4.2, 1.4], [10.8, sd * 14.5, 2.2], [2.4, sd * 14.0, 2.0], 2.0, 0.9, armorCol, { tex: 'deck' });
      // 雙鉗形重裝前護甲
      addLoft(b, [
        hullRingX(4.5, 1.5, 0.6, 4.2, 0.78, 0.78, sd * 4.6),
        hullRingX(15.5, 1.0, 1.2, 3.5, 0.72, 0.72, sd * 4.2),
      ], shadeHex(hull, 14), { tex: 'hull' });
    }
    // 高聳背鰭
    addWing(b, [1.5, 0, 4.6], [-9.5, 0, 4.4], [-3.8, 0, 11.2], [-10.8, 0, 10.6], 0.85, 0.35, hiTrim, { tex: 'hull' });
  } else if (hullStyle === 'striker') {
    // ── 獵隼突擊艦：超時空要塞 VF 戰機三角掠翼 + 前鴨翼 + 雙垂尾 ──
    for (const sd of [-1, 1]) {
      // 大三角後掠翼
      addWing(b, [6.5, sd * 4.0, 1.4], [-11.5, sd * 4.0, 1.2], [-7.8, sd * 14.8, 1.5], [-13.2, sd * 14.2, 1.3], 1.8, 0.65, armorCol, { tex: 'deck' });
      // 前鴨翼
      addWing(b, [14.2, sd * 2.0, 2.2], [9.5, sd * 2.8, 2.1], [10.2, sd * 6.8, 2.2], [8.5, sd * 6.5, 2.2], 0.6, 0.3, hiTrim, { tex: 'hull' });
      // 雙斜立垂直尾翼
      addWing(b, [-5.5, sd * 3.8, 4.2], [-12.2, sd * 3.8, 4.0], [-9.0, sd * 6.2, 8.6], [-13.2, sd * 6.0, 8.2], 0.55, 0.25, hiTrim, { tex: 'hull' });
    }
  } else if (hullStyle === 'gunboat') {
    // ── 鐵鎚級重砲艇：寬肩雙砲座 + 粗獷裝甲舷側 ──
    for (const sd of [-1, 1]) {
      addBevelBox(b, -9.5, 8.5, sd * 4.0, sd * 7.6, 0.9, 4.6, shadeHex(hull, -6), 0.7, { tex: 'deck' });
      addWing(b, [1.0, sd * 7.4, 2.0], [-9.0, sd * 7.4, 1.8], [-3.0, sd * 12.4, 1.8], [-10.0, sd * 11.6, 1.6], 1.6, 0.8, armorCol, { tex: 'cyber' });
      addTurret(b, 3.0, sd * 6.0, 4.6, 1.4, Math.sin(t * 1.3) * 0.5, hiTrim, darkTrim, wCol, 2, detail);
    }
  } else if (hullStyle === 'stealth') {
    // ── 幻影級匿蹤艦：菱形折角扁平飛翼（無垂尾） ──
    for (const sd of [-1, 1]) {
      addWing(b, [13.0, sd * 1.2, 1.0], [-11.0, sd * 3.6, 0.8], [-2.0, sd * 15.6, 0.9], [-12.0, sd * 9.5, 0.8], 1.0, 0.4, shadeHex(hull, -14), { tex: 'cyber' });
      addBox(b, -6.5, 0.5, sd * 7.5, sd * 7.9, 1.4, 1.7, '#7bdff2', { emissive: true, stroke: '', depthBias: 0.4 });
    }
  } else {
    // ── 標準護衛艦：斜角箭頭副翼 + 翼端短艙 ──
    for (const sd of [-1, 1]) {
      addWing(b, [3.0, sd * 4.2, 1.6], [-9.2, sd * 4.2, 1.4], [-2.2, sd * 11.8, 1.5], [-10.5, sd * 11.0, 1.3], 1.8, 0.75, armorCol, { tex: 'deck' });
      addCylinderX(b, -11.0, 1.2, sd * 11.8, 2.2, 1.05, 0.65, 6, darkTrim, { tex: 'frame' });
    }
  }

  // 外掛裝甲
  if (armorStyle === 'plate' || armorStyle === 'reactive' || armorStyle === 'nano') {
    const thick = armorStyle === 'reactive' ? 1.55 : 1.0;
    for (const sd of [-1, 1]) {
      addBevelBox(b, -7.2, 4.4, sd * 4.4, sd * (4.4 + thick), 1.2, 4.8, armorCol, 0.4, { tex: armorStyle === 'nano' ? 'cyber' : 'hull' });
      if (armorStyle === 'nano') {
        addBox(b, -6.0, 3.8, sd * 5.25, sd * 5.68, 2.6, 3.6, '#f0d6ff', { emissive: true, stroke: '', depthBias: 0.42 });
      }
    }
  }

  // 流線駕駛艙 / 艦橋
  addBevelBox(b, -4.0, 4.2, -2.4, 2.4, 4.6, 7.6, hiTrim, 0.8, { tex: brStyle === 'aegis' ? 'cyber' : 'hull' });
  addBox(b, 2.6, 4.3, -1.75, 1.75, 5.4, 6.7, brCol, { emissive: true, stroke: '', depthBias: 0.42 });
  if (brStyle === 'sniper') {
    addBeam(b, -2.0, -5.0, -2.0, 5.0, 1.4, 7.5, 8.4, brCol, { emissive: true, stroke: '', depthBias: 0.48 });
  } else if (brStyle === 'aegis') {
    addCylinderZ(b, -0.6, 0, 7.4, 9.6, 1.9, 1.35, 8, hiTrim, { tex: 'cyber' });
    addBox(b, 0.9, 1.4, -1.1, 1.1, 7.8, 9.0, brCol, { emissive: true, stroke: '', depthBias: 0.5 });
  } else if (brStyle === 'quantum') {
    addCylinderZ(b, -0.8, 0, 8.4 + Math.sin(t * 4) * 0.5, 9.8 + Math.sin(t * 4) * 0.5, 1.25, 1.25, 6, brCol, { emissive: true, stroke: '', depthBias: 0.52 });
  }

  // 反應堆背光條
  addBevelBox(b, -8.8, -4.5, -1.05, 1.05, 4.5, 5.3, coreCol, 0.25, { emissive: true, stroke: '', depthBias: 0.35 });

  // 主武器（雙側圓砲管 / 脊砲）
  const gunLen = wStyle === 'rail' ? 17.0 : (wStyle === 'plasma' ? 13.5 : 11.8);
  if (wStyle === 'rocket_pod') {
    for (const sd of [-1, 1]) {
      addRocketPod(b, -3.0, 9.0, sd * (hullStyle === 'seraph' ? 9.2 : 7.4), 2.8, 2.6, 2.4, hiTrim, darkTrim, 2, 2);
    }
  } else if (wStyle === 'gatling') {
    for (const sd of [-1, 1]) {
      addGatling(b, 0.0, sd * 7.6, 2.8, 9, 0.85, hiTrim, darkTrim, t + sd, wCol);
    }
  } else if (wStyle === 'omega') {
    addCylinderX(b, -1.5, 14.5, 0, 8.5, 1.05, 0.72, 6, wCol, { emissive: true, stroke: '', depthBias: 0.52 });
  } else {
    const gy = hullStyle === 'seraph' ? 10.6 : 8.4;
    for (const sd of [-1, 1]) {
      addCylinderX(b, 0.5, gunLen, sd * gy, 2.6, 0.72, 0.48, 6, wCol, { tex: wStyle === 'plasma' ? false : 'frame', emissive: wStyle === 'plasma', depthBias: 0.25 });
    }
  }

  // 旋轉副砲塔
  if (detail !== 'low') {
    addTurret(b, -2.6, 0, 7.4, 1.25, Math.sin(t * 1.7) * 0.65, shadeHex(hull, -4), darkTrim, wCol, 2, detail);
  }

  // 副武器莢艙
  if (swStyle && detail !== 'low') {
    for (const sd of [-1, 1]) {
      addBevelBox(b, -6.8, -1.8, sd * 4.5, sd * 6.8, 3.6, 5.7, swCol, 0.4, { tex: 'deck' });
    }
  }

  // 圓形雙/三矢量噴口 + 尾焰
  const engYs = engStyle === 'pulse' ? [-3.4, 0, 3.4] : [-2.6, 2.6];
  for (const ny of engYs) {
    addEngineModule(b, engStyle, -12.0, ny, 2.6, 1.25, 8.0, engCol, darkTrim, t, segs, flicker);
  }

  if (detail !== 'low') {
    addLightRow(b, -7.2, 2.8, 4.4, 2.7, 4, brCol, t, 1);
    addLightRow(b, -7.2, 2.8, -4.4, 2.7, 4, brCol, t, -1);
    if (detail === 'high') {
      b.dots.push({ p: [-3.2, -11.5, 2.5], r: 1.2, color: '#ff3b5c' });
      b.dots.push({ p: [-3.2, 11.5, 2.5], r: 1.2, color: '#38f28d' });
    }
  }
}

/* ───────────────────── 我方 3D 人形裝甲機械人（高達 Gundam × VF 機甲比例） ───────────────────── */
function buildBotModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const hull = unit.hullColor || '#ffbe3b';
  const hullStyle = unit.hullStyle || 'drone';
  const armorCol = unit.armorColor || shadeHex(hull, -24);
  const armorStyle = unit.armorStyle || null;
  const darkFrame = shadeHex(hull, -58);
  const hiArmor = shadeHex(hull, 24);
  const wCol = unit.weaponColor || '#00e5ff';
  const wStyle = unit.weaponStyle || 'mg';
  const swCol = unit.subWeaponColor || '#ffbe3b';
  const swStyle = unit.subWeaponStyle || null;
  const coreCol = unit.coreColor || '#ffd166';
  const gadCol = unit.gadgetColor || '#38f28d';
  const gadStyle = unit.gadgetStyle || null;
  const isHeavy = hullStyle === 'mech';
  const isBlade = hullStyle === 'blade' || hullStyle === 'valkyrie';
  const isSniper = hullStyle === 'sniper_mech';
  const isValk = hullStyle === 'valkyrie';
  const botEng = unit.engineStyle && unit.engineStyle !== 'ion' ? unit.engineStyle : (gadStyle === 'jet' ? 'wing_jet' : 'thruster');
  const flicker = 0.78 + 0.32 * Math.sin(t * 28);
  const stride = Math.sin(t * 3.5) * 0.6;

  // ── 動態分腿關節（加長加寬形成俐落高達站姿）──
  const legW = isHeavy ? 1.48 : 1.05;
  const hipY = isHeavy ? 3.2 : 2.75;
  const legs: Array<{ sd: number; fx: number; kx: number; hx: number }> = [
    { sd: -1, fx: -2.4 - stride * 0.4, kx: 0.4, hx: -0.6 },
    { sd: 1, fx: 2.8 + stride * 0.4, kx: 3.1, hx: 0.4 },
  ];
  for (const lg of legs) {
    const sy = lg.sd * hipY;
    // 大腿（斜角圓柱）
    addSegment3D(b, [lg.hx, sy, 6.8], [lg.kx, sy * 1.15, 3.6], legW * 0.88, legW * 0.72, darkFrame, { tex: 'frame' });
    // 小腿裝甲（上粗下細經典高達護脛）
    addSegment3D(b, [lg.kx, sy * 1.15, 3.6], [lg.fx, sy * 1.24, 0.4], legW * 0.98, legW * 0.68, shadeHex(hull, lg.sd < 0 ? -12 : 4), { tex: 'hull' });
    // 尖角膝甲
    addBevelBox(b, lg.kx - 0.7, lg.kx + 1.6, sy * 1.15 - legW * 0.68, sy * 1.15 + legW * 0.68, 3.0, 4.9, armorCol, 0.35, { tex: 'hull' });
    // 裝甲靴＋後腳跟
    addLoft(b, [
      hullRingX(lg.fx - 1.6, legW * 0.76, -0.3, 1.05, 0.75, 0.85, sy * 1.24),
      hullRingX(lg.fx + 2.7, legW * 0.60, -0.3, 0.75, 0.62, 0.82, sy * 1.24),
    ], armorCol, { tex: 'hull' });
  }

  // ── 細腰內骨架 + 高達經典前／側裙甲 ──
  const torsoY = isHeavy ? 4.4 : 3.55;
  addCylinderZ(b, 0, 0, 5.8, 8.2, 1.9, 2.35, 6, darkFrame, { tex: 'frame', rxScale: 1.05, ryScale: 1.15 });
  for (const sd of [-1, 1]) {
    addWing(b, [1.5, sd * 0.4, 6.8], [1.2, sd * 2.8, 6.6], [2.6, sd * 0.6, 4.2], [2.3, sd * 3.1, 4.2], 0.5, 0.32, hiArmor, { tex: 'hull' });
    addBevelBox(b, -1.9, 1.8, sd * 2.7, sd * 3.6, 5.0, 7.1, armorCol, 0.3, { tex: 'hull' });
  }

  // ── 多面斜角胸甲（更俐落倒三角比例）──
  addLoft(b, [
    hullRingX(-2.8, torsoY * 0.80, 7.8, 12.8, 0.84, 0.76),
    hullRingX(0.4, torsoY, 8.0, 13.2, 0.86, 0.80),
    hullRingX(3.7, torsoY * 0.74, 8.4, 12.5, 0.78, 0.70),
  ], hull, { tex: 'hull', uvScale: 1.15 });
  // 胸口發光反應堆
  addBevelBox(b, 3.1, 4.2, -1.35, 1.35, 9.4, 11.6, coreCol, 0.25, { emissive: true, stroke: '', depthBias: 0.45 });
  // 兩側散熱進氣黃/暗槽
  for (const sd of [-1, 1]) {
    addBox(b, 2.8, 3.8, sd * 1.8, sd * 3.2, 9.8, 11.1, isHeavy ? '#ffd166' : darkFrame, { tex: isHeavy ? false : 'frame', depthBias: 0.2 });
  }

  // ── 機甲頭部（斜切面甲＋發光護目鏡＋細利高達 V 型天線）──
  addCylinderZ(b, 0.2, 0, 12.8, 13.6, 1.25, 1.1, 6, darkFrame, { tex: 'frame' });
  addLoft(b, [
    hullRingX(-1.9, 1.95, 13.4, 16.4, 0.72, 0.80, 0),
    hullRingX(0.5, 2.15, 13.4, 16.7, 0.72, 0.78, 0),
    hullRingX(2.8, 1.5, 13.6, 16.0, 0.65, 0.72, 0),
  ], hiArmor, { tex: 'hull' });
  // 發光感測護目鏡
  addBox(b, 2.3, 3.1, -1.55, 1.55, 14.4, 15.3, isBlade ? '#ff3b5c' : '#00f2ff', { emissive: true, stroke: '', depthBias: 0.5 });
  // 頭頂主攝影機
  addBox(b, 0.6, 2.1, -0.5, 0.5, 16.4, 17.1, isBlade ? '#ffbe3b' : '#00f2ff', { emissive: true, stroke: '', depthBias: 0.45 });
  if (isBlade) {
    // 細利經典 V 型雙天線（3D 漸細角柱，不再粗腫）
    addSegment3D(b, [2.4, -0.15, 15.7], [1.4, -4.6, 18.4], 0.36, 0.08, '#ffd166', { emissive: true, stroke: '', depthBias: 0.52 });
    addSegment3D(b, [2.4, 0.15, 15.7], [1.4, 4.6, 18.4], 0.36, 0.08, '#ffd166', { emissive: true, stroke: '', depthBias: 0.52 });
  } else if (isHeavy) {
    addBevelBox(b, -2.7, 0.9, -3.2, 3.2, 12.8, 14.7, armorCol, 0.4, { tex: 'hull' });
  } else {
    addSegment3D(b, [-0.5, 1.3, 16.2], [-3.4, 2.4, 18.0], 0.22, 0.07, '#c4dcff', { tex: false });
  }

  // ── 斜角分層大肩甲（非方塊！）──
  const shExtra = armorStyle ? 1.2 : 0;
  const shW = isHeavy ? 3.4 : 2.6;
  for (const sd of [-1, 1]) {
    addWing(
      b,
      [2.5, sd * (torsoY - 0.2), 12.8],
      [-2.7, sd * (torsoY - 0.2), 12.8],
      [2.0, sd * (torsoY + shW + shExtra), 10.6],
      [-2.4, sd * (torsoY + shW + shExtra), 10.6],
      -2.2, -1.4, armorCol,
      { tex: armorStyle === 'nano' ? 'cyber' : 'hull', depthBias: 0.1 }
    );
    addBevelBox(b, -1.9, 1.9, sd * (torsoY + 0.4), sd * (torsoY + shW * 0.72), 12.4, 13.5, hiArmor, 0.35, { tex: armorStyle === 'nano' ? 'cyber' : 'hull' });
    if (armorStyle === 'nano') {
      addBox(b, -1.5, 1.5, sd * (torsoY + shW + 0.6), sd * (torsoY + shW + 1.0), 10.4, 11.4, '#e0aaff', { emissive: true, stroke: '', depthBias: 0.48 });
    }
  }

  // ── 左臂＋關節＋六角形半透明能量光盾（略向前伸更顯眼）──
  const lArmY = -(torsoY + 1.8);
  addSegment3D(b, [0.2, lArmY, 10.8], [2.8, lArmY - 1.3, 8.6], 0.85, 0.72, darkFrame, { tex: 'frame' });
  addSegment3D(b, [2.8, lArmY - 1.3, 8.6], [5.8, lArmY - 0.8, 9.6], 0.95, 0.82, hull, { tex: 'hull' });
  if (armorStyle === 'deflect' || isHeavy) {
    addBevelBox(b, 4.0, 6.2, lArmY - 3.6, lArmY - 1.9, 6.2, 12.8, armorCol, 0.4, { tex: 'hull' });
    addCylinderX(b, 6.2, 6.8, lArmY - 2.9, 9.6, 4.3, 4.3, 6, 'rgba(0, 229, 255, 0.58)', {
      emissive: true, stroke: '#8cf7ff', doubleSided: true, depthBias: 0.62
    });
  }

  // ── 右臂＋關節＋主武器（光束軍刀 / 聚焦雷射長槍 / 脈衝步槍）──
  const rArmY = torsoY + 1.8;
  addSegment3D(b, [0.2, rArmY, 10.8], [2.8, rArmY + 0.9, 8.8], 0.85, 0.72, darkFrame, { tex: 'frame' });
  addSegment3D(b, [2.8, rArmY + 0.9, 8.8], [5.6, rArmY + 0.4, 9.4], 0.98, 0.82, hull, { tex: 'hull' });
  if (wStyle === 'saber') {
    addCylinderX(b, 4.2, 7.0, rArmY + 0.4, 9.4, 0.52, 0.46, 6, darkFrame, { tex: 'frame' });
    addSegment3D(b, [6.6, rArmY + 0.4, 9.5], [20.4, rArmY - 1.5, 11.8], 0.72, 0.12, wCol, { emissive: true, stroke: '', depthBias: 0.68 });
  } else if (wStyle === 'bazooka') {
    addBazooka(b, rArmY - 0.6, 13.6, wCol, darkFrame);
    addBevelBox(b, 3.4, 7.0, rArmY - 0.5, rArmY + 1.1, 8.4, 10.1, darkFrame, 0.28, { tex: 'frame' });
  } else if (wStyle === 'bot_gatling') {
    addGatling(b, 4.0, rArmY + 0.3, 9.4, 9.5, 0.8, hull, darkFrame, t, wCol);
  } else if (wStyle === 'lance') {
    addBevelBox(b, 3.6, 8.4, rArmY - 0.7, rArmY + 1.2, 8.4, 10.2, darkFrame, 0.3, { tex: 'frame' });
    addSegment3D(b, [7.8, rArmY + 0.3, 9.4], [22.0, rArmY + 0.3, 9.8], 0.78, 0.14, wCol, { emissive: true, stroke: '', depthBias: 0.64 });
  } else {
    addBevelBox(b, 3.4, 10.8, rArmY - 0.5, rArmY + 1.1, 8.4, 10.1, darkFrame, 0.28, { tex: 'frame' });
    addCylinderX(b, 10.2, 14.8, rArmY + 0.3, 9.3, 0.40, 0.30, 6, wCol, { emissive: true, stroke: '', depthBias: 0.55 });
    addBox(b, 5.4, 8.4, rArmY - 0.15, rArmY + 0.65, 10.1, 10.9, '#00f2ff', { emissive: true, stroke: '', depthBias: 0.45 });
  }

  // ── 副武器（肩掛飛彈巢 / 電弧砲）──
  if (swStyle === 'pod') {
    addRocketPod(b, -2.5, 3.4, -torsoY - 1.2, 14.6, 2.8, 3.0, swCol, darkFrame, 3, 2);
  } else if (swStyle === 'grenade') {
    for (const off of [-0.55, 0.55]) {
      addCylinderX(b, 2.4, 7.2, lArmY - 1.0 + off, 8.6, 0.42, 0.36, 6, swCol, { tex: 'hull' });
      addCylinderX(b, 7.0, 7.6, lArmY - 1.0 + off, 8.6, 0.3, 0.3, 6, '#05080f', { tex: false, stroke: '' });
    }
  } else if (swStyle === 'zap') {
    addCylinderX(b, -2.0, 5.2, torsoY + 1.2, 14.2, 0.85, 0.55, 6, swCol, { emissive: true, stroke: '', depthBias: 0.5 });
  }

  // ── 背部推進器模組（按推進器零件切換造型與特效）＋外掛配件 ──
  addBevelBox(b, -5.6, -2.6, -3.2, 3.2, 8.0, 13.2, darkFrame, 0.5, { tex: 'frame' });
  const engCol2 = unit.engineColor || '#00e5ff';
  if (botEng === 'wing_jet' || (isBlade && botEng === 'thruster')) {
    for (const sd of [-1, 1]) {
      addWing(b, [-3.8, sd * 2.8, 11.2], [-5.2, sd * 2.8, 9.8], [-10.8, sd * 13.8, 14.8], [-12.6, sd * 12.6, 13.0], 1.1, 0.42, botEng === 'wing_jet' ? engCol2 : hiArmor, { tex: 'deck' });
      addWing(b, [-4.2, sd * 2.6, 9.2], [-5.4, sd * 2.6, 8.2], [-9.0, sd * 10.0, 7.8], [-10.4, sd * 8.8, 6.6], 0.8, 0.32, armorCol, { tex: 'hull' });
    }
  } else if (botEng === 'seraph_wings') {
    for (const sd of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const fa = 0.35 + k * 0.32;
        addWing(b, [-4.4, sd * 2.4, 10.6 + k * 0.7], [-5.4, sd * 2.4, 10.0 + k * 0.7], [-9.5 - k * 1.2, sd * (8.5 + k * 3.2), 13.5 + k * 1.6 + Math.sin(t * 3 + k) * 0.4], [-11.0 - k * 1.2, sd * (8.0 + k * 3.0), 12.6 + k * 1.5], 0.3, 0.12, hexA(engCol2, 0.55 - fa * 0.2), { emissive: true, stroke: '', doubleSided: true, depthBias: 0.5 });
      }
    }
  }
  if (gadStyle === 'repair') {
    addCylinderZ(b, -5.4, 0, 12.8, 16.2, 1.25, 0.85, 6, gadCol, { emissive: true, stroke: '', depthBias: 0.5 });
  } else if (gadStyle === 'harvest') {
    addBevelBox(b, -6.0, -3.6, -3.4, 3.4, 12.8, 14.8, gadCol, 0.35, { tex: 'deck' });
  } else if (gadStyle === 'ecm_wings') {
    for (const sd of [-1, 1]) {
      addWing(b, [-5.0, sd * 1.4, 13.0], [-5.8, sd * 1.4, 12.4], [-6.4, sd * 6.6, 17.2], [-7.4, sd * 6.0, 16.0], 0.25, 0.1, hexA(gadCol, 0.6), { emissive: true, stroke: '', doubleSided: true, depthBias: 0.45 });
    }
  } else if (gadStyle === 'funnels') {
    for (let k = 0; k < 4; k++) {
      const sd = k % 2 ? 1 : -1;
      const fy = sd * (5.2 + (k >> 1) * 2.2);
      const fz = 13.6 + (k >> 1) * 1.6 + Math.sin(t * 2.4 + k * 1.7) * 0.5;
      addSegment3D(b, [-6.6, fy, fz], [-1.8, fy, fz - 0.4], 0.7, 0.14, gadCol, { tex: 'hull' });
      b.dots.push({ p: [-1.7, fy, fz - 0.4], r: 1.0, color: '#b9fff3' });
    }
  }
  if (isSniper) {
    addSegment3D(b, [-1.0, rArmY + 1.0, 13.2], [14.0, rArmY + 0.6, 13.4], 0.5, 0.3, darkFrame, { tex: 'frame' });
    addBox(b, 2.6, 5.4, rArmY + 0.3, rArmY + 1.3, 13.6, 14.6, '#00f2ff', { emissive: true, stroke: '', depthBias: 0.45 });
  }
  if (isValk) {
    for (let k = 0; k < 4; k++) {
      const a = -0.9 + k * 0.6;
      addSegment3D(b, [1.0, 0, 16.3], [-1.6, Math.sin(a) * 4.6, 16.3 + Math.cos(a) * 3.4], 0.3, 0.06, '#ffd166', { emissive: true, stroke: '', depthBias: 0.5 });
    }
    addBevelBox(b, 3.4, 4.3, -2.1, 2.1, 9.2, 11.2, '#ff8fa3', 0.2, { emissive: true, stroke: '', depthBias: 0.45 });
  }

  // 背包推進噴口／反重力光環
  for (const ny of (botEng === 'antigrav_halo' || botEng === 'seraph_wings') ? [0] : [-1.8, 1.8]) {
    addEngineModule(b, botEng, -5.4, ny, 9.1, botEng === 'antigrav_halo' || botEng === 'seraph_wings' ? 2.2 : 0.96,
      botEng === 'wing_jet' ? 8.8 : (botEng === 'antigrav_halo' || botEng === 'seraph_wings' ? 7 : 5.8), engCol2, darkFrame, t, 6, flicker);
  }
}

/* ───────────────────── 敵方 3D 異星生物艦隊（有機流線甲殼 + 異星紋理） ───────────────────── */
function buildAlienModel(b: ModelBuildCtx, unit: SpriteUnitLike, t: number, detail: 'high' | 'medium' | 'low'): void {
  const body = unit.hullColor || '#a83bff';
  const dark = shadeHex(body, -58);
  const hi = shadeHex(body, 34);
  const core = unit.weaponColor || '#ff3b5c';
  const segs = detail === 'high' ? 8 : 6;

  if (unit.cls === 'capital') {
    // ── 異星母艦：弧形分節甲殼穹頂 + 魔眼主核 + 雙鐮刀巨螯 + 6 條波動觸手 ──
    addLoft(b, [
      hullRingX(-13.5, 6.2, 2.0, 9.2, 0.68, 0.72),
      hullRingX(-5.5, 10.6, 1.2, 14.5, 0.62, 0.74),
      hullRingX(4.5, 11.2, 1.4, 15.8, 0.60, 0.72),
      hullRingX(12.8, 7.6, 2.8, 12.2, 0.66, 0.68),
      hullRingX(16.2, 3.6, 4.6, 9.8, 0.72, 0.72),
    ], body, { tex: 'alien', uvScale: 1.1 });

    // 正面血紅魔眼主核
    addCylinderX(b, 12.2, 15.2, 0, 7.6, 4.4, 3.4, segs, '#240519', { tex: 'alien' });
    addCylinderX(b, 14.8, 16.4, 0, 7.6, 2.8, 1.8, segs, core, { emissive: true, stroke: '', depthBias: 0.55 });
    addBox(b, 16.1, 17.0, -1.2, 1.2, 6.7, 8.5, '#fff3b0', { emissive: true, stroke: '', depthBias: 0.68 });

    // 雙彎曲鐮刀巨螯（多段放樣）
    for (const sd of [-1, 1]) {
      addSegment3D(b, [8.5, sd * 9.8, 4.6], [17.5, sd * 9.4, 4.8], 2.2, 1.4, dark, { tex: 'alien' });
      addSegment3D(b, [17.5, sd * 9.4, 4.8], [24.2, sd * 4.8, 4.2], 1.4, 0.35, '#7a1ca8', { tex: 'alien' });
      addBox(b, 23.2, 24.9, sd * 4.8 - 0.6, sd * 4.8 + 0.6, 3.6, 4.8, core, { emissive: true, stroke: '', depthBias: 0.55 });
    }

    // 背棘水晶群
    for (let i = 0; i < 5; i++) {
      const sx = -8.5 + i * 4.4;
      const h = 15.8 + (i === 2 ? 6.5 : 4.5);
      addCylinderZ(b, sx, 0, 12.8, h, 1.5, 0.2, 5, i % 2 === 0 ? hi : core, { emissive: i % 2 === 1, tex: i % 2 === 0 ? 'alien' : false });
    }

    // 波動多段觸手
    const tentYs = detail === 'low' ? [-5.5, 0, 5.5] : [-8.2, -4.8, -1.6, 1.6, 4.8, 8.2];
    tentYs.forEach((ty, idx) => {
      const w1 = Math.sin(t * 4.2 + idx * 1.1) * 2.0;
      const w2 = Math.sin(t * 4.2 + idx * 1.1 - 1.1) * 3.4;
      const p0: Vec3 = [-12.5, ty, 5.2];
      const p1: Vec3 = [-19.5, ty + w1 * 0.6, 5.0 + w1 * 0.35];
      const p2: Vec3 = [-26.5 - (idx % 2) * 3.0, ty + w2 * 0.7, 4.6 + w2 * 0.4];
      addSegment3D(b, p0, p1, 1.35, 0.9, '#5c1475', { tex: 'alien' });
      addSegment3D(b, p1, p2, 0.9, 0.32, dark, { tex: 'alien' });
      addBox(b, p2[0] - 0.9, p2[0] + 0.9, p2[1] - 0.9, p2[1] + 0.9, p2[2] - 0.8, p2[2] + 0.8, idx % 2 === 0 ? core : '#ffb84d', { emissive: true, stroke: '', depthBias: 0.5 });
    });
  } else if (unit.cls === 'escort') {
    // ── 異星蝠翼巡洋生物（流線節甲＋骨肋膜翼＋尾刺）──
    const flap = Math.sin(t * 5.2 + (unit.size || 1) * 3) * 3.4;
    addLoft(b, [
      hullRingX(-9.5, 2.2, 2.4, 5.8, 0.62, 0.62),
      hullRingX(-1.0, 4.2, 1.8, 7.6, 0.60, 0.68),
      hullRingX(7.5, 3.0, 2.4, 6.6, 0.65, 0.65),
      hullRingX(12.2, 1.2, 3.2, 5.2, 0.62, 0.62),
    ], body, { tex: 'alien' });
    // 雙側兩段式有機振翼膜（更有蝠翼曲度）
    for (const sd of [-1, 1]) {
      const midZ = 5.4 + flap * 0.7;
      const tipZ = 4.2 + flap * 1.15;
      addWing(b, [5.0, sd * 3.4, 4.6], [-5.2, sd * 3.2, 4.2], [2.6, sd * 10.6, midZ], [-8.0, sd * 9.8, midZ - 0.6], 0.95, 0.45, '#8b1f8f', { tex: 'alien', doubleSided: true });
      addWing(b, [2.6, sd * 10.6, midZ], [-8.0, sd * 9.8, midZ - 0.6], [-3.2, sd * 17.8, tipZ], [-12.2, sd * 14.2, tipZ - 0.8], 0.45, 0.2, '#6a1b7a', { tex: 'alien', doubleSided: true });
      addSegment3D(b, [4.2, sd * 3.4, 4.8], [2.4, sd * 10.6, midZ + 0.3], 0.68, 0.42, '#d88cff', { tex: false });
      addSegment3D(b, [2.4, sd * 10.6, midZ + 0.3], [-3.2, sd * 17.8, tipZ + 0.2], 0.42, 0.16, '#ffb3e6', { tex: false });
      if (detail !== 'low') {
        addSegment3D(b, [-1.5, sd * 3.2, 4.6], [-5.5, sd * 12.2, midZ], 0.45, 0.16, core, { emissive: true, stroke: '' });
      }
    }
    // 複眼口器＋尾刺
    addBox(b, 10.6, 13.0, -1.4, 1.4, 3.8, 5.2, core, { emissive: true, stroke: '', depthBias: 0.55 });
    addSegment3D(b, [-9.0, 0, 4.2], [-16.5, 0, 4.8], 0.95, 0.16, '#ffb3c1', { emissive: true, stroke: '' });
  } else {
    // ── 異星孢子蜂群（水滴流線蟲體＋虹彩翅翼）──
    const buzz = Math.sin(t * 18) * 2.4;
    addLoft(b, [
      hullRingX(-5.2, 1.2, 2.2, 4.2, 0.65, 0.65),
      hullRingX(0.5, 2.9, 1.6, 5.6, 0.62, 0.68),
      hullRingX(5.2, 1.4, 2.2, 4.6, 0.66, 0.66),
    ], body, { tex: 'alien' });
    for (const sd of [-1, 1]) {
      addWing(b, [2.4, sd * 2.4, 4.0], [-2.2, sd * 2.2, 3.8], [0.8, sd * 8.6, 4.6 + buzz], [-4.8, sd * 7.2, 4.2 + buzz], 0.45, 0.2, 'rgba(255, 130, 195, 0.74)', { emissive: true, doubleSided: true, stroke: '' });
    }
    addBox(b, 4.5, 6.8, -1.25, 1.25, 2.7, 4.4, core, { emissive: true, stroke: '', depthBias: 0.55 });
    addSegment3D(b, [-4.8, 0, 3.2], [-8.8, 0, 3.2], 0.6, 0.12, '#ffb3c1', { emissive: true, stroke: '' });
  }
}

/* ───────────────────── Canvas 2D 仿射三角 UV 紋理貼圖器 ───────────────────── */
const patCache = new WeakMap<CanvasRenderingContext2D, Partial<Record<TextureId, CanvasPattern | null>>>();

function getPattern(ctx: CanvasRenderingContext2D, id: TextureId, img: HTMLImageElement): CanvasPattern | null {
  let map = patCache.get(ctx);
  if (!map) {
    map = {};
    patCache.set(ctx, map);
  }
  if (map[id] === undefined) {
    map[id] = ctx.createPattern(img, 'repeat');
  }
  return map[id] || null;
}

function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  pat: CanvasPattern | null,
  u0: number, v0: number,
  u1: number, v1: number,
  u2: number, v2: number,
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number
): void {
  const tw = img.naturalWidth;
  const th = img.naturalHeight;
  if (!tw || !th) return;

  const su0 = u0 * tw, sv0 = v0 * th;
  const su1 = u1 * tw, sv1 = v1 * th;
  const su2 = u2 * tw, sv2 = v2 * th;
  const denom = (su1 - su0) * (sv2 - sv0) - (su2 - su0) * (sv1 - sv0);
  if (Math.abs(denom) < 1e-4) return;

  const a = ((x1 - x0) * (sv2 - sv0) - (x2 - x0) * (sv1 - sv0)) / denom;
  const b = ((y1 - y0) * (sv2 - sv0) - (y2 - y0) * (sv1 - sv0)) / denom;
  const c = ((x2 - x0) * (su1 - su0) - (x1 - x0) * (su2 - su0)) / denom;
  const d = ((y2 - y0) * (su1 - su0) - (y1 - y0) * (su2 - su0)) / denom;
  const e = x0 - a * su0 - c * sv0;
  const f = y0 - b * su0 - d * sv0;

  // 微幅外擴 0.35px，消除兩個仿射三角形接縫嘅細線
  const cx = (x0 + x1 + x2) / 3;
  const cy = (y0 + y1 + y2) / 3;
  const ex = (x: number, y: number): [number, number] => {
    const dx = x - cx, dy = y - cy;
    const l = Math.hypot(dx, dy) || 1;
    return [x + (dx / l) * 0.35, y + (dy / l) * 0.35];
  };
  const [px0, py0] = ex(x0, y0);
  const [px1, py1] = ex(x1, y1);
  const [px2, py2] = ex(x2, y2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(px0, py0);
  ctx.lineTo(px1, py1);
  ctx.lineTo(px2, py2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  if (pat) {
    const minU = Math.min(su0, su1, su2) - 4;
    const minV = Math.min(sv0, sv1, sv2) - 4;
    const maxU = Math.max(su0, su1, su2) + 4;
    const maxV = Math.max(sv0, sv1, sv2) + 4;
    ctx.fillStyle = pat;
    ctx.fillRect(minU, minV, maxU - minU, maxV - minV);
  } else {
    ctx.drawImage(img, 0, 0, tw, th);
  }
  ctx.restore();
}

function drawTexturedFace(
  ctx: CanvasRenderingContext2D,
  texId: TextureId,
  img: HTMLImageElement,
  pts: Array<{ sx: number; sy: number }>,
  uv: Vec2[],
  alpha: number
): void {
  const n = Math.min(pts.length, uv.length);
  if (n < 3) return;
  const pat = getPattern(ctx, texId, img);
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let i = 1; i < n - 1; i++) {
    drawTexturedTriangle(
      ctx, img, pat,
      uv[0][0], uv[0][1],
      uv[i][0], uv[i][1],
      uv[i + 1][0], uv[i + 1][1],
      pts[0].sx, pts[0].sy,
      pts[i].sx, pts[i].sy,
      pts[i + 1].sx, pts[i + 1].sy
    );
  }
  ctx.restore();
}

/* ───────────────────── 統一 3D 投影與紋理渲染入口 ───────────────────── */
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
    const rx = (unit.cls === 'capital' ? 24 : (unit.cls === 'escort' ? 15 : 8.5)) * shS;
    const ry = (unit.cls === 'capital' ? 15 : (unit.cls === 'escort' ? 10 : 6.2)) * shS;
    ctx.save();
    ctx.scale(1, k);
    ctx.rotate(heading + yaw);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.40)';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 2. 組裝多邊形機械模型
  const buildCtx: ModelBuildCtx = {
    faces: [],
    lines: [],
    dots: [],
    lineCol: team === 'enemy' ? 'rgba(20, 4, 28, 0.58)' : 'rgba(6, 16, 36, 0.58)',
    defaultTex: team === 'enemy' ? 'alien' : 'hull',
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

  // 相機位置（背面剔除）與方向光向量（統一左上前高光）
  const camY = D * sinP;
  const camZ = D * cosP;
  const lx = 0.45, ly = -0.55, lz = 0.70;

  const projected: Array<{
    pts: Array<{ sx: number; sy: number }>;
    uv?: Vec2[];
    tex?: TextureId;
    texAlpha?: number;
    avgDepth: number;
    fill: string;
    stroke?: string;
    emissive?: boolean;
    nz: number;
    ndotl: number;
  }> = [];

  for (const face of buildCtx.faces) {
    if (face.pts.length < 3) continue;
    const ppts = face.pts.map(project3D);
    const pc = project3D(face.center);
    const p0 = ppts[0], p1 = ppts[1], p2 = ppts[2];

    // 計算面法線（確保朝外）
    const ux = p1.cx - p0.cx, uy = p1.cy - p0.cy, uz = p1.cz - p0.cz;
    const vx = p2.cx - p0.cx, vy = p2.cy - p0.cy, vz = p2.cz - p0.cz;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;

    let fmx = 0, fmy = 0, fmz = 0, avgDepth = 0;
    for (const p of ppts) { fmx += p.cx; fmy += p.cy; fmz += p.cz; avgDepth += p.depth; }
    fmx /= ppts.length; fmy /= ppts.length; fmz /= ppts.length; avgDepth /= ppts.length;
    if (nx * (fmx - pc.cx) + ny * (fmy - pc.cy) + nz * (fmz - pc.cz) < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    if (!face.doubleSided) {
      const viewDot = nx * (-fmx) + ny * (camY - fmy) + nz * (camZ - fmz);
      if (viewDot <= 0) continue;
    }

    if (face.depthBias) avgDepth -= face.depthBias;

    let fill = face.color;
    const ndotl = nx * lx + ny * ly + nz * lz;
    if (!face.emissive && !face.noShade && face.color.startsWith('#')) {
      fill = shadeHex(face.color, Math.round(ndotl * 46));
    }

    projected.push({
      pts: ppts,
      uv: face.uv,
      tex: face.tex,
      texAlpha: face.texAlpha,
      avgDepth,
      fill,
      stroke: face.stroke,
      emissive: face.emissive,
      nz,
      ndotl,
    });
  }

  projected.sort((a, b) => b.avgDepth - a.avgDepth);

  const tracePoly = (q: Array<{ sx: number; sy: number }>) => {
    ctx.beginPath();
    ctx.moveTo(q[0].sx, q[0].sy);
    for (let i = 1; i < q.length; i++) ctx.lineTo(q[i].sx, q[i].sy);
    ctx.closePath();
  };

  for (const pf of projected) {
    const q = pf.pts;
    // 鞋帶公式計算螢幕面積
    let area2 = 0;
    for (let i = 0; i < q.length; i++) {
      const j = (i + 1) % q.length;
      area2 += q[i].sx * q[j].sy - q[j].sx * q[i].sy;
    }
    const area = Math.abs(area2) * 0.5;

    // 底層實色方向光填色（保證紋理之間零縫隙）
    tracePoly(q);
    ctx.fillStyle = pf.fill;
    ctx.fill();

    // 機械 PNG 紋理貼圖（仿射三角 UV 映射 + 柔和高光陰影）
    if (!pf.emissive && detail !== 'low' && area > 20) {
      if (pf.tex && pf.uv && area > (detail === 'high' ? 24 : 52)) {
        const img = getTexture(pf.tex);
        if (img) {
          drawTexturedFace(ctx, pf.tex, img, q, pf.uv, pf.texAlpha ?? (detail === 'high' ? 0.88 : 0.72));
        }
      }
      // 漸層金屬光澤
      tracePoly(q);
      if (pf.ndotl > 0.14) {
        const far = q[Math.floor(q.length / 2)];
        const g = ctx.createLinearGradient(q[0].sx, q[0].sy, far.sx, far.sy);
        g.addColorStop(0, `rgba(225,242,255,${Math.min(0.24, pf.ndotl * 0.22).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(0,6,20,${Math.min(0.22, -pf.ndotl * 0.24 + 0.05).toFixed(3)})`;
        ctx.fill();
      }
    }

    if (pf.stroke) {
      tracePoly(q);
      ctx.strokeStyle = pf.stroke;
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }

    // 頂面受光亮邊
    if (!pf.emissive && detail === 'high' && pf.nz > 0.52 && area > 18) {
      ctx.beginPath();
      ctx.moveTo(q[0].sx, q[0].sy);
      ctx.lineTo(q[1].sx, q[1].sy);
      ctx.strokeStyle = 'rgba(205,232,255,0.34)';
      ctx.lineWidth = 0.72;
      ctx.stroke();
    }

    // 自發光組件加色光暈
    if (pf.emissive && detail === 'high' && area > 4) {
      ctx.save();
      tracePoly(q);
      ctx.globalCompositeOperation = 'lighter';
      ctx.shadowColor = pf.fill;
      ctx.shadowBlur = Math.min(13, 4 + Math.sqrt(area));
      ctx.globalAlpha = 0.48;
      ctx.fillStyle = pf.fill;
      ctx.fill();
      ctx.restore();
    }
  }

  // 額外細節線條（天線／桅桿）與航行燈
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

  // 3. 3D 能量護盾光罩
  if ((opts.shield || 0) > 0) {
    const centerP = project3D([0, 0, unit.cls === 'bot' ? 8 : 5]);
    const r = (unit.cls === 'capital' ? 27 : (unit.cls === 'escort' ? 18 : 12)) * scale;
    ctx.save();
    ctx.translate(centerP.sx, centerP.sy);
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.80)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * (0.62 + 0.25 * cosP), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(0, 229, 255, 0.10)';
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}
