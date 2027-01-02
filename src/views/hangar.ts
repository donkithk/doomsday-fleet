import {
  CRYSTAL_BY_ID,
  CRYSTAL_CATALOG,
  CRYSTAL_UNSOCKET_COST,
  formatSocketText,
  renderCrystalIconHtml,
  renderSocketPipsHtml,
  rollRandomCrystal
} from '../data/crystals';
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
  CREW_PERSONALITY_META,
  CREW_POOL_MAX,
  CREW_RANK_META,
  CREW_ROLE_META,
  CREW_STAT_BAR_SCALE,
  addCrewCandidate,
  autoAssignIdleCrew,
  drawCrewAvatarToCanvas,
  ensureCrewTraits,
  getUnitPilot,
  renderCrewPortraits
} from '../systems/crew';
import { TECH_ICON_MAP, gameIconHtml } from '../systems/icons';
import { drawUnit3D } from '../systems/models3d';
import { SFX } from '../systems/sfx';
import {
  DEFAULT_FLEET_NAME,
  FORGE_COST_STEPS,
  Hooks,
  State,
  addCrystal,
  addPart,
  addPartInstance,
  addWalkingSteps,
  allocJobId,
  checkAutoTechLevelUp,
  computeUnitStats,
  consumePart,
  consumePartInstanceByUid,
  createUnit,
  ensureLoadOutMeta,
  fmtSec,
  getBuildTimeSec,
  getCrewLimit,
  getFleetLimit,
  getForgeCostSteps,
  getForgeStepCap,
  getRefitCostSteps,
  getTechLv,
  isTechLevelUpReady,
  isTechUnlocked,
  socketCrystal,
  unsocketCrystal
} from '../systems/state';
import { getUnitStatCaps, renderPotentialStatBar, renderStatBar, toast, updateTopHUD } from '../systems/ui';
import type { LoadOut, LoadOutMeta, Part, PartInstance, SlotKey, SpriteUnitLike, UnitClass } from '../types';

/* =========================================================
 * 7. 船塢 / 機庫模組化組裝介面 (Shipyard & Hangar)
 * ========================================================= */
const RARITY_ORDER: Record<string, number> = { epic: 0, rare: 1, uncommon: 2, common: 3 };
let refitClassFilter: 'all' | UnitClass = 'all';

function matchesSlotForClass(p: Part, cls: UnitClass, slot: SlotKey): boolean {
  if (cls === 'bot') return p.category === 'bot' && p.slot === slot;
  if (slot === 'hull') return p.category === 'ship' && p.slot === 'hull' && p.shipClass === cls;
  return p.category === 'ship' && p.slot === slot;
}

function describeInstanceCrystals(inst?: PartInstance | null): string {
  if (!inst || inst.sockets <= 0) return '';
  const items: string[] = [];
  for (const cid of inst.crystals) {
    const cry = cid ? CRYSTAL_BY_ID[cid] : null;
    if (cry) {
      items.push(`<span style="color:${cry.color}">◆${cry.name}(${cry.desc})</span>`);
    }
  }
  return items.join(' · ');
}

interface SelectInstanceOption {
  uid: string;
  part: Part;
  inst: PartInstance;
  count: number;
}

function buildSelectOptionsForSlot(
  cls: UnitClass,
  slot: SlotKey,
  filterFn?: (inst: PartInstance, part: Part) => boolean
): SelectInstanceOption[] {
  const zeroGroups = new Map<string, SelectInstanceOption>();
  const socketedList: SelectInstanceOption[] = [];

  for (const inst of State.partInstances) {
    const part = PART_BY_ID[inst.partId];
    if (!part || !matchesSlotForClass(part, cls, slot)) continue;
    if (filterFn && !filterFn(inst, part)) continue;
    if (inst.sockets > 0) {
      socketedList.push({ uid: inst.uid, part, inst, count: 1 });
    } else {
      const existing = zeroGroups.get(inst.partId);
      if (existing) existing.count += 1;
      else zeroGroups.set(inst.partId, { uid: inst.uid, part, inst, count: 1 });
    }
  }

  const combined = [...socketedList, ...Array.from(zeroGroups.values())];
  combined.sort((a, b) => {
    if (b.inst.sockets !== a.inst.sockets) return b.inst.sockets - a.inst.sockets;
    const fb = b.inst.crystals.filter(Boolean).length;
    const fa = a.inst.crystals.filter(Boolean).length;
    if (fb !== fa) return fb - fa;
    const ro = (RARITY_ORDER[a.part.rarity] ?? 9) - (RARITY_ORDER[b.part.rarity] ?? 9);
    if (ro !== 0) return ro;
    return a.part.name.localeCompare(b.part.name);
  });
  return combined;
}

function formatSelectOptionLabel(opt: SelectInstanceOption): string {
  const rMeta = RARITY_META[opt.part.rarity];
  const pwr = opt.part.powerDelta >= 0 ? `+${opt.part.powerDelta}⚡` : `${opt.part.powerDelta}⚡`;
  const sk = formatSocketText(opt.inst);
  const qtyTxt = opt.inst.sockets > 0 ? '' : ` ×${opt.count}`;
  return `[${rMeta.label}] ${opt.part.name}${sk ? ` ${sk}` : ''} (${pwr})${qtyTxt}`;
}

function getDraftLoadOutMeta(cls: UnitClass): LoadOutMeta {
  const slots = getSlotsForClass(cls);
  const meta: LoadOutMeta = {};
  for (const s of slots) {
    const pid = State.buildDraft[s.key];
    if (!pid) continue;
    const uid = State.buildDraftUids[s.key];
    let inst = uid ? State.partInstances.find(x => x.uid === uid && x.partId === pid) : undefined;
    if (!inst) {
      inst = State.partInstances.find(x => x.partId === pid);
      if (inst) State.buildDraftUids[s.key] = inst.uid;
    }
    if (inst) meta[s.key] = inst;
  }
  return meta;
}

export function initDraftForClass(cls: UnitClass): void {
  State.buildClass = cls;
  const slots = getSlotsForClass(cls);
  const draft: LoadOut = {};
  const draftUids: Partial<Record<SlotKey, string>> = {};
  for (const s of slots) {
    // 自動預選倉庫內第一個可用的必須部件（保留實例 UID）
    const candidates = PART_CATALOG.filter(p => matchesSlotForClass(p, cls, s.key))
      .filter(p => (State.inventory[p.id] || 0) > 0);
    if (s.required && candidates.length) {
      const pickedPart = candidates[0];
      // 預選優先取 0 槽實例，避免自動消耗多槽稀有機件（玩家可自行在下拉選單挑選多槽件）
      const inst = State.partInstances.find(x => x.partId === pickedPart.id && x.sockets === 0)
        || State.partInstances.find(x => x.partId === pickedPart.id);
      draft[s.key] = pickedPart.id;
      if (inst) draftUids[s.key] = inst.uid;
    } else {
      draft[s.key] = '';
    }
  }
  State.buildDraft = draft;
  State.buildDraftUids = draftUids;
}

