'use strict';
/*
 * v1.13.0 专项验证
 *   #1 波纹图随音频响度实时跳动（AnalyserNode 链路）
 *   #2 「更多」支持切换五种波形样式，且设置可持久化
 *
 * 必须在 app ready 之前 require main.js —— 它内部要调
 * protocol.registerSchemesAsPrivileged，晚一步就会抛错。
 * userData 指向临时目录，不碰真实书库。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', path.join(os.tmpdir(), 'volumen-smoke-1130-' + process.pid));

require('../../main.js');

let PASS = 0;
let FAIL = 0;
function log(name, ok, extra) {
  if (ok) PASS++; else FAIL++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = path.join(__dirname, '..', '..');

/**
 * 零依赖生成 WAV。
 * 关键点：响度必须随时间明显起伏（前静后响、强弱交替），
 * 否则「柱子跟着声音跳」这件事没法通过采样像素验证。
 */
function makeTracks() {
  const dir = path.join(os.tmpdir(), 'volumen-1130-tracks-' + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  const rate = 22050;
  const n = rate * 6;              // 6 秒，够跑几轮采样
  for (let k = 1; k <= 3; k++) {
    const dataLen = n * 2;
    const buf = Buffer.alloc(44 + dataLen);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
    buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(dataLen, 40);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      /*
       * 响度包络：|sin| 的 0.6Hz 调制，形成 0.8 秒一强一弱的「呼吸」；
       * 每 1.5 秒再整段静音 0.4 秒 —— 静音段能量接近 0，
       * 这样就能证明柱子是跟着声音走，而不是只跟着进度走。
       */
      const breath = Math.abs(Math.sin(t * Math.PI * 0.6));
      const gate = (t % 1.5) > 1.1 ? 0 : 1;
      const env = (0.08 + 0.92 * breath) * gate;
      const v = Math.sin(2 * Math.PI * (200 + k * 80) * t) * env;
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 31000))), 44 + i * 2);
    }
    const p = path.join(dir, `0${k} 第${k}章.wav`);
    fs.writeFileSync(p, buf);
    out.push(p);
  }
  return out;
}

app.whenReady().then(async () => {
  await sleep(400);
  try {
    await main();
  } catch (e) {
    console.log('FATAL', e && e.stack ? e.stack : String(e));
    FAIL++;
  }
  console.log(`\n===== ${PASS} PASS / ${FAIL} FAIL =====`);
  app.exit(FAIL === 0 ? 0 : 1);
});

