import type { SpriteUnitLike } from '../types';

/* =========================================================
 * 4. 像素飛船與異星生物程式碼繪製引擎 (精細多層像素版)
 * ========================================================= */
export function shadeHex(hex: string | undefined, delta: number): string {
  if (!hex || hex[0] !== '#' || (hex.length !== 7)) return hex || '#6ea8fe';
  const num = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, ((num >> 16) & 255) + delta));
  const g = Math.max(0, Math.min(255, ((num >> 8) & 255) + delta));
  const b = Math.max(0, Math.min(255, (num & 255) + delta));
  return `rgb(${r},${g},${b})`;
}

export interface DrawShipOptions {
  scale?: number;
  flicker?: number;
  facingLeft?: boolean;
  shield?: number;
}

export function drawPixelShip(ctx: CanvasRenderingContext2D, x: number, y: number, unit: SpriteUnitLike, opts: DrawShipOptions = {}): void {
  const scale = opts.scale || 1;
  const flicker = opts.flicker || 0;
  const facingLeft = !!opts.facingLeft;
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  if (facingLeft) ctx.scale(-1, 1);

  const hull = unit.hullColor || '#6ea8fe';
  const hullDark = shadeHex(hull, -58);
  const hullMid = shadeHex(hull, -22);
  const hullHi = shadeHex(hull, 48);
  const armor = unit.armorColor;
  const armorDark = armor ? shadeHex(armor, -45) : null;
  const wCol = unit.weaponColor || '#00e5ff';
  const style = unit.hullStyle || '';

  if (unit.cls === 'capital') {
    // 修長銳利星際無畏艦比例（約 46 長 × 14 高，氣勢十足唔臃腫）
    const s = scale * (unit.size || 1) * 0.85;
    const p = (gx: number, gy: number, gw: number, gh: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(Math.round(gx * s), Math.round(gy * s), Math.max(1, Math.round(gw * s)), Math.max(1, Math.round(gh * s))); };
    const fLen = 4 + Math.round(flicker * 4);
    const isTitan = style === 'titan';

    // 三組高能推進尾焰
    p(-23 - fLen, -5, fLen, 2, '#00e5ff'); p(-23 - fLen + 1, -4, Math.max(1, fLen - 1), 1, '#fff');
    p(-23 - fLen, -1, fLen + 2, 2, flicker > 0.5 ? '#ffbe3b' : '#00e5ff'); p(-22 - fLen, -1, Math.max(1, fLen), 1, '#fff');
    p(-23 - fLen,  3, fLen, 2, '#00e5ff'); p(-23 - fLen + 1,  4, Math.max(1, fLen - 1), 1, '#fff');

    // 修長黑色外框陰影
    p(-22, -6, 36, 12, '#070e1e');
    // 引擎艙外殼與噴口
    p(-23, -5, 5, 3, '#25385c'); p(-22, -4, 2, 1, '#0b1324');
    p(-23, -2, 6, 4, '#1d2d4a'); p(-22, -1, 2, 2, '#0b1324');
    p(-23,  2, 5, 3, '#25385c'); p(-22,  3, 2, 1, '#0b1324');

    // 收窄後掠側舷翼（Titan 稍微厚實啲，依然保持修長）
    if (isTitan) {
      p(-18, -8, 22, 3, armorDark || hullDark); p(-16, -7, 19, 2, hull); p(-14, -7, 14, 1, hullHi);
      p(-18,  5, 22, 3, armorDark || hullDark); p(-16,  5, 19, 2, hull);
      p(-8, -8, 8, 1, wCol); p(-8, 7, 8, 1, wCol);
    } else {
      p(-17, -7, 18, 2, hullDark); p(-15, -7, 15, 1, hullHi);
      p(-17,  5, 18, 2, hullDark); p(-15,  6, 15, 1, hullMid);
    }

    // 選配裝甲裙板
    if (armor) {
      p(-15, -5, 24, 1, armor); p(-15, 4, 24, 1, armor);
      p(-9, -6, 1, 12, armorDark || hullDark); p(3, -5, 1, 10, armorDark || hullDark);
    }

    // 修長多層主艦體
    p(-18, -5, 30, 10, hullDark);
    p(-17, -4, 30, 8, hullMid);
    p(-16, -3, 29, 6, hull);
    p(-15, -3, 26, 1, hullHi);
    p(-15,  2, 26, 1, hullDark);

    // 漸縮超長艦艏尖錐 & 主砲槽
    p(12, -3, 8, 6, hullDark);
    p(13, -2, 8, 4, hull);
    p(14, -2, 6, 1, hullHi);
    p(20, -1, 5, 2, hullHi);
    p(24, -1, 2, 2, '#d9fbff');
    // 艦身裝甲刻線與艙燈
    p(-14, -1, 26, 2, '#0e1b33');
    p(-10, 0, 2, 1, '#38f28d'); p(-4, 0, 2, 1, '#ffbe3b'); p(2, 0, 2, 1, '#00e5ff'); p(8, 0, 2, 1, '#00e5ff');
    p(-12, -4, 1, 8, '#0a1428'); p(0, -4, 1, 8, '#0a1428'); p(10, -4, 1, 8, '#0a1428');

    // 精巧艦橋指揮塔（靠後放置更顯修長）
    p(-11, -2, 8, 4, '#10203a');
    p(-10, -1, 6, 2, '#294875');
    p(-9, -1, 4, 1, '#00e5ff');
    p(-6, -1, 1, 1, '#fff');

    // 雙聯裝前置主砲管
    p(8, -5, 11, 1, '#22324d'); p(16, -5, 5, 1, wCol); p(20, -5, 1, 1, '#fff');
    p(8,  4, 11, 1, '#22324d'); p(16,  4, 5, 1, wCol); p(20,  4, 1, 1, '#fff');
    // 警示微燈
    p(-16, -6, 1, 1, flicker > 0.5 ? '#ff3b5c' : '#5e1424');
    p(-16,  5, 1, 1, flicker > 0.5 ? '#38f28d' : '#114d2c');

  } else if (unit.cls === 'escort') {
    // 高精細多層像素副艦（整體放大 0.8x 密度，質感追平主艦）
    const s = scale * (unit.size || 1) * 0.82;
    const p = (gx: number, gy: number, gw: number, gh: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(Math.round(gx * s), Math.round(gy * s), Math.max(1, Math.round(gw * s)), Math.max(1, Math.round(gh * s))); };
    const fLen = 3 + Math.round(flicker * 4);

    // 雙離子推進器尾焰（核心白熾 + 外層光束）
    p(-13 - fLen, -5, fLen, 3, '#00e5ff');
    p(-13 - fLen + 1, -4, Math.max(1, fLen - 1), 1, '#d9fbff');
    p(-13 - fLen,  2, fLen, 3, flicker > 0.5 ? '#ffbe3b' : '#00e5ff');
    p(-13 - fLen + 1,  3, Math.max(1, fLen - 1), 1, '#fff8d6');
    p(-13, -4, 1, 1, '#fff'); p(-13, 3, 1, 1, '#fff');

    if (style === 'seraph') {
      // 熾天使前掠重巡艦
      p(-12, -10, 22, 20, '#070e1e');
      p(-10, -10, 12, 4, hullDark); p(-7, -9, 13, 3, hull); p(-2, -9, 8, 1, hullHi);
      p(-10,   6, 12, 4, hullDark); p(-7,  6, 13, 3, hull);
      p( 3, -10, 4, 2, wCol); p(3, 8, 4, 2, wCol);
      p(-11, -5, 22, 10, hullMid); p(-10, -4, 20, 8, hull); p(-8, -4, 15, 2, hullHi);
      p(-10, 2, 18, 2, hullDark);
    } else if (style === 'striker') {
      // 獵隼銳利三角突擊艦
      p(-12, -8, 24, 16, '#070e1e');
      p(-11, -8, 13, 4, hullDark); p(-9, -7, 11, 2, hull); p(-6, -7, 7, 1, hullHi);
      p(-11,  4, 13, 4, hullDark); p(-9,  5, 11, 2, hull);
      p(-11, -4, 21, 8, hullMid); p(-9, -3, 19, 6, hull); p(-7, -3, 15, 2, hullHi);
      p(-9, 2, 16, 1, hullDark);
    } else {
      // 標準護衛艦（多層裝甲板＋側翼砲艙）
      p(-12, -8, 23, 16, '#070e1e');
      p(-10, -8, 12, 4, hullDark); p(-8, -7, 10, 2, hull); p(-6, -7, 6, 1, hullHi);
      p(-10,  4, 12, 4, hullDark); p(-8,  5, 10, 2, hull);
      p(-11, -4, 20, 8, hullMid); p(-10, -3, 18, 6, hull); p(-8, -3, 14, 2, hullHi);
      p(-10, 2, 17, 1, hullDark);
    }

    // 引擎噴管外殼 + 內部發光環
    p(-12, -5, 3, 3, '#1e2f4d'); p(-12, -4, 1, 1, '#00e5ff');
    p(-12,  2, 3, 3, '#1e2f4d'); p(-12,  3, 1, 1, '#00e5ff');

    // 裝甲覆蓋層與接縫線
    if (armor) {
      p(-7, -5, 11, 1, armor); p(-7, 4, 11, 1, armor);
      p(-3, -5, 2, 10, armorDark || hullDark);
      p(-2, -4, 1, 8, armor);
    }
    // 船體細節接縫與反應堆散熱孔
    p(-8, -1, 6, 2, hullDark);
    p(-7,  0, 4, 1, '#00e5ff');
    p(-4, -3, 1, 6, '#0c182e');
    // 艦艏尖錐與側翼防空砲管
    p(8, -3, 6, 6, hullMid); p(9, -2, 5, 4, hull); p(13, -1, 4, 2, hullHi);
    p(3, -7, 7, 2, '#1e2f4d'); p(5, -7, 6, 1, wCol); p(10, -7, 1, 1, '#fff');
    p(3,  5, 7, 2, '#1e2f4d'); p(5,  6, 6, 1, wCol); p(10,  6, 1, 1, '#fff');
    // 駕駛艙發光罩（多層高光玻璃）
    p(1, -2, 6, 4, '#081529');
    p(2, -1, 4, 2, '#00e5ff');
    p(3, -1, 2, 1, '#ffffff');
    // 頂部天線微燈
    p(-1, -6, 1, 2, '#9ad1ff');
    p(-1, -6, 1, 1, flicker > 0.5 ? '#ff5c7a' : '#ffbe3b');

  } else {
    // 真·人形裝甲戰鬥機械人（頭部護目鏡 + 胸甲核心 + 雙肩甲 + 武器臂 + 雙腿推進器）
    const s = scale * 0.78;
    const p = (gx: number, gy: number, gw: number, gh: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(Math.round(gx * s), Math.round(gy * s), Math.max(1, Math.round(gw * s)), Math.max(1, Math.round(gh * s))); };
    const fLen = 2 + Math.round(flicker * 3);

    // 背部噴射背包與推進火焰
    p(-7, -3, 3, 6, '#1f2f4a');
    p(-7 - fLen, -2, fLen, 2, flicker > 0.5 ? '#ffbe3b' : '#00e5ff');
    p(-7 - fLen + 1, -2, Math.max(1, fLen - 1), 1, '#fff');
    p(-7 - fLen, 1, fLen, 2, '#00e5ff');

    // 雙腿與推進腳掌（略呈前後衝鋒姿勢）
    p(-3, 5, 3, 4, hullDark); p(-2, 8, 4, 2, '#223557'); // 後腿
    p( 1, 5, 3, 4, hullMid);  p( 2, 8, 4, 2, '#334d75'); // 前腿
    p(-3, 5, 1, 2, '#00e5ff'); p(2, 5, 1, 2, '#00e5ff');  // 膝部關節燈

    // 裝甲軀幹＋陰影外框
    p(-5, -4, 10, 10, '#070e1e');
    p(-4, -3, 8, 8, armor || hullMid);
    p(-3, -2, 6, 6, hull);
    p(-3, -2, 5, 1, hullHi); // 胸甲高光邊
    // 胸口發光反應堆核心
    p(-1, 0, 4, 3, '#0b182e');
    p( 0, 1, 2, 1, '#00e5ff');
    p( 1, 1, 1, 1, '#ffffff');

    // 機械人頭部＋發光護目鏡＋V型天線
    p(-3, -9, 7, 6, '#070e1e');
    p(-2, -8, 5, 4, hull);
    p(-2, -8, 4, 1, hullHi);
    p( 0, -7, 3, 2, '#0a1426');
    p( 1, -6, 2, 1, style === 'blade' ? '#ff5c7a' : '#00e5ff'); // 發光護目鏡
    // V型指揮天線
    p(-1, -10, 1, 2, '#ffbe3b'); p(2, -10, 1, 2, '#ffbe3b');

    // 雙肩裝甲護肩
    p(-6, -4, 4, 4, armorDark || hullDark);
    p(-5, -3, 2, 2, hullHi);
    p( 2, -4, 4, 4, armor || hullDark);
    p( 3, -3, 2, 1, hullHi);

    // 依機型區分右手武裝（mech 重砲盾 / blade 光束刃 / drone 雙聯步槍）
    if (style === 'mech') {
      p( 4, -2, 3, 8, armor || '#3b5680'); p(5, -1, 1, 6, hullHi); // 重裝光盾
      p( 5,  1, 7, 3, '#1e2f4d'); p(7, 2, 5, 1, wCol); p(11, 2, 1, 1, '#fff'); // 重粒子砲
    } else if (style === 'blade') {
      p( 4,  0, 4, 2, '#223557');
      p( 7, -2, 8, 2, wCol); p(8, -1, 6, 1, '#ffffff'); // 超長高熱光束軍刀
    } else {
      p( 4,  0, 7, 2, '#1e2f4d');
      p( 6,  0, 5, 1, wCol); p(10, 0, 1, 1, '#fff'); // 電漿突擊步槍
      p(-1, -6, 2, 1, wCol); // 頭頂感應器
    }
  }

  // 能量護盾（雙層像素六角框）
  if ((opts.shield || 0) > 0) {
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.85)';
    ctx.lineWidth = 1;
    const r = Math.round((unit.cls === 'capital' ? 22 : (unit.cls === 'escort' ? 13 : 9)) * (scale || 1));
    ctx.strokeRect(-r, -Math.round(r * 0.68), r * 2, Math.round(r * 1.36));
    ctx.strokeStyle = 'rgba(217, 251, 255, 0.4)';
    ctx.strokeRect(-r + 2, -Math.round(r * 0.68) + 2, r * 2 - 4, Math.round(r * 1.36) - 4);
  }
  ctx.restore();
}

