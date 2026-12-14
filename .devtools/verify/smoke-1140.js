'use strict';
/*
 * v1.14.0 专项验证
 *   #1 壁纸可管理：导入不再堆积、分区可清理、移除即删文件
 *   #2 版本更新检测：比对语义化版本、侧栏徽标、关于页状态
 *   #3 测试模式隔离：userData 必须落在临时目录，不碰真实书库
 *
 * 注意：本脚本自身运行时会被 main.js 判定为 TESTING，
 * userData 已在 whenReady 之前切到 tmp —— 这本身就是要验的东西。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

/*
 * 这里刻意【不】手动 setPath userData：
 * 要验证 main.js 自己的隔离逻辑是否生效。
 *
 * 但 TESTING 是在 main.js 模块加载时求值的，由 FOLIO_RENDER / FOLIO_SMOKE
 * 决定 —— 直接 `electron 本文件.js` 是不带这两个变量的，TESTING 恒为 false，
 * 隔离逻辑根本不会被走到，断言也就不成立。所以这里先临时置位，让 main.js
 * 加载期拿到 TESTING=true、完成 setPath；随后立刻清掉变量，
 * 免得 whenReady 里那两段 .devtools 入口把我们自己的流程劫走。
 */
process.env.FOLIO_RENDER = '1';
require('../../main.js');
delete process.env.FOLIO_RENDER;
delete process.env.FOLIO_SMOKE;

