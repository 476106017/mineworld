// 玩家、操作、道具与存档
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const SAVE = 'leijing-save-v1';
  const REACH = 7, CRYSTAL_XP = 20;
  const spawn = () => ({ x: 0.5, y: World.BASE + 1, z: 0.5, yaw: -Math.PI / 2, pitch: -0.6 });

  let player, vel = 0, onGround = false;
  let hp = 3, safeDug = 0;
  let known = new Set(); // 被某个 0 指到过的方块：白送的，挖了没有奖励
  const keys = new Set();
  let playing = false;
  let mining = false; // 左键是否按住
  let digWait = 0;    // 挖碎一块后的短暂间隔
  let hitWait = 0;    // 敲击声的间隔
  let walked = 0;     // 离上一声脚步走了多远

  // ---------- 存档 ----------
  function save() {
    try {
      localStorage.setItem(SAVE, JSON.stringify({
        seed: World.seed, density: World.density, dug: [...World.dug], known: [...known], start: World.start, extra: [...World.extra], ramp: World.ramp, grid: World.grid, flags: [...World.flags], placed: [...World.placed],
        player, hp, safeDug, items: Items.state(),
      }));
    } catch (e) { /* 存储不可用时仅本次有效 */ }
  }
  function load() {
    try { return JSON.parse(localStorage.getItem(SAVE)); } catch (e) { return null; }
  }
  function newWorld(density, seed = (Math.random() * 2 ** 31) | 0) {
    World.init(seed, density);
    Render.clear();
    Fx.clear();
    player = spawn(); vel = 0; hp = 3; safeDug = 0;
    Items.reset();
    known = new Set();
    updateStats();
  }

  // 三个平面的法线；空位里的三个数字各数一个平面上的周围 8 格
  const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // 在改动 (x,y,z) 之前，记下附近已经亮出 0 的位置指到了哪些方块（这些是白送的，没有奖励）
  function remember(x, y, z) {
    for (let fx = x - 1; fx <= x + 1; fx++)
      for (let fy = y - 1; fy <= y + 1; fy++)
        for (let fz = z - 1; fz <= z + 1; fz++) {
          if (!World.dug.has(World.key(fx, fy, fz)) || World.solid(fx, fy, fz)) continue;
          for (const n of AXES) {
            if (World.count(fx, fy, fz, n)) continue;
            for (const c of World.layer(fx, fy, fz, n)) if (World.solid(...c)) known.add(World.key(...c));
          }
        }
  }

  // ---------- 射线 ----------
  const eye = () => [player.x, player.y + 1.6, player.z];
  const lookDir = () => [
    -Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch), -Math.cos(player.yaw) * Math.cos(player.pitch),
  ];

  function raycast(reach = REACH) {
    const o = eye(), d = lookDir(), p = o.map(Math.floor);
    const step = d.map(Math.sign);
    const delta = d.map((v) => (v ? Math.abs(1 / v) : Infinity));
    const t = d.map((v, i) => (v ? (v > 0 ? p[i] + 1 - o[i] : o[i] - p[i]) * delta[i] : Infinity));
    for (;;) {
      const i = t[0] < t[1] ? (t[0] < t[2] ? 0 : 2) : (t[1] < t[2] ? 1 : 2);
      if (t[i] > reach) return null;
      p[i] += step[i]; t[i] += delta[i];
      if (World.solid(...p)) {
        const n = [0, 0, 0]; n[i] = -step[i];
        return { cell: [...p], n };
      }
    }
  }

  // ---------- 规则操作 ----------
  function toast(text, ms = 2200) {
    const el = $('toast');
    el.textContent = text; el.style.opacity = 1;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (el.style.opacity = 0), ms);
  }

  function explode() {
    hp--;
    Sfx.play('boom');
    Sfx.play(hp > 0 ? 'hurt' : 'death');
    const el = $('flash');
    el.style.transition = 'none'; el.style.opacity = 0.75;
    requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = 'opacity .8s'; el.style.opacity = 0; }));
    if (hp > 0) { toast('💥 踩雷了！还剩 ' + hp + ' 条命'); return; }
    hp = Items.maxHp();
    respawn();
    toast('💀 你被炸飞了，回到出生点（世界保留）', 3500);
  }

  // 重生在离出生点最近、地表还完好的位置，避免掉回自己挖的深坑
  function respawn() {
    player = spawn(); vel = 0;
    for (let r = 0; ; r++)
      for (let x = -r; x <= r; x++)
        for (let z = -r; z <= r; z++) {
          if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue;
          const h = World.height(x, z);
          if (!World.solid(x, h, z)) continue;
          player.x = x + 0.5; player.y = h + 1; player.z = z + 0.5;
          if (!collides(player.x, player.y, player.z)) return;
        }
  }

  // 连锁挖开：水平数字是 0 就挖开同层周围；两个竖直数字都是 0 时再往竖直方向挖开
  const CASCADE_LIMIT = 400; // 一次最多挖开的方块数
  const CASCADE_DEPTH = 5;   // 最多往下几层（不设限的话常常一路挖到基岩）
  // opening：开局第一下，任何一个方向是 0 都挖开那个平面
  function cascade(x, y, z, opening) {
    const queue = [[x, y, z]];
    const open = (c) => {
      const type = World.block(...c), k = World.key(...c);
      if (queue.length > CASCADE_LIMIT || y - c[1] > CASCADE_DEPTH) return;
      if (type === World.AIR || type === World.BEDROCK || type === World.CLOD || World.flags.has(k)) return;
      if (type === World.CRYSTAL) { known.add(k); return; } // 水晶留给玩家自己挖
      if (queue.length <= 12) Fx.burst(c, type);
      World.dug.add(k); known.delete(k);
      queue.push(c);
      safeDug++;
    };
    for (let i = 0; i < queue.length && queue.length <= CASCADE_LIMIT; i++) {
      const cell = queue[i];
      const [zx, zy, zz] = AXES.map((n) => !World.count(...cell, n));
      const planes = opening ? AXES.filter((_, a) => [zx, zy, zz][a])
        : [...(zy ? [AXES[1]] : []), ...(zx && zz ? [AXES[0], AXES[2]] : [])];
      for (const n of planes)
        for (const c of World.layer(...cell, n)) open(c);
    }
    if (queue.length > 1) { Render.dirtyMany(queue); Sfx.play('cascade'); }
  }

  // 开局的空地有大小上限，边界上剩下的 0 用在未挖开处补雷的办法消掉。
  // 这些数字此时还没给玩家看过，所以不会前后矛盾
  function sealOpening() {
    let zeros = [];
    for (const k of World.dug) {
      const cell = k.split(',').map(Number);
      if (World.solid(...cell)) continue;
      for (const n of AXES) {
        if (World.count(...cell, n)) continue;
        const spots = World.layer(...cell, n)
          .filter((c) => [World.GRASS, World.DIRT, World.STONE].includes(World.block(...c)))
          .map((c) => World.key(...c));
        if (spots.length) zeros.push(spots);
      }
    }
    while (zeros.length) {
      // 每次选能同时消掉最多个 0 的那一格
      const tally = new Map();
      for (const spots of zeros) for (const k of spots) tally.set(k, (tally.get(k) || 0) + 1);
      const best = [...tally].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      World.extra.add(best); known.delete(best);
      zeros = zeros.filter((spots) => !spots.includes(best));
    }
  }

  function dig(x, y, z) {
    const type = World.block(x, y, z), k = World.key(x, y, z);
    if (type === World.AIR || World.flags.has(k)) return false;
    if (type === World.BEDROCK) { Sfx.play('bedrock'); toast('基岩挖不动'); return false; }
    if (type === World.CLOD) { // 收回自己放的土块
      Fx.burst([x, y, z], type);
      World.placed.delete(k);
      Render.dirty(x, z);
      Items.take('clod');
      Sfx.play('dig', type);
      return true;
    }
    const first = !World.start && !World.dug.size;
    if (first) World.start = [x, y, z]; // 第一下一定安全
    remember(x, y, z);
    const free = known.delete(k);
    const risk = World.risk(x, y, z);
    const boom = World.mine(x, y, z);
    const depth = World.height(x, z) - y;
    World.dug.add(k);
    Fx.burst([x, y, z], type);
    Sfx.play('dig', type);
    Render.dirty(x, z);
    if (boom) explode();
    else {
      safeDug++;
      if (type === World.CRYSTAL) { Items.addXp(CRYSTAL_XP); toast(`💎 水晶：经验 +${CRYSTAL_XP}`); Sfx.play('crystal'); }
      if (!free) { // 0 指着的方块是白送的，不给奖励
        Items.loot(type, depth, risk);
        Items.dugXp(risk);
      }
      cascade(x, y, z, first);
      if (first) sealOpening();
    }
    return true;
  }

  function toggleFlag(x, y, z) {
    const k = World.key(x, y, z);
    const type = World.block(x, y, z);
    if (type === World.BEDROCK || type === World.CLOD) return; // 土块不会是雷
    if (World.flags.delete(k)) Sfx.play('unflag');
    else { World.flags.add(k); Sfx.play('flag'); }
    Render.dirty(x, z);
  }

  // 按住左键持续挖掘
  function mineStep(dt) {
    digWait -= dt; hitWait -= dt;
    const hit = mining && raycast();
    const type = hit && World.block(...hit.cell);
    if (!hit || type === World.BEDROCK || World.flags.has(World.key(...hit.cell))) { Fx.stop(); return; }
    if (digWait > 0) return;
    if (hitWait <= 0) { Sfx.play('hit', type); hitWait = 0.18; }
    if (Fx.progress(hit.cell, type, dt)) { dig(...hit.cell); digWait = 0.15; save(); }
  }

  // 把土块放到瞄准的那个面上
  function placeClod() {
    const hit = raycast();
    if (!hit) { toast('对准一个方块的面来放土块'); return false; }
    const c = hit.cell.map((v, i) => v + hit.n[i]);
    if (World.solid(...c) || c[1] >= World.H) return false;
    World.place(...c);
    if (collides(player.x, player.y, player.z)) { World.placed.delete(World.key(...c)); return false; }
    Render.dirty(c[0], c[2]);
    Sfx.play('place');
    return true;
  }

  // 准星指着的浮空数字：沿视线找第一个数字所在的平面
  function aimedNumber() {
    const o = eye(), d = lookDir();
    let last = null;
    for (let t = 0.05; t < REACH; t += 0.05) {
      const cell = o.map((v, i) => Math.floor(v + d[i] * t));
      if (cell.join() === last) continue;
      last = cell.join();
      if (World.solid(...cell)) return null;
      if (!World.dug.has(World.key(...cell))) continue;
      const { n, size, center } = Render.placeNumber(cell, o), a = n[0] ? 0 : n[1] ? 1 : 2;
      if (World.shown(...cell, n) === null) continue; // 没画出来的数字，视线穿过去
      const hitT = (center[a] - o[a]) / d[a];
      if (hitT > 0 && center.every((c, i) => i === a || Math.abs(o[i] + d[i] * hitT - c) < size / 2 + 0.01)) return { cell, n };
    }
    return null;
  }

  // 某个数字的含义：它数的 8 格，以及其中的雷数和插旗数
  function numberInfo({ cell, n }) {
    const cells = World.layer(...cell, n);
    const solidCells = cells.filter((c) => World.solid(...c));
    return {
      cells, solidCells,
      mines: World.count(...cell, n),
      flags: solidCells.filter((c) => World.flags.has(World.key(...c))).length,
    };
  }

  // 瞄准 0 时，它数的范围里还没挖开、没插旗的方块都不是雷，让它们发光闪烁
  function safeGlow() {
    const target = aimedNumber();
    if (!target || World.shown(...target.cell, target.n) !== 0) return [];
    const color = [1, 0.95, 0.45, 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(performance.now() / 130))];
    return numberInfo(target).solidCells
      .filter((c) => !World.flags.has(World.key(...c)) && [World.GRASS, World.DIRT, World.STONE].includes(World.block(...c)))
      .map((c) => ({ box: [c.map((v) => v - 0.006), c.map((v) => v + 1.006)], color }));
  }

  function chord() {
    const target = aimedNumber();
    if (!target) return;
    const info = numberInfo(target);
    if (info.flags !== info.mines) { toast(`连开需要插旗数(${info.flags})等于数字(${info.mines})`); Sfx.play('no'); return; }
    const before = hp;
    for (const c of info.solidCells) {
      if (hp < before) break; // 插错旗引爆后立即停止
      if (World.block(...c) !== World.BEDROCK) dig(...c);
    }
  }

  // ---------- 移动与碰撞 ----------
  function collides(x, y, z) {
    for (let bx = Math.floor(x - 0.3); bx <= Math.floor(x + 0.3); bx++)
      for (let by = Math.floor(y); by <= Math.floor(y + 1.75); by++)
        for (let bz = Math.floor(z - 0.3); bz <= Math.floor(z + 0.3); bz++)
          if (World.solid(bx, by, bz)) return true;
    return false;
  }

  function move(axis, amount) {
    const next = { ...player };
    next[axis] += amount;
    if (collides(next.x, next.y, next.z)) return false;
    player[axis] = next[axis];
    return true;
  }

  function physics(dt) {
    const f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const s = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const speed = (shift ? 7 : 4.3) * Items.speed() * dt / (Math.hypot(f, s) || 1);
    const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    const fromX = player.x, fromZ = player.z, wasOnGround = onGround, fall = vel;
    move('x', (-sin * f + cos * s) * speed);
    move('z', (-cos * f - sin * s) * speed);
    if (keys.has('Space') && onGround) { vel = 8; Sfx.play('jump'); } // 只能跳上 1 格高的台阶
    vel = Math.max(vel - 25 * dt, -30);
    onGround = false;
    if (!move('y', vel * dt)) { onGround = vel < 0; vel = 0; }
    const under = World.block(Math.floor(player.x), Math.floor(player.y - 0.1), Math.floor(player.z)) || World.DIRT;
    if (onGround && !wasOnGround && fall < -6) Sfx.play('land', under);
    if (onGround) walked += Math.hypot(player.x - fromX, player.z - fromZ);
    if (walked > 2) { walked = 0; Sfx.play('step', under); }
  }

  // ---------- HUD ----------
  function updateStats() {
    $('hearts').textContent = '❤'.repeat(hp) + '♡'.repeat(Math.max(0, Items.maxHp() - hp));
    $('sDug').textContent = safeDug;
    $('sFlag').textContent = World.flags.size;
    $('sPos').textContent = `坐标 ${Math.floor(player.x)}, ${Math.floor(player.y)}, ${Math.floor(player.z)} · 雷密度 ${Math.round(World.densityAt(Math.floor(player.x), Math.floor(player.y) - 1, Math.floor(player.z)) * 100)}%`;
  }

  // ---------- 主循环 ----------
  let last = performance.now(), sinceSave = 0;
  function tick(now) {
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    if (playing) {
      physics(dt);
      Items.update(dt);
      mineStep(dt);
      Fx.update(dt);
      if ((sinceSave += dt) > 3) { sinceSave = 0; save(); }
    }
    Render.stream(player.x, player.z, 5, 3);
    Render.draw(eye(), player.yaw, player.pitch, [...safeGlow(), ...Items.overlays(), ...Fx.overlays()], Fx.crack());
    updateStats();
  }
  function loop(now) { tick(now); requestAnimationFrame(loop); }

  // ---------- 输入 ----------
  function setPlaying(on) {
    playing = on;
    $('menu').classList.toggle('hidden', on);
    $('play').textContent = '继续游戏';
    if (!on) { keys.clear(); mining = false; Fx.stop(); save(); }
  }
  function lock() {
    try { Render.canvas.requestPointerLock()?.catch?.(() => {}); } catch (e) { /* 不支持时可按住拖动视角 */ }
  }

  $('play').onclick = () => { setPlaying(true); lock(); };
  $('reset').onclick = () => {
    if (!confirm('放弃当前世界的进度，生成新世界？')) return;
    newWorld(Number($('diff').value)); save(); setPlaying(true); lock();
  };
  $('diff').onchange = () => toast('难度将在“生成新世界”后生效');

  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) setPlaying(false); });
  document.addEventListener('mousemove', (e) => {
    if (!playing || !(document.pointerLockElement || e.buttons)) return;
    player.yaw -= e.movementX * 0.0025;
    player.pitch = Math.max(-1.55, Math.min(1.55, player.pitch - e.movementY * 0.0025));
  });
  document.addEventListener('mousedown', (e) => {
    if (!playing) return;
    if (!document.pointerLockElement) lock();
    if (e.button === 1) { e.preventDefault(); chord(); return; }
    const hit = raycast();
    if (e.button === 0) {
      mining = true;
      if (hit && World.block(...hit.cell) === World.BEDROCK) toast('基岩挖不动');
    } else if (e.button === 2 && hit) { toggleFlag(...hit.cell); save(); }
  });
  document.addEventListener('mouseup', (e) => { if (e.button === 0) { mining = false; Fx.stop(); } });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => {
    if (e.code === 'KeyH') { setPlaying(!playing); if (playing) lock(); else document.exitPointerLock(); return; }
    if (e.code === 'Escape') { setPlaying(false); return; }
    if (!playing) return;
    if (e.code === 'Space') e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyE') { chord(); save(); }
    if (e.code === 'KeyM') toast(Sfx.toggle() ? '🔊 音效已开' : '🔇 音效已关');
    const item = Object.keys(Items.INFO).find((id) => e.code === 'Digit' + Items.INFO[id].key);
    if (item) { Items.use(item); save(); }
  });
  document.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => { keys.clear(); mining = false; Fx.stop(); });
  window.addEventListener('beforeunload', save);

  // ---------- 启动 ----------
  Render.init();
  Items.init({ eye, lookDir, toast, place: placeClod, remember, hp: () => hp, heal: () => hp++ });
  const s = load();
  if (s && s.player) {
    World.init(s.seed, s.density, s.dug, s.flags, s.placed, s.ramp === true, s.grid === true);
    known = new Set(s.known || []);
    World.start = s.start || null;
    World.extra = s.extra || [];
    ({ player, hp, safeDug } = s);
    Items.reset(s.items);
    // 旧存档可能站在现已不存在的开局小坑里
    if (collides(player.x, player.y, player.z)) respawn();
    // 旧难度的世界在下拉框里没有对应项，保持默认选项
    if ([...$('diff').options].some((o) => Number(o.value) === s.density)) $('diff').value = String(s.density);
    $('play').textContent = '继续游戏';
  } else newWorld(0.25);
  Render.stream(player.x, player.z, 2, 25);
  requestAnimationFrame(loop);

  // 调试接口
  window.game = { tick, dig, raycast, aimedNumber, numberInfo, newWorld, setPlaying, cascade, get player() { return player; } };
})();
