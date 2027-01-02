export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic';
export type UnitClass = 'capital' | 'escort' | 'bot';
export type PartCategory = 'ship' | 'bot';
export type SlotKey = 'hull' | 'core' | 'engine' | 'bridge' | 'weapon1' | 'armor' | 'weapon2' | 'gadget';
export type CrewRank = 'common' | 'rare' | 'epic' | 'legendary';
export type CrewRole = 'captain' | 'crew' | 'pilot';
export type ActiveTab = 'explore' | 'hangar' | 'battle' | 'settings';
export type HangarTab = 'build' | 'refit' | 'inv' | 'tech' | 'crew';

export interface RarityMeta {
  label: string;
  color: string;
  mult: number;
  weight: number;
}

export interface SlotDef {
  key: SlotKey;
  label: string;
  required: boolean;
}

export interface PartStats {
  hp?: number;
  armor?: number;
  energyCap?: number;
  speed?: number;
  evade?: number;
  accuracy?: number;
  crit?: number;
  lockSpeed?: number;
  ecm?: number;
  damage?: number;
  fireRate?: number;
  range?: number;
  weaponType?: string;
  subDamage?: number;
  subRate?: number;
  subType?: string;
  regen?: number;
  slots?: number;
  size?: number;
}

export interface Part {
  id: string;
  name: string;
  category: PartCategory;
  shipClass?: 'capital' | 'escort';
  slot: SlotKey;
  rarity: Rarity;
  powerDelta: number;
  stats: PartStats;
  color: string;
  style: string;
}

export interface CrystalStats {
  hpPct?: number;
  damagePct?: number;
  armorFlat?: number;
  speedFlat?: number;
  evadeFlat?: number;
  accuracyFlat?: number;
  critFlat?: number;
  powerDeltaFlat?: number;
  regenFlat?: number;
}

export interface TechCrystal {
  id: string;
  name: string;
  color: string;
  rarity: Rarity;
  stats: CrystalStats;
  desc: string;
}

export interface PartInstance {
  uid: string;
  partId: string;
  sockets: 0 | 1 | 2;
  crystals: Array<string | null>;
}

export type LoadOut = Partial<Record<SlotKey, string>>;
export type LoadOutMeta = Partial<Record<SlotKey, PartInstance>>;

export interface UnitStats {
  hp: number;
  armor: number;
  energyCap: number;
  energyUse: number;
  powerOver: boolean;
  speed: number;
  evade: number;
  accuracy: number;
  crit: number;
  lockSpeed: number;
  ecm: number;
  damage: number;
  fireRate: number;
  range: number;
  weaponType: string;
  subDamage: number;
  subRate: number;
  subType: string | null;
  regen: number;
  size: number;
  hullColor: string;
  armorColor: string | null;
  armorStyle: string | null;
  weaponColor: string;
  weaponStyle: string;
  subWeaponColor: string | null;
  subWeaponStyle: string | null;
  engineColor: string;
  engineStyle: string;
  bridgeColor: string;
  bridgeStyle: string;
  coreColor: string;
  coreStyle: string;
  gadgetColor: string | null;
  gadgetStyle: string | null;
  hullStyle: string;
  missingRequired: string[];
}

export interface FleetUnit {
  id: string;
  cls: UnitClass;
  name: string;
  loadOut: LoadOut;
  loadOutMeta?: LoadOutMeta;
  hpRatio: number;
}

export interface BuildJob {
  id: string;
  cls: UnitClass;
  name: string;
  loadOut: LoadOut;
  loadOutMeta?: LoadOutMeta;
  stage: 'fueling' | 'building';
  done: number;
  need: number;
  totalTime?: number;
  timeLeft: number;
}

export type CrewPersonality =
  | 'brave'
  | 'timid'
  | 'calm'
  | 'reckless'
  | 'cautious'
  | 'sniper'
  | 'decisive'
  | 'cunning'
  | 'steady'
  | 'aggressive'
  | 'guardian'
  | 'skirmisher';

export interface CrewSkill {
  name: string;
  desc: string;
}

export interface CrewMember {
  id: string;
  name: string;
  gender: 'male' | 'female';
  rank: CrewRank;
  role: CrewRole;
  hp: number;
  atk: number;
  def: number;
  spd: number;
  atkMax?: number;
  defMax?: number;
  spdMax?: number;
  personality?: CrewPersonality;
  battles?: number;
  skill: CrewSkill;
  skill2?: CrewSkill | null;
  color: string;
  hair: string;
  accent: string;
  assignedUnitId: string | null;
}

export interface TechDef {
  id: string;
  branch: string;
  name: string;
  tier: number;
  max: number;
  req?: string[];
  reqAny2?: string[];
  desc: string;
}

export interface MissionStats {
  battleExp: number;
  explored: number;
  ruins: number;
  wins: number;
  stations: number;
}