function calcMaxBatchBuildable(cls: UnitClass, draft: LoadOut): number {
  const slots = getSlotsForClass(cls);
  const stats = computeUnitStats(cls, draft, getDraftLoadOutMeta(cls));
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
              <span>開發進度 ${pct}%</span>
              <span>完工後自動編入艦隊</span>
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
        const newU = createUnit(job.cls, job.name, job.loadOut, job.loadOutMeta);
        State.fleet[job.cls].push(newU);
        const assigned = autoAssignIdleCrew(newU);
        SFX.build();
        toast(`🎉 建造完成！${job.name} 已編入艦隊${assigned ? `（指派 ${assigned.name}）` : '（⚠ 無閒置人員）'}`, assigned ? 'success' : 'loot');
        const clsLabel = job.cls === 'capital' ? '主力艦' : (job.cls === 'escort' ? '護衛艦' : '機械人');
        Hooks.showCelebrateModal({
          kicker: 'UNIT COMMISSIONED!',
          title: `${clsLabel}建造完成！`,
          subtitle: `${job.name} 已正式編入艦隊`,
          detailHtml: `<div style="color:#38f28d;font-weight:700">✓ 已入列「${State.fleetName || DEFAULT_FLEET_NAME}」</div><div style="color:#b7d7ff;font-size:10px">${assigned ? `👨‍🚀 已自動指派艦長／人員：<b>${assigned.name}</b>` : '⚠ 目前無閒置人員，可前往「人員」分頁手動指派。'}</div>`,
          btnLabel: '🚀 檢閱新單位'
        });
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
  const draftMeta = getDraftLoadOutMeta(cls);
  const stats = computeUnitStats(cls, State.buildDraft, draftMeta);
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
    const opts = buildSelectOptionsForSlot(cls, s.key);
    const curPid = State.buildDraft[s.key] || '';
    const curPart = curPid ? PART_BY_ID[curPid] : null;
    const curInst = draftMeta[s.key] || null;
    const curVal = curInst
      ? (opts.find(o => o.uid === curInst.uid)?.uid || opts.find(o => o.part.id === curPid && o.inst.sockets === 0)?.uid || '')
      : '';
    const missing = s.required && !curPart;

    const optionsHtml = `<option value="">${s.required ? '— 請選擇必須部件 —' : '（不裝配）'}</option>` +
      opts.map(opt => `<option value="${opt.uid}" ${opt.uid === curVal ? 'selected' : ''}>${formatSelectOptionLabel(opt)}</option>`).join('');

    const cryDesc = describeInstanceCrystals(curInst);
    return `
        <div class="slot-row ${missing ? 'req-missing' : ''}">
          <div class="slot-head">
            <span>${s.label} ${renderSocketPipsHtml(curInst)}</span>
            <span class="badge ${s.required ? 'badge-req' : 'badge-opt'}">${s.required ? '必須 REQ' : '選配 OPT'}</span>
          </div>
          <select class="slot-select" data-slot="${s.key}">${optionsHtml}</select>
          <div class="slot-hint">
            <span>${opts.length ? `倉庫可用：${opts.length} 項` : '倉庫暫無此類部件（請探索掉落）'}</span>
            <span style="color:${curPart ? RARITY_META[curPart.rarity].color : '#7c97be'}">${curPart ? describePartShort(curPart) : ''}</span>
          </div>
          ${cryDesc ? `<div style="font-size:9.5px;margin-top:2px">${cryDesc}</div>` : ''}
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
      const inst = sel.value ? State.partInstances.find(x => x.uid === sel.value) : undefined;
      State.buildDraft[slot] = inst ? inst.partId : '';
      if (inst) State.buildDraftUids[slot] = inst.uid;
      else delete State.buildDraftUids[slot];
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
    const queuedNow = State.buildQueue.filter(j => j.cls === cls).length;
    if (State.fleet[cls].length + queuedNow >= getFleetLimit(cls)) break;
    const stats = computeUnitStats(cls, draft, i === 0 ? getDraftLoadOutMeta(cls) : undefined);
    if (stats.missingRequired.length || stats.powerOver) break;
    const slots = getSlotsForClass(cls);
    // 驗證庫存足夠
    let ok = true;
    for (const s of slots) {
      const pid = draft[s.key];
      if (pid && (State.inventory[pid] || 0) < 1) { ok = false; break; }
    }
    if (!ok) break;
    const jobMeta: LoadOutMeta = {};
    for (const s of slots) {
      const pid = draft[s.key];
      if (!pid) continue;
      let consumed: PartInstance | null = null;
      if (i === 0 && State.buildDraftUids[s.key]) {
        const candidate = State.partInstances.find(x => x.uid === State.buildDraftUids[s.key] && x.partId === pid);
        if (candidate) consumed = consumePartInstanceByUid(candidate.uid);
      }
      if (!consumed) {
        const res = consumePart(pid, 1);
        consumed = res ? res[0] : null;
      }
      if (consumed) jobMeta[s.key] = consumed;
    }
    const queuedSame = State.buildQueue.filter(j => j.cls === cls).length;
    const num = State.fleet[cls].length + queuedSame + 1;
    const tSec = getBuildTimeSec(cls);
    State.buildQueue.push({
      id: allocJobId(),
      cls,
      name: `${prefix} ${num}`,
      loadOut: { ...draft },
      loadOutMeta: jobMeta,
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
    editing.loadOutMeta = ensureLoadOutMeta(editing.loadOut, editing.loadOutMeta);
    const slots = getSlotsForClass(editing.cls);
    const baseStats = computeUnitStats(editing.cls, editing.loadOut, editing.loadOutMeta);
    const rawPv = (State.refitPreview && (State.refitPreview.partUid || State.refitPreview.partId)) ? State.refitPreview : null;
    const pvInst = rawPv
      ? (rawPv.partUid
        ? State.partInstances.find(x => x.uid === rawPv.partUid)
        : State.partInstances.find(x => x.partId === rawPv.partId))
      : undefined;
    const pv = (rawPv && pvInst) ? rawPv : null;
    const previewLoad: LoadOut = (pv && pvInst) ? { ...editing.loadOut, [pv.slot]: pvInst.partId } : editing.loadOut;
    const previewMeta: LoadOutMeta = (pv && pvInst) ? { ...editing.loadOutMeta, [pv.slot]: pvInst } : editing.loadOutMeta;
    const nextStats = computeUnitStats(editing.cls, previewLoad, previewMeta);
    const powerColor = nextStats.powerOver ? '#ff3b5c' : '#38f28d';

    const slotRows = slots.map(s => {
      const curPid = editing.loadOut[s.key] || '';
      const curPart = curPid ? PART_BY_ID[curPid] : null;
      const curInst = editing.loadOutMeta?.[s.key] || null;
      const isPreviewSlot = !!(pv && pv.slot === s.key);
      const selUid = isPreviewSlot && pvInst ? pvInst.uid : '';
      // 允許更換其他零件，或者同款但帶有凹槽嘅更好實例
      const avail = buildSelectOptionsForSlot(
        editing.cls,
        s.key,
        (inst) => inst.partId !== curPid || inst.sockets > 0
      );

      let inlineDiff = '';
      if (isPreviewSlot && pvInst) {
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

      const cryDesc = describeInstanceCrystals(curInst);
      return `
          <div class="slot-row ${isPreviewSlot ? 'previewing' : ''}">
            <div class="slot-head">
              <span>${s.label} ${renderSocketPipsHtml(curInst, { dataAttr: 'data-socket-slot', dataVal: s.key })}</span>
              ${curInst && curInst.sockets > 0 ? `<button class="px-btn primary socket-btn-mini" data-socket-slot="${s.key}">${gameIconHtml('crystal', 14)} 鑲嵌</button>` : ''}
            </div>
            <div style="font-size:10.5px;color:${curPart ? RARITY_META[curPart.rarity].color : '#7c97be'}">
              目前：${curPart ? `${curPart.name} (${describePartShort(curPart)})` : '空'}
            </div>
            ${cryDesc ? `<div style="font-size:9.5px;margin-top:1px">${cryDesc}</div>` : ''}
            ${avail.length ? `
              <div style="display:flex;gap:4px">
                <select class="slot-select refit-sel" data-slot="${s.key}">
                  <option value="">選擇部件預覽能力改動…</option>
                  ${avail.map(opt => `<option value="${opt.uid}" ${opt.uid === selUid ? 'selected' : ''}>${formatSelectOptionLabel(opt)}</option>`).join('')}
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
        <div class="unit-pilot-card ${(() => getUnitPilot(editing.id) ? 'has-pilot' : 'no-pilot')()}">
          ${(() => {
            const curPilot = getUnitPilot(editing.id);
            if (!curPilot) {
              return `
                <div class="unit-pilot-empty">
                  <div class="unit-pilot-title">駐艦駕駛員：<b style="color:#ff5c7a">⚠ 無人操作</b></div>
                  <div class="unit-pilot-sub">指派人員駐艦即可獲得攻／防／速與專屬技能加成</div>
                </div>
                <button type="button" id="unit-change-pilot-btn" class="px-btn amber unit-pilot-btn">指派駕駛員</button>
              `;
            }
            ensureCrewTraits(curPilot);
            const rm = CREW_RANK_META[curPilot.rank] || CREW_RANK_META.common;
            const role = CREW_ROLE_META[curPilot.role] || CREW_ROLE_META.crew;
            const pers = CREW_PERSONALITY_META[curPilot.personality || 'calm'];
            const isMatch = editing.cls === role.matchCls;
            return `
              <canvas class="crew-avatar pixelated" width="44" height="44" data-unit-pilot-avatar="${curPilot.id}"></canvas>
              <div class="unit-pilot-info">
                <div class="unit-pilot-title">
                  <b>${curPilot.name}</b>
                  <span class="crew-badge" style="color:${rm.color}">${curPilot.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                  <span class="crew-badge" style="color:var(--cyan)">${role.label}</span>
                  <span class="crew-pers-badge" style="color:${pers.color}" title="${pers.short}">性格：${pers.label}</span>
                  ${isMatch ? `<span style="color:#38f28d;font-size:10px;font-weight:700">✓ 適性+15%</span>` : ''}
                </div>
                <div class="unit-pilot-sub">攻+${curPilot.atk}/${curPilot.atkMax}% · 防+${curPilot.def}/${curPilot.defMax}% · 速+${curPilot.spd}/${curPilot.spdMax}% · <span style="color:${pers.color}">${pers.short}</span></div>
              </div>
              <button type="button" id="unit-change-pilot-btn" class="px-btn primary unit-pilot-btn">更換駕駛員</button>
            `;
          })()}
        </div>
        ${State.forgeSteps < getRefitCostSteps() ? `<div class="warn-box">⚠ 鍛造動能不足（目前 ${State.forgeSteps} 步，每次換裝需消耗 ${getRefitCostSteps()} 步），請行路累積或於建造頁領取測試步數！</div>` : ''}
        ${pv && nextStats.powerOver ? `<div class="warn-box">⚠ 換裝後總耗電（${nextStats.energyUse}）超過動力核心上限（${nextStats.energyCap}），請先升級反應堆！</div>` : ''}
        <div class="slot-list">${slotRows}</div>
      `;
    drawPreviewUnit({ cls: editing.cls, ...nextStats });

    const pilotAvatarCv = container.querySelector<HTMLCanvasElement>('canvas[data-unit-pilot-avatar]');
    if (pilotAvatarCv) {
      const p = State.crew.find(c => c.id === pilotAvatarCv.dataset.unitPilotAvatar);
      if (p) drawCrewAvatarToCanvas(pilotAvatarCv, p);
    }
    document.getElementById('unit-change-pilot-btn')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      openUnitPilotPickerModal(editing.id);
    });

    document.getElementById('refit-back')?.addEventListener('click', () => {
      State.refitUnitId = null;
      State.refitPreview = null;
      renderHangar();
    });
    container.querySelectorAll<HTMLButtonElement>('[data-socket-slot]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const slot = btn.dataset.socketSlot as SlotKey;
        const pipIdx = btn.dataset.pipIdx !== undefined ? Number(btn.dataset.pipIdx) : undefined;
        openCrystalModal({ kind: 'equipped', unitId: editing.id, slot }, pipIdx);
      });
    });
    container.querySelectorAll<HTMLSelectElement>('.refit-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const val = sel.value;
        const picked = val ? State.partInstances.find(x => x.uid === val) : undefined;
        State.refitPreview = picked
          ? { slot: sel.dataset.slot as SlotKey, partId: picked.partId, partUid: picked.uid }
          : null;
        renderHangar();
      });
    });
    container.querySelectorAll<HTMLButtonElement>('.refit-apply').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const slot = btn.dataset.slot as SlotKey;
        const sel = container.querySelector<HTMLSelectElement>(`.refit-sel[data-slot="${slot}"]`);
        const newUid = sel ? sel.value : '';
        if (!newUid) return;
        const targetInst = State.partInstances.find(x => x.uid === newUid);
        if (!targetInst) return;
        const newPid = targetInst.partId;
        const oldInst = editing.loadOutMeta?.[slot];
        const testLoad: LoadOut = { ...editing.loadOut, [slot]: newPid };
        const testMeta: LoadOutMeta = { ...(editing.loadOutMeta || {}), [slot]: targetInst };
        const testStats = computeUnitStats(editing.cls, testLoad, testMeta);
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
        const consumed = consumePartInstanceByUid(newUid);
        if (!consumed) return;
        State.forgeSteps -= refitCost;
        if (oldInst) addPartInstance(oldInst);
        editing.loadOut[slot] = newPid;
        if (!editing.loadOutMeta) editing.loadOutMeta = {};
        editing.loadOutMeta[slot] = consumed;
        State.refitPreview = null;
        SFX.build();
        updateTopHUD();
        const sk = formatSocketText(consumed);
        toast(`已消耗 ${refitCost} 步鍛造動能，換裝 ${PART_BY_ID[newPid].name}${sk ? ` ${sk}` : ''}`, 'success');
        renderHangar();
        Hooks.scheduleAutoSave('refit');
      });
    });
    return;
  }

  const filteredUnits = refitClassFilter === 'all'
    ? allUnits
    : allUnits.filter(u => u.cls === refitClassFilter);

  const unitRenderMap = new Map<string, SpriteUnitLike>();
  const tilesHtml = filteredUnits.map(u => {
    u.loadOutMeta = ensureLoadOutMeta(u.loadOut, u.loadOutMeta);
    const st = computeUnitStats(u.cls, u.loadOut, u.loadOutMeta);
    unitRenderMap.set(u.id, { cls: u.cls, ...st });
    let filledCry = 0;
    for (const inst of Object.values(u.loadOutMeta)) {
      if (!inst) continue;
      filledCry += inst.crystals.filter(Boolean).length;
    }
    const pilot = getUnitPilot(u.id);
    const badgeHtml = !pilot
      ? `<span style="color:#ff5c7a" title="無人操作">⚠</span>`
      : (filledCry > 0 ? `<span style="color:#c77dff;display:inline-flex;align-items:center;gap:1px">${gameIconHtml('crystal', 11)}${filledCry}</span>` : '');
    const clsTxt = u.cls === 'capital' ? '主' : (u.cls === 'escort' ? '副' : '機');
    const clsCol = u.cls === 'capital' ? 'var(--cyan)' : (u.cls === 'escort' ? 'var(--green)' : 'var(--amber)');
    const ratio = u.hpRatio === undefined ? 1 : u.hpRatio;
    const pct = Math.round(ratio * 100);
    const curHp = Math.round(st.hp * ratio);
    const barCol = ratio <= 0.005 ? '#ff3b5c' : (ratio < 0.6 ? '#ffbe3b' : '#38f28d');
    return `
        <button type="button" class="refit-unit-tile" data-edit="${u.id}" style="border-top-color:${clsCol}">
          <div class="refit-tile-head">
            <span class="refit-tile-cls" style="color:${clsCol}">${clsTxt}</span>
            ${badgeHtml}
          </div>
          <div class="refit-tile-canvas-wrap">
            <canvas class="refit-tile-canvas" width="140" height="112" data-unit-thumb="${u.id}"></canvas>
          </div>
          <div class="refit-tile-name" title="${u.name}">${u.name}</div>
          <div class="refit-tile-hp-row">
            <span>HP</span>
            <span style="color:${barCol};font-weight:700">${curHp}/${st.hp}</span>
          </div>
          <div class="refit-tile-hpbar"><div style="width:${pct}%;background:${barCol}"></div></div>
        </button>`;
  }).join('');

  container.innerHTML = `
      <div class="refit-filter-bar">
        <button type="button" class="px-btn refit-filter-chip ${refitClassFilter === 'all' ? 'primary' : ''}" data-rf="all">全部 (${allUnits.length})</button>
        <button type="button" class="px-btn refit-filter-chip ${refitClassFilter === 'capital' ? 'primary' : ''}" data-rf="capital">主艦 (${State.fleet.capital.length})</button>
        <button type="button" class="px-btn refit-filter-chip ${refitClassFilter === 'escort' ? 'primary' : ''}" data-rf="escort">副艦 (${State.fleet.escort.length})</button>
        <button type="button" class="px-btn refit-filter-chip ${refitClassFilter === 'bot' ? 'primary' : ''}" data-rf="bot">機械人 (${State.fleet.bot.length})</button>
      </div>
      ${tilesHtml ? `<div class="refit-unit-grid">${tilesHtml}</div>` : '<div class="ok-box">此分類暫無已組裝單位。</div>'}
    `;

  container.querySelectorAll<HTMLButtonElement>('[data-rf]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      refitClassFilter = (btn.dataset.rf as 'all' | UnitClass) || 'all';
      renderHangar();
    });
  });

  container.querySelectorAll<HTMLCanvasElement>('canvas[data-unit-thumb]').forEach(cv => {
    const uid = cv.dataset.unitThumb;
    const uVisual = uid ? unitRenderMap.get(uid) : null;
    if (!uVisual) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const sc = uVisual.cls === 'capital' ? 1.85 : (uVisual.cls === 'escort' ? 2.35 : 2.65);
    drawUnit3D(ctx, W * 0.5, uVisual.cls === 'bot' ? H * 0.68 : H * 0.56, uVisual, 'ally', {
      pitch: 36,
      yaw: 0,
      heading: 0.92,
      scale: sc,
      perspectiveD: 360,
      t: 1.2,
      hover: uVisual.cls === 'bot' ? 3.0 : 5.0,
      showShadow: true,
      detail: 'high',
      strokeWidth: 0.85,
    });
  });

  container.querySelectorAll<HTMLElement>('[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      State.refitUnitId = btn.dataset.edit || null;
      State.refitPreview = null;
      renderHangar();
    });
  });
}

