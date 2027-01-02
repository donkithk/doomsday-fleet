import { formatSocketText } from '../data/crystals';
import { RARITY_META, rollRandomPart } from '../data/parts';
import {
  RAID_INTERACT_HEX_RANGE,
  RAID_OFFSCREEN_INDICATOR_MAX_HEX,
  RAID_PRECURSOR_WINDOW_MS,
  RAID_SPAWN_WINDOW_MS,
  RAID_TIER_SPECS,
  getCurrentRaidWindowIdx,
  getRegionalRaidSeeds
} from '../data/raids';
import { addCrewCandidate, renderCrewPortraits } from '../systems/crew';
import { gameIconHtml } from '../systems/icons';
import { buildUnitVisualFromLoadOut, drawUnit3D } from '../systems/models3d';
import {
  OUTPOST_INTERACT_HEX_RANGE,
  OUTPOST_RELOCATE_COST,
  createOutpost,
  distanceToOutpostHexes,
  drawOutpostCitadel3D,
  formatDurationMs,
  getDamagedUnitCount,
  getOutpostCenterWorld,
  getOutpostFootprint,
  getOutpostMoveLeftMs,
  getOutpostRepairLeftMs,
  isHexOccupiedByOutpost,
  relocateOutpost,
  renameOutpost,
  repairFleetAtOutpost,
  validateOutpostPlacement
} from '../systems/outpost';
import {
  distanceToRaidHexes,
  drawRaidBoss3D,
  getNearestVisibleRaid,
  getRaidCenterWorld,
  getRaidFootprint,
  getRaidTimeLeftMs,
  getUnclaimedDefeatedRaids,
  isRaidVisibleOnMap,
  loadRaidsLocal,
  openRaidModal,
  refreshRaidStatusLocal,
  summonTestRaidBoss,
  syncNearbyRaids
} from '../systems/raid';
import { SFX } from '../systems/sfx';
import {
  HEX_METERS,
  Hooks,
  State,
  addPart,
  addWalkingSteps,
  checkAutoTechLevelUp,
  computeUnitStats,
  formatHexDistance,
  getOutpostLimit,
  getTechLv,
  loadOutpostsLocal
} from '../systems/state';
import { toast, updateTopHUD } from '../systems/ui';
import type { MapObject, OutpostState, RaidBossState } from '../types';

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

interface ScreenOutpost {
  outpost: OutpostState;
  cssX: number;
  cssY: number;
  hitR: number;
}

interface ScreenRaid {
  raid: RaidBossState;
  cssX: number;
  cssY: number;
  hitR: number;
}

const PIXEL_SCALE = 3; // 1/3 低解析度像素渲染
const HEX_SIZE = 18;
const ORIGIN_LAT = 22.3027;
const ORIGIN_LNG = 114.1772;
const METERS_PER_DEG_LAT = 111320;
const METERS_PER_DEG_LNG = METERS_PER_DEG_LAT * Math.cos(ORIGIN_LAT * Math.PI / 180);
const HEX_WORLD_SPACING = Math.sqrt(3) * HEX_SIZE;
const WORLD_SCALE_LAT = HEX_WORLD_SPACING * METERS_PER_DEG_LAT / HEX_METERS;
const WORLD_SCALE_LNG = HEX_WORLD_SPACING * METERS_PER_DEG_LNG / HEX_METERS;

const MAP_ZOOM_MIN = 0.5;
const MAP_ZOOM_MAX = 2.5;
const MAP_ZOOM_STEP = 0.25;
const MAP_ZOOM_STORAGE_KEY = 'df_map_zoom';

const POI_HIT_RADIUS_MIN = 10;
const POI_HIT_RADIUS_MAX = 60;
const POI_HIT_RADIUS_DEFAULT = 16;
const POI_HIT_STORAGE_KEY = 'df_poi_hit_radius';
let previewBossWarningMs: number | null = null;
let lastPrecursorUpdateAt = 0;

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
  if (el) el.textContent = `N ${Math.round(mapYaw * 180 / Math.PI)}°`;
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
let screenOutpostsCache: ScreenOutpost[] = [];
let screenRaidsCache: ScreenRaid[] = [];
let outpostPlaceMode: {
  active: boolean;
  relocateId: string | null;
  anchorQ: number;
  anchorR: number;
  dragging: boolean;
  dragPointerId: number | null;
  dragOffsetQ: number;
  dragOffsetR: number;
} = {
  active: false,
  relocateId: null,
  anchorQ: 0,
  anchorR: 0,
  dragging: false,
  dragPointerId: null,
  dragOffsetQ: 0.5,
  dragOffsetR: 0.5
};
let selectedOutpostModalId: string | null = null;
let outpostModalTimer: ReturnType<typeof setInterval> | null = null;
let mapW = 120;
let mapH = 180;
let mapLoopId: number | null = null;

const moveState = { up: false, down: false, left: false, right: false };
let moveIntervalId: ReturnType<typeof setInterval> | null = null;

// 前景加速度計室內計步感應 (DeviceMotionEvent)
let pedometerOn = false;
let lastStepAt = 0;
let gravBaseline: number | null = null;
let smoothMag: number | null = null;
let stepStreak = 0;
let motionActivePrev = false;
let pedometerEventsReceived = 0;
let pedometerSessionSteps = 0;
let pedometerSensorMode: 'none' | 'gravity' | 'linear' = 'none';
let pedometerHealthTimer: ReturnType<typeof setTimeout> | null = null;
let lastStepGpsPos: { lat: number; lng: number } | null = null;

interface DeviceMotionEventiOS extends DeviceMotionEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

// 簡易六角網格座標系統 (模擬 H3 解析度層級，每格中心距 ≈ 50 米真實距離)
export function worldToHex(lat: number, lng: number): { q: number; r: number } {
  const x = (lng - ORIGIN_LNG) * WORLD_SCALE_LNG;
  const y = (ORIGIN_LAT - lat) * WORLD_SCALE_LAT;
  const q = (Math.sqrt(3) / 3 * x - 1 / 3 * y) / HEX_SIZE;
  const r = (2 / 3 * y) / HEX_SIZE;
  return axialRound(q, r);
}

