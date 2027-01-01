import { shadeHex } from './sprites';
import { Hooks, State, formatHexDistance, saveOutpostsLocal } from './state';
import type { OutpostState } from '../types';

/* =========================================================
 * 玩家駐點系統 (Outpost / Home Base)
 * - 經科技樹 T2 解鎖（支援多駐點陣列擴展）
 * - 2×2 斜向平行四邊形佔地（4 格）
 * - 互動距離 3 格（60km）
 * - 每個駐點獨立 30 分鐘免費全艦隊修復
 * - 遷址冷卻 24 小時（消耗 120 金屬 + 80 金幣）
 * ========================================================= */

export const OUTPOST_REPAIR_CD_MS = 30 * 60 * 1000;
export const OUTPOST_MOVE_CD_MS = 24 * 60 * 60 * 1000;
export const OUTPOST_INTERACT_HEX_RANGE = 3;
export const OUTPOST_MIN_SEPARATION_HEX = 5;
export const OUTPOST_RELOCATE_COST = { metal: 120, coins: 80 };

export function axialDistance(q1: number, r1: number, q2: number, r2: number): number {
  const dq = q1 - q2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

/** 2×2 斜向平行四邊形 4 格佔地 */
export function getOutpostFootprint(q: number, r: number): Array<{ q: number; r: number }> {
  return [
    { q, r },
    { q: q + 1, r },
    { q, r: r + 1 },
    { q: q + 1, r: r + 1 },
  ];
}

export function getOutpostCenterWorld(q: number, r: number, hexSize: number): { wx: number; wy: number } {
  const cells = getOutpostFootprint(q, r);
  let wx = 0;
  let wy = 0;
  for (const c of cells) {
    wx += hexSize * (Math.sqrt(3) * c.q + Math.sqrt(3) / 2 * c.r);
    wy += hexSize * (1.5 * c.r);
  }
  return { wx: wx / cells.length, wy: wy / cells.length };
}

export function distanceToOutpostHexes(curQ: number, curR: number, outpost: { q: number; r: number }): number {
  let minD = Infinity;
  for (const cell of getOutpostFootprint(outpost.q, outpost.r)) {
    const d = axialDistance(curQ, curR, cell.q, cell.r);
    if (d < minD) minD = d;
  }
  return minD;
}

export function isHexOccupiedByOutpost(q: number, r: number, excludeId?: string): boolean {
  for (const op of State.outposts) {
    if (excludeId && op.id === excludeId) continue;
    for (const cell of getOutpostFootprint(op.q, op.r)) {
      if (cell.q === q && cell.r === r) return true;
    }
  }
  return false;
}

export interface PlacementValidation {
  ok: boolean;
  reason?: string;
  blockedKeys: Set<string>;
}

export function validateOutpostPlacement(q: number, r: number, excludeOutpostId?: string): PlacementValidation {
  const cells = getOutpostFootprint(q, r);
  const blockedKeys = new Set<string>();
  const reasons: string[] = [];

  for (const cell of cells) {
    const k = `${cell.q},${cell.r}`;
    const conflictObj = State.mapObjects.find(o => o.q === cell.q && o.r === cell.r);
    if (conflictObj) {
      blockedKeys.add(k);
      const label = conflictObj.type === 'station' ? '補給站' : (conflictObj.type === 'ruin' ? '廢墟' : '未知生物');
      if (!reasons.includes(`與現有${label}重疊`)) reasons.push(`與現有${label}重疊`);
    }
    for (const op of State.outposts) {
      if (excludeOutpostId && op.id === excludeOutpostId) continue;
      const dist = distanceToOutpostHexes(cell.q, cell.r, op);
      if (dist < OUTPOST_MIN_SEPARATION_HEX) {
        blockedKeys.add(k);
        const minSepDist = formatHexDistance(OUTPOST_MIN_SEPARATION_HEX);
        if (!reasons.includes(`與其他駐點需相隔至少 ${OUTPOST_MIN_SEPARATION_HEX} 格（${minSepDist}）`)) {
          reasons.push(`與其他駐點需相隔至少 ${OUTPOST_MIN_SEPARATION_HEX} 格（${minSepDist}）`);
        }
      }
    }
  }

  return {
    ok: blockedKeys.size === 0,
    reason: reasons.join('；') || undefined,
    blockedKeys,
  };
}

export function formatDurationMs(ms: number): string {
  if (ms <= 0) return '就緒';
  const totalSec = Math.ceil(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}小時 ${mins}分`;
  if (mins > 0) return `${mins}分 ${String(secs).padStart(2, '0')}秒`;
  return `${secs}秒`;
}

export function getOutpostRepairLeftMs(op: OutpostState, now = Date.now()): number {
  if (!op.lastRepairAt) return 0;
  return Math.max(0, OUTPOST_REPAIR_CD_MS - (now - op.lastRepairAt));
}

export function getOutpostMoveLeftMs(op: OutpostState, now = Date.now()): number {
  if (!op.lastMovedAt) return 0;
  return Math.max(0, OUTPOST_MOVE_CD_MS - (now - op.lastMovedAt));
}

export function getDamagedUnitCount(): number {
  const all = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  return all.filter(u => (u.hpRatio ?? 1) < 0.999).length;
}

export function createOutpost(q: number, r: number, lat: number, lng: number, name?: string): OutpostState {
  const now = Date.now();
  const idx = State.outposts.length + 1;
  const cleanName = (name || '').trim().slice(0, 16) || (idx === 1 ? '指揮官前哨站' : `星域前哨站 #${idx}`);
  const op: OutpostState = {
    id: `op_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    q,
    r,
    lat,
    lng,
    level: 1,
    createdAt: now,
    lastMovedAt: now,
    lastRepairAt: 0,
    modules: {
      repair_dock: { lv: 1 },
    },
  };
  State.outposts.push(op);
  saveOutpostsLocal();
  Hooks.scheduleAutoSave('outpost_create');
  return op;
}

export function relocateOutpost(outpostId: string, q: number, r: number, lat: number, lng: number): { ok: boolean; error?: string } {
  const op = State.outposts.find(o => o.id === outpostId);
  if (!op) return { ok: false, error: '找不到指定駐點' };
  const moveLeft = getOutpostMoveLeftMs(op);
  if (moveLeft > 0) {
    return { ok: false, error: `遷址冷卻中（剩餘 ${formatDurationMs(moveLeft)}）` };
  }
  if (State.metal < OUTPOST_RELOCATE_COST.metal || State.coins < OUTPOST_RELOCATE_COST.coins) {
    return { ok: false, error: `資源不足（需 ${OUTPOST_RELOCATE_COST.metal} 金屬 + ${OUTPOST_RELOCATE_COST.coins} 金幣）` };
  }
  const check = validateOutpostPlacement(q, r, op.id);
  if (!check.ok) {
    return { ok: false, error: check.reason || '此處無法建立駐點' };
  }
  State.metal -= OUTPOST_RELOCATE_COST.metal;
  State.coins -= OUTPOST_RELOCATE_COST.coins;
  op.q = q;
  op.r = r;
  op.lat = lat;
  op.lng = lng;
  op.lastMovedAt = Date.now();
  saveOutpostsLocal();
  Hooks.updateTopHUD();
  Hooks.scheduleAutoSave('outpost_relocate');
  return { ok: true };
}

export function renameOutpost(outpostId: string, nextName: string): boolean {
  const op = State.outposts.find(o => o.id === outpostId);
  const trimmed = nextName.trim().slice(0, 16);
  if (!op || !trimmed) return false;
  op.name = trimmed;
  saveOutpostsLocal();
  Hooks.scheduleAutoSave('outpost_rename');
  return true;
}

export function repairFleetAtOutpost(outpostId: string): { ok: boolean; repairedCount: number; error?: string } {
  const op = State.outposts.find(o => o.id === outpostId);
  if (!op) return { ok: false, repairedCount: 0, error: '找不到指定駐點' };
  const leftMs = getOutpostRepairLeftMs(op);
  if (leftMs > 0) {
    return { ok: false, repairedCount: 0, error: `駐點修復台冷卻中（剩餘 ${formatDurationMs(leftMs)}）` };
  }
  const all = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  let repairedCount = 0;
  for (const u of all) {
    if ((u.hpRatio ?? 1) < 0.999) {
      repairedCount++;
    }
    u.hpRatio = 1.0;
  }
  op.lastRepairAt = Date.now();
  saveOutpostsLocal();
  Hooks.updateTopHUD();
  Hooks.renderHangar();
  Hooks.scheduleAutoSave('outpost_repair');
  return { ok: true, repairedCount };
}

/* ───────────────────── 3D 巨型太空駐點要塞渲染 ───────────────────── */
type Vec3 = [number, number, number];
interface CitadelFace {
  pts: Vec3[];
  color: string;
  stroke?: string;
  emissive?: boolean;
  center: Vec3;
  depthBias?: number;
}

function addCitadelBox(
  faces: CitadelFace[],
  x0: number, x1: number,
  y0: number, y1: number,
  z0: number, z1: number,
  color: string,
  emissive = false,
  depthBias = 0
): void {
  const c: Vec3 = [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5];
  const v: Vec3[] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads: Array<[number, number, number, number]> = [
    [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7],
  ];
  const stroke = emissive ? undefined : 'rgba(6, 16, 36, 0.55)';
  for (const [a, b, d, e] of quads) {
    faces.push({ pts: [v[a], v[b], v[d], v[e]], color, stroke, emissive, center: c, depthBias });
  }
}

export function drawOutpostCitadel3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  u: number,
  t: number,
  pitch: number,
  yaw: number,
  opts: { ready: boolean; inRange: boolean; name: string; repairLeftMs: number }
): void {
  const pr = pitch * Math.PI / 180;
  const sinP = Math.sin(pr);
  const cosP = Math.cos(pr);
  const k = Math.max(0.32, cosP);
  const yawC = Math.cos(yaw);
  const yawS = Math.sin(yaw);
  const D = 320;
  const scale = u * 1.05;

  const accent = opts.ready ? '#00e5ff' : '#ffbe3b';
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.8);

  ctx.save();
  ctx.translate(cx, cy);
  if (!opts.inRange) ctx.globalAlpha = 0.72;

  // 1. 地面全息要塞護盾底座光環（貼地橢圓）
  ctx.save();
  ctx.scale(1, k);
  const grad = ctx.createRadialGradient(0, 0, 4 * scale, 0, 0, 34 * scale);
  grad.addColorStop(0, opts.ready ? 'rgba(0, 229, 255, 0.28)' : 'rgba(255, 190, 59, 0.22)');
  grad.addColorStop(1, 'rgba(0, 229, 255, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 34 * scale, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = opts.ready ? `rgba(0, 229, 255, ${0.42 + pulse * 0.35})` : 'rgba(255, 190, 59, 0.45)';
  ctx.lineWidth = Math.max(1, 1.5 * scale);
  ctx.beginPath();
  ctx.arc(0, 0, (26 + pulse * 2) * scale, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 2. 構建 3D 巨型星際要塞幾何體（十字船塢臂 + 雙層裝甲核心 + 指揮尖塔）
  const faces: CitadelFace[] = [];
  const baseCol = '#2a4570';
  const midCol = '#3b6299';
  const goldTrim = '#d9a438';

  // 十字形船塢延伸停機坪臂（橫跨 2×2 佔地）
  addCitadelBox(faces, -22, 22, -5.5, 5.5, 0, 4.2, baseCol);
  addCitadelBox(faces, -5.5, 5.5, -22, 22, 0, 4.2, baseCol);
  // 停機坪末端發光引導坪（4 個方向）
  addCitadelBox(faces, 16.5, 21.5, -3.5, 3.5, 4.2, 5.0, accent, true, 0.4);
  addCitadelBox(faces, -21.5, -16.5, -3.5, 3.5, 4.2, 5.0, accent, true, 0.4);
  addCitadelBox(faces, -3.5, 3.5, 16.5, 21.5, 4.2, 5.0, accent, true, 0.4);
  addCitadelBox(faces, -3.5, 3.5, -21.5, -16.5, 4.2, 5.0, accent, true, 0.4);

  // 中央第一層要塞主體
  addCitadelBox(faces, -12, 12, -12, 12, 0, 8.8, midCol);
  // 金色裝甲環帶
  addCitadelBox(faces, -12.6, 12.6, -12.6, 12.6, 7.6, 9.2, goldTrim);
  // 第二層指揮穹頂塔身
  addCitadelBox(faces, -7.5, 7.5, -7.5, 7.5, 9.2, 17.5, '#5280bd');
  // 指揮室環形發光觀景窗
  addCitadelBox(faces, -7.9, 7.9, -5.2, 5.2, 13.0, 15.2, accent, true, 0.4);
  addCitadelBox(faces, -5.2, 5.2, -7.9, 7.9, 13.0, 15.2, accent, true, 0.4);
  // 頂部能量尖塔
  addCitadelBox(faces, -3.4, 3.4, -3.4, 3.4, 17.5, 25.0, '#72a7e8');
  // 懸浮信標晶核
  const bob = Math.sin(t * 3.2) * 1.6;
  addCitadelBox(faces, -2.4, 2.4, -2.4, 2.4, 27.5 + bob, 32.5 + bob, opts.ready ? '#38f28d' : '#ffbe3b', true, 0.8);

  const project3D = (pt: Vec3) => {
    const [lx, ly, lz] = pt;
    const wx = lx * scale;
    const wy = ly * scale;
    const wz = lz * scale;
    const rx = wx * yawC - wy * yawS;
    const ry = wx * yawS + wy * yawC;
    const depth = -ry * sinP - wz * cosP;
    const s = 1 / Math.max(0.28, 1 + depth / D);
    return { sx: rx * s, sy: (ry * cosP - wz * sinP) * s, cx: rx, cy: ry, cz: wz, depth };
  };

  const camY = D * sinP;
  const camZ = D * cosP;
  const lightX = 0.45, lightY = -0.55, lightZ = 0.70;

  const projected: Array<{ pts: Array<{ sx: number; sy: number }>; avgDepth: number; fill: string; stroke?: string }> = [];
  for (const face of faces) {
    const ppts = face.pts.map(project3D);
    const pc = project3D(face.center);
    const p0 = ppts[0], p1 = ppts[1], p2 = ppts[2], p3 = ppts[3];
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
    const viewDot = nx * (-fmx) + ny * (camY - fmy) + nz * (camZ - fmz);
    if (viewDot <= 0) continue;

    let avgDepth = (p0.depth + p1.depth + p2.depth + p3.depth) * 0.25;
    if (face.depthBias) avgDepth -= face.depthBias;
    let fill = face.color;
    if (!face.emissive && face.color.startsWith('#')) {
      const ndotl = nx * lightX + ny * lightY + nz * lightZ;
      fill = shadeHex(face.color, Math.round(ndotl * 40));
    }
    projected.push({ pts: ppts, avgDepth, fill, stroke: face.stroke });
  }
  projected.sort((a, b) => b.avgDepth - a.avgDepth);

  for (const pf of projected) {
    ctx.beginPath();
    ctx.moveTo(pf.pts[0].sx, pf.pts[0].sy);
    for (let i = 1; i < pf.pts.length; i++) ctx.lineTo(pf.pts[i].sx, pf.pts[i].sy);
    ctx.closePath();
    ctx.fillStyle = pf.fill;
    ctx.fill();
    if (pf.stroke) {
      ctx.strokeStyle = pf.stroke;
      ctx.lineWidth = Math.max(0.5, 0.7 * scale);
      ctx.stroke();
    }
  }

  // 3. 懸浮旋轉全息星環（環繞塔樓）
  const ringCenter = project3D([0, 0, 21.5]);
  ctx.save();
  ctx.translate(ringCenter.sx, ringCenter.sy);
  ctx.strokeStyle = opts.ready ? 'rgba(56, 242, 141, 0.8)' : 'rgba(255, 190, 59, 0.75)';
  ctx.lineWidth = Math.max(1, 1.5 * scale);
  ctx.setLineDash([6 * scale, 4 * scale]);
  ctx.lineDashOffset = -t * 16;
  ctx.beginPath();
  ctx.ellipse(0, 0, 14 * scale, 14 * scale * Math.max(0.35, cosP * 0.85), 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // 4. 名稱與修復狀態標籤
  const topLabelP = project3D([0, 0, 39]);
  const statusTxt = opts.ready ? '可修復' : `${Math.ceil(opts.repairLeftMs / 60000)}分`;
  const tagText = `🏰 ${opts.name} · ${statusTxt}`;
  ctx.font = `bold ${Math.max(9, Math.min(12, Math.round(10 * scale)))}px monospace`;
  const tw = ctx.measureText(tagText).width;
  const padX = 6;
  const boxH = 16;
  const bx = topLabelP.sx - tw / 2 - padX;
  const by = topLabelP.sy - boxH - 2;
  ctx.fillStyle = 'rgba(4, 12, 28, 0.86)';
  ctx.strokeStyle = opts.ready ? '#00e5ff' : '#ffbe3b';
  ctx.lineWidth = 1;
  ctx.fillRect(bx, by, tw + padX * 2, boxH);
  ctx.strokeRect(bx, by, tw + padX * 2, boxH);
  ctx.fillStyle = opts.ready ? '#d8fbff' : '#ffe39b';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, topLabelP.sx, by + boxH / 2 + 0.5);

  ctx.restore();
}
