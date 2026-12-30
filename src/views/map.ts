import { PART_BY_ID, RARITY_META, rollRandomPart } from '../data/parts';
import { addCrewCandidate, renderCrewPortraits } from '../systems/crew';
import { SFX } from '../systems/sfx';
import { shadeHex } from '../systems/sprites';
import {
  Hooks,
  State,
  addPart,
  addWalkingSteps,
  computeUnitStats,
  getTechLv
} from '../systems/state';
import { toast, updateTopHUD } from '../systems/ui';
import type { MapObject } from '../types';

/* =========================================================
 * 6. 像素風星圖探索 & H3 六角戰爭迷霧
 * ========================================================= */
interface ScreenObject {
  obj: MapObject;
  sx: number;     // 低解析畫布座標 (mapCanvas)
  sy: number;
  cssX: number;   // 顯示 CSS 像素座標（精準點擊判定 & 點擊圈預覽）
  cssY: number;
}

const PIXEL_SCALE = 3; // 1/3 低解析度像素渲染
const HEX_SIZE = 18;

const MAP_ZOOM_MIN = 0.5;
const MAP_ZOOM_MAX = 2.5;
const MAP_ZOOM_STEP = 0.25;
const MAP_ZOOM_STORAGE_KEY = 'df_map_zoom';

const POI_HIT_RADIUS_MIN = 10;
const POI_HIT_RADIUS_MAX = 60;
const POI_HIT_RADIUS_DEFAULT = 26;
const POI_HIT_STORAGE_KEY = 'df_poi_hit_radius';

const MAP_PITCH_MIN = 0;
const MAP_PITCH_MAX = 60;
const MAP_PITCH_STEP = 15;
const MAP_PITCH_DEFAULT = 45;
const MAP_PITCH_STORAGE_KEY = 'df_map_pitch';
let mapPitch = MAP_PITCH_DEFAULT;
let mapYaw = 0; // 地圖旋轉（弧度），兩指轉動
let lastPinchAngle = 0;
let mapZoom = 1.0;
let poiHitRadiusCss = POI_HIT_RADIUS_DEFAULT;
let showHitboxPreview = false;
let isPinching = false;
let lastPinchDist = 0;
let suppressClickUntil = 0;

try {
  const savedZoom = parseFloat(window.localStorage.getItem(MAP_ZOOM_STORAGE_KEY) || '');
  if (!Number.isNaN(savedZoom)) {
    mapZoom = Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, savedZoom));
  }
  const savedPitch = parseFloat(window.localStorage.getItem(MAP_PITCH_STORAGE_KEY) || '');
  if (!Number.isNaN(savedPitch)) {
    mapPitch = Math.max(MAP_PITCH_MIN, Math.min(MAP_PITCH_MAX, savedPitch));
  }
  const savedHit = parseInt(window.localStorage.getItem(POI_HIT_STORAGE_KEY) || '', 10);
  if (!Number.isNaN(savedHit)) {
    poiHitRadiusCss = Math.max(POI_HIT_RADIUS_MIN, Math.min(POI_HIT_RADIUS_MAX, savedHit));
  }
} catch (_) {
  // Ignore storage access errors
}

function clampZoom(z: number): number {
  return Math.round(Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, z)) * 100) / 100;
}

export function setMapZoom(nextZoom: number): void {
  mapZoom = clampZoom(nextZoom);
  try {
    window.localStorage.setItem(MAP_ZOOM_STORAGE_KEY, String(mapZoom));
  } catch (_) {}
  const resetBtn = document.getElementById('zoom-reset-btn');
  if (resetBtn) {
    const label = mapZoom % 1 === 0 ? mapZoom.toFixed(1) : String(mapZoom);
    resetBtn.textContent = `${label}×`;
  }
}

export function setMapPitch(next: number): void {
  mapPitch = Math.round(Math.max(MAP_PITCH_MIN, Math.min(MAP_PITCH_MAX, next)));
  try {
    window.localStorage.setItem(MAP_PITCH_STORAGE_KEY, String(mapPitch));
  } catch (_) {}
  const el = document.getElementById('tilt-readout');
  if (el) el.textContent = `${mapPitch}°`;
}

export function setMapYaw(next: number): void {
  let y = next;
  while (y > Math.PI) y -= Math.PI * 2;
  while (y <= -Math.PI) y += Math.PI * 2;
  mapYaw = y;
  const el = document.getElementById('yaw-reset-btn');
  if (el) el.textContent = `🧭${Math.round(mapYaw * 180 / Math.PI)}°`;
}

export function setPoiHitRadius(px: number): void {
  poiHitRadiusCss = Math.max(POI_HIT_RADIUS_MIN, Math.min(POI_HIT_RADIUS_MAX, Math.round(px)));
  try {
    window.localStorage.setItem(POI_HIT_STORAGE_KEY, String(poiHitRadiusCss));
  } catch (_) {}
  const valEl = document.getElementById('hitbox-radius-val');
  if (valEl) valEl.textContent = `${poiHitRadiusCss}px`;
}

let mapCanvas!: HTMLCanvasElement;
let mapCtx!: CanvasRenderingContext2D;
let screenObjectsCache: ScreenObject[] = [];
let mapW = 120;
let mapH = 180;
let mapLoopId: number | null = null;

const moveState = { up: false, down: false, left: false, right: false };
let moveIntervalId: ReturnType<typeof setInterval> | null = null;

// 前景加速度計室內計步感應 (DeviceMotionEvent)
let pedometerOn = false;
let lastStepAt = 0;
let gravBaseline = 9.8;
let motionActivePrev = false;

interface DeviceMotionEventiOS extends DeviceMotionEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

// 簡易六角網格座標系統 (模擬 H3 解析度層級，離線/跨環境皆可運作)
export function worldToHex(lat: number, lng: number): { q: number; r: number } {
  const x = (lng - 114.1772) * 14000;
  const y = (22.3027 - lat) * 14000;
  const q = (Math.sqrt(3) / 3 * x - 1 / 3 * y) / HEX_SIZE;
  const r = (2 / 3 * y) / HEX_SIZE;
  return axialRound(q, r);
}

export function hexToWorld(q: number, r: number): { lat: number; lng: number } {
  const x = HEX_SIZE * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
  const y = HEX_SIZE * (3 / 2 * r);
  return {
    lat: 22.3027 - y / 14000,
    lng: 114.1772 + x / 14000
  };
}

function hexKey(q: number, r: number): string {
  return `${q},${r}`;
}

function axialRound(q: number, r: number): { q: number; r: number } {
  const s = -q - r;
  let rq = Math.round(q), rr = Math.round(r), rs = Math.round(s);
  const qd = Math.abs(rq - q), rd = Math.abs(rr - r), sd = Math.abs(rs - s);
  if (qd > rd && qd > sd) rq = -rr - rs;
  else if (rd > sd) rr = -rq - rs;
  return { q: rq, r: rr };
}

export const INTERACT_HEX_RANGE = 2; // 玩家主艦周圍最多 2 格六角形範圍內先可點擊互動

function hexNeighbors(q: number, r: number): Array<{ q: number; r: number }> {
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  return dirs.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
}

function hexDistance(q1: number, r1: number, q2: number, r2: number): number {
  const s1 = -q1 - r1;
  const s2 = -q2 - r2;
  return Math.max(Math.abs(q1 - q2), Math.abs(r1 - r2), Math.abs(s1 - s2));
}

// 偽隨機雜訊，用來生成穩定的「深空暗藍水域 / 廢墟紫灰建築 / 發光青色航道」
function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function getPassiveRadarRadius(): number {
  // 依據主艦艦橋鎖定/雷達性能決定自動掃描半徑（預設 1 格鄰域）
  const cap = State.fleet.capital[0];
  if (!cap) return 0;
  const st = computeUnitStats('capital', cap.loadOut);
  return st.ecm >= 30 ? 2 : 1;
}

export function revealHex(q: number, r: number, quiet = false): boolean {
  const k = hexKey(q, r);
  if (State.exploredHexes.has(k)) return false;
  State.exploredHexes.add(k);
  State.missionStats.explored = State.exploredHexes.size;

  // 機率生成物資殘骸或未知生物雷達點
  const h = hash2(q + 31, r - 17);
  const w = hexToWorld(q, r);
  if (!(q === 0 && r === 0)) {
    if (h > 0.89) {
      // 敵人減少一半 (~11%)
      State.mapObjects.push({
        id: 'obj_' + k + '_e',
        type: 'enemy',
        q, r,
        lat: w.lat + (hash2(q, r) - 0.5) * 0.0005,
        lng: w.lng + (hash2(r, q) - 0.5) * 0.0005,
        level: 1 + Math.floor(Math.hypot(q, r) * 0.45)
      });
    } else if (h > 0.77) {
      // 廢墟減少三分之二 (~12%)
      State.mapObjects.push({
        id: 'obj_' + k + '_s',
        type: 'ruin',
        q, r,
        lat: w.lat + (hash2(q + 3, r) - 0.5) * 0.0005,
        lng: w.lng + (hash2(r + 5, q) - 0.5) * 0.0005,
        metal: 25 + Math.floor(Math.random() * 45),
        energy: 15 + Math.floor(Math.random() * 35)
      });
    } else if (h > 0.72) {
      // 永久補給站 (~5%，每 20 分鐘冷卻)
      State.mapObjects.push({
        id: 'obj_' + k + '_st',
        type: 'station',
        q, r,
        lat: w.lat + (hash2(q + 9, r) - 0.5) * 0.0004,
        lng: w.lng + (hash2(r + 11, q) - 0.5) * 0.0004,
        lastUsedAt: 0
      });
    }
  }

  if (!quiet) {
    // 探索新迷霧格機率掉落部件
    if (Math.random() < 0.28) {
      const part = rollRandomPart(false);
      addPart(part.id, 1);
      toast(`迷霧解鎖掉落：【${RARITY_META[part.rarity].label}】${part.name}`, 'loot');
    } else {
      State.metal += 10;
      State.energy += 8;
    }
    updateTopHUD();
  }
  return true;
}

