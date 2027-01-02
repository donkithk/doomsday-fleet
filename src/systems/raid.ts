import bossSpriteT1 from '../assets/boss-sprite-t1.webp';
import bossSpriteT2 from '../assets/boss-sprite-t2.webp';
import bossSpriteT3 from '../assets/boss-sprite-t3.webp';
import { CRYSTAL_BY_ID, formatSocketText, renderCrystalIconHtml, rollRandomCrystal } from '../data/crystals';
import { PART_CATALOG, RARITY_META } from '../data/parts';
import {
  RAID_ACTIVE_DURATION_MS,
  RAID_ENTRY_ENERGY,
  RAID_INTERACT_HEX_RANGE,
  RAID_SHARE_BONUS_THRESHOLD,
  RAID_SORTIE_DURATION_SEC,
  RAID_TIER_SPECS,
  RAID_TOP_RANK_THRESHOLD,
  getRegionalRaidSeeds,
  isExpiredDormantRegionalRaid
} from '../data/raids';
import type { Part, PartInstance, RaidBossState, RaidContributor, RaidTier, TechCrystal } from '../types';
import { getSupabaseClient, getUser } from './cloud';
import { axialDistance, formatDurationMs, getOutpostFootprint, isHexOccupiedByOutpost } from './outpost';
import { SFX } from './sfx';
import {
  DEFAULT_FLEET_NAME,
  Hooks,
  State,
  addCrystal,
  addPart,
  addTechExp,
  formatHexDistance,
  genUniqueId
} from './state';
import { toast, updateTopHUD } from './ui';

/* =========================================================
 * Phase 3：多人合作 Raid Boss 系統
 * - 佔地 4 格（2×2 斜向平行四邊形），須撥開迷霧且 3 格內方可互動
 * - 每 2 小時區域固定刷新，出場／開戰後限時 10 分鐘內擊破才算勝利
 * - 每次出擊 60 秒、耗 30⚡，可反覆入場無冷卻
 * - 透過 Supabase 原子 RPC 同步多人血量與傷害排行，離線時優雅降級本地運行
 * ========================================================= */

export type RaidSyncStatus = 'unknown' | 'cloud' | 'local_not_signed_in' | 'local_no_table' | 'error';

const RAID_LOCAL_KEY = 'df_raid_local_v1';
const RAID_DEFEATED_KEY = 'df_raid_defeated_v1';
const RAID_DEFEATED_TTL_MS = 48 * 60 * 60 * 1000;
const RAID_SYNC_BACKOFF_MS = 15000;
const RAID_SPATIAL_QUERY_RADIUS = 24;
let raidModalBound = false;
let activeRaidModalId: string | null = null;
let activeRaidModalPos: { q: number; r: number } | null = null;
let raidModalTickTimer: ReturnType<typeof setInterval> | null = null;
let raidModalPollTimer: ReturnType<typeof setInterval> | null = null;
let lastSyncAt = 0;
let raidRemoteRetryAt = 0;
let raidSyncStatus: RaidSyncStatus = 'unknown';
let raidSyncError = '';
let raidRealtimeSubscribed = false;
const defeatedRaidMap = new Map<string, number>();

function loadDefeatedRaidsLocal(): void {
  try {
    const raw = window.localStorage.getItem(RAID_DEFEATED_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return;
    const now = Date.now();
    defeatedRaidMap.clear();
    for (const [id, ts] of Object.entries(obj as Record<string, unknown>)) {
      const t = Number(ts || 0);
      if (id && Number.isFinite(t) && now - t < RAID_DEFEATED_TTL_MS) {
        defeatedRaidMap.set(id, t);
      }
    }
  } catch (_) {}
}

function saveDefeatedRaidsLocal(): void {
  try {
    const now = Date.now();
    const out: Record<string, number> = {};
    const entries = Array.from(defeatedRaidMap.entries())
      .filter(([, ts]) => now - ts < RAID_DEFEATED_TTL_MS)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 120);
    for (const [id, ts] of entries) out[id] = ts;
    window.localStorage.setItem(RAID_DEFEATED_KEY, JSON.stringify(out));
  } catch (_) {}
}

export function markRaidDefeatedLocal(raidId: string, defeatedAtMs = Date.now()): void {
  if (!raidId) return;
  if (!defeatedRaidMap.has(raidId)) {
    defeatedRaidMap.set(raidId, defeatedAtMs);
    saveDefeatedRaidsLocal();
  }
}

export function unmarkRaidDefeatedLocal(raidId: string): void {
  if (!raidId || !defeatedRaidMap.has(raidId)) return;
  defeatedRaidMap.delete(raidId);
  saveDefeatedRaidsLocal();
}

export function isRaidDefeatedLocally(raidId: string): boolean {
  return defeatedRaidMap.has(raidId);
}

loadDefeatedRaidsLocal();

export function getRaidSyncStatus(): { status: RaidSyncStatus; error: string } {
  return { status: raidSyncStatus, error: raidSyncError };
}

function canAttemptRemote(): boolean {
  if (!getSupabaseClient()) return false;
  return Date.now() >= raidRemoteRetryAt;
}

function recordRaidRemoteError(err: { code?: string; message?: string; status?: number } | null | undefined): boolean {
  if (!err) return false;
  const msg = String(err.message || '');
  const isMissing = err.code === 'PGRST205' || err.code === '42P01' || err.status === 404
    || /raid_bosses|raid_contributions|raid_spawn_or_get|raid_deal_damage|does not exist|schema cache/i.test(msg);
  if (isMissing) {
    raidSyncStatus = 'local_no_table';
    raidSyncError = msg || 'Supabase 尚未建立 Raid Boss 資料表／RPC';
    raidRemoteRetryAt = Date.now() + RAID_SYNC_BACKOFF_MS;
    return true;
  }
  raidSyncStatus = 'error';
  raidSyncError = msg || '雲端同步失敗';
  return true;
}

function mergeBossRowIntoMap(byId: Map<string, RaidBossState>, row: Record<string, unknown>, now: number, isRealtime = false): RaidBossState | null {
  const id = String(row.id || '');
  if (!id) return null;
  const expiresAt = row.expires_at ? new Date(String(row.expires_at)).getTime() : null;
  const startedAt = row.started_at ? new Date(String(row.started_at)).getTime() : null;
  const defeatedAt = row.defeated_at ? new Date(String(row.defeated_at)).getTime() : null;
  const serverUpdatedAt = row.updated_at ? new Date(String(row.updated_at)).getTime() : null;
  const tier = (Math.max(1, Math.min(3, Number(row.tier || 1)))) as RaidTier;
  const nextStatus = (row.status as RaidBossState['status']) || 'active';
  let target = byId.get(id);
  if (!target) {
    target = {
      id,
      tier,
      name: String(row.name || RAID_TIER_SPECS[tier].name),
      q: Number(row.q ?? 0),
      r: Number(row.r ?? 0),
      maxHp: Number(row.max_hp ?? RAID_TIER_SPECS[tier].maxHp),
      hp: Number(row.hp ?? RAID_TIER_SPECS[tier].maxHp),
      status: nextStatus,
      startedAt,
      expiresAt,
      defeatedAt,
      myDamage: 0,
      mySorties: 0,
      claimed: false,
      totalPlayers: 0,
      isTest: id.startsWith('raid_test'),
      serverUpdatedAt
    };
    byId.set(id, target);
  } else {
    // 忽略較舊且亂序到達嘅 Realtime 推播，避免將已擊破嘅 Boss 覆蓋回 active
    if (target.serverUpdatedAt && serverUpdatedAt && serverUpdatedAt < target.serverUpdatedAt) {
      return target;
    }
    if (isRealtime && target.status === 'defeated' && nextStatus === 'active') {
      return target;
    }
    // 伺服器權威狀態直接覆蓋本地快取（避免兩部手機各自保留舊血量）
    target.hp = Number(row.hp ?? target.hp);
    target.maxHp = Number(row.max_hp ?? target.maxHp);
    target.status = (row.status as RaidBossState['status']) || target.status;
    target.startedAt = startedAt ?? target.startedAt;
    target.expiresAt = expiresAt ?? target.expiresAt;
    target.defeatedAt = defeatedAt ?? target.defeatedAt;
    target.serverUpdatedAt = serverUpdatedAt ?? target.serverUpdatedAt;
    if (typeof row.q === 'number') target.q = row.q;
    if (typeof row.r === 'number') target.r = row.r;
  }
  refreshRaidStatusLocal(target, now);
  if (target.status === 'defeated' || target.hp <= 0) {
    markRaidDefeatedLocal(target.id, target.defeatedAt || now);
  }
  return target;
}

