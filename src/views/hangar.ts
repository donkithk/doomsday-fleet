import {
  PART_BY_ID,
  PART_CATALOG,
  RARITY_META,
  SLOT_LABEL_MAP,
  SLOT_ORDER_MAP,
  describePartShort,
  getPartLegendSkills,
  getSlotsForClass,
  rollRandomPart
} from '../data/parts';
import { TECH_BY_ID, TECH_DEFS, getLevelUpTasks } from '../data/techTree';
import {
  CREW_POOL_MAX,
  CREW_RANK_META,
  CREW_ROLE_META,
  addCrewCandidate,
  drawCrewAvatarToCanvas,
  getUnitPilot,
  renderCrewPortraits
} from '../systems/crew';
import { drawUnit3D } from '../systems/models3d';
import { SFX } from '../systems/sfx';
import {
  FORGE_COST_STEPS,
  Hooks,
  REFIT_COST_STEPS,
  State,
  addPart,
  addWalkingSteps,
  allocJobId,
  computeUnitStats,
  consumePart,
  createUnit,
  fmtSec,
  getBuildTimeSec,
  getFleetLimit,
  getForgeCostSteps,
  getForgeStepCap,
  getRefitCostSteps,
  getTechLv,
  isTechLevelUpReady,
  isTechUnlocked
} from '../systems/state';
import { getUnitStatCaps, renderStatBar, toast, updateTopHUD } from '../systems/ui';
import type { LoadOut, SlotKey, SpriteUnitLike, UnitClass } from '../types';

/* =========================================================
 * 7. 船塢 / 機庫模組化組裝介面 (Shipyard & Hangar)
 * ========================================================= */
export function initDraftForClass(cls: UnitClass): void {
  State.buildClass = cls;
  const slots = getSlotsForClass(cls);
  const draft: LoadOut = {};
  for (const s of slots) {
    // 自動預選倉庫內第一個可用的必須部件
    const candidates = PART_CATALOG.filter(p => {
      if (cls === 'bot') return p.category === 'bot' && p.slot === s.key;
      if (s.key === 'hull') return p.category === 'ship' && p.slot === 'hull' && p.shipClass === cls;
      return p.category === 'ship' && p.slot === s.key;
    }).filter(p => (State.inventory[p.id] || 0) > 0);
    draft[s.key] = (s.required && candidates.length) ? candidates[0].id : '';
  }
  State.buildDraft = draft;
}

function calcMaxBatchBuildable(cls: UnitClass, draft: LoadOut): number {
  const slots = getSlotsForClass(cls);
  const stats = computeUnitStats(cls, draft);
  if (stats.missingRequired.length > 0 || stats.powerOver) return 0;
  const queued = State.buildQueue.filter(j => j.cls === cls).length;
  const room = getFleetLimit(cls) - State.fleet[cls].length - queued;
  if (room <= 0) return 0;
  const needed: Record<string, number> = {};
  for (const s of slots) {
    const pid = draft[s.key];
    if (!pid) continue;
    needed[pid] = (needed[pid] || 0) + 1;
  }
  let maxN = room;
  for (const [pid, cnt] of Object.entries(needed)) {
    const have = State.inventory[pid] || 0;
    maxN = Math.min(maxN, Math.floor(have / cnt));
  }
  return Math.max(0, maxN);
}

export function updateQueueDom(): void {
  const box = document.getElementById('build-queue-box');
  if (!box) return;
  if (!State.buildQueue.length) {
    box.innerHTML = `<div style="font-size:10px;color:var(--text-dim)">目前無進行中的建造任務（行路累積「鍛造動能」自動推進）。</div>`;
    return;
  }
  box.innerHTML = State.buildQueue.map((j) => {
    if (j.stage === 'building') {
      const total = j.totalTime || getBuildTimeSec(j.cls);
      const pct = Math.min(100, Math.round((1 - j.timeLeft / total) * 100));
      return `
          <div style="background:#081c26;border:1px solid #00e5ff;padding:5px 7px;margin-top:4px;font-size:10px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <b>⏱ ${j.name}（開發中）</b>
              <span style="color:#00e5ff">${fmtSec(j.timeLeft)}</span>
            </div>
            <div style="height:5px;background:#101b33;border:1px solid #1b4f66;margin:3px 0">
              <div style="height:100%;width:${pct}%;background:#00e5ff"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;color:var(--text-dim)">
              <span>進度 ${pct}%</span>
              <button class="px-btn amber" data-finish="${j.id}" style="padding:2px 6px;font-size:9px">⏩ 測試瞬完</button>
            </div>
          </div>`;
    }
    const pct = Math.min(100, Math.round(j.done / j.need * 100));
    const left = Math.max(0, j.need - j.done);
    return `
        <div style="background:#081226;border:1px solid #284575;padding:5px 7px;margin-top:4px;font-size:10px">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <b>🔋 ${j.name}（充能中）</b>
            <span style="color:#38f28d">${j.done}/${j.need} 步 (${pct}%)</span>
          </div>
          <div style="height:5px;background:#101b33;border:1px solid #243e69;margin:3px 0">
            <div style="height:100%;width:${pct}%;background:#38f28d"></div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;color:var(--text-dim)">
            <span>注滿後需開發 ${fmtSec(j.totalTime || getBuildTimeSec(j.cls))}</span>
            ${State.forgeSteps > 0 ? `<button class="px-btn primary" data-inject="${j.id}" style="padding:2px 6px;font-size:9px">注入 (${Math.min(left, State.forgeSteps)}步)</button>` : ''}
          </div>
        </div>`;
  }).join('');
  box.querySelectorAll<HTMLButtonElement>('[data-inject]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const job = State.buildQueue.find(x => x.id === btn.dataset.inject);
      if (!job || job.stage !== 'fueling' || State.forgeSteps <= 0) return;
      const put = Math.min(State.forgeSteps, job.need - job.done);
      State.forgeSteps -= put;
      job.done += put;
      if (job.done >= job.need) {
        job.stage = 'building';
        job.timeLeft = job.totalTime || getBuildTimeSec(job.cls);
        SFX.shield();
        toast(`⚡ ${job.name} 動能注滿！開始開發倒數（${fmtSec(job.timeLeft)}）`, 'success');
      } else {
        SFX.pickup();
        toast(`已注入 ${put} 步鍛造動能`, 'success');
      }
      updateTopHUD();
      renderHangar();
      Hooks.scheduleAutoSave('build_inject');
    });
  });
  box.querySelectorAll<HTMLButtonElement>('[data-finish]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const idx = State.buildQueue.findIndex(x => x.id === btn.dataset.finish);
      if (idx === -1) return;
      const job = State.buildQueue.splice(idx, 1)[0];
      if (State.fleet[job.cls].length < getFleetLimit(job.cls)) {
        State.fleet[job.cls].push(createUnit(job.cls, job.name, job.loadOut));
        SFX.build();
        toast(`🎉 測試瞬完！${job.name} 已編入艦隊`, 'success');
      }
      updateTopHUD();
      renderHangar();
      Hooks.scheduleAutoSave('build_finish');
    });
  });
}

export function renderHangar(): void {
  const body = document.getElementById('hangar-body');
  if (!body) return;
  document.querySelectorAll<HTMLElement>('.subtab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.htab === State.hangarTab);
  });

  if (State.hangarTab === 'build') renderHangarBuild(body);
  else if (State.hangarTab === 'refit') renderHangarRefit(body);
  else if (State.hangarTab === 'tech') renderHangarTech(body);
  else if (State.hangarTab === 'crew') renderHangarCrew(body);
  else renderHangarInv(body);
}

