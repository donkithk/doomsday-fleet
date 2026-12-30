import { PART_BY_ID, RARITY_META, rollRandomPart } from '../data/parts';
import { addCrewCandidate, renderCrewPortraits } from '../systems/crew';
import { SFX } from '../systems/sfx';
import { drawPixelShip } from '../systems/sprites';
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
  sx: number;
  sy: number;
}

const PIXEL_SCALE = 3; // 1/3 低解析度像素渲染
const HEX_SIZE = 18;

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

function hexNeighbors(q: number, r: number): Array<{ q: number; r: number }> {
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  return dirs.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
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

function drawMapPlayerFlagship(ctx: CanvasRenderingContext2D, cx: number, cy: number, t: number, hiRes = false): void {
  const f = Math.floor(t * 10) % 2;
  ctx.save();
  ctx.translate(cx, cy);
  // 自動被動雷達掃描波（隨移動與時間持續脈衝）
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

  // 平滑插值轉向至目標角度
  let diff = State.targetHeading - State.playerHeading;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  State.playerHeading += diff * 0.22;

  // 同步玩家實際主艦外觀（依移動方向旋轉，drawPixelShip 原圖朝右）
  ctx.rotate(State.playerHeading);
  const flagship = State.fleet.capital[0];
  if (flagship && flagship.loadOut) {
    const hullP = flagship.loadOut.hull ? PART_BY_ID[flagship.loadOut.hull] : null;
    const armorP = flagship.loadOut.armor ? PART_BY_ID[flagship.loadOut.armor] : null;
    const w1P = flagship.loadOut.weapon1 ? PART_BY_ID[flagship.loadOut.weapon1] : null;
    drawPixelShip(ctx, 0, 0, {
      cls: 'capital',
      hullColor: hullP ? hullP.color : '#6ea8fe',
      hullStyle: hullP ? hullP.style : '',
      armorColor: armorP ? armorP.color : null,
      weaponColor: w1P ? w1P.color : '#00e5ff',
      size: 1
    }, { scale: hiRes ? 1.25 : 0.9, flicker: f ? 0.9 : 0.35 });
  } else {
    drawPixelShip(ctx, 0, 0, { cls: 'capital', hullColor: '#6ea8fe', size: 1 }, { scale: hiRes ? 1.25 : 0.9, flicker: f ? 0.9 : 0.35 });
  }
  ctx.restore();
}

function renderMapFrame(ts: number): void {
  const ctx = mapCtx;
  const t = ts * 0.001;
  const px = (State.playerPos.lng - 114.1772) * 14000;
  const py = (22.3027 - State.playerPos.lat) * 14000;
  const cx = Math.floor(mapW / 2);
  const cy = Math.floor(mapH / 2);

  // 1. 深空暗藍水域基底
  ctx.fillStyle = '#071026';
  ctx.fillRect(0, 0, mapW, mapH);

  // 2. 廢墟紫灰建築輪廓 + 發光青色星際航道 (無文字地名)
  const tile = 16;
  const startWX = Math.floor((px - cx) / tile) * tile - tile;
  const startWY = Math.floor((py - cy) / tile) * tile - tile;

  for (let wy = startWY; wy < py + cy + tile; wy += tile) {
    for (let wx = startWX; wx < px + cx + tile; wx += tile) {
      const sx = Math.round(wx - px + cx);
      const sy = Math.round(wy - py + cy);
      const gx = Math.floor(wx / tile);
      const gy = Math.floor(wy / tile);
      const v = hash2(gx, gy);

      // 模擬大陸塊 / 維多利亞港海岸帶
      const harbourBand = Math.sin(gx * 0.19) * 1.4;
      const isWater = Math.abs(gy - harbourBand) < 2.2;

      if (!isWater && v > 0.34) {
        // 廢墟紫灰建築方塊
        ctx.fillStyle = v > 0.72 ? '#3d3157' : '#2a223d';
        ctx.fillRect(sx + 2, sy + 2, tile - 4, tile - 4);
        if (v > 0.85) {
          ctx.fillStyle = '#57457a';
          ctx.fillRect(sx + 4, sy + 4, tile - 8, tile - 8);
        }
      }
      // 發光青色星際航道 (道路網格)
      if (Math.abs(gx) % 4 === 0) {
        ctx.fillStyle = 'rgba(0, 229, 255, 0.28)';
        ctx.fillRect(sx, sy, 1, tile);
      }
      if (Math.abs(gy) % 4 === 0) {
        ctx.fillStyle = 'rgba(0, 229, 255, 0.28)';
        ctx.fillRect(sx, sy, tile, 1);
      }
    }
  }

  // 3. 繪製已探索區域周圍的可點擊物件
  const screenObjects: ScreenObject[] = [];
  for (const obj of State.mapObjects) {
    const ox = (obj.lng - 114.1772) * 14000 - px + cx;
    const oy = (22.3027 - obj.lat) * 14000 - py + cy;
    if (ox < -10 || ox > mapW + 10 || oy < -10 || oy > mapH + 10) continue;
    const hk = hexKey(obj.q, obj.r);
    if (!State.exploredHexes.has(hk)) continue;

    const rx = Math.round(ox);
    const ry = Math.round(oy);
    screenObjects.push({ obj, sx: rx, sy: ry });

    if (obj.type === 'ruin') {
      const bob = Math.sin(t * 3 + rx) > 0 ? 0 : -1;
      ctx.fillStyle = '#7c5c10';
      ctx.fillRect(rx - 3, ry - 3 + bob, 6, 6);
      ctx.fillStyle = '#ffbe3b';
      ctx.fillRect(rx - 2, ry - 2 + bob, 4, 4);
      ctx.fillStyle = '#fff5c2';
      ctx.fillRect(rx - 1, ry - 1 + bob, 2, 1);
    } else if (obj.type === 'station') {
      const ready = (Date.now() - (obj.lastUsedAt || 0)) >= 20 * 60 * 1000;
      ctx.fillStyle = ready ? '#0b3d28' : '#1b2838';
      ctx.fillRect(rx - 4, ry - 4, 8, 8);
      ctx.fillStyle = ready ? '#38f28d' : '#64748b';
      ctx.fillRect(rx - 1, ry - 3, 2, 6);
      ctx.fillRect(rx - 3, ry - 1, 6, 2);
      if (ready && Math.floor(t * 2) % 2 === 0) {
        ctx.strokeStyle = 'rgba(56, 242, 141, 0.7)';
        ctx.lineWidth = 1;
        ctx.strokeRect(rx - 6, ry - 6, 12, 12);
      }
    } else {
      const pulse = Math.floor(t * 4) % 2 === 0;
      ctx.fillStyle = pulse ? '#ff3b5c' : '#ff7a92';
      ctx.fillRect(rx - 3, ry - 3, 6, 6);
      if (pulse) {
        ctx.strokeStyle = 'rgba(255, 59, 92, 0.65)';
        ctx.lineWidth = 1;
        ctx.strokeRect(rx - 6, ry - 6, 12, 12);
      }
    }
  }
  screenObjectsCache = screenObjects;

  // 4. AOE H3 六角戰爭迷霧層
  const curHex = worldToHex(State.playerPos.lat, State.playerPos.lng);
  const rangeQ = Math.ceil(mapW / (HEX_SIZE * 1.4)) + 1;
  const rangeR = Math.ceil(mapH / (HEX_SIZE * 1.4)) + 1;

  for (let r = curHex.r - rangeR; r <= curHex.r + rangeR; r++) {
    for (let q = curHex.q - rangeQ; q <= curHex.q + rangeQ; q++) {
      const hwx = HEX_SIZE * (Math.sqrt(3) * q + Math.sqrt(3) / 2 * r);
      const hwy = HEX_SIZE * (3 / 2 * r);
      const sx = hwx - px + cx;
      const sy = hwy - py + cy;
      if (sx < -HEX_SIZE * 2 || sx > mapW + HEX_SIZE * 2 || sy < -HEX_SIZE * 2 || sy > mapH + HEX_SIZE * 2) continue;

      const explored = State.exploredHexes.has(hexKey(q, r));
      traceHex(ctx, sx, sy, HEX_SIZE - 0.3);
      if (!explored) {
        ctx.fillStyle = '#03060f';
        ctx.fill();
        ctx.strokeStyle = 'rgba(25, 42, 78, 0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
        // 閃爍像素星塵
        const sv = hash2(q * 11, r * 17);
        if (sv > 0.6 && Math.sin(t * 2.5 + q + r) > 0.25) {
          ctx.fillStyle = sv > 0.85 ? '#00e5ff' : '#8ea8d8';
          ctx.fillRect(Math.round(sx + (sv - 0.7) * 20), Math.round(sy - (sv - 0.6) * 14), 1, 1);
        }
      } else {
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.16)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

  // 5. 在高清晰度疊層畫布繪製主艦（保持與機庫／戰鬥 100% 相同修長比例，絕不壓縮）
  const ov = document.getElementById('map-ship-overlay') as HTMLCanvasElement | null;
  if (ov && ov.width && ov.height) {
    const octx = ov.getContext('2d');
    if (octx) {
      octx.clearRect(0, 0, ov.width, ov.height);
      octx.imageSmoothingEnabled = false;
      drawMapPlayerFlagship(octx, ov.width / 2, ov.height / 2, t, true);
    }
  } else {
    drawMapPlayerFlagship(ctx, cx, cy, t, false);
  }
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

  // 地圖點擊採集 / 進入戰鬥
  mapCanvas.addEventListener('pointerdown', (e) => {
    SFX.unlock();
    const rect = mapCanvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) / PIXEL_SCALE;
    const my = (e.clientY - rect.top) / PIXEL_SCALE;
    for (const item of screenObjectsCache) {
      if (Math.hypot(mx - item.sx, my - item.sy) <= 10) {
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
