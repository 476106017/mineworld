// 挖掘进度与碎块飞散
'use strict';
const Fx = (() => {
  // 各类方块挖碎需要的秒数，下标为方块类型
  const HARDNESS = [0, 0.5, 0.45, 1.0, Infinity, 1.2, 0.35];
  const COLORS = [null, [0.42, 0.66, 0.3], [0.53, 0.38, 0.27], [0.52, 0.53, 0.55], [0.23, 0.23, 0.25], [0.78, 0.45, 1], [0.71, 0.53, 0.35]];
  let bits = [], mine = null; // mine: { key, cell, progress }

  // 方块碎成一堆小块
  function burst(cell, type) {
    const base = COLORS[type] || COLORS[2];
    for (let i = 0; i < 27; i++) {
      const off = [i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9)].map((v) => (v + 0.5) / 3);
      // 草方块的下面两层是泥土色
      const c = type === 1 && off[1] < 0.6 ? COLORS[2] : base;
      const tint = 0.8 + Math.random() * 0.35;
      bits.push({
        pos: off.map((v, a) => cell[a] + v),
        vel: off.map((v, a) => (v - 0.5) * 4 + (Math.random() - 0.5) * 1.5 + (a === 1 ? 2.5 : 0)),
        size: 0.05 + Math.random() * 0.06,
        color: [c[0] * tint, c[1] * tint, c[2] * tint, 1],
        life: 0.5 + Math.random() * 0.4,
      });
    }
    if (bits.length > 270) bits = bits.slice(-270);
  }

  // 按住挖掘时每帧调用；挖碎的那一帧返回 true
  function progress(cell, type, dt) {
    const key = cell.join();
    if (!mine || mine.key !== key) mine = { key, cell, progress: 0 };
    mine.progress += dt / HARDNESS[type];
    if (mine.progress < 1) return false;
    mine = null;
    return true;
  }
  const stop = () => { mine = null; };

  function update(dt) {
    for (const b of bits) {
      b.life -= dt;
      b.vel[1] -= 14 * dt;
      for (let a = 0; a < 3; a++) {
        const old = b.pos[a];
        b.pos[a] += b.vel[a] * dt;
        // 撞到方块就停在原处
        if (World.solid(...b.pos.map(Math.floor))) { b.pos[a] = old; b.vel[a] = 0; }
      }
    }
    bits = bits.filter((b) => b.life > 0);
  }

  const overlays = () => bits.map((b) => ({ box: [b.pos.map((v) => v - b.size), b.pos.map((v) => v + b.size)], color: b.color }));
  // 当前裂纹：[x, y, z, 阶段 0-7]
  const crack = () => (mine ? [...mine.cell, Math.min(7, Math.floor(mine.progress * 8))] : null);
  const clear = () => { bits = []; mine = null; };

  return { burst, progress, stop, update, overlays, crack, clear };
})();
