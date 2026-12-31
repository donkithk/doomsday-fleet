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
  getRegionalRaidSeeds
} from '../data/raids';
import type { Part, PartInstance, RaidBossState, RaidContributor, RaidTier, TechCrystal } from '../types';
import { getSupabaseClient, getUser } from './cloud';
import { axialDistance, formatDurationMs, getOutpostFootprint, isHexOccupiedByOutpost } from './outpost';
import { SFX } from './sfx';
import { shadeHex } from './sprites';
import {
  DEFAULT_FLEET_NAME,
  HEX_METERS,
  Hooks,
  State,
  addCrystal,
  addPart,
  addTechExp,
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

function mergeBossRowIntoMap(byId: Map<string, RaidBossState>, row: Record<string, unknown>, now: number): RaidBossState | null {
  const id = String(row.id || '');
  if (!id) return null;
  const expiresAt = row.expires_at ? new Date(String(row.expires_at)).getTime() : null;
  const startedAt = row.started_at ? new Date(String(row.started_at)).getTime() : null;
  const defeatedAt = row.defeated_at ? new Date(String(row.defeated_at)).getTime() : null;
  const tier = (Math.max(1, Math.min(3, Number(row.tier || 1)))) as RaidTier;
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
      status: (row.status as RaidBossState['status']) || 'active',
      startedAt,
      expiresAt,
      defeatedAt,
      myDamage: 0,
      mySorties: 0,
      claimed: false,
      totalPlayers: 0,
      isTest: id.startsWith('raid_test')
    };
    byId.set(id, target);
  } else {
    // 伺服器權威狀態直接覆蓋本地快取（避免兩部手機各自保留舊血量）
    target.hp = Number(row.hp ?? target.hp);
    target.maxHp = Number(row.max_hp ?? target.maxHp);
    target.status = (row.status as RaidBossState['status']) || target.status;
    target.startedAt = startedAt ?? target.startedAt;
    target.expiresAt = expiresAt ?? target.expiresAt;
    target.defeatedAt = defeatedAt ?? target.defeatedAt;
    if (typeof row.q === 'number') target.q = row.q;
    if (typeof row.r === 'number') target.r = row.r;
  }
  refreshRaidStatusLocal(target, now);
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
          const updated = mergeBossRowIntoMap(byId, row, Date.now());
          if (!updated) return;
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
  // 已擊破嘅 Boss：只對有參與輸出且未領獎嘅玩家保留顯示，其他人即時隱藏
  if (raid.status === 'defeated' && (raid.claimed || raid.myDamage <= 0)) return false;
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
      if (r.status === 'dormant') return true;
      if (r.status === 'defeated' && r.defeatedAt && now - r.defeatedAt < 30 * 60 * 1000) return true;
      return false;
    });
    window.localStorage.setItem(RAID_LOCAL_KEY, JSON.stringify(kept));
  } catch (_) {}
}