function renderHangarBuild(container: HTMLElement): void {
  const cls = State.buildClass;
  const slots = getSlotsForClass(cls);
  const stats = computeUnitStats(cls, State.buildDraft);
  const queuedCnt = State.buildQueue.filter(j => j.cls === cls).length;
  const limitReached = (State.fleet[cls].length + queuedCnt) >= getFleetLimit(cls);
  const stepCost = getForgeCostSteps(cls);
  const timeCostStr = fmtSec(getBuildTimeSec(cls));
  const batchMax = calcMaxBatchBuildable(cls, State.buildDraft);

  const powerPct = stats.energyCap > 0 ? Math.min(100, Math.round(stats.energyUse / stats.energyCap * 100)) : 100;
  const powerColor = stats.powerOver ? '#ff3b5c' : (powerPct > 85 ? '#ffbe3b' : '#38f28d');

  let warnMsg = '';
  if (limitReached) warnMsg = `已達編制上限（${getFleetLimit(cls)}，升級「指揮編制擴張」科技可提升）`;
  else if (stats.missingRequired.length) warnMsg = `缺少必須部件：${stats.missingRequired.join('、')}`;
  else if (stats.powerOver) warnMsg = `總耗電（${stats.energyUse}）超過動力核心上限（${stats.energyCap}）！`;

  const slotsHtml = slots.map(s => {
    const opts = PART_CATALOG.filter(p => {
      if (cls === 'bot') return p.category === 'bot' && p.slot === s.key;
      if (s.key === 'hull') return p.category === 'ship' && p.slot === 'hull' && p.shipClass === cls;
      return p.category === 'ship' && p.slot === s.key;
    }).filter(p => (State.inventory[p.id] || 0) > 0);

    const curPid = State.buildDraft[s.key] || '';
    const curPart = curPid ? PART_BY_ID[curPid] : null;
    const missing = s.required && !curPart;

    const optionsHtml = `<option value="">${s.required ? '— 請選擇必須部件 —' : '（不裝配）'}</option>` +
      opts.map(p => {
        const rMeta = RARITY_META[p.rarity];
        const pwr = p.powerDelta >= 0 ? `+${p.powerDelta}⚡` : `${p.powerDelta}⚡`;
        return `<option value="${p.id}" ${p.id === curPid ? 'selected' : ''}>[${rMeta.label}] ${p.name} (${pwr}) ×${State.inventory[p.id]}</option>`;
      }).join('');

    return `
        <div class="slot-row ${missing ? 'req-missing' : ''}">
          <div class="slot-head">
            <span>${s.label}</span>
            <span class="badge ${s.required ? 'badge-req' : 'badge-opt'}">${s.required ? '必須 REQ' : '選配 OPT'}</span>
          </div>
          <select class="slot-select" data-slot="${s.key}">${optionsHtml}</select>
          <div class="slot-hint">
            <span>${opts.length ? `倉庫可用：${opts.length} 種` : '倉庫暫無此類部件（請探索掉落）'}</span>
            <span style="color:${curPart ? RARITY_META[curPart.rarity].color : '#7c97be'}">${curPart ? describePartShort(curPart) : ''}</span>
          </div>
        </div>`;
  }).join('');

  container.innerHTML = `
      <div class="hangar-sticky-top">
      <div class="class-picker">
        <button class="px-btn ${cls === 'capital' ? 'selected' : ''}" data-cls="capital">主艦 (${State.fleet.capital.length}/${getFleetLimit('capital')})</button>
        <button class="px-btn ${cls === 'escort' ? 'selected' : ''}" data-cls="escort">副艦 (${State.fleet.escort.length}/${getFleetLimit('escort')})</button>
        <button class="px-btn ${cls === 'bot' ? 'selected' : ''}" data-cls="bot">機械人 (${State.fleet.bot.length}/${getFleetLimit('bot')})</button>
      </div>

      <div class="px-box preview-card">
        <canvas id="unit-preview-canvas" width="224" height="168"></canvas>
        <div>
          ${(() => {
            const caps = getUnitStatCaps(cls);
            return `<div class="sbar-grid">
              ${renderStatBar('裝甲HP', stats.hp, caps.hp, '#38f28d')}
              ${renderStatBar('減傷', stats.armor, caps.armor, '#5da9ff')}
              ${renderStatBar('主武傷', stats.damage, caps.damage, '#ff5c7a')}
              ${renderStatBar('副武傷', stats.subDamage, caps.subDamage, '#ff9f43')}
              ${renderStatBar('航速', stats.speed, caps.speed, '#00e5ff')}
              ${renderStatBar('閃避', stats.evade, caps.evade, '#c77dff', stats.evade + '%')}
              ${renderStatBar('命中', stats.accuracy, caps.accuracy, '#ffd166', stats.accuracy + '%')}
              ${renderStatBar('暴擊', stats.crit, caps.crit, '#ff6b9d', stats.crit + '%')}
            </div>`;
          })()}
          <div class="power-bar-wrap">
            <div style="display:flex;justify-content:space-between">
              <span>電力負荷</span>
              <b style="color:${powerColor}">${stats.energyUse} / ${stats.energyCap} ⚡</b>
            </div>
            <div class="power-bar-track"><div class="power-bar-fill" style="width:${powerPct}%;background:${powerColor}"></div></div>
          </div>
        </div>
      </div>
      </div>

      <div class="slot-list">${slotsHtml}</div>

      ${warnMsg ? `<div class="warn-box">⚠ ${warnMsg}</div>` : `<div class="ok-box">✓ 需注入 <b>${stepCost.toLocaleString()} 步</b> 鍛造動能，注滿後開發需時 <b>${timeCostStr}</b>（可批量：${batchMax}）</div>`}

      <div class="build-actions">
        <button id="btn-build-one" class="px-btn primary" ${warnMsg ? 'disabled' : ''}>🔨 排入建造 (${stepCost}步)</button>
        ${cls === 'bot' ? `<button id="btn-build-batch" class="px-btn success" ${batchMax < 1 ? 'disabled' : ''}>⚡ 批量排程 (${batchMax})</button>` : ''}
      </div>

      <div class="px-box" style="padding:7px 8px">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;font-weight:700;color:var(--cyan)">
          <span>🏭 建造佇列 (${State.buildQueue.length}) · 動能 ${State.forgeSteps}/${getForgeStepCap()}</span>
          <button id="btn-demo-steps" class="px-btn amber" style="padding:2px 6px;font-size:9px">👟 +1000步測試</button>
        </div>
        <div id="build-queue-box"></div>
      </div>
    `;

  // 繪製預覽像素船體與建造佇列
  drawPreviewUnit({ cls, ...stats });
  updateQueueDom();
  const demoStepsBtn = document.getElementById('btn-demo-steps');
  if (demoStepsBtn) {
    demoStepsBtn.addEventListener('click', () => {
      SFX.unlock();
      SFX.pickup();
      addWalkingSteps(1000);
      toast('測試：已增加 1,000 步鍛造動能！', 'loot');
      renderHangar();
    });
  }

  container.querySelectorAll<HTMLButtonElement>('[data-cls]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      initDraftForClass(btn.dataset.cls as UnitClass);
      renderHangar();
    });
  });
  container.querySelectorAll<HTMLSelectElement>('.slot-select').forEach(sel => {
    sel.addEventListener('change', () => {
      const slot = sel.dataset.slot as SlotKey;
      State.buildDraft[slot] = sel.value;
      renderHangar();
    });
  });

  const buildOne = document.getElementById('btn-build-one');
  if (buildOne) {
    buildOne.addEventListener('click', () => {
      SFX.unlock();
      if (performBuild(cls, State.buildDraft, 1) > 0) {
        SFX.build();
        toast(`已排入船塢建造！需累積 ${FORGE_COST_STEPS[cls].toLocaleString()} 步鍛造動能`, 'success');
        initDraftForClass(cls);
        updateTopHUD();
        renderHangar();
        Hooks.scheduleAutoSave('build');
      }
    });
  }
  const buildBatch = document.getElementById('btn-build-batch');
  if (buildBatch) {
    buildBatch.addEventListener('click', () => {
      SFX.unlock();
      const count = performBuild(cls, State.buildDraft, batchMax);
      if (count > 0) {
        SFX.build();
        toast(`已批量排入 ${count} 台機械人建造任務！`, 'success');
        initDraftForClass(cls);
        updateTopHUD();
        renderHangar();
        Hooks.scheduleAutoSave('build_batch');
      }
    });
  }
}