export function autoScanAtPlayer(quiet = false): number {
  const h = worldToHex(State.playerPos.lat, State.playerPos.lng);
  let newly = 0;
  if (revealHex(h.q, h.r, quiet)) newly++;
  const rad = getPassiveRadarRadius();
  if (rad >= 1) {
    hexNeighbors(h.q, h.r).forEach(n => {
      if (revealHex(n.q, n.r, quiet)) newly++;
    });
  }
  if (newly > 0 && !quiet) {
    State.radarPulse = 1.0;
  }
  return newly;
}

export function initMapWorld(): void {
  revealHex(0, 0, true);
  hexNeighbors(0, 0).forEach(n => revealHex(n.q, n.r, true));
  // 確保起始周圍一定有 1 個廢墟、1 個敵訊、1 個永久補給站可立刻測試
  if (!State.mapObjects.some(o => o.type === 'ruin')) {
    const w = hexToWorld(1, 0);
    State.mapObjects.push({ id: 'init_s', type: 'ruin', q: 1, r: 0, lat: w.lat, lng: w.lng, metal: 65, energy: 45 });
  }
  if (!State.mapObjects.some(o => o.type === 'enemy')) {
    const w = hexToWorld(-1, 1);
    State.mapObjects.push({ id: 'init_e', type: 'enemy', q: -1, r: 1, lat: w.lat, lng: w.lng, level: 1 });
  }
  if (!State.mapObjects.some(o => o.type === 'station')) {
    const w = hexToWorld(0, -1);
    State.mapObjects.push({ id: 'init_st', type: 'station', q: 0, r: -1, lat: w.lat, lng: w.lng, lastUsedAt: 0 });
  }
  updateMapHUD();
}

export function updateMapHUD(): void {
  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const gpsEl = document.getElementById('gps-readout');
  const hexEl = document.getElementById('hex-readout');
  const secEl = document.getElementById('sector-readout');
  const salEl = document.getElementById('salvage-count');
  const eneEl = document.getElementById('enemy-count');
  const stEl = document.getElementById('station-count');

  if (gpsEl) gpsEl.textContent = `${State.playerPos.lat.toFixed(4)}, ${State.playerPos.lng.toFixed(4)}`;
  if (hexEl) hexEl.textContent = String(State.exploredHexes.size);
  if (secEl) secEl.textContent = `H3-${88400 + cur.q * 7 + cur.r * 13}`;
  if (salEl) salEl.textContent = String(State.mapObjects.filter(o => o.type === 'ruin').length);
  if (eneEl) eneEl.textContent = String(State.mapObjects.filter(o => o.type === 'enemy').length);
  if (stEl) stEl.textContent = String(State.mapObjects.filter(o => o.type === 'station').length);
}

export function resizeMapCanvas(): void {
  if (!mapCanvas || !mapCtx) return;
  const rect = mapCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  mapW = Math.max(80, Math.floor(rect.width / PIXEL_SCALE));
  mapH = Math.max(100, Math.floor(rect.height / PIXEL_SCALE));
  mapCanvas.width = mapW;
  mapCanvas.height = mapH;
  mapCtx.imageSmoothingEnabled = false;
  const ov = document.getElementById('map-ship-overlay') as HTMLCanvasElement | null;
  if (ov) {
    ov.width = Math.round(rect.width);
    ov.height = Math.round(rect.height);
    const octx = ov.getContext('2d');
    if (octx) octx.imageSmoothingEnabled = false;
  }
}

// 繪製六角形路徑 (像素座標)
function traceHex(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const ang = Math.PI / 180 * (60 * i - 30);
    const px = Math.round(cx + r * Math.cos(ang));
    const py = Math.round(cy + r * Math.sin(ang));
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

type Vec3 = [number, number, number];
interface Face3D {
  pts: Vec3[];
  color: string;
  stroke?: string;
  glow?: string;
  emissive?: boolean;
  center: Vec3;
  depthBias?: number;
}

function addBox3D(
  faces: Face3D[],
  x0: number, x1: number,
  y0: number, y1: number,
  z0: number, z1: number,
  baseColor: string,
  stroke?: string,
  emissive = false,
  depthBias = 0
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
  for (const [a, b, d, e] of quads) {
    faces.push({ pts: [v[a], v[b], v[d], v[e]], color: baseColor, stroke, emissive, center: c, depthBias });
  }
}

function addPrism3D(
  faces: Face3D[],
  bot: [Vec3, Vec3, Vec3, Vec3],
  top: [Vec3, Vec3, Vec3, Vec3],
  baseColor: string,
  stroke?: string,
  emissive = false,
  depthBias = 0
): void {
  const all = [...bot, ...top];
  const c: Vec3 = [0, 0, 0];
  for (const p of all) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  c[0] /= 8; c[1] /= 8; c[2] /= 8;
  faces.push({ pts: [bot[0], bot[1], bot[2], bot[3]], color: baseColor, stroke, emissive, center: c, depthBias });
  faces.push({ pts: [top[0], top[1], top[2], top[3]], color: baseColor, stroke, emissive, center: c, depthBias });
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    faces.push({ pts: [bot[i], bot[j], top[j], top[i]], color: baseColor, stroke, emissive, center: c, depthBias });
  }
}

