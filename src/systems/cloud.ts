import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { GameState, LoadOut, LoadOutMeta, PartInstance, UnitClass } from '../types';
import { saveClaimedAchievementsLocal, updateAchievementBadge } from './achievements';
import { addCrewCandidate, ensureCrewTraits } from './crew';
import {
  Hooks,
  checkAutoTechLevelUp,
  dedupeEntityIds,
  ensureLoadOutMeta,
  migrateLegacyInventoryAndFleet,
  normalizePartInstance,
  saveFleetNameLocal,
  saveSocketsLocal,
  syncInventoryFromInstances
} from './state';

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

export type OAuthAccountProvider = 'google' | 'apple';

function getAuthRedirectUrl(): string {
  return window.location.origin + window.location.pathname;
}

function formatAuthError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/provider is not enabled/i.test(msg)) {
    return '此登入方式尚未喺 Supabase Dashboard 啟用（Authentication → Providers）';
  }
  if (/manual linking.*disabled/i.test(msg)) {
    return '尚未喺 Supabase 啟用「Manual Linking」（Authentication → Settings → Allow manual linking）';
  }
  if (/already.*linked|identity.*exists/i.test(msg)) {
    return '此 Google / Apple 帳號已經綁定咗另一個遊戲帳號';
  }
  return msg;
}

export function init(supabaseUrl: string, supabaseAnonKey: string): SupabaseClient {
  sb = createClient(supabaseUrl, supabaseAnonKey);
  return sb;
}

export function getSupabaseClient(): SupabaseClient | null {
  return sb;
}

export async function getUser() {
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data?.user || null;
}

export async function getUserIdentities() {
  if (!sb) return [];
  const { data, error } = await sb.auth.getUserIdentities();
  if (error) return [];
  return data?.identities || [];
}

// 免密碼 Email 魔法連結登入（最啱手機）
export async function signInWithEmail(email: string) {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: getAuthRedirectUrl() }
  });
}

// Google (Gmail) 一鍵登入
export async function signInWithGoogle() {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getAuthRedirectUrl(),
      queryParams: { prompt: 'select_account' }
    }
  });
}

// Apple Account 一鍵登入
export async function signInWithApple() {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.signInWithOAuth({
    provider: 'apple',
    options: { redirectTo: getAuthRedirectUrl() }
  });
}

// 綁定 Google / Apple 帳號至目前登入帳戶
export async function linkProvider(provider: OAuthAccountProvider) {
  if (!sb) throw new Error('Supabase 未初始化');
  return sb.auth.linkIdentity({
    provider,
    options: {
      redirectTo: getAuthRedirectUrl(),
      ...(provider === 'google' ? { queryParams: { prompt: 'select_account' } } : {})
    }
  });
}

// 解除綁定第三方帳號（至少保留 1 種登入方式）
export async function unlinkProvider(provider: OAuthAccountProvider) {
  if (!sb) throw new Error('Supabase 未初始化');
  const identities = await getUserIdentities();
  if (identities.length <= 1) {
    throw new Error('至少需要保留一種登入方式，無法解除最後一個綁定');
  }
  const target = identities.find(i => i.provider === provider);
  if (!target) {
    throw new Error(`找不到已綁定嘅 ${provider === 'google' ? 'Google' : 'Apple'} 帳號`);
  }
  return sb.auth.unlinkIdentity(target);
}

export async function signOut(): Promise<void> {
  if (!sb) return;
  await sb.auth.signOut();
}

const AUTO_SAVE_STORAGE_KEY = 'df_auto_save_enabled';
let autoSaveEnabled = true;
let saveInFlight = false;
let saveQueued = false;
let saveQueuedState: GameState | null = null;
let saveQueuedIsAuto = true;
let initialLoadReadyForUserId: string | null = null;
let lastKnownRemoteSyncMs = 0;
let onAutoSaveStatus: ((status: 'saving' | 'saved' | 'error' | 'disabled' | 'synced', detail?: string) => void) | null = null;
let onRemoteNewerDetected: (() => void) | null = null;

try {
  const stored = window.localStorage.getItem(AUTO_SAVE_STORAGE_KEY);
  if (stored === '0') autoSaveEnabled = false;
} catch (_) {
  // Ignore storage access errors in private mode
}

export function isAutoSaveEnabled(): boolean {
  return autoSaveEnabled;
}

export function setAutoSaveEnabled(enabled: boolean): void {
  autoSaveEnabled = enabled;
  try {
    window.localStorage.setItem(AUTO_SAVE_STORAGE_KEY, enabled ? '1' : '0');
  } catch (_) {
    // Ignore storage access errors
  }
  if (!enabled && saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  onAutoSaveStatus?.(enabled ? 'saved' : 'disabled');
}

export function getLastSavedAt(): number {
  return lastSavedAt;
}

// 防抖自動存檔（每次建造、換裝、戰鬥結算、升科技、探索後呼叫）
export function scheduleSave(State: GameState, delayMs = 2000, force = false): void {
  if (!force && !autoSaveEnabled) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void runQueuedSave(State, true);
  }, delayMs);
}

// 切換 App / 鎖屏 / 離開頁面前立即觸發未完成嘅自動存檔
export function flushSave(State: GameState): void {
  if (!autoSaveEnabled) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  void runQueuedSave(State, true);
}

let saveMutex: Promise<unknown> = Promise.resolve();

function isDuplicateKeyError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === '23505' || /duplicate key|unique constraint/i.test(err.message || '');
}

function isPkOrRlsCollisionError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  return isDuplicateKeyError(err) || err.code === '42501' || /row-level security/i.test(err.message || '');
}

function namespaceIdForPlayer(pid: string, rawId: string): string {
  const tag = pid.slice(0, 8);
  return rawId.startsWith(`${tag}_`) ? rawId : `${tag}_${rawId}`;
}

export interface SaveOptions {
  isAuto?: boolean;
  allowDefaultOverwrite?: boolean;
}

export interface SaveResult {
  saved: boolean;
  reason?: string;
  at?: number;
  remoteMs?: number;
}