function ensureRaidRealtime(): void {
  if (raidRealtimeSubscribed || !canAttemptRemote()) return;
  const sb = getSupabaseClient();
  if (!sb) return;
  raidRealtimeSubscribed = true;
  try {
    sb.channel('raid_bosses_live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'raid_bosses' },
        (payload) => {
          const row = (payload.new || {}) as Record<string, unknown>;
          if (!row.id) return;
          const byId = new Map<string, RaidBossState>(State.raidBosses.map(r => [r.id, r]));
          const prev = byId.get(String(row.id));
          const prevStatus = prev?.status;
          const updated = mergeBossRowIntoMap(byId, row, Date.now(), true);
          if (!updated) return;
          if (updated.status === 'defeated' || updated.hp <= 0) {
            markRaidDefeatedLocal(updated.id, updated.defeatedAt || Date.now());
          }
          State.raidBosses = Array.from(byId.values()).filter(r => {
            if (r.status === 'expired') return false;
            if (r.status === 'defeated' && (r.claimed || r.myDamage <= 0)) return false;
            return true;
          });
          saveRaidsLocal();
          if (prevStatus === 'active' && updated.status === 'defeated' && updated.myDamage <= 0) {
            toast(`⚔ ${updated.name} 已被其他艦隊擊破！`, 'loot');
          }
          if (activeRaidModalId === updated.id && activeRaidModalPos) {
            renderRaidModal(updated, activeRaidModalPos.q, activeRaidModalPos.r, false);
          }
          Hooks.updateMapHUD();
        }
      )
      .subscribe();
  } catch (_) {
    raidRealtimeSubscribed = false;
  }
}

export function getRaidFootprint(q: number, r: number): Array<{ q: number; r: number }> {
  return getOutpostFootprint(q, r);
}

export function getRaidCenterWorld(q: number, r: number, hexSize: number): { wx: number; wy: number } {
  const cells = getRaidFootprint(q, r);
  let wx = 0;
  let wy = 0;
  for (const c of cells) {
    wx += hexSize * (Math.sqrt(3) * c.q + Math.sqrt(3) / 2 * c.r);
    wy += hexSize * (1.5 * c.r);
  }
  return { wx: wx / cells.length, wy: wy / cells.length };
}

export function distanceToRaidHexes(curQ: number, curR: number, raid: { q: number; r: number }): number {
  let minD = Infinity;
  for (const cell of getRaidFootprint(raid.q, raid.r)) {
    const d = axialDistance(curQ, curR, cell.q, cell.r);
    if (d < minD) minD = d;
  }
  return minD;
}

export function isRaidVisibleOnMap(raid: RaidBossState): boolean {
  if (raid.status === 'expired') return false;
  // 已擊破嘅 Boss：只對有參與輸出且尚未領獎嘅玩家保留顯示（改繪製為戰利品圖示，領獎後即消失）
  if (raid.status === 'defeated' || raid.hp <= 0) {
    return raid.myDamage > 0 && !raid.claimed;
  }
  if (defeatedRaidMap.has(raid.id) || isExpiredDormantRegionalRaid(raid)) return false;
  // 必須先探索撥開 4 格佔地內至少 1 格迷霧先會喺星圖顯示
  return getRaidFootprint(raid.q, raid.r).some(c => State.exploredHexes.has(`${c.q},${c.r}`));
}

export function getNearestVisibleRaid(curQ: number, curR: number): RaidBossState | null {
  const candidates = State.raidBosses.filter(r =>
    isRaidVisibleOnMap(r) && (r.status === 'active' || r.status === 'dormant')
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const da = distanceToRaidHexes(curQ, curR, a);
    const db = distanceToRaidHexes(curQ, curR, b);
    const inA = da <= RAID_INTERACT_HEX_RANGE ? 0 : 1;
    const inB = db <= RAID_INTERACT_HEX_RANGE ? 0 : 1;
    if (inA !== inB) return inA - inB;
    const actA = a.status === 'active' ? 0 : 1;
    const actB = b.status === 'active' ? 0 : 1;
    if (actA !== actB) return actA - actB;
    return da - db;
  });
  return candidates[0];
}

export function getRaidTimeLeftMs(raid: RaidBossState, now = Date.now()): number {
  if (raid.status === 'dormant') return RAID_ACTIVE_DURATION_MS;
  if (raid.status !== 'active' || !raid.expiresAt) return 0;
  return Math.max(0, raid.expiresAt - now);
}

export function refreshRaidStatusLocal(raid: RaidBossState, now = Date.now()): void {
  if (isExpiredDormantRegionalRaid(raid, now)) {
    raid.status = 'expired';
  }
  if (raid.status === 'active' && raid.hp > 0 && raid.expiresAt && now >= raid.expiresAt) {
    raid.status = 'expired';
  }
  if (raid.hp <= 0 && raid.status !== 'defeated') {
    raid.hp = 0;
    raid.status = 'defeated';
    if (!raid.defeatedAt) raid.defeatedAt = now;
  }
}

export function saveRaidsLocal(): void {
  try {
    const now = Date.now();
    // 保留有效中、測試召喚中、或未領獎已擊破嘅 Boss
    const kept = State.raidBosses.filter(r => {
      refreshRaidStatusLocal(r, now);
      if (r.status === 'defeated' && r.myDamage > 0 && !r.claimed) return true;
      if (r.status === 'active') return true;
      if (r.status === 'dormant' && !defeatedRaidMap.has(r.id)) return true;
      return false;
    });
    window.localStorage.setItem(RAID_LOCAL_KEY, JSON.stringify(kept));
  } catch (_) {}
}

export function loadRaidsLocal(): void {
  loadDefeatedRaidsLocal();
  try {
    const raw = window.localStorage.getItem(RAID_LOCAL_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    State.raidBosses = parsed
      .filter((r): r is RaidBossState => !!r && typeof r.id === 'string' && typeof r.q === 'number' && typeof r.r === 'number')
      .map(r => {
        refreshRaidStatusLocal(r, now);
        if (r.status === 'defeated' || r.hp <= 0) {
          markRaidDefeatedLocal(r.id, r.defeatedAt || now);
        }
        return r;
      })
      .filter(r => {
        if (r.status === 'defeated') return r.myDamage > 0 && !r.claimed;
        if (defeatedRaidMap.has(r.id)) return false;
        return r.status !== 'expired';
      });
  } catch (_) {}
}

export function getRaidById(raidId: string): RaidBossState | null {
  return State.raidBosses.find(r => r.id === raidId) || null;
}

export function getUnclaimedDefeatedRaids(): RaidBossState[] {
  return State.raidBosses.filter(r => r.status === 'defeated' && r.myDamage > 0 && !r.claimed);
}

/**
 * 同步附近 2 小時區域固定刷新嘅 Raid Boss，並從 Supabase 以「ID 清單＋座標範圍」拉取所有共享血量／限時／測試 Boss
 */
export async function syncNearbyRaids(curQ: number, curR: number, force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastSyncAt < 3500) return;
  lastSyncAt = now;

  // 1. 先更新現有列表狀態
  for (const r of State.raidBosses) {
    refreshRaidStatusLocal(r, now);
    if (r.status === 'defeated' || r.hp <= 0) {
      markRaidDefeatedLocal(r.id, r.defeatedAt || now);
    }
  }

  // 2. 合併區域決定性種子（同區所有玩家見到同一組座標與階級；已被消滅者永不再重現）
  const seeds = getRegionalRaidSeeds(curQ, curR, now);
  const byId = new Map<string, RaidBossState>();
  const prevStatusById = new Map<string, RaidBossState['status']>();
  for (const existing of State.raidBosses) {
    prevStatusById.set(existing.id, existing.status);
    if (existing.status === 'expired' && !(existing.myDamage > 0 && !existing.claimed)) continue;
    byId.set(existing.id, existing);
  }
  for (const s of seeds) {
    if (defeatedRaidMap.has(s.id)) continue;
    if (!byId.has(s.id)) {
      byId.set(s.id, {
        id: s.id,
        tier: s.tier,
        name: s.name,
        q: s.q,
        r: s.r,
        maxHp: s.maxHp,
        hp: s.maxHp,
        status: 'dormant',
        startedAt: null,
        expiresAt: null,
        defeatedAt: null,
        myDamage: 0,
        mySorties: 0,
        claimed: false,
        totalPlayers: 0
      });
    }
  }

  // 3. 若已連線 Supabase，同步伺服器共享狀態（包含其他手機建立嘅測試 Boss）＋玩家未領獎貢獻
  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  if (sb) {
    try {
      const ids = Array.from(byId.keys());
      const [idBossRes, spatialBossRes, user] = await Promise.all([
        ids.length ? sb.from('raid_bosses').select('*').in('id', ids) : Promise.resolve({ data: [], error: null }),
        sb.from('raid_bosses')
          .select('*')
          .gte('q', curQ - RAID_SPATIAL_QUERY_RADIUS)
          .lte('q', curQ + RAID_SPATIAL_QUERY_RADIUS)
          .gte('r', curR - RAID_SPATIAL_QUERY_RADIUS)
          .lte('r', curR + RAID_SPATIAL_QUERY_RADIUS)
          .in('status', ['active', 'defeated'])
          .limit(24),
        getUser()
      ]);

      if (idBossRes.error) {
        recordRaidRemoteError(idBossRes.error);
      } else if (spatialBossRes.error) {
        recordRaidRemoteError(spatialBossRes.error);
      } else {
        raidSyncStatus = user ? 'cloud' : 'local_not_signed_in';
        raidSyncError = '';
        ensureRaidRealtime();
        if (Array.isArray(idBossRes.data)) {
          for (const row of idBossRes.data as Array<Record<string, unknown>>) {
            mergeBossRowIntoMap(byId, row, now);
          }
        }
        if (Array.isArray(spatialBossRes.data)) {
          for (const row of spatialBossRes.data as Array<Record<string, unknown>>) {
            mergeBossRowIntoMap(byId, row, now);
          }
        }
      }

      if (user && raidSyncStatus === 'cloud') {
        const myContribRes = await sb
          .from('raid_contributions')
          .select('raid_id, damage, sorties, claimed, raid_bosses(*)')
          .eq('player_id', user.id)
          .order('updated_at', { ascending: false })
          .limit(12);

        if (myContribRes.error) {
          recordRaidRemoteError(myContribRes.error);
        } else if (Array.isArray(myContribRes.data)) {
          for (const row of myContribRes.data as Array<Record<string, unknown>>) {
            const rid = String(row.raid_id || '');
            if (!rid) continue;
            const bossRow = row.raid_bosses as Record<string, unknown> | null;
            if (bossRow) mergeBossRowIntoMap(byId, bossRow, now);
            const entry = byId.get(rid);
            if (entry) {
              entry.myDamage = Math.max(entry.myDamage, Number(row.damage || 0));
              entry.mySorties = Math.max(entry.mySorties, Number(row.sorties || 0));
              entry.claimed = entry.claimed || Boolean(row.claimed);
              refreshRaidStatusLocal(entry, now);
            }
          }
        }
      }
    } catch (e) {
      raidSyncStatus = 'error';
      raidSyncError = e instanceof Error ? e.message : String(e);
    }
  } else if (!getSupabaseClient()) {
    raidSyncStatus = 'local_not_signed_in';
  }

  // 若先前喺地圖見到嘅 Boss 剛剛被其他玩家打死，畀個提示並立即收走（無輸出者）
  for (const r of byId.values()) {
    const prev = prevStatusById.get(r.id);
    if (prev === 'active' && r.status === 'defeated' && r.myDamage <= 0 && isRaidVisibleOnMap({ ...r, status: 'active' })) {
      toast(`⚔ ${r.name} 已被其他艦隊擊破！`, 'loot');
    }
  }

  State.raidBosses = Array.from(byId.values()).filter(r => {
    refreshRaidStatusLocal(r, now);
    if (r.status === 'defeated' && r.myDamage > 0 && !r.claimed) return true;
    if (r.status === 'defeated') return false;
    if (r.status === 'expired') return false;
    return true;
  });
  saveRaidsLocal();
}