function performBuild(cls: UnitClass, draft: LoadOut, qty: number): number {
  let built = 0;
  const prefix = cls === 'capital' ? '曙光號' : (cls === 'escort' ? '護衛艦' : '蜂群機');
  for (let i = 0; i < qty; i++) {
    if (State.fleet[cls].length >= getFleetLimit(cls)) break;
    const stats = computeUnitStats(cls, draft);
    if (stats.missingRequired.length || stats.powerOver) break;
    const slots = getSlotsForClass(cls);
    // 驗證庫存足夠
    let ok = true;
    for (const s of slots) {
      const pid = draft[s.key];
      if (pid && (State.inventory[pid] || 0) < 1) { ok = false; break; }
    }
    if (!ok) break;
    for (const s of slots) {
      const pid = draft[s.key];
      if (pid) consumePart(pid, 1);
    }
    const queuedSame = State.buildQueue.filter(j => j.cls === cls).length;
    const num = State.fleet[cls].length + queuedSame + 1;
    const tSec = getBuildTimeSec(cls);
    State.buildQueue.push({
      id: allocJobId(),
      cls,
      name: `${prefix} ${num}`,
      loadOut: { ...draft },
      stage: 'fueling',
      done: 0,
      need: getForgeCostSteps(cls),
      totalTime: tSec,
      timeLeft: tSec
    });
    built++;
  }
  return built;
}

