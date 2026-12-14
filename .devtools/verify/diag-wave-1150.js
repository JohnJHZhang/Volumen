'use strict';
/*
 * v1.15.0（#7）验证：波纹图「整条随声音跳动」。
 *
 * 判据（对比 v1.13.0 的旧行为）：
 *   同一组静态峰值 peaks，只改 wave.env（整体响度），
 *   整条柱子的平均高度必须随之上升；而旧实现只有播放头附近动。
 * 这里直接调 AB._barValue 取真实数值，不依赖音频解码。
 */
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

process.env.FOLIO_RENDER = '1';
require('../../main.js');
delete process.env.FOLIO_RENDER;
delete process.env.FOLIO_SMOKE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = path.join(__dirname, '..', 'shots');

app.whenReady().then(async () => {
  await sleep(600);
  const w = BrowserWindow.getAllWindows()[0];
  if (w.webContents.isLoading()) await new Promise((r) => w.webContents.once('did-finish-load', r));
  await sleep(1500);
  const js = (c) => w.webContents.executeJavaScript(c, true);

  const out = await js(`(async () => {
    const wave = window.AB._wave;
    const n = 80;
    /* 造一条有起伏的静态骨架 */
    const peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) peaks[i] = 0.25 + 0.5 * Math.abs(Math.sin(i / 6));
    wave.peaks = peaks;
    wave.live = new Float32Array(n).fill(0.3);
    wave.live2 = true;
    wave.w = 640; wave.h = 56;

    const sample = (env) => {
      wave.env = env;
      const v = [];
      for (let i = 0; i < n; i++) v.push(window.AB._barValue(i, n, peaks, 10, true));
      const avg = v.reduce((a, b) => a + b, 0) / n;
      /* 「整条」的判据：离播放头很远的柱子也得跟着变 */
      const far = [60, 65, 70, 75, 79].map(i => v[i]);
      return { avg: +avg.toFixed(4), farAvg: +(far.reduce((a,b)=>a+b,0)/far.length).toFixed(4),
               max: +Math.max(...v).toFixed(4), min: +Math.min(...v).toFixed(4) };
    };

    const quiet = sample(0.05);   // 安静段
    const mid = sample(0.20);     // 正常朗读
    const loud = sample(0.40);    // 大声

    /* 对照：同一个 env 下，播放头附近与远端都应该有值（不是只有头部动） */
    wave.env = 0.40;
    const near = window.AB._barValue(10, n, peaks, 10, true);
    const remote = window.AB._barValue(70, n, peaks, 10, true);

    /* 对照 v1.13.0 旧公式：base 完全不受 env 影响 */
    const oldStyle = peaks[70];

    /* 静态（未播放）时必须退回骨架本身，不能残留实时值 */
    const still = (() => { const v = []; for (let i = 0; i < n; i++)
      v.push(window.AB._barValue(i, n, peaks, 10, false)); return v.slice(60, 65); })();

    wave.live = null; wave.live2 = false; wave.env = 0; wave.peaks = null;
    return { quiet, mid, loud, near: +near.toFixed(4), remote: +remote.toFixed(4),
      oldRemote: +oldStyle.toFixed(4), still: still.map(x => +x.toFixed(3)) };
  })()`);

  const mono = out.quiet.avg < out.mid.avg && out.mid.avg < out.loud.avg;
  const farMoves = out.loud.farAvg > out.quiet.farAvg * 1.4;
  const remoteMoves = out.remote > out.oldRemote;

  console.log('--- v1.15.0 #7 波纹随响度整体伸缩 ---');
  console.log(`安静 env=0.05 → avg=${out.quiet.avg} 远端=${out.quiet.farAvg}`);
  console.log(`正常 env=0.20 → avg=${out.mid.avg} 远端=${out.mid.farAvg}`);
  console.log(`大声 env=0.40 → avg=${out.loud.avg} 远端=${out.loud.farAvg}`);
  console.log(`单调递增 avg: ${mono}`);
  console.log(`远端柱随响度放大(>1.4x): ${farMoves}`);
  console.log(`远端 播放头=10 的第70根: 新=${out.remote} 旧=${out.oldRemote} → ${remoteMoves}`);
  console.log(`未播放时回退骨架: ${JSON.stringify(out.still)}`);
  const ok = mono && farMoves && remoteMoves;
  console.log(ok ? 'RESULT PASS' : 'RESULT FAIL');

  /* 顺带截一张有声书模块（#7 的承载界面） */
  fs.mkdirSync(SHOTS, { recursive: true });
  await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('audiobooks'); await w(400);
  })()`);
  await sleep(400);
  fs.writeFileSync(path.join(SHOTS, '27-audiobooks-wave.png'), (await w.capturePage()).toPNG());

  await sleep(200);
  app.exit(ok ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(1); });
