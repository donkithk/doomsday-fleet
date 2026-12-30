import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { GameState, UnitClass } from '../types';

/**
 * 《大宇宙探索：末日艦隊》Supabase 前端同步模組
 */
const SB_URL = 'https://wwybhkxgfnrxvqsozifs.supabase.co';
const SB_KEY = 'sb_publishable_kSHCGy8zA2LER35DrIL8EQ_6zrcKZIi';

let sb: SupabaseClient | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastSavedAt = 0;

export interface CloudLoadHelpers {
  addCrewCandidate?: (sourceLabel?: string) => unknown;
  onJobFinished?: (jobRow: Record<string, unknown>) => void;
}

export function init(supabaseUrl: string, supabaseAnonKey: string): SupabaseClient {
  sb = createClient(supabaseUrl, supabaseAnonKey);
  return sb;
}

export async function getUser() {
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data?.user || null;
}

// 免密碼 Email 魔法連結登入（最啱手機）
export async function signInWithEmail(email: string) {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.href }
  });
}

// Google 一鍵登入
export async function signInWithGoogle() {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.href }
  });
}

export async function signOut(): Promise<void> {
  if (!sb) return;
  await sb.auth.signOut();
}

// 防抖自動存檔（建議每次建造、換裝、戰鬥結算、升科技後呼叫）
export function scheduleSave(State: GameState, delayMs = 1500): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveGameState(State).catch(err => console.warn('[FleetCloud] save failed:', err));
  }, delayMs);
}

export async function saveGameState(State: GameState): Promise<{ saved: boolean; reason?: string; at?: number }> {
  if (!sb) return { saved: false, reason: 'not_initialized' };
  const user = await getUser();
  if (!user) return { saved: false, reason: 'not_signed_in' };
  const pid = user.id;
  const nowIso = new Date().toISOString();

  // 1. 玩家資源、科技等級、招募到期時間
  const recruitReadyAt = new Date(Date.now() + Math.max(0, State.recruitSecLeft || 0) * 1000).toISOString();
  await sb.from('players').upsert({
    id: pid,
    metal: Math.round(State.metal || 0),
    coins: Math.round(State.coins || 0),
    energy: Math.round(State.energy || 0),
    forge_steps: Math.round(State.forgeSteps || 0),
    step_carry: State.stepCarry || 0,
    tech_level: State.techLevel || 1,
    tech_exp: State.techExp || 0,
    tech_points: State.techPoints || 0,
    mission_stats: State.missionStats || {},
    recruit_ready_at: recruitReadyAt,
    last_sync_at: nowIso,
    updated_at: nowIso
  });

  // 2. 艦隊單位
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  await sb.from('fleet_units').delete().eq('player_id', pid);
  if (allUnits.length > 0) {
    await sb.from('fleet_units').insert(allUnits.map(u => ({
      id: u.id,
      player_id: pid,
      cls: u.cls,
      name: u.name,
      hp_ratio: u.hpRatio === undefined ? 1 : u.hpRatio,
      loadout: u.loadOut || {}
    })));
  }

  // 3. 部件倉庫
  const invRows = Object.entries(State.inventory || {})
    .filter(([, qty]) => qty > 0)
    .map(([part_id, qty]) => ({ player_id: pid, part_id, qty }));
  await sb.from('inventory').delete().eq('player_id', pid);
  if (invRows.length > 0) await sb.from('inventory').insert(invRows);

  // 4. 在編人員與候補名單
  await sb.from('crew').delete().eq('player_id', pid);
  if ((State.crew || []).length > 0) {
    await sb.from('crew').insert(State.crew.map(c => ({
      id: c.id, player_id: pid, name: c.name, gender: c.gender || 'male',
      rank: c.rank, role: c.role, hp: c.hp ?? 100,
      atk: c.atk, def: c.def, spd: c.spd,
      skill: c.skill, skill2: c.skill2 || null,
      color: c.color, hair: c.hair, accent: c.accent,
      assigned_unit_id: c.assignedUnitId || null
    })));
  }

  await sb.from('crew_pool').delete().eq('player_id', pid);
  if ((State.crewPool || []).length > 0) {
    await sb.from('crew_pool').insert(State.crewPool.map(c => ({
      id: c.id, player_id: pid, name: c.name, gender: c.gender || 'male',
      rank: c.rank, role: c.role,
      atk: c.atk, def: c.def, spd: c.spd,
      skill: c.skill, skill2: c.skill2 || null,
      color: c.color, hair: c.hair, accent: c.accent
    })));
  }

  // 5. 建造佇列（以 finish_at 時間戳保存，閂機都會繼續倒數）
  await sb.from('build_queue').delete().eq('player_id', pid);
  if ((State.buildQueue || []).length > 0) {
    await sb.from('build_queue').insert(State.buildQueue.map(j => ({
      id: String(j.id),
      player_id: pid,
      cls: j.cls,
      name: j.name,
      loadout: j.loadOut || {},
      stage: j.stage,
      done_steps: j.done || 0,
      need_steps: j.need || 0,
      finish_at: j.stage === 'building'
        ? new Date(Date.now() + Math.max(0, j.timeLeft || 0) * 1000).toISOString()
        : null
    })));
  }

  // 6. 科技樹進度
  const techRows = Object.entries(State.tech || {}).map(([node_id, lv]) => ({
    player_id: pid, node_id, lv: lv || 0
  }));
  if (techRows.length > 0) await sb.from('tech_progress').upsert(techRows);

  // 7. 探索迷霧與補給站冷卻
  const stationCooldowns: Record<string, number> = {};
  (State.mapObjects || []).forEach(o => {
    if (o.type === 'station' && o.lastUsedAt) stationCooldowns[o.id] = o.lastUsedAt;
  });
  await sb.from('world_progress').upsert({
    player_id: pid,
    player_lat: State.playerPos?.lat ?? 22.3027,
    player_lng: State.playerPos?.lng ?? 114.1772,
    explored_hexes: Array.from(State.exploredHexes || []),
    station_cooldowns: stationCooldowns,
    updated_at: nowIso
  });

  lastSavedAt = Date.now();
  return { saved: true, at: lastSavedAt };
}