function renderHangarRefit(container: HTMLElement): void {
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const editing = allUnits.find(u => u.id === State.refitUnitId);

  if (editing) {
    const slots = getSlotsForClass(editing.cls);
    const baseStats = computeUnitStats(editing.cls, editing.loadOut);
    const pv = (State.refitPreview && State.refitPreview.partId) ? State.refitPreview : null;
    const previewLoad: LoadOut = pv ? { ...editing.loadOut, [pv.slot]: pv.partId } : editing.loadOut;
    const nextStats = computeUnitStats(editing.cls, previewLoad);
    const powerColor = nextStats.powerOver ? '#ff3b5c' : '#38f28d';

    const slotRows = slots.map(s => {
      const curPid = editing.loadOut[s.key] || '';
      const curPart = curPid ? PART_BY_ID[curPid] : null;
      const isPreviewSlot = !!(pv && pv.slot === s.key);
      const selPid = isPreviewSlot && pv ? pv.partId : '';
      const avail = PART_CATALOG.filter(p => {
        if (editing.cls === 'bot') return p.category === 'bot' && p.slot === s.key;
        if (s.key === 'hull') return p.category === 'ship' && p.slot === 'hull' && p.shipClass === editing.cls;
        return p.category === 'ship' && p.slot === s.key;
      }).filter(p => (State.inventory[p.id] || 0) > 0 && p.id !== curPid);

      let inlineDiff = '';
      if (isPreviewSlot && selPid) {
        const dList: string[] = [];
        const pairs: Array<[string, number, number]> = [
          ['HP', baseStats.hp, nextStats.hp],
          ['甲', baseStats.armor, nextStats.armor],
          ['主武', baseStats.damage, nextStats.damage],
          ['副武', baseStats.subDamage, nextStats.subDamage],
          ['速', baseStats.speed, nextStats.speed],
          ['閃', baseStats.evade, nextStats.evade],
          ['命', baseStats.accuracy, nextStats.accuracy],
          ['暴', baseStats.crit, nextStats.crit],
          ['電上限', baseStats.energyCap, nextStats.energyCap]
        ];
        for (const [lb, a, b] of pairs) {
          if (b !== a) {
            const d = b - a;
            dList.push(`<span class="${d > 0 ? 'stat-delta-up' : 'stat-delta-dn'}">${lb}${d > 0 ? '+' : ''}${d}</span>`);
          }
        }
        const eDiff = nextStats.energyUse - baseStats.energyUse;
        if (eDiff !== 0) {
          dList.push(`<span class="${eDiff < 0 ? 'stat-delta-up' : 'stat-delta-dn'}">耗電${eDiff > 0 ? '+' : ''}${eDiff}</span>`);
        }
        inlineDiff = `<div class="refit-preview-banner ${nextStats.powerOver ? 'over' : ''}">
            <span>預覽：${dList.length ? dList.join(' ') : '數值相同'}</span>
            <span>${nextStats.powerOver ? '⚠ 電力超載' : '✓ 可換裝'}</span>
          </div>`;
      }

      return `
          <div class="slot-row ${isPreviewSlot ? 'previewing' : ''}">
            <div class="slot-head">
              <span>${s.label}</span>
              <span class="badge ${s.required ? 'badge-req' : 'badge-opt'}">${s.required ? '必須' : '選配'}</span>
            </div>
            <div style="font-size:10.5px;color:${curPart ? RARITY_META[curPart.rarity].color : '#7c97be'}">
              目前：${curPart ? `${curPart.name} (${describePartShort(curPart)})` : '空'}
            </div>
            ${avail.length ? `
              <div style="display:flex;gap:4px">
                <select class="slot-select refit-sel" data-slot="${s.key}">
                  <option value="">選擇部件預覽能力改動…</option>
                  ${avail.map(p => `<option value="${p.id}" ${p.id === selPid ? 'selected' : ''}>[${RARITY_META[p.rarity].label}] ${p.name} (${p.powerDelta >= 0 ? '+' + p.powerDelta : p.powerDelta}⚡) ×${State.inventory[p.id]}</option>`).join('')}
                </select>
                <button class="px-btn primary refit-apply" data-slot="${s.key}" ${(isPreviewSlot && nextStats.powerOver) || State.forgeSteps < getRefitCostSteps() ? 'disabled' : ''} style="white-space:nowrap">換裝(${getRefitCostSteps()}步)</button>
              </div>
              ${inlineDiff}` : `<div class="slot-hint"><span>倉庫無其他可用部件</span></div>`}
          </div>`;
    }).join('');

    container.innerHTML = `
        <button id="refit-back" class="px-btn" style="align-self:flex-start">← 返回艦隊清單</button>
        <div class="hangar-sticky-top">
        <div class="px-box preview-card">
          <canvas id="unit-preview-canvas" width="224" height="168"></canvas>
          <div>
            <div style="font-size:12px;font-weight:800;color:var(--cyan);margin-bottom:4px;display:flex;justify-content:space-between;align-items:center">
              <span>${editing.name}</span>
              ${pv ? `<span style="font-size:9px;color:var(--amber)">● 預覽中</span>` : ''}
            </div>
            ${(() => {
              const caps = getUnitStatCaps(editing.cls);
              const barDiff = (lbl: string, b: number, n: number, max: number, col: string, suf = '') => {
                const diff = n - b;
                const bPct = Math.max(0, Math.min(100, (b / Math.max(1, max)) * 100));
                const nPct = Math.max(0, Math.min(100, (n / Math.max(1, max)) * 100));
                const dCol = diff > 0 ? '#38f28d' : (diff < 0 ? '#ff5c7a' : '#eef6ff');
                const txt = diff === 0 ? `${n}${suf}` : `${b}→<span style="color:${dCol}">${n}${suf}(${diff > 0 ? '+' : ''}${diff})</span>`;
                const segs = diff > 0
                  ? `<div class="sbar-fill" style="width:${bPct}%;background:${col}"></div><div class="sbar-diff-gain" style="left:${bPct}%;width:${Math.max(2, nPct - bPct)}%"></div>`
                  : (diff < 0
                    ? `<div class="sbar-fill" style="width:${nPct}%;background:${col}"></div><div class="sbar-diff-loss" style="left:${nPct}%;width:${Math.max(2, bPct - nPct)}%"></div>`
                    : `<div class="sbar-fill" style="width:${bPct}%;background:${col}"></div>`);
                return `<div class="sbar-item">
                  <div class="sbar-top"><span class="sbar-lbl">${lbl}</span><span class="sbar-val">${txt}</span></div>
                  <div class="sbar-track">${segs}</div>
                </div>`;
              };
              return `<div class="sbar-grid">
                ${barDiff('HP', baseStats.hp, nextStats.hp, caps.hp, '#38f28d')}
                ${barDiff('減傷', baseStats.armor, nextStats.armor, caps.armor, '#5da9ff')}
                ${barDiff('主武', baseStats.damage, nextStats.damage, caps.damage, '#ff5c7a')}
                ${barDiff('副武', baseStats.subDamage, nextStats.subDamage, caps.subDamage, '#ff9f43')}
                ${barDiff('航速', baseStats.speed, nextStats.speed, caps.speed, '#00e5ff')}
                ${barDiff('閃避', baseStats.evade, nextStats.evade, caps.evade, '#c77dff', '%')}
                ${barDiff('命中', baseStats.accuracy, nextStats.accuracy, caps.accuracy, '#ffd166', '%')}
                ${barDiff('暴擊', baseStats.crit, nextStats.crit, caps.crit, '#ff6b9d', '%')}
              </div>`;
            })()}
            <div class="power-bar-wrap">
              <div style="display:flex;justify-content:space-between">
                <span>電力負荷</span>
                <b style="color:${powerColor}">${pv ? `${baseStats.energyUse}/${baseStats.energyCap} → ` : ''}${nextStats.energyUse}/${nextStats.energyCap} ⚡</b>
              </div>
            </div>
          </div>
        </div>
        </div>
        ${State.forgeSteps < getRefitCostSteps() ? `<div class="warn-box">⚠ 鍛造動能不足（目前 ${State.forgeSteps} 步，每次換裝需消耗 ${getRefitCostSteps()} 步），請行路累積或於建造頁領取測試步數！</div>` : ''}
        ${pv && nextStats.powerOver ? `<div class="warn-box">⚠ 換裝後總耗電（${nextStats.energyUse}）超過動力核心上限（${nextStats.energyCap}），請先升級反應堆！</div>` : ''}
        <div class="slot-list">${slotRows}</div>
      `;
    drawPreviewUnit({ cls: editing.cls, ...nextStats });

    document.getElementById('refit-back')?.addEventListener('click', () => {
      State.refitUnitId = null;
      State.refitPreview = null;
      renderHangar();
    });
    container.querySelectorAll<HTMLSelectElement>('.refit-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const val = sel.value;
        State.refitPreview = val ? { slot: sel.dataset.slot as SlotKey, partId: val } : null;
        renderHangar();
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.refit-apply').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const slot = btn.dataset.slot as SlotKey;
        const sel = container.querySelector<HTMLSelectElement>(`.refit-sel[data-slot="${slot}"]`);
        const newPid = sel ? sel.value : '';
        if (!newPid) return;
        const oldPid = editing.loadOut[slot];
        const testLoad: LoadOut = { ...editing.loadOut, [slot]: newPid };
        const testStats = computeUnitStats(editing.cls, testLoad);
        const refitCost = getRefitCostSteps();
        if (State.forgeSteps < refitCost) {
          SFX.err();
          toast(`鍛造動能不足！換裝需消耗 ${refitCost} 步`, 'danger');
          return;
        }
        if (testStats.powerOver) {
          SFX.err();
          toast(`無法換裝：耗電 ${testStats.energyUse} 超過上限 ${testStats.energyCap}`, 'danger');
          return;
        }
        if (!consumePart(newPid, 1)) return;
        State.forgeSteps -= refitCost;
        if (oldPid) addPart(oldPid, 1);
        editing.loadOut[slot] = newPid;
        State.refitPreview = null;
        SFX.build();
        updateTopHUD();
        toast(`已消耗 ${REFIT_COST_STEPS} 步鍛造動能，換裝 ${PART_BY_ID[newPid].name}`, 'success');
        renderHangar();
        Hooks.scheduleAutoSave('refit');
      });
    });
    return;
  }

  const listHtml = allUnits.map(u => {
    const st = computeUnitStats(u.cls, u.loadOut);
    const clsTxt = u.cls === 'capital' ? '主艦' : (u.cls === 'escort' ? '副艦' : '機械人');
    const clsCol = u.cls === 'capital' ? 'var(--cyan)' : (u.cls === 'escort' ? 'var(--green)' : 'var(--amber)');
    const ratio = u.hpRatio === undefined ? 1 : u.hpRatio;
    const pct = Math.round(ratio * 100);
    const curHp = Math.round(st.hp * ratio);
    const remMin = ratio < 1 ? Math.ceil((1 - ratio) * 30) : 0;
    const statusTag = ratio <= 0.005
      ? `<span style="color:#ff3b5c;font-size:9px">[停擺 · 修復約${remMin}分]</span>`
      : (ratio < 0.995 ? `<span style="color:#ffbe3b;font-size:9px">[受損 ${pct}% · 約${remMin}分]</span>` : `<span style="color:#38f28d;font-size:9px">[滿血]</span>`);
    const barCol = ratio <= 0.005 ? '#ff3b5c' : (ratio < 0.6 ? '#ffbe3b' : '#38f28d');
    return `
        <div class="unit-card">
          <div class="unit-card-info">
            <div class="unit-card-title">
              <span style="color:${clsCol}">[${clsTxt}]</span> ${u.name} ${statusTag}
            </div>
            <div style="height:4px;background:#10192e;border:1px solid #243b66;margin:3px 0"><div style="height:100%;width:${pct}%;background:${barCol}"></div></div>
            ${(() => {
              const caps = getUnitStatCaps(u.cls);
              const hpCol = ratio < 0.35 ? '#ff5c7a' : (ratio < 0.7 ? '#ffbe3b' : '#38f28d');
              return `<div class="sbar-grid cols-3" style="margin-top:3px">
                ${renderStatBar('HP', curHp, st.hp, hpCol, `${curHp}/${st.hp}`)}
                ${renderStatBar('火力', st.damage + st.subDamage, caps.damage + caps.subDamage, '#ff5c7a')}
                ${renderStatBar('減傷', st.armor, caps.armor, '#5da9ff')}
              </div>`;
            })()}
            ${(() => {
              const p = getUnitPilot(u.id);
              if (!p) return `<div style="font-size:9px;color:#ff5c7a;margin-top:2px">⚠ 無人操作（需到「人員」分頁指派）</div>`;
              const rm = CREW_RANK_META[p.rank];
              const match = CREW_ROLE_META[p.role].matchCls === u.cls;
              return `<div style="font-size:9px;color:${rm.color};margin-top:2px">👨‍🚀 操作：${p.name} [${rm.label}]${match ? ' · ✓ 適性+15%' : ''}</div>`;
            })()}
          </div>
          <button class="px-btn primary" data-edit="${u.id}">改裝</button>
        </div>`;
  }).join('');

  container.innerHTML = `
      <div style="font-size:10.5px;color:var(--text-dim)">點擊任一單位即可替換身上部件，換下的舊部件會自動退回倉庫。</div>
      ${listHtml || '<div class="warn-box">目前無已組裝單位</div>'}
    `;
  container.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      State.refitUnitId = btn.dataset.edit || null;
      State.refitPreview = null;
      renderHangar();
    });
  });
}