/**
 * 首次遭遇／點擊開啟 Boss 時向伺服器註冊（啟動共享 10 分鐘倒數）並取回最新狀態
 */
export async function activateOrFetchRaid(raid: RaidBossState): Promise<RaidBossState> {
  const now = Date.now();
  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  if (sb) {
    try {
      const user = await getUser();
      if (!user) {
        raidSyncStatus = 'local_not_signed_in';
      } else {
        const res = await sb.rpc('raid_spawn_or_get', {
          p_id: raid.id,
          p_tier: raid.tier,
          p_name: raid.name,
          p_q: raid.q,
          p_r: raid.r,
          p_max_hp: raid.maxHp
        });
        if (res.error) {
          recordRaidRemoteError(res.error);
        } else if (res.data && typeof res.data === 'object') {
          const row = res.data as Record<string, unknown>;
          raid.hp = Number(row.hp ?? raid.hp);
          raid.maxHp = Number(row.max_hp ?? raid.maxHp);
          raid.status = (row.status as RaidBossState['status']) || 'active';
          raid.startedAt = row.started_at ? new Date(String(row.started_at)).getTime() : now;
          raid.expiresAt = row.expires_at ? new Date(String(row.expires_at)).getTime() : (now + RAID_ACTIVE_DURATION_MS);
          raid.defeatedAt = row.defeated_at ? new Date(String(row.defeated_at)).getTime() : null;
          raid.serverUpdatedAt = row.updated_at ? new Date(String(row.updated_at)).getTime() : raid.serverUpdatedAt;
          raidSyncStatus = 'cloud';
          raidSyncError = '';
          ensureRaidRealtime();
          refreshRaidStatusLocal(raid, now);
          saveRaidsLocal();
          return raid;
        }
      }
    } catch (e) {
      raidSyncStatus = 'error';
      raidSyncError = e instanceof Error ? e.message : String(e);
    }
  }

  if (raid.status === 'dormant') {
    raid.status = 'active';
    raid.startedAt = now;
    raid.expiresAt = now + RAID_ACTIVE_DURATION_MS;
  }
  refreshRaidStatusLocal(raid, now);
  saveRaidsLocal();
  return raid;
}

export async function fetchRaidLeaderboard(raid: RaidBossState): Promise<RaidContributor[]> {
  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  if (sb) {
    try {
      const res = await sb
        .from('raid_contributions')
        .select('player_id, fleet_name, damage, sorties, claimed')
        .eq('raid_id', raid.id)
        .gt('damage', 0)
        .order('damage', { ascending: false })
        .limit(12);
      if (res.error) {
        recordRaidRemoteError(res.error);
      } else if (Array.isArray(res.data)) {
        const list: RaidContributor[] = res.data.map(r => ({
          playerId: String(r.player_id),
          fleetName: String(r.fleet_name || DEFAULT_FLEET_NAME),
          damage: Number(r.damage || 0),
          sorties: Number(r.sorties || 0),
          claimed: Boolean(r.claimed)
        }));
        raid.contributors = list;
        raid.totalPlayers = list.length;
        return list;
      }
    } catch (_) {}
  }

  if (raid.myDamage > 0) {
    const localList: RaidContributor[] = [{
      playerId: 'local',
      fleetName: State.fleetName || DEFAULT_FLEET_NAME,
      damage: raid.myDamage,
      sorties: Math.max(1, raid.mySorties),
      claimed: raid.claimed
    }];
    raid.contributors = localList;
    raid.totalPlayers = 1;
    return localList;
  }
  raid.contributors = [];
  raid.totalPlayers = 0;
  return [];
}

export interface RaidDamageSyncResult {
  hp: number;
  maxHp: number;
  status: RaidBossState['status'];
  expiresAt: number | null;
  actualDamage: number;
  externalAllyDamage: number;
  myDamage: number;
  totalPlayers: number;
  syncedCloud: boolean;
}

const RAID_ERROR_ZH: Record<string, string> = {
  raid_not_defeated: '伺服器尚未確認 Boss 擊破，已重新同步最新狀態',
  already_claimed: '已領取過此討伐獎勵',
  no_contribution: '未有參與輸出記錄',
  raid_not_found: '找不到此討伐目標資料',
  not_signed_in: '尚未登入帳號，無法同步雲端討伐'
};

/**
 * 戰鬥期間每 5 秒／結算時同步傷害至 Supabase 原子 RPC（FOR UPDATE 鎖行防覆蓋），並偵測其他玩家嘅協力傷害
 */
export async function syncRaidDamage(
  raidId: string,
  deltaDamage: number,
  incrementSortie = false
): Promise<RaidDamageSyncResult | null> {
  const raid = getRaidById(raidId);
  if (!raid) return null;
  const now = Date.now();
  const prevHp = raid.hp;
  const cleanDelta = Math.max(0, Math.round(deltaDamage));

  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  let signedInUser = false;
  if (sb) {
    try {
      const user = await getUser();
      if (!user) {
        raidSyncStatus = 'local_not_signed_in';
      } else {
        signedInUser = true;
        const callDeal = () => sb.rpc('raid_deal_damage', {
          p_raid_id: raid.id,
          p_damage: cleanDelta,
          p_fleet_name: State.fleetName || DEFAULT_FLEET_NAME,
          p_increment_sortie: incrementSortie
        });
        let res = await callDeal();
        // 若伺服器尚未註冊呢隻 Boss（例如網絡抖動錯過啟動），自動先補註冊再重試扣血
        if (!res.error && res.data && typeof res.data === 'object' && (res.data as Record<string, unknown>).error === 'raid_not_found') {
          await sb.rpc('raid_spawn_or_get', {
            p_id: raid.id,
            p_tier: raid.tier,
            p_name: raid.name,
            p_q: raid.q,
            p_r: raid.r,
            p_max_hp: raid.maxHp
          });
          res = await callDeal();
        }
        if (res.error) {
          recordRaidRemoteError(res.error);
        } else if (res.data && typeof res.data === 'object') {
          const d = res.data as Record<string, unknown>;
          if (d.ok) {
            raidSyncStatus = 'cloud';
            raidSyncError = '';
            const nextHp = Number(d.hp ?? raid.hp);
            const actual = Number(d.actual_damage ?? 0);
            const externalAllyDamage = Math.max(0, (prevHp - actual) - nextHp);
            raid.hp = nextHp;
            raid.maxHp = Number(d.max_hp ?? raid.maxHp);
            raid.status = (d.status as RaidBossState['status']) || raid.status;
            raid.expiresAt = d.expires_at ? new Date(String(d.expires_at)).getTime() : raid.expiresAt;
            raid.defeatedAt = d.defeated_at ? new Date(String(d.defeated_at)).getTime() : raid.defeatedAt;
            raid.myDamage = Number(d.my_damage ?? (raid.myDamage + actual));
            if (incrementSortie) raid.mySorties += 1;
            raid.totalPlayers = Math.max(1, Number(d.total_players ?? 1));
            refreshRaidStatusLocal(raid, now);
            if (raid.status === 'defeated' || raid.hp <= 0) {
              markRaidDefeatedLocal(raid.id, raid.defeatedAt || now);
            }
            saveRaidsLocal();
            return {
              hp: raid.hp,
              maxHp: raid.maxHp,
              status: raid.status,
              expiresAt: raid.expiresAt,
              actualDamage: actual,
              externalAllyDamage,
              myDamage: raid.myDamage,
              totalPlayers: raid.totalPlayers,
              syncedCloud: true
            };
          } else {
            raidSyncStatus = 'error';
            raidSyncError = String(d.error || 'RPC error');
          }
        }
      }
    } catch (e) {
      raidSyncStatus = 'error';
      raidSyncError = e instanceof Error ? e.message : String(e);
    }
  }

  // 若玩家已登入雲端模式但本次同步失敗，切勿偽造本地擊破以免領獎出現「Boss 未消滅」；保留待重試
  if (signedInUser && raidSyncStatus !== 'local_no_table') {
    return {
      hp: raid.hp,
      maxHp: raid.maxHp,
      status: raid.status,
      expiresAt: raid.expiresAt,
      actualDamage: 0,
      externalAllyDamage: 0,
      myDamage: raid.myDamage,
      totalPlayers: Math.max(1, raid.totalPlayers),
      syncedCloud: false
    };
  }

  // 純離線／未登入／尚未建立雲端資料表時才走本地扣血
  refreshRaidStatusLocal(raid, now);
  let actual = 0;
  if (raid.status === 'active' && raid.hp > 0) {
    actual = Math.min(raid.hp, cleanDelta);
    raid.hp = Math.max(0, raid.hp - actual);
    raid.myDamage += actual;
    if (incrementSortie) raid.mySorties += 1;
    raid.totalPlayers = Math.max(1, raid.totalPlayers);
    if (raid.hp <= 0) {
      raid.status = 'defeated';
      raid.defeatedAt = now;
      markRaidDefeatedLocal(raid.id, now);
    }
  } else if (incrementSortie) {
    raid.mySorties += 1;
  }
  saveRaidsLocal();
  return {
    hp: raid.hp,
    maxHp: raid.maxHp,
    status: raid.status,
    expiresAt: raid.expiresAt,
    actualDamage: actual,
    externalAllyDamage: 0,
    myDamage: raid.myDamage,
    totalPlayers: Math.max(1, raid.totalPlayers),
    syncedCloud: false
  };
}

