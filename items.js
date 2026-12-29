// 掉落、道具栏、投掷物与土拨鼠
'use strict';
const Items = (() => {
  const tr = I18n.t;
  const INFO = {
    lens: { icon: '🔍', key: 1 },
    grenade: { icon: '💣', key: 2 },
    medkit: { icon: '💊', key: 3 },
    hog: { icon: '🐹', key: 4 },
  };
  const LENS_CHANCE = 0.25;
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
  let drops = []; // 掉在地上还没捡的道具 {id, pos, vy, age}
  const PICK_DELAY = 0.4, PICK_RANGE = 2; // 水平距离（格） // 刚掉出来的一小会儿捡不起来，让玩家看得见掉了什么

  function reset(saved) {
    const { clod = 0, ...had } = (saved && saved.bag) || {}; // 旧存档的土块折成放大镜
    bag = { lens: 0, grenade: 0, medkit: 0, hog: 0, ...had };
    bag.lens += clod;
    xp = (saved && saved.xp) || 0;
    level = (saved && saved.level) || 1;
    thrown = []; job = null; blast = null;
    drops = ((saved && saved.drops) || []).map((d) => ({ id: d.id === 'clod' ? 'lens' : d.id, pos: [...d.pos], vy: 0, age: PICK_DELAY }));
    hud();
  }
  const state = () => ({ bag, xp, level, drops: drops.map(({ id, pos }) => ({ id, pos })) });

  function hud() {
    document.getElementById('bar').innerHTML = Object.entries(INFO)
      .map(([id, i]) => `<div class="slot${bag[id] ? '' : ' empty'}" title="${tr(id)}"><i>${i.key}</i>${i.icon}<b>${bag[id]}</b></div>`)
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
      api.toast(tr('levelUp', { level, hp: maxHp() }) + (level <= 11 ? tr('faster') : ''), 3500);
    }
    hud();
  }
  const dugXp = (risk = 0) => addXp(XP_DIG + Math.round(2 * risk));

  // 道具从挖开的那一格蹦出来，落到地上等玩家捡
  function drop(id, [x, y, z]) {
    drops.push({ id, pos: [x + 0.5, y + 0.4, z + 0.5], vy: 3, age: 0 });
  }

  function pickUp(id) {
    bag[id]++;
    Sfx.play('loot');
    api.toast(tr('picked', { ...INFO[id], name: tr(id) }));
    hud();
  }

  // 两点之间没有方块挡着
  function clear(from, to) {
    const len = Math.hypot(...to.map((v, i) => v - from[i]));
    for (let t = 0; t < len; t += 0.1)
      if (World.solid(...from.map((v, i) => Math.floor(v + (to[i] - v) * t / len)))) return false;
    return true;
  }

  // 靠近到 1 格左右就把道具吸过来；要看得到它才吸，隔着墙或地板不行
  function updateDrops(dt) {
    const [px, ey, pz] = api.eye(), feet = ey - 1.6, chest = [px, feet + 0.9, pz];
    drops = drops.filter((d) => {
      d.age += dt;
      const [x, y, z] = d.pos;
      const near = d.age >= PICK_DELAY && Math.hypot(x - px, z - pz) < PICK_RANGE && y > feet - 1.5 && y < feet + 2.5
        && [0.2, 1, 1.6].some((h) => clear([px, feet + h, pz], d.pos));
      if (near) { // 飞向胸口，碰到就收下
        const v = chest.map((c, i) => c - d.pos[i]), len = Math.hypot(...v), step = 9 * dt;
        if (len - step < 0.4) { pickUp(d.id); return false; }
        d.pos = d.pos.map((p, i) => p + v[i] / len * step);
        d.vy = 0;
        return true;
      }
      const cx = Math.floor(x), cz = Math.floor(z);
      if (World.solid(cx, Math.floor(y), cz)) { d.pos[1] = Math.floor(y) + 1.25; d.vy = 0; } // 万一卡在方块里就顶到上面
      else {
        d.vy = Math.max(d.vy - 18 * dt, -12);
        const next = y + d.vy * dt, floor = Math.floor(next - 0.25);
        if (d.vy < 0 && World.solid(cx, floor, cz)) { d.pos[1] = floor + 1.25; d.vy = 0; } else d.pos[1] = next;
      }
      return true;
    });
  }

  // 安全挖开一个方块后调用
  // risk 越高掉率越高（最多翻倍）
  function loot(type, depth, risk, cell, roll = Math.random()) {
    roll /= 1 + risk;
    if (type === World.GRASS || type === World.DIRT) {
      if (roll < LENS_CHANCE) drop('lens', cell);
    } else if (type === World.STONE) {
      const table = STONE_LOOT.find((t) => depth >= t.depth);
      let sum = 0;
      for (const id of ['medkit', 'grenade', 'hog'])
        if (roll < (sum += table[id])) { drop(id, cell); break; }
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
    if (!bag[id]) { api.toast(tr('none', { name: tr(id) })); Sfx.play('no'); return; }
    if (id === 'lens') {
      if (!api.magnify()) return;
    } else if (id === 'medkit') {
      if (api.hp() >= maxHp()) { api.toast(tr('fullHp')); return; }
      api.heal(); api.toast(tr('healed')); Sfx.play('heal');
    } else if (id === 'hog') {
      if (job) { api.toast(tr('hogBusy')); return; }
      if (!World.flags.size) { api.toast(tr('hogNoFlag')); return; }
      job = { queue: [...World.flags], wait: 0, at: null, good: 0, bad: 0, gained: 0 };
      api.toast(tr('hogGo')); Sfx.play('hog');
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
    api.toast(mines.length ? tr('grenadeHit', { n: mines.length }) : tr('grenadeMiss'));
    hud();
  }

  function update(dt) {
    updateDrops(dt);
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
        api.toast(tr('hogDone', { ...job, lost: job.bad * XP_WRONG }), 4000);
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

  // 地上道具的小模型：[相对位置, 半边长, 颜色]，后画的小块贴在外面
  const MODELS = {
    lens: [...[[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].map(([a, b]) => [[a * 0.09, 0.1 + b * 0.09, 0], 0.046, [0.93, 0.74, 0.2, 1]]), [[0, 0.1, 0], 0.045, [0.6, 0.85, 1, 0.55]], [[0, -0.1, 0], 0.035, [0.45, 0.26, 0.12, 1]], [[0, -0.17, 0], 0.035, [0.45, 0.26, 0.12, 1]]],
    grenade: [[[0, 0, 0], 0.15, [0.2, 0.38, 0.18, 1]], [[0, 0.19, 0], 0.06, [0.6, 0.62, 0.66, 1]], [[0.08, 0.24, 0], 0.035, [0.95, 0.75, 0.2, 1]]],
    medkit: [[[0, 0, 0], 0.17, [0.95, 0.95, 0.95, 1]], ...[[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]].map(([a, b]) => [[a * 0.07, 0.15, b * 0.07], 0.04, [0.9, 0.12, 0.1, 1]])],
    hog: [[[0, -0.03, 0], 0.13, [0.55, 0.36, 0.2, 1]], [[0, 0.15, 0], 0.09, [0.65, 0.45, 0.27, 1]], [[-0.06, 0.26, 0], 0.028, [0.35, 0.22, 0.12, 1]], [[0.06, 0.26, 0], 0.028, [0.35, 0.22, 0.12, 1]]],
  };

  function overlays() {
    const out = [];
    for (const d of drops) {
      const bob = 0.05 + Math.sin(performance.now() / 300 + d.pos[0] + d.pos[2]) * 0.05;
      for (const [off, r, color] of MODELS[d.id]) out.push(cube([d.pos[0] + off[0], d.pos[1] + off[1] + bob, d.pos[2] + off[2]], r, color));
    }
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

  return {
    addXp, dugXp, maxHp, speed, init: (a) => { api = a; }, reset, state, loot, use, update, overlays, hud, INFO,
    get bag() { return bag; }, get xp() { return xp; }, get level() { return level; }, get drops() { return drops; },
  };
})();
