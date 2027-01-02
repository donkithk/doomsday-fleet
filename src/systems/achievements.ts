import {
  ACHIEVEMENT_BY_ID,
  ACHIEVEMENT_CATEGORIES,
  ACHIEVEMENT_DEFS,
  type AchievementDef
} from '../data/achievements';
import { formatSocketText, rollRandomCrystal } from '../data/crystals';
import { PART_CATALOG, RARITY_META, rollRandomPart } from '../data/parts';
import type { Part, Rarity } from '../types';
import { gameIconHtml } from './icons';
import { SFX } from './sfx';
import { Hooks, State, addCrystal, addPart } from './state';
import { toast, updateTopHUD } from './ui';

const ACH_LOCAL_KEY = 'df_claimed_achievements_v1';
const RARITY_RANK: Record<Rarity, number> = { common: 0, uncommon: 1, rare: 2, epic: 3 };

let activeFilter: string = 'all';

export function saveClaimedAchievementsLocal(): void {
  try {
    window.localStorage.setItem(ACH_LOCAL_KEY, JSON.stringify(State.claimedAchievements || []));
  } catch (_) {}
}

export function loadClaimedAchievementsLocal(): void {
  try {
    const raw = window.localStorage.getItem(ACH_LOCAL_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      const merged = new Set([...(State.claimedAchievements || []), ...arr.filter((x): x is string => typeof x === 'string')]);
      State.claimedAchievements = Array.from(merged);
    }
  } catch (_) {}
}

export function getAchievementCurrentValue(def: AchievementDef): number {
  switch (def.category) {
    case 'explore':
      return Math.max(State.exploredHexes.size, State.missionStats.explored || 0);
    case 'combat':
      return State.missionStats.wins || 0;
    case 'ruin':
      return State.missionStats.ruins || 0;
    case 'station':
      return State.missionStats.stations || 0;
    case 'fleet':
      return State.fleet.capital.length + State.fleet.escort.length + State.fleet.bot.length;
    case 'tech':
      return State.techLevel || 1;
    default:
      return 0;
  }
}

export function isAchievementClaimed(id: string): boolean {
  return (State.claimedAchievements || []).includes(id);
}

export function isAchievementClaimable(def: AchievementDef): boolean {
  return !isAchievementClaimed(def.id) && getAchievementCurrentValue(def) >= def.target;
}

export function getClaimableAchievementCount(): number {
  let count = 0;
  for (const def of ACHIEVEMENT_DEFS) {
    if (isAchievementClaimable(def)) count++;
  }
  return count;
}

export function updateAchievementBadge(): void {
  const btn = document.getElementById('ach-btn');
  const badge = document.getElementById('ach-badge');
  const cnt = getClaimableAchievementCount();
  if (btn) btn.classList.toggle('has-claimable', cnt > 0);
  if (badge) {
    if (cnt > 0) {
      badge.style.display = 'flex';
      badge.textContent = cnt > 9 ? '9+' : String(cnt);
    } else {
      badge.style.display = 'none';
      badge.textContent = '';
    }
  }
}

function rollPartWithMinRarity(minRarity?: Rarity): Part {
  if (!minRarity || minRarity === 'common') return rollRandomPart(true);
  const minRank = RARITY_RANK[minRarity] ?? 0;
  const eligible = PART_CATALOG.filter(p => p.id !== 'bg_thr' && (RARITY_RANK[p.rarity] ?? 0) >= minRank);
  if (eligible.length === 0) return rollRandomPart(true);
  // 優先依稀有度加權，但保證至少達到 minRarity
  const exact = eligible.filter(p => p.rarity === minRarity);
  const higher = eligible.filter(p => (RARITY_RANK[p.rarity] ?? 0) > minRank);
  const pool = (higher.length > 0 && Math.random() < 0.28) ? higher : (exact.length ? exact : eligible);
  return pool[Math.floor(Math.random() * pool.length)];
}