export function drawPixelAlien(ctx: CanvasRenderingContext2D, x: number, y: number, unit: SpriteUnitLike, opts: { flicker?: number } = {}): void {
  const flicker = opts.flicker || 0;
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));

  const body = unit.hullColor || '#a83bff';
  const dark = shadeHex(body, -60);
  const hi = shadeHex(body, 45);
  const core = unit.weaponColor || '#ff3b5c';
  const tw = flicker > 0.5 ? 1 : -1;

  const s = 1.25;
  const p = (gx: number, gy: number, gw: number, gh: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(Math.round(gx * s), Math.round(gy * s), Math.max(1, Math.round(gw * s)), Math.max(1, Math.round(gh * s))); };

  if (unit.cls === 'capital') {
    // 高精細異星生物母艦（分節骨甲 + 六觸手光梢 + 雙前顎 + 魔眼核心）
    p(-18, -11, 34, 22, '#14041f');
    // 6 條波動觸手 + 末端發光胞囊
    p(11, -10 + tw, 9, 2, '#5c1475'); p(18, -10 + tw, 3, 2, core);
    p(12,  -6 - tw, 8, 2, '#7b1fa2'); p(19,  -6 - tw, 2, 1, '#fff3b0');
    p(11,  -2 + tw, 10, 2, '#5c1475'); p(20, -2 + tw, 2, 2, core);
    p(11,   2 - tw, 10, 2, '#7b1fa2'); p(20,  2 - tw, 2, 2, core);
    p(12,   6 + tw, 8, 2, '#5c1475'); p(19,   6 + tw, 2, 1, '#fff3b0');
    p(11,   9 - tw, 7, 2, '#4a1060'); p(17,   9 - tw, 2, 1, core);
    // 外層背甲與棘刺
    p(-14, -10, 26, 20, dark);
    p(-12,  -8, 23, 16, body);
    p(-10,  -8, 17, 2, hi);
    p(-10,   6, 15, 2, '#2d083d');
    // 甲殼分節骨紋
    p(-4, -9, 2, 18, dark); p(2, -8, 2, 16, dark); p(8, -7, 2, 14, dark);
    p(-3, -6, 1, 2, core); p(3, -5, 1, 2, core); p(-3, 4, 1, 2, core); p(3, 3, 1, 2, core);
    // 前顎雙巨螯
    p(-18, -8, 7, 4, '#6a1b9a'); p(-20, -7, 3, 2, core); p(-21, -6, 1, 1, '#fff');
    p(-18,  4, 7, 4, '#6a1b9a'); p(-20,  5, 3, 2, core); p(-21,  6, 1, 1, '#fff');
    // 魔眼生物主核
    p(-11, -4, 8, 8, '#280419');
    p(-10, -3, 6, 6, core);
    p( -9, -2, 4, 4, '#ff7aa2');
    p( -8, -1, 2, 2, '#fff3b0');
  } else if (unit.cls === 'escort') {
    // 高精細異星蝠翼巡洋生物
    p(-11, -9, 21, 18, '#180522');
    // 蝠翼骨膜與發光脈絡
    p(-4, -9 + (tw > 0 ? 1 : 0), 10, 4, '#6a1b7a');
    p(-2, -8 + (tw > 0 ? 1 : 0), 7, 1, core);
    p(-4,  5 - (tw > 0 ? 1 : 0), 10, 4, '#6a1b7a');
    p(-2,  6 - (tw > 0 ? 1 : 0), 7, 1, core);
    // 軀幹分節
    p(-9, -5, 16, 10, dark);
    p(-8, -4, 14, 8, body);
    p(-7, -4, 10, 2, hi);
    p(-1, -4, 2, 8, dark); p(4, -3, 2, 6, dark);
    // 前口器與尾刺
    p(-12, -2, 4, 4, '#7e1e99'); p(-13, -1, 2, 2, core);
    p(  7, -1, 5, 2, '#4a1060'); p(11, -1, 2, 1, '#ffb3c1');
    // 雙複眼生物核
    p(-5, -2, 4, 4, '#2d061c'); p(-4, -1, 2, 2, core); p(-3, -1, 1, 1, '#fff3b0');
  } else {
    // 高精細異星生物蜂群（尖銳口器 + 振翼 + 尾刺）
    p(-5, -4, 10, 8, '#1a041a');
    // 振翅翼膜
    p(-1, -6 + (tw > 0 ? 1 : 0), 4, 2, 'rgba(255,140,190,0.75)');
    p(-1,  4 - (tw > 0 ? 1 : 0), 4, 2, 'rgba(255,140,190,0.75)');
    // 胸腹甲殼
    p(-4, -3, 8, 6, dark);
    p(-3, -2, 6, 4, body);
    p(-2, -2, 4, 1, hi);
    p( 0, -2, 1, 4, dark);
    // 前顎與尾針
    p(-6, -1, 2, 2, core); p(-7, -1, 1, 1, '#fff3b0');
    p( 4, -1, 3, 2, '#ffb3c1');
    // 複眼
    p(-3, -1, 2, 2, core);
  }
  ctx.restore();
}
