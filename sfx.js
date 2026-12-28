// 音效：全部用 Web Audio 现场合成，不需要音频文件
'use strict';
const Sfx = (() => {
  const MUTE = 'mineworld-mute';
  let ctx = null, out = null, noiseBuf = null, muted = false;
  try { muted = localStorage.getItem(MUTE) === '1'; } catch (e) { /* 存储不可用时默认开声音 */ }
  const last = {}; // 每种声音上次播放的时间，避免同一瞬间叠很多个

  function init(context) {
    ctx = context;
    out = ctx.createGain();
    out.gain.value = 0.5;
    out.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  // 浏览器要求用户操作过页面后才能出声
  function unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx && AC) init(new AC());
    if (ctx && ctx.state === 'suspended') ctx.resume();
  }
  for (const type of ['mousedown', 'keydown']) document.addEventListener(type, unlock, true);

  // 音量包络：立刻起声，指数衰减
  function envelope(source, t, dur, vol) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    source.connect(g); g.connect(out);
    source.start(t); source.stop(t + dur + 0.02);
  }
  function tone(freq, dur, vol, { type = 'square', to = freq, delay = 0 } = {}) {
    const t = ctx.currentTime + delay, o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur);
    envelope(o, t, dur, vol);
  }
  function noise(freq, dur, vol, { filter = 'lowpass', delay = 0 } = {}) {
    const t = ctx.currentTime + delay, s = ctx.createBufferSource(), f = ctx.createBiquadFilter();
    s.buffer = noiseBuf; s.loop = true;
    f.type = filter; f.frequency.value = freq * (0.85 + Math.random() * 0.3);
    s.connect(f);
    envelope({ connect: (g) => f.connect(g), start: (at) => s.start(at, Math.random() * 0.5), stop: (at) => s.stop(at) }, t, dur, vol);
  }
  const notes = (list, step, dur, vol, type = 'triangle') => list.forEach((f, i) => tone(f, dur, vol, { type, delay: i * step }));

  // 方块类型对应的音色：1 草 2 泥土 3 石头 4 基岩 5 水晶 6 土块
  const MATERIAL = [900, 1400, 700, 2600, 300, 4200, 800];

  const SOUNDS = {
    hit: (type) => noise(MATERIAL[type], 0.07, 0.9),
    dig: (type) => {
      noise(MATERIAL[type], 0.2, 0.7);
      tone(type === 3 ? 190 : 130, 0.1, 0.25, { type: 'sine', to: 60 });
    },
    step: (type) => noise(MATERIAL[type] * 0.7, 0.07, 0.7),
    jump: () => tone(220, 0.09, 0.14, { to: 360 }),
    land: (type) => noise(MATERIAL[type] * 0.5, 0.13, 0.9),
    place: () => { tone(180, 0.09, 0.4, { type: 'sine', to: 90 }); noise(600, 0.08, 0.35); },
    bedrock: () => tone(90, 0.16, 0.45, { type: 'sine', to: 55 }),
    flag: () => notes([660, 990], 0.06, 0.09, 0.3),
    unflag: () => notes([660, 440], 0.06, 0.09, 0.25),
    cascade: () => notes([330, 440, 550, 660, 880], 0.045, 0.1, 0.18),
    crystal: () => notes([1047, 1319, 1568, 2093], 0.07, 0.35, 0.22, 'sine'),
    loot: () => notes([784, 1175], 0.09, 0.15, 0.3),
    level: () => notes([523, 659, 784, 1047, 784, 1047], 0.1, 0.22, 0.3),
    boom: () => {
      noise(500, 0.8, 1);
      noise(3000, 0.18, 0.5, { filter: 'highpass' });
      tone(110, 0.6, 0.6, { type: 'sine', to: 30 });
    },
    hurt: () => tone(330, 0.25, 0.25, { type: 'sawtooth', to: 110, delay: 0.08 }),
    death: () => notes([392, 330, 262, 196], 0.18, 0.3, 0.3, 'sawtooth'),
    throw: () => noise(1800, 0.22, 0.3, { filter: 'bandpass' }),
    heal: () => notes([523, 659, 784], 0.08, 0.2, 0.3, 'sine'),
    hog: () => notes([700, 1000, 700], 0.07, 0.07, 0.15, 'square'),
    good: () => notes([988, 1319], 0.07, 0.18, 0.28),
    wrong: () => notes([196, 147], 0.12, 0.2, 0.25, 'sawtooth'),
    no: () => tone(150, 0.12, 0.15, { to: 120 }),
  };

  function play(name, arg) {
    if (muted || !ctx || (ctx.state === 'suspended')) return;
    const now = ctx.currentTime;
    if (now - (last[name] ?? -1) < 0.04) return;
    last[name] = now;
    SOUNDS[name](arg);
  }

  function toggle() {
    muted = !muted;
    try { localStorage.setItem(MUTE, muted ? '1' : '0'); } catch (e) { /* 仅本次有效 */ }
    return !muted;
  }

  return { play, toggle, init, names: Object.keys(SOUNDS) };
})();
