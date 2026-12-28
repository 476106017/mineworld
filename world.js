// 世界数据与扫雷规则（不依赖渲染）
'use strict';
const World = (() => {
  const CS = 16, H = 48, BASE = 24;
  const AIR = 0, GRASS = 1, DIRT = 2, STONE = 3, BEDROCK = 4, CRYSTAL = 5, CLOD = 6;

  let seed = 1, density = 0.12;
  let ramp = true; // 越远越深雷越密；旧存档关闭，保持原来的雷分布
  let grid = true; // 每个 3x3 小格保底 1 颗雷，避免生成大片的 0；旧存档关闭
  let dug = new Set(), flags = new Set();
  const heights = new Map();
  let start = null;         // 第一下挖的位置，它周围 3x3x3 没有雷
  let extra = new Set();    // 开局收边时补的雷
  let placed = new Set();   // 玩家放下的土块
  const tops = new Map();   // 每一列放过土块的最高 y

  function place(x, y, z) {
    placed.add(key(x, y, z));
    const k = x + ',' + z;
    tops.set(k, Math.max(y, tops.get(k) || 0));
  }
  // 这一列可能有方块的最高 y
  const top = (x, z) => Math.max(height(x, z), tops.get(x + ',' + z) || 0);

  const key = (x, y, z) => x + ',' + y + ',' + z;

  function hash(x, y, z, salt) {
    let h = seed ^ Math.imul(salt, 0x27d4eb2d);
    h = Math.imul(h ^ x, 0x85ebca6b); h ^= h >>> 13;
    h = Math.imul(h ^ y, 0xc2b2ae35); h ^= h >>> 16;
    h = Math.imul(h ^ z, 0x165667b1); h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }

  function noise(x, z, scale, salt) {
    const fx = x / scale, fz = z / scale, x0 = Math.floor(fx), z0 = Math.floor(fz);
    let tx = fx - x0, tz = fz - z0;
    tx = tx * tx * (3 - 2 * tx); tz = tz * tz * (3 - 2 * tz);
    const a = hash(x0, 0, z0, salt), b = hash(x0 + 1, 0, z0, salt);
    const c = hash(x0, 0, z0 + 1, salt), d = hash(x0 + 1, 0, z0 + 1, salt);
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }

  // 最高实心方块的 y
  function height(x, z) {
    const k = x + ',' + z;
    let h = heights.get(k);
    if (h === undefined) {
      const raw = BASE + (noise(x, z, 34, 11) - 0.5) * 18 + (noise(x, z, 11, 12) - 0.5) * 6;
      // 出生点附近压平
      const t = Math.min(1, Math.max(0, (Math.hypot(x, z) - 8) / 10));
      h = Math.round(BASE + (raw - BASE) * t);
      heights.set(k, h);
    }
    return h;
  }

  function block(x, y, z) {
    if (y < 0) return BEDROCK;
    if (y >= H) return AIR;
    if (placed.size && placed.has(key(x, y, z))) return CLOD;
    const h = height(x, z);
    if (y > h || dug.has(key(x, y, z))) return AIR;
    if (y === 0) return BEDROCK;
    if (hash(x, y, z, 2) < 0.006 && y < h) return CRYSTAL;
    if (y === h) return GRASS;
    return y > h - 4 ? DIRT : STONE;
  }

  const solid = (x, y, z) => block(x, y, z) !== AIR;

  // 危险程度 0~1：离出生点超过 16 格开始升高，地下超过 3 格开始升高
  function risk(x, y, z) {
    if (!ramp) return 0;
    const far = Math.max(0, Math.hypot(x, z) - 16) / 160;
    const deep = Math.max(0, height(x, z) - y - 3) / 18;
    return Math.min(1, far + deep);
  }
  const densityAt = (x, y, z) => density + (density >= 0.2 ? 0.05 : 0.11) * risk(x, y, z) /* 旧的低密度世界保持原幅度 */;

  function mine(x, y, z) {
    const b = block(x, y, z);
    if (b === AIR || b === BEDROCK || b === CRYSTAL || b === CLOD) return false;
    // 出生脚下保证安全
    if (Math.abs(x) <= 1 && Math.abs(z) <= 1 && y >= BASE - 1) return false;
    if (start && Math.abs(x - start[0]) <= 1 && Math.abs(y - start[1]) <= 1 && Math.abs(z - start[2]) <= 1) return false;
    if (extra.has(key(x, y, z))) return true;
    const d = densityAt(x, y, z);
    if (!grid) return hash(x, y, z, 1) < d;
    const gx = Math.floor(x / 3), gz = Math.floor(z / 3);
    if (x - gx * 3 === Math.floor(hash(gx, y, gz, 5) * 3) && z - gz * 3 === Math.floor(hash(gx, y, gz, 6) * 3)) return true;
    return hash(x, y, z, 1) < d - 1 / 9; // 保底之外的随机雷，总密度仍约等于 d
  }

  // 面 (x,y,z, 法线n) 所在方块同一层（垂直于 n）的周围 8 格坐标，不含自己
  function layer(x, y, z, n) {
    const out = [];
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) {
        if (!a && !b) continue;
        if (n[0]) out.push([x, y + a, z + b]);
        else if (n[1]) out.push([x + a, y, z + b]);
        else out.push([x + a, y + b, z]);
      }
    return out;
  }

  // 以 (x,y,z) 为中心的 3x3（含中心，共 9 格）里的雷数
  function count(x, y, z, n) {
    let c = mine(x, y, z) ? 1 : 0;
    for (const p of layer(x, y, z, n)) if (mine(p[0], p[1], p[2])) c++;
    return c;
  }

  // 数字 (x,y,z, n) 实际要显示的值：雷数减去插旗数。
  // 它数的范围里已经没有未知方块（或旗插多了）时返回 null，不显示
  function shown(x, y, z, n) {
    let flagged = 0, unknown = false;
    for (const c of layer(x, y, z, n)) {
      const type = block(...c);
      if (flags.has(key(...c))) flagged++;
      else if (type === GRASS || type === DIRT || type === STONE) unknown = true;
    }
    const left = count(x, y, z, n) - flagged;
    return unknown && left >= 0 ? left : null;
  }

  function init(newSeed, newDensity, savedDug, savedFlags, savedPlaced, useRamp = true, useGrid = true) {
    ramp = useRamp; grid = useGrid;
    seed = newSeed | 0; density = newDensity;
    dug = new Set(savedDug || []); flags = new Set(savedFlags || []);
    heights.clear(); tops.clear(); placed = new Set(); start = null; extra = new Set();
    for (const k of savedPlaced || []) place(...k.split(',').map(Number));
  }

  return {
    CS, H, BASE, AIR, GRASS, DIRT, STONE, BEDROCK, CRYSTAL, CLOD,
    get extra() { return extra; }, set extra(list) { extra = new Set(list); },
    get start() { return start; }, set start(p) { start = p; },
    risk, densityAt, place, top, get ramp() { return ramp; }, get grid() { return grid; }, get placed() { return placed; },
    key, block, solid, mine, layer, count, shown, height, init,
    get seed() { return seed; }, get density() { return density; },
    get dug() { return dug; }, get flags() { return flags; },
  };
})();