export function hexToWorld(q: number, r: number): { lat: number; lng: number } {
  const x = HEX_SIZE * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
  const y = HEX_SIZE * (3 / 2 * r);
  return {
    lat: ORIGIN_LAT - y / WORLD_SCALE_LAT,
    lng: ORIGIN_LNG + x / WORLD_SCALE_LNG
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

function getHexesWithinRadius(q: number, r: number, radius: number): Array<{ q: number; r: number }> {
  const out: Array<{ q: number; r: number }> = [];
  for (let dr = -radius; dr <= radius; dr++) {
    for (let dq = -radius; dq <= radius; dq++) {
      const nq = q + dq;
      const nr = r + dr;
      if (hexDistance(q, r, nq, nr) <= radius) out.push({ q: nq, r: nr });
    }
  }
  return out;
}

function getPassiveRadarRadius(): number {
  // 依據主艦艦橋鎖定/雷達性能決定自動掃描半徑（預設 3 格，高 ECM 艦橋 4 格；已較舊版 +2 格）
  const cap = State.fleet.capital[0];
  if (!cap) return 2;
  const st = computeUnitStats('capital', cap.loadOut, cap.loadOutMeta);
  return st.ecm >= 30 ? 4 : 3;
}

export function revealHex(q: number, r: number, quiet = false): boolean {
  const k = hexKey(q, r);
  if (State.exploredHexes.has(k)) return false;
  State.exploredHexes.add(k);
  State.missionStats.explored = State.exploredHexes.size;
  if (!quiet) checkAutoTechLevelUp();

  // 機率生成物資殘骸或未知生物雷達點（避開原點及玩家駐點 2×2 佔地）
  const h = hash2(q + 31, r - 17);
  const w = hexToWorld(q, r);
  if (!(q === 0 && r === 0) && !isHexOccupiedByOutpost(q, r)) {
    if (h > 0.945) {
      // 敵人出現率再減半 (~5.5%)
      State.mapObjects.push({
        id: 'obj_' + k + '_e',
        type: 'enemy',
        q, r,
        lat: w.lat + (hash2(q, r) - 0.5) * 0.0005,
        lng: w.lng + (hash2(r, q) - 0.5) * 0.0005,
        level: 1 + Math.floor(Math.hypot(q, r) * 0.45)
      });
    } else if (h > 0.885) {
      // 廢墟出現率再減半 (~6%)
      State.mapObjects.push({
        id: 'obj_' + k + '_s',
        type: 'ruin',
        q, r,
        lat: w.lat + (hash2(q + 3, r) - 0.5) * 0.0005,
        lng: w.lng + (hash2(r + 5, q) - 0.5) * 0.0005,
        metal: 25 + Math.floor(Math.random() * 45),
        energy: 15 + Math.floor(Math.random() * 35)
      });
    } else if (h > 0.835) {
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
    // 迷霧探索獎勵已整合至「星際成就與里程碑」，更新頂部 HUD 與成就紅點
    updateTopHUD();
  }
  return true;
}

function revealOutpostArea(q: number, r: number): void {
  const cells = getOutpostFootprint(q, r);
  for (const c of cells) {
    revealHex(c.q, c.r, true);
    hexNeighbors(c.q, c.r).forEach(n => revealHex(n.q, n.r, true));
  }
}

export function autoScanAtPlayer(quiet = false): number {
  const h = worldToHex(State.playerPos.lat, State.playerPos.lng);
  let newly = 0;
  const rad = getPassiveRadarRadius();
  for (const cell of getHexesWithinRadius(h.q, h.r, rad)) {
    if (revealHex(cell.q, cell.r, quiet)) newly++;
  }
  if (newly > 0 && !quiet) {
    State.radarPulse = 1.0;
  }
  return newly;
}

export function initMapWorld(): void {
  if (State.outposts.length === 0) {
    loadOutpostsLocal();
  }
  loadRaidsLocal();
  State.outposts.forEach(op => revealOutpostArea(op.q, op.r));
  for (const cell of getHexesWithinRadius(0, 0, getPassiveRadarRadius())) {
    revealHex(cell.q, cell.r, true);
  }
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
  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  void syncNearbyRaids(cur.q, cur.r, true);
  updateMapHUD();
}

function isAnchorInPlaceRange(curQ: number, curR: number, anchorQ: number, anchorR: number): boolean {
  let minD = Infinity;
  let maxD = 0;
  for (const cell of getOutpostFootprint(anchorQ, anchorR)) {
    const d = hexDistance(curQ, curR, cell.q, cell.r);
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  return minD <= INTERACT_HEX_RANGE && maxD <= OUTPOST_INTERACT_HEX_RANGE;
}

function clampAnchorToPlaceRange(curQ: number, curR: number, targetQ: number, targetR: number): { q: number; r: number } {
  if (isAnchorInPlaceRange(curQ, curR, targetQ, targetR)) {
    return { q: targetQ, r: targetR };
  }
  let bestQ = curQ;
  let bestR = curR;
  let bestDist = Infinity;
  for (let dr = -OUTPOST_INTERACT_HEX_RANGE; dr <= OUTPOST_INTERACT_HEX_RANGE; dr++) {
    for (let dq = -OUTPOST_INTERACT_HEX_RANGE; dq <= OUTPOST_INTERACT_HEX_RANGE; dq++) {
      const cq = curQ + dq;
      const cr = curR + dr;
      if (!isAnchorInPlaceRange(curQ, curR, cq, cr)) continue;
      const d = Math.hypot(cq - targetQ, cr - targetR);
      if (d < bestDist) {
        bestDist = d;
        bestQ = cq;
        bestR = cr;
      }
    }
  }
  return { q: bestQ, r: bestR };
}

function findBestInitialAnchor(curQ: number, curR: number, excludeOutpostId?: string): { q: number; r: number } {
  if (validateOutpostPlacement(curQ, curR, excludeOutpostId).ok) {
    return { q: curQ, r: curR };
  }
  let bestQ = curQ;
  let bestR = curR;
  let bestScore = Infinity;
  for (let dr = -OUTPOST_INTERACT_HEX_RANGE; dr <= OUTPOST_INTERACT_HEX_RANGE; dr++) {
    for (let dq = -OUTPOST_INTERACT_HEX_RANGE; dq <= OUTPOST_INTERACT_HEX_RANGE; dq++) {
      const cq = curQ + dq;
      const cr = curR + dr;
      if (!isAnchorInPlaceRange(curQ, curR, cq, cr)) continue;
      if (!validateOutpostPlacement(cq, cr, excludeOutpostId).ok) continue;
      const score = Math.hypot(dq + 0.5, dr + 0.5);
      if (score < bestScore) {
        bestScore = score;
        bestQ = cq;
        bestR = cr;
      }
    }
  }
  return { q: bestQ, r: bestR };
}

function screenCssToAxial(cssX: number, cssY: number): { qf: number; rf: number } | null {
  const ov = document.getElementById('map-ship-overlay') as HTMLCanvasElement | null;
  const rect = mapCanvas.getBoundingClientRect();
  const W = (ov && ov.width) ? ov.width : rect.width;
  const H = (ov && ov.height) ? ov.height : rect.height;
  if (!W || !H) return null;

  const pitchRad = mapPitch * Math.PI / 180;
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);
  const D = H * 0.9;
  const cx = W / 2;
  const cy = H / 2 + H * 0.1 * sinP;

  const uy = cssY - cy;
  const denomY = cosP + (uy * sinP) / D;
  if (denomY < 0.15) return null;
  const dy = uy / denomY;
  const denom = 1 - (dy * sinP) / D;
  if (denom < 0.35 || denom > 3.6) return null;
  const dx = (cssX - cx) * denom;

  const yawC = Math.cos(mapYaw);
  const yawS = Math.sin(mapYaw);
  const ddx = dx * yawC + dy * yawS;
  const ddy = -dx * yawS + dy * yawC;

  const px = (State.playerPos.lng - ORIGIN_LNG) * WORLD_SCALE_LNG;
  const py = (ORIGIN_LAT - State.playerPos.lat) * WORLD_SCALE_LAT;
  const wx = px + ddx / mapZoom;
  const wy = py + ddy / mapZoom;

  const qf = (Math.sqrt(3) / 3 * wx - wy / 3) / HEX_SIZE;
  const rf = (2 / 3 * wy) / HEX_SIZE;
  return { qf, rf };
}

function updateOutpostPlaceBar(anchorQ: number, anchorR: number): void {
  const bar = document.getElementById('outpost-place-bar');
  if (!bar) return;
  if (!outpostPlaceMode.active) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const isRelocate = !!outpostPlaceMode.relocateId;
  const titleEl = document.getElementById('outpost-place-title');
  const statusEl = document.getElementById('outpost-place-status');
  const nameInput = document.getElementById('outpost-place-name') as HTMLInputElement | null;
  const confirmBtn = document.getElementById('outpost-place-confirm') as HTMLButtonElement | null;

  if (titleEl) {
    titleEl.textContent = isRelocate
      ? `🚚 遷址預覽（2×2 格 · 耗 ${OUTPOST_RELOCATE_COST.metal}金屬+${OUTPOST_RELOCATE_COST.coins}金幣）`
      : (State.outposts.length === 0
        ? '🏰 建立駐點預覽（2×2 格 · 首次免費）'
        : `🏰 建立第 ${State.outposts.length + 1} 駐點預覽（2×2 格）`);
  }
  if (nameInput) {
    nameInput.style.display = isRelocate ? 'none' : '';
  }

  const check = validateOutpostPlacement(anchorQ, anchorR, outpostPlaceMode.relocateId || undefined);
  const canAfford = !isRelocate || (State.metal >= OUTPOST_RELOCATE_COST.metal && State.coins >= OUTPOST_RELOCATE_COST.coins);
  if (statusEl) {
    if (!check.ok) {
      statusEl.textContent = `⚠ 無法設於此處：${check.reason}（可拖拉綠色四格改位）`;
      statusEl.classList.add('invalid');
    } else if (!canAfford) {
      statusEl.textContent = `⚠ 資源不足（需 ${OUTPOST_RELOCATE_COST.metal} 金屬 + ${OUTPOST_RELOCATE_COST.coins} 金幣）`;
      statusEl.classList.add('invalid');
    } else {
      statusEl.textContent = `✓ 可建立（錨點 ${anchorQ}, ${anchorR}）· 拖拉或點擊範圍內格仔微調位置`;
      statusEl.classList.remove('invalid');
    }
  }
  if (confirmBtn) {
    confirmBtn.disabled = !check.ok || !canAfford;
    confirmBtn.textContent = isRelocate ? '✓ 確認遷址' : '✓ 確認建立駐點';
  }
}

function getRaidPrecursorMsLeft(nowMs = Date.now()): number | null {
  if (previewBossWarningMs !== null) return previewBossWarningMs;
  const nextWindowMs = (getCurrentRaidWindowIdx(nowMs) + 1) * RAID_SPAWN_WINDOW_MS;
  const msLeft = nextWindowMs - nowMs;
  if (msLeft > 0 && msLeft <= RAID_PRECURSOR_WINDOW_MS) return msLeft;
  return null;
}

function updateRaidPrecursorBanner(nowMs = Date.now()): void {
  const banner = document.getElementById('raid-precursor-banner');
  const minsEl = document.getElementById('raid-precursor-mins');
  if (!banner) return;
  const msLeft = getRaidPrecursorMsLeft(nowMs);
  if (msLeft === null) {
    banner.classList.add('hidden');
    return;
  }
  const mins = Math.max(1, Math.ceil(msLeft / 60000));
  if (minsEl) minsEl.textContent = String(mins);
  banner.classList.remove('hidden');
}

export function updateMapHUD(): void {
  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const gpsEl = document.getElementById('gps-readout');
  const hexEl = document.getElementById('hex-readout');
  const secEl = document.getElementById('sector-readout');
  const salEl = document.getElementById('salvage-count');
  const eneEl = document.getElementById('enemy-count');
  const stEl = document.getElementById('station-count');
  const opBtn = document.getElementById('outpost-btn');

  if (gpsEl) gpsEl.textContent = `${State.playerPos.lat.toFixed(4)}, ${State.playerPos.lng.toFixed(4)}`;
  if (hexEl) hexEl.textContent = String(State.exploredHexes.size);
  if (secEl) secEl.textContent = `H3-${88400 + cur.q * 7 + cur.r * 13}`;
  if (salEl) salEl.textContent = String(State.mapObjects.filter(o => o.type === 'ruin').length);
  if (eneEl) eneEl.textContent = String(State.mapObjects.filter(o => o.type === 'enemy').length);
  if (stEl) stEl.textContent = String(State.mapObjects.filter(o => o.type === 'station').length);
  updateRaidPrecursorBanner();

  if (opBtn) {
    const limit = getOutpostLimit();
    opBtn.classList.remove('outpost-btn-ready');
    if (limit <= 0) {
      opBtn.innerHTML = `${gameIconHtml('outpost', 16)} 駐點 (科技T2)`;
    } else if (State.outposts.length === 0) {
      opBtn.innerHTML = `${gameIconHtml('outpost', 16)} 建立駐點`;
      opBtn.classList.add('outpost-btn-ready');
    } else {
      const anyReadyInRange = State.outposts.some(op =>
        distanceToOutpostHexes(cur.q, cur.r, op) <= OUTPOST_INTERACT_HEX_RANGE && getOutpostRepairLeftMs(op) === 0
      );
      opBtn.innerHTML = anyReadyInRange
        ? `${gameIconHtml('outpost', 16)} 駐點 · 可修復`
        : `${gameIconHtml('outpost', 16)} 駐點 (${State.outposts.length}/${limit})`;
      if (anyReadyInRange) opBtn.classList.add('outpost-btn-ready');
    }
  }
  const raidBtn = document.getElementById('raid-summon-btn');
  if (raidBtn) {
    const unclaimed = getUnclaimedDefeatedRaids();
    raidBtn.classList.toggle('has-reward', unclaimed.length > 0);
    if (unclaimed.length > 0) {
      raidBtn.style.display = '';
      raidBtn.innerHTML = `${gameIconHtml('raid', 16)} 領取討伐獎勵 (${unclaimed.length})`;
    } else {
      const activeNearby = getNearestVisibleRaid(cur.q, cur.r);
      if (activeNearby) {
        const leftTxt = activeNearby.status === 'dormant' ? '10:00' : formatDurationMs(getRaidTimeLeftMs(activeNearby)).replace(' ', '');
        raidBtn.style.display = '';
        raidBtn.innerHTML = `${gameIconHtml('raid', 16)} 討伐戰情 (${leftTxt})`;
      } else {
        raidBtn.style.display = 'none';
      }
    }
  }
  void syncNearbyRaids(cur.q, cur.r);
  if (outpostPlaceMode.active) {
    const clamped = clampAnchorToPlaceRange(cur.q, cur.r, outpostPlaceMode.anchorQ, outpostPlaceMode.anchorR);
    outpostPlaceMode.anchorQ = clamped.q;
    outpostPlaceMode.anchorR = clamped.r;
    updateOutpostPlaceBar(outpostPlaceMode.anchorQ, outpostPlaceMode.anchorR);
  }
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

function drawMapPlayerFlagship(ctx: CanvasRenderingContext2D, cx: number, cy: number, t: number, hiRes = false, pitch = 0, yaw = 0): void {
  const pr = pitch * Math.PI / 180;
  const k = Math.max(0.35, Math.cos(pr));

  // 1. 地面雷達掃描波（貼在六角格地面上）
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, k);
  const sweep = (t * 0.75) % 1;
  const zoomFactor = Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, mapZoom));
  const sweepR = ((hiRes ? 11 : 4) + Math.round(sweep * (hiRes ? 41 : 15))) * zoomFactor;
  ctx.strokeStyle = `rgba(0, 229, 255, ${(1 - sweep) * 0.5})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, sweepR, 0, Math.PI * 2);
  ctx.stroke();
  if (State.radarPulse > 0) {
    ctx.strokeStyle = `rgba(56, 242, 141, ${State.radarPulse * 0.85})`;
    ctx.beginPath();
    ctx.arc(0, 0, ((hiRes ? 17 : 7) + Math.round((1 - State.radarPulse) * (hiRes ? 59 : 21))) * zoomFactor, 0, Math.PI * 2);
    ctx.stroke();
    State.radarPulse = Math.max(0, State.radarPulse - 0.03);
  }
  ctx.restore();

  // 2. 平滑插值轉向至目標角度
  let diff = State.targetHeading - State.playerHeading;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  State.playerHeading += diff * 0.22;

  // 3. 共用模組化 3D 主艦渲染（縮至現有約 7 成，大幅減少誤觸，並隨縮放與換裝即時更新造型）
  const flagship = State.fleet.capital[0];
  const visual = buildUnitVisualFromLoadOut('capital', flagship?.loadOut);
  const shipScale = (hiRes ? 0.53 : 0.24) * zoomFactor;
  drawUnit3D(ctx, cx, cy, visual, 'ally', {
    pitch,
    yaw,
    heading: State.playerHeading,
    scale: shipScale,
    perspectiveD: (hiRes ? 250 : 120) * Math.max(0.6, zoomFactor),
    t,
    hover: 4.2 + Math.sin(t * 2.4) * 0.8,
    showShadow: true,
    detail: hiRes ? 'high' : 'low',
    strokeWidth: (hiRes ? 0.50 : 0.30) * Math.max(0.65, Math.min(1.3, zoomFactor)),
  });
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

  const px = (State.playerPos.lng - ORIGIN_LNG) * WORLD_SCALE_LNG;
  const py = (ORIGIN_LAT - State.playerPos.lat) * WORLD_SCALE_LAT;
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

  // ── 3.5. 玩家駐點 2×2 專屬甲板底座 & 選址預覽高亮 ──
  const drawProjectedHex = (q: number, r: number, fill: string, stroke: string, lineW = 1.5) => {
    const hwx = HEX_SIZE * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
    const hwy = HEX_SIZE * (1.5 * r);
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 6; i++) {
      const ang = Math.PI / 180 * (60 * i - 30);
      const p = proj(hwx + (HEX_SIZE - 0.5) * Math.cos(ang), hwy + (HEX_SIZE - 0.5) * Math.sin(ang));
      if (!p) return;
      pts.push(p);
    }
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 6; i++) c.lineTo(pts[i].x, pts[i].y);
    c.closePath();
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = stroke;
    c.lineWidth = lineW;
    c.stroke();
  };

  for (const op of State.outposts) {
    const inRange = distanceToOutpostHexes(curHex.q, curHex.r, op) <= OUTPOST_INTERACT_HEX_RANGE;
    const ready = getOutpostRepairLeftMs(op) === 0;
    const fill = inRange
      ? (ready ? 'rgba(0, 229, 255, 0.22)' : 'rgba(255, 190, 59, 0.16)')
      : 'rgba(0, 229, 255, 0.10)';
    const stroke = ready ? 'rgba(245, 197, 66, 0.92)' : 'rgba(0, 229, 255, 0.65)';
    for (const cell of getOutpostFootprint(op.q, op.r)) {
      drawProjectedHex(cell.q, cell.r, fill, stroke, 1.8);
    }
  }

  // ── 3.6. 合作 Raid Boss 4 格（2×2）警戒能量底座（僅已探索迷霧可見）──
  const raidPulse = 0.5 + 0.5 * Math.sin(t * 4.2);
  const nowMs = Date.now();
  for (const raid of State.raidBosses) {
    refreshRaidStatusLocal(raid, nowMs);
    if (!isRaidVisibleOnMap(raid)) continue;
    const inRange = distanceToRaidHexes(curHex.q, curHex.r, raid) <= RAID_INTERACT_HEX_RANGE;
    const defeated = raid.status === 'defeated';
    const fill = defeated
      ? `rgba(56, 242, 141, ${0.14 + raidPulse * 0.1})`
      : (inRange
        ? `rgba(255, 45, 105, ${0.20 + raidPulse * 0.14})`
        : `rgba(180, 70, 255, ${0.12 + raidPulse * 0.08})`);
    const stroke = defeated
      ? 'rgba(56, 242, 141, 0.88)'
      : (inRange ? '#ff3b5c' : 'rgba(199, 125, 255, 0.72)');
    for (const cell of getRaidFootprint(raid.q, raid.r)) {
      drawProjectedHex(cell.q, cell.r, fill, stroke, 2.0);
    }
  }

  if (outpostPlaceMode.active) {
    // 淡淡標示可選範圍（3 格內）令玩家一眼睇清可拖拉區域
    for (let dr = -OUTPOST_INTERACT_HEX_RANGE; dr <= OUTPOST_INTERACT_HEX_RANGE; dr++) {
      for (let dq = -OUTPOST_INTERACT_HEX_RANGE; dq <= OUTPOST_INTERACT_HEX_RANGE; dq++) {
        const hq = curHex.q + dq;
        const hr = curHex.r + dr;
        const d = hexDistance(curHex.q, curHex.r, hq, hr);
        if (d > OUTPOST_INTERACT_HEX_RANGE) continue;
        drawProjectedHex(
          hq,
          hr,
          'rgba(56, 242, 141, 0.04)',
          d === OUTPOST_INTERACT_HEX_RANGE ? 'rgba(56, 242, 141, 0.36)' : 'rgba(56, 242, 141, 0.14)',
          d === OUTPOST_INTERACT_HEX_RANGE ? 1.4 : 0.8
        );
      }
    }

    const aq = outpostPlaceMode.anchorQ;
    const ar = outpostPlaceMode.anchorR;
    const previewCheck = validateOutpostPlacement(aq, ar, outpostPlaceMode.relocateId || undefined);
    const pulse = 0.5 + 0.5 * Math.sin(t * 5);
    for (const cell of getOutpostFootprint(aq, ar)) {
      const blocked = previewCheck.blockedKeys.has(`${cell.q},${cell.r}`);
      drawProjectedHex(
        cell.q,
        cell.r,
        blocked ? `rgba(255, 59, 92, ${0.28 + pulse * 0.18})` : `rgba(56, 242, 141, ${0.24 + pulse * 0.18})`,
        blocked ? '#ff3b5c' : '#38f28d',
        2.4
      );
    }

    // 2×2 中心顯示拖拉提示標記
    const pCenter = getOutpostCenterWorld(aq, ar, HEX_SIZE);
    const pc = proj(pCenter.wx, pCenter.wy);
    if (pc) {
      const lbl = outpostPlaceMode.dragging ? '✥ 拖拉中…' : '✥ 拖拉選位';
      c.save();
      c.font = 'bold 10px monospace';
      const tw = c.measureText(lbl).width;
      c.fillStyle = 'rgba(4, 14, 30, 0.86)';
      c.strokeStyle = previewCheck.ok ? '#38f28d' : '#ff3b5c';
      c.lineWidth = 1.2;
      c.fillRect(pc.x - tw / 2 - 6, pc.y - 10, tw + 12, 20);
      c.strokeRect(pc.x - tw / 2 - 6, pc.y - 10, tw + 12, 20);
      c.fillStyle = previewCheck.ok ? '#b8ffd6' : '#ffb4c2';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(lbl, pc.x, pc.y + 0.5);
      c.restore();
    }
  }

  // ── 4. POI 精靈、玩家駐點 3D 要塞與合作 Raid Boss（遠 → 近排序）──
  const screenObjects: ScreenObject[] = [];
  const screenOutposts: ScreenOutpost[] = [];
  const screenRaids: ScreenRaid[] = [];
  type RenderSpriteItem =
    | { kind: 'poi'; obj: typeof State.mapObjects[number]; x: number; y: number; s: number; inRange: boolean }
    | { kind: 'outpost'; op: OutpostState; x: number; y: number; s: number; inRange: boolean; ready: boolean; repairLeftMs: number }
    | { kind: 'raid'; raid: RaidBossState; x: number; y: number; s: number; inRange: boolean };

  const drawList: RenderSpriteItem[] = [];
  for (const obj of State.mapObjects) {
    if (!State.exploredHexes.has(hexKey(obj.q, obj.r))) continue;
    const owx = HEX_SIZE * (Math.sqrt(3) * obj.q + Math.sqrt(3) / 2 * obj.r);
    const owy = HEX_SIZE * (3 / 2 * obj.r);
    const p = proj(owx, owy);
    if (!p || p.x < -60 || p.x > W + 60 || p.y < -80 || p.y > H + 60) continue;
    drawList.push({ kind: 'poi', obj, x: p.x, y: p.y, s: p.s, inRange: hexDistance(curHex.q, curHex.r, obj.q, obj.r) <= INTERACT_HEX_RANGE });
  }

  const offscreenOutposts: Array<{ op: OutpostState; dx: number; dy: number; distHex: number }> = [];
  for (const op of State.outposts) {
    const center = getOutpostCenterWorld(op.q, op.r, HEX_SIZE);
    const p = proj(center.wx, center.wy);
    const distHex = distanceToOutpostHexes(curHex.q, curHex.r, op);
    const inRange = distHex <= OUTPOST_INTERACT_HEX_RANGE;
    const repairLeftMs = getOutpostRepairLeftMs(op, nowMs);
    const ready = repairLeftMs === 0;
    if (p && p.x >= -70 && p.x <= W + 70 && p.y >= -90 && p.y <= H + 70) {
      drawList.push({ kind: 'outpost', op, x: p.x, y: p.y, s: p.s, inRange, ready, repairLeftMs });
    } else {
      const ddx = (center.wx - px) * yawC - (center.wy - py) * yawS;
      const ddy = (center.wx - px) * yawS + (center.wy - py) * yawC;
      offscreenOutposts.push({ op, dx: ddx, dy: ddy, distHex });
    }
  }

  const offscreenRaids: Array<{ raid: RaidBossState; dx: number; dy: number; distHex: number }> = [];
  for (const raid of State.raidBosses) {
    if (!isRaidVisibleOnMap(raid)) continue;
    const center = getRaidCenterWorld(raid.q, raid.r, HEX_SIZE);
    const p = proj(center.wx, center.wy);
    const distHex = distanceToRaidHexes(curHex.q, curHex.r, raid);
    const inRange = distHex <= RAID_INTERACT_HEX_RANGE;
    if (p && p.x >= -80 && p.x <= W + 80 && p.y >= -100 && p.y <= H + 80) {
      drawList.push({ kind: 'raid', raid, x: p.x, y: p.y, s: p.s, inRange });
    } else if (distHex <= RAID_OFFSCREEN_INDICATOR_MAX_HEX || (raid.status === 'defeated' && raid.myDamage > 0 && !raid.claimed)) {
      const ddx = (center.wx - px) * yawC - (center.wy - py) * yawS;
      const ddy = (center.wx - px) * yawS + (center.wy - py) * yawC;
      offscreenRaids.push({ raid, dx: ddx, dy: ddy, distHex });
    }
  }

  drawList.sort((a, b) => a.y - b.y);
  const sizeBase = Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, z)) * 0.52;
  for (const d of drawList) {
    const u = sizeBase * d.s;
    if (d.kind === 'outpost') {
      drawOutpostCitadel3D(c, d.x, d.y, u, t, mapPitch, mapYaw, {
        ready: d.ready,
        inRange: d.inRange,
        name: d.op.name,
        repairLeftMs: d.repairLeftMs,
      });
      screenOutposts.push({
        outpost: d.op,
        cssX: d.x,
        cssY: d.y - 10 * u,
        hitR: Math.max(Math.min(poiHitRadiusCss, 20), 22 * u),
      });
      continue;
    }
    if (d.kind === 'raid') {
      drawRaidBoss3D(c, d.x, d.y, u, t, mapPitch, mapYaw, d.raid, d.inRange);
      screenRaids.push({
        raid: d.raid,
        cssX: d.x,
        cssY: d.y - 12 * u,
        hitR: Math.max(Math.min(poiHitRadiusCss, 28), 32 * u),
      });
      continue;
    }
    const { obj } = d;
    const shRy = 6 * u * Math.max(0.4, cosP);
    c.save();
    if (!d.inRange) c.globalAlpha = 0.45;
    if (obj.type === 'ruin') {
      drawGroundShadow(c, d.x, d.y, 13 * u, shRy, 'rgba(0,0,0,0.45)');
      drawRuinSprite(c, d.x, d.y, u, t);
    } else if (obj.type === 'station') {
      const ready = (nowMs - (obj.lastUsedAt || 0)) >= 20 * 60 * 1000;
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
  screenOutpostsCache = screenOutposts;
  screenRaidsCache = screenRaids;

  // ── 4.5. Boss 出現前 30 分鐘：動態黑紅色黑洞奇異點預告 ──
  const preMs = getRaidPrecursorMsLeft(nowMs);
  if (nowMs - lastPrecursorUpdateAt >= 1000) {
    lastPrecursorUpdateAt = nowMs;
    updateRaidPrecursorBanner(nowMs);
  }
  if (preMs !== null) {
    const preMins = Math.max(1, Math.ceil(preMs / 60000));
    const nextWinMs = (getCurrentRaidWindowIdx(nowMs) + 1) * RAID_SPAWN_WINDOW_MS;
    const nextSeeds = getRegionalRaidSeeds(curHex.q, curHex.r, nextWinMs);
    const drawSingularity = (sx: number, sy: number, u: number) => {
      c.save();
      c.translate(sx, sy);
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.6);
      const outerR = (26 + pulse * 5) * u;
      // 黑紅色外層暈光
      const glow = c.createRadialGradient(0, 0, 2 * u, 0, 0, outerR * 1.4);
      glow.addColorStop(0, 'rgba(0,0,0,0.96)');
      glow.addColorStop(0.32, 'rgba(130,6,26,0.78)');
      glow.addColorStop(0.62, 'rgba(255,34,70,0.34)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = glow;
      c.beginPath();
      c.arc(0, 0, outerR * 1.4, 0, Math.PI * 2);
      c.fill();

      // 傾斜黑紅吸積盤漩渦
      c.save();
      c.scale(1, Math.max(0.42, cosP * 0.72));
      for (let i = 0; i < 3; i++) {
        c.save();
        c.rotate(t * (1.8 + i * 0.55) + i * 2.09);
        c.strokeStyle = i === 0 ? 'rgba(255,59,92,0.9)' : (i === 1 ? 'rgba(180,12,38,0.85)' : 'rgba(255,140,155,0.65)');
        c.lineWidth = Math.max(1.2, (2.6 - i * 0.5) * u);
        c.beginPath();
        c.arc(0, 0, (14 + i * 5) * u, 0, Math.PI * 1.35);
        c.stroke();
        c.restore();
      }
      c.restore();

      // 中心純黑事件視界
      const coreR = (8.5 + pulse * 0.8) * u;
      c.fillStyle = '#000000';
      c.beginPath();
      c.arc(0, 0, coreR, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#ff2a4b';
      c.lineWidth = Math.max(1, 1.6 * u);
      c.stroke();

      // 預告倒數標籤
      const tag = `危機來臨 · ${preMins}分`;
      c.font = `bold ${Math.max(9, Math.round(10 * Math.max(0.85, u * 1.3)))}px monospace`;
      const tw = c.measureText(tag).width;
      const ty = -outerR * 0.78 - 10;
      c.fillStyle = 'rgba(14, 0, 5, 0.88)';
      c.strokeStyle = 'rgba(255, 42, 75, 0.88)';
      c.lineWidth = 1;
      c.fillRect(-tw / 2 - 5, ty - 7, tw + 10, 14);
      c.strokeRect(-tw / 2 - 5, ty - 7, tw + 10, 14);
      c.fillStyle = '#ffd1da';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(tag, 0, ty + 0.5);
      c.restore();
    };

    let drawnCount = 0;
    for (const s of nextSeeds) {
      const explored = getRaidFootprint(s.q, s.r).some(cell => State.exploredHexes.has(`${cell.q},${cell.r}`));
      if (!explored && previewBossWarningMs === null) continue;
      const center = getRaidCenterWorld(s.q, s.r, HEX_SIZE);
      const p = proj(center.wx, center.wy);
      if (p && p.x >= -70 && p.x <= W + 70 && p.y >= -80 && p.y <= H + 70) {
        drawSingularity(p.x, p.y - 8 * sizeBase * p.s, Math.max(0.55, sizeBase * p.s));
        drawnCount++;
      }
    }
    // 若開啟預覽模式而附近未有剛巧落入畫面嘅種子格，於主艦上方偏右上展示一顆奇異點方便預覽
    if (previewBossWarningMs !== null && drawnCount === 0) {
      const demo = proj(px + HEX_SIZE * 2.2, py - HEX_SIZE * 1.6);
      if (demo) drawSingularity(demo.x, demo.y - 10, Math.max(0.75, sizeBase * demo.s * 1.25));
    }
  }

  // 駐點與 20 格內已發現 Raid Boss 在畫面外時，於邊緣顯示方位指示標記（自動微調防重疊）
  const placedBadges: Array<{ x: number; y: number; w: number; h: number }> = [];
  const placeBadgePos = (
    ix: number,
    baseIy: number,
    bw: number,
    bh: number,
    padTop: number,
    padBot: number
  ): number => {
    const minY = padTop;
    const maxY = Math.max(padTop, H - padBot);
    const overlaps = (y: number) => placedBadges.some(b =>
      Math.abs(ix - b.x) < (bw + b.w) * 0.5 + 4 && Math.abs(y - b.y) < (bh + b.h) * 0.5 + 3
    );
    let iy = Math.max(minY, Math.min(maxY, baseIy));
    if (overlaps(iy)) {
      const step = bh + 4;
      for (let k = 1; k <= 12; k++) {
        const up = iy - k * step;
        if (up >= minY && !overlaps(up)) { iy = up; break; }
        const down = iy + k * step;
        if (down <= maxY && !overlaps(down)) { iy = down; break; }
      }
    }
    placedBadges.push({ x: ix, y: iy, w: bw, h: bh });
    return iy;
  };

  for (const off of offscreenOutposts) {
    const ang = Math.atan2(off.dy, off.dx);
    const padX = 56;
    const padTop = 76;
    const maxRx = Math.max(40, W / 2 - padX);
    const ix = cx + Math.cos(ang) * maxRx;
    const padBot = Math.min(H * 0.42, ix > cx ? 255 : 185);
    const maxRy = Math.max(40, Math.min(cy - padTop, H - padBot - cy));
    const rawIy = cy + Math.sin(ang) * maxRy;
    const label = `🏰 ${formatHexDistance(off.distHex)}`;
    c.save();
    c.font = 'bold 10px monospace';
    const tw = c.measureText(label).width;
    const bw = tw + 12;
    const bh = 18;
    const iy = placeBadgePos(ix, rawIy, bw, bh, padTop, padBot);
    c.fillStyle = 'rgba(5, 14, 32, 0.88)';
    c.strokeStyle = '#f5c542';
    c.lineWidth = 1.2;
    c.fillRect(ix - bw / 2, iy - bh / 2, bw, bh);
    c.strokeRect(ix - bw / 2, iy - bh / 2, bw, bh);
    c.fillStyle = '#ffeb99';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(label, ix, iy);
    c.restore();
  }
  offscreenRaids.sort((a, b) => a.distHex - b.distHex);
  for (const off of offscreenRaids) {
    const ang = Math.atan2(off.dy, off.dx);
    const padX = 62;
    const padTop = 76;
    const maxRx = Math.max(40, W / 2 - padX);
    const ix = cx + Math.cos(ang) * maxRx;
    const padBot = Math.min(H * 0.42, ix > cx ? 255 : 185);
    const maxRy = Math.max(40, Math.min(cy - padTop, H - padBot - cy));
    const rawIy = cy + Math.sin(ang) * maxRy;
    const spec = RAID_TIER_SPECS[off.raid.tier];
    const isDefeatedLoot = off.raid.status === 'defeated';
    const label = isDefeatedLoot
      ? `🎁 領獎 ${formatHexDistance(off.distHex)}`
      : `👹${spec.stars} ${formatHexDistance(off.distHex)}`;
    c.save();
    c.font = 'bold 10px monospace';
    const tw = c.measureText(label).width;
    const bw = tw + 12;
    const bh = 18;
    const iy = placeBadgePos(ix, rawIy, bw, bh, padTop, padBot);
    c.fillStyle = isDefeatedLoot ? 'rgba(6, 30, 22, 0.94)' : 'rgba(26, 7, 36, 0.92)';
    c.strokeStyle = isDefeatedLoot ? '#ffbe3b' : spec.color;
    c.lineWidth = 1.3;
    c.fillRect(ix - bw / 2, iy - bh / 2, bw, bh);
    c.strokeRect(ix - bw / 2, iy - bh / 2, bw, bh);
    c.fillStyle = isDefeatedLoot ? '#ffe27a' : spec.color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(label, ix, iy);
    c.restore();
  }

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
    for (const opItem of screenOutposts) {
      const inRange = distanceToOutpostHexes(curHex.q, curHex.r, opItem.outpost) <= OUTPOST_INTERACT_HEX_RANGE;
      c.strokeStyle = inRange ? 'rgba(245, 197, 66, 0.9)' : 'rgba(140, 160, 185, 0.45)';
      c.fillStyle = inRange ? 'rgba(0, 229, 255, 0.10)' : 'rgba(140, 160, 185, 0.05)';
      c.beginPath();
      c.arc(opItem.cssX, opItem.cssY, opItem.hitR, 0, Math.PI * 2);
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

function updatePedometerStatusDom(): void {
  const el = document.getElementById('set-pedo-status');
  if (!el) return;
  if (!pedometerOn) {
    el.innerHTML = '手機感應步行累積鍛造動能：<b>已關閉</b>';
  } else if (pedometerEventsReceived === 0) {
    el.innerHTML = '已開啟 · <b style="color:#ffbe3b">等待感應器訊號…</b>（本次 <b>0</b> 步）';
  } else {
    el.innerHTML = `已開啟 · <b style="color:#38f28d">感應正常</b>（本次已計 <b>${pedometerSessionSteps}</b> 步）`;
  }
}

function readValidAccel(v: DeviceMotionEventAcceleration | null | undefined): { x: number; y: number; z: number } | null {
  if (!v) return null;
  if (typeof v.x !== 'number' || typeof v.y !== 'number' || typeof v.z !== 'number') return null;
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return null;
  return { x: v.x, y: v.y, z: v.z };
}

function onDeviceMotion(e: DeviceMotionEvent): void {
  if (!pedometerOn) return;
  const withGrav = readValidAccel(e.accelerationIncludingGravity);
  const linear = !withGrav ? readValidAccel(e.acceleration) : null;
  const vec = withGrav || linear;
  if (!vec) return;

  const isFirstEvent = pedometerEventsReceived === 0;
  pedometerEventsReceived += 1;
  pedometerSensorMode = withGrav ? 'gravity' : 'linear';
  if (isFirstEvent) updatePedometerStatusDom();

  const rawMag = Math.hypot(vec.x, vec.y, vec.z);
  // 短時間平滑濾波，濾走單幀雜訊、篤螢幕或輕微手震
  smoothMag = smoothMag === null ? rawMag : (smoothMag * 0.72 + rawMag * 0.28);

  let delta = 0;
  if (withGrav) {
    // 慢速低通濾波追蹤重力基準（60Hz 下時間常數約 1.1s，避免步行波峰拉高基準）
    const nextBase = gravBaseline === null ? smoothMag : (gravBaseline * 0.985 + smoothMag * 0.015);
    gravBaseline = nextBase;
    delta = smoothMag - nextBase;
  } else {
    // 純線性加速度（已扣重力）
    delta = smoothMag;
  }

  const now = Date.now();
  const triggerThreshold = withGrav ? 1.45 : 1.5;
  const resetThreshold = withGrav ? 0.5 : 0.55;
  // 波峰觸發：冷卻 380ms（約上限 2.6 步/秒），並要求 1.4 秒內連續 2 步節奏確認，避免拎起或轉動手機誤計步
  if (delta > triggerThreshold && !motionActivePrev && (now - lastStepAt > 380)) {
    motionActivePrev = true;
    const withinCadence = lastStepAt > 0 && (now - lastStepAt <= 1400);
    lastStepAt = now;
    if (withinCadence) {
      stepStreak += 1;
      const credit = stepStreak === 2 ? 2 : 1;
      pedometerSessionSteps += credit;
      addWalkingSteps(credit);
      updatePedometerStatusDom();
    } else {
      // 孤立單次晃動先暫存 1 步，等下一步於 1.4 秒內確認係真步行先一併計入
      stepStreak = 1;
    }
  } else if (delta < resetThreshold) {
    motionActivePrev = false;
  }
}

function stopGPSWatch(): void {
  if (State.gpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(State.gpsWatchId);
    State.gpsWatchId = null;
  }
  lastStepGpsPos = null;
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
    const stepLat = 3.4 / WORLD_SCALE_LAT;
    const stepLng = 3.4 / WORLD_SCALE_LNG;
    let dx = 0, dy = 0;
    if (moveState.up)    { State.playerPos.lat += stepLat; dy -= 1; }
    if (moveState.down)  { State.playerPos.lat -= stepLat; dy += 1; }
    if (moveState.left)  { State.playerPos.lng -= stepLng; dx -= 1; }
    if (moveState.right) { State.playerPos.lng += stepLng; dx += 1; }
    if (dx !== 0 || dy !== 0) {
      State.targetHeading = Math.atan2(dy, dx);
      addWalkingSteps(28); // 模擬移動同步累積鍛造動能步數
      autoScanAtPlayer(false);
      updateMapHUD();
    }
  }, 50);

  togglePedometerImpl = async (): Promise<boolean> => {
    if (pedometerOn) {
      SFX.unlock();
      pedometerOn = false;
      motionActivePrev = false;
      stepStreak = 0;
      smoothMag = null;
      if (pedometerHealthTimer !== null) {
        clearTimeout(pedometerHealthTimer);
        pedometerHealthTimer = null;
      }
      window.removeEventListener('devicemotion', onDeviceMotion);
      toast('已關閉前景計步感應', '');
      updatePedometerStatusDom();
      return false;
    }
    if (typeof window.DeviceMotionEvent === 'undefined') {
      SFX.unlock();
      SFX.err();
      toast('此瀏覽器或裝置不支援動態感應計步', 'danger');
      return false;
    }
    try {
      // iOS Safari 嚴格要求 requestPermission 必須在用戶點擊手勢最前面呼叫
      const DME = window.DeviceMotionEvent as unknown as DeviceMotionEventiOS;
      if (typeof DME.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') {
          SFX.unlock();
          SFX.err();
          toast('未授權動態感應權限，未能啟用室內計步', 'danger');
          return false;
        }
      }
      SFX.unlock();
      pedometerOn = true;
      gravBaseline = null;
      smoothMag = null;
      stepStreak = 0;
      motionActivePrev = false;
      lastStepAt = 0;
      pedometerEventsReceived = 0;
      pedometerSessionSteps = 0;
      pedometerSensorMode = 'none';
      window.removeEventListener('devicemotion', onDeviceMotion);
      window.addEventListener('devicemotion', onDeviceMotion, { passive: true });
      if (pedometerHealthTimer !== null) clearTimeout(pedometerHealthTimer);
      pedometerHealthTimer = setTimeout(() => {
        pedometerHealthTimer = null;
        if (pedometerOn && pedometerEventsReceived === 0) {
          toast('⚠ 尚未收到動態感應訊號（請確認使用 HTTPS 手機瀏覽器且未封鎖動態權限，或切換至 GPS 模式步行）', 'danger');
          updatePedometerStatusDom();
        }
      }, 3000);
      toast('前景計步已啟動！保持頁面開啟步行或輕晃即可累積鍛造動能', 'success');
      updatePedometerStatusDom();
      return true;
    } catch (_) {
      SFX.unlock();
      SFX.err();
      toast('無法啟動動態感應（請確認以 HTTPS 手機瀏覽器開啟）', 'danger');
      return false;
    }
  };

  // GPS / 模擬模式切換
  const dpadWrap = document.getElementById('dpad-wrap');
  const gpsPill = document.getElementById('gps-status-pill');

  const applyMapModeUI = () => {
    dpadWrap?.classList.toggle('hidden', !State.simMode);
    gpsPill?.classList.toggle('active', !State.simMode);
  };
  applyMapModeUI();

  toggleMapSimModeImpl = () => {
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
      lastStepGpsPos = null;
      State.gpsWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const dLat = lat - State.playerPos.lat;
          const dLng = lng - State.playerPos.lng;
          if (Math.hypot(dLat, dLng) > 0.000008) {
            State.targetHeading = Math.atan2(-dLat, dLng);
          }

          // 以獨立步數錨點累積 GPS 移動距離（避免慢行每秒 <1.7m 時被重設而永遠計唔到步）
          if (!lastStepGpsPos) {
            lastStepGpsPos = { lat, lng };
          } else {
            const cosLat = Math.cos(lat * Math.PI / 180);
            const dLatM = (lat - lastStepGpsPos.lat) * 111132;
            const dLngM = (lng - lastStepGpsPos.lng) * 111320 * cosLat;
            const meters = Math.hypot(dLatM, dLngM);
            if (meters >= 2.0) {
              if (meters < 180) {
                addWalkingSteps(meters / 0.72);
              }
              lastStepGpsPos = { lat, lng };
            }
          }

          State.playerPos.lat = lat;
          State.playerPos.lng = lng;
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
          toast('無法取得 GPS 定位（可能未授權），可隨時於設定切回模擬模式', 'danger');
        },
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
      );
      toast('已切換至 GPS 模式，移動時將自動掃描周圍迷霧', 'success');
    } else {
      stopGPSWatch();
      toast('已切換至模擬模式，可使用方向鍵測試移動與自動掃描', 'loot');
    }
  };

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
  document.getElementById('raid-precursor-banner')?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    const msLeft = getRaidPrecursorMsLeft();
    if (msLeft !== null) {
      toast(`黑洞奇異點凝聚中！預計 ${formatDurationMs(msLeft)} 後異星 Boss 降臨星域`, 'danger');
    }
  });
  (window as unknown as Record<string, unknown>).__previewBossWarning = (mins: number | null) => {
    previewBossWarningMs = mins === null ? null : Math.max(1, mins) * 60000;
    updateRaidPrecursorBanner();
  };

  document.getElementById('map-legend-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    SFX.unlock();
    SFX.click();
    const panel = document.getElementById('map-legend-panel');
    const btn = e.currentTarget as HTMLButtonElement | null;
    if (!panel) return;
    const isCollapsed = panel.classList.toggle('collapsed');
    if (btn) {
      btn.setAttribute('aria-expanded', String(!isCollapsed));
      btn.textContent = isCollapsed ? 'ⓘ 圖例' : '✕ 收起圖例';
    }
  });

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
      outpostPlaceMode.dragging = false;
      outpostPlaceMode.dragPointerId = null;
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

  // 駐點 2×2 選址拖拉移動（單指拖拉／點擊可選範圍內格仔）
  mapCanvas.addEventListener('pointermove', (e) => {
    if (!outpostPlaceMode.active || !outpostPlaceMode.dragging || isPinching) return;
    if (outpostPlaceMode.dragPointerId !== null && e.pointerId !== outpostPlaceMode.dragPointerId) return;
    const rect = mapCanvas.getBoundingClientRect();
    const axial = screenCssToAxial(e.clientX - rect.left, e.clientY - rect.top);
    if (!axial) return;
    const curHex = worldToHex(State.playerPos.lat, State.playerPos.lng);
    const desired = axialRound(axial.qf - outpostPlaceMode.dragOffsetQ, axial.rf - outpostPlaceMode.dragOffsetR);
    const clamped = clampAnchorToPlaceRange(curHex.q, curHex.r, desired.q, desired.r);
    if (clamped.q !== outpostPlaceMode.anchorQ || clamped.r !== outpostPlaceMode.anchorR) {
      outpostPlaceMode.anchorQ = clamped.q;
      outpostPlaceMode.anchorR = clamped.r;
      updateOutpostPlaceBar(clamped.q, clamped.r);
    }
  });
  const endOutpostDrag = (e: PointerEvent) => {
    if (outpostPlaceMode.dragPointerId !== null && e.pointerId !== outpostPlaceMode.dragPointerId) return;
    outpostPlaceMode.dragging = false;
    outpostPlaceMode.dragPointerId = null;
  };
  mapCanvas.addEventListener('pointerup', endOutpostDrag);
  mapCanvas.addEventListener('pointercancel', endOutpostDrag);

  // 地圖點擊採集 / 進入戰鬥 / 開啟駐點 / 駐點拖拉選址
  mapCanvas.addEventListener('pointerdown', (e) => {
    if (isPinching || Date.now() < suppressClickUntil) return;
    SFX.unlock();
    const rect = mapCanvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const curHex = worldToHex(State.playerPos.lat, State.playerPos.lng);

    // 駐點選址模式：支援拖拉綠色四格或點擊範圍內任意格仔
    if (outpostPlaceMode.active) {
      const axial = screenCssToAxial(clickX, clickY);
      if (!axial) return;
      const tappedHex = axialRound(axial.qf, axial.rf);
      const onFootprint = getOutpostFootprint(outpostPlaceMode.anchorQ, outpostPlaceMode.anchorR)
        .some(c => c.q === tappedHex.q && c.r === tappedHex.r);
      if (onFootprint) {
        outpostPlaceMode.dragOffsetQ = axial.qf - outpostPlaceMode.anchorQ;
        outpostPlaceMode.dragOffsetR = axial.rf - outpostPlaceMode.anchorR;
      } else {
        outpostPlaceMode.dragOffsetQ = 0.5;
        outpostPlaceMode.dragOffsetR = 0.5;
        const desired = axialRound(axial.qf - 0.5, axial.rf - 0.5);
        const clamped = clampAnchorToPlaceRange(curHex.q, curHex.r, desired.q, desired.r);
        outpostPlaceMode.anchorQ = clamped.q;
        outpostPlaceMode.anchorR = clamped.r;
        updateOutpostPlaceBar(clamped.q, clamped.r);
      }
      outpostPlaceMode.dragging = true;
      outpostPlaceMode.dragPointerId = e.pointerId;
      try { mapCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      return;
    }

    // 優先檢查是否點到玩家駐點（3 格 / 60km 範圍內可開啟）
    let hitOp: ScreenOutpost | null = null;
    let bestOpDist = Infinity;
    for (const opItem of screenOutpostsCache) {
      const d = Math.hypot(clickX - opItem.cssX, clickY - opItem.cssY);
      if (d <= opItem.hitR && d < bestOpDist) {
        bestOpDist = d;
        hitOp = opItem;
      }
    }
    if (hitOp) {
      const opDist = distanceToOutpostHexes(curHex.q, curHex.r, hitOp.outpost);
      if (opDist > OUTPOST_INTERACT_HEX_RANGE) {
        SFX.err();
        toast(`距離駐點過遠（${opDist} 格 / 約 ${formatHexDistance(opDist)}），需移動至 ${OUTPOST_INTERACT_HEX_RANGE} 格（${formatHexDistance(OUTPOST_INTERACT_HEX_RANGE)}）內方可互動`, 'danger');
        return;
      }
      SFX.click();
      openOutpostModal(hitOp.outpost.id);
      return;
    }

    // 檢查是否點到合作 Raid Boss（須已探索迷霧＋現場 3 格 / 60km 內，已擊破未領獎者則可打開領獎）
    let hitRaid: ScreenRaid | null = null;
    let bestRaidDist = Infinity;
    for (const rItem of screenRaidsCache) {
      const d = Math.hypot(clickX - rItem.cssX, clickY - rItem.cssY);
      if (d <= rItem.hitR && d < bestRaidDist) {
        bestRaidDist = d;
        hitRaid = rItem;
      }
    }
    if (hitRaid) {
      const rDist = distanceToRaidHexes(curHex.q, curHex.r, hitRaid.raid);
      const canRemoteClaim = hitRaid.raid.status === 'defeated' && hitRaid.raid.myDamage > 0 && !hitRaid.raid.claimed;
      if (rDist > RAID_INTERACT_HEX_RANGE && !canRemoteClaim) {
        SFX.err();
        toast(`距離 Raid Boss 過遠（${rDist} 格 / 約 ${formatHexDistance(rDist)}），只限現場 ${RAID_INTERACT_HEX_RANGE} 格（${formatHexDistance(RAID_INTERACT_HEX_RANGE)}）內討伐`, 'danger');
        return;
      }
      SFX.click();
      void openRaidModal(hitRaid.raid.id, curHex.q, curHex.r);
      return;
    }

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
    const hexDist = hexDistance(curHex.q, curHex.r, item.obj.q, item.obj.r);
    if (hexDist > INTERACT_HEX_RANGE) {
      SFX.err();
      toast(`距離過遠（${hexDist} 格 / 約 ${formatHexDistance(hexDist)}），需移動至 ${INTERACT_HEX_RANGE} 格（${formatHexDistance(INTERACT_HEX_RANGE)}）內先可互動`, 'danger');
      return;
    }
    {
      {
        const sensorLv = getTechLv('ruin_sensor');
        const STATION_CD_MS = Math.max(6, 20 - sensorLv * 4) * 60 * 1000;
        if (item.obj.type === 'ruin') {
          State.mapObjects = State.mapObjects.filter(o => o.id !== item.obj.id);
          State.missionStats.ruins += 1;
          checkAutoTechLevelUp();
          SFX.pickup();
          // 廢墟掉落機率：2 件 10%、1 件 30%、金幣 30%、鍛造動能 30%
          const dropRoll = Math.random();
          let msg = '';
          let detailRows = '';
          let epicDualPart: { name: string; socketsText: string } | null = null;
          if (dropRoll < 0.10 + sensorLv * 0.05) {
            const dropped: string[] = [];
            for (let k = 0; k < 2; k++) {
              const p = rollRandomPart(false);
              const [inst] = addPart(p.id, 1);
              const sk = formatSocketText(inst);
              if (p.rarity === 'epic' && inst && inst.sockets >= 2) {
                epicDualPart = { name: p.name, socketsText: sk };
              }
              dropped.push(`[${RARITY_META[p.rarity].label}]${p.name}${sk ? ` ${sk}` : ''}`);
              detailRows += `<div style="color:${RARITY_META[p.rarity].color}">📦 [${RARITY_META[p.rarity].label}] ${p.name} ${sk}</div>`;
            }
            msg = `探索廢墟（大獎！2 件零件）：${dropped.join('、')}`;
          } else if (dropRoll < 0.40 + sensorLv * 0.05) {
            const p = rollRandomPart(false);
            const [inst] = addPart(p.id, 1);
            const sk = formatSocketText(inst);
            if (p.rarity === 'epic' && inst && inst.sockets >= 2) {
              epicDualPart = { name: p.name, socketsText: sk };
            }
            msg = `探索廢墟（1 件零件）：[${RARITY_META[p.rarity].label}]${p.name}${sk ? ` ${sk}` : ''}`;
            detailRows = `<div style="color:${RARITY_META[p.rarity].color}">📦 [${RARITY_META[p.rarity].label}] ${p.name} ${sk}</div>`;
          } else if (dropRoll < 0.70) {
            const coinGain = 50 + Math.floor(Math.random() * 80);
            State.coins += coinGain;
            msg = `探索廢墟：獲得 🪙 ${coinGain} 金幣`;
            detailRows = `<div style="color:#ffbe3b">🪙 回收古文明金幣 <b>+${coinGain}</b></div>`;
          } else {
            const stepGain = 120 + Math.floor(Math.random() * 140);
            addWalkingSteps(stepGain);
            msg = `探索廢墟：獲得 👣 +${stepGain} 步鍛造動能`;
            detailRows = `<div style="color:#38f28d">👣 擷取鍛造動能 <b>+${stepGain} 步</b></div>`;
          }
          toast(msg, 'loot');
          const rescued = Math.random() < 0.03 ? addCrewCandidate('廢墟獲救') : null;
          if (rescued) {
            detailRows += `<div style="color:#00e5ff">👨‍🚀 意外營救了一名倖存人員（已加入候補名單）</div>`;
          }
          Hooks.showExploreEvent({
            kind: 'ruin',
            title: '古代殘骸搜刮完成',
            subtitle: '探測機已自星域廢墟回收珍貴物資',
            detailHtml: detailRows
          });
          if (epicDualPart) {
            Hooks.showCelebrateModal({
              kicker: 'LEGENDARY DROP!',
              title: '稀有雙凹槽傳說零件！',
              subtitle: `${epicDualPart.name}（◇◇）`,
              detailHtml: `<div style="color:${RARITY_META.epic.color};font-weight:800">[傳說] ${epicDualPart.name} ${epicDualPart.socketsText}</div><div style="color:#9cb4d4;font-size:10px">極稀有 10% 雙凹槽！可鑲嵌 2 顆技術晶石發揮雙倍強化。</div>`,
              btnLabel: '太正！收下零件'
            });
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
          checkAutoTechLevelUp();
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
          const cdMins = Math.round(STATION_CD_MS / 60000);
          toast(`補給站完成：能量 +${eGain} ⚡、船員 +34%${repairedCnt ? `、${repairedCnt} 單位回復約 1/3 血量` : '（艦隊已滿血）'}（${cdMins} 分鐘冷卻）`, 'success');
          Hooks.showExploreEvent({
            kind: 'station',
            title: '補給站整備完成',
            subtitle: `能量護盾穹頂已為艦隊補能與緊急修補（冷卻 ${cdMins} 分鐘）`,
            detailHtml: `
              <div style="color:#ffbe3b">⚡ 艦隊能量回復 <b>+${eGain}</b>（上限 400）</div>
              <div style="color:#38f28d">👨‍🚀 全員體力回復 <b>+34%</b></div>
              <div style="color:#00e5ff">🛠 ${repairedCnt ? `已修補 <b>${repairedCnt}</b> 艘受損艦艇（約 +${Math.round(((1 / 3) + sensorLv * 0.10) * 100)}% 耐久）` : '艦隊目前全員滿耐久狀態！'}</div>
            `
          });
          updateTopHUD();
          updateMapHUD();
          Hooks.scheduleAutoSave('station');
        } else if (item.obj.type === 'enemy') {
          SFX.click();
          openEnemyConfirmModal(item.obj);
        }
        return;
      }
    }
  });

  // 脈衝掃描（跟隨擴展 +2 格探索半徑）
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
    const baseRad = getPassiveRadarRadius();
    const innerRad = baseRad + 1;
    const outerRad = baseRad + 2;
    let revealed = 0;
    const outerChance = Math.min(0.95, 0.45 + radarLv * 0.15);
    for (const cell of getHexesWithinRadius(cur.q, cur.r, outerRad)) {
      const d = hexDistance(cur.q, cur.r, cell.q, cell.r);
      if (d <= innerRad) {
        if (revealHex(cell.q, cell.r)) revealed++;
      } else if (Math.random() < outerChance) {
        if (revealHex(cell.q, cell.r)) revealed++;
      }
    }
    SFX.shield();
    State.radarPulse = 1.0;
    toast(revealed > 0 ? `超頻廣域掃描額外點亮 ${revealed} 個星域` : '遠距離星域已完全掃描', 'success');
    updateTopHUD();
    updateMapHUD();
    Hooks.scheduleAutoSave('scan');
  });

  // 駐點按鈕與選址預覽控制
  document.getElementById('outpost-btn')?.addEventListener('click', () => {
    SFX.unlock();
    const limit = getOutpostLimit();
    if (limit <= 0) {
      SFX.err();
      toast('請先於「艦隊編組 → 科技」點亮 T2 科技【星域駐點建設】解鎖駐點！', 'danger');
      return;
    }
    SFX.click();
    if (State.outposts.length === 0) {
      enterOutpostPlaceMode(null);
    } else {
      openOutpostModal();
    }
  });

  document.getElementById('outpost-place-cancel')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    exitOutpostPlaceMode();
  });

  document.getElementById('outpost-place-confirm')?.addEventListener('click', () => {
    SFX.unlock();
    const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
    const aq = outpostPlaceMode.anchorQ;
    const ar = outpostPlaceMode.anchorR;
    if (!isAnchorInPlaceRange(cur.q, cur.r, aq, ar)) {
      SFX.err();
      toast('所選位置超出可建立範圍，請拖拉回範圍內', 'danger');
      return;
    }
    const center = hexToWorld(aq, ar);
    if (outpostPlaceMode.relocateId) {
      const res = relocateOutpost(outpostPlaceMode.relocateId, aq, ar, center.lat, center.lng);
      if (!res.ok) {
        SFX.err();
        toast(res.error || '遷址失敗', 'danger');
        return;
      }
      revealOutpostArea(aq, ar);
      SFX.build();
      State.radarPulse = 1.0;
      toast(`🚚 駐點已遷至新星域（消耗 ${OUTPOST_RELOCATE_COST.metal}金屬 + ${OUTPOST_RELOCATE_COST.coins}金幣）`, 'success');
      exitOutpostPlaceMode();
      updateMapHUD();
    } else {
      const check = validateOutpostPlacement(aq, ar);
      if (!check.ok) {
        SFX.err();
        toast(check.reason || '此處無法建立駐點', 'danger');
        return;
      }
      const nameInput = document.getElementById('outpost-place-name') as HTMLInputElement | null;
      const op = createOutpost(aq, ar, center.lat, center.lng, nameInput?.value || '');
      revealOutpostArea(aq, ar);
      SFX.build();
      State.radarPulse = 1.0;
      toast(`🏰 駐點「${op.name}」落成！進入 ${OUTPOST_INTERACT_HEX_RANGE} 格（${formatHexDistance(OUTPOST_INTERACT_HEX_RANGE)}）內即可每 30 分鐘免費全艦隊修復`, 'loot');
      exitOutpostPlaceMode();
      updateMapHUD();
    }
  });

  document.getElementById('outpost-close-btn')?.addEventListener('click', closeOutpostModal);
  document.getElementById('outpost-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeOutpostModal();
  });

  document.getElementById('raid-summon-btn')?.addEventListener('click', async () => {
    SFX.unlock();
    const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
    const unclaimed = getUnclaimedDefeatedRaids();
    if (unclaimed.length > 0) {
      SFX.click();
      void openRaidModal(unclaimed[0].id, cur.q, cur.r);
      return;
    }
    const activeVisible = getNearestVisibleRaid(cur.q, cur.r);
    if (activeVisible) {
      SFX.click();
      void openRaidModal(activeVisible.id, cur.q, cur.r);
      return;
    }
    const boss = await summonTestRaidBoss(cur.q, cur.r);
    const spec = RAID_TIER_SPECS[boss.tier];
    SFX.boom();
    State.radarPulse = 1.0;
    toast(`👹 測試召喚：${spec.stars} ${boss.name}（佔地 4 格 · 限時 10:00）！點擊 Boss 或討伐掣開戰`, 'loot');
    updateMapHUD();
  });

  document.getElementById('quick-battle-btn')?.addEventListener('click', () => {
    SFX.unlock();
    Hooks.startBattle({ mode: 'sim', useMaxPreset: true });
  });

  // 停留在星圖時定期背景同步附近 Raid Boss（確保另一部手機打傷／擊破時即時更新）
  setInterval(() => {
    if (State.activeTab !== 'explore' || Hooks.isBattleActive()) return;
    const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
    void syncNearbyRaids(cur.q, cur.r, false).then(() => updateMapHUD());
  }, 8000);
}

function enterOutpostPlaceMode(relocateId: string | null): void {
  closeOutpostModal();
  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const initAnchor = findBestInitialAnchor(cur.q, cur.r, relocateId || undefined);
  outpostPlaceMode = {
    active: true,
    relocateId,
    anchorQ: initAnchor.q,
    anchorR: initAnchor.r,
    dragging: false,
    dragPointerId: null,
    dragOffsetQ: 0.5,
    dragOffsetR: 0.5
  };
  const nameInput = document.getElementById('outpost-place-name') as HTMLInputElement | null;
  if (nameInput && !relocateId) nameInput.value = '';
  updateOutpostPlaceBar(outpostPlaceMode.anchorQ, outpostPlaceMode.anchorR);
}

function exitOutpostPlaceMode(): void {
  outpostPlaceMode.active = false;
  outpostPlaceMode.relocateId = null;
  outpostPlaceMode.dragging = false;
  outpostPlaceMode.dragPointerId = null;
  document.getElementById('outpost-place-bar')?.classList.add('hidden');
}

function closeOutpostModal(): void {
  const modal = document.getElementById('outpost-modal');
  if (modal) modal.style.display = 'none';
  if (outpostModalTimer !== null) {
    clearInterval(outpostModalTimer);
    outpostModalTimer = null;
  }
}

function openOutpostModal(outpostId?: string): void {
  if (outpostId) {
    selectedOutpostModalId = outpostId;
  } else if (!selectedOutpostModalId || !State.outposts.some(o => o.id === selectedOutpostModalId)) {
    selectedOutpostModalId = State.outposts[0]?.id || null;
  }
  const modal = document.getElementById('outpost-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  renderOutpostModal();
  if (outpostModalTimer !== null) clearInterval(outpostModalTimer);
  outpostModalTimer = setInterval(() => {
    const m = document.getElementById('outpost-modal');
    if (!m || m.style.display === 'none') {
      if (outpostModalTimer !== null) { clearInterval(outpostModalTimer); outpostModalTimer = null; }
      return;
    }
    // 避免打斷玩家輸入新駐點名
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id === 'outpost-rename-input') return;
    renderOutpostModal();
  }, 1000);
}

function renderOutpostModal(): void {
  const body = document.getElementById('outpost-modal-body');
  const titleEl = document.getElementById('outpost-modal-title');
  if (!body) return;

  const limit = getOutpostLimit();
  const op = State.outposts.find(o => o.id === selectedOutpostModalId) || State.outposts[0] || null;
  if (!op) {
    closeOutpostModal();
    return;
  }
  selectedOutpostModalId = op.id;
  if (titleEl) titleEl.textContent = `🏰 ${op.name}（Lv.${op.level}）`;

  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const distHex = distanceToOutpostHexes(cur.q, cur.r, op);
  const inRange = distHex <= OUTPOST_INTERACT_HEX_RANGE;
  const repairLeft = getOutpostRepairLeftMs(op);
  const moveLeft = getOutpostMoveLeftMs(op);
  const damagedCnt = getDamagedUnitCount();
  const totalUnits = State.fleet.capital.length + State.fleet.escort.length + State.fleet.bot.length;
  const interactDist = formatHexDistance(OUTPOST_INTERACT_HEX_RANGE);

  const canRepair = inRange && repairLeft === 0;
  const canRelocate = moveLeft === 0 && State.metal >= OUTPOST_RELOCATE_COST.metal && State.coins >= OUTPOST_RELOCATE_COST.coins;

  const tabsHtml = (State.outposts.length > 1 || State.outposts.length < limit)
    ? `<div class="outpost-tabs">
        ${State.outposts.map(o => `<button class="px-btn ${o.id === op.id ? 'primary' : ''}" data-op-tab="${o.id}" style="padding:4px 8px;font-size:10px">🏰 ${o.name}</button>`).join('')}
        ${State.outposts.length < limit ? `<button class="px-btn" id="outpost-add-new-btn" style="padding:4px 8px;font-size:10px;color:#38f28d">＋ 建立新駐點 (${State.outposts.length}/${limit})</button>` : ''}
      </div>`
    : '';

  body.innerHTML = `
    ${tabsHtml}
    <div class="outpost-summary-box">
      <div class="outpost-summary-row">
        <span>駐點座標（2×2 佔地）</span>
        <b style="color:var(--cyan)">${op.lat.toFixed(4)}, ${op.lng.toFixed(4)}</b>
      </div>
      <div class="outpost-summary-row">
        <span>目前距離（${OUTPOST_INTERACT_HEX_RANGE} 格 / ${interactDist} 內可操作）</span>
        <span class="${inRange ? 'outpost-badge-ok' : 'outpost-badge-far'}">
          ${inRange ? `✓ 範圍內（${distHex} 格 · 約 ${formatHexDistance(distHex)}）` : `✕ 過遠（${distHex} 格 · 約 ${formatHexDistance(distHex)}）`}
        </span>
      </div>
      <div class="outpost-summary-row">
        <span>艦隊狀態</span>
        <span>${damagedCnt > 0 ? `<b style="color:#ffbe3b">${damagedCnt} / ${totalUnits} 艘受損</b>` : `<b style="color:#38f28d">全艦隊完好 (${totalUnits} 艘)</b>`}</span>
      </div>
      <div class="outpost-rename-row">
        <input id="outpost-rename-input" class="acct-input" maxlength="16" value="${op.name.replace(/"/g, '&quot;')}" placeholder="駐點名稱" style="flex:1;padding:4px 7px;font-size:11px">
        <button id="outpost-rename-btn" class="px-btn" style="padding:4px 9px;font-size:10px">改名</button>
      </div>
    </div>

    <div class="outpost-mod-grid">
      <div class="outpost-mod-card active-mod">
        <div class="outpost-mod-head">
          <span>🔧 船塢修復台 Lv.${op.modules?.repair_dock?.lv || 1}</span>
          <span class="outpost-mod-tag live">${repairLeft === 0 ? '就緒' : `冷卻 ${formatDurationMs(repairLeft)}`}</span>
        </div>
        <div class="outpost-mod-desc">每 30 分鐘可免費將全體主艦、副艦及機械人裝甲修復至 100%（各駐點獨立計算冷卻）。</div>
        <button id="outpost-repair-btn" class="px-btn primary" ${canRepair ? '' : 'disabled'} style="padding:7px;font-size:11px">
          ${!inRange ? `需進入 ${OUTPOST_INTERACT_HEX_RANGE} 格（${interactDist}）內方可修復` : (repairLeft > 0 ? `⏳ 修復冷卻中（${formatDurationMs(repairLeft)}）` : '🔧 免費全艦隊 100% 修復')}
        </button>
      </div>

      <div class="outpost-mod-card locked-mod">
        <div class="outpost-mod-head">
          <span>🔬 科研實驗室</span>
          <span class="outpost-mod-tag">日後擴充</span>
        </div>
        <div class="outpost-mod-desc">預留設施槽位：未來支援技術晶石研究、合成與科技加速。</div>
      </div>

      <div class="outpost-mod-card locked-mod">
        <div class="outpost-mod-head">
          <span>⛏ 資源採集陣列 / 星防雷達</span>
          <span class="outpost-mod-tag">日後擴充</span>
        </div>
        <div class="outpost-mod-desc">預留設施槽位：未來支援離線資源產出與區域 Raid 協作支援。</div>
      </div>
    </div>

    <div class="outpost-summary-box">
      <div class="outpost-summary-row">
        <span>駐點遷址（24 小時冷卻）</span>
        <span class="${moveLeft === 0 ? 'outpost-badge-ok' : 'outpost-badge-warn'}">${moveLeft === 0 ? '可遷址' : `剩餘 ${formatDurationMs(moveLeft)}`}</span>
      </div>
      <button id="outpost-relocate-btn" class="px-btn" ${canRelocate ? '' : 'disabled'} style="padding:6px;font-size:10.5px">
        ${moveLeft > 0
          ? `⏳ 遷址冷卻中（${formatDurationMs(moveLeft)}）`
          : `🚚 遷址至此區域（耗 ${OUTPOST_RELOCATE_COST.metal}金屬 + ${OUTPOST_RELOCATE_COST.coins}金幣）`}
      </button>
    </div>
  `;

  body.querySelectorAll<HTMLButtonElement>('[data-op-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.click();
      selectedOutpostModalId = btn.dataset.opTab || null;
      renderOutpostModal();
    });
  });

  document.getElementById('outpost-add-new-btn')?.addEventListener('click', () => {
    SFX.click();
    enterOutpostPlaceMode(null);
  });

  document.getElementById('outpost-rename-btn')?.addEventListener('click', () => {
    SFX.unlock();
    const inp = document.getElementById('outpost-rename-input') as HTMLInputElement | null;
    if (inp && renameOutpost(op.id, inp.value)) {
      SFX.click();
      toast(`已將駐點改名為「${op.name}」`, 'success');
      renderOutpostModal();
      updateMapHUD();
    }
  });

  document.getElementById('outpost-repair-btn')?.addEventListener('click', () => {
    SFX.unlock();
    const curNow = worldToHex(State.playerPos.lat, State.playerPos.lng);
    if (distanceToOutpostHexes(curNow.q, curNow.r, op) > OUTPOST_INTERACT_HEX_RANGE) {
      SFX.err();
      toast(`距離駐點超過 ${OUTPOST_INTERACT_HEX_RANGE} 格（${interactDist}），無法進行修復`, 'danger');
      renderOutpostModal();
      return;
    }
    const res = repairFleetAtOutpost(op.id);
    if (!res.ok) {
      SFX.err();
      toast(res.error || '修復失敗', 'danger');
      return;
    }
    SFX.pickup();
    State.radarPulse = 1.0;
    toast(
      res.repairedCount > 0
        ? `🔧 駐點全艦修復完成！已將 ${res.repairedCount} 艘受損艦艇修復至 100%（冷卻 30 分鐘）`
        : '🔧 駐點完成全面檢修維護，全艦隊處於 100% 最佳狀態（冷卻 30 分鐘）',
      'success'
    );
    renderOutpostModal();
    updateMapHUD();
  });

  document.getElementById('outpost-relocate-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    enterOutpostPlaceMode(op.id);
  });
}

let togglePedometerImpl: () => Promise<boolean> = async () => false;
let toggleMapSimModeImpl: () => void = () => {};

export function isPedometerEnabled(): boolean {
  return pedometerOn;
}

export function getPedometerStatus(): {
  enabled: boolean;
  eventsReceived: number;
  sessionSteps: number;
  sensorMode: 'none' | 'gravity' | 'linear';
} {
  return {
    enabled: pedometerOn,
    eventsReceived: pedometerEventsReceived,
    sessionSteps: pedometerSessionSteps,
    sensorMode: pedometerSensorMode
  };
}

export function togglePedometerMode(): Promise<boolean> {
  return togglePedometerImpl();
}

export function toggleMapSimMode(): void {
  toggleMapSimModeImpl();
}

export async function triggerTestRaidBossSummon(): Promise<void> {
  SFX.unlock();
  const cur = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const boss = await summonTestRaidBoss(cur.q, cur.r);
  const spec = RAID_TIER_SPECS[boss.tier];
  SFX.boom();
  State.radarPulse = 1.0;
  toast(`測試召喚：${spec.stars} ${boss.name}（佔地 4 格 · 限時 10:00）！已切換回星圖`, 'loot');
  updateMapHUD();
}

function evaluateEnemyDifficulty(enemyLevel: number): {
  label: '容易' | '一般' | '困難';
  color: string;
  desc: string;
  eCaps: number;
  eEscs: number;
  eBots: number;
  readyCount: number;
  allyPower: number;
  enemyPower: number;
} {
  const readyAll = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot]
    .filter(u => (u.hpRatio === undefined ? 1 : u.hpRatio) > 0.005);
  const caps = State.fleet.capital.length;
  const escs = State.fleet.escort.length;
  const bots = State.fleet.bot.length;

  let allyPower = 0;
  for (const u of readyAll) {
    const st = computeUnitStats(u.cls, u.loadOut, u.loadOutMeta);
    const ratio = u.hpRatio === undefined ? 1 : u.hpRatio;
    const effHp = st.hp * ratio * (1 + st.armor * 0.018);
    const effDps = (st.damage * st.fireRate + (st.subDamage || 0) * (st.subRate || 0)) * (0.75 + st.accuracy * 0.003);
    allyPower += effHp * 0.35 + effDps * 4.5;
  }

  const scaleMult = 0.85 + (enemyLevel - 1) * 0.22;
  const eCaps = Math.min(2, Math.max(1, Math.floor(caps + (enemyLevel >= 3 ? 1 : 0))));
  const eEscs = Math.min(8, Math.max(2, Math.round(escs * 0.8 + enemyLevel)));
  const eBots = Math.min(18, Math.max(4, Math.round(bots * 0.7 + enemyLevel * 2)));

  const enemyPower =
    eCaps * ((620 * scaleMult * 1.18) * 0.35 + (30 * scaleMult * 0.75 + 14 * 0.4) * 4.5) +
    eEscs * ((150 * scaleMult * 1.07) * 0.35 + (16 * scaleMult * 0.9) * 4.5) +
    eBots * ((42 * scaleMult) * 0.35 + (7 * scaleMult * 1.35) * 4.5);

  const ratio = enemyPower / Math.max(1, allyPower);
  if (readyAll.length === 0 || ratio > 1.18) {
    return {
      label: '困難',
      color: '#ff3b5c',
      desc: readyAll.length === 0 ? '我方無可出擊單位，請先修復' : '敵軍戰力強勁，建議先強化艦隊',
      eCaps, eEscs, eBots,
      readyCount: readyAll.length,
      allyPower: Math.round(allyPower),
      enemyPower: Math.round(enemyPower),
    };
  }
  if (ratio >= 0.78) {
    return {
      label: '一般',
      color: '#ffbe3b',
      desc: '勢均力敵，留意艦艇戰損',
      eCaps, eEscs, eBots,
      readyCount: readyAll.length,
      allyPower: Math.round(allyPower),
      enemyPower: Math.round(enemyPower),
    };
  }
  return {
    label: '容易',
    color: '#38f28d',
    desc: '我方戰力佔優，適合迎擊',
    eCaps, eEscs, eBots,
    readyCount: readyAll.length,
    allyPower: Math.round(allyPower),
    enemyPower: Math.round(enemyPower),
  };
}

function openEnemyConfirmModal(enemyObj: MapObject): void {
  const lv = enemyObj.level || 1;
  const info = evaluateEnemyDifficulty(lv);
  const cost = getTechLv('step_overflow') > 0 ? 8 : 15;
  const canFight = info.readyCount > 0 && State.energy >= cost;

  let modal = document.getElementById('enemy-confirm-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'enemy-confirm-modal';
    modal.className = 'acct-modal-backdrop enemy-confirm-backdrop';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal!.style.display = 'none';
    });
  }

  modal.innerHTML = `
    <div class="enemy-confirm-card" style="border-color:${info.color}">
      <div class="enemy-confirm-head">
        ${gameIconHtml('battle', 26)}
        <div>
          <div class="enemy-confirm-title">遭遇異星艦隊 Lv.${lv}</div>
          <div class="enemy-confirm-sub">母艦 ×${info.eCaps} · 巡洋 ×${info.eEscs} · 蜂群 ×${info.eBots}</div>
        </div>
      </div>

      <div class="enemy-diff-box" style="border-color:${info.color}">
        <div class="enemy-diff-kicker">挑戰難度</div>
        <div class="enemy-diff-label" style="color:${info.color}">${info.label}</div>
        <div class="enemy-diff-desc">${info.desc}</div>
      </div>

      <div class="enemy-confirm-meta">
        <div class="enemy-meta-row"><span>可出擊單位</span><b>${info.readyCount} 艘</b></div>
        <div class="enemy-meta-row"><span>出擊消耗能量</span><b style="color:${State.energy >= cost ? '#ffd166' : '#ff3b5c'}">-${cost} ⚡（目前 ${State.energy}）</b></div>
      </div>

      <div class="enemy-confirm-actions">
        <button type="button" id="enemy-confirm-back" class="px-btn enemy-confirm-btn">返回</button>
        <button type="button" id="enemy-confirm-go" class="px-btn ${canFight ? 'danger' : ''} enemy-confirm-btn" ${canFight ? '' : 'disabled'}>確定</button>
      </div>
    </div>
  `;

  modal.querySelector('#enemy-confirm-back')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    modal!.style.display = 'none';
  });

  modal.querySelector('#enemy-confirm-go')?.addEventListener('click', () => {
    SFX.unlock();
    const curReady = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot]
      .filter(u => (u.hpRatio === undefined ? 1 : u.hpRatio) > 0.005).length;
    if (curReady === 0) {
      SFX.err();
      toast('所有艦艇均已受損停擺！請前往綠色「補給站」維修或等待自動修復', 'danger');
      return;
    }
    const curCost = getTechLv('step_overflow') > 0 ? 8 : 15;
    if (State.energy < curCost) {
      SFX.err();
      toast(`能量不足（出戰需要 ${curCost} ⚡），請前往補給站或等待隨時間回復`, 'danger');
      return;
    }
    State.energy -= curCost;
    updateTopHUD();
    modal!.style.display = 'none';
    toast(`艦隊出擊（${curReady} 單位可戰）！消耗 ${curCost} ⚡ 能量`, '');
    Hooks.startBattle({ mode: 'explore', useMaxPreset: false, sourceObjId: enemyObj.id, level: lv });
  });

  modal.style.display = 'flex';
}