async function main() {
  const wins = BrowserWindow.getAllWindows();
  if (!wins.length) { console.log('NO WINDOW'); app.exit(1); return; }
  const w = wins[0];
  if (w.webContents.isLoading()) {
    await new Promise((r) => w.webContents.once('did-finish-load', r));
  }
  await sleep(800);

  const js = (code) => w.webContents.executeJavaScript(code, true);

  /* ============ 准备 ============ */
  const trackPaths = makeTracks();
  await js(`(async () => {
    await window.folio.saveIndex({ version: 1, books: [], shelves: [], sources: [] });
    window.S.state.index = { books: [], shelves: [], sources: [] };
    window.S.state.settings = JSON.parse(JSON.stringify(window.S.DEFAULT_SETTINGS));
    window.S.saveSettings();
    return { ok: true };
  })()`);

  const ab = await js(`window.folio.importAudiobook(${JSON.stringify(trackPaths)})`);
  log('夹具：有声书导入（3 轨 / 6 秒 / 强弱交替）',
    ab.ok && ab.data && ab.data.tracks && ab.data.tracks.length === 3,
    ab.ok ? `${ab.data.tracks.length} tracks · ${ab.data.title}` : ab.error);
  if (!ab.ok) return;

  await js(`window.S.upsertBook(${JSON.stringify(ab.data)})`);
  const abId = ab.data.id;

  /* ============ #1 波纹随声音跳动 ============ */
  const r1 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.AB.open(${JSON.stringify(abId)});
    await w(700);

    const out = {};
    out.styles = window.AB._styles();
    out.defaultStyle = window.AB._style();
    out.beforeLive = window.AB._live();

    /* 采样：播放过程中连续多帧读「播放头附近柱子的高度」，看是否在变 */
    const a = document.getElementById('abAudio');
    a.volume = 1;

    /* 直接调 play，绕开自动播放限制（Electron 里 window 有用户手势豁免） */
    try { await a.play(); } catch (e) { out.playErr = String(e && e.message || e); }
    await w(600);

    out.afterLive = window.AB._live();
    out.paused = a.paused;
    out.duration = a.duration;
    out.ctxState = (function () {
      /* 通过 _live 拿不到 ctx，这里靠 analyser 是否存在间接判断 */
      return window.AB._live().an ? 'ready' : 'none';
    })();

    /* 关键验证：连续采样实时幅度，必须有明显波动 */
    const n = 60;
    const frames = [];
    for (let k = 0; k < 26; k++) {
      const f = window.AB._liveFrame(n);
      if (f) {
        let sum = 0, mx = 0;
        for (let i = 0; i < f.length; i++) { sum += f[i]; if (f[i] > mx) mx = f[i]; }
        frames.push({ avg: +(sum / f.length).toFixed(4), max: +mx.toFixed(4) });
      }
      await w(70);
    }
    out.frames = frames;
    const avgs = frames.map(f => f.avg);
    out.frameMin = Math.min.apply(null, avgs);
    out.frameMax = Math.max.apply(null, avgs);
    out.frameSpread = +(out.frameMax - out.frameMin).toFixed(4);
    out.frameNonZero = avgs.filter(v => v > 0.002).length;
    out.frameCount = avgs.length;

    /* 暂停后实时链路必须停下 */
    a.pause();
    await w(320);
    out.afterPause = window.AB._live();

    return out;
  })()`);

  log('#1 五种波形样式已注册', Array.isArray(r1.styles) && r1.styles.length === 5,
    JSON.stringify(r1.styles));
  log('#1 默认样式为柱状', r1.defaultStyle === 'bars', r1.defaultStyle);
  log('#1 播放前实时链路未启动', r1.beforeLive && r1.beforeLive.on === false && r1.beforeLive.raf === false,
    JSON.stringify(r1.beforeLive));
  log('#1 音频真的在播', r1.paused === false && r1.duration > 0,
    `paused=${r1.paused} dur=${r1.duration} playErr=${r1.playErr || 'none'}`);
  log('#1 AnalyserNode 建立成功', r1.afterLive && r1.afterLive.an === true,
    JSON.stringify(r1.afterLive));
  log('#1 播放后 rAF 实时循环已启动', r1.afterLive.on === true && r1.afterLive.raf === true,
    JSON.stringify(r1.afterLive));
  log('#1 能读到频谱帧', r1.frameCount >= 15 && r1.frameNonZero >= 8,
    `frames=${r1.frameCount} nonzero=${r1.frameNonZero}`);
  /* 这是本次需求的核心断言：响度必须在变，不是静态 */
  log('#1 响度随声音起伏（非静态）', r1.frameSpread > 0.02,
    `min=${r1.frameMin} max=${r1.frameMax} spread=${r1.frameSpread}`);
  log('#1 暂停后实时链路停止', r1.afterPause && r1.afterPause.on === false && r1.afterPause.raf === false,
    JSON.stringify(r1.afterPause));

  /* ============ #1b 柱子高度真的跟着跳（画布层面） ============ */
  const r1b = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const a = document.getElementById('abAudio');
    const cv = document.getElementById('abWave');
    const ctx = cv.getContext('2d');

    /* 播放头区域的「非透明像素总高度」作为柱子总高度的代理 */
    const inkAt = () => {
      const col = Math.round(cv.width * 0.5);
      const d = ctx.getImageData(Math.max(0, col - 6), 0, 12, cv.height).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40) ink++;
      return ink;
    };

    try { await a.play(); } catch (_) {}
    await w(500);
    const samples = [];
    for (let k = 0; k < 22; k++) { samples.push(inkAt()); await w(80); }
    a.pause();
    await w(260);
    const after = inkAt();

    const mn = Math.min.apply(null, samples);
    const mx = Math.max.apply(null, samples);
    return { samples, min: mn, max: mx, spread: mx - mn, after };
  })()`);

  log('#1b 画布柱子像素随播放变化', r1b.spread > 0,
    `min=${r1b.min} max=${r1b.max} spread=${r1b.spread} samples=${JSON.stringify(r1b.samples.slice(0, 10))}`);

  /* ============ #2 波形样式切换 ============ */
  const r2 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const cv = document.getElementById('abWave');
    const ctx = cv.getContext('2d');
    const out = {};

    const inkCount = () => {
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40) ink++;
      return ink;
    };

    /* 每种样式画一遍，记录像素量：不同样式覆盖面积应当明显不同 */
    out.perStyle = {};
    for (const s of window.AB._styles()) {
      window.AB._setStyle(s);
      await w(120);
      out.perStyle[s] = { ink: inkCount(), attr: cv.dataset.style, cur: window.AB._style() };
    }

    /* 切回默认，并检查设置是否落盘 */
    window.AB._setStyle('bars');
    await w(100);
    out.saved = (window.S.state.settings.audio || {}).waveStyle || '';
    out.attrAfter = cv.dataset.style;

    /* 非法样式必须被忽略（不写坏设置，不改 DOM） */
    window.AB._setStyle('__nope__');
    await w(100);
    out.afterBad = { style: window.AB._style(), saved: (window.S.state.settings.audio || {}).waveStyle };

    return out;
  })()`);

  const keys = Object.keys(r2.perStyle || {});
  log('#2 五种样式都记录了绘制结果', keys.length === 5, JSON.stringify(keys));
  const inks = keys.map((k) => r2.perStyle[k].ink);
  log('#2 每种样式都真的画出内容', inks.every((v) => v > 500), JSON.stringify(r2.perStyle));
  log('#2 不同样式覆盖面积不同（不是同一份画法）',
    new Set(inks.map((v) => Math.round(v / 400))).size >= 3,
    `ink=${inks.join('/')}`);
  log('#2 切换后 canvas dataset 同步', keys.every((k) => r2.perStyle[k].attr === k),
    keys.map((k) => `${k}:${r2.perStyle[k].attr}`).join(' '));
  log('#2 样式写回设置（持久化）', r2.saved === 'bars', `saved=${r2.saved}`);
  log('#2 非法样式被忽略', r2.afterBad.style === 'bars' && r2.afterBad.saved === 'bars',
    JSON.stringify(r2.afterBad));

  /* ============ #2b 样式落盘 + 重新打开后沿用 ============ */
  const r2b = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.AB._setStyle('dots');
    await w(200);
    /* saveSettings 是防抖的，等它落盘 */
    window.S.saveNow ? window.S.saveNow() : null;
    await w(500);

    /* 直接从磁盘读 index，确认 waveStyle 真的写进去了 */
    const idx = await window.folio.loadIndex();
    const onDisk = ((idx.data || idx || {}).settings || {}).audio || {};

    window.AB.close();
    await w(150);

    /* 模拟冷启动：内存里的设置清回默认，再从 index 重新注入 */
    window.S.state.settings.audio = { rate: 1, volume: 0.8, waveStyle: 'bars' };
    window.S.state.settings.audio.waveStyle = onDisk.waveStyle || 'bars';
    window.AB.init();
    window.AB.open(${JSON.stringify(abId)});
    await w(700);

    return {
      onDisk: onDisk.waveStyle || '',
      style: window.AB._style(),
      attr: document.getElementById('abWave').dataset.style,
    };
  })()`);
  log('#2b waveStyle 已写入磁盘', r2b.onDisk === 'dots', `onDisk=${r2b.onDisk}`);
  log('#2b 重新打开播放器沿用上次样式', r2b.style === 'dots' && r2b.attr === 'dots',
    JSON.stringify(r2b));

  /* ============ #2c 更多菜单内容 ============ */
  const r2c = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const btn = document.getElementById('abMoreBtn');
    btn.click();
    await w(150);
    const menu = document.getElementById('menu');
    /* 注意：open 必须在点击菜单项之前读，点完菜单就关了 */
    const openBefore = menu.classList.contains('on');
    /* 菜单项结构是 [图标span][文字span]，所以只取「文字那一个」 */
    const items = Array.from(menu.querySelectorAll('.menu-item'))
      .map(n => (n.querySelector('span + span') || n.querySelector('span') || {}).textContent || '');
    const checked = menu.querySelectorAll('.menu-item.on').length;
    /* 点第一项应切回柱状 */
    const first = menu.querySelector('.menu-item');
    if (first) first.click();
    await w(150);
    return {
      open: openBefore,
      items, checked,
      afterClick: window.AB._style(),
      closed: !menu.classList.contains('on'),
    };
  })()`);
  log('#2c 点击「更多」弹出菜单', r2c.open === true && r2c.items.length === 5,
    JSON.stringify(r2c.items));
  log('#2c 菜单有中文样式名', r2c.items.includes('柱状') && r2c.items.includes('点阵'),
    JSON.stringify(r2c.items));
  log('#2c 当前样式有勾选态', r2c.checked === 1, `checked=${r2c.checked}`);
  log('#2c 菜单项可点击切换', r2c.afterClick === 'bars' && r2c.closed === true,
    `style=${r2c.afterClick}`);

  /* ============ 收尾：关掉播放器 ============ */
  await js(`window.AB.close()`);
  const closed = await js(`window.AB.isOpen()`);
  log('收尾：播放器已关闭', closed === false);
}