function renderHangarTech(container: HTMLElement): void {
  const tasks = getLevelUpTasks(State.techLevel);
  const doneCnt = tasks.filter(t => (State.missionStats[t.stat] || 0) >= t.target).length;
  const readyToPromote = doneCnt === tasks.length;
  const pct = Math.round((doneCnt / tasks.length) * 100);

  const makeNode = (td: (typeof TECH_DEFS)[number]) => {
    const lv = getTechLv(td.id);
    const isMax = lv >= td.max;
    const unlocked = isTechUnlocked(td);
    const canBuy = unlocked && !isMax && State.techPoints >= 1;
    const cls = isMax ? 'maxed' : (unlocked ? 'unlocked' : 'locked');
    const reqText = td.reqAny2
      ? '需任兩條 T3 滿級'
      : `需滿級：${(td.req || []).map(rid => TECH_BY_ID[rid] ? TECH_BY_ID[rid].name : rid).join('、')}`;
    const bColorMap: Record<string, string> = { '工業': '#ffbe3b', '軍事': '#ff5c7a', '探索': '#38f28d', '基地': '#00e5ff', '終極': '#c77dff' };
    const bColor = bColorMap[td.branch] || 'var(--text-dim)';
    const btnText = isMax ? 'MAX' : (!unlocked ? '未解鎖' : '點亮 (-1點)');
    return `
        <div class="tech-node ${cls}" data-node-id="${td.id}" style="${td.tier === 4 ? 'max-width:260px;' : ''}">
          <div class="tech-node-tier" style="color:${bColor}">T${td.tier} · ${td.branch}</div>
          <div class="tech-node-name">${td.name}</div>
          <div class="tech-node-lv">Lv.${lv} / ${td.max}</div>
          <div class="tech-node-desc">${td.desc}</div>
          ${!unlocked ? `<div class="tech-node-req">${reqText}</div>` : ''}
          <button class="px-btn ${isMax || !unlocked ? '' : 'primary'}" data-tech="${td.id}" ${canBuy ? '' : 'disabled'}>${btnText}</button>
        </div>`;
  };

  const t1 = TECH_DEFS.filter(t => t.tier === 1).map(makeNode).join('');
  const t2 = TECH_DEFS.filter(t => t.tier === 2).map(makeNode).join('');
  const t3 = TECH_DEFS.filter(t => t.tier === 3).map(makeNode).join('');
  const t4 = TECH_DEFS.filter(t => t.tier === 4).map(makeNode).join('');

  const missionsHtml = tasks.map(m => {
    const cur = Math.min(m.target, State.missionStats[m.stat] || 0);
    const done = cur >= m.target;
    return `
        <div class="tech-mission-row ${done ? 'ready' : ''}">
          <div style="font-weight:bold;color:${done ? '#38f28d' : '#fff'}">${done ? '✓ ' : '○ '}${m.name}</div>
          <div style="font-size:10px;color:${done ? '#38f28d' : 'var(--cyan)'};font-weight:bold">${cur} / ${m.target}</div>
        </div>`;
  }).join('');

  container.innerHTML = `
      <div class="tech-header">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <div>
            <span style="color:var(--cyan);font-weight:bold">科技等級 Lv.${State.techLevel}</span>
            <span style="color:var(--text-dim);font-size:9.5px;margin-left:6px">晉升任務 ${doneCnt}/${tasks.length}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span style="color:var(--amber);font-weight:bold">★ 科技點 ${State.techPoints}</span>
            <button class="px-btn" id="btn-dev-techlv" style="padding:2px 6px;font-size:9px">+1級(測)</button>
          </div>
        </div>
        <div class="tech-exp-bar"><div class="tech-exp-fill" style="width:${pct}%"></div></div>
        <div style="font-size:9px;color:var(--text-dim);margin-top:4px">完成下方所有升級任務後可晉升（每升 1 級獲 <b>+2 科技點</b>）。</div>
      </div>

      <div class="tech-tree-wrap" id="tech-tree-wrap">
        <svg class="tech-svg-lines" id="tech-svg-lines"></svg>
        <div class="tech-tier">${t1}</div>
        <div class="tech-tier">${t2}</div>
        <div class="tech-tier">${t3}</div>
        <div class="tech-tier">${t4}</div>
      </div>

      <div class="ok-box" style="flex-shrink:0;font-size:9.5px;margin-bottom:2px;display:flex;justify-content:space-between;align-items:center;gap:6px">
        <div>
          動能 <b>+${getTechLv('forge_cap') * 1500}</b> · 步數 <b>-${getTechLv('build_cost') * 10}%</b> · 傷害 <b>+${getTechLv('combat_core') * 12}%</b> · HP <b>+${getTechLv('combat_core') * 15}%</b> · 掃描 <b>${Math.max(8, 20 - getTechLv('radar_amp') * 4)}⚡</b> · 駐點 <b>${getTechLv('outpost_base')}</b>${getTechLv('step_overflow') > 0 ? ' · <b style="color:#c77dff">超頻轉化ON</b>' : ''}
        </div>
        <button class="px-btn" id="btn-reset-tech" style="flex-shrink:0;padding:2px 6px;font-size:9px">↺ 重置</button>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
        <div style="font-size:10.5px;font-weight:bold;color:var(--cyan)">升級任務（Lv.${State.techLevel} → Lv.${State.techLevel + 1}）</div>
        <button class="px-btn ${readyToPromote ? 'primary' : ''}" id="btn-promote-tech" style="padding:3px 8px;font-size:9.5px" ${readyToPromote ? '' : 'disabled'}>晉升 (+2 科技點)</button>
      </div>
      <div class="tech-missions">${missionsHtml}</div>
    `;

  // 繪製樹狀連線 SVG
  const drawLinks = () => {
    const wrap = container.querySelector('#tech-tree-wrap');
    const svg = container.querySelector('#tech-svg-lines');
    if (!wrap || !svg) return;
    const wr = wrap.getBoundingClientRect();
    if (!wr.width || !wr.height) return;
    svg.setAttribute('viewBox', `0 0 ${wr.width} ${wr.height}`);
    let paths = '';
    for (const td of TECH_DEFS) {
      const childEl = wrap.querySelector(`[data-node-id="${td.id}"]`);
      const parents = td.reqAny2 || td.req;
      if (!childEl || !parents) continue;
      const cr = childEl.getBoundingClientRect();
      const cx = cr.left - wr.left + cr.width / 2;
      const cy = cr.top - wr.top;
      for (const rid of parents) {
        const parentEl = wrap.querySelector(`[data-node-id="${rid}"]`);
        const parent = TECH_BY_ID[rid];
        if (!parentEl || !parent) continue;
        const pr = parentEl.getBoundingClientRect();
        const px = pr.left - wr.left + pr.width / 2;
        const py = pr.bottom - wr.top;
        const midY = (py + cy) / 2;
        const pMax = getTechLv(rid) >= parent.max;
        const cMax = getTechLv(td.id) >= td.max;
        const stroke = cMax ? '#38f28d' : (pMax ? '#00e5ff' : '#2f466b');
        const dash = pMax ? '' : 'stroke-dasharray="4 3"';
        paths += `<path d="M ${px} ${py} L ${px} ${midY} L ${cx} ${midY} L ${cx} ${cy}" fill="none" stroke="${stroke}" stroke-width="${pMax ? 2.5 : 1.5}" ${dash}/>`;
      }
    }
    svg.innerHTML = paths;
  };
  requestAnimationFrame(drawLinks);

  const devBtn = container.querySelector('#btn-dev-techlv');
  if (devBtn) {
    devBtn.addEventListener('click', () => {
      SFX.unlock();
      State.techLevel += 1;
      State.techPoints += 2;
      SFX.build();
      toast(`🔬 [測試] 科技等級升至 Lv.${State.techLevel}（+2 科技點）`, 'success');
      renderHangar();
    });
  }

  const resetBtn = container.querySelector('#btn-reset-tech');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      SFX.unlock();
      let refund = 0;
      for (const td of TECH_DEFS) {
        refund += getTechLv(td.id);
        State.tech[td.id] = 0;
      }
      if (refund === 0) {
        toast('目前尚未點亮任何科技節點', 'info');
        return;
      }
      State.techPoints += refund;
      SFX.pickup();
      toast(`↺ 已重置科技配點，退還 ${refund} 科技點`, 'success');
      updateTopHUD();
      Hooks.updateMapHUD();
      renderHangar();
      Hooks.scheduleAutoSave('tech_reset');
    });
  }

  const promoteBtn = container.querySelector('#btn-promote-tech');
  if (promoteBtn) {
    promoteBtn.addEventListener('click', () => {
      SFX.unlock();
      if (!isTechLevelUpReady()) return;
      State.techLevel += 1;
      State.techPoints += 2;
      SFX.build();
      toast(`🔬 晉升成功！科技等級升至 Lv.${State.techLevel}，獲得 +2 科技點`, 'success');
      renderHangar();
      Hooks.scheduleAutoSave('tech_promote');
    });
  }

  container.querySelectorAll<HTMLButtonElement>('[data-tech]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const td = btn.dataset.tech ? TECH_BY_ID[btn.dataset.tech] : null;
      if (!td) return;
      if (!isTechUnlocked(td)) {
        SFX.err();
        toast('前置科技未點滿！', 'danger');
        return;
      }
      const lv = getTechLv(td.id);
      if (lv >= td.max) return;
      if (State.techPoints < 1) {
        SFX.err();
        toast('科技點不足！提升科技等級可獲 +2 點', 'danger');
        return;
      }
      State.techPoints -= 1;
      State.tech[td.id] = lv + 1;
      SFX.build();
      if (td.id === 'outpost_base') {
        toast(`🏰 星域駐點建設 Lv.${lv + 1}！駐點上限增至 ${lv + 1} 個，可前往星圖建立 2×2 專屬基地`, 'loot');
      } else {
        const maxedMsg = (lv + 1 >= td.max) ? '（已滿級，可解鎖下一階段！）' : '';
        toast(`🔬 ${td.name} 升至 Lv.${lv + 1}${maxedMsg}`, 'success');
      }
      updateTopHUD();
      Hooks.updateMapHUD();
      renderHangar();
      Hooks.scheduleAutoSave('tech_upgrade');
    });
  });
}

