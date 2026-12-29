// WebGL2 渲染：程序生成贴图 + 分区块网格
'use strict';
const Render = (() => {
  const TS = 64;
  const T = { GTOP: 0, GSIDE: 1, DIRT: 2, STONE: 3, BEDROCK: 4, CRYSTAL: 5, DIGIT: 6, FLAG: 16, CRACK: 17, BLANK: 25, MUTANT: 26, NOISE: 53 }; // MUTANT 起连续 27 层：0~26；NOISE 起 4 种故障噪点花样
  const canvas = document.getElementById('gl');
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  const chunks = new Map();
  let prog, lineProg, lineBuf, lineVao, U = {}, LU = {};
  let peekVao, peekBuf;
  let numCache = [], numKey = null;
  const NUM_SIZE = 0.62, NUM_RANGE = 28, NUM_NEAR = 1.1; // 比 NUM_NEAR 还近的数字贴脸，画得更透明

  function makeTextures() {
    const c = document.createElement('canvas');
    c.width = c.height = TS;
    const g = c.getContext('2d', { willReadFrequently: true });
    const layers = [];
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;

    function speckle(base, y0 = 0, y1 = TS, amp = 18) {
      for (let y = y0; y < y1; y += 4)
        for (let x = 0; x < TS; x += 4) {
          const d = (rnd() - 0.5) * amp * 2;
          g.fillStyle = `rgb(${base[0] + d},${base[1] + d},${base[2] + d})`;
          g.fillRect(x, y, 4, 4);
        }
    }
    const border = () => { g.strokeStyle = 'rgba(0,0,0,.28)'; g.lineWidth = 2; g.strokeRect(1, 1, TS - 2, TS - 2); };
    const save = (i) => { layers[i] = g.getImageData(0, 0, TS, TS); g.clearRect(0, 0, TS, TS); };

    speckle([106, 170, 76]); border(); save(T.GTOP);
    speckle([136, 98, 68]); speckle([106, 170, 76], 0, 12); border(); save(T.GSIDE);
    speckle([136, 98, 68]); border(); save(T.DIRT);
    speckle([132, 134, 140], 0, TS, 12); border(); save(T.STONE);
    speckle([58, 58, 64], 0, TS, 30); border(); save(T.BEDROCK);
    speckle([120, 112, 140], 0, TS, 12);
    for (const [x, y, r] of [[16, 18, 10], [46, 14, 7], [38, 44, 12], [12, 48, 6]]) {
      g.fillStyle = '#c86bff'; g.beginPath();
      g.moveTo(x, y - r); g.lineTo(x + r * .7, y); g.lineTo(x, y + r); g.lineTo(x - r * .7, y); g.fill();
      g.fillStyle = '#f0d2ff'; g.fillRect(x - 2, y - r / 2, 3, r / 2);
    }
    border(); save(T.CRYSTAL);

    const colors = ['#e8e8e8', '#4db8ff', '#5dff6e', '#ff5548', '#c78bff', '#ffb02e', '#35f0e0', '#ff6fd0', '#ffffff', '#ffff55'];
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let n = 0; n <= 9; n++) {
      {
        g.fillStyle = 'rgba(12,14,22,.6)'; g.fillRect(8, 8, 48, 48); // 方形底，透视变形能看出它朝哪个方向
        g.strokeStyle = colors[n]; g.lineWidth = 3; g.strokeRect(9.5, 9.5, 45, 45);
        g.font = 'bold 36px Arial'; g.fillStyle = colors[n]; g.fillText(String(n), 32, 35);
      }
      save(T.DIGIT + n);
    }
    // 方块面正中的旗子，其余部分透明
    g.save(); g.translate(32, 32); g.scale(0.65, 0.65); g.translate(-33, -33); // 缩到面中心
    g.lineJoin = 'round';
    g.beginPath(); g.moveTo(27, 12); g.lineTo(52, 23); g.lineTo(27, 34); g.closePath();
    g.strokeStyle = '#fff'; g.lineWidth = 4; g.stroke(); g.fillStyle = '#ff2a1f'; g.fill();
    g.fillStyle = '#fff'; g.fillRect(21, 9, 8, 43); g.fillRect(14, 47, 24, 9);
    g.fillStyle = '#222'; g.fillRect(23, 11, 4, 39); g.fillRect(16, 49, 20, 5);
    g.restore();
    save(T.FLAG);
    // 8 个阶段的裂纹：从中心向外的折线，阶段越高画得越多
    const cracks = [];
    for (let i = 0; i < 40; i++) {
      const from = i < 8 ? [32, 32] : cracks[Math.floor(rnd() * cracks.length)][1];
      const a = i < 8 ? i * Math.PI / 4 + rnd() * 0.5 : Math.atan2(from[1] - 32, from[0] - 32) + (rnd() - 0.5) * 2.4;
      const len = 7 + rnd() * 9;
      cracks.push([from, [from[0] + Math.cos(a) * len, from[1] + Math.sin(a) * len]]);
    }
    for (let stage = 0; stage < 8; stage++) {
      g.strokeStyle = 'rgba(10,8,6,.85)'; g.lineWidth = 2.5 + stage * 0.2; g.beginPath();
      for (const [p, q] of cracks.slice(0, (stage + 1) * 5)) { g.moveTo(...p); g.lineTo(...q); }
      g.stroke();
      save(T.CRACK + stage);
    }
    save(T.BLANK);
    // 变异数字：金色立体字，没有方框
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let n = 0; n <= 26; n++) {
      g.font = `bold ${n < 10 ? 52 : 44}px Arial`;
      g.lineJoin = 'round'; g.lineWidth = 7; g.strokeStyle = '#2a1400';
      g.strokeText(String(n), 35, 37);
      for (let d = 4; d > 0; d--) { g.fillStyle = '#9a5a00'; g.fillText(String(n), 32 + d, 34 + d); } // 厚度
      g.fillStyle = '#ffd21f'; g.fillText(String(n), 32, 34);
      save(T.MUTANT + n);
    }
    // 故障噪点：和数字一样大的方块，雪花点加几道错位的横条；每个点的透明度随机
    const static_ = ['#0c0e16', '#e8e8e8', '#8a8f9c', '#35f0e0', '#ff3fd0', '#3a3f4c'];
    const fleck = (color, x, y, w) => {
      g.clearRect(x, y, w, 4); // 先清掉，免得叠在一起越来越不透明
      g.globalAlpha = 0.05 + rnd() * 0.65; g.fillStyle = color; g.fillRect(x, y, w, 4);
    };
    for (let style = 0; style < 4; style++) {
      for (let y = 8; y < 56; y += 4)
        for (let x = 8; x < 56; x += 4) fleck(static_[Math.floor(rnd() * static_.length)], x, y, 4);
      for (let i = 0; i < 3; i++) {
        const color = static_[1 + Math.floor(rnd() * 4)];
        const x = 2 + Math.floor(rnd() * 14), y = 8 + Math.floor(rnd() * 11) * 4, w = 34 + Math.floor(rnd() * 14);
        for (let dx = 0; dx < w; dx += 4) fleck(color, x + dx, y, Math.min(4, w - dx));
      }
      g.globalAlpha = 1;
      save(T.NOISE + style);
    }

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 7, gl.RGBA8, TS, TS, layers.length);
    layers.forEach((img, i) =>
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TS, TS, 1, gl.RGBA, gl.UNSIGNED_BYTE, img));
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, '#version 300 es\nprecision highp float;\nprecision highp sampler2DArray;\n' + src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  function init() {
    prog = program(`
      layout(location=0) in vec3 pos; layout(location=1) in vec2 uv;
      layout(location=2) in vec4 data; // 底图层, 提示层, 明暗, 是否顶/底面
      uniform mat4 mvp; uniform int rot;
      out vec3 vPos;
      out vec2 vUv; out vec2 vHuv; flat out float vTile; flat out float vHint; out float vShade; out float vDist;
      void main() {
        gl_Position = mvp * vec4(pos, 1.0);
        vPos = pos;
        vUv = uv; vHuv = uv;
        // 顶/底面的数字随视角朝向旋转，保持正立
        if (data.w != 0.0) {
          vec2 p = uv - 0.5;
          int r = data.w > 0.0 ? (4 - rot) % 4 : rot;
          for (int i = 0; i < r; i++) p = vec2(p.y, -p.x);
          vHuv = p + 0.5;
        }
        vTile = data.x; vHint = data.y; vShade = data.z; vDist = gl_Position.w;
      }`, `
      uniform sampler2DArray tex;
      uniform float alpha;
      uniform bool numberOnly; // 只画数字本身（浮在空位里的透明数字）
      uniform vec4 crack; // 正在挖的方块与裂纹阶段，w < 0 表示没有
      in vec3 vPos;
      in vec2 vUv; in vec2 vHuv; flat in float vTile; flat in float vHint; in float vShade; in float vDist;
      out vec4 color;
      void main() {
        if (numberOnly) {
          vec4 d = texture(tex, vec3(vHuv, vHint));
          if (d.a < 0.05) discard;
          color = vec4(d.rgb, d.a * alpha * (1.0 - smoothstep(20.0, 28.0, vDist)));
          return;
        }
        vec3 c = texture(tex, vec3(vUv, vTile)).rgb * vShade;
        bool flag = vHint > 99.5;
        vec4 h = texture(tex, vec3(vHuv, flag ? vHint - 100.0 : vHint));
        if (flag) c *= 0.45; // 插旗的方块压暗，数字和小旗保持原亮度
        c = mix(c, h.rgb, h.a);
        vec4 f = texture(tex, vec3(vHuv, ${T.FLAG}.0));
        if (flag) c = mix(c, f.rgb, f.a);
        if (crack.w >= 0.0 && all(greaterThan(vPos, crack.xyz - 0.001)) && all(lessThan(vPos, crack.xyz + 1.001))) {
          vec4 k = texture(tex, vec3(vUv, ${T.CRACK}.0 + crack.w));
          c = mix(c, k.rgb, k.a);
        }
        float fog = smoothstep(48.0, 78.0, vDist);
        color = vec4(mix(c, vec3(0.56, 0.77, 0.94), fog), alpha);
      }`);
    lineProg = program(`
      layout(location=0) in vec3 pos; uniform mat4 mvp;
      void main() { gl_Position = mvp * vec4(pos, 1.0); }`, `
      uniform vec4 col; out vec4 color; void main() { color = col; }`);
    U.mvp = gl.getUniformLocation(prog, 'mvp'); U.rot = gl.getUniformLocation(prog, 'rot');
    U.crack = gl.getUniformLocation(prog, 'crack');
    U.alpha = gl.getUniformLocation(prog, 'alpha');
    U.numberOnly = gl.getUniformLocation(prog, 'numberOnly');
    ({ vao: peekVao, buf: peekBuf } = faceBuffer());
    LU.mvp = gl.getUniformLocation(lineProg, 'mvp'); LU.col = gl.getUniformLocation(lineProg, 'col');
    lineVao = gl.createVertexArray(); gl.bindVertexArray(lineVao);
    lineBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    makeTextures();
  }

  // 每个面：法线 n、面内上方向 up、明暗
  const FACES = [
    { n: [1, 0, 0], up: [0, 1, 0], shade: 0.8 }, { n: [-1, 0, 0], up: [0, 1, 0], shade: 0.8 },
    { n: [0, 1, 0], up: [0, 0, -1], shade: 1.0 }, { n: [0, -1, 0], up: [0, 0, 1], shade: 0.55 },
    { n: [0, 0, 1], up: [0, 1, 0], shade: 0.68 }, { n: [0, 0, -1], up: [0, 1, 0], shade: 0.68 },
  ];
  for (const f of FACES) {
    const u = f.up, n = f.n;
    const r = [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2], u[0] * n[1] - u[1] * n[0]];
    const corner = (a, b) => [0, 1, 2].map((i) => 0.5 + (n[i] + a * r[i] + b * u[i]) / 2);
    const tl = [corner(-1, 1), 0, 0], bl = [corner(-1, -1), 0, 1], br = [corner(1, -1), 1, 1], tr = [corner(1, 1), 1, 0];
    f.verts = [tl, bl, br, tl, br, tr];
  }

  // 方块面用的顶点缓冲：位置3 + uv2 + 数据4
  function faceBuffer() {
    const vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 36, 20);
    return { vao, buf };
  }

  // 把方块 (x,y,z) 的一个面写进顶点数组；lift 是沿法线抬起的距离
  function emitFace(out, x, y, z, f, lift = 0) {
    const n = f.n, type = World.block(x, y, z);
    let tile = [0, T.GSIDE, T.DIRT, T.STONE, T.BEDROCK, T.CRYSTAL][type];
    if (type === World.GRASS && n[1] === 1) tile = T.GTOP;
    if (type === World.GRASS && n[1] === -1) tile = T.DIRT;
    const flagged = World.flags.has(World.key(x, y, z));
    const hint = T.BLANK + (flagged ? 100 : 0); // 方块表面不写数字；+100 表示插了旗
    for (const [p, u, v] of f.verts)
      out.push(x + p[0] + n[0] * lift, y + p[1] + n[1] * lift, z + p[2] + n[2] * lift, u, v, tile, hint, f.shade, n[1]);
  }

  function buildChunk(cx, cz) {
    const out = [], CS = World.CS;
    for (let x = cx * CS; x < cx * CS + CS; x++)
      for (let z = cz * CS; z < cz * CS + CS; z++) {
        const top = World.height(x, z);
        for (let y = 0; y <= top; y++) {
          if (!World.solid(x, y, z)) continue;
          for (const f of FACES) {
            const n = f.n;
            if (!World.solid(x + n[0], y + n[1], z + n[2])) emitFace(out, x, y, z, f);
          }
        }
      }
    const k = cx + ',' + cz;
    let ch = chunks.get(k);
    if (!ch) {
      ch = { ...faceBuffer(), count: 0, cx, cz };
      chunks.set(k, ch);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, ch.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
    ch.count = out.length / 9;
  }

  // 某格改变后，重建受影响的区块（数字最远影响 2 格）
  function dirty(x, z) {
    const CS = World.CS, set = new Set();
    for (const dx of [-2, 0, 2])
      for (const dz of [-2, 0, 2]) set.add(Math.floor((x + dx) / CS) + ',' + Math.floor((z + dz) / CS));
    for (const k of set) if (chunks.has(k)) buildChunk(...k.split(',').map(Number));
  }

  // 一次改了很多格时，每个受影响的区块只重建一次
  function dirtyMany(cells) {
    const CS = World.CS, set = new Set();
    for (const [x, , z] of cells)
      for (const dx of [-2, 0, 2])
        for (const dz of [-2, 0, 2]) set.add(Math.floor((x + dx) / CS) + ',' + Math.floor((z + dz) / CS));
    for (const k of set) if (chunks.has(k)) buildChunk(...k.split(',').map(Number));
  }

  function stream(px, pz, radius, budget) {
    const CS = World.CS, pcx = Math.floor(px / CS), pcz = Math.floor(pz / CS), want = [];
    for (let dx = -radius; dx <= radius; dx++)
      for (let dz = -radius; dz <= radius; dz++)
        if (!chunks.has((pcx + dx) + ',' + (pcz + dz))) want.push([dx * dx + dz * dz, pcx + dx, pcz + dz]);
    want.sort((a, b) => a[0] - b[0]);
    for (const w of want.slice(0, budget)) buildChunk(w[1], w[2]);
    for (const [k, ch] of chunks)
      if (Math.abs(ch.cx - pcx) > radius + 1 || Math.abs(ch.cz - pcz) > radius + 1) {
        gl.deleteBuffer(ch.buf); gl.deleteVertexArray(ch.vao); chunks.delete(k);
      }
  }

  function clear() {
    for (const ch of chunks.values()) { gl.deleteBuffer(ch.buf); gl.deleteVertexArray(ch.vao); }
    chunks.clear(); numKey = null;
  }

  function matrix(eye, yaw, pitch, aspect) {
    const f = 1 / Math.tan((75 * Math.PI / 180) / 2), near = 0.05, far = 200;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const r = [cy, 0, -sy], u = [sy * sp, cp, cy * sp], b = [sy * cp, -sp, cy * cp];
    const dot = (a) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
    const sx = f / aspect, A = (far + near) / (near - far), B = 2 * far * near / (near - far);
    return new Float32Array([
      sx * r[0], f * u[0], A * b[0], -b[0],
      sx * r[1], f * u[1], A * b[1], -b[1],
      sx * r[2], f * u[2], A * b[2], -b[2],
      -sx * dot(r), -f * dot(u), -A * dot(b) + B, dot(b),
    ]);
  }

  function cubeLines(x, y, z, e, out) {
    const lo = [x - e, y - e, z - e], hi = [x + 1 + e, y + 1 + e, z + 1 + e];
    for (let axis = 0; axis < 3; axis++)
      for (let a = 0; a < 2; a++)
        for (let b = 0; b < 2; b++) {
          const p = [0, 0, 0];
          p[(axis + 1) % 3] = a ? hi[(axis + 1) % 3] : lo[(axis + 1) % 3];
          p[(axis + 2) % 3] = b ? hi[(axis + 2) % 3] : lo[(axis + 2) % 3];
          p[axis] = lo[axis]; out.push(...p);
          p[axis] = hi[axis]; out.push(...p);
        }
  }

  function lines(cells, e, color, mvp, onTop) {
    if (!cells.length) return;
    const out = [];
    for (const c of cells) cubeLines(c[0], c[1], c[2], e, out);
    gl.useProgram(lineProg); gl.bindVertexArray(lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STREAM_DRAW);
    gl.uniformMatrix4fv(LU.mvp, false, mvp); gl.uniform4fv(LU.col, color);
    if (onTop) gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.LINES, 0, out.length / 3);
    gl.enable(gl.DEPTH_TEST);
  }

  function triangles(out, color, mvp) {
    gl.useProgram(lineProg); gl.bindVertexArray(lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STREAM_DRAW);
    gl.uniformMatrix4fv(LU.mvp, false, mvp); gl.uniform4fv(LU.col, color);
    gl.drawArrays(gl.TRIANGLES, 0, out.length / 3);
  }

  // 任意大小的纯色盒子（投掷物、土拨鼠、爆炸），按面的朝向调明暗
  function box([lo, hi], color, mvp) {
    for (const f of FACES) {
      const out = [];
      for (const [p] of f.verts) out.push(...p.map((v, i) => lo[i] + v * (hi[i] - lo[i])));
      triangles(out, [color[0] * f.shade, color[1] * f.shade, color[2] * f.shade, color[3]], mvp);
    }
  }

  // 空位里的数字按视角只显示一个：取与视线最正对的那根轴，返回朝向观察者的法线
  function facing(cell, eye) {
    const v = cell.map((c, i) => eye[i] - (c + 0.5));
    let a = 1;
    if (Math.abs(v[0]) > Math.abs(v[a])) a = 0;
    if (Math.abs(v[2]) > Math.abs(v[a])) a = 2;
    const n = [0, 0, 0];
    n[a] = v[a] < 0 ? -1 : 1;
    return n;
  }
  // 数字画在哪：一般在空格正中；眼睛就在这一格里时退到对面那一侧并缩小，
  // 这样一格宽的地方靠着墙侧过身就能看清
  // 变异数字不分平面（n 为 null），始终正对玩家；right/up 是画面内的两个方向
  function placeNumber(cell, eye, mutant = World.mutant(...cell)) {
    const n = facing(cell, eye), inside = cell.every((c, i) => c === Math.floor(eye[i]));
    const size = inside ? 0.46 : NUM_SIZE, center = cell.map((c, i) => c + 0.5 - (inside ? n[i] * 0.42 : 0));
    if (!mutant) return { n, size, center };
    const v = eye.map((e, i) => e - center[i]), len = Math.hypot(...v) || 1;
    const front = v.map((t) => t / len), flat = Math.hypot(front[0], front[2]);
    const right = flat > 1e-3 ? [front[2] / flat, 0, -front[0] / flat] : [1, 0, 0];
    const up = [0, 1, 2].map((i) => front[(i + 1) % 3] * right[(i + 2) % 3] - front[(i + 2) % 3] * right[(i + 1) % 3]);
    return { n: null, size, center, front, right, up };
  }
  const faceOf = (n) => FACES.find((f) => f.n.every((v, i) => v === n[i]));

  function upload(out) {
    gl.bindVertexArray(peekVao); gl.bindBuffer(gl.ARRAY_BUFFER, peekBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, out.length / 9);
  }

  // 挖开的每个位置，在朝向观察者的那个平面上画半透明数字
  function drawNumbers(eye) {
    const key = World.seed + ':' + World.dug.size;
    if (key !== numKey) {
      numKey = key;
      numCache = [...World.dug].map((k) => {
        const cell = k.split(',').map(Number);
        return { cell, mutant: World.mutant(...cell) };
      });
    }
    const near = [];
    for (const item of numCache) {
      const d = Math.hypot(...item.cell.map((c, i) => c + 0.5 - eye[i]));
      if (d < NUM_RANGE && !World.solid(...item.cell)) near.push([d, item]);
    }
    near.sort((a, b) => b[0] - a[0]); // 从远到近画，半透明才叠得对
    const out = [];
    const close = []; // 贴脸的另画一批
    for (const [d, { cell, mutant }] of near) {
      const { n, size, center, right, up } = placeNumber(cell, eye, mutant), value = World.shown(...cell, n);
      if (value === null) continue;
      const bob = n ? 0 : Math.sin(performance.now() / 400 + cell[0] + cell[2]) * 0.04; // 变异数字上下浮动
      // 故障噪点静止不动；按格子挑一种花样，相邻的不至于一模一样
      const digit = value === World.GLITCH
        ? T.NOISE + ((cell[0] * 3 + cell[1] * 5 + cell[2] * 7) & 3)
        : (n ? T.DIGIT : T.MUTANT) + value;
      for (const [p, u, v] of faceOf(n || [0, 0, 1]).verts) {
        const q = n ? p.map((t, i) => center[i] + (t - 0.5 - n[i] * 0.5) * size)
          : center.map((c, i) => c + ((u - 0.5) * right[i] + (0.5 - v) * up[i]) * size + (i === 1 ? bob : 0));
        (d < NUM_NEAR ? close : out).push(...q, u, v, 0, digit, 1, n ? n[1] : 0);
      }
    }
    gl.uniform1i(U.numberOnly, 1); gl.depthMask(false);
    for (const [batch, alpha] of [[out, 0.85], [close, 0.45]]) {
      if (!batch.length) continue;
      gl.uniform1f(U.alpha, alpha);
      upload(batch);
    }
    gl.depthMask(true); gl.uniform1i(U.numberOnly, 0);
  }

  function draw(eye, yaw, pitch, overlays, crack) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.56, 0.77, 0.94, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const mvp = matrix(eye, yaw, pitch, w / h || 1);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(U.mvp, false, mvp);
    gl.uniform4fv(U.crack, crack || [0, 0, 0, -1]);
    gl.uniform1i(U.rot, ((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4);
    gl.uniform1f(U.alpha, 1);
    for (const ch of chunks.values()) {
      if (!ch.count) continue;
      gl.bindVertexArray(ch.vao);
      gl.drawArrays(gl.TRIANGLES, 0, ch.count);
    }
    gl.useProgram(prog);
    drawNumbers(eye);
    for (const o of overlays) {
      if (o.box) box(o.box, o.color, mvp);
      else lines(o.cells, o.grow, o.color, mvp, o.onTop);
    }
  }

  return { init, draw, stream, dirty, dirtyMany, clear, placeNumber, canvas, chunks };
})();