export function claimAchievement(id: string): boolean {
  const def = ACHIEVEMENT_BY_ID[id];
  if (!def || !isAchievementClaimable(def)) return false;

  if (!Array.isArray(State.claimedAchievements)) State.claimedAchievements = [];
  State.claimedAchievements.push(def.id);
  saveClaimedAchievementsLocal();

  const rw = def.reward;
  const gainedLabels: string[] = [];
  if (rw.metal) {
    State.metal += rw.metal;
    gainedLabels.push(`金屬 +${rw.metal}`);
  }
  if (rw.coins) {
    State.coins += rw.coins;
    gainedLabels.push(`金幣 +${rw.coins}`);
  }
  if (rw.energy) {
    State.energy += rw.energy;
    gainedLabels.push(`能量 +${rw.energy}`);
  }
  if (rw.parts && rw.parts > 0) {
    const names: string[] = [];
    for (let i = 0; i < rw.parts; i++) {
      const p = rollPartWithMinRarity(rw.partMinRarity);
      const [inst] = addPart(p.id, 1);
      const sk = formatSocketText(inst);
      names.push(`[${RARITY_META[p.rarity].label}]${p.name}${sk ? sk : ''}`);
    }
    gainedLabels.push(names.join('、'));
  }
  if (rw.crystals && rw.crystals > 0) {
    const cNames: string[] = [];
    for (let i = 0; i < rw.crystals; i++) {
      const c = rollRandomCrystal();
      addCrystal(c.id, 1);
      cNames.push(c.name);
    }
    gainedLabels.push(`晶石：${cNames.join('、')}`);
  }

  SFX.build();
  toast(`成就達成「${def.title}」！獲得 ${gainedLabels.join(' · ')}`, 'loot');
  updateTopHUD();
  updateAchievementBadge();
  if (State.activeTab === 'hangar') Hooks.renderHangar();
  Hooks.scheduleAutoSave('achievement_claim');
  return true;
}

function formatRewardPillsHtml(def: AchievementDef): string {
  const rw = def.reward;
  const pills: string[] = [];
  if (rw.metal) pills.push(`<span class="ach-rw-pill">${gameIconHtml('metal', 14)} ${rw.metal}</span>`);
  if (rw.coins) pills.push(`<span class="ach-rw-pill" style="color:#ffd166">${gameIconHtml('coins', 14)} ${rw.coins}</span>`);
  if (rw.energy) pills.push(`<span class="ach-rw-pill" style="color:#38a8ff">${gameIconHtml('energy', 14)} ${rw.energy}</span>`);
  if (rw.parts) {
    const rMeta = rw.partMinRarity ? RARITY_META[rw.partMinRarity] : RARITY_META.uncommon;
    pills.push(`<span class="ach-rw-pill" style="color:${rMeta.color}">${gameIconHtml('warehouse', 14)} ${rMeta.label}+部件 ×${rw.parts}</span>`);
  }
  if (rw.crystals) {
    pills.push(`<span class="ach-rw-pill" style="color:#c77dff">${gameIconHtml('crystal', 14)} 晶石 ×${rw.crystals}</span>`);
  }
  return pills.join('');
}