function renderHangarCrew(container: HTMLElement): void {
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const poolFull = State.crewPool.length >= CREW_POOL_MAX;
  const statusTxt = poolFull
    ? `<span style="color:var(--amber)">已滿額 (${State.crewPool.length}/${CREW_POOL_MAX}) 暫停招募</span>`
    : `下次招募：<b id="crew-recruit-timer" style="color:var(--cyan)">${fmtSec(State.recruitSecLeft)}</b>（${State.crewPool.length}/${CREW_POOL_MAX}）`;

  const poolHtml = State.crewPool.length === 0
    ? `<div class="ok-box" style="flex-shrink:0;font-size:10px;color:var(--text-dim)">候補名單目前為空，每 10 分鐘自動招募一位新成員。</div>`
    : State.crewPool.map(cr => {
        const rm = CREW_RANK_META[cr.rank];
        const role = CREW_ROLE_META[cr.role];
        return `
            <div class="crew-pool-card ${cr.rank === 'legendary' ? 'legendary-card' : ''}" style="border-color:${rm.color}">
              <div class="crew-pool-top">
                <canvas class="crew-avatar pixelated" width="48" height="48" data-avatar="${cr.id}"></canvas>
                <div style="flex:1;min-width:0">
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                    <b style="color:#fff;font-size:11px">${cr.name}</b><span style="font-size:9.5px;color:${cr.gender === 'female' ? '#ff8cb8' : '#7ec8ff'}">${cr.gender === 'female' ? '♀' : '♂'}</span>
                    <span class="crew-badge" style="color:${rm.color}">${cr.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                    <span class="crew-badge" style="color:var(--cyan)">${role.label}（${role.short}）</span>
                  </div>
                  <div class="sbar-grid cols-3" style="margin-top:3px">
                    ${renderStatBar('攻', cr.atk, 26, '#ff5c7a', '+' + cr.atk + '%')}
                    ${renderStatBar('防', cr.def, 26, '#38f28d', '+' + cr.def + '%')}
                    ${renderStatBar('速', cr.spd, 26, '#00e5ff', '+' + cr.spd + '%')}
                  </div>
                  <div class="crew-meta-line" style="margin-top:2px">${cr.rank === 'legendary' && cr.skill2
                    ? `<span class="legend-skill-tag">✦ ${cr.skill.name}（${cr.skill.desc}）</span><span class="legend-skill-tag">✦ ${cr.skill2.name}（${cr.skill2.desc}）</span>`
                    : `技能：<span style="color:#ffd166">${cr.skill.name}</span>（${cr.skill.desc}）`}</div>
                </div>
              </div>
              <div class="crew-actions">
                <button class="px-btn primary" data-hire="${cr.id}" style="flex:1;padding:4px;font-size:10px">加入艦隊</button>
                <button class="px-btn" data-dismiss="${cr.id}" style="flex:1;padding:4px;font-size:10px">放棄</button>
              </div>
            </div>`;
      }).join('');

  const crFilter = State.crewRoleFilter || 'all';
  const crSort = State.crewSort || 'rank_desc';
  const rankOrd: Record<string, number> = { legendary: 0, epic: 1, rare: 2, common: 3 };
  const filteredRoster = State.crew.filter(cr => {
    if (crFilter === 'idle') return !cr.assignedUnitId;
    if (crFilter === 'all') return true;
    return cr.role === crFilter;
  }).sort((a, b) => {
    if (crSort === 'atk_desc') return (b.atk || 0) - (a.atk || 0);
    if (crSort === 'def_desc') return (b.def || 0) - (a.def || 0);
    if (crSort === 'spd_desc') return (b.spd || 0) - (a.spd || 0);
    return (rankOrd[a.rank] ?? 9) - (rankOrd[b.rank] ?? 9);
  });
  const rosterHtml = filteredRoster.map(cr => {
    const rm = CREW_RANK_META[cr.rank] || CREW_RANK_META.common;
    const role = CREW_ROLE_META[cr.role] || CREW_ROLE_META.crew;
    const assignedUnit = allUnits.find(u => u.id === cr.assignedUnitId);
    const isMatch = assignedUnit && assignedUnit.cls === role.matchCls;
    const optionsHtml = [`<option value="">— 未指派（待命） —</option>`].concat(
      allUnits.map(u => {
        const clsLabel = u.cls === 'capital' ? '主艦' : (u.cls === 'escort' ? '副艦' : '機械人');
        const curPilot = getUnitPilot(u.id);
        const occ = (curPilot && curPilot.id !== cr.id) ? ` [目前:${curPilot.name}]` : '';
        return `<option value="${u.id}" ${cr.assignedUnitId === u.id ? 'selected' : ''}>[${clsLabel}] ${u.name}${occ}</option>`;
      })
    ).join('');
    return `
        <div class="crew-pool-card ${cr.rank === 'legendary' ? 'legendary-card' : ''}" style="border-left:4px solid ${rm.color}">
          <div class="crew-pool-top">
            <canvas class="crew-avatar pixelated" width="48" height="48" data-avatar="${cr.id}"></canvas>
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                <b style="color:#fff;font-size:11px">${cr.name}</b><span style="font-size:9.5px;color:${cr.gender === 'female' ? '#ff8cb8' : '#7ec8ff'}">${cr.gender === 'female' ? '♀' : '♂'}</span>
                <span class="crew-badge" style="color:${rm.color}">${cr.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                <span class="crew-badge" style="color:var(--cyan)">${role.label}</span>
                ${isMatch ? `<span style="color:#38f28d;font-size:9px">✓ 適性+15%</span>` : ''}
              </div>
              <div class="sbar-grid cols-3" style="margin-top:3px">
                    ${renderStatBar('攻', cr.atk, 26, '#ff5c7a', '+' + cr.atk + '%')}
                    ${renderStatBar('防', cr.def, 26, '#38f28d', '+' + cr.def + '%')}
                    ${renderStatBar('速', cr.spd, 26, '#00e5ff', '+' + cr.spd + '%')}
                  </div>
                  <div class="crew-meta-line" style="margin-top:2px">${cr.rank === 'legendary' && cr.skill2
                    ? `<span class="legend-skill-tag">✦ ${cr.skill.name}（${cr.skill.desc}）</span><span class="legend-skill-tag">✦ ${cr.skill2.name}（${cr.skill2.desc}）</span>`
                    : `技能：<span style="color:#ffd166">${cr.skill.name}</span>（${cr.skill.desc}）`}</div>
            </div>
          </div>
          <div class="crew-actions">
            <span style="font-size:9.5px;color:var(--text-dim);flex-shrink:0">駐艦：</span>
            <select data-assign="${cr.id}">${optionsHtml}</select>
          </div>
        </div>`;
  }).join('');

  const unmannedCnt = allUnits.filter(u => !getUnitPilot(u.id)).length;
  container.innerHTML = `
      <div class="tech-header">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <div>在編 <b style="color:#fff">${State.crew.length}</b> 人${unmannedCnt > 0 ? ` · <span style="color:#ff5c7a">缺員 ${unmannedCnt} 艦</span>` : ` · <span style="color:#38f28d">全艦滿編</span>`}</div>
          <button class="px-btn" id="btn-dev-recruit" style="padding:2px 6px;font-size:9px">⏩ 立即招募(測)</button>
        </div>
        <div style="font-size:9.5px;color:var(--text-dim);margin-top:4px">${statusTxt}</div>
      </div>

      <div style="flex-shrink:0;font-size:10.5px;font-weight:bold;color:var(--amber)">候補人員名單（最多 ${CREW_POOL_MAX} 人）</div>
      ${poolHtml}

      <div style="flex-shrink:0;font-size:10.5px;font-weight:bold;color:var(--cyan);margin-top:4px">在編艦隊人員（每單位需至少 1 人操作）</div>
      <div class="filter-sort-row">
        <select id="crew-role-sel">
          <option value="all" ${crFilter === 'all' ? 'selected' : ''}>篩選：全部人員</option>
          <option value="captain" ${crFilter === 'captain' ? 'selected' : ''}>篩選：艦長（主艦適性）</option>
          <option value="crew" ${crFilter === 'crew' ? 'selected' : ''}>篩選：船員（副艦適性）</option>
          <option value="pilot" ${crFilter === 'pilot' ? 'selected' : ''}>篩選：駕駛員（機械人）</option>
          <option value="idle" ${crFilter === 'idle' ? 'selected' : ''}>篩選：僅未指派</option>
        </select>
        <select id="crew-sort-sel">
          <option value="rank_desc" ${crSort === 'rank_desc' ? 'selected' : ''}>排序：階級高→低</option>
          <option value="atk_desc" ${crSort === 'atk_desc' ? 'selected' : ''}>排序：攻擊高→低</option>
          <option value="def_desc" ${crSort === 'def_desc' ? 'selected' : ''}>排序：防禦高→低</option>
          <option value="spd_desc" ${crSort === 'spd_desc' ? 'selected' : ''}>排序：速度高→低</option>
        </select>
      </div>
      ${rosterHtml || '<div class="ok-box" style="flex-shrink:0;font-size:10px;color:var(--text-dim)">此篩選條件下暫無人員。</div>'}
    `;

  container.querySelectorAll<HTMLCanvasElement>('canvas[data-avatar]').forEach(cv => {
    const cr = State.crew.find(c => c.id === cv.dataset.avatar) || State.crewPool.find(c => c.id === cv.dataset.avatar);
    if (cr) drawCrewAvatarToCanvas(cv, cr);
  });

  const crRoleSel = container.querySelector<HTMLSelectElement>('#crew-role-sel');
  if (crRoleSel) crRoleSel.addEventListener('change', () => { State.crewRoleFilter = crRoleSel.value; renderHangar(); });
  const crSortSel = container.querySelector<HTMLSelectElement>('#crew-sort-sel');
  if (crSortSel) crSortSel.addEventListener('change', () => { State.crewSort = crSortSel.value; renderHangar(); });

  const devBtn = container.querySelector('#btn-dev-recruit');
  if (devBtn) {
    devBtn.addEventListener('click', () => {
      SFX.unlock();
      addCrewCandidate('測試招募');
    });
  }

  container.querySelectorAll<HTMLButtonElement>('[data-hire]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const idx = State.crewPool.findIndex(c => c.id === btn.dataset.hire);
      if (idx < 0) return;
      const cand = State.crewPool.splice(idx, 1)[0];
      State.crew.push(cand);
      const freeU = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot].find(u => !getUnitPilot(u.id));
      if (freeU) cand.assignedUnitId = freeU.id;
      SFX.build();
      toast(`✓ ${cand.name} 已加入艦隊${freeU ? `，並自動駐艦 ${freeU.name}` : ''}`, 'success');
      renderCrewPortraits();
      renderHangar();
      Hooks.scheduleAutoSave('crew_hire');
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-dismiss]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const idx = State.crewPool.findIndex(c => c.id === btn.dataset.dismiss);
      if (idx < 0) return;
      const cand = State.crewPool.splice(idx, 1)[0];
      toast(`已放棄候補人員 ${cand.name}`, 'info');
      renderHangar();
      Hooks.scheduleAutoSave('crew_dismiss');
    });
  });

  container.querySelectorAll<HTMLSelectElement>('[data-assign]').forEach(sel => {
    sel.addEventListener('change', () => {
      SFX.unlock();
      const cr = State.crew.find(c => c.id === sel.dataset.assign);
      if (!cr) return;
      const uid = sel.value || null;
      if (uid) {
        State.crew.forEach(other => {
          if (other.id !== cr.id && other.assignedUnitId === uid) other.assignedUnitId = null;
        });
      }
      cr.assignedUnitId = uid;
      SFX.click();
      renderHangar();
      Hooks.scheduleAutoSave('crew_assign');
    });
  });
}

