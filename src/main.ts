import './styles.css';
import {
  loadClaimedAchievementsLocal,
  openAchievementModal,
  updateAchievementBadge
} from './systems/achievements';
import { FleetCloud, initCloudUI } from './systems/cloud';
import {
  CREW_POOL_MAX,
  RECRUIT_INTERVAL_SEC,
  addCrewCandidate,
  autoAssignIdleCrew,
  generateCrewCandidate,
  renderCrewPortraits
} from './systems/crew';
import { getLevelUpTasks } from './data/techTree';
import { hydrateStaticIcons } from './systems/icons';
import { SFX } from './systems/sfx';
import {
  DEFAULT_FLEET_NAME,
  Hooks,
  State,
  createUnit,
  fmtSec,
  getFleetLimit,
  getTechLv,
  initGameData,
  setFleetName
} from './systems/state';
import { toast, updateTopHUD } from './systems/ui';
import type { ActiveTab, HangarTab } from './types';
import {
  Battle,
  initBattleView,
  resizeBattleCanvas,
  startBattle
} from './views/battle';
import {
  initDraftForClass,
  renderHangar,
  updateQueueDom
} from './views/hangar';
import {
  initMapView,
  initMapWorld,
  resizeMapCanvas,
  startMapLoop,
  updateMapHUD
} from './views/map';
import { renderSettingsView } from './views/settings';

/* =========================================================
 * 9. 分頁切換與初始化
 * ========================================================= */