export interface RaidRewardOutcome {
  ok: boolean;
  error?: string;
  tier: RaidTier;
  bossName: string;
  rank: number;
  damageShare: number;
  gotRankBonus: boolean;
  crystals: TechCrystal[];
  bonusPart?: { part: Part; inst?: PartInstance };
  metal: number;
  coins: number;
  exp: number;
}

/**
 * 領取 Raid Boss 擊破獎勵：參與保底晶石 + 前 3 名或佔比 ≥20% 額外晶石與高稀有零件
 */
export async function claimRaidReward(raid: RaidBossState): Promise<RaidRewardOutcome> {
  const spec = RAID_TIER_SPECS[raid.tier];
  const emptyFail = (error: string): RaidRewardOutcome => ({
    ok: false,
    error,
    tier: raid.tier,
    bossName: raid.name,
    rank: 0,
    damageShare: 0,
    gotRankBonus: false,
    crystals: [],
    metal: 0,
    coins: 0,
    exp: 0
  });
  if (raid.claimed) return emptyFail('已領取過此討伐獎勵');
  if (raid.myDamage <= 0) return emptyFail('未有參與輸出記錄');

  let rank = 1;
  let damageShare = 1;
  let verifiedCloudClaim = false;
  let signedInUser = false;
  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  if (sb) {
    try {
      const user = await getUser();
      if (!user) {
        raidSyncStatus = 'local_not_signed_in';
      } else {
        signedInUser = true;
        // 已登入時直接以伺服器 RPC 為準，避免本地快取 status 尚未同步而被「Boss 尚未擊破」誤擋
        const res = await sb.rpc('raid_claim_reward', { p_raid_id: raid.id });
        if (res.error) {
          recordRaidRemoteError(res.error);
        } else if (res.data && typeof res.data === 'object') {
          raidSyncStatus = 'cloud';
          raidSyncError = '';
          const d = res.data as Record<string, unknown>;
          if (!d.ok) {
            const errCode = String(d.error || '');
            if (errCode === 'already_claimed') {
              raid.claimed = true;
              markRaidDefeatedLocal(raid.id, raid.defeatedAt || Date.now());
              State.raidBosses = State.raidBosses.filter(r => r.id !== raid.id);
              saveRaidsLocal();
              Hooks.updateMapHUD();
            } else if (errCode === 'raid_not_defeated') {
              // 立即重新拉取伺服器權威血量與狀態，避免本地假擊破卡住
              const fresh = await activateOrFetchRaid(raid);
              if (fresh.status === 'active' && fresh.hp > 0) {
                unmarkRaidDefeatedLocal(raid.id);
              }
              Hooks.updateMapHUD();
            }
            const zhMsg = RAID_ERROR_ZH[errCode] || errCode || '領取失敗';
            return emptyFail(zhMsg);
          }
          raid.status = 'defeated';
          raid.hp = 0;
          rank = Math.max(1, Number(d.rank || 1));
          damageShare = Number(d.damage_share ?? 1);
          verifiedCloudClaim = true;
        }
      }
    } catch (e) {
      raidSyncStatus = 'error';
      raidSyncError = e instanceof Error ? e.message : String(e);
    }
  }

  // 若玩家已登入雲端但領獎 RPC 失敗（且非缺少資料表），切勿誤發本地假獎勵或提早移除 Boss
  if (signedInUser && !verifiedCloudClaim && raidSyncStatus !== 'local_no_table') {
    return emptyFail(`雲端領獎同步失敗，請稍後重試（${raidSyncError || '網絡異常'}）`);
  }

  // 純離線／未登入／尚未建表模式才檢查本地擊破狀態
  if (!verifiedCloudClaim) {
    if (raid.status !== 'defeated') {
      return emptyFail('Boss 尚未擊破');
    }
    if (raid.contributors && raid.contributors.length > 0) {
      const total = raid.contributors.reduce((s, c) => s + c.damage, 0) || raid.myDamage;
      damageShare = Math.min(1, raid.myDamage / Math.max(1, total));
      rank = raid.contributors.filter(c => c.damage > raid.myDamage).length + 1;
    }
  }

  const gotRankBonus = rank <= RAID_TOP_RANK_THRESHOLD || damageShare >= RAID_SHARE_BONUS_THRESHOLD;
  const totalCrystals = spec.baseCrystals + (gotRankBonus ? spec.bonusCrystals : 0);
  const crystals: TechCrystal[] = [];
  for (let i = 0; i < totalCrystals; i++) {
    const cry = rollRandomCrystal();
    addCrystal(cry.id, 1);
    crystals.push(cry);
  }

  let bonusPart: { part: Part; inst?: PartInstance } | undefined;
  if (gotRankBonus) {
    const pool = PART_CATALOG.filter(p => spec.bonusPartRarities.includes(p.rarity));
    if (pool.length > 0) {
      const part = pool[Math.floor(Math.random() * pool.length)];
      const [inst] = addPart(part.id, 1);
      bonusPart = { part, inst };
    }
  }

  const metal = spec.baseMetal + (gotRankBonus ? Math.round(spec.baseMetal * 0.35) : 0);
  const coins = spec.baseCoins + (gotRankBonus ? Math.round(spec.baseCoins * 0.35) : 0);
  const exp = spec.baseExp;
  State.metal += metal;
  State.coins += coins;
  addTechExp(exp);

  raid.claimed = true;
  markRaidDefeatedLocal(raid.id, raid.defeatedAt || Date.now());
  State.raidBosses = State.raidBosses.filter(r => r.id !== raid.id);
  saveRaidsLocal();
  updateTopHUD();
  Hooks.updateMapHUD();
  Hooks.scheduleAutoSave('raid_claim');

  return {
    ok: true,
    tier: raid.tier,
    bossName: raid.name,
    rank,
    damageShare,
    gotRankBonus,
    crystals,
    bonusPart,
    metal,
    coins,
    exp
  };
}

/**
 * 測試召喚：喺玩家身旁 1–2 格建立一隻佔地 4 格、限時 10 分鐘嘅測試 Raid Boss
 */
