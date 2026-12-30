import './styles.css';
import { FleetCloud, initCloudUI } from './systems/cloud';
import {
  CREW_POOL_MAX,
  RECRUIT_INTERVAL_SEC,
  addCrewCandidate,
  autoAssignIdleCrew,
  generateCrewCandidate,
  renderCrewPortraits
} from './systems/crew';
import { SFX } from './systems/sfx';
import {
  Hooks,
  State,
  createUnit,
  fmtSec,
  getFleetLimit,
  getTechLv,
  initGameData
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
  if (tab === 'explore') resizeMapCanvas();
  if (tab === 'hangar') renderHangar();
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
Hooks.scheduleAutoSave = () => FleetCloud.scheduleSave(State, 2000);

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

  document.getElementById('mute-btn')?.addEventListener('click', (e) => {
    SFX.unlock();
    SFX.muted = !SFX.muted;
    const btn = e.currentTarget as HTMLElement | null;
    if (btn) btn.textContent = SFX.muted ? '🔇' : '🔊';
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

  // 船塢開發倒數計時器（每秒推進）
  setInterval(() => {
    let finishedAny = false;
    let buildingAny = false;
    for (let i = State.buildQueue.length - 1; i >= 0; i--) {
      const job = State.buildQueue[i];
      if (job.stage === 'building') {
        buildingAny = true;
        job.timeLeft -= 1;
        if (job.timeLeft <= 0) {
          State.buildQueue.splice(i, 1);
          if (State.fleet[job.cls].length < getFleetLimit(job.cls)) {
            const newU = createUnit(job.cls, job.name, job.loadOut, job.loadOutMeta);
            State.fleet[job.cls].push(newU);
            const assigned = autoAssignIdleCrew(newU);
            SFX.build();
            toast(`🎉 開發完工！${job.name} 已編入艦隊${assigned ? `（指派 ${assigned.name}）` : '（⚠ 無閒置人員）'}`, assigned ? 'success' : 'loot');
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
  }, 1000);

  // 人員自動招募倒數（每 10 分鐘 1 位，候補滿 6 人暫停）
  setInterval(() => {
    if (State.crewPool.length >= CREW_POOL_MAX) return;
    State.recruitSecLeft -= 1;
    if (State.recruitSecLeft <= 0) {
      State.recruitSecLeft = RECRUIT_INTERVAL_SEC;
      addCrewCandidate('定期招募');
    } else if (State.activeTab === 'hangar' && State.hangarTab === 'crew') {
      const tEl = document.getElementById('crew-recruit-timer');
      if (tEl) tEl.textContent = fmtSec(State.recruitSecLeft);
    }
  }, 1000);

  // 艦隊單位隨時間自然修復（0 血至滿血需時 30 分鐘 = 1800 秒）
  setInterval(() => {
    const repairMult = 1 + getTechLv('build_time') * (1 / 3);
    const step = (1 / 1800) * repairMult;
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
  }, 1000);
}

function bootstrap(): void {
  initMapView();
  initBattleView();
  bindAppShellEvents();

  initGameData(generateCrewCandidate);
  initDraftForClass('escort');
  renderCrewPortraits();
  updateTopHUD();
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