function switchTab(tab: ActiveTab): void {
  SFX.unlock();
  if (tab === 'battle') {
    startBattle({ mode: 'sim', useMaxPreset: true });
    return;
  }
  State.activeTab = tab;
  document.querySelectorAll<HTMLElement>('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('explore-view')?.classList.toggle('active', tab === 'explore');
  document.getElementById('hangar-view')?.classList.toggle('active', tab === 'hangar');
  document.getElementById('settings-view')?.classList.toggle('active', tab === 'settings');
  if (tab === 'explore') resizeMapCanvas();
  if (tab === 'hangar') renderHangar();
  if (tab === 'settings') renderSettingsView();
}

function showLevelUpModal(info: { fromLv: number; toLv: number; gainedPoints: number }): void {
  const modal = document.getElementById('levelup-modal');
  if (!modal) return;
  const fromEl = document.getElementById('levelup-from');
  const toEl = document.getElementById('levelup-to');
  const ptsEl = document.getElementById('levelup-points');
  const totalEl = document.getElementById('levelup-total-points');
  const nextEl = document.getElementById('levelup-next-tasks');

  if (fromEl) fromEl.textContent = `Lv.${info.fromLv}`;
  if (toEl) toEl.textContent = `Lv.${info.toLv}`;
  if (ptsEl) ptsEl.textContent = `★ +${info.gainedPoints} 科技點`;
  if (totalEl) totalEl.textContent = `目前可用科技點：${State.techPoints}`;
  if (nextEl) {
    const tasks = getLevelUpTasks(info.toLv);
    const taskLines = tasks.map(t => {
      const cur = Math.min(t.target, State.missionStats[t.stat] || 0);
      const done = cur >= t.target;
      return `<div style="display:flex;justify-content:space-between;color:${done ? '#38f28d' : '#d8ecff'}"><span>${done ? '✓' : '○'} ${t.name}</span><b>${cur} / ${t.target}</b></div>`;
    }).join('');
    nextEl.innerHTML = `<div style="color:var(--cyan);font-weight:800;margin-bottom:2px">下一級目標（Lv.${info.toLv} → Lv.${info.toLv + 1}）</div>${taskLines}`;
  }

  // 重置動畫令連續觸發時亦有彈出光效
  const card = modal.querySelector<HTMLElement>('.levelup-card');
  if (card) {
    card.style.animation = 'none';
    void card.offsetWidth;
    card.style.animation = '';
  }

  modal.style.display = 'flex';
  SFX.unlock();
  SFX.build();
  setTimeout(() => SFX.shield(), 140);
}

function showCelebrateModal(info: { kicker: string; title: string; subtitle: string; detailHtml: string; btnLabel?: string }): void {
  const modal = document.getElementById('celebrate-modal');
  if (!modal) return;
  const kEl = document.getElementById('celebrate-kicker');
  const tEl = document.getElementById('celebrate-title');
  const sEl = document.getElementById('celebrate-sub');
  const dEl = document.getElementById('celebrate-detail');
  const bEl = document.getElementById('celebrate-close-btn');
  if (kEl) kEl.textContent = info.kicker;
  if (tEl) tEl.textContent = info.title;
  if (sEl) sEl.textContent = info.subtitle;
  if (dEl) dEl.innerHTML = info.detailHtml;
  if (bEl) bEl.textContent = info.btnLabel || '✓ 確認';

  const card = document.getElementById('celebrate-card');
  if (card) {
    card.classList.remove('play-once');
    void card.offsetWidth;
    card.classList.add('play-once');
  }
  modal.style.display = 'flex';
  SFX.unlock();
  SFX.build();
  setTimeout(() => SFX.shield(), 140);
}

function showExploreEvent(info: { kind: 'ruin' | 'station'; title: string; subtitle: string; detailHtml: string }): void {
  const modal = document.getElementById('explore-event-modal');
  const card = document.getElementById('explore-event-card');
  const tag = document.getElementById('explore-event-tag');
  const title = document.getElementById('explore-event-title');
  const sub = document.getElementById('explore-event-sub');
  const detail = document.getElementById('explore-event-detail');
  if (!modal || !card) return;
  card.classList.remove('is-ruin', 'is-station');
  void card.offsetWidth;
  card.classList.add(info.kind === 'ruin' ? 'is-ruin' : 'is-station');
  if (tag) tag.textContent = info.kind === 'ruin' ? '探索廢墟' : '補給站';
  if (title) title.textContent = info.title;
  if (sub) sub.textContent = info.subtitle;
  if (detail) detail.innerHTML = info.detailHtml;
  modal.style.display = 'flex';
}

// 註冊跨模組回呼（避免循環依賴）
Hooks.toast = toast;
Hooks.updateTopHUD = updateTopHUD;
Hooks.updateQueueDom = updateQueueDom;
Hooks.renderHangar = renderHangar;
Hooks.updateMapHUD = updateMapHUD;
Hooks.switchTab = switchTab;
Hooks.startBattle = startBattle;
Hooks.isBattleActive = () => Battle.active;
Hooks.resizeBattleCanvas = resizeBattleCanvas;
const FAST_SAVE_REASONS = new Set([
  'build',
  'build_batch',
  'build_inject',
  'build_complete',
  'build_finish',
  'crystal_socket',
  'crystal_unsocket',
  'achievement_claim'
]);
Hooks.scheduleAutoSave = (reason?: string) => {
  const delayMs = reason && FAST_SAVE_REASONS.has(reason) ? 150 : 2000;
  FleetCloud.scheduleSave(State, delayMs);
};
Hooks.showLevelUpModal = showLevelUpModal;
Hooks.showCelebrateModal = showCelebrateModal;
Hooks.showExploreEvent = showExploreEvent;

function bindAppShellEvents(): void {
  document.querySelectorAll<HTMLElement>('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as ActiveTab | undefined;
      if (tab) switchTab(tab);
    });
  });

  document.querySelectorAll<HTMLElement>('.subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      State.hangarTab = (btn.dataset.htab || 'build') as HangarTab;
      State.refitUnitId = null;
      renderHangar();
    });
  });

  // Header：點擊科技等級／經驗條直接跳轉科技樹
  document.getElementById('hud-tech-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    State.hangarTab = 'tech';
    State.refitUnitId = null;
    switchTab('hangar');
  });

  // Header：點擊艦隊名稱開啟改名彈窗
  const nameModal = document.getElementById('fleet-name-modal');
  const nameInput = document.getElementById('fleet-name-input') as HTMLInputElement | null;
  const closeNameModal = () => {
    if (nameModal) nameModal.style.display = 'none';
  };
  const submitFleetName = () => {
    if (!nameInput) return;
    const raw = nameInput.value.trim();
    if (!raw) {
      SFX.err();
      toast('請輸入艦隊名稱', 'danger');
      return;
    }
    const nextName = setFleetName(raw);
    SFX.build();
    toast(`✓ 艦隊名稱已更新為「${nextName}」`, 'success');
    closeNameModal();
  };
  document.getElementById('fleet-name-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    if (!nameModal || !nameInput) return;
    nameInput.value = State.fleetName || DEFAULT_FLEET_NAME;
    nameModal.style.display = 'flex';
    setTimeout(() => {
      nameInput.focus();
      nameInput.select();
    }, 30);
  });
  document.getElementById('fleet-name-save')?.addEventListener('click', submitFleetName);
  document.getElementById('fleet-name-cancel')?.addEventListener('click', closeNameModal);
  document.getElementById('fleet-name-close')?.addEventListener('click', closeNameModal);
  nameModal?.addEventListener('click', (e) => {
    if (e.target === nameModal) closeNameModal();
  });
  nameInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitFleetName();
    } else if (e.key === 'Escape') {
      closeNameModal();
    }
  });

  document.getElementById('ach-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    openAchievementModal();
  });

  document.getElementById('mute-btn')?.addEventListener('click', (e) => {
    SFX.unlock();
    SFX.muted = !SFX.muted;
    const btn = e.currentTarget as HTMLElement | null;
    if (btn) btn.classList.toggle('is-muted', SFX.muted);
  });

  // 科技升級慶祝彈窗按鈕
  const levelupModal = document.getElementById('levelup-modal');
  const closeLevelup = () => {
    if (levelupModal) levelupModal.style.display = 'none';
  };
  document.getElementById('levelup-close-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    closeLevelup();
  });
  document.getElementById('levelup-go-tech')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    closeLevelup();
    State.hangarTab = 'tech';
    State.refitUnitId = null;
    switchTab('hangar');
  });
  levelupModal?.addEventListener('click', (e) => {
    if (e.target === levelupModal) closeLevelup();
  });

  // 探索事件插圖彈窗
  const eventModal = document.getElementById('explore-event-modal');
  const closeEventModal = () => {
    if (eventModal) eventModal.style.display = 'none';
  };
  document.getElementById('explore-event-close')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    closeEventModal();
  });
  eventModal?.addEventListener('click', (e) => {
    if (e.target === eventModal) closeEventModal();
  });

  // 新艦完工／傳說雙凹槽慶祝彈窗
  const celebrateModal = document.getElementById('celebrate-modal');
  const closeCelebrateModal = () => {
    if (celebrateModal) celebrateModal.style.display = 'none';
  };
  document.getElementById('celebrate-close-btn')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    closeCelebrateModal();
  });
  celebrateModal?.addEventListener('click', (e) => {
    if (e.target === celebrateModal) closeCelebrateModal();
  });

  window.addEventListener('resize', () => {
    resizeMapCanvas();
    if (Battle.active) resizeBattleCanvas();
  });
}