export async function summonTestRaidBoss(curQ: number, curR: number, forcedTier?: RaidTier): Promise<RaidBossState> {
  const candidates: Array<{ q: number; r: number }> = [
    { q: curQ + 1, r: curR - 1 },
    { q: curQ - 2, r: curR },
    { q: curQ + 1, r: curR + 1 },
    { q: curQ - 2, r: curR - 1 },
    { q: curQ, r: curR - 2 }
  ];
  let anchor = candidates[0];
  for (const cand of candidates) {
    const cells = getRaidFootprint(cand.q, cand.r);
    const conflictOutpost = cells.some(c => isHexOccupiedByOutpost(c.q, c.r));
    if (!conflictOutpost) {
      anchor = cand;
      break;
    }
  }

  // 自動撥開 Boss 4 格迷霧令測試召喚即刻可見
  for (const c of getRaidFootprint(anchor.q, anchor.r)) {
    State.exploredHexes.add(`${c.q},${c.r}`);
  }

  // 移除舊嘅未打完測試 Boss，避免地圖堆疊
  State.raidBosses = State.raidBosses.filter(r => !r.isTest || (r.status === 'defeated' && !r.claimed));

  const tier: RaidTier = forcedTier || (Math.random() < 0.25 ? 3 : (Math.random() < 0.6 ? 2 : 1));
  const spec = RAID_TIER_SPECS[tier];
  const now = Date.now();
  const boss: RaidBossState = {
    id: genUniqueId('raid_test'),
    tier,
    name: spec.name,
    q: anchor.q,
    r: anchor.r,
    maxHp: spec.maxHp,
    hp: spec.maxHp,
    status: 'active',
    startedAt: now,
    expiresAt: now + RAID_ACTIVE_DURATION_MS,
    defeatedAt: null,
    myDamage: 0,
    mySorties: 0,
    claimed: false,
    totalPlayers: 0,
    isTest: true
  };
  State.raidBosses.push(boss);
  await activateOrFetchRaid(boss);
  saveRaidsLocal();
  return boss;
}

/* =========================================================
 * 星圖／戰鬥共用 3 階 Raid Boss 高精度 HD-2D 去背精靈圖繪製
 * - 直接採用 3 張專屬 Boss 插圖製作之去背 WebP（100% 一致、立體細節拉滿）
 * - 疊加呼吸縮放、浮空搖擺與即時發光核心／砲口／巨口特效
 * ========================================================= */
const RAID_BOSS_SPRITE_URLS: Record<RaidTier, string> = {
  1: bossSpriteT1,
  2: bossSpriteT2,
  3: bossSpriteT3
};
const raidBossSpriteCache: Partial<Record<RaidTier, HTMLImageElement>> = {};

function getRaidBossSprite(tier: RaidTier): HTMLImageElement | null {
  let img = raidBossSpriteCache[tier];
  if (!img && typeof Image !== 'undefined') {
    img = new Image();
    img.src = RAID_BOSS_SPRITE_URLS[tier];
    raidBossSpriteCache[tier] = img;
  }
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}

// 預載 3 階 Boss 精靈圖避免首次開戰閃白
if (typeof Image !== 'undefined') {
  ([1, 2, 3] as RaidTier[]).forEach(tier => {
    const img = new Image();
    img.src = RAID_BOSS_SPRITE_URLS[tier];
    raidBossSpriteCache[tier] = img;
  });
}