// 讀取存檔 + 自動計算「離線期間」嘅回血、回能量、建造倒數與自動招募
export async function loadGameState(State: GameState, helpers: CloudLoadHelpers = {}): Promise<{ loaded: boolean; reason?: string; offlineSec?: number }> {
  if (!sb) return { loaded: false, reason: 'not_initialized' };
  const user = await getUser();
  if (!user) return { loaded: false, reason: 'not_signed_in' };
  const pid = user.id;

  const [pRes, fRes, iRes, cRes, cpRes, qRes, tRes, wRes] = await Promise.all([
    sb.from('players').select('*').eq('id', pid).maybeSingle(),
    sb.from('fleet_units').select('*').eq('player_id', pid),
    sb.from('inventory').select('*').eq('player_id', pid),
    sb.from('crew').select('*').eq('player_id', pid),
    sb.from('crew_pool').select('*').eq('player_id', pid),
    sb.from('build_queue').select('*').eq('player_id', pid),
    sb.from('tech_progress').select('*').eq('player_id', pid),
    sb.from('world_progress').select('*').eq('player_id', pid).maybeSingle()
  ]);

  if (!pRes.data) return { loaded: false, reason: 'empty_profile' };
  const p = pRes.data;
  const nowMs = Date.now();
  const lastMs = p.last_sync_at ? new Date(p.last_sync_at).getTime() : nowMs;
  const offlineSec = Math.max(0, Math.floor((nowMs - lastMs) / 1000));

  // 離線能量自然回復（每 10 秒 +1 ⚡，上限 300）
  const offlineEnergy = Math.floor(offlineSec / 10);
  State.metal = p.metal;
  State.coins = p.coins;
  State.energy = p.energy < 300 ? Math.min(300, p.energy + offlineEnergy) : p.energy;
  State.forgeSteps = p.forge_steps;
  State.stepCarry = Number(p.step_carry || 0);
  State.techLevel = p.tech_level;
  State.techExp = p.tech_exp;
  State.techPoints = p.tech_points;
  State.missionStats = p.mission_stats || State.missionStats;

  // 科技樹
  if (tRes.data?.length) {
    tRes.data.forEach(r => { State.tech[r.node_id] = r.lv; });
  }

  // 艦隊 + 離線自然維修（0→100% 30分鐘，隨 build_time 科技加速）
  if (fRes.data?.length) {
    const repairMult = 1 + ((State.tech?.build_time || 0) * (1 / 3));
    const offlineHeal = (offlineSec / 1800) * repairMult;
    State.fleet.capital = [];
    State.fleet.escort = [];
    State.fleet.bot = [];
    fRes.data.forEach(u => {
      const healedRatio = Math.min(1, Number(u.hp_ratio ?? 1) + offlineHeal);
      const cls = u.cls as UnitClass;
      State.fleet[cls].push({
        id: u.id, cls, name: u.name,
        hpRatio: healedRatio,
        loadOut: u.loadout || {}
      });
    });
  }

  // 倉庫
  State.inventory = {};
  (iRes.data || []).forEach(r => { State.inventory[r.part_id] = r.qty; });

  // 人員與候補名單
  if (cRes.data?.length) {
    State.crew = cRes.data.map(c => ({
      id: c.id, name: c.name, gender: c.gender,
      rank: c.rank, role: c.role, hp: c.hp,
      atk: c.atk, def: c.def, spd: c.spd,
      skill: c.skill, skill2: c.skill2,
      color: c.color, hair: c.hair, accent: c.accent,
      assignedUnitId: c.assigned_unit_id
    }));
  }
  State.crewPool = (cpRes.data || []).map(c => ({
    id: c.id, name: c.name, gender: c.gender,
    rank: c.rank, role: c.role, hp: 100,
    atk: c.atk, def: c.def, spd: c.spd,
    skill: c.skill, skill2: c.skill2,
    color: c.color, hair: c.hair, accent: c.accent,
    assignedUnitId: null
  }));

  // 候補名單離線自動招募倒數結算
  const recruitTargetMs = p.recruit_ready_at ? new Date(p.recruit_ready_at).getTime() : (nowMs + 600000);
  if (State.crewPool.length < 6 && nowMs >= recruitTargetMs) {
    const gained = Math.min(6 - State.crewPool.length, 1 + Math.floor((nowMs - recruitTargetMs) / 600000));
    if (helpers.addCrewCandidate) {
      for (let i = 0; i < gained; i++) helpers.addCrewCandidate('離線招募');
    }
    State.recruitSecLeft = 600;
  } else {
    State.recruitSecLeft = Math.max(0, Math.ceil((recruitTargetMs - nowMs) / 1000));
  }

  // 建造佇列離線倒數結算
  State.buildQueue = [];
  (qRes.data || []).forEach(j => {
    if (j.stage === 'building' && j.finish_at) {
      const leftSec = Math.ceil((new Date(j.finish_at).getTime() - nowMs) / 1000);
      if (leftSec <= 0 && helpers.onJobFinished) {
        helpers.onJobFinished(j);
      } else {
        State.buildQueue.push({
          id: j.id, cls: j.cls, name: j.name, loadOut: j.loadout || {},
          stage: 'building', done: j.done_steps, need: j.need_steps, timeLeft: Math.max(0, leftSec)
        });
      }
    } else {
      State.buildQueue.push({
        id: j.id, cls: j.cls, name: j.name, loadOut: j.loadout || {},
        stage: 'fueling', done: j.done_steps, need: j.need_steps, timeLeft: 0
      });
    }
  });

  // 地圖探索進度
  if (wRes.data) {
    State.playerPos = { lat: wRes.data.player_lat, lng: wRes.data.player_lng };
    State.exploredHexes = new Set(wRes.data.explored_hexes || []);
  }

  return { loaded: true, offlineSec };
}

