/*
 * v1.17.0（#1）有声书进度条宽度验证。
 *
 * 用户报「进度条长度显示异常，应从头 00:00:00 到音频结尾」。
 * 根因是全局 `input[type="range"]{width:108px}` 权重 (0,1,1)
 * 压过 `.ab-seek{width:100%}` 的 (0,1,0)。
 *
 * 判据：进度条实际渲染宽度必须接近其容器宽度（≥95%），
 * 且两端时间文本是 00:00:00 形态。
 */
'use strict';

const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-seek-1170'));

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1280, height: 860,
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true },
  });
  await win.loadFile(path.join(ROOT, 'src', 'index.html'));
  await new Promise((r) => setTimeout(r, 2000));

  const r = await win.webContents.executeJavaScript(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    if (!window.AB) return { err: 'AB 不可用' };
    if (!window.S) return { err: 'S 不可用' };

    /*
     * 宽度是纯 CSS 问题，不需要真跑音频。
     * 播放器容器是 #abook，靠 .on 类显示（.abook{display:none}）。
     * 直接加上 .on 让它参与布局，再量 .ab-progress 与 #abSeek 的实际宽度。
     * 旧版这里必然量到 108px（全局 input[type=range] 的宽度）。
     */
    const root = document.getElementById('abook');
    if (root) root.classList.add('on');
    await w(500);

    const seek = document.getElementById('abSeek');
    const prog = document.querySelector('.ab-progress');
    if (!seek) return { err: '找不到 #abSeek' };

    const sr = seek.getBoundingClientRect();
    const pr = prog ? prog.getBoundingClientRect() : { width: 0 };
    const cs = getComputedStyle(seek);
    const cur = document.getElementById('abCur');
    const dur = document.getElementById('abDur');

    // 再用一个模拟元素做对照：确认全局规则仍然在生效（它不该影响 .ab-seek）
    const probe = document.createElement('input');
    probe.type = 'range';
    probe.style.position = 'fixed';
    probe.style.left = '-9999px';
    document.body.appendChild(probe);
    const probeW = Math.round(probe.getBoundingClientRect().width);
    probe.remove();

    return {
      seekW: Math.round(sr.width),
      progW: Math.round(pr.width),
      cssWidth: cs.width,
      curText: cur ? cur.textContent : '',
      durText: dur ? dur.textContent : '',
      probeW,                       // 仍是 108 才说明全局规则没被改坏
      fwRatio: pr.width > 0 ? +(sr.width / pr.width).toFixed(3) : 0,
    };
  })()`, true);

  console.log('\n=== v1.17.0 进度条诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    // 关键判据 1：不能还是 108px
    push(r.seekW > 200, `进度条宽度 ${r.seekW}px（需 >200，旧版被压成 108px）`);
    // 判据 2：撑满容器
    push(r.fwRatio >= 0.95, `占容器比例 ${r.fwRatio}（需 ≥0.95）`);
    // 判据 3：时间格式
    push(/^\d{2}:\d{2}:\d{2}$/.test(r.curText), `左端时间 "${r.curText}" 需为 HH:MM:SS`);
    push(/^\d{2}:\d{2}:\d{2}$/.test(r.durText), `右端时间 "${r.durText}" 需为 HH:MM:SS`);
  } else {
    push(false, `脚本失败：${JSON.stringify(r)}`);
  }

  console.log('\n--- 结果 ---');
  log.forEach((l) => console.log(l));
  const bad = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${bad === 0 ? 'ALL PASS' : bad + ' FAILED'}  (${log.length} 项)`);
  app.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(2); });