function drawRaidBossSpriteFrame(
  c: CanvasRenderingContext2D,
  tier: RaidTier,
  drawW: number,
  t: number,
  defeated: boolean
): number {
  const pulse = 0.5 + 0.5 * Math.sin(t * 4.8);
  const flash = 0.5 + 0.5 * Math.sin(t * 10.5);
  const breathe = 1 + Math.sin(t * 2.2) * 0.022;
  const tilt = Math.sin(t * 1.45) * 0.024;
  const img = getRaidBossSprite(tier);
  const aspect = img ? (img.naturalHeight / Math.max(1, img.naturalWidth)) : 0.7;
  const drawH = drawW * aspect;

  c.save();
  c.rotate(tilt);
  c.scale(breathe, breathe);

  if (img) {
    if (defeated) {
      c.save();
      c.filter = 'saturate(0.45) brightness(0.78)';
      c.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      c.restore();
      // 擊破後疊加柔和翠綠光暈
      c.save();
      c.globalCompositeOperation = 'lighter';
      const dg = c.createRadialGradient(0, 0, drawW * 0.04, 0, 0, drawW * 0.36);
      dg.addColorStop(0, 'rgba(56,242,141,0.34)');
      dg.addColorStop(1, 'rgba(56,242,141,0)');
      c.fillStyle = dg;
      c.beginPath();
      c.arc(0, 0, drawW * 0.36, 0, Math.PI * 2);
      c.fill();
      c.restore();
    } else {
      c.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

      // 即時動態發光疊層（令靜態原畫真正「活起來」）
      c.save();
      c.globalCompositeOperation = 'lighter';
      if (tier === 1) {
        // 雙管前伸電漿砲口脈衝（左下角）
        const spots: Array<[number, number, number]> = [
          [-0.415, 0.255, 0.085 + pulse * 0.04],
          [-0.255, 0.38, 0.085 + pulse * 0.04],
          [0.19, -0.24, 0.095 + flash * 0.04]
        ];
        for (const [fx, fy, fr] of spots) {
          const sx = fx * drawW;
          const sy = fy * drawH;
          const rr = fr * drawW;
          const g = c.createRadialGradient(sx, sy, 0.5, sx, sy, rr);
          g.addColorStop(0, 'rgba(255,244,190,0.75)');
          g.addColorStop(0.45, 'rgba(255,140,35,0.42)');
          g.addColorStop(1, 'rgba(255,90,20,0)');
          c.fillStyle = g;
          c.beginPath();
          c.arc(sx, sy, rr, 0, Math.PI * 2);
          c.fill();
        }
      } else if (tier === 2) {
        // 中央紅金審判眼環旋轉光弧＋呼吸核心
        const cy = 0.03 * drawH;
        const g = c.createRadialGradient(0, cy, 0.5, 0, cy, drawW * (0.14 + pulse * 0.04));
        g.addColorStop(0, 'rgba(255,245,195,0.85)');
        g.addColorStop(0.42, 'rgba(255,92,122,0.45)');
        g.addColorStop(1, 'rgba(255,60,90,0)');
        c.fillStyle = g;
        c.beginPath();
        c.arc(0, cy, drawW * (0.14 + pulse * 0.04), 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = 'rgba(255,205,95,0.65)';
        c.lineWidth = Math.max(1.2, drawW * 0.012);
        c.beginPath();
        c.arc(0, cy, drawW * 0.115, t * 1.9, t * 1.9 + Math.PI * 1.15);
        c.stroke();
      } else {
        // 利維坦吞星巨口脈衝＋紫晶核心閃耀
        const mx = -0.17 * drawW;
        const my = 0.04 * drawH;
        const mr = drawW * (0.13 + pulse * 0.045);
        const mg = c.createRadialGradient(mx, my, 0.5, mx, my, mr);
        mg.addColorStop(0, 'rgba(255,240,210,0.75)');
        mg.addColorStop(0.42, 'rgba(255,59,105,0.46)');
        mg.addColorStop(1, 'rgba(199,125,255,0)');
        c.fillStyle = mg;
        c.beginPath();
        c.arc(mx, my, mr, 0, Math.PI * 2);
        c.fill();
        // 額心紫晶眼閃爍
        const ex = -0.155 * drawW;
        const ey = -0.18 * drawH;
        const eg = c.createRadialGradient(ex, ey, 0.5, ex, ey, drawW * (0.075 + flash * 0.025));
        eg.addColorStop(0, 'rgba(255,230,255,0.78)');
        eg.addColorStop(0.5, 'rgba(199,125,255,0.35)');
        eg.addColorStop(1, 'rgba(199,125,255,0)');
        c.fillStyle = eg;
        c.beginPath();
        c.arc(ex, ey, drawW * (0.075 + flash * 0.025), 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }
  } else {
    // 圖片解碼前的輕量佔位光暈
    const spec = RAID_TIER_SPECS[tier];
    const g = c.createRadialGradient(0, 0, 4, 0, 0, drawW * 0.36);
    g.addColorStop(0, '#fff');
    g.addColorStop(0.4, spec.color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(0, 0, drawW * 0.36, 0, Math.PI * 2);
    c.fill();
  }

  c.restore();
  return drawH;
}

export function drawRaidBossBattleEntity(
  c: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  scale: number,
  t: number,
  tier: RaidTier,
  hpRatio: number,
  label: string
): void {
  const spec = RAID_TIER_SPECS[tier];
  const pulse = 0.5 + 0.5 * Math.sin(t * 4.5);
  const hover = Math.sin(t * 2.2) * 4.2 * scale;
  const col = spec.color;
  const acc = spec.accent;
  const drawW = (tier === 3 ? 104 : tier === 2 ? 98 : 96) * scale;

  c.save();
  c.translate(sx, sy);

  // 1. 地面巨大暗影＋脈衝能量場
  c.save();
  c.scale(1, 0.44);
  const auraR = drawW * 0.58;
  const grad = c.createRadialGradient(0, 0, 4, 0, 0, auraR);
  grad.addColorStop(0, tier === 3 ? `rgba(199,125,255,${0.34 + pulse * 0.18})` : tier === 2 ? `rgba(255,92,122,${0.34 + pulse * 0.18})` : `rgba(255,190,59,${0.32 + pulse * 0.18})`);
  grad.addColorStop(0.65, 'rgba(18, 6, 30, 0.28)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = grad;
  c.beginPath();
  c.arc(0, 0, auraR, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = col;
  c.lineWidth = Math.max(1.4, 1.8 * scale);
  c.beginPath();
  c.arc(0, 0, drawW * (0.4 + pulse * 0.03), t * 1.0, t * 1.0 + Math.PI * 1.45);
  c.stroke();
  c.strokeStyle = acc;
  c.lineWidth = Math.max(1.0, 1.3 * scale);
  c.beginPath();
  c.arc(0, 0, drawW * 0.3, -t * 1.5, -t * 1.5 + Math.PI * 1.2);
  c.stroke();
  c.restore();

  // 2. HD-2D 去背 Boss 精靈圖本體
  const by = -drawW * 0.34 + hover;
  c.save();
  c.translate(0, by);
  const drawH = drawRaidBossSpriteFrame(c, tier, drawW, t, false);
  c.restore();

  // 3. 戰鬥中巨型血條與名稱標籤（依文字長度自動擴寬外框）
  c.font = 'bold 9.5px monospace';
  const labelW = c.measureText(label).width + 16;
  const barY = by - drawH * 0.52 - 8;
  const barW = Math.max(96, drawW * 0.65, labelW);
  const hpPct = Math.max(0, Math.min(1, hpRatio));
  c.fillStyle = 'rgba(4, 9, 24, 0.9)';
  c.strokeStyle = col;
  c.lineWidth = 1.25;
  c.fillRect(-barW / 2 - 3, barY - 18, barW + 6, 24);
  c.strokeRect(-barW / 2 - 3, barY - 18, barW + 6, 24);
  c.fillStyle = '#1b1026';
  c.fillRect(-barW / 2, barY - 2, barW, 5);
  c.fillStyle = col;
  c.fillRect(-barW / 2, barY - 2, barW * hpPct, 5);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = col;
  c.fillText(label, 0, barY - 10.5);

  c.restore();
}

export function drawRaidBoss3D(
  c: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  u: number,
  t: number,
  pitchDeg: number,
  _yawDeg: number,
  raid: RaidBossState,
  inRange: boolean
): void {
  const spec = RAID_TIER_SPECS[raid.tier];
  const tiltFactor = 0.55 + 0.45 * Math.sin(pitchDeg * Math.PI / 180);
  const pulse = 0.5 + 0.5 * Math.sin(t * 4.5);
  const hover = (18 + Math.sin(t * 2.2) * 3.8) * u;
  const col = spec.color;
  const acc = spec.accent;
  const defeated = raid.status === 'defeated';
  if (defeated) {
    c.save();
    c.translate(sx, sy);

    // 1. 勝利信標地面脈衝環（翡翠綠＋鎏金）
    c.save();
    c.scale(1, 0.52 + 0.16 * (1 - tiltFactor));
    const auraR = 54 * u;
    const grad = c.createRadialGradient(0, 0, 4 * u, 0, 0, auraR);
    grad.addColorStop(0, `rgba(255, 214, 102, ${0.42 + pulse * 0.18})`);
    grad.addColorStop(0.55, `rgba(56, 242, 141, ${0.24 + pulse * 0.1})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = grad;
    c.beginPath();
    c.arc(0, 0, auraR, 0, Math.PI * 2);
    c.fill();

    c.strokeStyle = '#ffbe3b';
    c.lineWidth = 2.0 * Math.max(0.75, u);
    c.beginPath();
    c.arc(0, 0, (32 + pulse * 4) * u, t * 1.1, t * 1.1 + Math.PI * 1.5);
    c.stroke();
    c.strokeStyle = '#38f28d';
    c.lineWidth = 1.4 * Math.max(0.75, u);
    c.beginPath();
    c.arc(0, 0, 22 * u, -t * 1.6, -t * 1.6 + Math.PI * 1.3);
    c.stroke();
    c.restore();

    // 2. 上升勝利光柱
    const crateY = -(20 + Math.sin(t * 2.8) * 3.5) * u;
    const beamG = c.createLinearGradient(0, crateY - 24 * u, 0, 4 * u);
    beamG.addColorStop(0, 'rgba(255, 226, 122, 0)');
    beamG.addColorStop(0.5, `rgba(56, 242, 141, ${0.26 + pulse * 0.14})`);
    beamG.addColorStop(1, 'rgba(255, 190, 59, 0.42)');
    c.fillStyle = beamG;
    c.fillRect(-13 * u, crateY - 24 * u, 26 * u, Math.max(12 * u, -(crateY - 24 * u) + 4 * u));

    // 3. 浮空「戰利品艙／能量殘骸寶箱」圖示（完全區別於存活 Boss）
    c.save();
    c.translate(0, crateY);
    const boxW = 36 * u;
    const boxH = 26 * u;
    const lidH = 9 * u;

    // 背面金光暈
    const glow = c.createRadialGradient(0, 0, 2 * u, 0, 0, 28 * u);
    glow.addColorStop(0, `rgba(255, 232, 140, ${0.55 + pulse * 0.25})`);
    glow.addColorStop(1, 'rgba(56, 242, 141, 0)');
    c.fillStyle = glow;
    c.beginPath();
    c.arc(0, 0, 28 * u, 0, Math.PI * 2);
    c.fill();

    // 箱體（深翡翠金屬＋金色邊框）
    c.fillStyle = '#0e2c26';
    c.strokeStyle = '#ffbe3b';
    c.lineWidth = Math.max(1.2, 2.0 * u);
    c.fillRect(-boxW / 2, -boxH / 2 + lidH * 0.4, boxW, boxH - lidH * 0.4);
    c.strokeRect(-boxW / 2, -boxH / 2 + lidH * 0.4, boxW, boxH - lidH * 0.4);

    // 微微打開嘅金頂蓋（射出翡翠核心光芒）
    c.fillStyle = '#38f28d';
    c.fillRect(-boxW / 2 + 2 * u, -boxH / 2 + 1.5 * u, boxW - 4 * u, 4.5 * u);
    c.fillStyle = '#183f35';
    c.strokeStyle = '#ffe27a';
    c.fillRect(-boxW / 2 - 2 * u, -boxH / 2 - lidH * 0.55, boxW + 4 * u, lidH);
    c.strokeRect(-boxW / 2 - 2 * u, -boxH / 2 - lidH * 0.55, boxW + 4 * u, lidH);

    // 中央發光金扣與星形晶石核心
    c.fillStyle = '#ffe27a';
    c.fillRect(-4 * u, -boxH / 2 + 1 * u, 8 * u, 9 * u);
    c.fillStyle = '#00e5ff';
    c.beginPath();
    c.arc(0, -boxH / 2 + 5.5 * u, 2.2 * u, 0, Math.PI * 2);
    c.fill();

    // 繞箱飄浮嘅碎裂能量光粒
    for (let i = 0; i < 4; i++) {
      const a = t * 2.2 + i * (Math.PI / 2);
      const px = Math.cos(a) * (24 * u);
      const py = Math.sin(a) * (10 * u) - 2 * u;
      c.fillStyle = i % 2 === 0 ? '#ffe27a' : '#38f28d';
      c.beginPath();
      c.arc(px, py, Math.max(1.3, 2.2 * u), 0, Math.PI * 2);
      c.fill();
    }
    c.restore();

    // 4. 頂部清晰「已擊破 · 領取獎勵」徽章
    const tag = `${spec.stars} 已擊破 · 領獎`;
    c.font = 'bold 10px monospace';
    const tw = c.measureText(tag).width;
    const bw = Math.max(82, tw + 14);
    const bh = 18;
    const tagY = crateY - 26 * u - 10;
    c.fillStyle = 'rgba(4, 24, 18, 0.94)';
    c.strokeStyle = '#ffbe3b';
    c.lineWidth = 1.4;
    c.fillRect(-bw / 2, tagY - bh / 2, bw, bh);
    c.strokeRect(-bw / 2, tagY - bh / 2, bw, bh);
    c.fillStyle = '#ffe27a';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(tag, 0, tagY + 0.5);

    c.restore();
    return;
  }

  const drawW = (raid.tier === 3 ? 118 : raid.tier === 2 ? 108 : 104) * u;

  c.save();
  c.translate(sx, sy);

  // 1. 地面 4 格能量陰影＋擴大脈衝警戒環
  c.save();
  c.scale(1, 0.52 + 0.16 * (1 - tiltFactor));
  const auraR = drawW * 0.52;
  const grad = c.createRadialGradient(0, 0, 6 * u, 0, 0, auraR);
  grad.addColorStop(0, defeated ? 'rgba(56,242,141,0.44)' : (raid.tier === 3 ? `rgba(199,125,255,${0.34 + pulse * 0.2})` : raid.tier === 2 ? `rgba(255,92,122,${0.34 + pulse * 0.2})` : `rgba(255,190,59,${0.34 + pulse * 0.2})`));
  grad.addColorStop(0.65, defeated ? 'rgba(0,229,255,0.16)' : 'rgba(140,35,210,0.16)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = grad;
  c.beginPath();
  c.arc(0, 0, auraR, 0, Math.PI * 2);
  c.fill();

  c.strokeStyle = defeated ? '#38f28d' : (inRange ? col : 'rgba(255, 80, 120, 0.7)');
  c.lineWidth = (inRange ? 2.4 : 1.7) * Math.max(0.75, u);
  c.beginPath();
  c.arc(0, 0, (36 + pulse * 3) * u, t * 1.4, t * 1.4 + Math.PI * 1.4);
  c.stroke();
  c.strokeStyle = acc;
  c.lineWidth = 1.4 * Math.max(0.75, u);
  c.beginPath();
  c.arc(0, 0, 26 * u, -t * 1.9, -t * 1.9 + Math.PI * 1.2);
  c.stroke();
  c.restore();

  // 下方反應爐垂光柱
  const by = -hover - drawW * 0.14;
  const beamG = c.createLinearGradient(0, by + drawW * 0.15, 0, 6 * u);
  beamG.addColorStop(
    0,
    defeated
      ? 'rgba(56,242,141,0.46)'
      : (raid.tier === 3 ? 'rgba(199,125,255,0.48)' : raid.tier === 2 ? 'rgba(255,92,122,0.48)' : 'rgba(255,190,59,0.48)')
  );
  beamG.addColorStop(1, 'rgba(255,60,120,0)');
  c.fillStyle = beamG;
  c.fillRect(-10 * u, by + drawW * 0.15, 20 * u, Math.max(8 * u, -(by + drawW * 0.15) + 4 * u));

  // 2. HD-2D 去背 Boss 精靈圖本體（浮於 4 格中央）
  c.save();
  c.translate(0, by);
  const drawH = drawRaidBossSpriteFrame(c, raid.tier, drawW, t, defeated);
  c.restore();

  // 3. 頂部血條＋星級＋10分鐘倒數標籤
  const labelY = by - drawH * 0.5 - 6;
  const hpPct = Math.max(0, Math.min(1, raid.hp / Math.max(1, raid.maxHp)));
  const barW = 84 * Math.max(0.88, Math.min(1.22, u));
  const barH = 5.5;

  c.fillStyle = 'rgba(4, 9, 24, 0.92)';
  c.strokeStyle = defeated ? '#38f28d' : col;
  c.lineWidth = 1.2;
  c.fillRect(-barW / 2 - 2, labelY - 20, barW + 4, 25);
  c.strokeRect(-barW / 2 - 2, labelY - 20, barW + 4, 25);

  c.fillStyle = '#1b1126';
  c.fillRect(-barW / 2, labelY - 2, barW, barH);
  c.fillStyle = defeated ? '#38f28d' : col;
  c.fillRect(-barW / 2, labelY - 2, barW * hpPct, barH);

  const leftMs = getRaidTimeLeftMs(raid);
  const timeTxt = defeated
    ? (raid.claimed ? '已領獎' : '🎁可領獎')
    : (raid.status === 'dormant' ? '10:00待戰' : formatDurationMs(leftMs).replace(' ', ''));
  c.font = 'bold 9.5px monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = defeated ? '#38f28d' : col;
  c.fillText(`${spec.stars} ${timeTxt}`, 0, labelY - 11.5);

  c.restore();
}

/* =========================================================
 * Raid Boss 討伐戰情室彈窗（查看血量、10分倒數、傷害排行、出擊／領獎）
 * ========================================================= */
export function closeRaidModal(): void {
  const modal = document.getElementById('raid-modal');
  if (modal) modal.style.display = 'none';
  activeRaidModalId = null;
  activeRaidModalPos = null;
  if (raidModalTickTimer) {
    clearInterval(raidModalTickTimer);
    raidModalTickTimer = null;
  }
  if (raidModalPollTimer) {
    clearInterval(raidModalPollTimer);
    raidModalPollTimer = null;
  }
}

export async function openRaidModal(raidId: string, curQ: number, curR: number): Promise<void> {
  const modal = document.getElementById('raid-modal');
  if (!modal) return;
  if (!raidModalBound) {
    raidModalBound = true;
    document.getElementById('raid-close-btn')?.addEventListener('click', () => {
      SFX.unlock();
      closeRaidModal();
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeRaidModal();
    });
  }

  const raid = getRaidById(raidId);
  if (!raid) return;
  activeRaidModalId = raidId;
  activeRaidModalPos = { q: curQ, r: curR };
  modal.style.display = 'flex';
  renderRaidModal(raid, curQ, curR, true);

  // 開啟戰情室時向伺服器同步／啟動 10 分鐘限時，並抓最新傷害排行榜
  await activateOrFetchRaid(raid);
  await fetchRaidLeaderboard(raid);
  if (activeRaidModalId === raidId) {
    renderRaidModal(raid, curQ, curR, false);
  }

  if (raidModalTickTimer) clearInterval(raidModalTickTimer);
  raidModalTickTimer = setInterval(() => {
    if (!activeRaidModalId) return;
    const latest = getRaidById(activeRaidModalId);
    if (!latest) {
      closeRaidModal();
      return;
    }
    const prevStatus = latest.status;
    refreshRaidStatusLocal(latest);
    const cdEl = document.getElementById('raid-modal-countdown');
    if (cdEl) {
      if (latest.status === 'defeated') cdEl.textContent = '✓ 已擊破';
      else if (latest.status === 'expired') cdEl.textContent = '已逾時撤離';
      else cdEl.textContent = formatDurationMs(getRaidTimeLeftMs(latest));
    }
    if (prevStatus !== latest.status) {
      renderRaidModal(latest, curQ, curR, false);
      Hooks.updateMapHUD();
    }
  }, 1000);

  if (raidModalPollTimer) clearInterval(raidModalPollTimer);
  let pollInFlight = false;
  raidModalPollTimer = setInterval(async () => {
    if (!activeRaidModalId || pollInFlight) return;
    const latest = getRaidById(activeRaidModalId);
    if (!latest) return;
    pollInFlight = true;
    try {
      const prevHp = latest.hp;
      const prevStatus = latest.status;
      const prevContribCnt = (latest.contributors || []).length;
      const prevSync = raidSyncStatus;
      await activateOrFetchRaid(latest);
      await fetchRaidLeaderboard(latest);
      const changed = latest.hp !== prevHp
        || latest.status !== prevStatus
        || (latest.contributors || []).length !== prevContribCnt
        || raidSyncStatus !== prevSync;
      if (changed && activeRaidModalId === latest.id) {
        renderRaidModal(latest, curQ, curR, false);
        if (latest.status !== prevStatus) {
          Hooks.updateMapHUD();
        }
      }
    } finally {
      pollInFlight = false;
    }
  }, 3000);
}

function renderRaidSyncBadge(): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));
  if (raidSyncStatus === 'cloud') {
    return `<div class="raid-sync-pill cloud">🟢 雲端同步（多人共享血量）</div>`;
  }
  if (raidSyncStatus === 'local_not_signed_in') {
    return `<div class="raid-sync-pill local">🟡 本機模式（未登入，無法跨手機共享）</div>`;
  }
  if (raidSyncStatus === 'local_no_table') {
    return `<div class="raid-sync-pill error">🔴 雲端未建表（請執行 raid_boss_schema.sql）</div>`;
  }
  if (raidSyncStatus === 'error') {
    const shortErr = raidSyncError ? esc(raidSyncError.slice(0, 60)) : '連線失敗';
    return `<div class="raid-sync-pill error">⚠ 同步失敗：${shortErr}</div>`;
  }
  return `<div class="raid-sync-pill pending">⚪ 檢查雲端連線中…</div>`;
}

function renderRaidModal(raid: RaidBossState, curQ: number, curR: number, loading: boolean): void {
  const titleEl = document.getElementById('raid-modal-title');
  const bodyEl = document.getElementById('raid-modal-body');
  if (!bodyEl) return;

  refreshRaidStatusLocal(raid);
  const spec = RAID_TIER_SPECS[raid.tier];
  const cardEl = document.querySelector('#raid-modal .acct-modal-card');
  if (cardEl) {
    cardEl.classList.remove('raid-tier-1', 'raid-tier-2', 'raid-tier-3');
    cardEl.classList.add(`raid-tier-${raid.tier}`);
  }
  const distHex = distanceToRaidHexes(curQ, curR, raid);
  const inRange = distHex <= RAID_INTERACT_HEX_RANGE;
  const hpPct = Math.max(0, Math.min(100, Math.round((raid.hp / Math.max(1, raid.maxHp)) * 100)));
  const leftMs = getRaidTimeLeftMs(raid);
  const isDefeated = raid.status === 'defeated';
  const isExpired = raid.status === 'expired';

  if (titleEl) {
    titleEl.textContent = `👹 合作討伐 · ${spec.stars} ${spec.label}`;
    titleEl.style.color = spec.color;
  }

  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const healthyUnits = allUnits.filter(u => (u.hpRatio === undefined ? 1 : u.hpRatio) > 0.005);
  const hasEnergy = State.energy >= RAID_ENTRY_ENERGY;
  const canFight = !isDefeated && !isExpired && inRange && hasEnergy && healthyUnits.length > 0;
  const canClaim = isDefeated && raid.myDamage > 0 && !raid.claimed;

  const list = raid.contributors || [];
  const totalBoardDmg = list.reduce((s, c) => s + c.damage, 0) || Math.max(1, raid.maxHp - raid.hp);
  const boardHtml = list.length > 0
    ? list.slice(0, 8).map((c, idx) => {
        const sharePct = Math.round((c.damage / Math.max(1, totalBoardDmg)) * 100);
        const topMark = idx < RAID_TOP_RANK_THRESHOLD || sharePct >= Math.round(RAID_SHARE_BONUS_THRESHOLD * 100);
        return `
          <div class="raid-rank-row ${idx === 0 ? 'top1' : ''}">
            <span><b>#${idx + 1}</b> ${c.fleetName}${topMark ? ' <span style="color:#ffbe3b;font-size:9px">★獎勵</span>' : ''}</span>
            <span style="color:#00e5ff">${c.damage.toLocaleString()} (${sharePct}%)</span>
          </div>`;
      }).join('')
    : `<div style="font-size:10px;color:var(--text-dim)">${loading ? '同步伺服器戰況中…' : '暫未有艦隊造成傷害，成為第一位先鋒開火！'}</div>`;

  const statusBadge = isDefeated
    ? `<span class="outpost-badge-ok">✓ 討伐成功</span>`
    : (isExpired
      ? `<span class="outpost-badge-far">⏳ 逾時撤離（失敗）</span>`
      : `<span class="outpost-badge-warn">⏱ <span id="raid-modal-countdown">${formatDurationMs(leftMs)}</span></span>`);

  const rarityLabels = spec.bonusPartRarities.map(r => RARITY_META[r].label).join('／');

  bodyEl.innerHTML = `
    <div class="outpost-summary-box" style="border-color:${spec.color}">
      <div class="outpost-summary-row">
        <b style="color:${spec.color};font-size:12px">${spec.stars} ${raid.name}</b>
        ${statusBadge}
      </div>
      ${renderRaidSyncBadge()}
      <div class="outpost-summary-row" style="font-size:10px;color:#9cb4d4">
        <span>4 格佔地 (${raid.q}, ${raid.r})</span>
        <span style="color:${inRange ? '#38f28d' : '#ff5c7a'}">距離 ${distHex} 格（約 ${formatHexDistance(distHex)}）</span>
      </div>
      <div style="margin-top:3px">
        <div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:2px">
          <span style="color:#ff8ca0">共享總血量</span>
          <b>${raid.hp.toLocaleString()} / ${raid.maxHp.toLocaleString()} (${hpPct}%)</b>
        </div>
        <div class="raid-hp-track">
          <div class="raid-hp-fill" style="width:${hpPct}%;background:linear-gradient(90deg, ${spec.accent}, ${spec.color})"></div>
        </div>
      </div>
      <div class="outpost-summary-row" style="font-size:9.5px;color:#9cb4d4;margin-top:2px">
        <span>我方累積輸出：<b style="color:#38f28d">${raid.myDamage.toLocaleString()}</b>（出擊 ${raid.mySorties} 次）</span>
        <span>參戰艦隊：<b>${Math.max(raid.totalPlayers, list.length)}</b></span>
      </div>
    </div>

    <div class="outpost-summary-box">
      <div style="font-size:10.5px;font-weight:800;color:var(--cyan);margin-bottom:3px">🎁 討伐勝利戰利品（須於 10 分鐘內擊破）</div>
      <div style="font-size:10px;color:#d6e9ff;line-height:1.5">
        • <b>參與保底</b>：💎 技術晶石 ×${spec.baseCrystals}、⬡ ${spec.baseMetal}、🪙 ${spec.baseCoins}、🔬 ${spec.baseExp} EXP<br>
        • <b style="color:#ffbe3b">前 3 名或佔比 ≥20% 額外獎</b>：再加 💎 ×${spec.bonusCrystals} ＋ 保底 <b>[${rarityLabels}]</b> 零件（有機會帶 1–2 凹槽）
      </div>
    </div>

    <div class="outpost-summary-box">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px">
        <span style="font-size:10.5px;font-weight:800;color:#b7d7ff">🏆 合作艦隊輸出排行</span>
        <button type="button" id="raid-refresh-btn" class="px-btn" style="padding:2px 6px;font-size:9px">🔄 同步</button>
      </div>
      <div class="raid-rank-list">${boardHtml}</div>
    </div>

    ${canClaim ? `
      <button type="button" id="raid-claim-btn" class="px-btn success" style="padding:8px;font-size:11.5px;font-weight:800">
        🎁 領取討伐戰利品（技術晶石＋零件）
      </button>` : ''}

    ${isDefeated && raid.claimed ? `
      <div class="ok-box" style="text-align:center">✓ 你已領取是次討伐獎勵！</div>` : ''}

    ${isExpired ? `
      <div class="warn-box" style="text-align:center">⏳ 10 分鐘限時已過，${raid.name} 已躍遷撤離（未獲勝）。</div>` : ''}

    ${!isDefeated && !isExpired ? `
      ${!inRange ? `<div class="warn-box">⚠ 需行近至 ${RAID_INTERACT_HEX_RANGE} 格（${formatHexDistance(RAID_INTERACT_HEX_RANGE)}）內方可開戰（只限現場附近）</div>` : ''}
      ${!hasEnergy ? `<div class="warn-box">⚠ 能量不足（目前 ${State.energy}⚡，每次出擊需消耗 ${RAID_ENTRY_ENERGY}⚡）</div>` : ''}
      ${healthyUnits.length === 0 ? `<div class="warn-box">⚠ 艦隊全數停擺，請先前往駐點或補給站修復後再入場！</div>` : ''}
      <button type="button" id="raid-fight-btn" class="px-btn danger" ${canFight ? '' : 'disabled'} style="padding:8px;font-size:11.5px;font-weight:800">
        ⚔ 立即出擊（限時 ${RAID_SORTIE_DURATION_SEC} 秒 · 消耗 ${RAID_ENTRY_ENERGY}⚡ · 無冷卻）
      </button>` : ''}
  `;

  bodyEl.querySelector<HTMLButtonElement>('#raid-refresh-btn')?.addEventListener('click', async () => {
    SFX.unlock();
    SFX.click();
    await activateOrFetchRaid(raid);
    await fetchRaidLeaderboard(raid);
    renderRaidModal(raid, curQ, curR, false);
  });

  bodyEl.querySelector<HTMLButtonElement>('#raid-fight-btn')?.addEventListener('click', () => {
    SFX.unlock();
    refreshRaidStatusLocal(raid);
    if (raid.status !== 'active') {
      SFX.err();
      renderRaidModal(raid, curQ, curR, false);
      return;
    }
    if (State.energy < RAID_ENTRY_ENERGY) {
      SFX.err();
      toast(`能量不足（需要 ${RAID_ENTRY_ENERGY}⚡）`, 'danger');
      return;
    }
    State.energy -= RAID_ENTRY_ENERGY;
    updateTopHUD();
    closeRaidModal();
    Hooks.startBattle({ mode: 'raid', useMaxPreset: false, raidId: raid.id, level: raid.tier + 2 });
  });

  bodyEl.querySelector<HTMLButtonElement>('#raid-claim-btn')?.addEventListener('click', async () => {
    SFX.unlock();
    const res = await claimRaidReward(raid);
    if (!res.ok) {
      SFX.err();
      toast(res.error || '領取失敗', 'danger');
      renderRaidModal(raid, curQ, curR, false);
      return;
    }
    SFX.build();
    const cryNames = res.crystals.map(c => c.name).join('、');
    const partTxt = res.bonusPart
      ? ` ＋ [${RARITY_META[res.bonusPart.part.rarity].label}]${res.bonusPart.part.name}${formatSocketText(res.bonusPart.inst)}`
      : '';
    toast(`🎉 領取成功（第 #${res.rank} 名）：💎 ${cryNames}${partTxt}`, 'loot');
    if (res.bonusPart?.part.rarity === 'epic' && res.bonusPart.inst && res.bonusPart.inst.sockets >= 2) {
      Hooks.showCelebrateModal({
        kicker: 'LEGENDARY DROP!',
        title: '稀有雙凹槽傳說零件！',
        subtitle: `${res.bonusPart.part.name}（◇◇）`,
        detailHtml: `<div style="color:${RARITY_META.epic.color};font-weight:800">[傳說] ${res.bonusPart.part.name} ${formatSocketText(res.bonusPart.inst)}</div><div style="color:#9cb4d4;font-size:10px">極稀有 10% 雙凹槽！可鑲嵌 2 顆技術晶石發揮雙倍強化。</div>`,
        btnLabel: '太正！收下戰利品'
      });
    }
    renderRaidModal(raid, curQ, curR, false);
  });
}

export function formatRaidRewardHtml(res: RaidRewardOutcome): string {
  const sharePct = Math.round(res.damageShare * 100);
  const cryCounts: Record<string, number> = {};
  for (const c of res.crystals) cryCounts[c.id] = (cryCounts[c.id] || 0) + 1;
  const cryRows = Object.entries(cryCounts).map(([cid, qty]) => {
    const cry = CRYSTAL_BY_ID[cid];
    return `<div style="color:${cry?.color || '#00e5ff'};display:flex;align-items:center;gap:5px">${renderCrystalIconHtml(cid, 16)}<span>技術晶石：${cry?.name || cid} ×${qty}</span></div>`;
  }).join('');

  return `
    <div style="color:#ffbe3b;font-weight:700">🏆 討伐排名 #${res.rank}（輸出佔比 ${sharePct}%${res.gotRankBonus ? ' · ★ 額外獎勵觸發！' : ''}）</div>
    ${cryRows}
    ${res.bonusPart ? `<div style="color:${RARITY_META[res.bonusPart.part.rarity].color}">📦 額外部件：[${RARITY_META[res.bonusPart.part.rarity].label}] ${res.bonusPart.part.name} ${formatSocketText(res.bonusPart.inst)}</div>` : ''}
    <div style="color:#9ad1ff">⬡ 金屬物資 +${res.metal} · 🪙 金幣 +${res.coins}</div>
    <div style="color:#00e5ff">🔬 科技經驗 +${res.exp} EXP</div>
  `;
}
