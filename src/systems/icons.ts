import iconBattle from '../assets/icons/battle.webp';
import iconBuild from '../assets/icons/build.webp';
import iconCloud from '../assets/icons/cloud.webp';
import iconCoins from '../assets/icons/coins.webp';
import iconCrew from '../assets/icons/crew.webp';
import iconCrystal from '../assets/icons/crystal.webp';
import iconEnergy from '../assets/icons/energy.webp';
import iconExplore from '../assets/icons/explore.webp';
import iconMetal from '../assets/icons/metal.webp';
import iconOutpost from '../assets/icons/outpost.webp';
import iconRaid from '../assets/icons/raid.webp';
import iconRefit from '../assets/icons/refit.webp';
import iconSalvo from '../assets/icons/salvo.webp';
import iconSettings from '../assets/icons/settings.webp';
import iconShield from '../assets/icons/shield.webp';
import iconSound from '../assets/icons/sound.webp';
import iconSteps from '../assets/icons/steps.webp';
import iconTarget from '../assets/icons/target.webp';
import iconTech from '../assets/icons/tech.webp';
import iconTechBuildCost from '../assets/icons/tech_build_cost.webp';
import iconTechBuildTime from '../assets/icons/tech_build_time.webp';
import iconTechCombatCore from '../assets/icons/tech_combat_core.webp';
import iconTechCrewCap from '../assets/icons/tech_crew_cap.webp';
import iconTechFleetCap from '../assets/icons/tech_fleet_cap.webp';
import iconTechForgeCap from '../assets/icons/tech_forge_cap.webp';
import iconTechOutpostBase from '../assets/icons/tech_outpost_base.webp';
import iconTechRadarAmp from '../assets/icons/tech_radar_amp.webp';
import iconTechRuinSensor from '../assets/icons/tech_ruin_sensor.webp';
import iconTechStepOverflow from '../assets/icons/tech_step_overflow.webp';
import iconTrophy from '../assets/icons/trophy.webp';
import iconWarehouse from '../assets/icons/warehouse.webp';
import footerBgUrl from '../assets/ui-footer-bg.webp';

export type GameIconId =
  | 'metal'
  | 'coins'
  | 'energy'
  | 'steps'
  | 'refit'
  | 'build'
  | 'warehouse'
  | 'tech'
  | 'crew'
  | 'explore'
  | 'outpost'
  | 'raid'
  | 'battle'
  | 'salvo'
  | 'shield'
  | 'crystal'
  | 'cloud'
  | 'sound'
  | 'settings'
  | 'target'
  | 'trophy'
  | 'tech_build_cost'
  | 'tech_forge_cap'
  | 'tech_fleet_cap'
  | 'tech_radar_amp'
  | 'tech_outpost_base'
  | 'tech_build_time'
  | 'tech_combat_core'
  | 'tech_ruin_sensor'
  | 'tech_crew_cap'
  | 'tech_step_overflow';

export const GAME_ICONS: Record<GameIconId, string> = {
  metal: iconMetal,
  coins: iconCoins,
  energy: iconEnergy,
  steps: iconSteps,
  refit: iconRefit,
  build: iconBuild,
  warehouse: iconWarehouse,
  tech: iconTech,
  crew: iconCrew,
  explore: iconExplore,
  outpost: iconOutpost,
  raid: iconRaid,
  battle: iconBattle,
  salvo: iconSalvo,
  shield: iconShield,
  crystal: iconCrystal,
  cloud: iconCloud,
  sound: iconSound,
  settings: iconSettings,
  target: iconTarget,
  trophy: iconTrophy,
  tech_build_cost: iconTechBuildCost,
  tech_forge_cap: iconTechForgeCap,
  tech_fleet_cap: iconTechFleetCap,
  tech_radar_amp: iconTechRadarAmp,
  tech_outpost_base: iconTechOutpostBase,
  tech_build_time: iconTechBuildTime,
  tech_combat_core: iconTechCombatCore,
  tech_ruin_sensor: iconTechRuinSensor,
  tech_crew_cap: iconTechCrewCap,
  tech_step_overflow: iconTechStepOverflow,
};

export const TECH_ICON_MAP: Record<string, GameIconId> = {
  build_cost: 'tech_build_cost',
  forge_cap: 'tech_forge_cap',
  fleet_cap: 'tech_fleet_cap',
  radar_amp: 'tech_radar_amp',
  outpost_base: 'tech_outpost_base',
  build_time: 'tech_build_time',
  combat_core: 'tech_combat_core',
  ruin_sensor: 'tech_ruin_sensor',
  crew_cap: 'tech_crew_cap',
  step_overflow: 'tech_step_overflow',
};

export function gameIconHtml(id: GameIconId, size = 18, extraClass = ''): string {
  const src = GAME_ICONS[id];
  return `<img class="g-ico${extraClass ? ` ${extraClass}` : ''}" src="${src}" width="${size}" height="${size}" alt="" aria-hidden="true" draggable="false" />`;
}

export function hydrateStaticIcons(): void {
  document.documentElement.style.setProperty('--footer-bg-url', `url("${footerBgUrl}")`);
  document.querySelectorAll<HTMLImageElement>('img[data-gicon]').forEach(img => {
    const id = img.dataset.gicon as GameIconId | undefined;
    if (id && GAME_ICONS[id]) {
      img.src = GAME_ICONS[id];
    }
  });
}