export const FleetCloud = {
  init,
  getUser,
  signInWithEmail,
  signInWithGoogle,
  signOut,
  scheduleSave,
  saveGameState,
  loadGameState
};

export interface CloudUICallbacks {
  state: GameState;
  updateTopHUD: () => void;
  renderHangar: () => void;
  toast: (msg: string, type?: string) => void;
}

export function initCloudUI(cb: CloudUICallbacks): void {
  try {
    FleetCloud.init(SB_URL, SB_KEY);
  } catch (e) {
    console.warn('[FleetCloud] init skipped:', e);
  }

  window.FleetCloud = FleetCloud;

  const modal = document.getElementById('cloud-modal');
  const statusEl = document.getElementById('cloud-status');
  const loginBox = document.getElementById('cloud-login-box');
  const authedBox = document.getElementById('cloud-authed-box');
  if (!modal || !statusEl || !loginBox || !authedBox) return;

  async function refreshCloudUI(autoLoad = false): Promise<void> {
    const user = await FleetCloud.getUser().catch(() => null);
    if (user) {
      statusEl!.innerHTML = '已登入：<b style="color:#38f28d">' + (user.email || '玩家') + '</b>';
      loginBox!.style.display = 'none';
      authedBox!.style.display = 'flex';
      if (autoLoad) {
        const res = await FleetCloud.loadGameState(cb.state).catch(() => ({ loaded: false, offlineSec: 0 }));
        if (res.loaded) {
          cb.updateTopHUD();
          if (cb.state.activeTab === 'hangar') cb.renderHangar();
          cb.toast('☁ 已同步雲端存檔（離線 ' + Math.floor((res.offlineSec || 0) / 60) + ' 分鐘）', 'success');
        }
      }
    } else {
      statusEl!.textContent = '未登入（登入後自動同步雲端存檔）';
      loginBox!.style.display = 'flex';
      authedBox!.style.display = 'none';
    }
  }

  document.getElementById('cloud-btn')?.addEventListener('click', () => {
    modal.style.display = 'flex';
    refreshCloudUI(false);
  });
  document.getElementById('cloud-close-btn')?.addEventListener('click', () => {
    modal.style.display = 'none';
  });
  document.getElementById('cloud-send-otp')?.addEventListener('click', async () => {
    const emailInput = document.getElementById('cloud-email') as HTMLInputElement | null;
    const email = (emailInput?.value || '').trim();
    if (!email) { statusEl.textContent = '請先輸入有效嘅 Email 地址'; return; }
    statusEl.textContent = '寄送中…';
    const { error } = await FleetCloud.signInWithEmail(email);
    statusEl.textContent = error ? ('寄送失敗：' + error.message) : '✓ 已寄出登入連結！請去 Email 信箱撳連結返嚟。';
  });
  document.getElementById('cloud-save-now')?.addEventListener('click', async () => {
    statusEl.textContent = '上傳中…';
    try {
      await FleetCloud.saveGameState(cb.state);
      statusEl.textContent = '✓ 已成功上傳存檔至 Supabase！';
    } catch (e) {
      statusEl.textContent = '上傳失敗：' + (e instanceof Error ? e.message : String(e));
    }
  });
  document.getElementById('cloud-load-now')?.addEventListener('click', async () => {
    statusEl.textContent = '下載中…';
    try {
      const res = await FleetCloud.loadGameState(cb.state);
      if (res.loaded) {
        cb.updateTopHUD();
        cb.renderHangar();
        statusEl.textContent = '✓ 已載入雲端存檔（離線 ' + Math.floor((res.offlineSec || 0) / 60) + ' 分鐘）';
      } else {
        statusEl.textContent = '雲端暫時未有存檔，請先按「立即上傳」。';
      }
    } catch (e) {
      statusEl.textContent = '下載失敗：' + (e instanceof Error ? e.message : String(e));
    }
  });
  document.getElementById('cloud-logout-btn')?.addEventListener('click', async () => {
    await FleetCloud.signOut();
    refreshCloudUI(false);
  });

  // 每 30 秒自動背景存檔（僅已登入時執行）
  setInterval(() => {
    FleetCloud.scheduleSave(cb.state, 100);
  }, 30000);

  setTimeout(() => refreshCloudUI(true), 600);
}