function looksLikeDefaultStarterState(State: GameState): boolean {
  const totalUnits = State.fleet.capital.length + State.fleet.escort.length + State.fleet.bot.length;
  const anyTech = Object.values(State.tech || {}).some(lv => (lv || 0) > 0);
  const ms = State.missionStats || { battleExp: 0, explored: 0, ruins: 0, wins: 0, stations: 0 };
  // 注意：開頁時會自動撥開出生點周圍 7 格迷霧令 explored > 0，故容許初始少量探索格數
  const anyMeaningfulStats =
    (ms.battleExp || 0) > 0 ||
    (ms.ruins || 0) > 0 ||
    (ms.wins || 0) > 0 ||
    (ms.stations || 0) > 0 ||
    (ms.explored || 0) > 30;
  return (
    totalUnits <= 1 &&
    State.fleet.escort.length === 0 &&
    State.fleet.bot.length === 0 &&
    (State.techLevel || 1) <= 1 &&
    (State.techExp || 0) === 0 &&
    (State.techPoints ?? 2) === 2 &&
    Math.round(State.metal || 0) === 420 &&
    Math.round(State.coins || 0) === 150 &&
    !anyTech &&
    !anyMeaningfulStats
  );
}

function remotePlayerHasProgress(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  return (
    Number(row.tech_level || 1) > 1 ||
    Number(row.tech_exp || 0) > 0 ||
    Number(row.tech_points ?? 2) !== 2 ||
    Number(row.metal ?? 420) !== 420 ||
    Number(row.coins ?? 150) !== 150
  );
}

async function runQueuedSave(State: GameState, isAuto = true): Promise<SaveResult> {
  if (saveInFlight) {
    saveQueued = true;
    saveQueuedState = State;
    saveQueuedIsAuto = saveQueuedIsAuto && isAuto;
    return { saved: false, reason: 'queued' };
  }
  saveInFlight = true;
  onAutoSaveStatus?.('saving');
  try {
    const res = await saveGameState(State, { isAuto });
    if (res.saved) {
      onAutoSaveStatus?.('saved');
    } else if (res.reason === 'remote_newer' || res.reason === 'starter_overwrite_blocked') {
      // 另一部裝置已存入較新版本，或本機仍為初始預設值：放棄覆蓋並改為同步最新雲端存檔
      const pull = await loadGameState(State).catch(() => ({ loaded: false }));
      if (pull.loaded) {
        onRemoteNewerDetected?.();
        onAutoSaveStatus?.('synced');
      } else {
        onAutoSaveStatus?.('error', res.reason === 'starter_overwrite_blocked' ? '已攔截預設值覆蓋雲端進度' : '偵測到另一裝置有較新存檔，已暫停覆蓋');
      }
    } else if (res.reason === 'initial_load_pending') {
      onAutoSaveStatus?.('saved');
    }
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[FleetCloud] save failed:', err);
    onAutoSaveStatus?.('error', msg);
    return { saved: false, reason: msg };
  } finally {
    saveInFlight = false;
    if (saveQueued && saveQueuedState) {
      const nextState = saveQueuedState;
      const nextAuto = saveQueuedIsAuto;
      saveQueued = false;
      saveQueuedState = null;
      saveQueuedIsAuto = true;
      void runQueuedSave(nextState, nextAuto);
    }
  }
}

function assertDbOk(step: string, res: { error: { message: string; code?: string } | null }): void {
  if (res.error) {
    throw new Error(`[${step}] ${res.error.message}`);
  }
}

function packLoadOutForDb(loadOut?: LoadOut, loadOutMeta?: LoadOutMeta): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(loadOut || {}) };
  if (loadOutMeta && Object.keys(loadOutMeta).length > 0) {
    out.__meta = loadOutMeta;
  }
  return out;
}

function unpackLoadOutFromDb(raw: unknown): { loadOut: LoadOut; loadOutMeta: LoadOutMeta } {
  const src = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {};
  const loadOut: LoadOut = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === '__meta') continue;
    if (typeof v === 'string' && v) {
      (loadOut as Record<string, string>)[k] = v;
    }
  }
  const rawMeta = (src.__meta && typeof src.__meta === 'object') ? (src.__meta as LoadOutMeta) : undefined;
  return { loadOut, loadOutMeta: ensureLoadOutMeta(loadOut, rawMeta) };
}

/**
 * 安全同步玩家子表：先讀取現有主鍵 → upsert 最新列 → 最後才刪除已移除嘅舊 ID
 * （永不先清空整張表，手機鎖屏／斷網時唔會食船或清空倉庫）
 */
async function deleteStalePlayerRows(
  client: SupabaseClient,
  table: string,
  pid: string,
  keyCol: string,
  existingIds: string[],
  keepIds: Set<string>
): Promise<void> {
  const stale = existingIds.filter(id => id && !keepIds.has(id));
  if (stale.length === 0) return;
  const CHUNK = 100;
  for (let i = 0; i < stale.length; i += CHUNK) {
    const slice = stale.slice(i, i + CHUNK);
    assertDbOk(`${table}:prune`, await client.from(table).delete().eq('player_id', pid).in(keyCol, slice));
  }
}

export async function saveGameState(State: GameState, opts: SaveOptions = {}): Promise<SaveResult> {
  // 取消等待中嘅防抖自動存檔，並將所有手動／自動存檔排成單一序列，避免並發寫入撞 primary key
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const task = saveMutex.then(
    () => saveGameStateImpl(State, opts),
    () => saveGameStateImpl(State, opts)
  );
  saveMutex = task.catch(() => {});
  return task;
}

