import type { LevelUpTask, TechDef } from '../types';

export const TECH_DEFS: TechDef[] = [
  // T1 共同起點
  { id: 'build_cost',    branch: '工業', name: '精密鑄造工藝', tier: 1, max: 3, req: [],                                          desc: '每級 -10% 開發/換裝步數' },
  // T2 四系分支
  { id: 'forge_cap',     branch: '工業', name: '動能儲能擴容', tier: 2, max: 3, req: ['build_cost'],                              desc: '每級 +1,500 動能上限' },
  { id: 'fleet_cap',     branch: '軍事', name: '指揮編制擴張', tier: 2, max: 3, req: ['build_cost'],                              desc: '機+3/副+1 (Lv3 主+1)' },
  { id: 'radar_amp',     branch: '探索', name: '被動雷達增幅', tier: 2, max: 3, req: ['build_cost'],                              desc: '掃描耗能 -4⚡，外圈擴散↑' },
  { id: 'outpost_base',  branch: '基地', name: '星域駐點建設', tier: 2, max: 3, req: ['build_cost'],                              desc: '解鎖駐點，每級上限+1（30分全修）' },
  // T3 核心強化
  { id: 'build_time',    branch: '工業', name: '船塢流水線',   tier: 3, max: 3, req: ['forge_cap'],                               desc: '開發 -15%｜自然維修加速' },
  { id: 'combat_core',   branch: '軍事', name: '武裝裝甲整合', tier: 3, max: 3, req: ['fleet_cap'],                               desc: '每級 傷害+12%｜HP+15%' },
  { id: 'ruin_sensor',   branch: '探索', name: '廢墟補給超頻', tier: 3, max: 3, req: ['radar_amp'],                               desc: '雙件掉率+5%｜站CD-4m' },
  { id: 'crew_cap',      branch: '基地', name: '艦員宿舍擴建', tier: 3, max: 5, req: ['outpost_base'],                            desc: '每級人員上限 +10（20→70）' },
  // T4 終極（需任兩條 T3 滿級）
  { id: 'step_overflow', branch: '終極', name: '步數超頻轉化', tier: 4, max: 1, reqAny2: ['build_time', 'combat_core', 'ruin_sensor'], desc: '溢出步數轉金屬金幣｜戰鬥耗能減半' }
];

export const TECH_BY_ID: Record<string, TechDef> = Object.fromEntries(TECH_DEFS.map(t => [t.id, t]));

export function getLevelUpTasks(lv: number): LevelUpTask[] {
  if (lv === 1) {
    return [
      { name: '累積戰鬥 EXP', stat: 'battleExp', target: 60 },
      { name: '探索未知星域', stat: 'explored',  target: 8 },
      { name: '搜刮廢墟遺蹟', stat: 'ruins',     target: 2 }
    ];
  }
  if (lv === 2) {
    return [
      { name: '累積戰鬥 EXP', stat: 'battleExp', target: 160 },
      { name: '探索未知星域', stat: 'explored',  target: 18 },
      { name: '造訪補給站',   stat: 'stations',  target: 1 }
    ];
  }
  if (lv === 3) {
    return [
      { name: '累積戰鬥 EXP', stat: 'battleExp', target: 300 },
      { name: '擊敗異星敵訊', stat: 'wins',      target: 3 },
      { name: '搜刮廢墟遺蹟', stat: 'ruins',     target: 5 }
    ];
  }
  return [
    { name: '累積戰鬥 EXP', stat: 'battleExp', target: lv * 120 },
    { name: '探索未知星域', stat: 'explored',  target: lv * 8 },
    { name: '擊敗異星敵訊', stat: 'wins',      target: lv }
  ];
}

export function getNextTechExpTarget(lv: number): number {
  const tasks = getLevelUpTasks(lv);
  const expTask = tasks.find(t => t.stat === 'battleExp');
  return expTask ? expTask.target : Math.max(60, lv * 120);
}