function renderHangarInv(container: HTMLElement): void {
  const f = State.invFilter;
  const sf = State.invSlotFilter || 'all';
  const so = State.invSort || 'rarity_desc';
  const ord: Record<string, number> = { epic: 0, rare: 1, uncommon: 2, common: 3 };

  const entries = Object.entries(State.inventory)
    .map(([id, qty]) => ({ part: PART_BY_ID[id], qty }))
    .filter(e => e.part && e.qty > 0)
    .filter(e => f === 'all' || e.part.category === f)
    .filter(e => sf === 'all' || e.part.slot === sf)
    .sort((a, b) => {
      if (so === 'rarity_asc') return ord[b.part.rarity] - ord[a.part.rarity];
      if (so === 'qty_desc') return b.qty - a.qty;
      if (so === 'slot') {
        const d = (SLOT_ORDER_MAP[a.part.slot] ?? 99) - (SLOT_ORDER_MAP[b.part.slot] ?? 99);
        return d !== 0 ? d : ord[a.part.rarity] - ord[b.part.rarity];
      }
      return ord[a.part.rarity] - ord[b.part.rarity];
    });

  const slotOpts = ([['all', '全部種類']] as Array<[string, string]>).concat(Object.entries(SLOT_LABEL_MAP))
    .map(([k, v]) => `<option value="${k}" ${sf === k ? 'selected' : ''}>${v}</option>`).join('');

  container.innerHTML = `
      <div class="inv-filter">
        <button class="px-btn ${f === 'all' ? 'primary' : ''}" data-if="all">全部</button>
        <button class="px-btn ${f === 'ship' ? 'primary' : ''}" data-if="ship">艦艇</button>
        <button class="px-btn ${f === 'bot' ? 'primary' : ''}" data-if="bot">機械人</button>
        <button class="px-btn amber" id="inv-grant-demo" style="margin-left:auto">🎁 測試補給</button>
      </div>
      <div class="filter-sort-row">
        <select id="inv-slot-sel">${slotOpts}</select>
        <select id="inv-sort-sel">
          <option value="rarity_desc" ${so === 'rarity_desc' ? 'selected' : ''}>排序：稀有度高→低</option>
          <option value="rarity_asc" ${so === 'rarity_asc' ? 'selected' : ''}>排序：稀有度低→高</option>
          <option value="slot" ${so === 'slot' ? 'selected' : ''}>排序：按種類分組</option>
          <option value="qty_desc" ${so === 'qty_desc' ? 'selected' : ''}>排序：數量多→少</option>
        </select>
      </div>
      ${entries.map(({ part, qty }) => {
        const rm = RARITY_META[part.rarity];
        const pwr = part.powerDelta >= 0 ? `+${part.powerDelta}⚡` : `${part.powerDelta}⚡`;
        const catTxt = part.category === 'ship' ? '艦艇' : '機械人';
        const slotTxt = SLOT_LABEL_MAP[part.slot] || part.slot;
        const isLeg = part.rarity === 'epic';
        const legSkills = getPartLegendSkills(part);
        return `
          <div class="inv-item ${isLeg ? 'legendary-card' : ''}" style="border-left-color:${rm.color}">
            <div>
              <div class="inv-name" style="color:${rm.color}">
                <span class="slot-type-badge">${catTxt}·${slotTxt}</span>${isLeg ? '★ ' : ''}[${rm.label}] ${part.name}
              </div>
              <div class="inv-stats">${describePartShort(part)} · ${pwr}</div>
              ${legSkills.length ? `<div>${legSkills.map(s => `<span class="legend-skill-tag">✦ ${s}</span>`).join('')}</div>` : ''}
            </div>
            <div class="inv-qty">×${qty}</div>
          </div>`;
      }).join('') || '<div class="ok-box">此篩選條件下暫無部件。</div>'}
    `;

  container.querySelectorAll<HTMLButtonElement>('[data-if]').forEach(btn => {
    btn.addEventListener('click', () => { State.invFilter = btn.dataset.if || 'all'; renderHangar(); });
  });
  const slotSel = container.querySelector<HTMLSelectElement>('#inv-slot-sel');
  if (slotSel) slotSel.addEventListener('change', () => { State.invSlotFilter = slotSel.value; renderHangar(); });
  const sortSel = container.querySelector<HTMLSelectElement>('#inv-sort-sel');
  if (sortSel) sortSel.addEventListener('change', () => { State.invSort = sortSel.value; renderHangar(); });
  document.getElementById('inv-grant-demo')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.pickup();
    for (let i = 0; i < 4; i++) addPart(rollRandomPart(true).id, 1);
    State.metal += 120; State.energy += 90;
    toast('已空投補給：+120金屬 +90能量 +4件隨機部件', 'loot');
    updateTopHUD();
    renderHangar();
  });
}