async function saveGameStateImpl(State: GameState, opts: SaveOptions = {}): Promise<SaveResult> {
  if (!sb) return { saved: false, reason: 'not_initialized' };
  const user = await getUser();
  if (!user) return { saved: false, reason: 'not_signed_in' };
  const pid = user.id;
  const isAuto = Boolean(opts.isAuto);

  // 防止剛開頁未完成雲端載入前，自動存檔用預設狀態覆蓋雲端進度
  if (isAuto && initialLoadReadyForUserId !== pid) {
    return { saved: false, reason: 'initial_load_pending' };
  }

  // 檢查遠端players現況（版本時間＋防預設初始值誤洗高進度帳號）
  const verRes = await sb
    .from('players')
    .select('id, last_sync_at, tech_level, tech_exp, tech_points, metal, coins')
    .eq('id', pid)
    .maybeSingle();
  assertDbOk('players:version_check', verRes);
  const remotePlayer = (verRes.data || null) as Record<string, unknown> | null;
  const remoteExists = Boolean(remotePlayer);

  // 多裝置衝突保護：自動存檔前先核對 DB 版本時間，如另一裝置較新則停止覆蓋
  if (isAuto && remotePlayer?.last_sync_at) {
    const remoteMs = new Date(String(remotePlayer.last_sync_at)).getTime();
    if (Number.isFinite(remoteMs) && remoteMs > lastKnownRemoteSyncMs + 2000) {
      return { saved: false, reason: 'remote_newer', remoteMs };
    }
  }

  // 防預設值洗帳保護：若本機仍係初始預設狀態，但雲端已有進度（含 tech_progress），攔截寫入
  if (!opts.allowDefaultOverwrite && looksLikeDefaultStarterState(State)) {
    let hasRemoteProgress = remotePlayerHasProgress(remotePlayer);
    if (!hasRemoteProgress && remoteExists) {
      const tpRes = await sb.from('tech_progress').select('lv').eq('player_id', pid).gt('lv', 0).limit(1);
      if (!tpRes.error && Array.isArray(tpRes.data) && tpRes.data.length > 0) {
        hasRemoteProgress = true;
      }
    }
    if (hasRemoteProgress) {
      return { saved: false, reason: 'starter_overwrite_blocked' };
    }
  }

  const nowIso = new Date().toISOString();

  // 寫入前先清除任何重複實體 ID（修正舊版本重載後 counter 重置導致同艦隊重複 u1/u2 嘅問題）
  dedupeEntityIds(State);

  // 準備 players 負載（既有帳號改為「最後先寫」，確保子表全部成功才更新資源與 last_sync_at，避免半截 split-brain）
  const recruitReadyAt = new Date(Date.now() + Math.max(0, State.recruitSecLeft || 0) * 1000).toISOString();
  const crewMeta: Record<string, { p?: string; am?: number; dm?: number; sm?: number; b?: number }> = {};
  for (const cr of [...(State.crew || []), ...(State.crewPool || [])]) {
    ensureCrewTraits(cr);
    crewMeta[cr.id] = {
      p: cr.personality,
      am: cr.atkMax,
      dm: cr.defMax,
      sm: cr.spdMax,
      b: cr.battles || 0
    };
  }
  const playerPayload: Record<string, unknown> = {
    id: pid,
    metal: Math.round(State.metal || 0),
    coins: Math.round(State.coins || 0),
    energy: Math.round(State.energy || 0),
    forge_steps: Math.round(State.forgeSteps || 0),
    step_carry: State.stepCarry || 0,
    tech_level: State.techLevel || 1,
    tech_exp: State.techExp || 0,
    tech_points: State.techPoints || 0,
    mission_stats: {
      ...(State.missionStats || {}),
      __fleetName: State.fleetName || '末日艦隊',
      __claimedAch: State.claimedAchievements || [],
      __crewMeta: crewMeta
    },
    crystals: State.crystals || {},
    part_instances: State.partInstances || [],
    recruit_ready_at: recruitReadyAt,
    last_sync_at: nowIso,
    updated_at: nowIso
  };
  const upsertPlayerRow = async () => {
    let playerRes = await sb!.from('players').upsert(playerPayload);
    if (playerRes.error && /(crystals|part_instances)/i.test(playerRes.error.message || '')) {
      delete playerPayload.crystals;
      delete playerPayload.part_instances;
      playerRes = await sb!.from('players').upsert(playerPayload);
    }
    assertDbOk('players', playerRes);
  };

  // 若為全新玩家尚未有 players 主列，先建立主列以滿足子表外鍵約束
  if (!remoteExists) {
    await upsertPlayerRow();
  }

  // 1. 艦隊單位（含已裝備零件凹槽與晶石 __meta）— 先 upsert 後清舊 ID，防斷線食船
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const buildFleetRows = () => allUnits.map(u => ({
    id: u.id,
    player_id: pid,
    cls: u.cls,
    name: u.name,
    hp_ratio: u.hpRatio === undefined ? 1 : u.hpRatio,
    loadout: packLoadOutForDb(u.loadOut, u.loadOutMeta)
  }));
  const existingFleetRes = await sb.from('fleet_units').select('id').eq('player_id', pid);
  assertDbOk('fleet_units:existing', existingFleetRes);
  const existingFleetIds = (existingFleetRes.data || []).map(r => String(r.id));
  if (allUnits.length > 0) {
    let fleetUp = await sb.from('fleet_units').upsert(buildFleetRows());
    if (isPkOrRlsCollisionError(fleetUp.error)) {
      // 若資料表主鍵為全域單欄 id 與其他玩家撞號，自動為本玩家單位加上 player 前綴並同步更新人員駐艦指派
      const idMap = new Map<string, string>();
      for (const u of allUnits) {
        const nextId = namespaceIdForPlayer(pid, u.id);
        if (nextId !== u.id) {
          idMap.set(u.id, nextId);
          u.id = nextId;
        }
      }
      if (idMap.size > 0) {
        for (const c of State.crew || []) {
          if (c.assignedUnitId && idMap.has(c.assignedUnitId)) {
            c.assignedUnitId = idMap.get(c.assignedUnitId) || c.assignedUnitId;
          }
        }
        if (State.refitUnitId && idMap.has(State.refitUnitId)) {
          State.refitUnitId = idMap.get(State.refitUnitId) || State.refitUnitId;
        }
      }
      fleetUp = await sb.from('fleet_units').upsert(buildFleetRows());
    }
    assertDbOk('fleet_units:upsert', fleetUp);
    await deleteStalePlayerRows(sb, 'fleet_units', pid, 'id', existingFleetIds, new Set(allUnits.map(u => u.id)));
  }

  // 2. 部件倉庫（同步鏡像數量）— 先 upsert 後清已用完 part_id
  syncInventoryFromInstances();
  const invRows = Object.entries(State.inventory || {})
    .filter(([, qty]) => qty > 0)
    .map(([part_id, qty]) => ({ player_id: pid, part_id, qty }));
  const existingInvRes = await sb.from('inventory').select('part_id').eq('player_id', pid);
  assertDbOk('inventory:existing', existingInvRes);
  const existingInvIds = (existingInvRes.data || []).map(r => String(r.part_id));
  if (invRows.length > 0) {
    assertDbOk('inventory:upsert', await sb.from('inventory').upsert(invRows));
  }
  await deleteStalePlayerRows(sb, 'inventory', pid, 'part_id', existingInvIds, new Set(invRows.map(r => r.part_id)));

  // 3. 在編人員與候補名單 — 先 upsert 後清舊 ID
  const buildCrewRows = () => (State.crew || []).map(c => ({
    id: c.id, player_id: pid, name: c.name, gender: c.gender || 'male',
    rank: c.rank, role: c.role, hp: c.hp ?? 100,
    atk: c.atk, def: c.def, spd: c.spd,
    skill: c.skill, skill2: c.skill2 || null,
    color: c.color, hair: c.hair, accent: c.accent,
    assigned_unit_id: c.assignedUnitId || null
  }));
  const existingCrewRes = await sb.from('crew').select('id').eq('player_id', pid);
  assertDbOk('crew:existing', existingCrewRes);
  const existingCrewIds = (existingCrewRes.data || []).map(r => String(r.id));
  if ((State.crew || []).length > 0) {
    let crewUp = await sb.from('crew').upsert(buildCrewRows());
    if (isPkOrRlsCollisionError(crewUp.error)) {
      for (const c of State.crew || []) c.id = namespaceIdForPlayer(pid, c.id);
      crewUp = await sb.from('crew').upsert(buildCrewRows());
    }
    assertDbOk('crew:upsert', crewUp);
  }
  await deleteStalePlayerRows(sb, 'crew', pid, 'id', existingCrewIds, new Set((State.crew || []).map(c => c.id)));

  const buildPoolRows = () => (State.crewPool || []).map(c => ({
    id: c.id, player_id: pid, name: c.name, gender: c.gender || 'male',
    rank: c.rank, role: c.role,
    atk: c.atk, def: c.def, spd: c.spd,
    skill: c.skill, skill2: c.skill2 || null,
    color: c.color, hair: c.hair, accent: c.accent
  }));
  const existingPoolRes = await sb.from('crew_pool').select('id').eq('player_id', pid);
  assertDbOk('crew_pool:existing', existingPoolRes);
  const existingPoolIds = (existingPoolRes.data || []).map(r => String(r.id));
  if ((State.crewPool || []).length > 0) {
    let poolUp = await sb.from('crew_pool').upsert(buildPoolRows());
    if (isPkOrRlsCollisionError(poolUp.error)) {
      for (const c of State.crewPool || []) c.id = namespaceIdForPlayer(pid, c.id);
      poolUp = await sb.from('crew_pool').upsert(buildPoolRows());
    }
    assertDbOk('crew_pool:upsert', poolUp);
  }
  await deleteStalePlayerRows(sb, 'crew_pool', pid, 'id', existingPoolIds, new Set((State.crewPool || []).map(c => c.id)));

  // 4. 建造佇列（以 finish_at 時間戳保存，閂機都會繼續倒數）— 先 upsert 後清完工任務
  // （排在 fleet_units upsert 之後，確保完工艦船已安全入列先移除佇列）
  const buildQueueRows = () => (State.buildQueue || []).map(j => ({
    id: String(j.id),
    player_id: pid,
    cls: j.cls,
    name: j.name,
    loadout: packLoadOutForDb(j.loadOut, j.loadOutMeta),
    stage: j.stage,
    done_steps: j.done || 0,
    need_steps: j.need || 0,
    finish_at: j.stage === 'building'
      ? new Date(Date.now() + Math.max(0, j.timeLeft || 0) * 1000).toISOString()
      : null
  }));
  const existingQueueRes = await sb.from('build_queue').select('id').eq('player_id', pid);
  assertDbOk('build_queue:existing', existingQueueRes);
  const existingQueueIds = (existingQueueRes.data || []).map(r => String(r.id));
  if ((State.buildQueue || []).length > 0) {
    let queueUp = await sb.from('build_queue').upsert(buildQueueRows());
    if (isPkOrRlsCollisionError(queueUp.error)) {
      for (const j of State.buildQueue || []) j.id = namespaceIdForPlayer(pid, String(j.id));
      queueUp = await sb.from('build_queue').upsert(buildQueueRows());
    }
    assertDbOk('build_queue:upsert', queueUp);
  }
  await deleteStalePlayerRows(sb, 'build_queue', pid, 'id', existingQueueIds, new Set((State.buildQueue || []).map(j => String(j.id))));

  // 5. 科技樹進度
  const techRows = Object.entries(State.tech || {}).map(([node_id, lv]) => ({
    player_id: pid, node_id, lv: lv || 0
  }));
  if (techRows.length > 0) {
    assertDbOk('tech_progress', await sb.from('tech_progress').upsert(techRows));
  }

  // 6. 探索迷霧、駐點與補給站冷卻
  const stationCooldowns: Record<string, number> = {};
  (State.mapObjects || []).forEach(o => {
    if (o.type === 'station' && o.lastUsedAt) stationCooldowns[o.id] = o.lastUsedAt;
  });
  const worldPayload: Record<string, unknown> = {
    player_id: pid,
    player_lat: State.playerPos?.lat ?? 22.3027,
    player_lng: State.playerPos?.lng ?? 114.1772,
    explored_hexes: Array.from(State.exploredHexes || []),
    station_cooldowns: stationCooldowns,
    outposts: State.outposts || [],
    updated_at: nowIso
  };
  let worldRes = await sb.from('world_progress').upsert(worldPayload);
  if (worldRes.error && /outposts/i.test(worldRes.error.message || '')) {
    // 尚未在 Supabase 執行 ALTER TABLE 新增 outposts 欄位時，優雅降級以免影響現有存檔
    delete worldPayload.outposts;
    worldRes = await sb.from('world_progress').upsert(worldPayload);
  }
  assertDbOk('world_progress', worldRes);

  // 7. 最後才提交 players 與 last_sync_at（確保所有子表都已成功寫入先推進版本時間）
  if (remoteExists) {
    await upsertPlayerRow();
  }

  lastSavedAt = Date.now();
  lastKnownRemoteSyncMs = new Date(nowIso).getTime();
  initialLoadReadyForUserId = pid;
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

  assertDbOk('players:select', pRes);
  assertDbOk('fleet_units:select', fRes);
  assertDbOk('inventory:select', iRes);
  assertDbOk('crew:select', cRes);
  assertDbOk('crew_pool:select', cpRes);
  assertDbOk('build_queue:select', qRes);
  assertDbOk('tech_progress:select', tRes);
  assertDbOk('world_progress:select', wRes);

  if (!pRes.data) {
    initialLoadReadyForUserId = pid;
    lastKnownRemoteSyncMs = 0;
    return { loaded: false, reason: 'empty_profile' };
  }
  const p = pRes.data;
  const nowMs = Date.now();
  const lastMs = p.last_sync_at ? new Date(p.last_sync_at).getTime() : nowMs;
  lastKnownRemoteSyncMs = Number.isFinite(lastMs) ? lastMs : nowMs;
  initialLoadReadyForUserId = pid;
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
  const rawStats = (p.mission_stats && typeof p.mission_stats === 'object')
    ? { ...(p.mission_stats as Record<string, unknown>) }
    : {};
  if (typeof rawStats.__fleetName === 'string' && rawStats.__fleetName.trim()) {
    State.fleetName = rawStats.__fleetName.trim().slice(0, 16);
    saveFleetNameLocal();
  }
  delete rawStats.__fleetName;
  if (Array.isArray(rawStats.__claimedAch)) {
    const cloudClaimed = (rawStats.__claimedAch as unknown[]).filter((x): x is string => typeof x === 'string');
    State.claimedAchievements = Array.from(new Set(cloudClaimed));
    saveClaimedAchievementsLocal();
    updateAchievementBadge();
  }
  delete rawStats.__claimedAch;
  const rawCrewMeta = (rawStats.__crewMeta && typeof rawStats.__crewMeta === 'object')
    ? (rawStats.__crewMeta as Record<string, { p?: string; am?: number; dm?: number; sm?: number; b?: number }>)
    : {};
  delete rawStats.__crewMeta;
  State.missionStats = {
    battleExp: Number(rawStats.battleExp || 0),
    explored: Number(rawStats.explored || 0),
    ruins: Number(rawStats.ruins || 0),
    wins: Number(rawStats.wins || 0),
    stations: Number(rawStats.stations || 0)
  };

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
      const { loadOut, loadOutMeta } = unpackLoadOutFromDb(u.loadout);
      State.fleet[cls].push({
        id: u.id, cls, name: u.name,
        hpRatio: healedRatio,
        loadOut,
        loadOutMeta
      });
    });
  }

  // 技術晶石與零件實例（若舊存檔無 part_instances，自動由舊 inventory 依新機率補擲凹槽）
  State.crystals = (p.crystals && typeof p.crystals === 'object') ? { ...p.crystals } : {};
  State.inventory = {};
  (iRes.data || []).forEach(r => { State.inventory[r.part_id] = r.qty; });
  if (Array.isArray(p.part_instances) && p.part_instances.length > 0) {
    State.partInstances = (p.part_instances as Array<Partial<PartInstance>>)
      .filter(x => x && typeof x.partId === 'string')
      .map(x => normalizePartInstance(x, x.partId as string));
  } else {
    State.partInstances = [];
  }
  migrateLegacyInventoryAndFleet();
  saveSocketsLocal();

  // 人員與候補名單
  const applyMeta = (cr: GameState['crew'][number]) => {
    const m = rawCrewMeta[cr.id];
    if (m) {
      if (typeof m.p === 'string') cr.personality = m.p as GameState['crew'][number]['personality'];
      if (typeof m.am === 'number') cr.atkMax = m.am;
      if (typeof m.dm === 'number') cr.defMax = m.dm;
      if (typeof m.sm === 'number') cr.spdMax = m.sm;
      if (typeof m.b === 'number') cr.battles = m.b;
    }
    return ensureCrewTraits(cr);
  };
  if (cRes.data?.length) {
    State.crew = cRes.data.map(c => applyMeta({
      id: c.id, name: c.name, gender: c.gender,
      rank: c.rank, role: c.role, hp: c.hp,
      atk: c.atk, def: c.def, spd: c.spd,
      skill: c.skill, skill2: c.skill2,
      color: c.color, hair: c.hair, accent: c.accent,
      assignedUnitId: c.assigned_unit_id
    }));
  }
  State.crewPool = (cpRes.data || []).map(c => applyMeta({
    id: c.id, name: c.name, gender: c.gender,
    rank: c.rank, role: c.role, hp: 100,
    atk: c.atk, def: c.def, spd: c.spd,
    skill: c.skill, skill2: c.skill2,
    color: c.color, hair: c.hair, accent: c.accent,
    assignedUnitId: null
  }));

  // 候補名單離線自動招募倒數結算（每 10 分鐘補充 1 位，上限 6 位）
  const addCand = helpers.addCrewCandidate || addCrewCandidate;
  const recruitTargetMs = p.recruit_ready_at ? new Date(p.recruit_ready_at).getTime() : (nowMs + 600000);
  if (State.crewPool.length < 6 && nowMs >= recruitTargetMs) {
    const elapsedAfterTargetMs = Math.max(0, nowMs - recruitTargetMs);
    const gained = Math.min(6 - State.crewPool.length, 1 + Math.floor(elapsedAfterTargetMs / 600000));
    for (let i = 0; i < gained; i++) addCand('離線招募');
    if (State.crewPool.length >= 6) {
      State.recruitSecLeft = 600;
    } else {
      const remSec = Math.floor(elapsedAfterTargetMs / 1000) % 600;
      State.recruitSecLeft = Math.max(1, 600 - remSec);
    }
    if (gained > 0) Hooks.scheduleAutoSave('crew_recruit');
  } else {
    State.recruitSecLeft = Math.max(0, Math.ceil((recruitTargetMs - nowMs) / 1000));
  }

  // 建造佇列離線倒數結算
  State.buildQueue = [];
  (qRes.data || []).forEach(j => {
    const { loadOut, loadOutMeta } = unpackLoadOutFromDb(j.loadout);
    if (j.stage === 'building' && j.finish_at) {
      const leftSec = Math.ceil((new Date(j.finish_at).getTime() - nowMs) / 1000);
      if (leftSec <= 0 && helpers.onJobFinished) {
        helpers.onJobFinished({ ...j, loadout: loadOut, loadoutMeta: loadOutMeta });
      } else {
        State.buildQueue.push({
          id: j.id, cls: j.cls, name: j.name, loadOut, loadOutMeta,
          stage: 'building', done: j.done_steps, need: j.need_steps, timeLeft: Math.max(0, leftSec)
        });
      }
    } else {
      State.buildQueue.push({
        id: j.id, cls: j.cls, name: j.name, loadOut, loadOutMeta,
        stage: 'fueling', done: j.done_steps, need: j.need_steps, timeLeft: 0
      });
    }
  });

  // 地圖探索進度與駐點
  if (wRes.data) {
    State.playerPos = { lat: wRes.data.player_lat, lng: wRes.data.player_lng };
    State.exploredHexes = new Set(wRes.data.explored_hexes || []);
    if (Array.isArray(wRes.data.outposts)) {
      State.outposts = wRes.data.outposts;
    }
  }

  // 確保載入後所有單位、人員與佇列 ID 均不重複
  dedupeEntityIds(State);

  return { loaded: true, offlineSec };
}