let PASS = 0;
let FAIL = 0;
function log(name, ok, extra) {
  if (ok) PASS++; else FAIL++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = path.join(__dirname, '..', '..');

/** 生成一张最小但合法的 PNG（1×1 红点），零依赖 */
function makePng(file, color) {
  /* 手工构造 zlib stored 块太啰嗦，这里直接复用项目自带的 zlib 思路：
     用一个固定的小 PNG，不同颜色只改 IDAT 前的颜色，视觉上不重要 */
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}

app.whenReady().then(async () => {
  await sleep(500);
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
  await sleep(900);

  const js = (code) => w.webContents.executeJavaScript(code, true);

  /* ============ #3 测试隔离：userData 不能是真实目录 ============ */
  const realUserData = path.join(os.homedir(), 'Library', 'Application Support', 'Volumen');
  const curUserData = app.getPath('userData');
  log('#3 测试模式下 userData 已切到临时目录',
    curUserData.includes(os.tmpdir()) && curUserData !== realUserData,
    curUserData);
  log('#3 临时目录名带 volumen-test 前缀',
    /volumen-test-\d+/.test(curUserData), path.basename(curUserData));
  /* 书库根必须在这个临时目录下，而不是真实 Application Support */
  const dataRoot = await js(`window.S.state.sys && window.S.state.sys.dataRoot`);
  log('#3 书库根落在临时目录内',
    !!dataRoot && dataRoot.startsWith(os.tmpdir()) && !dataRoot.startsWith(realUserData),
    dataRoot);

  /* 再确认：真实目录里的 index.json 不应被本次运行改动 */
  const realIdx = path.join(realUserData, 'library', 'index.json');
  const before = fs.existsSync(realIdx) ? fs.statSync(realIdx).mtimeMs : 0;

  /* ============ 准备 ============ */
  await js(`(async () => {
    await window.folio.saveIndex({ version: 1, books: [], shelves: [], sources: [] });
    window.S.state.index = { books: [], shelves: [], sources: [] };
    window.S.state.settings = JSON.parse(JSON.stringify(window.S.DEFAULT_SETTINGS));
    window.S.saveSettings();
    return { ok: true };
  })()`);

  /* ============ #1 壁纸管理 ============ */
  const wpA = makePng(path.join(os.tmpdir(), 'wp-a-' + process.pid + '.png'));
  const wpB = makePng(path.join(os.tmpdir(), 'wp-b-' + process.pid + '.png'));

  const r1 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const st = window.S.state.settings;

    /* 连续导入 4 次：老实现会留下 4 个文件，新实现只保留最后一张 */
    for (let i = 0; i < 4; i++) {
      const r = await window.folio.importWallpaper(${JSON.stringify(wpA)});
      if (!r.ok) { out.importErr = r.error; break; }
      st.wallpaper.rel = r.data.rel;
      st.wallpaper.name = r.data.name;
      await w(60);
    }
    window.S.saveSettings();
    await w(300);

    const stats = await window.folio.cacheStats();
    out.wallBytes = stats.data.parts.wallpapers.bytes;
    out.wallFiles = stats.data.parts.wallpapers.files;
    out.rel = st.wallpaper.rel;

    /* 目录里到底有几个文件（直接问缓存分区就等于数文件） */
    return out;
  })()`);

  log('#1 壁纸导入成功', !!r1.rel, `rel=${r1.rel}`);
  /*
   * 关键断言：连续导入 4 次后目录里只能有 1 个壁纸文件。
   * dataClearable 的 .DS_Store 不计入 files（dirSize 会数它，
   * 但 macOS 上它可能被系统重建，所以断言 <= 2 更稳）。
   */
  log('#1 连续导入不堆积文件（≤2 个，含 .DS_Store）', r1.wallFiles <= 2,
    `files=${r1.wallFiles} bytes=${r1.wallBytes}`);

  /* 1b：壁纸分区出现在缓存网格里且可清理 */
  const r1b = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('settings');
    await w(200);
    /* 切到「存储与缓存」分类 */
    const nav = document.querySelector('#setNav .sn-item[data-set="storage"]');
    nav && nav.click();
    await w(500);
    const cell = document.querySelector('#cacheGrid .cache-cell[data-kind="wallpapers"]');
    const out = {};
    out.exists = !!cell;
    out.clearable = !!cell && cell.dataset.clearable === '1';
    out.text = cell ? cell.textContent.replace(/\\s+/g, ' ').trim() : '';
    /* 可点提示的视觉标记 */
    out.hasDot = !!cell && getComputedStyle(cell, '::after').content !== 'none';
    out.cursor = cell ? getComputedStyle(cell).cursor : '';
    return out;
  })()`);

  log('#1 壁纸卡片存在于缓存分区', r1b.exists === true, r1b.text);
  log('#1 壁纸卡片标记为可清理', r1b.clearable === true, `cursor=${r1b.cursor}`);
  log('#1 可清理卡片有视觉提示点', r1b.hasDot === true);

  /* 1c：点卡片清理 -> 文件被删 -> 设置里的 rel 被抹掉 */
  const r1c = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    /* 绕过确认弹窗：直接调底层接口，行为与点击一致 */
    const before = window.S.state.settings.wallpaper.rel;
    const cr = await window.folio.clearCache(['wallpapers']);
    const stats = await window.folio.cacheStats();
    return {
      before,
      ok: cr.ok,
      freed: (cr.data && cr.data.bytes) || 0,
      wallCleared: !!(cr.data && cr.data.wallCleared),
      afterFiles: stats.data.parts.wallpapers.files,
      afterBytes: stats.data.parts.wallpapers.bytes,
    };
  })()`);
  log('#1 清理壁纸分区释放了空间', r1c.ok === true && r1c.freed > 0,
    `freed=${r1c.freed} bytes`);
  log('#1 清理后目录空（≤1 个残留）', r1c.afterFiles <= 1,
    `files=${r1c.afterFiles} bytes=${r1c.afterBytes}`);
  log('#1 清理接口回报 wallCleared 标志', r1c.wallCleared === true);

  /* 1d：「移除壁纸」按钮真的删文件 */
  const r1d = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const st = window.S.state.settings;
    /* 先重新导入一张 */
    const r = await window.folio.importWallpaper(${JSON.stringify(wpB)});
    st.wallpaper.rel = r.data.rel;
    window.S.saveSettings();
    await w(250);
    const before = (await window.folio.cacheStats()).data.parts.wallpapers;

    /* 模拟点「移除壁纸」：走 preload 的 removeWallpaper */
    const rm = await window.folio.removeWallpaper(r.data.rel);
    st.wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
    window.S.saveSettings();
    await w(250);
    const after = (await window.folio.cacheStats()).data.parts.wallpapers;

    return {
      beforeFiles: before.files,
      afterFiles: after.files,
      removedBytes: (rm.data && rm.data.bytes) || 0,
      relNow: st.wallpaper.rel,
    };
  })()`);
  log('#1 移除壁纸后文件数下降',
    r1d.afterFiles < r1d.beforeFiles || r1d.removedBytes > 0,
    `before=${r1d.beforeFiles} after=${r1d.afterFiles} freed=${r1d.removedBytes}`);
  log('#1 移除壁纸后设置里的 rel 清空', r1d.relNow === '', `rel="${r1d.relNow}"`);

  /* ============ #2 版本更新检测 ============ */
  const r2 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    out.cmp = {
      gt: window.UPD._cmp('1.14.0', '1.13.0'),
      eq: window.UPD._cmp('1.14.0', '1.14.0'),
      lt: window.UPD._cmp('1.13.0', '1.14.0'),
      /* 带 v 前缀与多段都要能比 */
      vPrefix: window.UPD._cmp('v1.14.0', '1.13.9'),
      multiDot: window.UPD._cmp('1.10.0', '1.9.9'),
    };
    out.badgeBefore = (document.getElementById('appVersion') || {}).textContent || '';
    out.badgeClassBefore = document.getElementById('appVersion').className;

    /* 真查一次 GitHub（主进程走 net.fetch，渲染进程 CSP 拦不到） */
    const r = await window.folio.checkUpdate(true);
    out.raw = r.ok ? (r.data ? { ok: r.data.ok, latest: r.data.latest, hasUpdate: r.data.hasUpdate, current: r.data.current } : { shape: 'no-data' }) : { err: r.error };
    out.data = r.data || null;
    return out;
  })()`);

  log('#2 版本比较：高优于低', r2.cmp.gt === 1 && r2.cmp.lt === -1, JSON.stringify(r2.cmp));
  log('#2 版本比较：相等为 0', r2.cmp.eq === 0);
  log('#2 版本比较：忽略 v 前缀', r2.cmp.vPrefix === 1);
  log('#2 版本比较：多维正确（1.10.0 > 1.9.9）', r2.cmp.multiDot === 1);
  log('#2 侧栏初始显示当前版本', /^v\d+\.\d+\.\d+/.test(r2.badgeBefore), r2.badgeBefore);

  /*
   * 网络请求在 CI / 无网环境下会失败，这不算功能 bug。
   * 所以这里分开断言：「接口调用成功」与「返回结构正确」。
   */
  if (r2.raw && r2.raw.err) {
    log('#2 GitHub 检测可用（跳过：当前无网络）', true, r2.raw.err);
  } else if (r2.raw && r2.raw.shape === 'no-data') {
    log('#2 检测返回 { ok, data } 两层结构', false, JSON.stringify(r2.raw));
  } else {
    log('#2 检测返回成功', r2.raw.ok === true, JSON.stringify(r2.raw));
    log('#2 返回带 latest / current / hasUpdate',
      !!r2.raw.latest && !!r2.raw.current && typeof r2.raw.hasUpdate === 'boolean',
      JSON.stringify(r2.raw));
    if (r2.data) {
      log('#2 latest 是合法版本号', /^\d+\.\d+\.\d+/.test(r2.data.latest || ''),
        `latest=${r2.data.latest}`);
      log('#2 提供 releases 页面地址', /github\.com/.test(r2.data.pageUrl || ''),
        r2.data.pageUrl);
      log('#2 按平台挑出了下载项', /\.(dmg|exe)$/i.test(r2.data.downloadUrl || ''),
        r2.data.downloadUrl);
    }
  }

  /* 2b：徽标在有新版时变成可点高亮态 */
  const r2b = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const btn = document.getElementById('appVersion');
    const out = {};
    /* 造一个「有新版」的结果，走真实的 syncBadge 渲染路径 */
    window.UPD.state().last = {
      ok: true, current: '1.13.0', latest: '9.9.9', hasUpdate: true,
      downloadUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
      pageUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
    };
    window.UPD._syncBadge();
    await w(80);
    out.text = btn.textContent;
    out.hasUpdateClass = btn.classList.contains('has-update');
    out.cursor = getComputedStyle(btn).cursor;
    out.tag = btn.tagName;
    out.title = btn.title;
    /* 强调色底：背景不能是默认的 bg-sunken */
    out.bg = getComputedStyle(btn).backgroundColor;

    /* 再切回「已是最新」 */
    window.UPD.state().last = { ok: true, current: '1.13.0', latest: '1.13.0', hasUpdate: false };
    window.UPD._syncBadge();
    await w(60);
    out.afterText = btn.textContent;
    out.afterHasClass = btn.classList.contains('has-update');
    return out;
  })()`);

  log('#2 有新版时徽标显示「当前 → 最新」',
    /1\.13\.0/.test(r2b.text) && /9\.9\.9/.test(r2b.text), r2b.text);
  log('#2 有新版时徽标加高亮类且可点',
    r2b.hasUpdateClass === true && r2b.cursor === 'pointer',
    `class=${r2b.hasUpdateClass} cursor=${r2b.cursor}`);
  log('#2 徽标是 button（可键盘访问）', r2b.tag === 'BUTTON', r2b.tag);
  log('#2 徽标有 tooltip 提示', !!r2b.title, r2b.title);
  log('#2 已是最新时徽标回落为纯版本号',
    r2b.afterHasClass === false && !/9\.9\.9/.test(r2b.afterText),
    r2b.afterText);

  /* 2c：关于页状态行 */
  const r2c = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('settings');
    await w(150);
    const nav = document.querySelector('#setNav .sn-item[data-set="about"]');
    nav && nav.click();
    await w(400);
    /*
     * 2b 结尾把状态切回了「已是最新」，这里要验的是「有新版」下的表现，
     * 所以先造一份 hasUpdate 结果，再走真实的 syncRow 渲染。
     */
    window.UPD.state().last = {
      ok: true, current: '1.13.0', latest: '1.14.0', hasUpdate: true,
      downloadUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
      pageUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
    };
    window.UPD._syncRow();
    await w(120);
    const out = {};
    out.hasRow = !!document.getElementById('updRow');
    out.hasCheck = !!document.getElementById('updCheck');
    out.hasGo = !!document.getElementById('updGo');
    out.stateText = (document.getElementById('updState') || {}).textContent || '';
    out.goVisible = !document.getElementById('updGo').classList.contains('hide');
    out.goUrl = document.getElementById('updGo').dataset.url || '';
    out.hasAutoSwitch = !!document.getElementById('updAuto');
    out.autoOn = document.getElementById('updAuto').classList.contains('on');
    return out;
  })()`);

  log('#2 关于页有更新区块与两个按钮',
    r2c.hasRow && r2c.hasCheck && r2c.hasGo,
    JSON.stringify({ row: r2c.hasRow, check: r2c.hasCheck, go: r2c.hasGo }));
  log('#2 有新版时「前往下载」可见', r2c.goVisible === true, `url=${r2c.goUrl}`);
  log('#2 状态行文案非空', !!r2c.stateText && r2c.stateText !== 'set.update.idle', r2c.stateText);
  log('#2 自动检查开关存在且默认开', r2c.hasAutoSwitch && r2c.autoOn === true);

  /* 2d：开关能关掉并落盘 */
  const r2d = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const sw = document.getElementById('updAuto');
    sw.click();
    await w(200);
    const off = window.S.state.settings.autoCheckUpdate;
    const offCls = sw.classList.contains('on');
    sw.click();
    await w(200);
    return { off, offCls, back: window.S.state.settings.autoCheckUpdate, backCls: sw.classList.contains('on') };
  })()`);
  log('#2 自动检查可关闭并写回设置',
    r2d.off === false && r2d.offCls === false, `off=${r2d.off}`);
  log('#2 可再次打开', r2d.back === true && r2d.backCls === true, `back=${r2d.back}`);

  /* 2e：update:open 只允许 GitHub 域名 */
  const r2e = await js(`(async () => {
    const bad = await window.folio.openUpdate('https://evil.example.com/x.dmg');
    const bad2 = await window.folio.openUpdate('javascript:alert(1)');
    return { bad: bad.data || bad, bad2: bad2.data || bad2 };
  })()`);
  log('#2 外部链接只放行 GitHub 域名',
    r2e.bad && r2e.bad.ok === false && r2e.bad2 && r2e.bad2.ok === false,
    JSON.stringify(r2e));

  /* ============ #3 收尾：真实书库未被触碰 ============ */
  const after = fs.existsSync(realIdx) ? fs.statSync(realIdx).mtimeMs : 0;
  log('#3 本次运行没有改动真实书库 index.json', before === after,
    `before=${before} after=${after}`);

  /* ============ 打包产物不含测试数据 ============ */
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const files = pkg.build.files;
  log('#3 构建白名单不含 .devtools',
    !files.some((f) => f.includes('.devtools')),
    JSON.stringify(files));
  log('#3 构建白名单不含 fixtures / test',
    !files.some((f) => /fixture|test|spec/i.test(f)),
    JSON.stringify(files));
}