function drawMapPlayerFlagship(ctx: CanvasRenderingContext2D, cx: number, cy: number, t: number, hiRes = false, pitch = 0, yaw = 0): void {
  const pr = pitch * Math.PI / 180;
  const sinP = Math.sin(pr);
  const cosP = Math.cos(pr);
  // 地面透視比例（與地圖網格一致）
  const k = Math.max(0.35, cosP);

  ctx.save();
  ctx.translate(cx, cy);

  // 1. 地面雷達掃描波與陰影（貼在六角格地面上）
  ctx.save();
  ctx.scale(1, k);
  const sweep = (t * 0.75) % 1;
  const sweepR = (hiRes ? 20 : 8) + Math.round(sweep * (hiRes ? 72 : 26));
  ctx.strokeStyle = `rgba(0, 229, 255, ${(1 - sweep) * 0.5})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, sweepR, 0, Math.PI * 2);
  ctx.stroke();
  if (State.radarPulse > 0) {
    ctx.strokeStyle = `rgba(56, 242, 141, ${State.radarPulse * 0.85})`;
    ctx.beginPath();
    ctx.arc(0, 0, (hiRes ? 30 : 12) + Math.round((1 - State.radarPulse) * (hiRes ? 96 : 34)), 0, Math.PI * 2);
    ctx.stroke();
    State.radarPulse = Math.max(0, State.radarPulse - 0.03);
  }
  ctx.restore();

  // 平滑插值轉向至目標角度
  let diff = State.targetHeading - State.playerHeading;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  State.playerHeading += diff * 0.22;

  const heading = State.playerHeading;
  const cosH = Math.cos(heading);
  const sinH = Math.sin(heading);
  const yawC = Math.cos(yaw);
  const yawS = Math.sin(yaw);

  // 隨縮放略微調整船體大小，保持清晰易辨
  const shipScale = hiRes
    ? Math.max(0.85, Math.min(1.45, 0.95 + (mapZoom - 0.5) * 0.28))
    : 0.45;
  const D = Math.max(210, (hiRes ? 250 : 120));
  const hover = 7.5 + Math.sin(t * 2.4) * 1.4;

  // 本地 3D (x=艦首前方, y=右舷, z=垂直向上) → 相機投影座標
  const project3D = (pt: Vec3): { sx: number; sy: number; cx: number; cy: number; cz: number; depth: number; s: number } => {
    const [lx, ly, lz] = pt;
    const wx = (lx * cosH - ly * sinH) * shipScale;
    const wy = (lx * sinH + ly * cosH) * shipScale;
    const wz = (lz + hover) * shipScale;
    // 地圖旋轉（與 renderMapFrame 的 proj 完全一致）
    const rx = wx * yawC - wy * yawS;
    const ry = wx * yawS + wy * yawC;
    // 傾斜透視：z=0 時同地面公式一致，+z 沿畫面向上並略微靠近相機
    const depth = -ry * sinP - wz * cosP;
    const s = 1 / Math.max(0.28, 1 + depth / D);
    const sx = rx * s;
    const sy = (ry * cosP - wz * sinP) * s;
    return { sx, sy, cx: rx, cy: ry, cz: wz, depth, s };
  };

  // 地面陰影（跟著船頭方向旋轉的橢圓）
  ctx.save();
  ctx.scale(1, k);
  ctx.rotate(heading + yaw);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  ctx.beginPath();
  ctx.ellipse(0, 0, 23 * shipScale, 15 * shipScale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 讀取主艦裝備顏色
  const flagship = State.fleet.capital[0];
  const hullP = flagship?.loadOut?.hull ? PART_BY_ID[flagship.loadOut.hull] : null;
  const armorP = flagship?.loadOut?.armor ? PART_BY_ID[flagship.loadOut.armor] : null;
  const w1P = flagship?.loadOut?.weapon1 ? PART_BY_ID[flagship.loadOut.weapon1] : null;
  const hullColor = hullP ? hullP.color : '#6ea8fe';
  const armorColor = armorP ? armorP.color : shadeHex(hullColor, -34);
  const darkTrim = shadeHex(hullColor, -65);
  const weaponColor = w1P ? w1P.color : '#00e5ff';

  const faces: Face3D[] = [];
  const lineCol = 'rgba(8, 18, 40, 0.55)';

  // 主艦體（矩形裝甲核心）
  addBox3D(faces, -16, 7, -6.8, 6.8, 0, 6.2, hullColor, lineCol);
  // 錐形艦首（向前延伸並收窄，呈楔形戰艦輪廓）
  addPrism3D(
    faces,
    [[7, -6.8, 0.5], [22, -2.2, 1.8], [22, 2.2, 1.8], [7, 6.8, 0.5]],
    [[7, -6.8, 6.0], [22, -2.2, 4.4], [22, 2.2, 4.4], [7, 6.8, 6.0]],
    hullColor, lineCol
  );
  // 艦首感測器光條
  addBox3D(faces, 21.6, 22.8, -1.6, 1.6, 2.6, 3.8, weaponColor, undefined, true, 0.5);

  // 左右後掠翼（裝甲色）
  addPrism3D(
    faces,
    [[-12.5, -6.8, 1.5], [2.5, -6.8, 1.5], [-2.5, -15.2, 1.6], [-14.5, -15.2, 1.6]],
    [[-12.5, -6.8, 4.2], [2.5, -6.8, 4.2], [-2.5, -15.2, 3.5], [-14.5, -15.2, 3.5]],
    armorColor, lineCol
  );
  addPrism3D(
    faces,
    [[2.5, 6.8, 1.5], [-12.5, 6.8, 1.5], [-14.5, 15.2, 1.6], [-2.5, 15.2, 1.6]],
    [[2.5, 6.8, 4.2], [-12.5, 6.8, 4.2], [-14.5, 15.2, 3.5], [-2.5, 15.2, 3.5]],
    armorColor, lineCol
  );

  // 左右翼尖吊艙 / 引擎短艙
  addBox3D(faces, -16.2, -1.8, -18.2, -14.8, 0.9, 4.8, darkTrim, lineCol);
  addBox3D(faces, -16.2, -1.8, 14.8, 18.2, 0.9, 4.8, darkTrim, lineCol);

  // 中央上層甲板
  addBox3D(faces, -11.5, 4.5, -4.6, 4.6, 6.2, 10.0, shadeHex(hullColor, 12), lineCol);
  // 艦橋塔樓（立體抬升，45° 視角下非常有層次感）
  addBox3D(faces, -10.5, -2.5, -2.9, 2.9, 10.0, 15.2, shadeHex(hullColor, 26), lineCol);
  // 艦橋前側舷窗與後側指揮室燈條
  addBox3D(faces, -2.6, -2.1, -2.2, 2.2, 12.2, 13.8, '#00f2ff', undefined, true, 0.4);
  addBox3D(faces, -10.8, -10.4, -2.0, 2.0, 12.0, 13.4, '#8ceeff', undefined, true, 0.4);

  // 雙聯前主砲（裝備武器色）
  addBox3D(faces, 2.5, 13.5, -4.9, -3.5, 6.2, 7.6, weaponColor, lineCol);
  addBox3D(faces, 2.5, 13.5, 3.5, 4.9, 6.2, 7.6, weaponColor, lineCol);

  // 三具艦尾推進噴口 + 動態尾焰（面向北方時正對鏡頭！）
  const flicker = 0.8 + 0.35 * Math.sin(t * 22);
  const nozzleYs = [-4.6, 0, 4.6];
  for (const ny of nozzleYs) {
    const rad = ny === 0 ? 1.8 : 1.45;
    addBox3D(faces, -18.5, -15.8, ny - rad, ny + rad, 1.8, 1.8 + rad * 2.1, darkTrim, lineCol);
    // 噴口發光核心
    addBox3D(faces, -19.2, -18.4, ny - rad * 0.72, ny + rad * 0.72, 2.2, 2.2 + rad * 1.45, '#5ce1ff', undefined, true, 0.6);
    // 立體尾焰錐體
    const len = (ny === 0 ? 11 : 8.5) * flicker;
    addPrism3D(
      faces,
      [[-18.8, ny - rad * 0.65, 2.2], [-18.8 - len, ny - 0.15, 3.1], [-18.8 - len, ny + 0.15, 3.1], [-18.8, ny + rad * 0.65, 2.2]],
      [[-18.8, ny - rad * 0.65, 2.2 + rad * 1.35], [-18.8 - len, ny - 0.15, 3.3], [-18.8 - len, ny + 0.15, 3.3], [-18.8, ny + rad * 0.65, 2.2 + rad * 1.35]],
      'rgba(0, 220, 255, 0.78)', undefined, true, 0.8
    );
  }
  // 翼尖副推進燈
  addBox3D(faces, -17.0, -16.1, -17.3, -15.7, 2.0, 3.6, '#4de8ff', undefined, true, 0.5);
  addBox3D(faces, -17.0, -16.1, 15.7, 17.3, 2.0, 3.6, '#4de8ff', undefined, true, 0.5);

  // 計算投影並做深度排序 + 簡易方向光著色（左上前光）
  const lx = 0.45, ly = -0.55, lz = 0.70;
  const projectedFaces = faces.map((face) => {
    const ppts = face.pts.map(project3D);
    const pc = project3D(face.center);
    let avgDepth = 0;
    for (const p of ppts) avgDepth += p.depth;
    avgDepth /= ppts.length;
    if (face.depthBias) avgDepth -= face.depthBias;

    // 計算面法線（相機平面座標下，確保朝外）
    const p0 = ppts[0], p1 = ppts[1], p2 = ppts[2];
    const ux = p1.cx - p0.cx, uy = p1.cy - p0.cy, uz = p1.cz - p0.cz;
    const vx = p2.cx - p0.cx, vy = p2.cy - p0.cy, vz = p2.cz - p0.cz;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;
    // 用面中心減形狀中心確保法線朝外
    const fmx = (p0.cx + p1.cx + p2.cx + ppts[3].cx) * 0.25 - pc.cx;
    const fmy = (p0.cy + p1.cy + p2.cy + ppts[3].cy) * 0.25 - pc.cy;
    const fmz = (p0.cz + p1.cz + p2.cz + ppts[3].cz) * 0.25 - pc.cz;
    if (nx * fmx + ny * fmy + nz * fmz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    // 方向光強度 → hex 亮度偏移（emissive 面不變暗）
    let fill = face.color;
    if (!face.emissive && face.color.startsWith('#')) {
      const ndotl = nx * lx + ny * ly + nz * lz;
      const shadeDelta = Math.round(ndotl * 42);
      fill = shadeHex(face.color, shadeDelta);
    }

    return { face, ppts, avgDepth, fill };
  });

  // 由遠到近繪製（Painter's Algorithm）
  projectedFaces.sort((a, b) => b.avgDepth - a.avgDepth);

  for (const pf of projectedFaces) {
    const { ppts, fill, face } = pf;
    ctx.beginPath();
    ctx.moveTo(ppts[0].sx, ppts[0].sy);
    for (let i = 1; i < ppts.length; i++) {
      ctx.lineTo(ppts[i].sx, ppts[i].sy);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (face.stroke) {
      ctx.strokeStyle = face.stroke;
      ctx.lineWidth = hiRes ? 0.7 : 0.4;
      ctx.stroke();
    }
  }

  // 艦橋天線桅杆與閃爍信標燈
  const mastBase = project3D([-7.2, 0, 15.2]);
  const mastTop = project3D([-7.2, 0, 21.5]);
  ctx.strokeStyle = '#b9d4ff';
  ctx.lineWidth = hiRes ? 1.4 : 0.8;
  ctx.beginPath();
  ctx.moveTo(mastBase.sx, mastBase.sy);
  ctx.lineTo(mastTop.sx, mastTop.sy);
  ctx.stroke();
  if (Math.sin(t * 6) > 0) {
    ctx.fillStyle = '#00f2ff';
    ctx.beginPath();
    ctx.arc(mastTop.sx, mastTop.sy, hiRes ? 2.1 : 1.0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 左紅右綠航行燈
  const portLight = project3D([-4, -16.5, 4.9]);
  const stbdLight = project3D([-4, 16.5, 4.9]);
  ctx.fillStyle = '#ff3b5c';
  ctx.beginPath(); ctx.arc(portLight.sx, portLight.sy, hiRes ? 1.7 : 0.8, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#38f28d';
  ctx.beginPath(); ctx.arc(stbdLight.sx, stbdLight.sy, hiRes ? 1.7 : 0.8, 0, Math.PI * 2); ctx.fill();

  ctx.restore();
}

// ───────────────── HD-2D 地圖：傾斜視角投影 + 星空背景 + POI 立體精靈 ─────────────────
interface Star { x: number; y: number; r: number; ph: number; layer: number; hue: number }
let starField: Star[] = [];
function ensureStars(): void {
  if (starField.length) return;
  for (let i = 0; i < 240; i++) {
    const a = hash2(i * 7 + 1, 13), b = hash2(i * 3 + 5, 29), c = hash2(i * 11 + 2, 7);
    starField.push({
      x: a, y: b,
      r: 0.5 + c * c * 1.6,
      ph: c * 40,
      layer: i % 3,
      hue: hash2(i, 101),
    });
  }
}

function polyPath(c: CanvasRenderingContext2D, u: number, pts: number[]): void {
  c.beginPath();
  c.moveTo(pts[0] * u, pts[1] * u);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i] * u, pts[i + 1] * u);
  c.closePath();
}

function drawGroundShadow(c: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, col: string): void {
  c.save();
  c.fillStyle = col;
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  c.fill();
  c.restore();
}

function drawRuinSprite(c: CanvasRenderingContext2D, x: number, y: number, u: number, t: number): void {
  c.save();
  c.translate(x, y);
  const g = c.createRadialGradient(0, -10 * u, 1, 0, -10 * u, 26 * u);
  g.addColorStop(0, 'rgba(255,190,59,0.35)');
  g.addColorStop(1, 'rgba(255,190,59,0)');
  c.fillStyle = g;
  c.fillRect(-28 * u, -38 * u, 56 * u, 56 * u);
  c.fillStyle = '#6b4f14';
  polyPath(c, u, [-12, 0, -12, -14, -8, -19, -5, -12, -5, 0]); c.fill();
  c.fillStyle = '#9a7420';
  polyPath(c, u, [-4, 0, -4, -26, 0, -31, 3, -22, 3, 0]); c.fill();
  c.fillStyle = '#c79a2e';
  polyPath(c, u, [4, 0, 4, -12, 8, -17, 12, -9, 12, 0]); c.fill();
  c.strokeStyle = '#ffe08a';
  c.lineWidth = Math.max(1, u * 0.9);
  c.beginPath();
  c.moveTo(-4 * u, 0); c.lineTo(-4 * u, -26 * u);
  c.moveTo(4 * u, 0); c.lineTo(4 * u, -12 * u);
  c.moveTo(-12 * u, 0); c.lineTo(-12 * u, -14 * u);
  c.stroke();
  const bob = Math.sin(t * 2 + x * 0.05) * 2 * u;
  c.fillStyle = '#ffbe3b';
  c.shadowColor = '#ffbe3b';
  c.shadowBlur = 8 * u;
  polyPath(c, u, [0, -42 + bob / u, 4, -37 + bob / u, 0, -32 + bob / u, -4, -37 + bob / u]); c.fill();
  c.restore();
}

function drawStationSprite(c: CanvasRenderingContext2D, x: number, y: number, u: number, t: number, ready: boolean): void {
  const col = ready ? '#38f28d' : '#64748b';
  c.save();
  c.translate(x, y);
  c.fillStyle = ready ? '#0b3d28' : '#1b2838';
  c.strokeStyle = col;
  c.lineWidth = Math.max(1, u * 1.2);
  c.beginPath(); c.ellipse(0, 0, 15 * u, 6 * u, 0, 0, Math.PI * 2); c.fill(); c.stroke();
  const tg = c.createLinearGradient(-5 * u, 0, 5 * u, 0);
  tg.addColorStop(0, '#1f3a4d'); tg.addColorStop(0.5, '#3f6b86'); tg.addColorStop(1, '#16293a');
  c.fillStyle = tg;
  c.fillRect(-5 * u, -24 * u, 10 * u, 24 * u);
  c.fillStyle = col;
  polyPath(c, u, [-6, -24, 6, -24, 0, -31]); c.fill();
  if (ready) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    const bg = c.createLinearGradient(0, -31 * u, 0, -62 * u);
    bg.addColorStop(0, `rgba(56,242,141,${0.45 + pulse * 0.25})`);
    bg.addColorStop(1, 'rgba(56,242,141,0)');
    c.fillStyle = bg;
    polyPath(c, u, [-4, -31, 4, -31, 8, -62, -8, -62]); c.fill();
  }
  const ry = -16 + Math.sin(t * 2) * 3;
  c.strokeStyle = col;
  c.lineWidth = Math.max(1, u * 1.8);
  c.beginPath(); c.ellipse(0, ry * u, 13 * u, 4 * u, 0, 0, Math.PI * 2); c.stroke();
  c.fillStyle = ready ? '#d6ffe9' : '#94a3b8';
  c.beginPath(); c.arc(0, -31 * u, 2.2 * u, 0, Math.PI * 2); c.fill();
  c.restore();
}

function drawEnemySprite(c: CanvasRenderingContext2D, x: number, y: number, u: number, t: number): void {
  const bob = Math.sin(t * 3 + x * 0.05) * 2.5 * u;
  c.save();
  c.translate(x, y - 20 * u + bob);
  const ug = c.createRadialGradient(0, 8 * u, 1, 0, 8 * u, 18 * u);
  ug.addColorStop(0, 'rgba(255,59,92,0.45)');
  ug.addColorStop(1, 'rgba(255,59,92,0)');
  c.fillStyle = ug;
  c.fillRect(-20 * u, -6 * u, 40 * u, 36 * u);
  c.fillStyle = '#7a1028';
  for (const sx of [-8, 0, 8]) polyPath(c, u, [sx - 3, 4, sx + 3, 4, sx, 13 + Math.sin(t * 5 + sx) * 2]), c.fill();
  const bg = c.createLinearGradient(0, -6 * u, 0, 8 * u);
  bg.addColorStop(0, '#ff7a92'); bg.addColorStop(1, '#8a1230');
  c.fillStyle = bg;
  c.beginPath(); c.ellipse(0, 0, 14 * u, 6 * u, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(255,200,210,0.85)';
  c.beginPath(); c.ellipse(0, -2 * u, 7 * u, 6 * u, 0, Math.PI, Math.PI * 2); c.fill();
  c.fillStyle = '#ffe14a';
  c.shadowColor = '#ffe14a'; c.shadowBlur = 6 * u;
  c.beginPath(); c.arc(-3 * u, -3 * u, 1.6 * u, 0, Math.PI * 2); c.arc(3 * u, -3 * u, 1.6 * u, 0, Math.PI * 2); c.fill();
  c.shadowBlur = 0;
  c.strokeStyle = '#ff3b5c';
  c.lineWidth = Math.max(1, u);
  c.beginPath(); c.moveTo(-4 * u, -8 * u); c.lineTo(-7 * u, -15 * u); c.moveTo(4 * u, -8 * u); c.lineTo(7 * u, -15 * u); c.stroke();
  c.fillStyle = '#ff3b5c';
  c.beginPath(); c.arc(-7 * u, -15 * u, 1.5 * u, 0, Math.PI * 2); c.arc(7 * u, -15 * u, 1.5 * u, 0, Math.PI * 2); c.fill();
  c.restore();
}

function renderMapFrame(ts: number): void {
  const ctx = mapCtx;
  const t = ts * 0.001;
  const z = mapZoom;

  const ov = document.getElementById('map-ship-overlay') as HTMLCanvasElement | null;
  const rect = mapCanvas.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    const expectedMapW = Math.max(80, Math.floor(rect.width / PIXEL_SCALE));
    const expectedMapH = Math.max(100, Math.floor(rect.height / PIXEL_SCALE));
    const expectedOvW = Math.round(rect.width);
    const expectedOvH = Math.round(rect.height);
    if (
      mapCanvas.width !== expectedMapW ||
      mapCanvas.height !== expectedMapH ||
      (ov && (ov.width !== expectedOvW || ov.height !== expectedOvH))
    ) {
      resizeMapCanvas();
    }
  }

  ctx.fillStyle = '#030714';
  ctx.fillRect(0, 0, mapW, mapH);

  const octx = ov && ov.width && ov.height ? ov.getContext('2d') : null;
  if (!ov || !octx) {
    drawMapPlayerFlagship(ctx, mapW / 2, mapH / 2, t, false, 0, 0);
    return;
  }
  const c = octx;
  const W = ov.width;
  const H = ov.height;
  c.clearRect(0, 0, W, H);
  c.imageSmoothingEnabled = true;

  const pitchRad = mapPitch * Math.PI / 180;
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);
  const D = H * 0.9;
  const DENOM_MIN = 0.35;
  const DENOM_MAX = 2.4;

  const px = (State.playerPos.lng - 114.1772) * 14000;
  const py = (22.3027 - State.playerPos.lat) * 14000;
  const cx = W / 2;
  const cy = H / 2 + H * 0.1 * sinP;

  // 世界座標 → 螢幕（傾斜透視）。far = 遠景縮小，null = 超出可視範圍
  const yawC = Math.cos(mapYaw);
  const yawS = Math.sin(mapYaw);
  const proj = (wx: number, wy: number): { x: number; y: number; s: number } | null => {
    const ddx = (wx - px) * z;
    const ddy = (wy - py) * z;
    const dx = ddx * yawC - ddy * yawS;
    const dy = ddx * yawS + ddy * yawC;
    const denom = 1 - dy * sinP / D;
    if (denom < DENOM_MIN || denom > DENOM_MAX * 1.5) return null;
    const s = 1 / denom;
    return { x: cx + dx * s, y: cy + dy * cosP * s, s };
  };

  // ── 1. 星空背景 ──
  const sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#02040d');
  sky.addColorStop(0.55, '#08122c');
  sky.addColorStop(1, '#0b1a3d');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);
  const neb1 = c.createRadialGradient(W * 0.25 - px * 0.05 % W, H * 0.22, 0, W * 0.25, H * 0.22, W * 0.7);
  neb1.addColorStop(0, 'rgba(120,60,200,0.28)'); neb1.addColorStop(1, 'rgba(120,60,200,0)');
  c.fillStyle = neb1; c.fillRect(0, 0, W, H);
  const neb2 = c.createRadialGradient(W * 0.85, H * 0.45, 0, W * 0.85, H * 0.45, W * 0.65);
  neb2.addColorStop(0, 'rgba(0,160,220,0.2)'); neb2.addColorStop(1, 'rgba(0,160,220,0)');
  c.fillStyle = neb2; c.fillRect(0, 0, W, H);
  ensureStars();
  const skyShift = sinP * H * 0.12;
  for (const st of starField) {
    const par = 0.012 * (st.layer + 1);
    const sx = (((st.x - px * par / W) % 1) + 1) % 1 * W;
    const sy = (((st.y + py * par / H * 0.6) % 1) + 1) % 1 * H + skyShift * (st.layer + 1) * 0.3;
    const tw = 0.55 + 0.45 * Math.sin(t * (1.2 + st.layer * 0.7) + st.ph);
    c.globalAlpha = Math.max(0.15, tw) * (0.5 + st.layer * 0.25);
    c.fillStyle = st.hue > 0.8 ? '#ffd9a0' : st.hue < 0.25 ? '#9fd8ff' : '#ffffff';
    c.beginPath(); c.arc(sx, sy % H, st.r * (0.7 + st.layer * 0.25), 0, Math.PI * 2); c.fill();
  }
  c.globalAlpha = 1;

  // ── 2. 地面（全息平面）──
  const farScreenDy = ((DENOM_MAX - 1) * D) / Math.max(sinP, 0.12);
  const farY = cy - farScreenDy * cosP / DENOM_MAX;
  const farWorld = Math.min(farScreenDy / z, (cy + 80) * DENOM_MAX / (z * Math.max(cosP, 0.2)));
  const nearWorld = Math.min((H - cy + 80) / (z * Math.max(cosP, 0.2)), (1 - DENOM_MIN) * D / (z * Math.max(sinP, 0.01)));
  const groundTop = Math.max(0, farY);
  const gg = c.createLinearGradient(0, groundTop, 0, H);
  gg.addColorStop(0, 'rgba(14,28,64,0.35)');
  gg.addColorStop(1, 'rgba(10,22,54,0.72)');
  c.fillStyle = gg;
  c.fillRect(0, groundTop, W, H - groundTop);

  const T = 40;
  const yawRotated = Math.abs(mapYaw) > 0.001;
  const halfWorldX = (W / 2 + 60) * DENOM_MAX / z;
  const Rw = Math.min(Math.hypot(Math.max(farWorld, nearWorld), halfWorldX), 2600);
  const extXw = yawRotated ? Rw : halfWorldX;
  const extYfar = yawRotated ? Rw : farWorld;
  const extYnear = yawRotated ? Rw : nearWorld;
  const gyMin = Math.floor((py - extYfar) / T);
  const gyMax = Math.ceil((py + extYnear) / T);
  const gxCenter = Math.floor(px / T);
  const gxHalf = Math.ceil(extXw / T) + 1;
  const curHex = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const exploredAt = (wx: number, wy: number): boolean => {
    const qf = (Math.sqrt(3) / 3 * wx - wy / 3) / HEX_SIZE;
    const rf = (2 / 3 * wy) / HEX_SIZE;
    const h = axialRound(qf, rf);
    return State.exploredHexes.has(hexKey(h.q, h.r));
  };

  // 航道（發光青色線，沿線取樣以支援旋轉）
  c.lineWidth = 1;
  c.strokeStyle = 'rgba(0,229,255,0.22)';
  c.beginPath();
  const SAMPLE = 120;
  for (let gx = gxCenter - gxHalf; gx <= gxCenter + gxHalf; gx++) {
    if (Math.abs(gx) % 4 !== 0) continue;
    let pen = false;
    for (let wy = py - extYfar; wy <= py + extYnear; wy += SAMPLE) {
      const p = proj(gx * T, wy);
      if (!p) { pen = false; continue; }
      if (pen) c.lineTo(p.x, p.y); else { c.moveTo(p.x, p.y); pen = true; }
    }
  }
  for (let gy = gyMin; gy <= gyMax; gy++) {
    if (Math.abs(gy) % 4 !== 0) continue;
    let pen = false;
    for (let wx = px - extXw; wx <= px + extXw; wx += SAMPLE) {
      const p = proj(wx, gy * T);
      if (!p) { pen = false; continue; }
      if (pen) c.lineTo(p.x, p.y); else { c.moveTo(p.x, p.y); pen = true; }
    }
  }
  c.stroke();

  // 廢墟立體建築（依螢幕深度由遠到近排序）
  const inset = 6;
  const hFactor = 0.15 + 0.85 * sinP;
  const tiles: Array<{ gx: number; gy: number; depth: number }> = [];
  for (let gy = gyMin; gy <= gyMax; gy++) {
    for (let gx = gxCenter - gxHalf; gx <= gxCenter + gxHalf; gx++) {
      const wx0 = gx * T;
      const wy0 = gy * T;
      if (!exploredAt(wx0 + T / 2, wy0 + T / 2)) continue;
      const pc = proj(wx0 + T / 2, wy0 + T / 2);
      if (!pc || pc.x < -80 || pc.x > W + 80 || pc.y < -120 || pc.y > H + 80) continue;
      tiles.push({ gx, gy, depth: pc.y });
    }
  }
  tiles.sort((a, b) => a.depth - b.depth);
  for (const tl of tiles) {
    const { gx, gy } = tl;
    const v = hash2(gx, gy);
    const harbourBand = Math.sin(gx * 0.19) * 1.4 * 2.5;
    const isWater = Math.abs(gy - harbourBand) < 2.2 * 0.8;
    const wx0 = gx * T;
    const wy0 = gy * T;
    const corners = [
      proj(wx0 + inset, wy0 + inset),
      proj(wx0 + T - inset, wy0 + inset),
      proj(wx0 + T - inset, wy0 + T - inset),
      proj(wx0 + inset, wy0 + T - inset),
    ];
    if (corners.some(p => !p)) continue;
    const P = corners as Array<{ x: number; y: number; s: number }>;
    if (isWater) {
      c.fillStyle = 'rgba(20,90,160,0.3)';
      c.beginPath(); c.moveTo(P[0].x, P[0].y); for (let i = 1; i < 4; i++) c.lineTo(P[i].x, P[i].y); c.closePath(); c.fill();
      continue;
    }
    if (v <= 0.34) continue;
    const avgS = (P[0].s + P[1].s + P[2].s + P[3].s) / 4;
    const hgt = (10 + v * 34) * z * hFactor * avgS;
    const tall = v > 0.72;
    const mcx = (P[0].x + P[1].x + P[2].x + P[3].x) / 4;
    const mcy = (P[0].y + P[1].y + P[2].y + P[3].y) / 4;
    for (let i = 0; i < 4; i++) {
      const a = P[i];
      const b = P[(i + 1) % 4];
      const mx = (a.x + b.x) / 2 - mcx;
      const my = (a.y + b.y) / 2 - mcy;
      if (my <= 0.5 && Math.abs(mx) < Math.abs(my) * 2) continue;
      if (my <= 0 && Math.abs(my) >= Math.abs(mx)) continue;
      c.fillStyle = Math.abs(my) > Math.abs(mx) ? (tall ? '#2a2044' : '#1d1632') : '#150f26';
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.lineTo(b.x, b.y - hgt); c.lineTo(a.x, a.y - hgt); c.closePath(); c.fill();
    }
    c.fillStyle = tall ? '#5a4784' : '#3d3159';
    c.beginPath(); c.moveTo(P[0].x, P[0].y - hgt); for (let i = 1; i < 4; i++) c.lineTo(P[i].x, P[i].y - hgt); c.closePath(); c.fill();
    if (v > 0.85) {
      c.strokeStyle = 'rgba(0,229,255,0.55)';
      c.beginPath(); c.moveTo(P[0].x, P[0].y - hgt); for (let i = 1; i < 4; i++) c.lineTo(P[i].x, P[i].y - hgt); c.closePath(); c.stroke();
    }
  }

  // ── 3. 六角戰爭迷霧（批次繪製）──
  const hexExtent = 1.4 * D;
  const rMin = Math.floor((py - extYfar) / (1.5 * HEX_SIZE)) - 1;
  const rMax = Math.ceil((py + extYnear) / (1.5 * HEX_SIZE)) + 1;
  const hexHalfCols = Math.ceil(extXw / (HEX_SIZE * 1.73)) + 2;
  void hexExtent;
  const pathUnexplored = new Path2D();
  const pathNear = new Path2D();
  const pathFar = new Path2D();
  const pathStars = new Path2D();
  for (let r = rMin; r <= rMax; r++) {
    const hwy = HEX_SIZE * 1.5 * r;
    const qCenter = Math.round((px - HEX_SIZE * Math.sqrt(3) / 2 * r) / (HEX_SIZE * Math.sqrt(3)));
    for (let q = qCenter - hexHalfCols; q <= qCenter + hexHalfCols; q++) {
      const hwx = HEX_SIZE * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
      const cc = proj(hwx, hwy);
      if (!cc || cc.x < -40 || cc.x > W + 40 || cc.y < -40 || cc.y > H + 60) continue;
      const explored = State.exploredHexes.has(hexKey(q, r));
      const dist = hexDistance(curHex.q, curHex.r, q, r);
      const target = !explored ? pathUnexplored : dist <= INTERACT_HEX_RANGE ? pathNear : pathFar;
      let ok = true;
      const pts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < 6; i++) {
        const ang = Math.PI / 180 * (60 * i - 30);
        const p = proj(hwx + (HEX_SIZE - 0.4) * Math.cos(ang), hwy + (HEX_SIZE - 0.4) * Math.sin(ang));
        if (!p) { ok = false; break; }
        pts.push(p);
      }
      if (!ok) continue;
      target.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < 6; i++) target.lineTo(pts[i].x, pts[i].y);
      target.closePath();
      if (!explored) {
        const sv = hash2(q * 11, r * 17);
        if (sv > 0.6 && Math.sin(t * 2.5 + q + r) > 0.25) {
          pathStars.rect(cc.x + (sv - 0.7) * 20 * z * cc.s, cc.y - (sv - 0.6) * 10 * z * cc.s, 1.5, 1.5);
        }
      }
    }
  }
  c.fillStyle = 'rgba(3,6,15,0.84)';
  c.fill(pathUnexplored);
  c.strokeStyle = 'rgba(40,70,130,0.5)';
  c.lineWidth = 1;
  c.stroke(pathUnexplored);
  c.fillStyle = '#8ea8d8';
  c.fill(pathStars);
  c.fillStyle = 'rgba(0,229,255,0.07)';
  c.fill(pathNear);
  c.strokeStyle = 'rgba(0,229,255,0.4)';
  c.stroke(pathNear);
  c.strokeStyle = 'rgba(0,229,255,0.12)';
  c.stroke(pathFar);

  // 遠景霧化（水平線漸隱到星空）
  if (sinP > 0.05) {
    const fadeH = H * (0.25 + 0.2 * sinP);
    const fg = c.createLinearGradient(0, groundTop, 0, groundTop + fadeH);
    fg.addColorStop(0, 'rgba(6,12,30,0.95)');
    fg.addColorStop(1, 'rgba(6,12,30,0)');
    c.fillStyle = fg;
    c.fillRect(0, groundTop, W, fadeH);
    if (farY > 0) {
      c.fillStyle = 'rgba(0,229,255,0.35)';
      c.fillRect(0, farY, W, 1);
    }
  }

  // ── 4. POI 精靈（遠 → 近排序）──
  const screenObjects: ScreenObject[] = [];
  const drawList: Array<{ obj: typeof State.mapObjects[number]; x: number; y: number; s: number; inRange: boolean }> = [];
  for (const obj of State.mapObjects) {
    if (!State.exploredHexes.has(hexKey(obj.q, obj.r))) continue;
    const p = proj((obj.lng - 114.1772) * 14000, (22.3027 - obj.lat) * 14000);
    if (!p || p.x < -60 || p.x > W + 60 || p.y < -80 || p.y > H + 60) continue;
    drawList.push({ obj, x: p.x, y: p.y, s: p.s, inRange: hexDistance(curHex.q, curHex.r, obj.q, obj.r) <= INTERACT_HEX_RANGE });
  }
  drawList.sort((a, b) => a.y - b.y);
  const sizeBase = Math.max(0.75, Math.min(1.4, z)) * 1.05;
  for (const d of drawList) {
    const u = sizeBase * d.s;
    const { obj } = d;
    const shRy = 6 * u * Math.max(0.4, cosP);
    c.save();
    if (!d.inRange) c.globalAlpha = 0.45;
    if (obj.type === 'ruin') {
      drawGroundShadow(c, d.x, d.y, 13 * u, shRy, 'rgba(0,0,0,0.45)');
      drawRuinSprite(c, d.x, d.y, u, t);
    } else if (obj.type === 'station') {
      const ready = (Date.now() - (obj.lastUsedAt || 0)) >= 20 * 60 * 1000;
      drawGroundShadow(c, d.x, d.y, 15 * u, shRy, 'rgba(0,0,0,0.45)');
      drawStationSprite(c, d.x, d.y, u, t, ready);
    } else {
      drawGroundShadow(c, d.x, d.y, 11 * u, shRy * 0.8, 'rgba(0,0,0,0.35)');
      if (d.inRange) {
        const pr = 0.5 + 0.5 * Math.sin(t * 4);
        c.strokeStyle = `rgba(255,59,92,${0.35 + pr * 0.4})`;
        c.lineWidth = Math.max(1, u);
        c.beginPath(); c.ellipse(d.x, d.y, (14 + pr * 4) * u, (14 + pr * 4) * u * Math.max(0.4, cosP) * 0.9, 0, 0, Math.PI * 2); c.stroke();
      }
      drawEnemySprite(c, d.x, d.y, u, t);
    }
    c.restore();
    const hitY = d.y - 16 * u;
    screenObjects.push({ obj, sx: d.x, sy: hitY, cssX: d.x, cssY: hitY });
  }
  screenObjectsCache = screenObjects;

  // ── 5. 點擊範圍預覽 + 主艦 ──
  if (showHitboxPreview) {
    c.save();
    c.lineWidth = 1.5;
    c.setLineDash([4, 3]);
    for (const item of screenObjects) {
      const inRange = hexDistance(curHex.q, curHex.r, item.obj.q, item.obj.r) <= INTERACT_HEX_RANGE;
      c.strokeStyle = !inRange
        ? 'rgba(140, 160, 185, 0.45)'
        : item.obj.type === 'ruin' ? 'rgba(255, 190, 59, 0.85)'
        : item.obj.type === 'station' ? 'rgba(56, 242, 141, 0.85)'
        : 'rgba(255, 59, 92, 0.85)';
      c.fillStyle = !inRange
        ? 'rgba(140, 160, 185, 0.06)'
        : item.obj.type === 'ruin' ? 'rgba(255, 190, 59, 0.12)'
        : item.obj.type === 'station' ? 'rgba(56, 242, 141, 0.12)'
        : 'rgba(255, 59, 92, 0.12)';
      c.beginPath();
      c.arc(item.cssX, item.cssY, poiHitRadiusCss, 0, Math.PI * 2);
      c.fill();
      c.stroke();
    }
    c.restore();
  }
  drawMapPlayerFlagship(c, cx, cy, t, true, mapPitch, mapYaw);
}

export function startMapLoop(): void {
  if (mapLoopId !== null) cancelAnimationFrame(mapLoopId);
  const loop = (ts: number) => {
    if (State.activeTab === 'explore' && !Hooks.isBattleActive()) {
      renderMapFrame(ts);
    }
    mapLoopId = requestAnimationFrame(loop);
  };
  mapLoopId = requestAnimationFrame(loop);
}

function onDeviceMotion(e: DeviceMotionEvent): void {
  if (!pedometerOn) return;
  const acc = e.accelerationIncludingGravity || e.acceleration;
  if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
  const mag = Math.hypot(acc.x, acc.y, acc.z);
  // 低通濾波估算重力基準
  gravBaseline = gravBaseline * 0.9 + mag * 0.1;
  const delta = mag - gravBaseline;
  const now = Date.now();
  // 波峰觸發（防連點冷卻 320ms）
  if (delta > 1.75 && !motionActivePrev && (now - lastStepAt > 320)) {
    motionActivePrev = true;
    lastStepAt = now;
    addWalkingSteps(1);
  } else if (delta < 0.7) {
    motionActivePrev = false;
  }
}

function stopGPSWatch(): void {
  if (State.gpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(State.gpsWatchId);
    State.gpsWatchId = null;
  }
}

export function initMapView(): void {
  const cv = document.getElementById('map-canvas') as HTMLCanvasElement | null;
  if (!cv) return;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  mapCanvas = cv;
  mapCtx = ctx;

  // 移動邏輯 (D-Pad / 鍵盤)
  if (moveIntervalId !== null) clearInterval(moveIntervalId);
  moveIntervalId = setInterval(() => {
    if (State.activeTab !== 'explore' || Hooks.isBattleActive() || !State.simMode) return;
    const step = 0.00024;
    let dx = 0, dy = 0;
    if (moveState.up)    { State.playerPos.lat += step; dy -= 1; }
    if (moveState.down)  { State.playerPos.lat -= step; dy += 1; }
    if (moveState.left)  { State.playerPos.lng -= step; dx -= 1; }
    if (moveState.right) { State.playerPos.lng += step; dx += 1; }
    if (dx !== 0 || dy !== 0) {
      State.targetHeading = Math.atan2(dy, dx);
      addWalkingSteps(28); // 模擬移動同步累積鍛造動能步數
      autoScanAtPlayer(false);
      updateMapHUD();
    }
  }, 50);

  const pedometerBtn = document.getElementById('pedometer-btn');
  const setPedometerUI = () => {
    if (!pedometerBtn) return;
    pedometerBtn.textContent = pedometerOn ? '🏃 計步感應: 開' : '🏃 計步感應: 關';
    pedometerBtn.classList.toggle('success', pedometerOn);
  };

  pedometerBtn?.addEventListener('click', async () => {
    SFX.unlock();
    if (pedometerOn) {
      pedometerOn = false;
      window.removeEventListener('devicemotion', onDeviceMotion);
      setPedometerUI();
      toast('已關閉前景計步感應', '');
      return;
    }
    if (typeof window.DeviceMotionEvent === 'undefined') {
      SFX.err();
      toast('此瀏覽器或裝置不支援動態感應計步', 'danger');
      return;
    }
    try {
      const DME = window.DeviceMotionEvent as unknown as DeviceMotionEventiOS;
      // iOS 13+ Safari 需要明確點擊授權
      if (typeof DME.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') {
          SFX.err();
          toast('未授權動態感應權限，未能啟用室內計步', 'danger');
          return;
        }
      }
      pedometerOn = true;
      gravBaseline = 9.8;
      window.addEventListener('devicemotion', onDeviceMotion, { passive: true });
      setPedometerUI();
      toast('前景計步已啟動！保持頁面開啟步行或輕晃即可累積鍛造動能', 'success');
    } catch (_) {
      SFX.err();
      toast('無法啟動動態感應（請確認以 HTTPS 手機瀏覽器開啟）', 'danger');
    }
  });

  // GPS / 模擬模式切換
  const modeToggleBtn = document.getElementById('mode-toggle-btn');
  const dpadWrap = document.getElementById('dpad-wrap');
  const gpsPill = document.getElementById('gps-status-pill');

  const applyMapModeUI = () => {
    dpadWrap?.classList.toggle('hidden', !State.simMode);
    gpsPill?.classList.toggle('active', !State.simMode);
    if (modeToggleBtn) {
      modeToggleBtn.textContent = State.simMode ? '🕹 模擬模式' : '🛰 GPS 模式';
      modeToggleBtn.classList.toggle('amber', State.simMode);
      modeToggleBtn.classList.toggle('success', !State.simMode);
    }
  };

  modeToggleBtn?.addEventListener('click', () => {
    SFX.unlock();
    State.simMode = !State.simMode;
    applyMapModeUI();

    if (!State.simMode) {
      if (!navigator.geolocation) {
        if (gpsPill) {
          gpsPill.classList.add('warn');
          gpsPill.textContent = '⚠ 瀏覽器不支援 GPS';
        }
        toast('此裝置不支援 Geolocation，請切回模擬模式', 'danger');
        return;
      }
      if (gpsPill) {
        gpsPill.classList.remove('warn');
        gpsPill.textContent = '🛰 等待 GPS 定位訊號…';
      }
      State.gpsWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          const dLat = pos.coords.latitude - State.playerPos.lat;
          const dLng = pos.coords.longitude - State.playerPos.lng;
          const degDist = Math.hypot(dLat, dLng);
          if (degDist > 0.000015) {
            State.targetHeading = Math.atan2(-dLat, dLng);
            const meters = degDist * 111000;
            if (meters < 150) { // 過濾異常跳點
              addWalkingSteps(meters / 0.75);
            }
          }
          State.playerPos.lat = pos.coords.latitude;
          State.playerPos.lng = pos.coords.longitude;
          if (gpsPill) {
            gpsPill.classList.remove('warn');
            gpsPill.textContent = '🛰 GPS 追蹤中 · 移動自動掃描';
          }
          autoScanAtPlayer(false);
          updateMapHUD();
        },
        () => {
          if (gpsPill) {
            gpsPill.classList.add('warn');
            gpsPill.textContent = '⚠ 未取得 GPS 權限';
          }
          toast('無法取得 GPS 定位（可能未授權），可隨時切回模擬模式測試', 'danger');
        },
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
      );
      toast('已切換至 GPS 模式，移動時將自動掃描周圍迷霧', 'success');
    } else {
      stopGPSWatch();
      toast('已切換至模擬模式，可使用方向鍵測試移動與自動掃描', 'loot');
    }
  });

  // 綁定 D-Pad
  document.querySelectorAll<HTMLElement>('.dpad-btn').forEach(btn => {
    const dir = btn.dataset.dir as keyof typeof moveState | undefined;
    if (!dir) return;
    const start = (e: Event) => { e.preventDefault(); SFX.unlock(); moveState[dir] = true; btn.classList.add('pressed'); };
    const end = (e: Event) => { e.preventDefault(); moveState[dir] = false; btn.classList.remove('pressed'); };
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointerleave', end);
    btn.addEventListener('pointercancel', end);
  });

  window.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'w', 'W'].includes(e.key)) moveState.up = true;
    if (['ArrowDown', 's', 'S'].includes(e.key)) moveState.down = true;
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) moveState.left = true;
    if (['ArrowRight', 'd', 'D'].includes(e.key)) moveState.right = true;
  });
  window.addEventListener('keyup', (e) => {
    if (['ArrowUp', 'w', 'W'].includes(e.key)) moveState.up = false;
    if (['ArrowDown', 's', 'S'].includes(e.key)) moveState.down = false;
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) moveState.left = false;
    if (['ArrowRight', 'd', 'D'].includes(e.key)) moveState.right = false;
  });

  // 綁定地圖縮放按鈕與事件可點擊範圍控制面板
  setMapZoom(mapZoom);
  setMapPitch(mapPitch);
  setMapYaw(mapYaw);
  document.getElementById('yaw-reset-btn')?.addEventListener('click', (e) => {
    e.stopPropagation(); SFX.unlock(); SFX.click();
    setMapYaw(0);
  });
  // 桌面版：Shift + 滾輪 / Q、E 旋轉地圖
  window.addEventListener('keydown', (e) => {
    if (State.activeTab !== 'explore') return;
    if (e.key === 'q' || e.key === 'Q') setMapYaw(mapYaw - Math.PI / 12);
    if (e.key === 'e' || e.key === 'E') setMapYaw(mapYaw + Math.PI / 12);
  });
  document.getElementById('tilt-up-btn')?.addEventListener('click', (e) => {
    e.stopPropagation(); SFX.unlock(); SFX.click();
    setMapPitch(mapPitch + MAP_PITCH_STEP);
  });
  document.getElementById('tilt-down-btn')?.addEventListener('click', (e) => {
    e.stopPropagation(); SFX.unlock(); SFX.click();
    setMapPitch(mapPitch - MAP_PITCH_STEP);
  });
  document.getElementById('tilt-readout')?.addEventListener('click', (e) => {
    e.stopPropagation(); SFX.unlock(); SFX.click();
    setMapPitch(MAP_PITCH_DEFAULT);
  });
  setPoiHitRadius(poiHitRadiusCss);

  document.getElementById('zoom-in-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    setMapZoom(mapZoom + MAP_ZOOM_STEP);
  });
  document.getElementById('zoom-out-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    setMapZoom(mapZoom - MAP_ZOOM_STEP);
  });
  document.getElementById('zoom-reset-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    setMapZoom(1.0);
  });

  const hitboxToggleBtn = document.getElementById('hitbox-toggle-btn');
  const hitboxPanel = document.getElementById('map-hitbox-panel');
  const hitboxSlider = document.getElementById('hitbox-radius-slider') as HTMLInputElement | null;
  const hitboxPreviewToggle = document.getElementById('hitbox-preview-toggle') as HTMLInputElement | null;

  if (hitboxSlider) {
    hitboxSlider.value = String(poiHitRadiusCss);
    hitboxSlider.addEventListener('input', () => {
      setPoiHitRadius(Number(hitboxSlider.value));
    });
  }
  if (hitboxPreviewToggle) {
    hitboxPreviewToggle.checked = showHitboxPreview;
    hitboxPreviewToggle.addEventListener('change', () => {
      showHitboxPreview = hitboxPreviewToggle.checked;
    });
  }
  hitboxToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    const isHidden = hitboxPanel?.classList.toggle('hidden');
    hitboxToggleBtn.classList.toggle('active', !isHidden);
  });

  // 滑鼠滾輪縮放（桌面版）
  mapCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? MAP_ZOOM_STEP : -MAP_ZOOM_STEP;
    setMapZoom(mapZoom + delta);
  }, { passive: false });

  // 雙指捏合縮放（手機版）
  mapCanvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      isPinching = true;
      const [t0, t1] = [e.touches[0], e.touches[1]];
      lastPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      lastPinchAngle = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);
    }
  }, { passive: true });
  mapCanvas.addEventListener('touchmove', (e) => {
    if (isPinching && e.touches.length === 2) {
      e.preventDefault();
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      if (lastPinchDist > 10) {
        const ratio = dist / lastPinchDist;
        setMapZoom(mapZoom * ratio);
      }
      lastPinchDist = dist;
      // 兩指轉動 → 旋轉地圖
      const ang = Math.atan2(t1.clientY - t0.clientY, t1.clientX - t0.clientX);
      let dA = ang - lastPinchAngle;
      while (dA > Math.PI) dA -= Math.PI * 2;
      while (dA < -Math.PI) dA += Math.PI * 2;
      lastPinchAngle = ang;
      if (dist > 30) setMapYaw(mapYaw + dA);
    }
  }, { passive: false });
  mapCanvas.addEventListener('touchend', (e) => {
    if (isPinching && e.touches.length < 2) {
      isPinching = false;
      lastPinchDist = 0;
      suppressClickUntil = Date.now() + 260;
    }
  }, { passive: true });

  // 地圖點擊採集 / 進入戰鬥（以 CSS 像素半徑判定，重疊時優先選最近嘅物件）
  mapCanvas.addEventListener('pointerdown', (e) => {
    if (isPinching || Date.now() < suppressClickUntil) return;
    SFX.unlock();
    const rect = mapCanvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    let hitItem: ScreenObject | null = null;
    let bestDist = poiHitRadiusCss;
    for (const item of screenObjectsCache) {
      const d = Math.hypot(clickX - item.cssX, clickY - item.cssY);
      if (d <= bestDist) {
        bestDist = d;
        hitItem = item;
      }
    }
    if (!hitItem) return;

    const item = hitItem;
    const curHex = worldToHex(State.playerPos.lat, State.playerPos.lng);
    const hexDist = hexDistance(curHex.q, curHex.r, item.obj.q, item.obj.r);
    if (hexDist > INTERACT_HEX_RANGE) {
      SFX.err();
      toast(`距離過遠（${hexDist} 格），需移動至 ${INTERACT_HEX_RANGE} 格範圍內先可互動`, 'danger');
      return;
    }
    {
      {
        const sensorLv = getTechLv('ruin_sensor');
        const STATION_CD_MS = Math.max(6, 20 - sensorLv * 4) * 60 * 1000;
        if (item.obj.type === 'ruin') {
          State.mapObjects = State.mapObjects.filter(o => o.id !== item.obj.id);
          State.missionStats.ruins += 1;
          SFX.pickup();
          // 廢墟掉落機率：2 件 10%、1 件 30%、金幣 30%、鍛造動能 30%
          const dropRoll = Math.random();
          let msg = '';
          if (dropRoll < 0.10 + sensorLv * 0.05) {
            const dropped: string[] = [];
            for (let k = 0; k < 2; k++) {
              const p = rollRandomPart(false);
              addPart(p.id, 1);
              dropped.push(`[${RARITY_META[p.rarity].label}]${p.name}`);
            }
            msg = `探索廢墟（大獎！2 件零件）：${dropped.join('、')}`;
          } else if (dropRoll < 0.40 + sensorLv * 0.05) {
            const p = rollRandomPart(false);
            addPart(p.id, 1);
            msg = `探索廢墟（1 件零件）：[${RARITY_META[p.rarity].label}]${p.name}`;
          } else if (dropRoll < 0.70) {
            const coinGain = 50 + Math.floor(Math.random() * 80);
            State.coins += coinGain;
            msg = `探索廢墟：獲得 🪙 ${coinGain} 金幣`;
          } else {
            const stepGain = 120 + Math.floor(Math.random() * 140);
            addWalkingSteps(stepGain);
            msg = `探索廢墟：獲得 👣 +${stepGain} 步鍛造動能`;
          }
          toast(msg, 'loot');
          if (Math.random() < 0.03) {
            addCrewCandidate('廢墟獲救');
          }
          updateTopHUD();
          updateMapHUD();
          Hooks.scheduleAutoSave('ruin');
        } else if (item.obj.type === 'station') {
          const elapsed = Date.now() - (item.obj.lastUsedAt || 0);
          if (elapsed < STATION_CD_MS) {
            const leftSec = Math.ceil((STATION_CD_MS - elapsed) / 1000);
            const mm = String(Math.floor(leftSec / 60)).padStart(2, '0');
            const ss = String(leftSec % 60).padStart(2, '0');
            SFX.err();
            toast(`補給站冷卻中：需再等 ${mm}:${ss}`, 'danger');
            return;
          }
          item.obj.lastUsedAt = Date.now();
          State.missionStats.stations += 1;
          const eGain = 80;
          State.energy = Math.min(400, State.energy + eGain);
          State.crew.forEach(c => { c.hp = Math.min(100, c.hp + 34); });
          let repairedCnt = 0;
          [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot].forEach(u => {
            const cur = u.hpRatio === undefined ? 1 : u.hpRatio;
            if (cur < 0.999) {
              repairedCnt++;
              u.hpRatio = Math.min(1.0, cur + (1 / 3) + sensorLv * 0.10);
            }
          });
          renderCrewPortraits();
          SFX.shield();
          toast(`補給站完成：能量 +${eGain} ⚡、船員 +34%${repairedCnt ? `、${repairedCnt} 單位回復約 1/3 血量` : '（艦隊已滿血）'}（20 分鐘冷卻）`, 'success');
          updateTopHUD();
          updateMapHUD();
          Hooks.scheduleAutoSave('station');
        } else if (item.obj.type === 'enemy') {
          const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
          const readyCount = allUnits.filter(u => (u.hpRatio === undefined ? 1 : u.hpRatio) > 0.005).length;
          if (readyCount === 0) {
            SFX.err();
            toast('所有艦艇均已受損停擺！請前往綠色「補給站」維修或等待自動修復', 'danger');
            return;
          }
          // 實戰消耗 15 能量
          const cost = getTechLv('step_overflow') > 0 ? 8 : 15;
          if (State.energy < cost) {
            SFX.err();
            toast(`能量不足（出戰需要 ${cost} ⚡），請前往補給站或等待隨時間回復`, 'danger');
            return;
          }
          State.energy -= cost;
          updateTopHUD();
          toast(`艦隊出擊（${readyCount} 單位可戰）！消耗 ${cost} ⚡ 能量`, '');
          Hooks.startBattle({ mode: 'explore', useMaxPreset: false, sourceObjId: item.obj.id, level: item.obj.level });
        }
        return;
      }
    }
  });

  // 脈衝掃描
  document.getElementById('scan-btn')?.addEventListener('click', () => {
    SFX.unlock();
    const radarLv = getTechLv('radar_amp');
    const scanCost = Math.max(8, 20 - radarLv * 4);
    if (State.energy < scanCost) {
      SFX.err();
      toast(`能量不足（需要 ${scanCost} ⚡）`, 'danger');
      return;
    }
    State.energy -= scanCost;
    const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
    let revealed = 0;
    const outerChance = Math.min(0.95, 0.45 + radarLv * 0.15);
    hexNeighbors(cur.q, cur.r).forEach(n => {
      if (revealHex(n.q, n.r)) revealed++;
      hexNeighbors(n.q, n.r).forEach(n2 => {
        if (Math.random() < outerChance && revealHex(n2.q, n2.r)) revealed++;
      });
    });
    SFX.shield();
    State.radarPulse = 1.0;
    toast(revealed > 0 ? `超頻廣域掃描額外點亮 ${revealed} 個星域` : '遠距離星域已完全掃描', 'success');
    updateTopHUD();
    updateMapHUD();
    Hooks.scheduleAutoSave('scan');
  });

  document.getElementById('quick-battle-btn')?.addEventListener('click', () => {
    SFX.unlock();
    Hooks.startBattle({ mode: 'sim', useMaxPreset: true });
  });
}