export const FleetCloud = {
  init,
  getUser,
  getUserIdentities,
  signInWithEmail,
  signInWithGoogle,
  signInWithApple,
  linkProvider,
  unlinkProvider,
  signOut,
  scheduleSave,
  flushSave,
  isAutoSaveEnabled,
  setAutoSaveEnabled,
  getLastSavedAt,
  saveGameState,
  loadGameState
};

export interface CloudUICallbacks {
  state: GameState;
  updateTopHUD: () => void;
  renderHangar: () => void;
  toast: (msg: string, type?: string) => void;
}

function readOAuthErrorFromUrl(): string | null {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  const hashParams = new URLSearchParams(hash);
  const queryParams = new URLSearchParams(window.location.search);
  const desc = hashParams.get('error_description') || queryParams.get('error_description');
  const err = hashParams.get('error') || queryParams.get('error');
  if (!desc && !err) return null;
  // Clean URL after reading error so refresh doesn't repeat it
  window.history.replaceState({}, document.title, window.location.pathname);
  return desc ? desc.replace(/\+/g, ' ') : (err || null);
}

export function initCloudUI(cb: CloudUICallbacks): void {
  try {
    FleetCloud.init(SB_URL, SB_KEY);
  } catch (e) {
    console.warn('[FleetCloud] init skipped:', e);
  }

  window.FleetCloud = FleetCloud;

  const modal = document.getElementById('cloud-modal');
  const cloudBtn = document.getElementById('cloud-btn');
  const statusEl = document.getElementById('cloud-status');
  const loginBox = document.getElementById('cloud-login-box');
  const authedBox = document.getElementById('cloud-authed-box');
  const accountMetaEl = document.getElementById('cloud-account-meta');
  const bindingsEl = document.getElementById('cloud-bindings-list');
  if (!modal || !statusEl || !loginBox || !authedBox) return;

  let loadedOnceForUserId: string | null = null;

  const setStatus = (text: string, isError = false) => {
    statusEl.textContent = text;
    statusEl.style.color = isError ? '#ff8ca0' : '#9ad1ff';
  };

  function updateCloudButton(signedIn: boolean): void {
    if (!cloudBtn) return;
    cloudBtn.classList.toggle('is-authed', signedIn);
    cloudBtn.title = signedIn ? '帳號已登入（點擊管理綁定與存檔）' : '登入 / 綁定帳號與雲端存檔';
  }

  function renderBindings(identities: Array<{ provider: string; identity_data?: Record<string, unknown> }>): void {
    if (!bindingsEl) return;
    const total = identities.length;
    const providers: Array<{ key: OAuthAccountProvider; label: string; icon: string }> = [
      { key: 'google', label: 'Google (Gmail)', icon: 'G' },
      { key: 'apple', label: 'Apple Account', icon: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.32c.68-.83 1.14-1.98 1.01-3.12-.98.04-2.17.65-2.87 1.48-.63.73-1.18 1.9-1.03 3.02 1.09.08 2.21-.55 2.89-1.38z"/></svg>' }
    ];

    bindingsEl.innerHTML = providers.map(({ key, label, icon }) => {
      const matched = identities.find(i => i.provider === key);
      const idEmail = matched?.identity_data?.email;
      const emailHint = typeof idEmail === 'string' && idEmail ? ` · ${idEmail}` : '';
      const canUnlink = !!matched && total > 1;
      const badge = matched
        ? `<span class="acct-badge linked">✓ 已綁定</span>`
        : `<span class="acct-badge">未綁定</span>`;
      const actionBtn = matched
        ? (canUnlink
            ? `<button class="px-btn acct-unlink-btn" data-unlink="${key}">解除</button>`
            : `<button class="px-btn acct-unlink-btn" disabled title="至少保留一種登入方式">主帳號</button>`)
        : `<button class="px-btn primary acct-link-btn" data-link="${key}">綁定</button>`;
      return `
        <div class="acct-bind-row">
          <div class="acct-bind-info">
            <span class="acct-provider-ico acct-${key}">${icon}</span>
            <div class="acct-bind-text">
              <div><b>${label}</b> ${badge}</div>
              <div class="acct-bind-sub">${matched ? `已連結${emailHint}` : '綁定後可用此帳號直接登入同一個存檔'}</div>
            </div>
          </div>
          ${actionBtn}
        </div>`;
    }).join('');

    bindingsEl.querySelectorAll<HTMLButtonElement>('[data-link]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const provider = btn.dataset.link as OAuthAccountProvider;
        const label = provider === 'google' ? 'Google (Gmail)' : 'Apple Account';
        setStatus(`正在跳轉至 ${label} 進行綁定…`);
        try {
          const { error } = await FleetCloud.linkProvider(provider);
          if (error) setStatus(`綁定失敗：${formatAuthError(error)}`, true);
        } catch (e) {
          setStatus(`綁定失敗：${formatAuthError(e)}`, true);
        }
      });
    });

    bindingsEl.querySelectorAll<HTMLButtonElement>('[data-unlink]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const provider = btn.dataset.unlink as OAuthAccountProvider;
        const label = provider === 'google' ? 'Google (Gmail)' : 'Apple Account';
        setStatus(`正在解除綁定 ${label}…`);
        try {
          const { error } = await FleetCloud.unlinkProvider(provider);
          if (error) {
            setStatus(`解除綁定失敗：${formatAuthError(error)}`, true);
          } else {
            setStatus(`✓ 已解除綁定 ${label}`);
            cb.toast(`已解除綁定 ${label}`, 'loot');
            await refreshCloudUI(false);
          }
        } catch (e) {
          setStatus(`解除綁定失敗：${formatAuthError(e)}`, true);
        }
      });
    });
  }

  async function refreshCloudUI(autoLoad = false): Promise<void> {
    const user = await FleetCloud.getUser().catch(() => null);
    if (user) {
      updateCloudButton(true);
      const displayName =
        (typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name) ||
        user.email ||
        '艦長';
      statusEl!.style.color = '#9ad1ff';
      statusEl!.innerHTML = `已登入：<b style="color:#38f28d">${displayName}</b>`;
      if (accountMetaEl) {
        const shortId = user.id.slice(0, 8);
        accountMetaEl.textContent = `帳號 ID：${shortId}…${user.email ? ` · ${user.email}` : ''}`;
      }
      loginBox!.style.display = 'none';
      authedBox!.style.display = 'flex';

      const identities = await FleetCloud.getUserIdentities().catch(() => []);
      renderBindings(identities);

      if (autoLoad && loadedOnceForUserId !== user.id) {
        loadedOnceForUserId = user.id;
        try {
          const res = await FleetCloud.loadGameState(cb.state);
          if (res.loaded) {
            cb.updateTopHUD();
            if (cb.state.activeTab === 'hangar') cb.renderHangar();
            Hooks.updateMapHUD();
            cb.toast('☁ 已同步雲端存檔（離線 ' + Math.floor((res.offlineSec || 0) / 60) + ' 分鐘）', 'success');
            checkAutoTechLevelUp();
          }
        } catch (e) {
          // 網絡錯誤時重設，避免未下載完存檔就被自動存檔覆蓋，並容許下次重試
          loadedOnceForUserId = null;
          initialLoadReadyForUserId = null;
          console.warn('[FleetCloud] initial load failed:', e);
        }
      }
    } else {
      loadedOnceForUserId = null;
      initialLoadReadyForUserId = null;
      lastKnownRemoteSyncMs = 0;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      updateCloudButton(false);
      setStatus('未登入（可用 Google / Apple 或 Email 登入同步雲端存檔）');
      loginBox!.style.display = 'flex';
      authedBox!.style.display = 'none';
      if (accountMetaEl) accountMetaEl.textContent = '';
      if (bindingsEl) bindingsEl.innerHTML = '';
    }
  }

  const handleOAuthLogin = async (provider: OAuthAccountProvider) => {
    const label = provider === 'google' ? 'Google (Gmail)' : 'Apple Account';
    setStatus(`正在跳轉至 ${label} 登入…`);
    try {
      const { error } = provider === 'google'
        ? await FleetCloud.signInWithGoogle()
        : await FleetCloud.signInWithApple();
      if (error) setStatus(`登入失敗：${formatAuthError(error)}`, true);
    } catch (e) {
      setStatus(`登入失敗：${formatAuthError(e)}`, true);
    }
  };

  document.getElementById('cloud-btn')?.addEventListener('click', () => {
    modal.style.display = 'flex';
    refreshCloudUI(false);
  });
  document.getElementById('cloud-close-btn')?.addEventListener('click', () => {
    modal.style.display = 'none';
  });
  document.getElementById('cloud-google-btn')?.addEventListener('click', () => {
    void handleOAuthLogin('google');
  });
  document.getElementById('cloud-apple-btn')?.addEventListener('click', () => {
    void handleOAuthLogin('apple');
  });
  document.getElementById('cloud-send-otp')?.addEventListener('click', async () => {
    const emailInput = document.getElementById('cloud-email') as HTMLInputElement | null;
    const email = (emailInput?.value || '').trim();
    if (!email) { setStatus('請先輸入有效嘅 Email 地址', true); return; }
    setStatus('寄送中…');
    try {
      const { error } = await FleetCloud.signInWithEmail(email);
      setStatus(error ? ('寄送失敗：' + formatAuthError(error)) : '✓ 已寄出登入連結！請去 Email 信箱撳連結返嚟。', !!error);
    } catch (e) {
      setStatus('寄送失敗：' + formatAuthError(e), true);
    }
  });
  const autoSaveToggle = document.getElementById('cloud-autosave-toggle') as HTMLInputElement | null;
  const autoSaveStatusEl = document.getElementById('cloud-autosave-status');

  const formatClock = (ms: number): string => {
    const d = new Date(ms);
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  };

  const renderAutoSaveStatus = (status: 'saving' | 'saved' | 'error' | 'disabled' | 'synced', detail?: string): void => {
    if (!autoSaveStatusEl) return;
    if (status === 'disabled' || !isAutoSaveEnabled()) {
      autoSaveStatusEl.textContent = '自動存檔：已暫停';
      autoSaveStatusEl.style.color = '#7c97be';
      return;
    }
    if (status === 'saving') {
      autoSaveStatusEl.textContent = '自動存檔：儲存中…';
      autoSaveStatusEl.style.color = '#ffbe3b';
      return;
    }
    if (status === 'synced') {
      autoSaveStatusEl.textContent = '自動存檔：已拉取另一裝置較新進度';
      autoSaveStatusEl.style.color = '#00e5ff';
      return;
    }
    if (status === 'error') {
      autoSaveStatusEl.textContent = `自動存檔失敗：${detail || '未知錯誤'}`;
      autoSaveStatusEl.style.color = '#ff8ca0';
      return;
    }
    autoSaveStatusEl.textContent = lastSavedAt
      ? `自動存檔：已開啟 · 上次 ${formatClock(lastSavedAt)}`
      : '自動存檔：已開啟（操作後自動同步）';
    autoSaveStatusEl.style.color = '#38f28d';
  };

  onAutoSaveStatus = renderAutoSaveStatus;
  onRemoteNewerDetected = () => {
    cb.updateTopHUD();
    if (cb.state.activeTab === 'hangar') cb.renderHangar();
    Hooks.updateMapHUD();
    cb.toast('☁ 偵測到另一部裝置有較新存檔，已自動同步最新進度！', 'loot');
    checkAutoTechLevelUp();
  };
  if (autoSaveToggle) {
    autoSaveToggle.checked = isAutoSaveEnabled();
    autoSaveToggle.addEventListener('change', () => {
      setAutoSaveEnabled(autoSaveToggle.checked);
      cb.toast(autoSaveToggle.checked ? '已開啟雲端自動存檔' : '已暫停雲端自動存檔', autoSaveToggle.checked ? 'success' : '');
    });
  }
  renderAutoSaveStatus(isAutoSaveEnabled() ? 'saved' : 'disabled');

  document.getElementById('cloud-save-now')?.addEventListener('click', async () => {
    setStatus('上傳中…');
    try {
      let res = await FleetCloud.saveGameState(cb.state);
      if (!res.saved && res.reason === 'starter_overwrite_blocked') {
        const proceed = window.confirm('偵測到本機目前仍為新帳號初始值，而雲端已有進度。\n確定要用本機初始值覆蓋雲端存檔嗎？（建議按「取消」，然後改按「立即下載」。）');
        if (!proceed) {
          setStatus('已取消上傳，請按「立即下載」還原雲端進度。', true);
          return;
        }
        res = await FleetCloud.saveGameState(cb.state, { allowDefaultOverwrite: true });
      }
      if (res.saved) {
        setStatus('✓ 已成功上傳存檔至 Supabase！');
        renderAutoSaveStatus('saved');
      } else {
        setStatus(`上傳失敗：${res.reason === 'not_signed_in' ? '尚未登入' : (res.reason || '未知原因')}`, true);
      }
    } catch (e) {
      setStatus('上傳失敗：' + formatAuthError(e), true);
      renderAutoSaveStatus('error', formatAuthError(e));
    }
  });
  document.getElementById('cloud-load-now')?.addEventListener('click', async () => {
    setStatus('下載中…');
    try {
      const res = await FleetCloud.loadGameState(cb.state);
      if (res.loaded) {
        cb.updateTopHUD();
        cb.renderHangar();
        Hooks.updateMapHUD();
        setStatus('✓ 已載入雲端存檔（離線 ' + Math.floor((res.offlineSec || 0) / 60) + ' 分鐘）');
        checkAutoTechLevelUp();
      } else {
        setStatus('雲端暫時未有存檔，請先按「立即上傳」。');
      }
    } catch (e) {
      setStatus('下載失敗：' + formatAuthError(e), true);
    }
  });
  document.getElementById('cloud-logout-btn')?.addEventListener('click', async () => {
    await FleetCloud.signOut();
    refreshCloudUI(false);
    cb.toast('已登出帳號', '');
  });

  if (sb) {
    sb.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        void refreshCloudUI(true);
      } else if (event === 'SIGNED_OUT') {
        void refreshCloudUI(false);
      }
    });
  }

  // 每 30 秒自動背景存檔（僅已登入且開啟自動存檔時執行）
  setInterval(() => {
    if (isAutoSaveEnabled()) {
      FleetCloud.scheduleSave(cb.state, 100);
    }
  }, 30000);

  // 切回分頁／從背景甦醒時即時檢查雲端 last_sync_at，避免用舊分頁繼續遊玩
  let lastResumeCheckAt = 0;
  const checkRemoteOnResume = async (): Promise<void> => {
    const now = Date.now();
    if (!sb || saveInFlight || now - lastResumeCheckAt < 3000) return;
    lastResumeCheckAt = now;
    try {
      const user = await FleetCloud.getUser();
      if (!user) return;
      if (initialLoadReadyForUserId !== user.id) {
        void refreshCloudUI(true);
        return;
      }
      const verRes = await sb.from('players').select('last_sync_at').eq('id', user.id).maybeSingle();
      if (verRes.error || !verRes.data?.last_sync_at) return;
      const remoteMs = new Date(String(verRes.data.last_sync_at)).getTime();
      if (Number.isFinite(remoteMs) && remoteMs > lastKnownRemoteSyncMs + 2000) {
        const pull = await FleetCloud.loadGameState(cb.state);
        if (pull.loaded) {
          onRemoteNewerDetected?.();
          renderAutoSaveStatus('synced');
        }
      }
    } catch (_) {
      // Ignore transient resume checks
    }
  };

  // 手機切背景 / 鎖屏 / 關分頁前立即補存一次；切返嚟立即核對雲端有冇較新存檔
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      FleetCloud.flushSave(cb.state);
    } else if (document.visibilityState === 'visible') {
      void checkRemoteOnResume();
    }
  });
  window.addEventListener('pagehide', () => {
    FleetCloud.flushSave(cb.state);
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      void checkRemoteOnResume();
    }
  });

  const callbackErr = readOAuthErrorFromUrl();
  if (callbackErr) {
    modal.style.display = 'flex';
    setStatus(`驗證失敗：${formatAuthError(callbackErr)}`, true);
    cb.toast(`帳號驗證失敗：${formatAuthError(callbackErr)}`, 'danger');
  } else {
    setTimeout(() => void refreshCloudUI(true), 600);
  }
}
