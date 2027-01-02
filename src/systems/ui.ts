import { getNextTechExpTarget } from '../data/techTree';
import type { UnitClass } from '../types';
import { updateAchievementBadge } from './achievements';
import { DEFAULT_FLEET_NAME, State, getFleetLimit, getForgeStepCap, isTechLevelUpReady } from './state';

/* =========================================================
 * 3. UI 工具 (Toast, HUD 更新, 數值條)
 * ========================================================= */
export function toast(msg: string, type = ''): void {
  const c = document.getElementById('toast-container');
  if (!c) return;
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.25s'; }, 2100);
  setTimeout(() => el.remove(), 2400);
}

export function updateTopHUD(): void {
  const nameEl = document.getElementById('hud-fleet-name');
  const techLvEl = document.getElementById('hud-tech-lv');
  const techExpEl = document.getElementById('hud-tech-exp');
  const expFillEl = document.getElementById('hud-exp-fill');
  const techReadyEl = document.getElementById('hud-tech-ready');
  const techBtnEl = document.getElementById('hud-tech-btn');
  const capEl = document.getElementById('cnt-cap');
  const escEl = document.getElementById('cnt-esc');
  const botEl = document.getElementById('cnt-bot');
  const metalEl = document.getElementById('res-metal');
  const coinEl = document.getElementById('res-coins');
  const energyEl = document.getElementById('res-energy');
  const stpEl = document.getElementById('res-steps');

  if (nameEl) nameEl.textContent = State.fleetName || DEFAULT_FLEET_NAME;
  if (techLvEl) techLvEl.textContent = `Lv.${State.techLevel || 1}`;
  const curExp = Math.max(State.techExp || 0, State.missionStats?.battleExp || 0);
  const nextExp = getNextTechExpTarget(State.techLevel || 1);
  const expPct = Math.max(0, Math.min(100, Math.round((curExp / Math.max(1, nextExp)) * 100)));
  if (techExpEl) techExpEl.textContent = `${curExp}/${nextExp}`;
  if (expFillEl) expFillEl.style.width = `${expPct}%`;
  const ready = isTechLevelUpReady();
  if (techReadyEl) techReadyEl.style.display = ready ? 'inline-block' : 'none';
  if (techBtnEl) techBtnEl.classList.toggle('ready', ready);

  if (capEl) capEl.textContent = `${State.fleet.capital.length}/${getFleetLimit('capital')}`;
  if (escEl) escEl.textContent = `${State.fleet.escort.length}/${getFleetLimit('escort')}`;
  if (botEl) botEl.textContent = `${State.fleet.bot.length}/${getFleetLimit('bot')}`;
  if (metalEl) metalEl.textContent = String(State.metal);
  if (coinEl) coinEl.textContent = String(State.coins);
  if (energyEl) energyEl.textContent = String(State.energy);
  if (stpEl) {
    const cap = getForgeStepCap();
    stpEl.textContent = `${State.forgeSteps}/${cap}`;
    stpEl.style.color = State.forgeSteps >= cap ? '#ffbe3b' : '#38f28d';
  }
  updateAchievementBadge();
}

export function getUnitStatCaps(cls: UnitClass) {
  if (cls === 'capital') return { hp: 700, armor: 80, damage: 140, subDamage: 100, speed: 60, evade: 40, accuracy: 100, crit: 50 };
  if (cls === 'escort')  return { hp: 360, armor: 50, damage: 90,  subDamage: 65,  speed: 85, evade: 55, accuracy: 100, crit: 50 };
  return { hp: 160, armor: 30, damage: 55, subDamage: 40, speed: 120, evade: 70, accuracy: 100, crit: 55 };
}

export function renderStatBar(label: string, val: number, maxVal: number, color: string, valText: string | null = null): string {
  const pct = Math.max(0, Math.min(100, Math.round((val / Math.max(1, maxVal)) * 100)));
  return `<div class="sbar-item">
      <div class="sbar-top"><span class="sbar-lbl">${label}</span><span class="sbar-val">${valText !== null ? valText : val}</span></div>
      <div class="sbar-track"><div class="sbar-fill" style="width:${pct}%;background:${color}"></div></div>
    </div>`;
}

export function renderPotentialStatBar(
  label: string,
  cur: number,
  cap: number,
  scaleMax: number,
  color: string
): string {
  const safeCap = Math.max(cur, cap);
  const denom = Math.max(1, scaleMax, safeCap);
  const curPct = Math.max(0, Math.min(100, Math.round((cur / denom) * 100)));
  const capPct = Math.max(curPct, Math.min(100, Math.round((safeCap / denom) * 100)));
  const isMaxed = cur >= safeCap;
  const valHtml = isMaxed
    ? `<span style="color:#ffbe3b">+${cur}% <small>MAX</small></span>`
    : `<span>+${cur}%<span class="sbar-cap-num">/${safeCap}%</span></span>`;
  return `<div class="sbar-item">
      <div class="sbar-top"><span class="sbar-lbl">${label}</span><span class="sbar-val">${valHtml}</span></div>
      <div class="sbar-track">
        ${capPct > curPct ? `<div class="sbar-potential" style="left:${curPct}%;width:${capPct - curPct}%;--pot-col:${color}"></div>` : ''}
        <div class="sbar-fill" style="width:${curPct}%;background:${color}"></div>
      </div>
    </div>`;
}