function startBackgroundTimers(): void {
  // 能量隨時間自然回復（每 10 秒回復 1 ⚡，上限 300）
  setInterval(() => {
    if (State.energy < 300) {
      State.energy += 1;
      updateTopHUD();
    }
  }, 10000);

  // 船塢開發倒數計時器（以真實系統時間差結算，手機鎖屏／切背景唔會停鐘）
  let lastBuildTickMs = Date.now();
  const tickBuildQueue = () => {
    const now = Date.now();
    const deltaSec = Math.floor((now - lastBuildTickMs) / 1000);
    if (deltaSec <= 0) return;
    lastBuildTickMs += deltaSec * 1000;
    let finishedAny = false;
    let buildingAny = false;
    for (let i = State.buildQueue.length - 1; i >= 0; i--) {
      const job = State.buildQueue[i];
      if (job.stage === 'building') {
        buildingAny = true;
        job.timeLeft -= deltaSec;
        if (job.timeLeft <= 0) {
          State.buildQueue.splice(i, 1);
          if (State.fleet[job.cls].length < getFleetLimit(job.cls)) {
            const newU = createUnit(job.cls, job.name, job.loadOut, job.loadOutMeta);
            State.fleet[job.cls].push(newU);
            const assigned = autoAssignIdleCrew(newU);
            SFX.build();
            toast(`🎉 開發完工！${job.name} 已編入艦隊${assigned ? `（指派 ${assigned.name}）` : '（⚠ 無閒置人員）'}`, assigned ? 'success' : 'loot');
            const clsLabel = job.cls === 'capital' ? '主力艦' : (job.cls === 'escort' ? '護衛艦' : '機械人');
            showCelebrateModal({
              kicker: 'UNIT COMMISSIONED!',
              title: `${clsLabel}建造完成！`,
              subtitle: `${job.name} 已正式編入艦隊`,
              detailHtml: `<div style="color:#38f28d;font-weight:700">✓ 已入列「${State.fleetName || DEFAULT_FLEET_NAME}」</div><div style="color:#b7d7ff;font-size:10px">${assigned ? `👨‍🚀 已自動指派艦長／人員：<b>${assigned.name}</b>` : '⚠ 目前無閒置人員，可前往「人員」分頁手動指派。'}</div>`,
              btnLabel: '🚀 檢閱新單位'
            });
          }
          finishedAny = true;
        }
      }
    }
    if (finishedAny) {
      updateTopHUD();
      if (State.activeTab === 'hangar') renderHangar();
      Hooks.scheduleAutoSave('build_complete');
    } else if (buildingAny && State.activeTab === 'hangar' && State.hangarTab === 'build') {
      updateQueueDom();
    }
  };
  setInterval(tickBuildQueue, 1000);

  // 人員自動招募倒數（以真實系統時間差結算，每 10 分鐘補充 1 位，手機切背景／鎖屏亦會補算）
  let lastRecruitTickMs = Date.now();
  const tickCrewRecruit = () => {
    const now = Date.now();
    const deltaSec = Math.floor((now - lastRecruitTickMs) / 1000);
    if (deltaSec <= 0) return;
    lastRecruitTickMs += deltaSec * 1000;
    if (State.crewPool.length >= CREW_POOL_MAX) {
      State.recruitSecLeft = RECRUIT_INTERVAL_SEC;
      return;
    }
    State.recruitSecLeft -= deltaSec;
    let added = 0;
    while (State.recruitSecLeft <= 0 && State.crewPool.length < CREW_POOL_MAX) {
      State.recruitSecLeft += RECRUIT_INTERVAL_SEC;
      if (addCrewCandidate('定期招募')) added += 1;
      else break;
    }
    if (State.crewPool.length >= CREW_POOL_MAX) {
      State.recruitSecLeft = RECRUIT_INTERVAL_SEC;
    }
    if (added > 0) {
      Hooks.scheduleAutoSave('crew_recruit');
    } else if (State.activeTab === 'hangar' && State.hangarTab === 'crew') {
      const tEl = document.getElementById('crew-recruit-timer');
      if (tEl) tEl.textContent = fmtSec(State.recruitSecLeft);
    }
  };
  setInterval(tickCrewRecruit, 1000);

  // 艦隊單位隨時間自然修復（以真實系統時間差結算，0 血至滿血需時 30 分鐘 = 1800 秒）
  let lastRepairTickMs = Date.now();
  const tickNaturalRepair = () => {
    const now = Date.now();
    const deltaSec = Math.floor((now - lastRepairTickMs) / 1000);
    if (deltaSec <= 0) return;
    lastRepairTickMs += deltaSec * 1000;
    const repairMult = 1 + getTechLv('build_time') * (1 / 3);
    const step = (deltaSec / 1800) * repairMult;
    let changed = false;
    [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot].forEach(u => {
      const r = u.hpRatio === undefined ? 1 : u.hpRatio;
      if (r < 1) {
        u.hpRatio = Math.min(1, r + step);
        changed = true;
      }
    });
    if (changed && State.activeTab === 'hangar' && State.hangarTab === 'refit' && !State.refitUnitId) {
      renderHangar();
    }
  };
  setInterval(tickNaturalRepair, 1000);

  // 切回前台時即時補算全部三個倒數（建造開發／人員招募／自然修復）
  const catchUpAllTimers = () => {
    tickBuildQueue();
    tickCrewRecruit();
    tickNaturalRepair();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUpAllTimers();
  });
  window.addEventListener('pageshow', catchUpAllTimers);
}

function bootstrap(): void {
  hydrateStaticIcons();
  initMapView();
  initBattleView();
  bindAppShellEvents();

  initGameData(generateCrewCandidate);
  loadClaimedAchievementsLocal();
  initDraftForClass('escort');
  renderCrewPortraits();
  updateTopHUD();
  updateAchievementBadge();
  resizeMapCanvas();
  initMapWorld();
  startMapLoop();
  startBackgroundTimers();

  window.State = State;
  window.updateTopHUD = updateTopHUD;
  window.renderHangar = renderHangar;
  window.toast = toast;

  initCloudUI({
    state: State,
    updateTopHUD,
    renderHangar,
    toast
  });

  toast('歡迎艦長！點擊黃色「廢墟」搜刮、綠色「補給站」回復能量', 'success');
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