export function openAchievementModal(): void {
  let modal = document.getElementById('achievement-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'achievement-modal';
    modal.className = 'acct-modal-backdrop ach-modal-backdrop';
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal!.style.display = 'none';
    });
  }

  const renderModal = () => {
    const claimableCnt = getClaimableAchievementCount();
    const claimedCnt = State.claimedAchievements.length;

    const filtered = ACHIEVEMENT_DEFS.filter(def => {
      if (activeFilter === 'all') return true;
      if (activeFilter === 'claimable') return isAchievementClaimable(def);
      if (activeFilter === 'ruin') return def.category === 'ruin' || def.category === 'station';
      if (activeFilter === 'fleet') return def.category === 'fleet' || def.category === 'tech';
      return def.category === activeFilter;
    }).sort((a, b) => {
      // 可領取排最前 → 進行中 → 已領取排最後
      const sa = isAchievementClaimable(a) ? 0 : (isAchievementClaimed(a.id) ? 2 : 1);
      const sb = isAchievementClaimable(b) ? 0 : (isAchievementClaimed(b.id) ? 2 : 1);
      if (sa !== sb) return sa - sb;
      return a.target - b.target;
    });

    const filtersHtml = ACHIEVEMENT_CATEGORIES.map(c => {
      const extra = c.key === 'claimable' && claimableCnt > 0 ? ` (${claimableCnt})` : '';
      return `<button type="button" class="px-btn ach-filter-btn ${activeFilter === c.key ? 'primary' : ''}" data-ach-filter="${c.key}">${c.label}${extra}</button>`;
    }).join('');

    const cardsHtml = filtered.length === 0
      ? `<div class="ok-box" style="text-align:center;padding:18px">此分類暫無項目。</div>`
      : filtered.map(def => {
          const cur = getAchievementCurrentValue(def);
          const pct = Math.min(100, Math.round((cur / Math.max(1, def.target)) * 100));
          const claimed = isAchievementClaimed(def.id);
          const claimable = isAchievementClaimable(def);
          const stateCls = claimable ? 'is-claimable' : (claimed ? 'is-claimed' : '');
          return `
            <div class="ach-card ${stateCls}">
              <div class="ach-card-top">
                <div class="ach-ico-box">${gameIconHtml(def.icon, 36)}</div>
                <div class="ach-info">
                  <div class="ach-title-row">
                    <span class="ach-title">${def.title}</span>
                    <span class="ach-prog-txt">${Math.min(cur, def.target).toLocaleString()} / ${def.target.toLocaleString()}</span>
                  </div>
                  <div class="ach-desc">${def.desc}</div>
                  <div class="ach-bar"><div style="width:${pct}%;background:${claimed ? '#5f7699' : (claimable ? '#ffbe3b' : '#00e5ff')}"></div></div>
                </div>
              </div>
              <div class="ach-card-foot">
                <div class="ach-rewards">${formatRewardPillsHtml(def)}</div>
                ${claimable
                  ? `<button type="button" class="px-btn amber ach-claim-btn" data-claim-ach="${def.id}">領取獎勵</button>`
                  : (claimed
                      ? `<span class="ach-done-tag">✓ 已領取</span>`
                      : `<span class="ach-lock-tag">${pct}%</span>`)}
              </div>
            </div>`;
        }).join('');

    modal!.innerHTML = `
      <div class="ach-modal-card">
        <div class="ach-modal-head">
          <div class="ach-modal-title-wrap">
            ${gameIconHtml('trophy', 24)}
            <div>
              <div class="ach-modal-title">星際成就與里程碑</div>
              <div class="ach-modal-sub">已完成 ${claimedCnt} / ${ACHIEVEMENT_DEFS.length}${claimableCnt > 0 ? ` · <b style="color:#ffbe3b">${claimableCnt} 項可領取</b>` : ''}</div>
            </div>
          </div>
          <button type="button" id="ach-close-btn" class="px-btn" style="padding:5px 10px;font-size:12px">✕</button>
        </div>
        <div class="ach-filter-row">${filtersHtml}</div>
        <div class="ach-list">${cardsHtml}</div>
      </div>
    `;

    modal!.querySelector('#ach-close-btn')?.addEventListener('click', () => {
      SFX.unlock();
      SFX.click();
      modal!.style.display = 'none';
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-ach-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        SFX.click();
        activeFilter = btn.dataset.achFilter || 'all';
        renderModal();
      });
    });

    modal!.querySelectorAll<HTMLButtonElement>('[data-claim-ach]').forEach(btn => {
      btn.addEventListener('click', () => {
        SFX.unlock();
        const id = btn.dataset.claimAch;
        if (id && claimAchievement(id)) {
          renderModal();
        }
      });
    });
  };

  renderModal();
  modal.style.display = 'flex';
}
