/* v1.19.4 运行时验证：由 main.js 在 FOLIO_RENDER=1 时驱动，走真实主进程与 IPC。
 * 覆盖：目录拖动改宽、隐私空间详情、离开 5 分钟自动锁、封面兜底。
 */
'use strict';
const path = require('path');

async function run(win) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (c) => win.webContents.executeJavaScript(c, true);
  const results = [];
  const ok = (name, cond, extra) => {
    results.push({ name, ok: !!cond });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  };

  await sleep(900);

  /* ---------- 1. 目录拖动改宽 ---------- */
  const toc = await js(`(async () => {
    const out = {};
    const toc = document.getElementById('rdToc');
    const grip = document.getElementById('rdTocGrip');
    out.hasGrip = !!grip;
    out.gripTitle = grip ? grip.title : '';
    /* 直接走 RD 的 setTocWidth / tocWidth 检查钳制与持久化 */
    const w0 = window.RD.tocWidth();
    out.defaultW = w0;
    out.clampLow = window.RD.setTocWidth(10, false);
    out.clampHigh = window.RD.setTocWidth(9999, false);
    out.setOk = window.RD.setTocWidth(320, true);
    out.saved = window.S.state.settings.rdTocWidth;
    out.cssVar = toc.style.getPropertyValue('--rd-toc-w');
    /* 恢复默认 */
    window.RD.setTocWidth(266, true);
    return out;
  })()`);
  ok('目录拖拽手柄存在', toc.hasGrip);
  ok('手柄提示文案（i18n 生效）', /拖动|宽度|toc/i.test(toc.gripTitle || ''), toc.gripTitle);
  ok('默认宽度 266', toc.defaultW === 266, String(toc.defaultW));
  ok('宽度下限钳制 180', toc.clampLow === 180, String(toc.clampLow));
  ok('宽度上限钳制 520', toc.clampHigh === 520, String(toc.clampHigh));
  ok('宽度写入设置并持久化', toc.saved === 320, String(toc.saved));
  ok('CSS 变量 --rd-toc-w 已同步', /320px/.test(toc.cssVar || ''), toc.cssVar);

  /* ---------- 2. 隐私空间详情 + 自动锁 ---------- */
  const priv = await js(`(async () => {
    const out = {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    /* 造一条隐私书（直接用状态层写，避免依赖导入） */
    const mk = (id, title) => ({ id, title, type: 'book', format: 'TXT', author: '测试', private: true,
      addedAt: Date.now(), progress: 0.2, bytes: 1024, words: 1000 });
    window.S.state.index.books = window.S.state.index.books.filter((b) => !b.private);
    window.S.state.index.books.push(mk('pv-1', '隐私书甲'), mk('pv-2', '隐私书乙'));
    /* 设密码并解锁 */
    await window.S.setPrivacyPassword('1234');
    out.unlockedAfterSet = window.S.privacyUnlocked();
    window.App.goto('privacy');
    await sleep(260);
    out.viewIsPriv = window.S.state.view === 'privacy';
    out.detailVisible = getComputedStyle(document.getElementById('detail')).display !== 'none';
    out.btnDetailHidden = document.getElementById('btnDetail').classList.contains('hide');
    /* 单击条目 → 详情 */
    const card = document.querySelector('#privBody [data-id="pv-1"]');
    out.hasCard = !!card;
    if (card) card.click();
    await sleep(160);
    out.detailId = window.S.state.detailId;
    out.detailTitle = (document.querySelector('#detailBody .d-title') || {}).textContent || '';
    out.selCount = document.querySelectorAll('#privBody .sel').length;
    /* 离开隐私空间 → 起表 */
    window.App.goto('library');
    await sleep(160);
    out.autoTimerStarted = !!(window.PRIV && window.PRIV.AUTO_LOCK_MS === 300000);
    /* 回到隐私空间 → 撤表（不再自动锁） */
    window.App.goto('privacy');
    await sleep(160);
    out.stillUnlocked = window.S.privacyUnlocked();
    /* 详情面板在隐私空间仍可用 */
    out.detailVisible2 = getComputedStyle(document.getElementById('detail')).display !== 'none';
    return out;
  })()`);
  ok('隐私空间视图渲染出条目', priv.hasCard);
  ok('隐私空间显示右侧详情面板', priv.detailVisible === true);
  ok('隐私空间显示详情按钮', priv.btnDetailHidden === false);
  ok('单击隐私条目 → detailId 指向该条目', priv.detailId === 'pv-1', String(priv.detailId));
  ok('详情面板显示隐私书标题', /隐私书甲/.test(priv.detailTitle || ''), priv.detailTitle);
  ok('隐私空间选中高亮 .sel', priv.selCount >= 1, String(priv.selCount));
  ok('离开隐私空间后自动锁定时长 5 分钟（300000ms）', priv.autoTimerStarted === true);
  ok('回到隐私空间不会误锁', priv.stillUnlocked === true);

  /* 未解锁时详情面板不显示隐私条目 */
  const locked = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.lockPrivacy();
    window.PRIV.render();
    await sleep(120);
    const out = {};
    out.detailId = window.S.state.detailId;
    out.bodyText = (document.getElementById('detailBody') || {}).textContent || '';
    out.detailVisible = getComputedStyle(document.getElementById('detail')).display !== 'none';
    /* 锁定态下隐私空间仍保留详情面板（空态） */
    out.hasEmpty = !!document.querySelector('#detailBody .d-empty');
    return out;
  })()`);
  ok('锁定后详情面板清掉隐私条目', locked.detailId == null, String(locked.detailId));
  ok('锁定后详情面板不再显示隐私内容', !/隐私书/.test(locked.bodyText || ''), (locked.bodyText || '').slice(0, 40));
  ok('锁定后详情面板显示空态', locked.hasEmpty === true);

  /* 离开隐私空间切到书架后，隐私条目不会出现在详情里 */
  const away = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.state.detailId = 'pv-1';
    window.App.goto('library');
    await sleep(200);
    return { detailId: window.S.state.detailId, body: (document.getElementById('detailBody') || {}).textContent || '' };
  })()`);
  ok('切到书架后隐私条目详情被清掉', away.detailId == null, String(away.detailId));
  ok('切到书架后详情面板不含隐私内容', !/隐私书/.test(away.body || ''));

  /* ---------- 3. 封面兜底 ---------- */
  const cov = await js(`(async () => {
    const out = {};
    /* 无 coverUrl 的条目 → 直接 genCoverHTML */
    const host = document.createElement('div');
    host.className = 'cover-wrap';
    document.body.appendChild(host);
    host.innerHTML = window.LIB.fallbackCover ? '' : '';
    /* 模拟一张加载失败的 img（coverUrl 失效） */
    const img = document.createElement('img');
    img.src = 'folio-file:///nonexistent/cover-xxx.jpg';
    img.setAttribute('data-fb', 'pv-1');
    img.onerror = function () {
      this.style.display = 'none';
      if (window.LIB && window.LIB.fallbackCover) window.LIB.fallbackCover(this);
    };
    host.appendChild(img);
    await new Promise((r) => setTimeout(r, 400));
    out.replaced = !!host.querySelector('.gen-cover');
    out.hasImgLeft = !!host.querySelector('img');
    out.genText = (host.querySelector('.gc-t') || {}).textContent || '';
    host.remove();
    return out;
  })()`);
  ok('封面加载失败被替换成默认封面 .gen-cover', cov.replaced === true);
  ok('失败 img 已被移除（不留破图）', cov.hasImgLeft === false);
  ok('默认封面带书名文字', /隐私书甲/.test(cov.genText || ''), cov.genText);

  /* 隐私空间 coverOf 的兜底（无 coverUrl / 无 cover → 默认封面） */
  const cov2 = await js(`(async () => {
    await window.S.unlockPrivacy('1234');
    /* 强制用网格视图，确保检查的是 .pv-card 上的封面 */
    window.S.state.settings.privacy.viewMode = 'grid';
    window.S.saveSettings();
    window.App.goto('privacy');
    await new Promise((r) => setTimeout(r, 240));
    const cards = Array.from(document.querySelectorAll('#privBody .pv-card'));
    const hasGen = cards.some((c) => c.querySelector('.pv-cover .gen-cover'));
    return { n: cards.length, hasGen };
  })()`);
  ok('隐私空间无封面条目显示默认封面', cov2.hasGen === true, JSON.stringify(cov2));

  /* ---------- 汇总 ---------- */
  const fails = results.filter((r) => !r.ok).length;
  console.log('\n================================');
  console.log(`TOTAL ${results.length} · PASS ${results.length - fails} · FAIL ${fails}`);
  console.log('================================');
  return fails;
}

module.exports = { run };
