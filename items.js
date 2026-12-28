// 掉落、道具栏、投掷物与土拨鼠
'use strict';
const Items = (() => {
  const INFO = {
    clod: { name: '土块', icon: '🟫', key: 1 },
    grenade: { name: '手榴弹', icon: '💣', key: 2 },
    medkit: { name: '医疗包', icon: '💊', key: 3 },
    hog: { name: '土拨鼠', icon: '🐹', key: 4 },
  };
  const CLOD_CHANCE = 0.25;
  // 挖石头的掉落率，按深度（距地表格数）分档
  const STONE_LOOT = [
    { depth: 16, medkit: 0.08, grenade: 0.09, hog: 0.06 },
    { depth: 9, medkit: 0.06, grenade: 0.06, hog: 0.035 },
    { depth: 0, medkit: 0.04, grenade: 0.03, hog: 0.015 },
  ];
  const XP_DIG = 1, XP_MINE = 10, XP_WRONG = -30;
  const BASE_HP = 3;
  const need = () => 50 + (level - 1) * 30; // 升到下一级所需经验
  const maxHp = () => BASE_HP + level - 1;
  const speed = () => 1 + Math.min(level - 1, 10) * 0.06; // 移速倍率，最多 +60%

  let api; // 由 game.js 提供：eye, lookDir, toast, dirty, heal, hp
  let bag, xp, level, thrown = [], job = null, blast = null;

  function reset(saved) {
    bag = { clod: 0, grenade: 0, medkit: 0, hog: 0, ...(saved && saved.bag) };
    xp = (saved && saved.xp) || 0;
    level = (saved && saved.level) || 1;
    thrown = []; job = null; blast = null;
    hud();
  }
  const state = () => ({ bag, xp, level });

  function hud() {
    document.getElementById('bar').innerHTML = Object.entries(INFO)
      .map(([id, i]) => `<div class="slot${bag[id] ? '' : ' empty'}" title="${i.name}"><i>${i.key}</i>${i.icon}<b>${bag[id]}</b></div>`)
      .join('');
    document.getElementById('xpfill').style.width = Math.max(0, xp / need()) * 100 + '%';
    document.getElementById('xptext').textContent = `Lv.${level}　${xp} / ${need()}`;
  }

  // 经验可以扣成负数，但不会掉级
  function addXp(n) {
    xp += n;
    while (xp >= need()) {
      xp -= need();
      level++;
      Sfx.play('level');
      api.heal();
      api.toast(`⬆ 升到 ${level} 级：生命上限 ${maxHp()}${level <= 11 ? '，移速提升' : ''}`, 3500);
    }
    hud();
  }
  const dugXp = (risk = 0) => addXp(XP_DIG + Math.round(2 * risk));

  function give(id) {
    bag[id]++;
    Sfx.play('loot');
    api.toast(`获得 ${INFO[id].icon} ${INFO[id].name}（按 ${INFO[id].key} 使用）`);
    hud();
  }

  // 安全挖开一个方块后调用
  // risk 越高掉率越高（最多翻倍）
  function loot(type, depth, risk = 0, roll = Math.random()) {
    roll /= 1 + risk;
    if (type === World.GRASS || type === World.DIRT) {
      if (roll < CLOD_CHANCE) give('clod');
    } else if (type === World.STONE) {
      const table = STONE_LOOT.find((t) => depth >= t.depth);
      let sum = 0;
      for (const id of ['medkit', 'grenade', 'hog'])
        if (roll < (sum += table[id])) { give(id); break; }
    }
  }

  function removeBlock(x, y, z) {
    api.remember(x, y, z);
    const k = World.key(x, y, z);
    Fx.burst([x, y, z], World.block(x, y, z));
    World.dug.add(k); World.flags.delete(k);
    Render.dirty(x, z);
  }

  function use(id) {
    if (!bag[id]) { api.toast(`没有${INFO[id].name}`); Sfx.play('no'); return; }
    if (id === 'clod') {
      if (!api.place()) return;
    } else if (id === 'medkit') {
      if (api.hp() >= maxHp()) { api.toast('生命是满的'); return; }
      api.heal(); api.toast('💊 回复 1 点生命'); Sfx.play('heal');
    } else if (id === 'hog') {
      if (job) { api.toast('土拨鼠还在忙'); return; }
      if (!World.flags.size) { api.toast('先插旗，土拨鼠才知道挖哪里'); return; }
      job = { queue: [...World.flags], wait: 0, at: null, good: 0, bad: 0, gained: 0 };
      api.toast('🐹 土拨鼠出动'); Sfx.play('hog');
    } else {
      const d = api.lookDir();
      Sfx.play('throw');
      thrown.push({ pos: api.eye(), vel: [d[0] * 15, d[1] * 15 + 2, d[2] * 15], life: 4 });
    }
    bag[id]--;
    hud();
  }

  // 手榴弹：引爆 3×3×3 范围内的所有雷，其它方块不受影响
  function explode(x, y, z) {
    const mines = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          if (World.mine(x + dx, y + dy, z + dz)) mines.push([x + dx, y + dy, z + dz]);
    for (const m of mines) removeBlock(...m);
    blast = { x, y, z, left: 0.45 };
    Sfx.play('boom');
    api.toast(mines.length ? `💣 引爆了 ${mines.length} 颗雷` : '💣 范围内没有雷');
    hud();
  }

  function update(dt) {
    for (const t of thrown) {
      t.life -= dt;
      for (let i = 0; i < 6 && t.life > 0; i++) {
        const h = dt / 6;
        t.vel[1] -= 18 * h;
        const next = t.pos.map((v, a) => v + t.vel[a] * h);
        const cell = next.map(Math.floor);
        if (World.solid(...cell)) {
          t.life = 0;
          explode(...cell);
        } else t.pos = next;
      }
    }
    thrown = thrown.filter((t) => t.life > 0);
    if (blast && (blast.left -= dt) <= 0) blast = null;

    if (job && (job.wait -= dt) <= 0) {
      let k;
      // 跳过出动后已经被拔旗或挖掉的
      do { k = job.queue.shift(); } while (k && !World.flags.has(k));
      if (!k) {
        api.toast(`🐹 收工：排雷 ${job.good}（经验 +${job.gained}），插错 ${job.bad}（经验 ${job.bad * XP_WRONG}）`, 4000);
        job = null;
        return;
      }
      const c = k.split(',').map(Number);
      const isMine = World.mine(...c);
      const reward = Math.round(XP_MINE * (1 + World.risk(...c)));
      removeBlock(...c);
      job.at = c; job.wait = 0.45;
      Sfx.play(isMine ? 'good' : 'wrong');
      if (isMine) { job.good++; job.gained += reward; addXp(reward); } else { job.bad++; addXp(XP_WRONG); }
    }
  }

  const cube = (p, r, color) => ({ box: [p.map((v) => v - r), p.map((v) => v + r)], color });

  function overlays() {
    const out = [];
    for (const t of thrown) out.push(cube(t.pos, 0.1, [0.16, 0.3, 0.16, 1]));
    if (blast) out.push(cube([blast.x + 0.5, blast.y + 0.5, blast.z + 0.5], 2.0 - blast.left * 2, [1, 0.55, 0.1, blast.left]));
    if (job && job.at) {
      const [x, y, z] = job.at, hop = Math.abs(Math.sin(job.wait * 14)) * 0.15;
      const at = (dx, dy, dz) => [x + 0.5 + dx, y + 0.2 + hop + dy, z + 0.5 + dz];
      out.push(
        cube(at(0, 0, 0), 0.2, [0.55, 0.36, 0.2, 1]),
        cube(at(0, 0.3, 0), 0.14, [0.65, 0.45, 0.27, 1]),
        cube(at(-0.1, 0.47, 0), 0.04, [0.35, 0.22, 0.12, 1]),
        cube(at(0.1, 0.47, 0), 0.04, [0.35, 0.22, 0.12, 1]),
      );
    }
    return out;
  }

  const take = (id) => { bag[id]++; hud(); };

  return {
    take, addXp, dugXp, maxHp, speed, init: (a) => { api = a; }, reset, state, loot, use, update, overlays, hud, INFO,
    get bag() { return bag; }, get xp() { return xp; }, get level() { return level; },
  };
})();