function openTechDetailModal(techId: string, onUpgraded: () => void): void {
  const td = TECH_BY_ID[techId];
  if (!td) return;

  let modal = document.getElementById('tech-detail-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'tech-detail-modal';
    modal.className = 'acct-modal-backdrop tech-detail-backdrop';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal!.style.display = 'none';
    });
  }

  const renderModal = () => {
    const lv = getTechLv(td.id);
    const isMax = lv >= td.max;
    const unlocked = isTechUnlocked(td);
    const canBuy = unlocked && !isMax && State.techPoints >= 1;
    const iconId = TECH_ICON_MAP[td.id] || 'tech';
    const bColorMap: Record<string, string> = { '工業': '#ffbe3b', '軍事': '#ff5c7a', '探索': '#38f28d', '基地': '#00e5ff', '終極': '#c77dff' };
    const bColor = bColorMap[td.branch] || 'var(--cyan)';
    const reqText = td.reqAny2
      ? '需任兩條 T3 科技滿級'
      : (td.req && td.req.length
          ? `前置需求：${td.req.map(rid => TECH_BY_ID[rid] ? `${TECH_BY_ID[rid].name} MAX` : rid).join('、')}`
          : '初始即可研發');
    const lvPct = Math.round((lv / Math.max(1, td.max)) * 100);
    const btnLabel = isMax
      ? '已達最高等級 (MAX)'
      : (!unlocked ? '前置科技未解鎖' : (State.techPoints < 1 ? '科技點不足' : `投入 1 科技點（剩餘 ${State.techPoints}）`));

    modal!.innerHTML = `
      <div class="tech-detail-card">
        <div class="tech-detail-head">
          <span class="tech-detail-tier" style="color:${bColor}">T${td.tier} · ${td.branch}系科技</span>
          <button type="button" id="tech-detail-close" class="px-btn" style="padding:4px 10px;font-size:12px">✕</button>
        </div>
        <div class="tech-detail-hero">
          <div class="tech-detail-icon-frame ${isMax ? 'maxed' : (unlocked ? 'unlocked' : 'locked')}">
            ${gameIconHtml(iconId, 64)}
          </div>
          <div class="tech-detail-title">${td.name}</div>
          <div class="tech-detail-lv">Lv.${lv} / ${td.max}</div>
          <div class="tech-detail-bar"><div style="width:${lvPct}%;background:${isMax ? '#38f28d' : bColor}"></div></div>
        </div>
        <div class="tech-detail-body">
          <div class="tech-detail-desc-label">【技術效果】</div>
          <div class="tech-detail-desc">${td.desc}</div>
          <div class="tech-detail-req ${unlocked ? 'ok' : 'lock'}">${unlocked ? '✓ ' : '🔒 '}${reqText}</div>
        </div>
        <div class="tech-detail-actions">
          <button type="button" id="tech-detail-invest" class="px-btn ${canBuy ? 'primary' : ''} tech-invest-btn" ${canBuy ? '' : 'disabled'}>
            ${btnLabel}
          </button>
        </div>
      </div>
    `;

    modal!.querySelector('#tech-detail-close')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      modal!.style.display = 'none';
    });

    modal!.querySelector('#tech-detail-invest')?.addEventListener('click', () => {
      SFX.unlock();
      const curLv = getTechLv(td.id);
      if (!isTechUnlocked(td)) {
        SFX.err();
        toast('前置科技未點滿！', 'danger');
        return;
      }
      if (curLv >= td.max) return;
      if (State.techPoints < 1) {
        SFX.err();
        toast('科技點不足！完成升級任務可獲 +2 點', 'danger');
        return;
      }
      State.techPoints -= 1;
      State.tech[td.id] = curLv + 1;
      SFX.build();
      if (td.id === 'outpost_base') {
        toast(`星域駐點建設 Lv.${curLv + 1}！駐點上限增至 ${curLv + 1} 個`, 'loot');
      } else if (td.id === 'crew_cap') {
        toast(`艦員宿舍擴建 Lv.${curLv + 1}！在編人員上限提升至 ${getCrewLimit()} 人`, 'loot');
      } else {
        const maxedMsg = (curLv + 1 >= td.max) ? '（已滿級！）' : '';
        toast(`${td.name} 升至 Lv.${curLv + 1}${maxedMsg}`, 'success');
      }
      updateTopHUD();
      Hooks.updateMapHUD();
      Hooks.scheduleAutoSave('tech_upgrade');
      onUpgraded();
      renderModal();
    });
  };

  renderModal();
  modal.style.display = 'flex';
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
    const cls = isMax ? 'maxed' : (unlocked ? (canBuy ? 'unlocked can-buy' : 'unlocked') : 'locked');
    const iconId = TECH_ICON_MAP[td.id] || 'tech';
    return `
        <button type="button" class="tech-icon-node ${cls}" data-node-id="${td.id}" data-open-tech="${td.id}">
          <div class="tech-icon-wrap">
            ${gameIconHtml(iconId, 44)}
            <span class="tech-lv-badge ${isMax ? 'is-max' : ''}">${isMax ? 'MAX' : `${lv}/${td.max}`}</span>
            ${canBuy ? `<span class="tech-buy-dot" aria-hidden="true">+</span>` : ''}
          </div>
          <div class="tech-icon-name">${td.name}</div>
        </button>`;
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
          <div style="font-size:12px;color:${done ? '#38f28d' : 'var(--cyan)'};font-weight:bold">${cur} / ${m.target}</div>
        </div>`;
  }).join('');

  container.innerHTML = `
      <div class="tech-header">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <div style="display:flex;align-items:center;gap:6px">
            ${gameIconHtml('tech', 20)}
            <span style="color:var(--cyan);font-weight:bold;font-size:14px">科技等級 Lv.${State.techLevel}</span>
            <span style="color:var(--text-dim);font-size:11.5px">晉升 ${doneCnt}/${tasks.length}</span>
          </div>
          <span style="color:var(--amber);font-weight:bold;font-size:13px">★ 科技點 ${State.techPoints}</span>
        </div>
        <div class="tech-exp-bar"><div class="tech-exp-fill" style="width:${pct}%"></div></div>
        <div style="font-size:11.5px;color:var(--text-dim);margin-top:4px">點擊下方任一科技圖示即可檢視詳情與投入科技點。</div>
      </div>

      <div class="tech-tree-wrap tech-tree-compact" id="tech-tree-wrap">
        <svg class="tech-svg-lines" id="tech-svg-lines"></svg>
        <div class="tech-tier">${t1}</div>
        <div class="tech-tier">${t2}</div>
        <div class="tech-tier">${t3}</div>
        <div class="tech-tier">${t4}</div>
      </div>

      <div class="ok-box" style="flex-shrink:0;font-size:11.5px;margin-bottom:2px;display:flex;justify-content:space-between;align-items:center;gap:6px">
        <div>
          動能 <b>+${getTechLv('forge_cap') * 1500}</b> · 步數 <b>-${getTechLv('build_cost') * 10}%</b> · 傷害 <b>+${getTechLv('combat_core') * 12}%</b> · HP <b>+${getTechLv('combat_core') * 15}%</b> · 掃描 <b>${Math.max(8, 20 - getTechLv('radar_amp') * 4)}⚡</b> · 駐點 <b>${getTechLv('outpost_base')}</b> · 人員上限 <b>${getCrewLimit()}</b>${getTechLv('step_overflow') > 0 ? ' · <b style="color:#c77dff">超頻轉化ON</b>' : ''}
        </div>
        <button class="px-btn" id="btn-reset-tech" style="flex-shrink:0;padding:4px 8px;font-size:11px">↺ 重置</button>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
        <div style="font-size:12.5px;font-weight:bold;color:var(--cyan)">升級任務（Lv.${State.techLevel} → Lv.${State.techLevel + 1}）</div>
        <button class="px-btn ${readyToPromote ? 'primary' : ''}" id="btn-promote-tech" style="padding:4px 10px;font-size:11.5px" ${readyToPromote ? '' : 'disabled'}>✓ 達標自動升級</button>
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
      checkAutoTechLevelUp();
    });
  }

  container.querySelectorAll<HTMLButtonElement>('[data-open-tech]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      const tid = btn.dataset.openTech;
      if (tid) openTechDetailModal(tid, () => renderHangar());
    });
  });
}