export interface LevelUpTask {
  name: string;
  stat: keyof MissionStats;
  target: number;
}

export interface MapObject {
  id: string;
  type: 'enemy' | 'ruin' | 'station';
  q: number;
  r: number;
  lat: number;
  lng: number;
  level?: number;
  metal?: number;
  energy?: number;
  lastUsedAt?: number;
}

export interface OutpostModuleState {
  lv: number;
  data?: Record<string, unknown>;
}

export interface OutpostState {
  id: string;
  name: string;
  q: number;              // 2×2 斜向平行四邊形錨點：(q,r), (q+1,r), (q,r+1), (q+1,r+1)
  r: number;
  lat: number;
  lng: number;
  level: number;
  createdAt: number;
  lastMovedAt: number;
  lastRepairAt: number;
  modules: Record<string, OutpostModuleState>;
}

export type RaidTier = 1 | 2 | 3;
export type RaidStatus = 'dormant' | 'active' | 'defeated' | 'expired';

export interface RaidContributor {
  playerId: string;
  fleetName: string;
  damage: number;
  sorties: number;
  claimed?: boolean;
}

export interface RaidBossState {
  id: string;
  tier: RaidTier;
  name: string;
  q: number;
  r: number;
  maxHp: number;
  hp: number;
  status: RaidStatus;
  startedAt: number | null;
  expiresAt: number | null;
  defeatedAt: number | null;
  myDamage: number;
  mySorties: number;
  claimed: boolean;
  totalPlayers: number;
  contributors?: RaidContributor[];
  isTest?: boolean;
  serverUpdatedAt?: number | null;
}

export interface GameState {
  fleetName: string;
  metal: number;
  coins: number;
  tech: Record<string, number>;
  techLevel: number;
  techExp: number;
  techPoints: number;
  missionStats: MissionStats;
  energy: number;
  forgeSteps: number;
  stepCarry: number;
  buildQueue: BuildJob[];
  crew: CrewMember[];
  crewPool: CrewMember[];
  recruitSecLeft: number;
  fleet: Record<UnitClass, FleetUnit[]>;
  inventory: Record<string, number>;
  partInstances: PartInstance[];
  crystals: Record<string, number>;
  playerPos: { lat: number; lng: number };
  exploredHexes: Set<string>;
  mapObjects: MapObject[];
  outposts: OutpostState[];
  raidBosses: RaidBossState[];
  claimedAchievements: string[];
  simMode: boolean;
  gpsWatchId: number | null;
  playerHeading: number;
  targetHeading: number;
  radarPulse: number;
  activeTab: ActiveTab;
  hangarTab: HangarTab;
  buildClass: UnitClass;
  buildDraft: LoadOut;
  buildDraftUids: Partial<Record<SlotKey, string>>;
  refitUnitId: string | null;
  refitPreview: { slot: SlotKey; partId: string; partUid?: string } | null;
  invFilter: string;
  invSlotFilter: string;
  invSort: string;
  crewRoleFilter: string;
  crewSort: string;
}

export interface SpriteUnitLike {
  cls: UnitClass;
  hullColor?: string;
  hullStyle?: string;
  armorColor?: string | null;
  armorStyle?: string | null;
  weaponColor?: string;
  weaponStyle?: string;
  subWeaponColor?: string | null;
  subWeaponStyle?: string | null;
  engineColor?: string;
  engineStyle?: string;
  bridgeColor?: string;
  bridgeStyle?: string;
  coreColor?: string;
  coreStyle?: string;
  gadgetColor?: string | null;
  gadgetStyle?: string | null;
  size?: number;
}

export interface Fighter extends SpriteUnitLike {
  id: string;
  name: string;
  team: 'ally' | 'enemy';
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  heading: number;
  hp: number;
  maxHp: number;
  shield: number;
  armor: number;
  damage: number;
  fireRate: number;
  range: number;
  speed: number;
  evade: number;
  accuracy: number;
  crit: number;
  weaponType: string;
  subDamage: number;
  subRate: number;
  subType: string | null;
  regen: number;
  cdMain: number;
  cdSub: number;
  target: Fighter | null;
  phase: number;
  alive: boolean;
  personality?: CrewPersonality;
  pilotId?: string | null;
}

export interface BattleOptions {
  mode?: 'sim' | 'explore' | 'raid';
  useMaxPreset?: boolean;
  sourceObjId?: string | null;
  level?: number;
  raidId?: string | null;
}

export interface WindowDebugExtensions {
  State?: GameState;
  FleetCloud?: unknown;
  updateTopHUD?: () => void;
  renderHangar?: () => void;
  toast?: (msg: string, type?: string) => void;
  supabase?: unknown;
}

declare global {
  interface Window extends WindowDebugExtensions {}
}