function drawPreviewUnit(unit: SpriteUnitLike): void {
  const cv = document.getElementById('unit-preview-canvas') as HTMLCanvasElement | null;
  if (!cv) return;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width, H = cv.height;
  ctx.imageSmoothingEnabled = true;

  // 分層深空底色 + 中心聚光
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.52, 8, W * 0.5, H * 0.52, W * 0.65);
  bg.addColorStop(0, '#10254a');
  bg.addColorStop(0.58, '#071228');
  bg.addColorStop(1, '#030712');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 45° 斜視全息格線底座
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 229, 255, 0.14)';
  ctx.lineWidth = 1;
  const baseY = H * 0.64;
  for (let i = -4; i <= 4; i++) {
    ctx.beginPath();
    ctx.moveTo(W * 0.5 + i * 28, baseY - 38);
    ctx.lineTo(W * 0.5 + i * 44, H + 6);
    ctx.stroke();
  }
  for (let r = 0; r < 4; r++) {
    const gy = baseY - 22 + r * 22;
    ctx.beginPath();
    ctx.moveTo(12, gy);
    ctx.lineTo(W - 12, gy);
    ctx.stroke();
  }
  ctx.restore();

  // 角落星點與掃描框角標
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  [[20, 24], [52, 140], [184, 32], [200, 132], [152, 20], [36, 104], [172, 88]].forEach(([sx, sy]) => {
    ctx.fillRect(sx, sy, 2, 2);
  });
  ctx.fillStyle = 'rgba(0,229,255,0.6)';
  ctx.fillRect(4, 4, 12, 2); ctx.fillRect(4, 4, 2, 12);
  ctx.fillRect(W - 16, 4, 12, 2); ctx.fillRect(W - 6, 4, 2, 12);
  ctx.fillRect(4, H - 6, 12, 2); ctx.fillRect(4, H - 16, 2, 12);
  ctx.fillRect(W - 16, H - 6, 12, 2); ctx.fillRect(W - 6, H - 16, 2, 12);

  // 單位底部微光
  const glow = ctx.createRadialGradient(W * 0.5, H * 0.62, 4, W * 0.5, H * 0.62, 68);
  glow.addColorStop(0, unit.cls === 'capital' ? 'rgba(0,229,255,0.22)' : 'rgba(56,242,141,0.20)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 以 3/4 斜視立體角度繪製艦艇／機械人（即時呈現所有換裝部件造型）
  const sc = unit.cls === 'capital' ? 2.55 : (unit.cls === 'escort' ? 3.2 : 3.4);
  drawUnit3D(ctx, W * 0.5, H * 0.62, unit, 'ally', {
    pitch: 38,
    yaw: 0,
    heading: -0.45,
    scale: sc,
    perspectiveD: 420,
    t: 1.2,
    hover: unit.cls === 'bot' ? 3.5 : 6.0,
    showShadow: true,
    detail: 'high',
    strokeWidth: 0.9,
  });
}
