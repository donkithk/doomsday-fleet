import { CRYSTAL_BY_ID, rollRandomCrystal } from '../data/crystals';
import { rollRandomPart } from '../data/parts';
import { addCrewCandidate, autoAssignIdleCrew } from '../systems/crew';
import { gameIconHtml } from '../systems/icons';
import { SFX } from '../systems/sfx';
import {
  DEFAULT_FLEET_NAME,
  Hooks,
  State,
  addCrystal,
  addPart,
  addWalkingSteps,
  createUnit,
  getFleetLimit
} from '../systems/state';
import { toast, updateTopHUD } from '../systems/ui';
import {
  getPedometerStatus,
  toggleMapSimMode,
  togglePedometerMode,
  triggerTestRaidBossSummon
} from './map';

/* =========================================================
 * 設定 & 集中開發測試工具頁 (Settings + Unified Dev Tools)
 * 日後正式發佈時，只需移除下方「開發／測試工具箱」區塊即可轉為純設定頁
 * ========================================================= */
export function renderSettingsView(): void {
  const body = document.getElementById('settings-body');
  if (!body) return;

  const pedo = getPedometerStatus();
  const pedoOn = pedo.enabled;
  const pedoDescHtml = !pedoOn
    ? '手機感應步行累積鍛造動能：<b>已關閉</b>'
    : (pedo.eventsReceived === 0
        ? '已開啟 · <b style="color:#ffbe3b">等待感應器訊號…</b>（本次 <b>0</b> 步）'
        : `已開啟 · <b style="color:#38f28d">感應正常</b>（本次已計 <b>${pedo.sessionSteps}</b> 步）`);
  const simOn = State.simMode;
  const muted = SFX.muted;
  const queueCnt = State.buildQueue.length;

  body.innerHTML = `
    <div class="settings-section">
      <div class="settings-sec-title">
        ${gameIconHtml('settings', 20)}
        <span>基本設定與帳號</span>
      </div>

      <div class="settings-row">
        <div class="settings-row-info">
          <div class="settings-row-name">${gameIconHtml('cloud', 18)} 帳號與雲端存檔</div>
          <div class="settings-row-desc">登入 Google / Apple / Email，自動同步或手動上傳下載進度</div>
        </div>
        <button id="set-open-cloud" class="px-btn primary settings-act-btn">管理</button>
      </div>

      <div class="settings-row">
        <div class="settings-row-info">
          <div class="settings-row-name">${gameIconHtml('sound', 18)} 遊戲音效</div>
          <div class="settings-row-desc">目前狀態：<b>${muted ? '已靜音' : '開啟中'}</b></div>
        </div>
        <button id="set-toggle-mute" class="px-btn ${muted ? '' : 'success'} settings-act-btn">${muted ? '已靜音' : '開啟'}</button>
      </div>

      <div class="settings-row">
        <div class="settings-row-info">
          <div class="settings-row-name">${gameIconHtml('explore', 18)} 定位與移動模式</div>
          <div class="settings-row-desc">目前：<b>${simOn ? '虛擬方向鍵模擬模式' : '真實 GPS 定位追蹤'}</b></div>
        </div>
        <button id="set-toggle-gps" class="px-btn ${simOn ? 'amber' : 'success'} settings-act-btn">${simOn ? '模擬模式' : 'GPS 模式'}</button>
      </div>

      <div class="settings-row">
        <div class="settings-row-info">
          <div class="settings-row-name">${gameIconHtml('steps', 18)} 前景計步感應</div>
          <div id="set-pedo-status" class="settings-row-desc">${pedoDescHtml}</div>
        </div>
        <button id="set-toggle-pedo" class="px-btn ${pedoOn ? 'success' : ''} settings-act-btn">${pedoOn ? '開啟' : '關閉'}</button>
      </div>
    </div>

    <div class="settings-section settings-dev-section">
      <div class="settings-sec-title" style="color:var(--amber)">
        ${gameIconHtml('build', 20)}
        <span>開發／測試工具箱（測試期專用）</span>
      </div>
      <div class="settings-dev-note">
        所有測試功能集中於此，正式版可整塊移除並替換為其他系統。
      </div>

      <div class="settings-dev-grid">
        <button id="dev-sim-battle" class="px-btn danger settings-dev-btn">
          ${gameIconHtml('battle', 22)}
          <span>模擬對戰測試</span>
          <small>30單位滿編 / 實裝</small>
        </button>

        <button id="dev-summon-boss" class="px-btn raid-btn settings-dev-btn">
          ${gameIconHtml('raid', 22)}
          <span>召喚測試 Boss</span>
          <small>身邊生成 4 格 Raid</small>
        </button>

        <button id="dev-add-steps" class="px-btn amber settings-dev-btn">
          ${gameIconHtml('steps', 22)}
          <span>+1,000 鍛造步數</span>
          <small>即時充能／改裝用</small>
        </button>

        <button id="dev-finish-builds" class="px-btn primary settings-dev-btn" ${queueCnt === 0 ? 'disabled' : ''}>
          ${gameIconHtml('build', 22)}
          <span>建造佇列瞬完</span>
          <small>${queueCnt > 0 ? `進行中 ${queueCnt} 項` : '目前無建造佇列'}</small>
        </button>

        <button id="dev-tech-lv" class="px-btn primary settings-dev-btn">
          ${gameIconHtml('tech', 22)}
          <span>科技等級 +1</span>
          <small>Lv.${State.techLevel}（+2 科技點）</small>
        </button>

        <button id="dev-recruit-crew" class="px-btn success settings-dev-btn">
          ${gameIconHtml('crew', 22)}
          <span>立即招募人員</span>
          <small>候補 ${State.crewPool.length}/6</small>
        </button>

        <button id="dev-supply-pack" class="px-btn amber settings-dev-btn">
          ${gameIconHtml('warehouse', 22)}
          <span>測試補給包</span>
          <small>+4部件/+2晶石/資源</small>
        </button>

        <button id="dev-grant-crystals" class="px-btn primary settings-dev-btn">
          ${gameIconHtml('crystal', 22)}
          <span>領取測試晶石</span>
          <small>+2 隨機晶石 +100幣</small>
        </button>
      </div>
    </div>
  `;

  body.querySelector('#set-open-cloud')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.click();
    document.getElementById('cloud-btn')?.click();
  });

  body.querySelector('#set-toggle-mute')?.addEventListener('click', () => {
    document.getElementById('mute-btn')?.click();
    renderSettingsView();
  });

  body.querySelector('#set-toggle-gps')?.addEventListener('click', () => {
    toggleMapSimMode();
    renderSettingsView();
  });

  body.querySelector('#set-toggle-pedo')?.addEventListener('click', async () => {
    await togglePedometerMode();
    renderSettingsView();
  });

  body.querySelector('#dev-sim-battle')?.addEventListener('click', () => {
    SFX.unlock();
    Hooks.startBattle({ mode: 'sim', useMaxPreset: true });
  });

  body.querySelector('#dev-summon-boss')?.addEventListener('click', async () => {
    await triggerTestRaidBossSummon();
    Hooks.switchTab('explore');
  });

  body.querySelector('#dev-add-steps')?.addEventListener('click', () => {
    SFX.unlock();
    addWalkingSteps(1000);
    SFX.pickup();
    toast('測試：已增加 1,000 步鍛造動能！', 'loot');
    updateTopHUD();
    renderSettingsView();
  });

  body.querySelector('#dev-finish-builds')?.addEventListener('click', () => {
    SFX.unlock();
    if (State.buildQueue.length === 0) return;
    let doneCount = 0;
    let lastFinishedName = '';
    let lastFinishedCls = '';
    let lastAssignedName = '';
    for (let i = State.buildQueue.length - 1; i >= 0; i--) {
      const job = State.buildQueue[i];
      State.buildQueue.splice(i, 1);
      if (State.fleet[job.cls].length < getFleetLimit(job.cls)) {
        const newU = createUnit(job.cls, job.name, job.loadOut, job.loadOutMeta);
        State.fleet[job.cls].push(newU);
        const assigned = autoAssignIdleCrew(newU);
        doneCount += 1;
        lastFinishedName = job.name;
        lastFinishedCls = job.cls === 'capital' ? '主力艦' : (job.cls === 'escort' ? '護衛艦' : '機械人');
        lastAssignedName = assigned ? assigned.name : '';
      }
    }
    if (doneCount > 0) {
      SFX.build();
      toast(`測試瞬完：${doneCount} 個單位已完成建造並編入艦隊！`, 'success');
      Hooks.showCelebrateModal({
        kicker: 'UNIT COMMISSIONED!',
        title: `${lastFinishedCls}建造完成！`,
        subtitle: doneCount > 1 ? `${lastFinishedName} 等 ${doneCount} 個單位已編入艦隊` : `${lastFinishedName} 已正式編入艦隊`,
        detailHtml: `<div style="color:#38f28d;font-weight:700">✓ 已入列「${State.fleetName || DEFAULT_FLEET_NAME}」</div><div style="color:#b7d7ff;font-size:11px">${lastAssignedName ? `已自動指派：<b>${lastAssignedName}</b>` : '可前往「人員」分頁指派艦長／機師。'}</div>`,
        btnLabel: '檢閱艦隊'
      });
      updateTopHUD();
      Hooks.scheduleAutoSave('build_finish');
      renderSettingsView();
    }
  });

  body.querySelector('#dev-tech-lv')?.addEventListener('click', () => {
    SFX.unlock();
    const fromLv = State.techLevel;
    State.techLevel += 1;
    State.techPoints += 2;
    updateTopHUD();
    renderSettingsView();
    Hooks.showLevelUpModal({ fromLv, toLv: State.techLevel, gainedPoints: 2 });
    Hooks.scheduleAutoSave('tech_upgrade');
  });

  body.querySelector('#dev-recruit-crew')?.addEventListener('click', () => {
    SFX.unlock();
    addCrewCandidate('測試招募');
    renderSettingsView();
    Hooks.scheduleAutoSave('crew_recruit');
  });

  body.querySelector('#dev-supply-pack')?.addEventListener('click', () => {
    SFX.unlock();
    let socketedHits = 0;
    for (let i = 0; i < 4; i++) {
      const rp = rollRandomPart(true);
      const created = addPart(rp.id, 1);
      if (created[0] && created[0].sockets > 0) socketedHits++;
    }
    const cryNames: string[] = [];
    for (let i = 0; i < 2; i++) {
      const c = rollRandomCrystal();
      addCrystal(c.id, 1);
      cryNames.push(CRYSTAL_BY_ID[c.id]?.name || c.name);
    }
    State.metal += 120;
    State.energy += 90;
    State.coins += 100;
    SFX.pickup();
    updateTopHUD();
    toast(`測試補給：+4部件${socketedHits ? `（${socketedHits}件帶槽）` : ''}、${cryNames.join('＋')}、+120金屬/+90能量/+100金幣`, 'loot');
    Hooks.scheduleAutoSave('supply_demo');
  });

  body.querySelector('#dev-grant-crystals')?.addEventListener('click', () => {
    SFX.unlock();
    const cryNames: string[] = [];
    for (let i = 0; i < 2; i++) {
      const c = rollRandomCrystal();
      addCrystal(c.id, 1);
      cryNames.push(c.name);
    }
    State.coins += 100;
    SFX.pickup();
    updateTopHUD();
    toast(`已領取測試晶石：${cryNames.join('＋')}、+100 金幣`, 'loot');
    Hooks.scheduleAutoSave('crystal_demo');
  });
}