export function loadRaidsLocal(): void {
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
        return r;
      })
      .filter(r => r.status !== 'expired' || (r.myDamage > 0 && !r.claimed));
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
  for (const r of State.raidBosses) refreshRaidStatusLocal(r, now);

  // 2. 合併區域決定性種子（同區所有玩家見到同一組座標與階級）
  const seeds = getRegionalRaidSeeds(curQ, curR, now);
  const byId = new Map<string, RaidBossState>();
  const prevStatusById = new Map<string, RaidBossState['status']>();
  for (const existing of State.raidBosses) {
    prevStatusById.set(existing.id, existing.status);
    if (existing.isTest && existing.status === 'expired') continue;
    byId.set(existing.id, existing);
  }
  for (const s of seeds) {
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
}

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
  if (sb) {
    try {
      const user = await getUser();
      if (!user) {
        raidSyncStatus = 'local_not_signed_in';
      } else {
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
            saveRaidsLocal();
            return {
              hp: raid.hp,
              maxHp: raid.maxHp,
              status: raid.status,
              expiresAt: raid.expiresAt,
              actualDamage: actual,
              externalAllyDamage,
              myDamage: raid.myDamage,
              totalPlayers: raid.totalPlayers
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
    totalPlayers: Math.max(1, raid.totalPlayers)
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
  if (raid.status !== 'defeated') {
    return { ok: false, error: 'Boss 尚未擊破', tier: raid.tier, bossName: raid.name, rank: 0, damageShare: 0, gotRankBonus: false, crystals: [], metal: 0, coins: 0, exp: 0 };
  }
  if (raid.claimed) {
    return { ok: false, error: '已領取過此討伐獎勵', tier: raid.tier, bossName: raid.name, rank: 0, damageShare: 0, gotRankBonus: false, crystals: [], metal: 0, coins: 0, exp: 0 };
  }
  if (raid.myDamage <= 0) {
    return { ok: false, error: '未有參與輸出記錄', tier: raid.tier, bossName: raid.name, rank: 0, damageShare: 0, gotRankBonus: false, crystals: [], metal: 0, coins: 0, exp: 0 };
  }

  let rank = 1;
  let damageShare = 1;
  const sb = canAttemptRemote() ? getSupabaseClient() : null;
  if (sb) {
    try {
      const user = await getUser();
      if (!user) {
        raidSyncStatus = 'local_not_signed_in';
      } else {
        const res = await sb.rpc('raid_claim_reward', { p_raid_id: raid.id });
        if (res.error) {
          recordRaidRemoteError(res.error);
        } else if (res.data && typeof res.data === 'object') {
          raidSyncStatus = 'cloud';
          raidSyncError = '';
          const d = res.data as Record<string, unknown>;
          if (!d.ok) {
            if (d.error === 'already_claimed') raid.claimed = true;
            saveRaidsLocal();
            return { ok: false, error: String(d.error === 'already_claimed' ? '已領取過此討伐獎勵' : d.error), tier: raid.tier, bossName: raid.name, rank: 0, damageShare: 0, gotRankBonus: false, crystals: [], metal: 0, coins: 0, exp: 0 };
          }
          rank = Math.max(1, Number(d.rank || 1));
          damageShare = Number(d.damage_share ?? 1);
        }
      }
    } catch (e) {
      raidSyncStatus = 'error';
      raidSyncError = e instanceof Error ? e.message : String(e);
    }
  } else if (raid.contributors && raid.contributors.length > 0) {
    const total = raid.contributors.reduce((s, c) => s + c.damage, 0) || raid.myDamage;
    damageShare = Math.min(1, raid.myDamage / Math.max(1, total));
    rank = raid.contributors.filter(c => c.damage > raid.myDamage).length + 1;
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
 * 星圖 3D 巨型 Raid Boss 繪製（佔地 4 格中央浮空）
 * ========================================================= */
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
  const hover = (10 + Math.sin(t * 2.4) * 3.5) * u;
  const col = spec.color;
  const acc = spec.accent;
  const defeated = raid.status === 'defeated';

  c.save();
  c.translate(sx, sy);

  // 1. 地面 4 格能量陰影＋脈衝警戒環
  c.save();
  c.scale(1, 0.54 + 0.16 * (1 - tiltFactor));
  const auraR = 38 * u;
  const grad = c.createRadialGradient(0, 0, 4 * u, 0, 0, auraR);
  grad.addColorStop(0, defeated ? 'rgba(56,242,141,0.42)' : `rgba(255,40,95,${0.32 + pulse * 0.22})`);
  grad.addColorStop(0.65, defeated ? 'rgba(0,229,255,0.16)' : 'rgba(180,40,255,0.16)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = grad;
  c.beginPath();
  c.arc(0, 0, auraR, 0, Math.PI * 2);
  c.fill();

  // 雙重逆轉掃描環
  c.strokeStyle = defeated ? '#38f28d' : (inRange ? col : 'rgba(255, 80, 120, 0.65)');
  c.lineWidth = (inRange ? 2.2 : 1.5) * Math.max(0.7, u);
  c.beginPath();
  c.arc(0, 0, (24 + pulse * 2.5) * u, t * 1.4, t * 1.4 + Math.PI * 1.4);
  c.stroke();
  c.strokeStyle = acc;
  c.lineWidth = 1.2 * Math.max(0.7, u);
  c.beginPath();
  c.arc(0, 0, 17 * u, -t * 1.9, -t * 1.9 + Math.PI * 1.2);
  c.stroke();
  c.restore();

  // 2. 巨型 3D 異星母艦／巨獸艦體（浮空）
  const by = -hover;
  const sc = (raid.tier === 3 ? 1.22 : (raid.tier === 2 ? 1.08 : 0.96)) * u;

  // 下方反應爐垂光柱
  const beamG = c.createLinearGradient(0, by + 6 * sc, 0, 4 * u);
  beamG.addColorStop(0, defeated ? 'rgba(56,242,141,0.55)' : 'rgba(255,60,120,0.65)');
  beamG.addColorStop(1, 'rgba(255,60,120,0)');
  c.fillStyle = beamG;
  c.fillRect(-5 * sc, by + 4 * sc, 10 * sc, hover);

  // 底部裝甲厚度（立體感）
  c.fillStyle = shadeHex('#26123a', -25);
  c.beginPath();
  c.moveTo(0, by - 14 * sc);
  c.lineTo(28 * sc, by - 2 * sc);
  c.lineTo(20 * sc, by + 13 * sc);
  c.lineTo(0, by + 18 * sc);
  c.lineTo(-20 * sc, by + 13 * sc);
  c.lineTo(-28 * sc, by - 2 * sc);
  c.closePath();
  c.fill();

  // 雙翼巨型裝甲翼板
  c.fillStyle = defeated ? '#265c52' : '#3a174f';
  c.strokeStyle = defeated ? '#38f28d' : col;
  c.lineWidth = Math.max(1.1, 1.4 * u);
  c.beginPath();
  c.moveTo(0, by - 20 * sc);
  c.lineTo(31 * sc, by - 7 * sc);
  c.lineTo(24 * sc, by + 7 * sc);
  c.lineTo(10 * sc, by + 4 * sc);
  c.lineTo(0, by + 12 * sc);
  c.lineTo(-10 * sc, by + 4 * sc);
  c.lineTo(-24 * sc, by + 7 * sc);
  c.lineTo(-31 * sc, by - 7 * sc);
  c.closePath();
  c.fill();
  c.stroke();

  // 上層裝甲甲板高光
  c.fillStyle = defeated ? '#38f28d' : shadeHex(col, -28);
  c.beginPath();
  c.moveTo(0, by - 17 * sc);
  c.lineTo(14 * sc, by - 5 * sc);
  c.lineTo(9 * sc, by + 5 * sc);
  c.lineTo(-9 * sc, by + 5 * sc);
  c.lineTo(-14 * sc, by - 5 * sc);
  c.closePath();
  c.fill();

  // 中央暗物質核心球體（隨脈衝發光）
  const coreR = (5.5 + pulse * 1.4) * sc;
  const cg = c.createRadialGradient(0, by - 3 * sc, 1, 0, by - 3 * sc, coreR * 1.9);
  cg.addColorStop(0, '#ffffff');
  cg.addColorStop(0.4, defeated ? '#38f28d' : col);
  cg.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = cg;
  c.beginPath();
  c.arc(0, by - 3 * sc, coreR * 1.9, 0, Math.PI * 2);
  c.fill();

  // 兩側浮游炮塔
  for (const dir of [-1, 1]) {
    const px = dir * (22 + Math.sin(t * 3 + dir) * 2) * sc;
    const py = by - 11 * sc + Math.cos(t * 3 + dir) * 2 * sc;
    c.fillStyle = acc;
    c.fillRect(px - 2.5 * sc, py - 2.5 * sc, 5 * sc, 5 * sc);
  }

  // 3. 頂部血條＋星級＋10分鐘倒數標籤
  const labelY = by - 28 * sc;
  const hpPct = Math.max(0, Math.min(1, raid.hp / Math.max(1, raid.maxHp)));
  const barW = 64 * Math.max(0.85, Math.min(1.2, u));
  const barH = 5;

  c.fillStyle = 'rgba(4, 9, 24, 0.9)';
  c.strokeStyle = defeated ? '#38f28d' : col;
  c.lineWidth = 1.1;
  c.fillRect(-barW / 2 - 2, labelY - 19, barW + 4, 24);
  c.strokeRect(-barW / 2 - 2, labelY - 19, barW + 4, 24);

  // 血條底與填充
  c.fillStyle = '#1b1126';
  c.fillRect(-barW / 2, labelY - 2, barW, barH);
  c.fillStyle = defeated ? '#38f28d' : col;
  c.fillRect(-barW / 2, labelY - 2, barW * hpPct, barH);

  // 標題與倒數
  const leftMs = getRaidTimeLeftMs(raid);
  const timeTxt = defeated
    ? (raid.claimed ? '已領獎' : '🎁可領獎')
    : (raid.status === 'dormant' ? '10:00待戰' : formatDurationMs(leftMs).replace(' ', ''));
  c.font = 'bold 9px monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = defeated ? '#38f28d' : col;
  c.fillText(`${spec.stars} ${timeTxt}`, 0, labelY - 11);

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
        <span style="color:${inRange ? '#38f28d' : '#ff5c7a'}">距離 ${distHex} 格（約 ${distHex * HEX_METERS}m）</span>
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
      ${!inRange ? `<div class="warn-box">⚠ 需行近至 ${RAID_INTERACT_HEX_RANGE} 格（${RAID_INTERACT_HEX_RANGE * HEX_METERS}m）內方可開戰（只限現場附近）</div>` : ''}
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