function renderHangarCrew(container: HTMLElement): void {
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const crewLimit = getCrewLimit();
  const rosterFull = State.crew.length >= crewLimit;
  const poolFull = State.crewPool.length >= CREW_POOL_MAX;
  const statusTxt = poolFull
    ? `<span style="color:var(--amber)">已滿額 (${State.crewPool.length}/${CREW_POOL_MAX}) 暫停招募</span>`
    : `下次招募：<b id="crew-recruit-timer" style="color:var(--cyan)">${fmtSec(State.recruitSecLeft)}</b>（${State.crewPool.length}/${CREW_POOL_MAX}）`;

  const poolHtml = State.crewPool.length === 0
    ? `<div class="ok-box" style="flex-shrink:0;font-size:10px;color:var(--text-dim)">候補名單目前為空，每 10 分鐘自動招募一位新成員。</div>`
    : State.crewPool.map(cr => {
        ensureCrewTraits(cr);
        const rm = CREW_RANK_META[cr.rank];
        const role = CREW_ROLE_META[cr.role];
        const pers = CREW_PERSONALITY_META[cr.personality || 'calm'];
        return `
            <div class="crew-pool-card ${cr.rank === 'legendary' ? 'legendary-card' : ''}" style="border-color:${rm.color}">
              <div class="crew-pool-top">
                <canvas class="crew-avatar pixelated" width="48" height="48" data-avatar="${cr.id}"></canvas>
                <div style="flex:1;min-width:0">
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                    <b style="color:#fff;font-size:11px">${cr.name}</b><span style="font-size:9.5px;color:${cr.gender === 'female' ? '#ff8cb8' : '#7ec8ff'}">${cr.gender === 'female' ? '♀' : '♂'}</span>
                    <span class="crew-badge" style="color:${rm.color}">${cr.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                    <span class="crew-badge" style="color:var(--cyan)">${role.label}（${role.short}）</span>
                    <span class="crew-pers-badge" style="color:${pers.color}" title="${pers.short}">性格：${pers.label}</span>
                  </div>
                  <div class="sbar-grid cols-3" style="margin-top:3px">
                    ${renderPotentialStatBar('攻', cr.atk, cr.atkMax ?? cr.atk, CREW_STAT_BAR_SCALE, '#ff5c7a')}
                    ${renderPotentialStatBar('防', cr.def, cr.defMax ?? cr.def, CREW_STAT_BAR_SCALE, '#38f28d')}
                    ${renderPotentialStatBar('速', cr.spd, cr.spdMax ?? cr.spd, CREW_STAT_BAR_SCALE, '#00e5ff')}
                  </div>
                  <div class="crew-pers-hint">AI 傾向：<span style="color:${pers.color}">${pers.short}</span></div>
                  <div class="crew-meta-line" style="margin-top:2px">${cr.rank === 'legendary' && cr.skill2
                    ? `<span class="legend-skill-tag">✦ ${cr.skill.name}（${cr.skill.desc}）</span><span class="legend-skill-tag">✦ ${cr.skill2.name}（${cr.skill2.desc}）</span>`
                    : `技能：<span style="color:#ffd166">${cr.skill.name}</span>（${cr.skill.desc}）`}</div>
                </div>
              </div>
              <div class="crew-actions">
                <button class="px-btn ${rosterFull ? '' : 'primary'}" data-hire="${cr.id}" style="flex:1;padding:4px;font-size:10px">${rosterFull ? '在編已滿' : '加入艦隊'}</button>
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
    ensureCrewTraits(cr);
    const rm = CREW_RANK_META[cr.rank] || CREW_RANK_META.common;
    const role = CREW_ROLE_META[cr.role] || CREW_ROLE_META.crew;
    const pers = CREW_PERSONALITY_META[cr.personality || 'calm'];
    const assignedUnit = allUnits.find(u => u.id === cr.assignedUnitId);
    const isMatch = assignedUnit && assignedUnit.cls === role.matchCls;
    const assignedClsLabel = assignedUnit
      ? (assignedUnit.cls === 'capital' ? '主艦' : (assignedUnit.cls === 'escort' ? '副艦' : '機械人'))
      : '';
    return `
        <div class="crew-pool-card ${cr.rank === 'legendary' ? 'legendary-card' : ''}" style="border-left:4px solid ${rm.color}">
          <div class="crew-pool-top">
            <canvas class="crew-avatar pixelated" width="48" height="48" data-avatar="${cr.id}"></canvas>
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                <b style="color:#fff;font-size:11px">${cr.name}</b><span style="font-size:9.5px;color:${cr.gender === 'female' ? '#ff8cb8' : '#7ec8ff'}">${cr.gender === 'female' ? '♀' : '♂'}</span>
                <span class="crew-badge" style="color:${rm.color}">${cr.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                <span class="crew-badge" style="color:var(--cyan)">${role.label}</span>
                <span class="crew-pers-badge" style="color:${pers.color}" title="${pers.short}">性格：${pers.label}</span>
                ${isMatch ? `<span style="color:#38f28d;font-size:9px">✓ 適性+15%</span>` : ''}
              </div>
              <div class="sbar-grid cols-3" style="margin-top:3px">
                    ${renderPotentialStatBar('攻', cr.atk, cr.atkMax ?? cr.atk, CREW_STAT_BAR_SCALE, '#ff5c7a')}
                    ${renderPotentialStatBar('防', cr.def, cr.defMax ?? cr.def, CREW_STAT_BAR_SCALE, '#38f28d')}
                    ${renderPotentialStatBar('速', cr.spd, cr.spdMax ?? cr.spd, CREW_STAT_BAR_SCALE, '#00e5ff')}
                  </div>
                  <div class="crew-pers-hint">AI：<span style="color:${pers.color}">${pers.short}</span> · 實戰 <b>${cr.battles || 0}</b> 場</div>
                  <div class="crew-meta-line" style="margin-top:2px">${cr.rank === 'legendary' && cr.skill2
                    ? `<span class="legend-skill-tag">✦ ${cr.skill.name}（${cr.skill.desc}）</span><span class="legend-skill-tag">✦ ${cr.skill2.name}（${cr.skill2.desc}）</span>`
                    : `技能：<span style="color:#ffd166">${cr.skill.name}</span>（${cr.skill.desc}）`}</div>
            </div>
          </div>
          <div class="crew-actions">
            <span style="font-size:11px;color:var(--text-dim);flex-shrink:0">駐艦：</span>
            <button type="button" class="px-btn ${assignedUnit ? 'primary' : ''} crew-assign-pick-btn" data-open-unit-picker="${cr.id}">
              <span class="crew-assign-pick-txt">${assignedUnit ? `[${assignedClsLabel}] ${assignedUnit.name}` : '— 未指派（點擊選擇單位）—'}</span>
              <span class="crew-assign-pick-arrow">選擇 ▸</span>
            </button>
            <button class="px-btn danger" data-release="${cr.id}" style="flex-shrink:0;padding:4px 8px;font-size:9.5px" ${State.crew.length <= 1 ? 'disabled' : ''}>離隊</button>
          </div>
        </div>`;
  }).join('');

  const unmannedCnt = allUnits.filter(u => !getUnitPilot(u.id)).length;
  container.innerHTML = `
      <div class="tech-header">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <div>在編 <b style="color:${rosterFull ? '#ffbe3b' : '#fff'}">${State.crew.length}/${crewLimit}</b> 人${unmannedCnt > 0 ? ` · <span style="color:#ff5c7a">缺員 ${unmannedCnt} 艦</span>` : ` · <span style="color:#38f28d">全艦滿編</span>`}</div>
        </div>
        <div style="font-size:11.5px;color:var(--text-dim);margin-top:4px">${statusTxt}</div>
      </div>

      <div style="flex-shrink:0;font-size:12px;font-weight:bold;color:var(--amber)">候補人員名單（最多 ${CREW_POOL_MAX} 人）</div>
      ${poolHtml}

      <div style="flex-shrink:0;font-size:12px;font-weight:bold;color:var(--cyan);margin-top:4px">在編艦隊人員（${State.crew.length}/${crewLimit} · 科技「艦員宿舍擴建」可提升上限）</div>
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
      ${rosterHtml || '<div class="ok-box" style="flex-shrink:0;font-size:12px;color:var(--text-dim)">此篩選條件下暫無人員。</div>'}
    `;

  container.querySelectorAll<HTMLCanvasElement>('canvas[data-avatar]').forEach(cv => {
    const cr = State.crew.find(c => c.id === cv.dataset.avatar) || State.crewPool.find(c => c.id === cv.dataset.avatar);
    if (cr) drawCrewAvatarToCanvas(cv, cr);
  });

  const crRoleSel = container.querySelector<HTMLSelectElement>('#crew-role-sel');
  if (crRoleSel) crRoleSel.addEventListener('change', () => { State.crewRoleFilter = crRoleSel.value; renderHangar(); });
  const crSortSel = container.querySelector<HTMLSelectElement>('#crew-sort-sel');
  if (crSortSel) crSortSel.addEventListener('change', () => { State.crewSort = crSortSel.value; renderHangar(); });

  container.querySelectorAll<HTMLButtonElement>('[data-hire]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const limit = getCrewLimit();
      if (State.crew.length >= limit) {
        SFX.err();
        toast(`在編人員已達上限（${State.crew.length}/${limit}），請升級科技「艦員宿舍擴建」或先遣散部分人員`, 'danger');
        return;
      }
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

  container.querySelectorAll<HTMLButtonElement>('[data-release]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      if (State.crew.length <= 1) {
        SFX.err();
        toast('艦隊必須保留至少 1 名在編人員！', 'danger');
        return;
      }
      const idx = State.crew.findIndex(c => c.id === btn.dataset.release);
      if (idx < 0) return;
      const cr = State.crew[idx];
      const assignedUnit = allUnits.find(u => u.id === cr.assignedUnitId);
      const warn = assignedUnit ? `\n（目前正駐艦「${assignedUnit.name}」，離隊後該單位將變為無人操作）` : '';
      if (!window.confirm(`確定要讓「${cr.name}」離隊嗎？離隊後將無法復原。${warn}`)) return;
      State.crew.splice(idx, 1);
      SFX.click();
      toast(`已讓 ${cr.name} 離隊（在編 ${State.crew.length}/${getCrewLimit()}）`, 'info');
      renderCrewPortraits();
      updateTopHUD();
      renderHangar();
      Hooks.scheduleAutoSave('crew_release');
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-open-unit-picker]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      const cid = btn.dataset.openUnitPicker;
      if (cid) openCrewUnitPickerModal(cid);
    });
  });
}

function drawUnitThumbnailsIn(root: ParentNode, unitRenderMap: Map<string, SpriteUnitLike>): void {
  root.querySelectorAll<HTMLCanvasElement>('canvas[data-unit-thumb]').forEach(cv => {
    const uid = cv.dataset.unitThumb;
    const uVisual = uid ? unitRenderMap.get(uid) : null;
    if (!uVisual) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const sc = uVisual.cls === 'capital' ? 1.85 : (uVisual.cls === 'escort' ? 2.35 : 2.65);
    drawUnit3D(ctx, W * 0.5, uVisual.cls === 'bot' ? H * 0.68 : H * 0.56, uVisual, 'ally', {
      pitch: 36,
      yaw: 0,
      heading: 0.92,
      scale: sc,
      perspectiveD: 360,
      t: 1.2,
      hover: uVisual.cls === 'bot' ? 3.0 : 5.0,
      showShadow: true,
      detail: 'high',
      strokeWidth: 0.85,
    });
  });
}

function openCrewUnitPickerModal(crewId: string): void {
  const cr = State.crew.find(c => c.id === crewId);
  if (!cr) return;

  let modal = document.getElementById('crew-unit-picker-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'crew-unit-picker-modal';
    modal.className = 'acct-modal-backdrop picker-modal-backdrop';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal!.style.display = 'none';
    });
  }

  let clsFilter: 'all' | UnitClass = 'all';
  const rm = CREW_RANK_META[cr.rank] || CREW_RANK_META.common;
  const role = CREW_ROLE_META[cr.role] || CREW_ROLE_META.crew;
  const matchLabel = role.matchCls === 'capital' ? '主艦' : (role.matchCls === 'escort' ? '副艦' : '機械人');

  const renderModal = () => {
    const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
    const filteredUnits = clsFilter === 'all' ? allUnits : allUnits.filter(u => u.cls === clsFilter);
    const unitRenderMap = new Map<string, SpriteUnitLike>();

    const tilesHtml = filteredUnits.map(u => {
      u.loadOutMeta = ensureLoadOutMeta(u.loadOut, u.loadOutMeta);
      const st = computeUnitStats(u.cls, u.loadOut, u.loadOutMeta);
      unitRenderMap.set(u.id, { cls: u.cls, ...st });
      const curPilot = getUnitPilot(u.id);
      const isCurrent = cr.assignedUnitId === u.id;
      const isMatch = u.cls === role.matchCls;
      const clsTxt = u.cls === 'capital' ? '主' : (u.cls === 'escort' ? '副' : '機');
      const clsCol = u.cls === 'capital' ? 'var(--cyan)' : (u.cls === 'escort' ? 'var(--green)' : 'var(--amber)');
      const ratio = u.hpRatio === undefined ? 1 : u.hpRatio;
      const pct = Math.round(ratio * 100);
      const curHp = Math.round(st.hp * ratio);
      const barCol = ratio <= 0.005 ? '#ff3b5c' : (ratio < 0.6 ? '#ffbe3b' : '#38f28d');
      const topBadge = isCurrent
        ? `<span style="color:#ffbe3b;font-weight:800;font-size:9px">✓目前</span>`
        : (isMatch ? `<span style="color:#38f28d;font-weight:700;font-size:9px">適性</span>` : '');
      const pilotFooter = isCurrent
        ? `<div class="refit-tile-pilot is-self">目前駐艦</div>`
        : (curPilot
            ? `<div class="refit-tile-pilot is-occ" title="目前駕駛：${curPilot.name}">${curPilot.name}</div>`
            : `<div class="refit-tile-pilot is-free">空位</div>`);
      return `
        <button type="button" class="refit-unit-tile ${isCurrent ? 'is-selected-tile' : ''}" data-pick-unit="${u.id}" style="border-top-color:${clsCol}">
          <div class="refit-tile-head">
            <span class="refit-tile-cls" style="color:${clsCol}">${clsTxt}</span>
            ${topBadge}
          </div>
          <div class="refit-tile-canvas-wrap">
            <canvas class="refit-tile-canvas" width="140" height="112" data-unit-thumb="${u.id}"></canvas>
          </div>
          <div class="refit-tile-name" title="${u.name}">${u.name}</div>
          <div class="refit-tile-hp-row">
            <span>HP</span>
            <span style="color:${barCol};font-weight:700">${curHp}/${st.hp}</span>
          </div>
          <div class="refit-tile-hpbar"><div style="width:${pct}%;background:${barCol}"></div></div>
          ${pilotFooter}
        </button>`;
    }).join('');

    modal!.innerHTML = `
      <div class="picker-modal-card">
        <div class="picker-modal-head">
          <div class="picker-modal-title-wrap">
            <canvas class="crew-avatar pixelated" width="38" height="38" id="picker-crew-avatar"></canvas>
            <div>
              <div class="picker-modal-title">為「${cr.name}」選擇戰鬥單位</div>
              <div class="picker-modal-sub">
                <span style="color:${rm.color}">${rm.label}</span> · <span style="color:var(--cyan)">${role.label}</span> · 適性：<b style="color:#38f28d">${matchLabel} +15%</b>
              </div>
            </div>
          </div>
          <button type="button" id="crew-unit-picker-close" class="px-btn" style="padding:5px 10px;font-size:12px">✕</button>
        </div>
        <div class="refit-filter-bar">
          <button type="button" class="px-btn refit-filter-chip ${clsFilter === 'all' ? 'primary' : ''}" data-upf="all">全部 (${allUnits.length})</button>
          <button type="button" class="px-btn refit-filter-chip ${clsFilter === 'capital' ? 'primary' : ''}" data-upf="capital">主艦 (${State.fleet.capital.length})</button>
          <button type="button" class="px-btn refit-filter-chip ${clsFilter === 'escort' ? 'primary' : ''}" data-upf="escort">副艦 (${State.fleet.escort.length})</button>
          <button type="button" class="px-btn refit-filter-chip ${clsFilter === 'bot' ? 'primary' : ''}" data-upf="bot">機械人 (${State.fleet.bot.length})</button>
        </div>
        <div class="picker-modal-body">
          ${tilesHtml ? `<div class="refit-unit-grid">${tilesHtml}</div>` : '<div class="ok-box" style="text-align:center">此分類暫無已組裝單位。</div>'}
        </div>
        ${cr.assignedUnitId ? `
          <div class="picker-modal-foot">
            <button type="button" id="crew-unit-unassign" class="px-btn danger" style="width:100%;padding:8px">卸下駐艦（改為待命）</button>
          </div>` : ''}
      </div>
    `;

    const avCv = modal!.querySelector<HTMLCanvasElement>('#picker-crew-avatar');
    if (avCv) drawCrewAvatarToCanvas(avCv, cr);
    drawUnitThumbnailsIn(modal!, unitRenderMap);

    modal!.querySelector('#crew-unit-picker-close')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      modal!.style.display = 'none';
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-upf]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        SFX.click();
        clsFilter = (btn.dataset.upf as 'all' | UnitClass) || 'all';
        renderModal();
      });
    });

    modal!.querySelector('#crew-unit-unassign')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      cr.assignedUnitId = null;
      toast(`已讓 ${cr.name} 卸下駐艦，改為待命`, 'info');
      modal!.style.display = 'none';
      renderCrewPortraits();
      renderHangar();
      Hooks.scheduleAutoSave('crew_assign');
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-pick-unit]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const uid = btn.dataset.pickUnit || null;
        if (!uid) return;
        const targetUnit = allUnits.find(u => u.id === uid);
        State.crew.forEach(other => {
          if (other.id !== cr.id && other.assignedUnitId === uid) other.assignedUnitId = null;
        });
        cr.assignedUnitId = uid;
        SFX.build();
        toast(`✓ 已指派 ${cr.name} 駐艦「${targetUnit?.name || uid}」`, 'success');
        modal!.style.display = 'none';
        renderCrewPortraits();
        renderHangar();
        Hooks.scheduleAutoSave('crew_assign');
      });
    });
  };

  renderModal();
  modal.style.display = 'flex';
}

function openUnitPilotPickerModal(unitId: string): void {
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const unit = allUnits.find(u => u.id === unitId);
  if (!unit) return;

  let modal = document.getElementById('unit-pilot-picker-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'unit-pilot-picker-modal';
    modal.className = 'acct-modal-backdrop picker-modal-backdrop';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal!.style.display = 'none';
    });
  }

  let pilotFilter: 'all' | 'match' | 'idle' = 'all';
  const clsLabel = unit.cls === 'capital' ? '主艦' : (unit.cls === 'escort' ? '副艦' : '機械人');
  const rankOrd: Record<string, number> = { legendary: 0, epic: 1, rare: 2, common: 3 };

  const renderModal = () => {
    const curPilot = getUnitPilot(unit.id);
    const list = State.crew.filter(cr => {
      const role = CREW_ROLE_META[cr.role] || CREW_ROLE_META.crew;
      if (pilotFilter === 'match') return role.matchCls === unit.cls;
      if (pilotFilter === 'idle') return !cr.assignedUnitId || cr.assignedUnitId === unit.id;
      return true;
    }).sort((a, b) => {
      const aCur = a.assignedUnitId === unit.id ? 0 : 1;
      const bCur = b.assignedUnitId === unit.id ? 0 : 1;
      if (aCur !== bCur) return aCur - bCur;
      const aMatch = (CREW_ROLE_META[a.role]?.matchCls === unit.cls) ? 0 : 1;
      const bMatch = (CREW_ROLE_META[b.role]?.matchCls === unit.cls) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      const aIdle = !a.assignedUnitId ? 0 : 1;
      const bIdle = !b.assignedUnitId ? 0 : 1;
      if (aIdle !== bIdle) return aIdle - bIdle;
      return (rankOrd[a.rank] ?? 9) - (rankOrd[b.rank] ?? 9);
    });

    const rowsHtml = list.length === 0
      ? `<div class="ok-box" style="text-align:center;padding:16px">此篩選條件下暫無可用人員。</div>`
      : list.map(cr => {
          ensureCrewTraits(cr);
          const rm = CREW_RANK_META[cr.rank] || CREW_RANK_META.common;
          const role = CREW_ROLE_META[cr.role] || CREW_ROLE_META.crew;
          const pers = CREW_PERSONALITY_META[cr.personality || 'calm'];
          const isCur = cr.assignedUnitId === unit.id;
          const isMatch = role.matchCls === unit.cls;
          const otherUnit = (!isCur && cr.assignedUnitId) ? allUnits.find(u => u.id === cr.assignedUnitId) : null;
          const stateBadge = isCur
            ? `<span class="pilot-pick-tag is-cur">✓ 目前駕駛</span>`
            : (otherUnit
                ? `<span class="pilot-pick-tag is-busy">駐艦：${otherUnit.name}</span>`
                : `<span class="pilot-pick-tag is-idle">待命中</span>`);
          return `
            <button type="button" class="pilot-pick-row ${isCur ? 'is-cur' : ''}" data-pick-pilot="${cr.id}" style="border-left:4px solid ${rm.color}">
              <canvas class="crew-avatar pixelated" width="44" height="44" data-pilot-pick-av="${cr.id}"></canvas>
              <div class="pilot-pick-info">
                <div class="pilot-pick-head">
                  <b style="color:#fff">${cr.name}</b>
                  <span class="crew-badge" style="color:${rm.color}">${cr.rank === 'legendary' ? '★ ' : ''}${rm.label}</span>
                  <span class="crew-badge" style="color:var(--cyan)">${role.label}</span>
                  <span class="crew-pers-badge" style="color:${pers.color}">${pers.label}</span>
                  ${isMatch ? `<span style="color:#38f28d;font-size:10px;font-weight:700">✓ 適性+15%</span>` : ''}
                </div>
                <div class="pilot-pick-stats">攻+${cr.atk}/${cr.atkMax}% · 防+${cr.def}/${cr.defMax}% · 速+${cr.spd}/${cr.spdMax}% · <span style="color:${pers.color}">${pers.short}</span></div>
                <div class="pilot-pick-foot">${stateBadge}</div>
              </div>
            </button>`;
        }).join('');

    modal!.innerHTML = `
      <div class="picker-modal-card">
        <div class="picker-modal-head">
          <div class="picker-modal-title-wrap">
            ${gameIconHtml('crew', 24)}
            <div>
              <div class="picker-modal-title">更換「${unit.name}」駕駛員</div>
              <div class="picker-modal-sub">${clsLabel} · 目前：<b>${curPilot ? curPilot.name : '無人操作'}</b></div>
            </div>
          </div>
          <button type="button" id="unit-pilot-picker-close" class="px-btn" style="padding:5px 10px;font-size:12px">✕</button>
        </div>
        <div class="refit-filter-bar" style="grid-template-columns:repeat(3,1fr)">
          <button type="button" class="px-btn refit-filter-chip ${pilotFilter === 'all' ? 'primary' : ''}" data-ppf="all">全部 (${State.crew.length})</button>
          <button type="button" class="px-btn refit-filter-chip ${pilotFilter === 'match' ? 'primary' : ''}" data-ppf="match">適性推薦</button>
          <button type="button" class="px-btn refit-filter-chip ${pilotFilter === 'idle' ? 'primary' : ''}" data-ppf="idle">待命中</button>
        </div>
        <div class="picker-modal-body pilot-pick-list">${rowsHtml}</div>
        ${curPilot ? `
          <div class="picker-modal-foot">
            <button type="button" id="unit-pilot-unassign" class="px-btn danger" style="width:100%;padding:8px">卸下目前駕駛員（${curPilot.name}）</button>
          </div>` : ''}
      </div>
    `;

    modal!.querySelectorAll<HTMLCanvasElement>('canvas[data-pilot-pick-av]').forEach(cv => {
      const cr = State.crew.find(c => c.id === cv.dataset.pilotPickAv);
      if (cr) drawCrewAvatarToCanvas(cv, cr);
    });

    modal!.querySelector('#unit-pilot-picker-close')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      modal!.style.display = 'none';
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-ppf]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        SFX.click();
        pilotFilter = (btn.dataset.ppf as 'all' | 'match' | 'idle') || 'all';
        renderModal();
      });
    });

    modal!.querySelector('#unit-pilot-unassign')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      if (curPilot) {
        curPilot.assignedUnitId = null;
        toast(`已卸下「${unit.name}」的駕駛員 ${curPilot.name}`, 'info');
      }
      modal!.style.display = 'none';
      renderCrewPortraits();
      renderHangar();
      Hooks.scheduleAutoSave('crew_assign');
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-pick-pilot]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const cid = btn.dataset.pickPilot;
        const nextPilot = State.crew.find(c => c.id === cid);
        if (!nextPilot) return;
        State.crew.forEach(other => {
          if (other.id !== nextPilot.id && other.assignedUnitId === unit.id) other.assignedUnitId = null;
        });
        nextPilot.assignedUnitId = unit.id;
        SFX.build();
        toast(`✓ 「${unit.name}」已更換駕駛員為 ${nextPilot.name}`, 'success');
        modal!.style.display = 'none';
        renderCrewPortraits();
        renderHangar();
        Hooks.scheduleAutoSave('crew_assign');
      });
    });
  };

  renderModal();
  modal.style.display = 'flex';
}

type CrystalTarget =
  | { kind: 'warehouse'; uid: string }
  | { kind: 'equipped'; unitId: string; slot: SlotKey };

let activeCrystalTarget: CrystalTarget | null = null;
let activeSocketIdx: number | null = null;
let selectedCrystalId: string | null = null;
let crystalModalBound = false;

function resolveCrystalTarget(): {
  inst: PartInstance;
  part: Part;
  locationLabel: string;
  unit?: typeof State.fleet.capital[number];
  slot?: SlotKey;
} | null {
  const target = activeCrystalTarget;
  if (!target) return null;
  if (target.kind === 'warehouse') {
    const inst = State.partInstances.find(x => x.uid === target.uid);
    if (!inst) return null;
    const part = PART_BY_ID[inst.partId];
    if (!part) return null;
    return { inst, part, locationLabel: '倉庫零件' };
  }
  const allUnits = [...State.fleet.capital, ...State.fleet.escort, ...State.fleet.bot];
  const unit = allUnits.find(u => u.id === target.unitId);
  if (!unit) return null;
  unit.loadOutMeta = ensureLoadOutMeta(unit.loadOut, unit.loadOutMeta);
  const inst = unit.loadOutMeta[target.slot];
  if (!inst) return null;
  const part = PART_BY_ID[inst.partId];
  if (!part) return null;
  const slotTxt = SLOT_LABEL_MAP[target.slot] || target.slot;
  return { inst, part, locationLabel: `${unit.name} · ${slotTxt}`, unit, slot: target.slot };
}

function closeCrystalModal(): void {
  const modal = document.getElementById('crystal-modal');
  if (modal) modal.style.display = 'none';
  activeCrystalTarget = null;
  activeSocketIdx = null;
  selectedCrystalId = null;
}

function openCrystalModal(target: CrystalTarget, initialSocketIdx?: number): void {
  const modal = document.getElementById('crystal-modal');
  if (!modal) return;
  if (!crystalModalBound) {
    crystalModalBound = true;
    document.getElementById('crystal-close-btn')?.addEventListener('click', () => {
      SFX.unlock();
      closeCrystalModal();
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeCrystalModal();
    });
  }
  activeCrystalTarget = target;
  activeSocketIdx = (initialSocketIdx !== undefined && Number.isFinite(initialSocketIdx)) ? initialSocketIdx : null;
  selectedCrystalId = null;
  renderCrystalModal();
  modal.style.display = 'flex';
}

function renderCrystalModal(): void {
  const titleEl = document.getElementById('crystal-modal-title');
  const bodyEl = document.getElementById('crystal-modal-body');
  if (!bodyEl) return;

  const resolved = resolveCrystalTarget();
  if (!resolved) {
    closeCrystalModal();
    return;
  }
  const { inst, part, locationLabel, unit, slot } = resolved;
  const rm = RARITY_META[part.rarity];
  if (titleEl) {
    titleEl.textContent = `💎 技術晶石鑲嵌（${inst.sockets} 槽）`;
  }

  if (activeSocketIdx !== null && (activeSocketIdx < 0 || activeSocketIdx >= inst.sockets)) {
    activeSocketIdx = null;
  }
  if (selectedCrystalId && !(State.crystals[selectedCrystalId] > 0)) {
    selectedCrystalId = null;
  }

  const ownedCrystals = CRYSTAL_CATALOG.filter(c => (State.crystals[c.id] || 0) > 0);

  // 上方凹槽選擇卡：點擊任一凹槽展開該槽嘅晶石列表／卸下介面
  const socketTabsHtml = Array.from({ length: inst.sockets }, (_, idx) => {
    const cid = inst.crystals[idx];
    const cry = cid ? CRYSTAL_BY_ID[cid] : null;
    const isActive = activeSocketIdx === idx;
    return `
      <button type="button" class="crystal-socket-tab ${cry ? 'filled' : 'empty'} ${isActive ? 'active' : ''}" data-select-socket="${idx}">
        <div style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:4px">
          <span style="font-size:10px;color:${isActive ? '#00e5ff' : '#8bb4e8'};font-weight:700">凹槽 #${idx + 1}</span>
          <span style="font-size:9px;color:${isActive ? '#38f28d' : 'var(--text-dim)'}">${isActive ? '● 已展開' : '點擊開啟'}</span>
        </div>
        ${cry
          ? `<div style="display:flex;align-items:center;gap:6px">
               ${renderCrystalIconHtml(cry.id, 26)}
               <div>
                 <div style="color:${cry.color};font-weight:800;font-size:11px">${cry.name}</div>
                 <div style="font-size:9.5px;color:#b8d4f4">${cry.desc}</div>
               </div>
             </div>`
          : `<div style="color:#a4c0e6;font-size:11px;font-weight:700">◇ 空槽</div>
             <div style="font-size:9.5px;color:var(--text-dim)">點擊選擇持有晶石鑲嵌</div>`}
      </button>`;
  }).join('');

  // 下方展開面板：根據所點凹槽顯示「持有晶石列表＋高亮加成預覽＋確定鑲嵌」或「已鑲嵌詳情＋卸下」
  let detailHtml = '';
  if (activeSocketIdx === null) {
    detailHtml = `
      <div class="crystal-slot-card" style="text-align:center;color:var(--text-dim);font-size:10.5px;padding:10px">
        👆 請先點擊上方任一凹槽，展開持有嘅技術晶石列表進行鑲嵌或卸下。
      </div>`;
  } else {
    const curCid = inst.crystals[activeSocketIdx];
    const curCry = curCid ? CRYSTAL_BY_ID[curCid] : null;
    if (curCry) {
      const canPay = State.coins >= CRYSTAL_UNSOCKET_COST;
      detailHtml = `
        <div class="crystal-slot-card filled">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span style="font-size:10.5px;color:#8bb4e8;font-weight:700">凹槽 #${activeSocketIdx + 1} · 已鑲嵌晶石</span>
            <span style="display:inline-flex;align-items:center;gap:5px;color:${curCry.color};font-weight:800;font-size:11.5px">${renderCrystalIconHtml(curCry.id, 22)}${curCry.name}</span>
          </div>
          <div class="crystal-preview-box">
            <div style="color:${curCry.color};font-weight:700">✦ 生效加成：${curCry.desc}</div>
            <div style="font-size:9.5px;color:#9cb4d4">卸下後晶石會完整退回背包，唔會損毀。</div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span style="font-size:9.5px;color:var(--amber)">卸下費用：🪙 ${CRYSTAL_UNSOCKET_COST} 金幣</span>
            <button type="button" class="px-btn amber" data-unsocket="${activeSocketIdx}" ${canPay ? '' : 'disabled'} style="padding:5px 10px;font-size:10.5px">
              卸下晶石 (🪙 ${CRYSTAL_UNSOCKET_COST})
            </button>
          </div>
        </div>`;
    } else {
      const pickedCry = selectedCrystalId ? CRYSTAL_BY_ID[selectedCrystalId] : null;
      // 若為艦艇已裝備部件，即時試算鑲嵌該晶石後嘅全艦數值變化
      let liveDeltaHtml = '';
      if (pickedCry && unit && slot) {
        const beforeStats = computeUnitStats(unit.cls, unit.loadOut, unit.loadOutMeta);
        const simInst: PartInstance = {
          ...inst,
          crystals: inst.crystals.map((c, i) => (i === activeSocketIdx ? pickedCry.id : c))
        };
        const simMeta: LoadOutMeta = { ...(unit.loadOutMeta || {}), [slot]: simInst };
        const afterStats = computeUnitStats(unit.cls, unit.loadOut, simMeta);
        const pairs: Array<[string, number, number, string]> = [
          ['HP', beforeStats.hp, afterStats.hp, ''],
          ['減傷', beforeStats.armor, afterStats.armor, ''],
          ['主武', beforeStats.damage, afterStats.damage, ''],
          ['副武', beforeStats.subDamage, afterStats.subDamage, ''],
          ['航速', beforeStats.speed, afterStats.speed, ''],
          ['閃避', beforeStats.evade, afterStats.evade, '%'],
          ['命中', beforeStats.accuracy, afterStats.accuracy, '%'],
          ['暴擊', beforeStats.crit, afterStats.crit, '%']
        ];
        const chips: string[] = [];
        for (const [lb, a, b, suf] of pairs) {
          if (b !== a) {
            const d = b - a;
            chips.push(`<span class="${d > 0 ? 'stat-delta-up' : 'stat-delta-dn'}">${lb} ${a}${suf}→${b}${suf} (${d > 0 ? '+' : ''}${d}${suf})</span>`);
          }
        }
        const eDiff = afterStats.energyUse - beforeStats.energyUse;
        if (eDiff !== 0) {
          chips.push(`<span class="${eDiff < 0 ? 'stat-delta-up' : 'stat-delta-dn'}">耗電 ${beforeStats.energyUse}→${afterStats.energyUse}⚡ (${eDiff > 0 ? '+' : ''}${eDiff})</span>`);
        }
        if (chips.length) {
          liveDeltaHtml = `<div class="crystal-preview-delta">${chips.join('')}</div>`;
        }
      }

      detailHtml = `
        <div class="crystal-slot-card">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <span style="font-size:10.5px;font-weight:700;color:#00e5ff">💎 凹槽 #${activeSocketIdx + 1} · 持有晶石列表</span>
            <span style="font-size:9.5px;color:#38f28d">鑲嵌免費</span>
          </div>
          ${ownedCrystals.length ? `
            <div class="crystal-pick-grid">
              ${ownedCrystals.map(c => {
                const isSel = selectedCrystalId === c.id;
                return `
                  <button type="button" class="px-btn crystal-pick-btn ${isSel ? 'selected' : ''}" data-pick-crystal="${c.id}">
                    <span style="display:inline-flex;align-items:center;gap:7px">
                      ${renderCrystalIconHtml(c.id, 26)}
                      <span>
                        <b style="color:${c.color};display:block;font-size:10.5px">${c.name}</b>
                        <span style="color:#b8d4f4;font-size:9.2px">${c.desc}</span>
                      </span>
                    </span>
                    <span style="color:${isSel ? '#38f28d' : '#00e5ff'};font-weight:700;white-space:nowrap">
                      ${isSel ? '✓ 已選' : `×${State.crystals[c.id]}`}
                    </span>
                  </button>`;
              }).join('')}
            </div>
            ${pickedCry ? `
              <div class="crystal-preview-box">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <span style="display:inline-flex;align-items:center;gap:6px"><b style="color:${pickedCry.color}">✨ 預覽加成：${pickedCry.name}</b>${renderCrystalIconHtml(pickedCry.id, 20)}</span>
                  <span style="font-size:9.5px;color:#38f28d">持有 ×${State.crystals[pickedCry.id]}</span>
                </div>
                <div style="color:#e6f5ff">${pickedCry.desc}</div>
                ${liveDeltaHtml}
              </div>` : `
              <div style="font-size:10px;color:var(--text-dim)">點選上方一粒晶石以高亮顯示加成，再撳下方確認鑲嵌。</div>`}
            <div class="crystal-confirm-row">
              <button type="button" id="btn-confirm-socket" class="px-btn primary" ${pickedCry ? '' : 'disabled'} style="flex:1;padding:6px 10px;font-size:11px">
                ✓ 確定鑲嵌${pickedCry ? `（${pickedCry.name}）` : ''}
              </button>
              ${pickedCry ? `<button type="button" id="btn-clear-pick" class="px-btn" style="padding:6px 9px;font-size:10px">重選</button>` : ''}
            </div>` : `
            <div style="font-size:10px;color:var(--text-dim);line-height:1.5">
              背包目前未有技術晶石。<br>
              正式來源為後續 <b>Raid Boss</b> 合作戰掉落；你亦可以直接撳下面拎測試晶石即時試用：
            </div>
            <button type="button" id="btn-modal-demo-crystals" class="px-btn amber" style="padding:6px 10px;font-size:10.5px">
              🎁 領取測試晶石（+2 顆晶石 ＋ 100 金幣）
            </button>`}
        </div>`;
    }
  }

  bodyEl.innerHTML = `
    <div class="outpost-summary-box">
      <div class="outpost-summary-row">
        <b style="color:${rm.color}">[${rm.label}] ${part.name} ${renderSocketPipsHtml(inst)}</b>
        <span style="font-size:9.5px;color:var(--text-dim)">${locationLabel}</span>
      </div>
      <div class="outpost-summary-row" style="font-size:10px;color:#9cb4d4">
        <span>${describePartShort(part)}</span>
        <span style="color:var(--amber)">🪙 ${State.coins.toLocaleString()}</span>
      </div>
    </div>
    <div class="crystal-sockets-row">${socketTabsHtml}</div>
    ${detailHtml}
  `;

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-select-socket]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      const idx = Number(btn.dataset.selectSocket);
      if (activeSocketIdx === idx) {
        activeSocketIdx = null;
        selectedCrystalId = null;
      } else {
        activeSocketIdx = idx;
        selectedCrystalId = null;
      }
      renderCrystalModal();
    });
  });

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-pick-crystal]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      const cid = btn.dataset.pickCrystal || '';
      selectedCrystalId = (selectedCrystalId === cid) ? null : cid;
      renderCrystalModal();
    });
  });

  bodyEl.querySelector<HTMLButtonElement>('#btn-clear-pick')?.addEventListener('click', () => {
    SFX.unlock();
    selectedCrystalId = null;
    renderCrystalModal();
  });

  bodyEl.querySelector<HTMLButtonElement>('#btn-confirm-socket')?.addEventListener('click', () => {
    SFX.unlock();
    if (activeSocketIdx === null || !selectedCrystalId) return;
    const cid = selectedCrystalId;
    const res = socketCrystal(inst, activeSocketIdx, cid);
    if (!res.ok) {
      SFX.err();
      toast(res.error || '鑲嵌失敗', 'danger');
      return;
    }
    const cry = CRYSTAL_BY_ID[cid];
    selectedCrystalId = null;
    SFX.build();
    toast(`💎 已鑲嵌「${cry?.name || cid}」至 ${part.name}（凹槽 #${activeSocketIdx + 1}）！`, 'success');
    updateTopHUD();
    renderHangar();
    renderCrystalModal();
  });

  bodyEl.querySelector<HTMLButtonElement>('#btn-modal-demo-crystals')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.pickup();
    const cryNames: string[] = [];
    for (let i = 0; i < 2; i++) {
      const cry = rollRandomCrystal();
      addCrystal(cry.id, 1);
      cryNames.push(cry.name);
    }
    State.coins += 100;
    toast(`🎁 已領取測試晶石：💎 ${cryNames.join('＋')}、+100 金幣`, 'loot');
    updateTopHUD();
    renderHangar();
    renderCrystalModal();
    Hooks.scheduleAutoSave('demo_crystals');
  });

  bodyEl.querySelectorAll<HTMLButtonElement>('[data-unsocket]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const idx = Number(btn.dataset.unsocket);
      const res = unsocketCrystal(inst, idx);
      if (!res.ok) {
        SFX.err();
        toast(res.error || '卸下失敗', 'danger');
        return;
      }
      const cry = res.crystalId ? CRYSTAL_BY_ID[res.crystalId] : null;
      selectedCrystalId = null;
      SFX.pickup();
      toast(`🪙 已消耗 ${CRYSTAL_UNSOCKET_COST} 金幣卸下「${cry?.name || '技術晶石'}」（已退回背包）`, 'loot');
      updateTopHUD();
      renderHangar();
      renderCrystalModal();
    });
  });
}

