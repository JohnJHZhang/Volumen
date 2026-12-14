/*
 * v1.16.0（#2）波纹验证。
 *
 * 用户反馈：「依旧是根据播放进度展示」+「要根据声音大小跳动」。
 * 这个脚本不碰真实音频，直接驱动 AB._barValue 取真值，验证三件事：
 *
 *   A. 改变 playedIdx（播放进度）→ 整条平均高度变化必须极小（≤5%）
 *   B. 改变 wave.live（声音能量）→ 高度必须显著跟随（≥40% 幅度差）
 *   C. 同一份频谱、不同 playedIdx → 逐柱高度差几乎为 0（不再随进度扫）
 */
'use strict';

const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
const ud = path.join(ROOT, '.devtools', 'verify', '.ud-wave-1160');
app.setPath('userData', ud);

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1200, height: 800,
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true },
  });
  await win.loadFile(path.join(ROOT, 'src', 'index.html'));
  await new Promise((r) => setTimeout(r, 1800));

  const r = await win.webContents.executeJavaScript(`(async () => {
    const AB = window.AB || null;
    if (!AB || typeof AB._barValue !== 'function') {
      return { err: 'AB._barValue 不可用', keys: Object.keys(window).filter(k => /audio|folio/i.test(k)) };
    }
    const n = 64;
    const peaks = Array.from({ length: n }, (_, i) => 0.3 + 0.6 * Math.abs(Math.sin(i * 0.7)));

    // 造一份"朗读语音"频谱：低频强、高频弱，带起伏
    const live = Array.from({ length: n }, (_, i) => {
      const f = i / n;
      return Math.max(0, (0.42 * Math.exp(-f * 2.2)) * (0.75 + 0.5 * Math.sin(i * 1.3)));
    });

    // 注入内部状态：这是 AB._barValue 真正读的字段
    const setState = (band, env, agc) => {
      AB._wave.live = band;
      AB._wave.env = env;
      AB._wave.agc = agc;
    };
    if (!AB._wave) return { err: 'AB._wave 未导出' };

    const mean = (idx) => {
      let s = 0;
      for (let i = 0; i < n; i++) s += AB._barValue(i, n, peaks, idx, true);
      return s / n;
    };
    const vec = (idx) => Array.from({ length: n }, (_, i) => AB._barValue(i, n, peaks, idx, true));

    const out = {};

    // ---- A：固定声音，播放进度从 0 → n-1，平均高度
    setState(live, 0.24, 0.5);
    const prog = [0, 8, 16, 24, 32, 40, 48, 56, 63];
    const means = prog.map(mean);
    const mn = Math.min(...means), mx = Math.max(...means);
    out.A = { means: means.map((v) => +v.toFixed(4)), min: +mn.toFixed(4), max: +mx.toFixed(4),
              spread: +((mx - mn) / Math.max(1e-6, (mn + mx) / 2)).toFixed(4) };

    // ---- B：固定进度，声音能量三档
    setState(live.map((v) => v * 0.25), 0.06, 0.5);
    const quiet = mean(30);
    setState(live, 0.24, 0.5);
    const normal = mean(30);
    setState(live.map((v) => Math.min(1, v * 2.1)), 0.4, 0.5);
    const loud = mean(30);
    out.B = { quiet: +quiet.toFixed(4), normal: +normal.toFixed(4), loud: +loud.toFixed(4),
              gainQ2L: +((loud - quiet) / Math.max(1e-6, quiet)).toFixed(3) };

    // ---- C：同一份频谱，逐柱向量在两种进度下的最大差
    setState(live, 0.24, 0.5);
    const v0 = vec(0), v40 = vec(40);
    let mdiff = 0;
    for (let i = 0; i < n; i++) mdiff = Math.max(mdiff, Math.abs(v0[i] - v40[i]));
    out.C = { maxDiff: +mdiff.toFixed(4) };

    // ---- D：频谱形状不同 → 高度形状必须不同（证明不是骨架在主导）
    setState(live.map((v, i) => (i < n / 2 ? v : v * 0.15)), 0.24, 0.5);
    const vL = vec(30);
    setState(live.map((v, i) => (i < n / 2 ? v * 0.15 : v)), 0.24, 0.5);
    const vR = vec(30);
    let shapeDiff = 0;
    for (let i = 0; i < n; i++) shapeDiff = Math.max(shapeDiff, Math.abs(vL[i] - vR[i]));
    out.D = { shapeDiff: +shapeDiff.toFixed(4) };

    // ---- E：对照 —— 关闭实时频谱（liveOn=false）应退回静态骨架
    const off = Array.from({ length: n }, (_, i) => AB._barValue(i, n, peaks, 30, false));
    let offEq = 0;
    for (let i = 0; i < n; i++) offEq = Math.max(offEq, Math.abs(off[i] - peaks[i]));
    out.E = { offEq: +offEq.toFixed(4) };

    return out;
  })()`, true);

  console.log('\n=== v1.16.0 波纹诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    // A：进度不影响整体高度
    push(r.A.spread <= 0.05,
      `A 进度无关：平均高度 spread=${r.A.spread} (需 ≤0.05)  min=${r.A.min} max=${r.A.max}`);
    // C：逐柱几乎不变（只有播放头附近允许极小差异）
    push(r.C.maxDiff <= 0.12,
      `C 逐柱不随进度：maxDiff=${r.C.maxDiff} (需 ≤0.12)`);
    // B：音量越大越高
    push(r.B.loud > r.B.normal && r.B.normal > r.B.quiet && r.B.gainQ2L >= 0.4,
      `B 随声音变化：quiet=${r.B.quiet} < normal=${r.B.normal} < loud=${r.B.loud} (增益 ${r.B.gainQ2L})`);
    // D：频谱形状影响高度形状
    push(r.D.shapeDiff >= 0.2,
      `D 形状由频谱决定：shapeDiff=${r.D.shapeDiff} (需 ≥0.2)`);
    // E：无实时数据时退回骨架
    push(r.E.offEq <= 0.001,
      `E 静默退回骨架：offEq=${r.E.offEq} (需 ≈0)`);
  } else {
    push(false, `脚本失败：${JSON.stringify(r)}`);
  }

  console.log('\n--- 结果 ---');
  log.forEach((l) => console.log(l));
  const bad = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${bad === 0 ? 'ALL PASS' : bad + ' FAILED'}  (${log.length} 项)`);
  app.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(2); });
