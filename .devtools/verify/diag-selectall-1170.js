/*
 * v1.17.0（#6）五个菜单「列表全选」验证。
 *
 * 用户要求：书架 / 有声书 / 漫画 / 收藏 / 隐私空间 五个列表都要有全选按钮。
 *
 * 用真实 main.js 启动（走 preload + IPC），断言走 executeJavaScript。
 * 自建 BrowserWindow 会因为缺 preload 让 S.loadIndex 抛错、App.init 中断，
 * 隐私空间等模块的 init 根本没跑到（v1.17.0 调试时踩过这个坑）。
 *
 * 判据：
 *   ① 五个视图工具栏 #btnSelectAll 都可见；
 *   ② 点一次 = 当前可见条目全选中，浮动条出现、计数正确、DOM 高亮落下；
 *   ③ 再点一次 = 全部取消，浮动条消失；
 *   ④ 隐私空间锁定时不可全选（安全边界），解锁后可；
 *   ⑤ 全局 input[type=range] 宽度仍是 108（本次改动不碰它）。
 */
'use strict';

const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-selectall-1170'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await sleep(2500);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.error('no window'); app.exit(2); return; }
  const js = (c) => win.webContents.executeJavaScript(c, true);

  const r = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    if (!window.S || !window.LIB || !window.App) return { err: 'S/LIB/App 不可用' };

    /* ---------- 造数据：每个视图独立类型，互不串味 ---------- */
    const now = Date.now();
    const mk = (id, type, extra) => Object.assign({
      id, type, format: 'EPUB', title: id, author: 'a', cover: '',
      chapters: 10, words: 1000, addedAt: now, lastReadAt: 0, bytes: 1000,
      progress: 0, favorite: false, shelfId: null, tags: [], private: false,
    }, extra || {});

    const books = [
      mk('sb-1', 'book'), mk('sb-2', 'book'), mk('sb-3', 'book', { favorite: true }),
      mk('sa-1', 'audiobook', { tracks: [{ file: 'x.mp3', dur: 60 }] }),
      mk('sa-2', 'audiobook', { tracks: [{ file: 'y.mp3', dur: 60 }], favorite: true }),
      mk('sc-1', 'comic', { comic: { pageCount: 20 } }),
      mk('sc-2', 'comic', { comic: { pageCount: 20 } }),
    ];
    const priv = [mk('sp-1', 'book', { private: true }), mk('sp-2', 'book', { private: true })];
    const all = books.concat(priv);
    /* 走 IO 落盘再重载，避免内存索引与磁盘不一致 */
    await window.folio.saveIndex({ version: 3, books: all, shelves: [], sources: [] });
    await window.S.load();

    const out = { steps: [] };

    async function probe(view) {
      window.App.goto(view);
      await w(340);
      const tb = document.getElementById('btnSelectAll');
      const ids = window.LIB.visibleIds();
      return {
        view, n: ids.length,
        btnExists: !!tb,
        btnVisible: !!tb && tb.offsetParent !== null,
        btnTitle: tb ? tb.title : '',
      };
    }

    /* ---------- ① 四个书架类视图 ---------- */
    for (const v of ['library', 'audiobooks', 'comics', 'favorites']) out.steps.push(await probe(v));

    /* ---------- ② 书架点一次全选 ---------- */
    window.App.goto('library');
    await w(320);
    window.LIB.selectAll();
    await w(240);
    out.librarySelCount = window.S.state.selection.size;
    out.libraryVisible = window.LIB.visibleIds().length;
    const bar = document.getElementById('selBar');
    out.barExists = !!bar;
    out.barText = bar ? (bar.querySelector('#selCount') || {}).textContent || '' : '';
    out.allBtnText = bar ? (bar.querySelector('#selAllTxt') || {}).textContent || '' : '';
    out.pickedCount = document.querySelectorAll('#libBody .picked').length;
    const tb0 = document.getElementById('btnSelectAll');
    out.tbPressed = tb0 ? tb0.getAttribute('aria-pressed') : null;

    /* ---------- ③ 再点一次取消 ---------- */
    window.LIB.selectAll();
    await w(240);
    out.afterToggleCount = window.S.state.selection.size;
    out.barAfterToggle = !!document.getElementById('selBar');

    /* ---------- ④ 其余三个视图各自全选 ---------- */
    const per = {};
    for (const v of ['audiobooks', 'comics', 'favorites']) {
      window.App.goto(v);
      await w(320);
      window.LIB.exitSelect();
      await w(150);
      window.LIB.selectAll();
      await w(220);
      per[v] = { visible: window.LIB.visibleIds().length, selected: window.S.state.selection.size };
    }
    out.perView = per;
    window.LIB.exitSelect();
    await w(160);

    /* ---------- ⑤ 隐私空间 ---------- */
    const pv = {};
    await window.S.setPrivacyPassword('1234');   /* 设完是解锁态 */
    window.S.lockPrivacy();                       /* 主动锁定，测锁定边界 */
    if (window.PRIV) window.PRIV.render();
    window.App.goto('privacy');
    await w(380);
    let tb = document.getElementById('btnSelectAll');
    pv.lockedVisible = !!tb && tb.offsetParent !== null;
    pv.lockedIds = (window.PRIV && window.PRIV.visibleIds) ? window.PRIV.visibleIds().length : -1;

    pv.unlockOk = await window.S.unlockPrivacy('1234');
    if (window.PRIV) window.PRIV.render();
    await w(380);
    tb = document.getElementById('btnSelectAll');
    pv.unlockedIds = (window.PRIV && window.PRIV.visibleIds) ? window.PRIV.visibleIds().length : -1;
    pv.unlockedVisible = !!tb && tb.offsetParent !== null;
    window.LIB.selectAll();
    await w(240);
    pv.selected = window.S.state.selection.size;
    pv.pickedDom = document.querySelectorAll('#privBody .pv-card.picked').length;
    pv.barExists = !!document.getElementById('selBar');
    window.LIB.exitSelect();
    await w(160);
    out.priv = pv;

    /* ---------- ⑥ 回归探针 ---------- */
    const probeEl = document.createElement('input');
    probeEl.type = 'range';
    probeEl.style.position = 'fixed'; probeEl.style.left = '-9999px';
    document.body.appendChild(probeEl);
    out.probeW = Math.round(probeEl.getBoundingClientRect().width);
    probeEl.remove();

    /* 清理 */
    await window.folio.saveIndex({ version: 3, books: [], shelves: [], sources: [] });
    await window.S.load();
    return out;
  })()`);

  console.log('\n=== v1.17.0 全选功能诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    for (const s of r.steps || []) {
      push(s.btnExists && s.btnVisible, `${s.view}: 全选按钮可见（条目 ${s.n}）`);
    }
    push(r.librarySelCount === r.libraryVisible && r.libraryVisible > 0,
      `书架全选：可见 ${r.libraryVisible} / 选中 ${r.librarySelCount}`);
    push(r.barExists, '全选后浮动选择条出现');
    push(r.barText.length > 0, `浮动条计数文案："${r.barText}"`);
    push(r.pickedCount > 0, `选中高亮落到 DOM（${r.pickedCount} 个 .picked）`);
    push(r.tbPressed === 'true', `全选后工具栏 aria-pressed=${r.tbPressed}（需 true）`);
    push(r.allBtnText.length > 0, `浮动条按钮文案随状态切换："${r.allBtnText}"`);
    push(r.afterToggleCount === 0, `再点一次清空选中（剩 ${r.afterToggleCount}）`);
    push(!r.barAfterToggle, '清空后浮动选择条消失');

    for (const k of ['audiobooks', 'comics', 'favorites']) {
      const p = (r.perView || {})[k] || {};
      push(p.selected === p.visible && p.visible > 0, `${k}: 可见 ${p.visible} / 选中 ${p.selected}`);
    }

    const pv = r.priv || {};
    push(pv.lockedIds === 0, `隐私空间锁定：可见条目 0（实为 ${pv.lockedIds}）`);
    push(pv.lockedVisible === false, '隐私空间锁定时全选按钮隐藏');
    push(pv.unlockedIds > 0, `隐私空间解锁：可见条目 ${pv.unlockedIds}`);
    push(pv.unlockedVisible === true, '隐私空间解锁后全选按钮可见');
    push(pv.selected === pv.unlockedIds && pv.unlockedIds > 0,
      `隐私空间全选：可见 ${pv.unlockedIds} / 选中 ${pv.selected}`);
    push(pv.pickedDom > 0, `隐私空间选中高亮落到 DOM（${pv.pickedDom} 个 .pv-card.picked）`);

    push(r.probeW === 108, `全局 range 宽度仍为 108（实为 ${r.probeW}）`);
  } else {
    push(false, `脚本失败：${JSON.stringify(r)}`);
  }

  console.log('\n--- 结果 ---');
  log.forEach((l) => console.log(l));
  const bad = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${bad === 0 ? 'ALL PASS' : bad + ' FAILED'}  (${log.length} 项)`);
  app.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(2); });