function renderHangarInv(container: HTMLElement): void {
  const f = State.invFilter;
  const sf = State.invSlotFilter || 'all';
  const so = State.invSort || 'rarity_desc';
  const ord: Record<string, number> = { epic: 0, rare: 1, uncommon: 2, common: 3 };

  // 技術晶石背包條
  const totalCrystals = Object.values(State.crystals).reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
  const ownedCrystals = CRYSTAL_CATALOG.filter(c => (State.crystals[c.id] || 0) > 0);
  const crystalBagHtml = `
    <div class="crystal-bag-box">
      <div class="crystal-bag-head">
        <span>💎 技術晶石庫存（共 ${totalCrystals} 顆）</span>
        <span style="font-size:9px;color:var(--text-dim);font-weight:400">拆晶石：🪙 ${CRYSTAL_UNSOCKET_COST} 金幣</span>
      </div>
      ${ownedCrystals.length ? `
        <div class="crystal-chips">
          ${ownedCrystals.map(c => `
            <span class="crystal-chip" title="${c.desc}">
              ${renderCrystalIconHtml(c.id, 18)}
              <span>${c.name}</span>
              <b style="color:#00e5ff">×${State.crystals[c.id]}</b>
            </span>`).join('')}
        </div>` : `
        <div style="font-size:9.5px;color:var(--text-dim)">暫無晶石（正式由合作 Raid Boss 掉落；按「🎁 測試補給」可領取測試晶石）</div>`}
    </div>`;

  // 零件列表：0 槽同款堆疊顯示，1–2 槽每件獨立顯示並提供鑲嵌按鈕
  interface InvDisplayRow {
    part: Part;
    qty: number;
    inst?: PartInstance;
    sockets: number;
    filled: number;
  }
  const zeroMap = new Map<string, InvDisplayRow>();
  const rows: InvDisplayRow[] = [];

  for (const inst of State.partInstances) {
    const part = PART_BY_ID[inst.partId];
    if (!part) continue;
    if (f !== 'all' && part.category !== f) continue;
    if (sf !== 'all' && part.slot !== sf) continue;
    if (inst.sockets > 0) {
      rows.push({
        part,
        qty: 1,
        inst,
        sockets: inst.sockets,
        filled: inst.crystals.filter(Boolean).length
      });
    } else {
      const existing = zeroMap.get(part.id);
      if (existing) existing.qty += 1;
      else zeroMap.set(part.id, { part, qty: 1, sockets: 0, filled: 0 });
    }
  }
  rows.push(...zeroMap.values());

  rows.sort((a, b) => {
    if (so === 'sockets_desc') {
      if (b.sockets !== a.sockets) return b.sockets - a.sockets;
      if (b.filled !== a.filled) return b.filled - a.filled;
      return ord[a.part.rarity] - ord[b.part.rarity];
    }
    if (so === 'rarity_asc') {
      const d = ord[b.part.rarity] - ord[a.part.rarity];
      return d !== 0 ? d : b.sockets - a.sockets;
    }
    if (so === 'qty_desc') {
      const d = b.qty - a.qty;
      return d !== 0 ? d : b.sockets - a.sockets;
    }
    if (so === 'slot') {
      const d = (SLOT_ORDER_MAP[a.part.slot] ?? 99) - (SLOT_ORDER_MAP[b.part.slot] ?? 99);
      if (d !== 0) return d;
      const rd = ord[a.part.rarity] - ord[b.part.rarity];
      return rd !== 0 ? rd : b.sockets - a.sockets;
    }
    const rd = ord[a.part.rarity] - ord[b.part.rarity];
    if (rd !== 0) return rd;
    if (b.sockets !== a.sockets) return b.sockets - a.sockets;
    return b.filled - a.filled;
  });

  const slotOpts = ([['all', '全部種類']] as Array<[string, string]>).concat(Object.entries(SLOT_LABEL_MAP))
    .map(([k, v]) => `<option value="${k}" ${sf === k ? 'selected' : ''}>${v}</option>`).join('');

  container.innerHTML = `
      ${crystalBagHtml}
      <div class="inv-filter">
        <button class="px-btn ${f === 'all' ? 'primary' : ''}" data-if="all">全部</button>
        <button class="px-btn ${f === 'ship' ? 'primary' : ''}" data-if="ship">艦艇</button>
        <button class="px-btn ${f === 'bot' ? 'primary' : ''}" data-if="bot">機械人</button>
      </div>
      <div class="filter-sort-row">
        <select id="inv-slot-sel">${slotOpts}</select>
        <select id="inv-sort-sel">
          <option value="rarity_desc" ${so === 'rarity_desc' ? 'selected' : ''}>排序：稀有度高→低</option>
          <option value="sockets_desc" ${so === 'sockets_desc' ? 'selected' : ''}>排序：凹槽多→少</option>
          <option value="rarity_asc" ${so === 'rarity_asc' ? 'selected' : ''}>排序：稀有度低→高</option>
          <option value="slot" ${so === 'slot' ? 'selected' : ''}>排序：按種類分組</option>
          <option value="qty_desc" ${so === 'qty_desc' ? 'selected' : ''}>排序：數量多→少</option>
        </select>
      </div>
      ${rows.map(({ part, qty, inst }) => {
        const rm = RARITY_META[part.rarity];
        const pwr = part.powerDelta >= 0 ? `+${part.powerDelta}⚡` : `${part.powerDelta}⚡`;
        const catTxt = part.category === 'ship' ? '艦艇' : '機械人';
        const slotTxt = SLOT_LABEL_MAP[part.slot] || part.slot;
        const isLeg = part.rarity === 'epic';
        const legSkills = getPartLegendSkills(part);
        const cryDesc = describeInstanceCrystals(inst);
        return `
          <div class="inv-item ${isLeg ? 'legendary-card' : ''}" style="border-left-color:${rm.color}">
            <div>
              <div class="inv-name" style="color:${rm.color}">
                <span class="slot-type-badge">${catTxt}·${slotTxt}</span>${isLeg ? '★ ' : ''}[${rm.label}] ${part.name} ${renderSocketPipsHtml(inst, inst ? { dataAttr: 'data-socket-uid', dataVal: inst.uid } : undefined)}
              </div>
              <div class="inv-stats">${describePartShort(part)} · ${pwr}</div>
              ${cryDesc ? `<div style="font-size:9.5px;margin-top:2px">${cryDesc}</div>` : ''}
              ${legSkills.length ? `<div>${legSkills.map(s => `<span class="legend-skill-tag">✦ ${s}</span>`).join('')}</div>` : ''}
            </div>
            <div class="inv-right-col">
              <div class="inv-qty">×${qty}</div>
              ${inst && inst.sockets > 0 ? `<button class="px-btn primary socket-btn-mini" data-socket-uid="${inst.uid}">${gameIconHtml('crystal', 14)} 鑲嵌</button>` : ''}
            </div>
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
  container.querySelectorAll<HTMLButtonElement>('[data-socket-uid]').forEach(btn => {
    btn.addEventListener('click', () => {
      SFX.unlock();
      const uid = btn.dataset.socketUid;
      const pipIdx = btn.dataset.pipIdx !== undefined ? Number(btn.dataset.pipIdx) : undefined;
      if (uid) openCrystalModal({ kind: 'warehouse', uid }, pipIdx);
    });
  });
  document.getElementById('inv-grant-demo')?.addEventListener('click', () => {
    SFX.unlock();
    SFX.pickup();
    let socketedHits = 0;
    for (let i = 0; i < 4; i++) {
      const [inst] = addPart(rollRandomPart(true).id, 1);
      if (inst && inst.sockets > 0) socketedHits++;
    }
    const cryNames: string[] = [];
    for (let i = 0; i < 2; i++) {
      const cry = rollRandomCrystal();
      addCrystal(cry.id, 1);
      cryNames.push(cry.name);
    }
    State.metal += 120;
    State.energy += 90;
    State.coins += 100;
    toast(`測試補給：+4部件${socketedHits ? `（${socketedHits}件帶槽）` : ''}、💎 ${cryNames.join('＋')}、+100金幣`, 'loot');
    updateTopHUD();
    renderHangar();
    Hooks.scheduleAutoSave('demo_grant');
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

  // 以正面偏右 3/4 斜視立體角度繪製艦艇／機械人（即時呈現所有換裝部件造型）
  const sc = unit.cls === 'capital' ? 2.55 : (unit.cls === 'escort' ? 3.2 : 3.4);
  drawUnit3D(ctx, W * 0.5, unit.cls === 'bot' ? H * 0.66 : H * 0.56, unit, 'ally', {
    pitch: 36,
    yaw: 0,
    heading: 0.92,
    scale: sc,
    perspectiveD: 420,
    t: 1.2,
    hover: unit.cls === 'bot' ? 3.5 : 6.0,
    showShadow: true,
    detail: 'high',
    strokeWidth: 0.9,
  });
}
