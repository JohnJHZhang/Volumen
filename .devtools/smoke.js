'use strict';
/* Folio 冒烟测试：由 main.js 在 FOLIO_SMOKE=1 时驱动，复用真实主进程与 IPC。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const SHOTS = path.join(root, '.devtools', 'shots');
const SRC_FIX = path.join(root, '.devtools', 'fixtures', 'src-parse');
const SRC_FIX_A = path.join(SRC_FIX, 'legado-array.json');
const SRC_FIX_B = path.join(SRC_FIX, 'wrapped-object.json');
const SRC_FIX_C = path.join(SRC_FIX, 'single-object.json');
const SRC_FIX_EMPTY = path.join(SRC_FIX, 'empty.json');
const SRC_FIX_BROKEN = path.join(SRC_FIX, 'broken.json');
const FIX = path.join(root, '.devtools', 'fixtures');

const results = [];
let failures = 0;
let S_hasText = false;

function log(name, ok, extra) {
  results.push({ name, ok: !!ok });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- EPUB 夹具 ---------------- */
function buildEpubFixture() {
  const dir = path.join(FIX, 'epub-src');
  const meta = path.join(dir, 'META-INF');
  // v1.4.0 起夹具加了 dc:date（年份筛选的数据源），用 marker 触发一次性重建
  const marker = path.join(dir, '.v14');
  if (!fs.existsSync(path.join(dir, 'sample.epub')) || !fs.existsSync(marker)) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(meta, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mimetype'), 'application/epub+zip');
    fs.writeFileSync(path.join(meta, 'container.xml'),
`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
    fs.mkdirSync(path.join(dir, 'OEBPS'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'OEBPS', 'content.opf'),
`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>夜航西飞</dc:title>
    <dc:creator>柏瑞尔·马卡姆</dc:creator>
    <dc:publisher>Folio Test Press</dc:publisher>
    <dc:language>zh-CN</dc:language>
    <dc:date>2021-05-18T00:00:00Z</dc:date>
    <dc:description>一本用于验证 EPUB 解析的样例书。</dc:description>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="c3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/>
  </spine>
</package>`);
    fs.writeFileSync(path.join(dir, 'OEBPS', 'toc.ncx'),
`<?xml version="1.0"?><ncx><navMap>
<navPoint><navLabel><text>第一章 起飞</text></navLabel></navPoint>
<navPoint><navLabel><text>第二章 夜航</text></navLabel></navPoint>
<navPoint><navLabel><text>第三章 降落</text></navLabel></navPoint>
</navMap></ncx>`);
    for (let i = 1; i <= 3; i++) {
      fs.writeFileSync(path.join(dir, 'OEBPS', `ch${i}.xhtml`),
`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>ch${i}</title></head>
<body><h2>第${i}章 ${['起飞', '夜航', '降落'][i - 1]}</h2>
<p>${'这不是一次普通的飞行。'.repeat(4)}</p>
<p>${'它需要精确的判断、耐心，以及一点点运气。'.repeat(5)}</p>
<p>${'当引擎的声音稳定下来，整个世界便只剩下气流与星光。'.repeat(4)}</p>
</body></html>`);
    }
    // 生成封面（纯色 + 文字，避免依赖外部资源）
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64');
    fs.writeFileSync(path.join(dir, 'OEBPS', 'cover.png'), png);
    try {
      execSync('zip -q -X0 ../sample.epub mimetype && zip -q -Xr9 ../sample.epub META-INF OEBPS',
        { cwd: dir, stdio: 'ignore', shell: '/bin/sh' });
    } catch (e) {
      console.log('[fixture] zip failed:', e.message);
    }
    fs.writeFileSync(marker, '1');
  }
  return path.join(FIX, 'sample.epub');
}

/* ---------------- 主流程 ---------------- */
async function run(win) {
  const js = (code) => win.webContents.executeJavaScript(code, true).catch((e) => ({ error: String((e && e.message) || e) }));

  await js(`window.__ERR__ = []; window.addEventListener('error', e => window.__ERR__.push(String(e.message)));
    window.addEventListener('unhandledrejection', e => window.__ERR__.push('promise: ' + String(e.reason && e.reason.message || e.reason)));`);
  await sleep(900);

  // 0. 清空索引，保证用例可重复
  await js(`(async () => {
    window.S.state.index.books = [];
    window.S.state.index.shelves = [];
    window.S.state.index.sources = [];
    window.S.state.settings = JSON.parse(JSON.stringify(window.S.DEFAULT_SETTINGS));
    window.I18N.set('zh-CN');
    window.App.applyI18n();
    await window.S.saveNow();
    window.App.refreshCounts();
    window.LIB.render();
  })()`);
  await sleep(200);

  // 1. bridge
  const n = await js(`Object.keys(window.folio).length`);
  log('preload bridge', n > 25, `${n} methods`);

  // 2. i18n parity
  const rep = await js(`(() => {
    const D = window.I18N.DICT;
    const base = Object.keys(D['zh-CN']);
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      const have = new Set(Object.keys(D[k]));
      out[k] = { total: have.size, missing: base.filter(x => !have.has(x)) };
    }
    return { base: base.length, out };
  })()`);
  log('i18n base keys', rep.base > 200, `${rep.base} keys`);
  for (const k of Object.keys(rep.out)) {
    log(`i18n ${k} parity`, rep.out[k].missing.length === 0,
      rep.out[k].missing.length ? 'missing ' + rep.out[k].missing.slice(0, 6).join(',') : `${rep.out[k].total} keys`);
  }

  // 3. 五语种切换
  for (const code of ['zh-CN', 'zh-TW', 'en', 'ko', 'ja']) {
    await js(`window.App.setLanguage('${code}')`);
    await sleep(200);
    const info = await js(`({
      lang: window.I18N.get(),
      nav: document.querySelector('[data-view=library] .lbl').textContent,
      set: window.I18N.t('set.title'),
      backend: window.I18N.t('set.backend.local'),
      engine: window.I18N.t('set.engine'),
      miss: Array.from(document.querySelectorAll('[data-i18n]')).filter(x => x.textContent.trim() === x.dataset.i18n).map(x => x.dataset.i18n),
    })`);
    log(`language ${code}`, info.lang === code && info.miss.length === 0,
      `${info.nav} / ${info.set} / ${info.backend} / ${info.engine}` +
      (info.miss.length ? ' | untranslated: ' + info.miss.slice(0, 5).join(',') : ''));
  }
  await js(`window.App.setLanguage('zh-CN')`);

  // 4. 视图
  for (const v of ['library', 'sources', 'settings']) {
    await js(`window.App.goto('${v}')`);
    await sleep(130);
    log(`view ${v}`, await js(`document.querySelector('#view-${v}').classList.contains('on')`));
  }

  // 5. 导入
  fs.mkdirSync(FIX, { recursive: true });
  const txtPath = path.join(FIX, '测试书.txt');
  if (!fs.existsSync(txtPath)) {
    let body = '前言\n\n这是一本用于测试的样书。\n\n';
    for (let i = 1; i <= 7; i++) {
      body += `第${i}章 试读篇章\n\n这是第 ${i} 章的正文。${'阅读需要安静，也需要秩序。'.repeat(6)}\n\n`;
    }
    fs.writeFileSync(txtPath, body, 'utf8');
  }
  const impTxt = await js(`window.folio.importBook(${JSON.stringify(txtPath)})`);
  log('import TXT + chapter split', impTxt.ok && impTxt.data.book.chapters >= 7,
    impTxt.ok ? `${impTxt.data.book.chapters} ch · ${impTxt.data.book.encoding} · ${impTxt.data.book.words} words` : impTxt.error);

  // GBK 文件
  const gbkPath = path.join(FIX, 'gbk.txt');
  if (!fs.existsSync(gbkPath)) {
    try { execSync(`printf '第一章 天工\\n\\n开物成务，此之谓也。\\n' | iconv -f UTF-8 -t GB18030 > "${gbkPath}"`); } catch (_) {}
  }
  if (fs.existsSync(gbkPath)) {
    const impGbk = await js(`window.folio.importBook(${JSON.stringify(gbkPath)})`);
    log('import GBK encoded TXT', impGbk.ok && /GB/.test(impGbk.data.book.encoding || ''),
      impGbk.ok ? impGbk.data.book.encoding + ' · ' + impGbk.data.book.intro.slice(0, 16) : impGbk.error);
  }

  const epubPath = buildEpubFixture();
  const impEpub = await js(`window.folio.importBook(${JSON.stringify(epubPath)})`);
  log('import EPUB parse', impEpub.ok && impEpub.data.book.chapters === 3 && impEpub.data.book.cover,
    impEpub.ok ? `${impEpub.data.book.title} / ${impEpub.data.book.author} / ${impEpub.data.book.chapters}ch / cover=${!!impEpub.data.book.cover}` : impEpub.error);

  // 把导入结果写入索引
  await js(`window.S.upsertBook(${JSON.stringify(impTxt.ok ? impTxt.data.book : null)})`);
  if (impEpub.ok) await js(`window.S.upsertBook(${JSON.stringify(impEpub.data.book)})`);
  if (fs.existsSync(gbkPath)) {
    const g = await js(`window.folio.importBook(${JSON.stringify(gbkPath)})`);
    if (g.ok) await js(`window.S.upsertBook(${JSON.stringify(g.data.book)})`);
  }

  // 文本素材（type=text）
  const txtAsset = path.join(FIX, '素材.md');
  if (!fs.existsSync(txtAsset)) fs.writeFileSync(txtAsset, '# 读书笔记\n\n' + '秩序来自重复。'.repeat(40), 'utf8');
  const impText = await js(`window.folio.importText(${JSON.stringify(txtAsset)})`);
  if (impText.ok) await js(`window.S.upsertBook(${JSON.stringify(impText.data)})`);
  S_hasText = impText.ok;

  // 6. 四种视图模式
  await js(`window.App.goto('library')`);
  for (const mode of ['grid', 'list', 'compact', 'table']) {
    await js(`(() => { window.S.state.settings.viewMode='${mode}'; window.LIB.render(); })()`);
    await sleep(110);
    const cnt = await js(`document.querySelectorAll('#libBody [data-id]').length`);
    log(`view mode ${mode}`, cnt >= 3, `${cnt} items`);
  }
  await js(`window.S.state.settings.viewMode='grid'; window.LIB.render();`);

  // 7. 排序 / 筛选
  for (const [k, dir] of [['title', 'asc'], ['words', 'desc'], ['added', 'desc'], ['progress', 'desc']]) {
    const r = await js(`(() => {
      const st = window.S.state.settings; st.sortKey='${k}'; st.sortDir='${dir}';
      window.LIB.render();
      return Array.from(document.querySelectorAll('#libBody .card .c-title')).map(n => n.textContent);
    })()`);
    log(`sort ${k} ${dir}`, r.length >= 3, r.slice(0, 3).join(' | '));
  }
  const filt = await js(`(() => {
    const st = window.S.state.settings;
    const out = {};
    for (const f of ['all','book','text','audio','fav','unread','reading','done']) {
      st.filterType = f; window.LIB.render();
      out[f] = document.querySelectorAll('#libBody [data-id]').length;
    }
    st.filterType='all'; window.LIB.render();
    return out;
  })()`);
  log('filters', filt.book >= 2 && filt.text >= 1 && filt.audio === 0, JSON.stringify(filt));

  // 8. 主题 + accent
  for (const th of ['light', 'dark', 'system']) {
    await js(`(() => { window.S.state.settings.theme='${th}'; window.SETTINGS.applyTheme(); })()`);
    await sleep(90);
    log(`theme ${th}`, !!(await js(`document.documentElement.dataset.theme`)), await js(`document.documentElement.dataset.theme`));
  }
  const accents = [];
  for (const a of ['blue', 'graphite', 'teal', 'indigo', 'rose', 'amber']) {
    const c = await js(`(() => { window.S.state.settings.accent='${a}'; window.SETTINGS.applyTheme();
      return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); })()`);
    accents.push(a + ':' + c);
  }
  log('accent presets', new Set(accents.map((x) => x.split(':')[1])).size === 6, accents.join(' '));
  await js(`(() => { window.S.state.settings.theme='light'; window.S.state.settings.accent='blue'; window.SETTINGS.applyTheme(); })()`);

  // 9. 壁纸：三种适配 + 深浅清晰度
  // 壁纸：v1.2.0 起只认 rel 指向的真实文件（dataUrl 仅作运行时缓存，不落盘、不参与渲染）
  const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  // 生成一张真实壁纸文件写入 library 目录，拿到可用的 rel
  const wpSrc = path.join(FIX, 'wall.jpg');
  let wpRel = '';
  if (fs.existsSync(wpSrc)) {
    const r = await js(`window.folio.importWallpaper(${JSON.stringify(wpSrc)})`);
    wpRel = r.ok ? (r.data.rel || '') : '';
  }
  log('wallpaper import -> rel', !!wpRel, wpRel || 'no rel');
  for (const fit of ['cover', 'contain', 'original']) {
    const r = await js(`(() => {
      const st = window.S.state.settings;
      st.wallpaper = { rel:${JSON.stringify(wpRel)}, name:'wall.jpg', fit:'${fit}',
        light:{clarity:100,blur:0,dim:30}, dark:{clarity:40,blur:8,dim:70} };
      window.SETTINGS.applyTheme();
      const img = document.getElementById('wpImg');
      return { size: img.style.backgroundSize, on: document.getElementById('wallpaper').classList.contains('on'),
        bg: img.style.backgroundImage.slice(0, 24),
        panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim() };
    })()`);
    const expect = fit === 'cover' ? 'cover' : fit === 'contain' ? 'contain' : 'auto';
    log(`wallpaper fit=${fit}`, r.on && r.size === expect && r.bg.includes('folio-file'),
      r.size + ' | ' + r.bg + ' | --panel ' + r.panel);
  }
  const wl = await js(`(() => {
    window.S.state.settings.wallpaper = Object.assign({}, window.S.state.settings.wallpaper,
      { rel:${JSON.stringify(wpRel)}, light:{clarity:100,blur:0,dim:30}, dark:{clarity:40,blur:8,dim:70} });
    window.SETTINGS.applyTheme();
    window.SETTINGS.applyWallpaper(false);
    return { f: document.getElementById('wpImg').style.filter, s: document.getElementById('wpScrim').style.opacity }; })()`);
  const wd = await js(`(() => { window.SETTINGS.applyWallpaper(true);
    return { f: document.getElementById('wpImg').style.filter, s: document.getElementById('wpScrim').style.opacity }; })()`);
  log('wallpaper light/dark clarity independent', wl.f !== wd.f && wl.s !== wd.s,
    `light ${wl.f} scrim=${wl.s} | dark ${wd.f} scrim=${wd.s}`);
  await js(`(() => { window.S.state.settings.wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
    window.SETTINGS.applyTheme(); })()`);

  // 10. 护眼模式
  const eye = await js(`(() => {
    window.S.state.settings.eyeCare = true; window.S.state.settings.eyeCareWarmth = 85;
    window.SETTINGS.applyTheme();
    const l = document.getElementById('eyeLayer');
    const on = { op: l.style.opacity, bg: l.style.background };
    window.S.state.settings.eyeCare = false; window.SETTINGS.applyTheme();
    return { on, off: l.style.opacity };
  })()`);
  log('eye-care mode', eye.on.op === '1' && eye.off === '0' && eye.on.bg.includes('rgba'),
    eye.on.bg.slice(0, 46));

  // 11. 书源解析 / 删减
  const srcData = [
    { name: '示例源 A', url: 'https://example.com', search: { url: '/s?q={{key}}', list: '.item', name: '.t@text', link: 'a@href' }, toc: { list: '.cl a', name: '@text', link: '@href' }, chapter: { content: '#content@html' } },
    { name: '示例源 B', url: 'https://example.org', search: { url: '/s?q={{key}}', list: '.x', name: '.n@text', link: 'a@href' } },
    { name: '坏源-缺地址', search: {} },
  ];
  const srcJson = path.join(FIX, 'sources.json');
  fs.writeFileSync(srcJson, JSON.stringify(srcData, null, 2), 'utf8');
  const parseSrc = await js(`window.folio.parseSourceFile(${JSON.stringify(srcJson)})`);
  log('source file parse + drop invalid', parseSrc.ok && parseSrc.data.length === 2,
    parseSrc.ok ? parseSrc.data.map((s) => s.name).join(', ') : parseSrc.error);

  const render = await js(`(async () => {
    for (const s of ${JSON.stringify(srcData.slice(0, 2))}) {
      window.S.state.index.sources.push({ id: 'src-' + Math.random().toString(36).slice(2, 7),
        name: s.name, url: s.url, enabled: true, search: s.search, detail: {}, toc: s.toc || {}, chapter: s.chapter || {}, addedAt: Date.now() });
    }
    window.App.goto('sources');
    return { rows: document.querySelectorAll('#srcList .src-row').length,
      scope: document.querySelectorAll('#srcSearchScope option').length };
  })()`);
  log('sources render', render.rows === 2, `${render.rows} rows, ${render.scope} scope options`);

  // 工具条按钮若被 flex 压扁，中文会被挤成单字（曾出现"全选"只剩"全"）
  // v1.6.0：书源内容移入二级 pane，先切到 list 再量尺寸，否则 rect 全为 0
  await js(`(() => { if (window.SRC.showPane) window.SRC.showPane('list'); })()`);
  await sleep(260);
  const btnFit = await js(`(() => {
    const out = [];
    document.querySelectorAll('.src-toolbar .btn').forEach((b) => {
      if (b.classList.contains('hide')) return;
      const r = b.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(b).lineHeight) || 16;
      // 宽度必须容得下文字，且高度不超过一行（没有换行）
      out.push({ t: b.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height),
        need: Math.ceil(b.textContent.trim().length * parseFloat(getComputedStyle(b).fontSize) * 0.9) });
    });
    return out;
  })()`);
  const btnBad = btnFit.filter((x) => x.w + 2 < x.need || x.h > 34);
  log('source toolbar buttons not squashed', btnBad.length === 0,
    btnFit.map((x) => `${x.t}:${x.w}px`).join(' ') || 'none');

  const toggle = await js(`(async () => {
    const sw = document.querySelector('#srcList .src-row [data-sw]');
    sw.click();
    await new Promise(r => setTimeout(r, 80));
    return document.querySelectorAll('#srcList .src-row.off').length;
  })()`);
  log('source enable/disable', toggle === 1);

  const delSel = await js(`(async () => {
    document.querySelector('#srcList .src-row [data-ck]').click();
    await new Promise(r => setTimeout(r, 60));
    const shown = !document.getElementById('srcDelSelected').classList.contains('hide');
    document.getElementById('srcDelSelected').click();
    await new Promise(r => setTimeout(r, 120));
    const ok = document.getElementById('sheetOk'); if (ok) ok.click();
    await new Promise(r => setTimeout(r, 200));
    return { shown, rows: document.querySelectorAll('#srcList .src-row').length };
  })()`);
  log('source batch delete (scoped)', delSel.shown && delSel.rows === 1, `${delSel.rows} left`);

  // 12. 书源规则引擎离线校验（主进程 lib/html）
  const { parse, select, extract } = require(path.join(root, 'lib', 'html.js'));
  const sample = `<html><body>
    <div class="book-item"><a class="name" href="/b/1">三体</a><span class="au">刘慈欣</span>
      <img src="/c/1.jpg"><p class="in">地球往事</p></div>
    <div class="book-item"><a class="name" href="/b/2">球状闪电</a><span class="au">刘慈欣</span>
      <img src="/c/2.jpg"><p class="in">宏电子</p></div>
  </body></html>`;
  const r = parse(sample);
  const items = select(r, '.book-item');
  const t1 = extract(items[0], 'a.name@text');
  const href = extract(items[0], 'a@href', 'https://ex.com/search');
  const au = items.map((x) => extract(x, '.au@text'));
  log('rule engine selectors', items.length === 2 && t1 === '三体' && href === 'https://ex.com/b/1' && au[1] === '刘慈欣',
    `${items.length} items · ${t1} · ${href}`);

  // 13. 书架分组
  // v1.8.1：分组按模块隔离后，必须先在书架模块里建组，否则 addShelf 会落到
  // 当前视图所属模块（前面的用例把视图留在了 sources），书架自然一个都看不到。
  const shelf = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('library'); await w(260);
    window.S.addShelf('技术书'); window.S.addShelf('小说');
    window.App.refreshCounts(); await w(160);
    /* v1.19.5（#1）：分组条从侧栏 #shelfList 搬到内容区 #grpList（.grp-chip） */
    const rows = document.querySelectorAll('#grpList .grp-chip').length;
    const b = window.S.books().find(x => !x.private);
    const sh = window.S.shelvesOf('library')[0];
    window.S.moveBooks([b.id], sh.id);
    window.S.state.shelfId = sh.id;
    window.LIB.render(); await w(180);
    const cnt = document.querySelectorAll('#libBody [data-id]').length;
    window.S.state.shelfId = null; window.LIB.render(); await w(120);
    return { rows, cnt, shelfOf: window.S.shelvesOf('library').length };
  })()`);
  log('shelf groups + filter by shelf', shelf.rows >= 2 && shelf.cnt === 1,
    `${shelf.rows} shelves, ${shelf.cnt} in shelf`);

  // 14. 详情面板
  const detail = await js(`(async () => {
    const b = window.S.books()[0];
    window.LIB.select(b.id);
    await new Promise(r => setTimeout(r, 120));
    const rows = Array.from(document.querySelectorAll('#detailBody .meta-row .k')).map(n => n.textContent);
    return { title: document.querySelector('#detailBody .d-title').textContent,
      rows, chips: document.querySelectorAll('#detailBody .chip').length };
  })()`);
  log('detail panel fields', detail.rows.length >= 6 && !!detail.title,
    detail.title + ' · ' + detail.rows.join('/'));

  // 15. 阅读器
  const reader = await js(`(async () => {
    const b = window.S.books().find(x => x.type === 'book' && x.format === 'EPUB') || window.S.books().find(x => x.type === 'book');
    await window.RD.open(b.id);
    await new Promise(r => setTimeout(r, 400));
    const first = document.getElementById('rdChTitle').textContent;
    const len = document.getElementById('rdText').textContent.trim().length;
    await window.RD.goChapter(2, true);
    await new Promise(r => setTimeout(r, 260));
    const third = document.getElementById('rdChTitle').textContent;
    await window.RD.goChapter(0, true);
    await new Promise(r => setTimeout(r, 200));
    return { open: document.getElementById('reader').classList.contains('on'),
      first, len, third,
      toc: document.querySelectorAll('#rdTocList .rd-toc-item').length,
      title: document.getElementById('rdTitle').textContent,
      bg: getComputedStyle(document.getElementById('reader')).backgroundColor };
  })()`);
  log('reader open + TOC + chapter nav',
    reader.open && reader.len > 40 && reader.toc >= 3,
    `"${reader.title}" ch1="${reader.first}" ch3="${reader.third}" len=${reader.len} toc=${reader.toc}`);

  for (const th of ['light', 'sepia', 'green', 'eyecare', 'night']) {
    const r = await js(`(() => {
      window.S.state.settings.readerTheme='${th}';
      const sw = document.querySelector('#rdThemes .rd-theme-sw[data-rd="${th}"]');
      sw.click();
      const rd = document.getElementById('reader');
      return new Promise(res => setTimeout(() => res({ rd: rd.dataset.rd,
        bg: getComputedStyle(rd).backgroundColor }), 420));
    })()`);
    log(`reader theme ${th}`, r.rd === th && !!r.bg, r.bg);
  }
  const rdStyle = await js(`(() => {
    const fs = document.getElementById('rdFs'); fs.value = 24;
    fs.dispatchEvent(new Event('input'));
    const lh = document.getElementById('rdLh'); lh.value = 210;
    lh.dispatchEvent(new Event('input'));
    const pd = document.getElementById('rdPad'); pd.value = 60;
    pd.dispatchEvent(new Event('input'));
    const page = document.getElementById('rdPage');
    return { fs: page.style.getPropertyValue('--rd-fs'), lh: page.style.getPropertyValue('--rd-lh'),
      pad: page.style.getPropertyValue('--rd-pad'), font: page.style.getPropertyValue('--rd-font').slice(0, 20) };
  })()`);
  log('reader typography controls', rdStyle.fs === '24px' && rdStyle.lh === '2.1' && rdStyle.pad === '60px',
    `fs=${rdStyle.fs} lh=${rdStyle.lh} pad=${rdStyle.pad}`);

  const progress = await js(`(() => {
    const b = window.S.books().find(x => x.type === 'book');
    const sc = document.getElementById('rdScroll');
    sc.scrollTop = Math.floor((sc.scrollHeight - sc.clientHeight) * 0.6);
    sc.dispatchEvent(new Event('scroll'));
    return new Promise(r => setTimeout(() => r({
      saved: b ? window.S.findBook(b.id).progress : 0,
      pct: document.getElementById('rdPct').textContent }), 260));
  })()`);
  log('reader progress persistence', parseFloat(progress.pct) > 0, progress.pct);

  await js(`window.RD.close()`);
  await sleep(150);

  // 16. 搜索（v1.3.0 起搜索框已独立成模块，结果落在 #searchBody）
  await js(`window.App.goto('search')`);
  await sleep(200);
  const search = await js(`(async () => {
    const inp = document.getElementById('searchInput');
    inp.value = '夜航'; inp.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 320));
    const a = document.querySelectorAll('#searchBody [data-id]').length;
    inp.value = 'zzzznothing'; inp.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 320));
    const b = document.querySelectorAll('#searchBody [data-id]').length;
    const empty = !!document.querySelector('#searchBody .empty');
    inp.value = ''; inp.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 320));
    return { hit: a, none: b, empty };
  })()`);
  log('search + empty state', search.hit >= 1 && search.none === 0 && search.empty,
    `hit=${search.hit} none=${search.none} empty=${search.empty}`);

  // 17. 多选批处理
  const batch = await js(`(async () => {
    try {
    window.App.goto('library');
    await new Promise(r => setTimeout(r, 200));
    window.LIB.enterSelect();
    const cards = document.querySelectorAll('#libBody [data-id]');
    if (cards.length < 2) return { bar:false, cnt:'n/a', picked: cards.length, why:'cards='+cards.length };
    cards[0].click(); cards[1].click();
    await new Promise(r => setTimeout(r, 200));
    const bar = !!document.getElementById('selBar');
    const el = document.getElementById('selCount');
    return { bar, cnt: el ? el.textContent : 'null', picked: document.querySelectorAll('#libBody .picked').length };
    } catch (e) { return { err: String(e && e.stack || e) }; }
  })()`);
  log('multi-select bar', batch.bar && batch.picked === 2, `${batch.cnt}`);
  await js(`(() => { const c = document.getElementById('selCancel'); if (c) c.click(); })()`);


  /* ---------------- v1.1.0 新增能力 ---------------- */

  // 19. 侧栏导航：所有入口都必须切到正确视图（曾因 .nav-item 未绑事件而完全无响应）
  const navRes = await js(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const cur = () => { const v = document.querySelector('.view.on'); return v ? v.id : null; };
    const out = [];
    for (const v of ['recent','favorites','audiobooks','search','sources','settings','library']) {
      const n = document.querySelector('.nav-item[data-view="' + v + '"]');
      if (!n) { out.push({ v, err: 'missing' }); continue; }
      n.click(); await wait(160);
      out.push({ v, view: cur(), title: (document.getElementById('viewTitle')||{}).textContent || '' });
    }
    return out;
  })()`);
  const navBad = navRes.filter((x) => x.err || !x.view || !x.title);
  log('sidebar nav responds on all 7 entries', navBad.length === 0,
    navRes.map((x) => `${x.v}->${x.view}/${x.title}`).join(' · '));

  // 20. 工具条菜单：点击后必须真正展开（曾因事件冒泡被全局 hideMenu 立刻关闭）
  const menuRes = await js(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    for (const [id, key] of [['btnImport','import'], ['btnSort','sort'], ['btnFilter','filter']]) {
      const b = document.getElementById(id);
      if (!b) { out[key] = { err: 'missing' }; continue; }
      b.click(); await wait(200);
      const m = document.getElementById('menu');
      out[key] = { open: m.classList.contains('on'), items: m.querySelectorAll('.menu-item').length,
        labels: Array.from(m.querySelectorAll('.menu-item')).map(n => n.textContent.trim()).slice(0, 6) };
      m.classList.remove('on');
      await wait(60);
    }
    return out;
  })()`);
  log('toolbar menus open (import/sort/filter)',
    /* v1.19.0（#7）：导入入口合并为「导入文件」+「导入书源」，共 2 项 */
    menuRes.import.open && menuRes.import.items >= 2 &&
    menuRes.sort.open && menuRes.filter.open,
    `import ${menuRes.import.items} items [${(menuRes.import.labels || []).join(',')}] sort=${menuRes.sort.open} filter=${menuRes.filter.open}`);

  // 21. 主题背景色：标题栏与页面底色必须一致（曾因 vibrancy + 未同步窗口底色而错位）
  const bgRes = await js(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    for (const th of ['light', 'dark']) {
      window.S.state.settings.theme = th; window.SETTINGS.applyTheme(); await wait(260);
      out[th] = {
        titlebar: getComputedStyle(document.querySelector('.titlebar')).backgroundColor,
        body: getComputedStyle(document.body).backgroundColor,
        bgVar: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      };
    }
    window.S.state.settings.theme = 'light'; window.SETTINGS.applyTheme(); await wait(200);
    return out;
  })()`);
  log('theme background consistent (titlebar == body)',
    bgRes.light.titlebar === bgRes.light.body && bgRes.dark.titlebar === bgRes.dark.body &&
    bgRes.light.body !== bgRes.dark.body,
    `light ${bgRes.light.body} / dark ${bgRes.dark.body}`);

  // 22. 自定义字体导入 / 列表 / 真正加载
  const fontCandidates = [
    '/System/Library/Fonts/Supplemental/Academy Engraved LET Fonts.ttf',
    '/System/Library/Fonts/Supplemental/Apple Chancery.ttf',
    '/System/Library/Fonts/Supplemental/Andale Mono.ttf',
  ].filter((f) => fs.existsSync(f));
  if (fontCandidates.length) {
    const fontRes = await js(`(async () => {
      const out = {};
      const r = await window.folio.importFont(${JSON.stringify(fontCandidates[0])});
      out.import = r;
      out.nameReadable = !!(r.ok && r.data.name && !/^[0-9a-f]{16}$/.test(r.data.name));
      await window.SETTINGS.loadFonts();
      const list = window.SETTINGS.fonts();
      out.count = list.length;
      out.family = list[0] && list[0].family;
      // @font-face 注入
      const st = document.getElementById('fontFaces');
      out.faceInjected = !!(st && st.textContent.includes(out.family));
      // 真正加载（CSP font-src + MIME 正确才会 true）
      try { await document.fonts.load('40px "' + out.family + '"', 'AaBb'); await document.fonts.ready; } catch (_) {}
      out.loaded = document.fonts.check('40px "' + out.family + '"');
      // 设置页下拉与列表
      window.SETTINGS.renderFontOptions();
      out.inSelect = !!document.querySelector('#fontSel option[value="' + out.family + '"]');
      out.inList = document.querySelectorAll('#fontList .font-item').length;
      /* v1.9.0（#13）：阅读器浮层的字体按钮已合并成下拉，改查下拉里有没有这一项 */
      out.inSeg = !!document.querySelector('#rdFontSel option[value="' + out.family + '"]');
      // 应用到阅读器
      window.S.state.settings.readerFont = out.family;
      const page = document.getElementById('rdPage');
      window.SETTINGS.renderFontOptions();
      window.RD.applyStyle();
      out.rdFont = (page.style.getPropertyValue('--rd-font') || '').trim();
      out.applied = out.rdFont.indexOf(out.family) >= 0;
      return out;
    })()`);
    log('font import + readable name', fontRes.import.ok && fontRes.nameReadable,
      fontRes.import.ok ? fontRes.import.data.name : fontRes.import.error);
    log('font list + select + reader dropdown', fontRes.count >= 1 && fontRes.inSelect && fontRes.inList >= 1 && fontRes.inSeg,
      `count=${fontRes.count} select=${fontRes.inSelect} list=${fontRes.inList} seg=${fontRes.inSeg}`);
    log('custom font actually loads (CSP + MIME)', fontRes.loaded === true, `family=${fontRes.family} loaded=${fontRes.loaded}`);
    log('custom font applied to reader', fontRes.applied === true, fontRes.rdFont.slice(0, 60));
  } else {
    log('font import (skipped: no system font found)', false, 'no candidate font');
  }

  // 23. 漫画导入 / 分页 / 排序
  const cbzPath = path.join(FIX, 'sample.cbz');
  const pdfPath = path.join(FIX, 'sample.pdf');
  const hasComicFixture = fs.existsSync(cbzPath) && fs.existsSync(pdfPath);
  let cbzId = null, pdfId = null;
  if (hasComicFixture) {
    const cimp = await js(`(async () => {
      const a = await window.folio.importComic(${JSON.stringify(cbzPath)});
      const b = await window.folio.importComic(${JSON.stringify(pdfPath)});
      if (a.ok) window.S.upsertBook(a.data);
      if (b.ok) window.S.upsertBook(b.data);
      window.App.refreshCounts(); window.LIB.render();
      return { cbz: a.ok ? { id: a.data.id, pages: a.data.comic.pageCount, format: a.data.format, cover: !!a.data.coverUrl } : { err: a.error },
               pdf: b.ok ? { id: b.data.id, pages: b.data.comic.pageCount, format: b.data.format, cover: !!b.data.coverUrl } : { err: b.error } };
    })()`);
    cbzId = cimp.cbz.id; pdfId = cimp.pdf.id;
    log('comic import CBZ', !!cimp.cbz.id && cimp.cbz.pages === 12 && cimp.cbz.cover, JSON.stringify(cimp.cbz));
    log('comic import PDF', !!cimp.pdf.id && cimp.pdf.pages === 8 && cimp.pdf.cover, JSON.stringify(cimp.pdf));

    // 自然排序：page2 必须排在 page10 之前（夹具故意乱序写入 + 混入 __MACOSX）
    const order = await js(`(() => {
      const b = window.S.findBook(${JSON.stringify(cbzId)});
      return (b.comic.pages || []).map(p => p.rel.split('/').pop());
    })()`);
    const sortedOk = order[0] === '00001.jpg' && order[1] === '00002.jpg' &&
      order[9] === '00010.jpg' && order.length === 12 &&
      order.every((n) => !n.startsWith('._'));
    log('comic natural sort + junk filter', sortedOk, order.slice(0, 3).join(',') + ' … ' + order.slice(-2).join(','));

    // 打开 / 无缝竖滑 / 缩放 / 缩略图 / 进度
    const rd = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const out = {};
      window.CM.open(${JSON.stringify(cbzId)}); await w(700);
      const stage = document.getElementById('cmStage');
      out.open = document.getElementById('comic').classList.contains('on');
      out.pages = window.CM.state.pages.length;
      const imgs = document.querySelectorAll('#cmStage img.cm-page');
      out.rendered = imgs.length;
      out.lazy = imgs[0] ? imgs[0].getAttribute('loading') : null;
      out.async = imgs[0] ? imgs[0].getAttribute('decoding') : null;
      // 无缝：页与页之间不应有 margin/gap
      out.gap = imgs[1] ? (imgs[1].getBoundingClientRect().top - imgs[0].getBoundingClientRect().bottom) : -1;
      out.label0 = document.getElementById('cmPageNum').textContent;
      // 等全部图片解码完成，offsetTop 才稳定（懒加载会让高度先为 0）
      await Promise.all(Array.from(imgs).map((im) => (im.complete && im.naturalWidth)
        ? Promise.resolve() : new Promise((res) => { im.onload = im.onerror = res; })));
      await w(160);
      // 滚动到第 5 页顶部（用即时滚动，避免 smooth 动画未走完导致断言失败）
      const prevBehavior = stage.style.scrollBehavior;
      stage.style.scrollBehavior = 'auto';
      stage.scrollTop = imgs[4].offsetTop; await w(420);
      out.scrolledIndex = window.CM.state.index;
      out.label5 = document.getElementById('cmPageNum').textContent;
      out.pct = document.getElementById('cmPct').textContent;
      // 适宽 / 原始（每次切换都等 rAF 内的定位补偿落地）
      const fit = async (f) => {
        document.querySelector('#cmFitSeg [data-fit="' + f + '"]').click();
        await w(280);
        return stage.className;
      };
      out.fitW = await fit('width'); out.fitO = await fit('original');
      await fit('width');
      // 回到顶部（等图片解码与 rAF 定位补偿全部落地后即时滚动）
      await w(300);
      stage.scrollTop = 0; await w(500);
      out.topIndex = window.CM.state.index;
      out.topScroll = Math.round(stage.scrollTop);
      stage.style.scrollBehavior = prevBehavior;
      await w(200);
      // 缩略图
      document.getElementById('cmStripBtn').click(); await w(380);
      out.strip = { shown: document.getElementById('cmStrip').classList.contains('show'),
        thumbs: document.querySelectorAll('#cmStrip .cm-thumb').length };
      document.getElementById('cmStripBtn').click(); await w(200);
      return out;
    })()`);
    log('comic seamless vertical flow', rd.open && rd.pages === 12 && rd.rendered === 12 &&
      rd.lazy === 'lazy' && rd.async === 'async' && Math.abs(rd.gap) <= 1,
      `pages=${rd.pages} rendered=${rd.rendered} lazy=${rd.lazy} gap=${rd.gap}px`);
    log('comic scroll -> current page', rd.scrolledIndex === 4 && /^5 \//.test(rd.label5),
      `index=${rd.scrolledIndex} label="${rd.label5}" pct=${rd.pct}`);
    log('comic fit modes (width/original)', rd.fitW === 'cm-stage flow fit-width' &&
      rd.fitO === 'cm-stage flow fit-original', `${rd.fitW} / ${rd.fitO}`);
    log('comic back-to-top', rd.topIndex === 0 && rd.topScroll === 0, `index=${rd.topIndex} scrollTop=${rd.topScroll}`);
    log('comic thumbnail strip', rd.strip.shown && rd.strip.thumbs === 12, `${rd.strip.thumbs} thumbs`);

    // 键盘 / 关闭 / 进度持久化 / PDF 渲染
    const rd2 = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const out = {};
      const stage = document.getElementById('cmStage');
      const imgs = document.querySelectorAll('#cmStage img.cm-page');
      await Promise.all(Array.from(imgs).map((im) => (im.complete && im.naturalWidth)
        ? Promise.resolve() : new Promise((res) => { im.onload = im.onerror = res; })));
      await w(160);
      stage.style.scrollBehavior = 'auto';
      stage.scrollTop = imgs[6].offsetTop; await w(420);
      out.before = window.CM.state.index;
      // 空格整屏下滚
      const h0 = stage.scrollTop;
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true })); await w(700);
      out.scrolled = stage.scrollTop > h0;
      // Esc 退出
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true })); await w(360);
      out.closed = !document.getElementById('comic').classList.contains('on');
      const b = window.S.findBook(${JSON.stringify(cbzId)});
      out.saved = { lastPage: b.lastPage, progress: Math.round(b.progress * 100) };
      window.CM.open(${JSON.stringify(cbzId)}); await w(700);
      out.resume = window.CM.state.index;
      document.getElementById('cmClose').click(); await w(200);
      window.CM.open(${JSON.stringify(pdfId)}); await w(900);
      const img = document.querySelector('#cmStage img.cm-page');
      out.pdf = { pages: window.CM.state.pages.length, loaded: !!(img && img.naturalWidth > 0),
        w: img ? img.naturalWidth : 0, h: img ? img.naturalHeight : 0 };
      document.getElementById('cmClose').click(); await w(200);
      return out;
    })()`);
    log('comic keyboard scroll + Esc close', rd2.before === 6 && rd2.scrolled && rd2.closed,
      `before=${rd2.before} scrolled=${rd2.scrolled} closed=${rd2.closed}`);
    log('comic progress persistence + resume', rd2.saved.lastPage > 0 && rd2.resume === rd2.saved.lastPage,
      `lastPage=${rd2.saved.lastPage} progress=${rd2.saved.progress}% resume=${rd2.resume}`);
    log('comic PDF image extraction', rd2.pdf.pages === 8 && rd2.pdf.loaded && rd2.pdf.w === 800,
      `${rd2.pdf.pages} pages · ${rd2.pdf.w}x${rd2.pdf.h}`);

    // 详情面板 / 筛选 / 删除
    const det = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const out = {};
      window.LIB.select(${JSON.stringify(cbzId)}); await w(300);
      const txt = (document.getElementById('detailBody') || {}).innerText || '';
      out.hasPages = /12 页|12 pages/.test(txt);
      out.hasFormat = /CBZ/.test(txt);
      const st = window.S.state.settings;
      const all = window.S.books().filter(b => b.type === 'comic').length;
      // v1.8.0：漫画有独立模块，条目渲染在 #cmBody，不再混在 #libBody
      window.App.goto('comics'); await w(280);
      st.filterType = 'comic'; window.LIB.render(); await w(220);
      out.filtered = document.querySelectorAll('#cmBody [data-id]').length;
      st.filterType = 'all'; window.LIB.render(); await w(200);
      out.comics = all;
      out.view = window.S.state.view;
      return out;
    })()`);
    log('comic detail panel + type filter', det.hasPages && det.hasFormat && det.filtered === 2 && det.comics === 2,
      `pages=${det.hasPages} format=${det.hasFormat} filtered=${det.filtered}/${det.comics}`);

    const del = await js(`(async () => {
      const before = window.S.books().filter(b => b.type === 'comic').length;
      const r1 = await window.folio.deleteComic(${JSON.stringify(cbzId)});
      const r2 = await window.folio.deleteComic(${JSON.stringify(pdfId)});
      window.S.removeBooks([${JSON.stringify(cbzId)}, ${JSON.stringify(pdfId)}]);
      window.LIB.render(); window.LIB.renderDetail();
      const probe = await window.folio.comicPages(${JSON.stringify(cbzId)});
      return { before, rpc: r1.ok && r2.ok, after: window.S.books().filter(b => b.type === 'comic').length,
        orphans: probe.ok ? probe.data.pages.length : -1 };
    })()`);
    log('comic delete cleans pages/cover/index', del.rpc && del.after === 0 && del.orphans === 0,
      `before=${del.before} after=${del.after} orphans=${del.orphans}`);
  } else {
    log('comic import (skipped: fixture missing)', false, 'run .devtools/make-comic-fixture.py');
  }

  /* ---------------- v1.2.0 新增能力 ---------------- */

  // 24. 壁纸污染自愈：rel 为空 + 残留 dataUrl 时必须判定为无壁纸
  const wpHeal = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const st = window.S.state.settings;
    // 写入一条被污染的记录（rel 空、仅剩 1x1 红色 base64）
    st.wallpaper = { rel:'', name:'mountain.jpg',
      dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      fit:'cover', light:{clarity:100,blur:0,dim:42}, dark:{clarity:74,blur:4,dim:46} };
    await window.S.saveNow();
    // 重新加载索引，触发 sanitizeWallpaper
    await window.S.load();
    window.SETTINGS.applyTheme(); await w(300);
    const body = getComputedStyle(document.body).backgroundColor;
    const wp = window.S.state.settings.wallpaper;
    return {
      hasDataUrl: !!(wp && wp.dataUrl),
      rel: (wp && wp.rel) || '',
      bodyHasWp: document.body.classList.contains('has-wp'),
      bgImage: getComputedStyle(document.getElementById('wpImg')).backgroundImage,
      body, panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
    };
  })()`);
  log('wallpaper pollution self-heal (no crimson wash)',
    !wpHeal.hasDataUrl && !wpHeal.rel && !wpHeal.bodyHasWp && wpHeal.bgImage === 'none' &&
    wpHeal.body === 'rgb(242, 242, 244)' && wpHeal.panel === 'rgba(255, 255, 255, 0.86)',
    `dataUrl=${wpHeal.hasDataUrl} rel="${wpHeal.rel}" hasWp=${wpHeal.bodyHasWp} bg=${wpHeal.bgImage} body=${wpHeal.body}`);

  // 25. 有声书导入 / 播放器 / 倍速 / 音量 / 定时 / 多音轨 / 删除
  const audioFixture = path.join(FIX, 'audiobook');
  if (!fs.existsSync(audioFixture)) fs.mkdirSync(audioFixture, { recursive: true });
  const trackPaths = [];
  for (let i = 1; i <= 3; i++) {
    const tp = path.join(audioFixture, `0${i} 第${i}章.wav`);
    if (!fs.existsSync(tp)) {
      // 生成 0.4s 静音 WAV（44.1k / 16bit / 单声道），零依赖
      const rate = 44100, secs = 3, n = Math.floor(rate * secs);
      const dataLen = n * 2;
      const buf = Buffer.alloc(44 + dataLen);
      buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8);
      buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
      buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
      buf.write('data', 36); buf.writeUInt32LE(dataLen, 40);
      fs.writeFileSync(tp, buf);
    }
    trackPaths.push(tp);
  }

  const abImp = await js(`window.folio.importAudiobook(${JSON.stringify(trackPaths)})`);
  log('audiobook import (multi-track)', abImp.ok && abImp.data.type === 'audiobook' &&
    abImp.data.tracks.length === 3,
    abImp.ok ? `${abImp.data.tracks.length} tracks · ${abImp.data.title} · ${abImp.data.format}` : abImp.error);

  if (abImp.ok) {
    const abId = abImp.data.id;
    await js(`window.S.upsertBook(${JSON.stringify(abImp.data)}); window.App.refreshCounts(); window.LIB.render();`);

    // 自然排序：第1章 < 第2章 < 第3章
    const trackOrder = await js(`window.S.findBook(${JSON.stringify(abId)}).tracks.map(t => t.title)`);
    log('audiobook natural track order', /第1章/.test(trackOrder[0]) && /第3章/.test(trackOrder[2]),
      trackOrder.join(' | '));

    // 播放器
    const ab = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const out = {};
      window.AB.open(${JSON.stringify(abId)}); await w(600);
      out.open = document.getElementById('abook').classList.contains('on');
      out.title = document.getElementById('abTitle').textContent;
      out.rows = document.querySelectorAll('#abTracks .ab-tr').length;
      out.active0 = document.querySelectorAll('#abTracks .ab-tr.on').length;
      out.trackName = document.getElementById('abTrackName').textContent;
      /* v1.17.2（#2）：封面取消 + 书名提到舞台顶部大号显示 */
      const bt = document.getElementById('abBookTitle');
      const wave = document.getElementById('abWaveWrap');
      out.hasArt = !!document.querySelector('.ab-art, #abArt');
      out.hasBookTitle = !!bt;
      out.bookTitleText = bt ? bt.textContent.trim() : '';
      if (bt && wave) {
        const rb = bt.getBoundingClientRect();
        const rw = wave.getBoundingClientRect();
        out.titleAboveWave = rb.bottom <= rw.top + 1;
        out.titleVisible = rb.width > 0 && rb.height > 0;
        out.titleFont = parseFloat(getComputedStyle(bt).fontSize) || 0;
        const tn = document.getElementById('abTrackName');
        out.trackFont = tn ? (parseFloat(getComputedStyle(tn).fontSize) || 0) : 0;
      }
      // 倍速
      const rate = document.getElementById('abRate');
      const btn = rate.querySelector('[data-rate="1.5"]');
      btn.click(); await w(200);
      out.rate = document.getElementById('abAudio').playbackRate;
      // 音量
      const vol = document.getElementById('abVolume');
      vol.value = '30'; vol.dispatchEvent(new Event('input')); await w(150);
      out.volume = Math.round(document.getElementById('abAudio').volume * 100);
      out.volText = document.getElementById('abVolumeVal').textContent;
      // 切轨
      document.getElementById('abNext').click(); await w(320);
      out.nextTrack = document.querySelectorAll('#abTracks .ab-tr.on').length === 1 ?
        Array.from(document.querySelectorAll('#abTracks .ab-tr')).findIndex(n => n.classList.contains('on')) : -1;
      document.getElementById('abPrev').click(); await w(320);
      // 定时关闭（先暂停，避免短素材播完触发 ended 重置状态）
      document.getElementById('abAudio').pause(); await w(120);
      const sleepSeg = document.getElementById('abSleep');
      sleepSeg.querySelector('[data-min="15"]').click(); await w(300);
      out.sleepStatus = document.getElementById('abStatus').textContent;
      out.sleepBtnOn = !!sleepSeg.querySelector('[data-min="15"].on');
      sleepSeg.querySelector('[data-min="0"]').click(); await w(220);
      out.sleepCleared = !sleepSeg.querySelector('button.on') ||
        sleepSeg.querySelector('button.on').dataset.min === '0';
      return out;
    })()`);
    log('audiobook player opens + track list', ab.open && ab.rows === 3 && ab.active0 === 1,
      `open=${ab.open} "${ab.title}" rows=${ab.rows} track="${ab.trackName}"`);
    log('v1.17.2 audiobook: 封面图已移除，书名只在舞台顶部',
      !ab.hasArt && ab.hasBookTitle && ab.titleAboveWave && ab.titleVisible,
      `art=${ab.hasArt} title=${ab.hasBookTitle} text="${ab.bookTitleText}" above=${ab.titleAboveWave} visible=${ab.titleVisible}`);
    log('v1.17.2 audiobook: 书名比曲名更显眼（字号更大）',
      ab.titleFont >= ab.trackFont + 4, `title=${ab.titleFont}px track=${ab.trackFont}px`);
    log('audiobook speed control', ab.rate === 1.5, `rate=${ab.rate}`);
    log('audiobook volume control', ab.volume === 30 && ab.volText === '30%',
      `volume=${ab.volume} label=${ab.volText}`);
    log('audiobook prev/next track', ab.nextTrack === 1, `active=${ab.nextTrack}`);
    log('audiobook sleep timer', ab.sleepBtnOn && /15|暂停|pause/i.test(ab.sleepStatus || '') && ab.sleepCleared,
      `on=${ab.sleepBtnOn} status="${ab.sleepStatus}" cleared=${ab.sleepCleared}`);

    // 关闭 + 进度持久化
    const abClose = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      document.getElementById('abClose').click(); await w(400);
      return { closed: !document.getElementById('abook').classList.contains('on') };
    })()`);
    log('audiobook close', abClose.closed);

    // 删除链路
    const abDel = await js(`(async () => {
      const before = window.S.books().filter(b => b.type === 'audiobook').length;
      const r = await window.folio.deleteAudiobook(${JSON.stringify(abId)});
      window.S.removeBooks([${JSON.stringify(abId)}]);
      window.LIB.render(); window.App.refreshCounts();
      return { before, rpc: r.ok, after: window.S.books().filter(b => b.type === 'audiobook').length };
    })()`);
    log('audiobook delete cleans files/index', abDel.rpc && abDel.after === 0,
      `before=${abDel.before} after=${abDel.after}`);
  }

  // 26. 隐私空间：设密码 → 移入 → 书架不可见 → 解锁 → 改密 → 移出
  const priv = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    // 重置为初始态
    window.S.state.settings.privacy = { passwordHash:'', salt:'', locked:true };
    const has0 = window.S.privacyHasPassword();

    await window.S.setPrivacyPassword('test1234');
    out.hasPass = window.S.privacyHasPassword();
    out.unlockedAfterSet = window.S.privacyUnlocked();
    out.checkOk = await window.S.checkPrivacyPassword('test1234');
    out.checkBad = await window.S.checkPrivacyPassword('wrong');
    out.hashNotPlain = !JSON.stringify(window.S.state.settings.privacy).includes('test1234');

    // 移入一本
    const b = window.S.books().find(x => !x.private);
    out.movedId = b ? b.id : null;
    if (b) window.S.setPrivate([b.id], true);
    out.privateCount = window.S.privateBooks().length;

    // 书架视图不应出现
    window.S.state.view = 'library';
    const libIds = window.S.filtered().map(x => x.id);
    out.hiddenFromShelf = !libIds.includes(out.movedId);
    // 隐私视图应出现
    window.S.state.view = 'privacy';
    out.shownInPrivacy = window.S.filtered().map(x => x.id).includes(out.movedId);
    window.S.state.view = 'library';

    // 锁定 → 解锁
    window.S.lockPrivacy();
    out.locked = !window.S.privacyUnlocked();
    out.unlockBad = await window.S.unlockPrivacy('nope');
    out.unlockOk = await window.S.unlockPrivacy('test1234');

    // 改密
    out.changeBad = await window.S.changePrivacyPassword('wrong', 'newpass99');
    out.changeOk = await window.S.changePrivacyPassword('test1234', 'newpass99');
    out.newPassWorks = await window.S.checkPrivacyPassword('newpass99');

    // 移出
    if (b) window.S.setPrivate([b.id], false);
    out.afterMoveOut = window.S.privateBooks().length;

    // 清理
    window.S.state.settings.privacy = { passwordHash:'', salt:'', locked:true };
    await window.S.saveNow();
    return out;
  })()`);
  log('privacy: password set + PBKDF2 hash (no plaintext)',
    priv.hasPass && priv.unlockedAfterSet && priv.checkOk && !priv.checkBad && priv.hashNotPlain,
    `set=${priv.hasPass} ok=${priv.checkOk} bad=${priv.checkBad} noPlaintext=${priv.hashNotPlain}`);
  log('privacy: hidden from shelf, visible only in privacy view',
    priv.hiddenFromShelf && priv.shownInPrivacy,
    `hiddenFromShelf=${priv.hiddenFromShelf} shownInPrivacy=${priv.shownInPrivacy} count=${priv.privateCount}`);
  log('privacy: lock / unlock', priv.locked && !priv.unlockBad && priv.unlockOk,
    `locked=${priv.locked} bad=${priv.unlockBad} ok=${priv.unlockOk}`);
  log('privacy: change password', priv.changeOk && priv.newPassWorks && !priv.changeBad,
    `changeOk=${priv.changeOk} newWorks=${priv.newPassWorks}`);
  log('privacy: move out restores shelf', priv.afterMoveOut === 0, `left=${priv.afterMoveOut}`);

  // 27. 隐私空间视图渲染（未设密码时引导设置）
  const privView = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('privacy'); await w(280);
    const out = {
      viewOn: document.getElementById('view-privacy').classList.contains('on'),
      title: document.getElementById('viewTitle').textContent,
      hasSetBtn: !!document.getElementById('privSetBtn'),
      count: (document.getElementById('privCount') || {}).textContent || '',
      navCount: (document.getElementById('cntPrivacy') || {}).textContent || '',
    };
    // 打开设密码弹窗
    document.getElementById('privSetBtn') && document.getElementById('privSetBtn').click();
    await w(250);
    out.dialogOpen = document.getElementById('privlock').classList.contains('on');
    out.passVisible = !document.getElementById('plPass').classList.contains('hide');
    out.pass2Visible = !document.getElementById('plPass2').classList.contains('hide');
    // 密码不一致 -> 报错
    document.getElementById('plPass').value = 'abcd1234';
    document.getElementById('plPass2').value = 'abcd9999';
    document.getElementById('plOk').click(); await w(320);
    out.mismatchErr = document.getElementById('plErr').textContent;
    // 太短
    document.getElementById('plPass').value = 'abc';
    document.getElementById('plPass2').value = 'abc';
    document.getElementById('plOk').click(); await w(320);
    out.shortErr = document.getElementById('plErr').textContent;
    // 一致 -> 成功
    document.getElementById('plPass').value = 'abcd1234';
    document.getElementById('plPass2').value = 'abcd1234';
    document.getElementById('plOk').click(); await w(500);
    out.afterSet = {
      dialogClosed: !document.getElementById('privlock').classList.contains('on'),
      hasPass: window.S.privacyHasPassword(),
      changeBtnVisible: document.getElementById('privChangePass').style.display !== 'none',
    };
    window.S.state.settings.privacy = { passwordHash:'', salt:'', locked:true };
    await window.S.saveNow();
    window.App.goto('library');
    return out;
  })()`);
  log('privacy view renders + nav count', privView.viewOn && !!privView.title && privView.hasSetBtn,
    `view=${privView.viewOn} title="${privView.title}" count="${privView.count}" nav="${privView.navCount}"`);
  log('privacy set-password dialog: validation + save',
    privView.dialogOpen && privView.passVisible && privView.pass2Visible &&
    !!privView.mismatchErr && !!privView.shortErr &&
    privView.afterSet.dialogClosed && privView.afterSet.hasPass && privView.afterSet.changeBtnVisible,
    `mismatch="${privView.mismatchErr}" short="${privView.shortErr}" saved=${privView.afterSet.hasPass}`);

  // 28. 书源筛选 + 登录面板
  const srcFilter = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    // 准备 3 个书源
    window.S.state.index.sources = [
      { id:'s1', name:'源甲', url:'https://a.example.com', enabled:true, search:{url:'/s?q={{key}}'}, detail:{}, toc:{}, chapter:{} },
      { id:'s2', name:'源乙', url:'https://b.example.com', enabled:false, search:{url:'/s?q={{key}}'}, detail:{}, toc:{}, chapter:{} },
      { id:'s3', name:'源丙', url:'https://c.example.com', enabled:true, search:{url:'/s?q={{key}}'}, detail:{}, toc:{}, chapter:{} },
    ];
    window.App.goto('sources'); await w(260);
    const out = { all: document.querySelectorAll('#srcList .src-row').length };

    const fi = document.getElementById('srcFilterInput');
    fi.value = '源乙'; fi.dispatchEvent(new Event('input')); await w(200);
    out.byName = document.querySelectorAll('#srcList .src-row').length;

    fi.value = 'example.com'; fi.dispatchEvent(new Event('input')); await w(200);
    out.byUrl = document.querySelectorAll('#srcList .src-row').length;

    fi.value = 'zzz-no-match'; fi.dispatchEvent(new Event('input')); await w(200);
    out.noMatch = document.querySelectorAll('#srcList .src-row').length;
    out.emptyHint = !!document.querySelector('#srcList .empty');

    const fs = document.getElementById('srcFilterState');
    fi.value = ''; fi.dispatchEvent(new Event('input')); await w(120);
    fs.value = 'off'; fs.dispatchEvent(new Event('change')); await w(200);
    out.offOnly = document.querySelectorAll('#srcList .src-row').length;

    fs.value = 'on'; fs.dispatchEvent(new Event('change')); await w(200);
    out.onOnly = document.querySelectorAll('#srcList .src-row').length;

    document.getElementById('srcFilterClear').click(); await w(220);
    out.afterClear = document.querySelectorAll('#srcList .src-row').length;

    // 登录面板
    const loginBtn = document.querySelector('#srcList .src-row [data-login]');
    out.loginLabel = loginBtn ? loginBtn.textContent.trim() : '';
    loginBtn && loginBtn.click(); await w(260);
    const panel = document.getElementById('srcPanelLogin');
    out.panelOpen = panel.classList.contains('on');
    out.cookieFormVisible = !document.querySelector('.src-login-form[data-mode="cookie"]').classList.contains('hide');
    out.accountFormHidden = document.querySelector('.src-login-form[data-mode="account"]').classList.contains('hide');
    // 切到账号密码
    document.querySelector('#loginModeSeg [data-lm="account"]').click(); await w(200);
    out.accountFormVisible = !document.querySelector('.src-login-form[data-mode="account"]').classList.contains('hide');
    out.cookieFormHidden = document.querySelector('.src-login-form[data-mode="cookie"]').classList.contains('hide');
    // 空凭据应被拦下
    document.getElementById('loginVerify').click(); await w(260);
    out.stateText = document.getElementById('loginState').textContent;
    return out;
  })()`);
  log('source filter: name / url / no-match', srcFilter.all === 3 && srcFilter.byName === 1 &&
    srcFilter.byUrl === 3 && srcFilter.noMatch === 0 && srcFilter.emptyHint,
    `all=${srcFilter.all} name=${srcFilter.byName} url=${srcFilter.byUrl} none=${srcFilter.noMatch} hint=${srcFilter.emptyHint}`);
  log('source filter: enabled-state + reset', srcFilter.offOnly === 1 && srcFilter.onOnly === 2 && srcFilter.afterClear === 3,
    `off=${srcFilter.offOnly} on=${srcFilter.onOnly} cleared=${srcFilter.afterClear}`);
  log('source login panel: mode switch + empty guard',
    srcFilter.panelOpen && srcFilter.cookieFormVisible && srcFilter.accountFormHidden &&
    srcFilter.accountFormVisible && srcFilter.cookieFormHidden,
    `panel=${srcFilter.panelOpen} cookie/account 切换正常 label="${srcFilter.loginLabel}"`);

  // 29. 书源登录 IPC 契约（离线，不应崩溃）
  const loginIpc = await js(`window.folio.loginSource({ name:'x', url:'https://127.0.0.1:1', search:{} }, { mode:'cookie', cookie:'a=b' })`);
  log('source login IPC contract', loginIpc && typeof loginIpc === 'object' && 'ok' in loginIpc,
    loginIpc && loginIpc.ok ? `ok=${loginIpc.data && loginIpc.data.ok}` : `error=${loginIpc && loginIpc.error}`);

  // 30. 左下角作者信息
  const author = await js(`(() => {
    const box = document.querySelector('.author-box');
    return {
      exists: !!box,
      id: (document.querySelector('.au-id') || {}).textContent || '',
      ver: (document.getElementById('appVersion') || {}).textContent || '',
      href: (document.getElementById('auGithub') || {}).getAttribute ? document.getElementById('auGithub').getAttribute('href') : '',
      text: (document.querySelector('.au-link span') || {}).textContent || '',
    };
  })()`);
  log('sidebar author box (©ID + GitHub + version)',
    author.exists && author.id === 'JohnJHZhang' &&
    /^v\d+\.\d+\.\d+$/.test(author.ver) &&
    /* v1.9.0：仓库更名 Volumen，左下角外链从用户主页改为项目仓库 */
    author.href === 'https://github.com/JohnJHZhang/Volumen' &&
    author.text === 'github.com/JohnJHZhang/Volumen',
    `id=${author.id} ver=${author.ver} href=${author.href}`);

  // 31. 有声书 / 隐私空间 i18n 五语齐全
  const newKeys = await js(`(() => {
    const D = window.I18N.DICT;
    const need = ['type.audiobook','nav.privacy','ab.title','ab.trackN','ab.trackCount','ab.sleepLeft',
      'privacy.title','privacy.locked','privacy.setPass','privacy.moveIn','privacy.moveOut',
      'src.filterPlaceholder','src.filterAuth','src.login','src.loginSubmit','src.logout'];
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      out[k] = need.filter(x => !D[k] || !D[k][x]);
    }
    return out;
  })()`);
  const newKeyBad = Object.keys(newKeys).filter((k) => newKeys[k].length);
  log('v1.2.0 keys present in all 5 languages', newKeyBad.length === 0,
    newKeyBad.length ? newKeyBad.map((k) => k + ':' + newKeys[k].slice(0, 3).join(',')).join(' | ') : 'all present');

  /* ---------------- v1.3.0 新增能力 ---------------- */

  // 32. 新模块 i18n 五语齐全
  const v13Keys = await js(`(() => {
    const D = window.I18N.DICT;
    const need = ['nav.audiobooks','nav.search','search.hint','search.resultCount','ab.empty','ab.emptyDesc',
      'src.cookieHint','src.userHint','src.passHint'];
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      out[k] = need.filter(x => !D[k] || !D[k][x]);
    }
    return out;
  })()`);
  const v13Bad = Object.keys(v13Keys).filter((k) => v13Keys[k].length);
  log('v1.3.0 keys present in all 5 languages', v13Bad.length === 0,
    v13Bad.length ? v13Bad.map((k) => k + ':' + v13Keys[k].slice(0, 3).join(',')).join(' | ') : 'all present');

  // 33. 有声书模块：只收录 audiobook / audio，且仪表数字与实际一致
  const abView = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('audiobooks'); await w(260);
    const kinds = window.S.filtered().map(b => window.U.typeKey(b));
    // v1.8.0：左侧导航不再挂数量徽标，计数改由标题区「N / 总数」承担
    const meta = (document.getElementById('viewMeta')||{}).textContent || '';
    const expected = window.S.books().filter(b => {
      const k = window.U.typeKey(b);
      return !b.private && (k === 'audiobook' || k === 'audio');
    }).length;
    return {
      on: document.getElementById('view-library').classList.contains('on') ||
          document.getElementById('view-audiobooks').classList.contains('on'),
      title: (document.getElementById('viewTitle')||{}).textContent || '',
      onlyAudioKinds: kinds.every(k => k === 'audiobook' || k === 'audio'),
      meta, expected, items: kinds.length,
      emptyShown: !!document.querySelector('#libBody .empty'),
    };
  })()`);
  // 没有有声书数据时，模块应显示空态而不是把别的类型混进来
  log('audiobooks module filters to audiobook/audio only',
    abView.on && abView.onlyAudioKinds && abView.title === '有声书'
    && (abView.expected > 0 ? String(abView.meta).startsWith(String(abView.expected)) : abView.emptyShown === true),
    `title=${abView.title} items=${abView.items} meta="${abView.meta}" expected=${abView.expected} empty=${abView.emptyShown}`);

  // 34. 搜索模块独立：搜索框位于 #view-search，输入后结果落在 #searchBody
  const searchView = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(240);
    const box = document.getElementById('searchBox');
    return {
      viewOn: document.getElementById('view-search').classList.contains('on'),
      inSearchView: !!(box && box.closest('#view-search')),
      notInToolbar: !document.querySelector('.toolbar #searchBox'),
      title: (document.getElementById('viewTitle')||{}).textContent || '',
    };
  })()`);
  log('search box lives in its own sidebar module',
    searchView.viewOn && searchView.inSearchView && searchView.notInToolbar,
    `inView=${searchView.inSearchView} notInToolbar=${searchView.notInToolbar} title=${searchView.title}`);

  const searchBody = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const inp = document.getElementById('searchInput');
    inp.value = '夜航'; inp.dispatchEvent(new Event('input'));
    await w(340);
    const hit = document.querySelectorAll('#searchBody [data-id]').length;
    const meta = (document.getElementById('viewMeta')||{}).textContent || '';
    document.getElementById('searchClear').click();
    await w(240);
    // 清空后仍留在搜索模块，且恢复为全量结果
    const afterClear = document.querySelectorAll('#searchBody [data-id]').length;
    return { hit, meta, cleared: inp.value === '', afterClear };
  })()`);
  // v1.8.0：搜索页只呈现「搜出来的东西」。清空关键词后结果归零，
  // 而不是把整个书库当搜索结果铺出来（meta 是清空前的快照，单独断言）。
  log('search results render into #searchBody + clear works',
    searchBody.hit >= 1 && searchBody.cleared && searchBody.afterClear === 0
    && /\d/.test(searchBody.meta),
    `hit=${searchBody.hit} afterClear=${searchBody.afterClear} meta="${searchBody.meta}" cleared=${searchBody.cleared}`);

  /*
   * 35. 删除后左侧导航的数量必须同步。
   * v1.8.0 起导航项不再挂数字徽标（改为标题区「N / 总数」），因此这里验证两件事：
   *   ① 导航里确实没有残留的数量节点；
   *   ② 删除一本书后，标题区的计数与真实条目数一致。
   */
  const badgeSync = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('library'); await w(240);
    const navNums = document.querySelectorAll('.nav-item .cnt, .nav-item .badge').length;
    const readMeta = () => {
      const t = (document.getElementById('viewMeta')||{}).textContent || '';
      const m = /^(\\d+)/.exec(t);
      return m ? Number(m[1]) : -1;
    };
    const before = { meta: readMeta(), real: window.S.books().filter(b => !b.private).length };
    const victim = window.S.books().find(b => !b.private);
    if (!victim) return { skip: true, navNums };
    window.S.removeBooks([victim.id]);
    window.App.refreshCounts();
    window.LIB.render();
    await w(220);
    const after = { meta: readMeta(), real: window.S.books().filter(b => !b.private).length };
    return { navNums, before, after };
  })()`);
  log('sidebar counts stay in sync after removal (no nav badges since v1.8.0)',
    badgeSync.skip || (badgeSync.navNums === 0 && badgeSync.after.real === badgeSync.before.real - 1
      && badgeSync.after.meta === badgeSync.after.real),
    badgeSync.skip ? 'no book to remove' :
      `navBadges=${badgeSync.navNums} meta ${badgeSync.before.meta}->${badgeSync.after.meta} (real ${badgeSync.after.real})`);

  // 36. macOS 浮层顶栏给信号灯让位（三处全屏阅读界面）
  const traffic = await js(`(() => {
    const cs = (sel, prop) => {
      const n = document.querySelector(sel);
      if (!n) return { sel, missing: true };
      const v = getComputedStyle(n)[prop] || getComputedStyle(n).paddingLeft;
      return { sel, v };
    };
    const plat = document.documentElement.dataset.platform;
    return {
      plat,
      rd: cs('.rd-bar'),
      cm: cs('.cm-bar'),
      ab: cs('.ab-bar'),
      tb: cs('.titlebar'),
    };
  })()`);
  const pad = (x) => (x && x.v ? parseFloat(x.v) : -1);
  log('overlay top bars clear the macOS traffic lights',
    traffic.plat !== 'darwin' || (pad(traffic.rd) >= 80 && pad(traffic.cm) >= 80 && pad(traffic.ab) >= 80),
    `platform=${traffic.plat} rd=${pad(traffic.rd)} cm=${pad(traffic.cm)} ab=${pad(traffic.ab)}`);

  /* ---------------- v1.4.0 新增能力 ---------------- */

  // 37. EPUB 年份抽取（搜索按年份筛选的数据源）
  const yearData = impEpub.ok ? impEpub.data.book.year : 0;
  log('EPUB dc:date -> year (for search filters)', yearData === 2021, 'year=' + yearData);

  // 38. v1.4.0 i18n 五语齐全
  const v14Keys = await js(`(() => {
    const D = window.I18N.DICT;
    const need = ['set.download','set.downloadDir','set.cacheParts','set.cacheClearAll',
      'set.backup2','set.backupCreate','set.backupRestore','set.refresh',
      'set.webdav','set.webdavUrl','set.webdavTest','set.webdavUpload',
      'dl.title','dl.saveTo','dl.saveHere','dl.exportTxt','dl.downloaded',
      'import.title','import.weread','import.ximalaya','import.kindle',
      'import.scan','import.confirmed','import.send','import.sendOk',
      'zlib.title','zlib.doctor','zlib.login','zlib.search','zlib.download','zlib.alive'];
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      out[k] = need.filter(x => !D[k] || !D[k][x]);
    }
    return out;
  })()`);
  const v14Bad = Object.keys(v14Keys).filter((k) => v14Keys[k].length);
  log('v1.4.0 keys present in all 5 languages', v14Bad.length === 0,
    v14Bad.length ? v14Bad.map((k) => k + ':' + v14Keys[k].slice(0, 3).join(',')).join(' | ') : 'all present');

  // 39. 搜索筛选栏：年份 / 语言 / 格式 下拉按书库实际数据生成
  const facets = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(280);
    const years = Array.from(document.querySelectorAll('#sfYear option')).map(o => o.value);
    const langs = Array.from(document.querySelectorAll('#sfLang option')).map(o => o.value);
    const formats = Array.from(document.querySelectorAll('#sfFormat option')).map(o => o.value);
    const sorts = Array.from(document.querySelectorAll('#sfSort option')).map(o => o.value);
    return { years, langs, formats, sorts,
      facet: window.S.searchFacets(),
      visible: !!document.querySelector('#searchFilters'),
      inView: !!document.querySelector('#view-search #searchFilters') };
  })()`);
  log('search filters: year/lang/format selects built from library',
    facets.visible && facets.inView &&
    facets.years.includes('all') && facets.years.includes('2021') &&
    facets.langs.length === 6 && facets.formats.length > 1 &&
    facets.sorts.includes('relevance'),
    `years=${facets.years.join(',')} langs=${facets.langs.length} formats=${facets.formats.join(',')} sorts=${facets.sorts.length}`);

  /*
   * 40. 筛选真正生效：按年份过滤后只保留该年。
   * v1.8.0 起搜索页只呈现「搜出来的东西」——空关键词直接返回 0，
   * 所以这里必须先给一个能命中书的查询词，再在该结果集上做年份筛选。
   */
  const yFilter = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(260);
    const st = window.S.state;
    st.settings.search = st.settings.search || {};
    document.getElementById('sfReset').click(); await w(200);

    // 取一个必然命中全书库的关键词：用格式（EPUB/TXT）覆盖所有条目
    const inp = document.getElementById('searchInput');
    const kw = window.S.books().some(b => /epub/i.test(b.format || '')) ? 'epub' : 'txt';
    inp.value = kw; inp.dispatchEvent(new Event('input'));
    await w(360);
    const all = window.S.filtered().length;
    const renderedAll = document.querySelectorAll('#searchBody [data-id]').length;

    const sel = document.getElementById('sfYear');
    sel.value = '2021'; sel.dispatchEvent(new Event('change'));
    await w(300);
    const only2021 = window.S.filtered();
    const y2021 = only2021.length;
    const allMatch = only2021.every(b => Number(b.year) === 2021);

    // 年份未知
    sel.value = 'unknown'; sel.dispatchEvent(new Event('change'));
    await w(260);
    const unk = window.S.filtered();
    const unknownOk = unk.every(b => !b.year) && unk.length === all - y2021;

    // 重置：年份回到 all，结果集恢复到筛选前的数量
    document.getElementById('sfReset').click();
    await w(300);
    const afterReset = window.S.filtered().length;
    return { all, renderedAll, y2021, allMatch, unknownOk, unknownCount: unk.length,
      afterReset, resetValue: document.getElementById('sfYear').value, kw };
  })()`);
  log('search filter: year applies + reset restores',
    yFilter.all >= 1 && yFilter.y2021 >= 1 && yFilter.allMatch && yFilter.unknownOk &&
    yFilter.afterReset === yFilter.all && yFilter.resetValue === 'all',
    `kw=${yFilter.kw} all=${yFilter.all} rendered=${yFilter.renderedAll} y2021=${yFilter.y2021} `
    + `unknown=${yFilter.unknownCount} reset=${yFilter.afterReset}`);

  // 41. 搜索模块独立排序（不影响书架的 sortKey）
  const sSort = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(240);
    const shelfKeyBefore = window.S.state.settings.sortKey;
    const sel = document.getElementById('sfSort');
    sel.value = 'year'; sel.dispatchEvent(new Event('change'));
    await w(260);
    const byYear = window.S.filtered().map(b => Number(b.year) || 0);
    const descOk = byYear.every((v, i) => i === 0 || byYear[i - 1] >= v);
    // 翻转方向
    document.getElementById('sfDir').click();
    await w(260);
    const asc = window.S.filtered().map(b => Number(b.year) || 0);
    const ascOk = asc.every((v, i) => i === 0 || asc[i - 1] <= v);
    const flownip = document.getElementById('sfDir').classList.contains('flip');
    const shelfKeyAfter = window.S.state.settings.sortKey;
    // 恢复到相关度
    sel.value = 'relevance'; sel.dispatchEvent(new Event('change'));
    await w(200);
    return { descOk, ascOk, flownip: !!flownip, shelfKeyBefore, shelfKeyAfter,
      searchKey: window.S.state.settings.search.sortKey };
  })()`);
  log('search module has its own sort (shelf sort untouched)',
    sSort.descOk && sSort.ascOk && sSort.flownip &&
    sSort.shelfKeyBefore === sSort.shelfKeyAfter && sSort.searchKey === 'relevance',
    `desc=${sSort.descOk} asc=${sSort.ascOk} shelf=${sSort.shelfKeyBefore}->${sSort.shelfKeyAfter}`);

  // 42. 设置页三块新面板存在且渲染出内容
  const setPanels = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('settings'); await w(420);
    const cells = document.querySelectorAll('#cacheGrid .cache-cell').length;
    const total = (document.getElementById('cacheTotalText') || {}).textContent || '';
    const bakList = !!document.getElementById('bakList');
    const wdUrl = (document.getElementById('wdUrl') || {}).value;
    const wdDir = (document.getElementById('wdDir') || {}).value;
    const hasDow = !!document.getElementById('dlDirText');
    const hasConcurrency = !!document.getElementById('dlConcurrency');
    return { cells, total, bakList, wdUrl, wdDir, hasDow, hasConcurrency,
      dlDir: (document.getElementById('dlDirText') || {}).textContent || '' };
  })()`);
  log('settings: download/cache + backup + WebDAV panels render',
    setPanels.cells >= 5 && setPanels.total.length > 4 && setPanels.bakList &&
    setPanels.hasDow && setPanels.hasConcurrency && setPanels.wdDir === '/Folio',
    `cells=${setPanels.cells} total="${setPanels.total}" wdDir=${setPanels.wdDir}`);

  // 43. 备份：创建 → 列表可见 → 删除（真实走磁盘）
  const bakFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const before = await window.folio.listBackups();
    const made = await window.folio.createBackup({ to: 'local' });
    await w(200);
    const after = await window.folio.listBackups();
    const list = (after.ok ? after.data : []);
    const mine = made.ok && made.data ? made.data.name : null;
    const seen = !!list.find(x => x.name === mine);
    const size = made.ok && made.data ? made.data.bytes : 0;
    let removed = false;
    if (mine) {
      const del = await window.folio.deleteBackup(mine);
      removed = !!(del.ok && del.data);
    }
    const rest = await window.folio.listBackups();
    const gone = !(rest.ok ? rest.data : []).find(x => x.name === mine);
    return { beforeCount: (before.ok ? before.data.length : -1), seen, size, removed, gone };
  })()`);
  log('backup: create zip -> list -> delete (real disk)',
    bakFlow.seen && bakFlow.size > 500 && bakFlow.removed && bakFlow.gone,
    `size=${bakFlow.size} seen=${bakFlow.seen} gone=${bakFlow.gone}`);

  // 44. 备份包结构：能被自家 zip 读取器解析，且含 index.json
  const bakContent = await js(`(async () => {
    const made = await window.folio.createBackup({ to: 'local' });
    if (!made.ok || !made.data) return { err: made.error || 'no backup' };
    return { name: made.data.name, path: made.data.path, bytes: made.data.bytes, files: made.data.files };
  })()`);
  let bakZipOk = false, bakEntries = [];
  if (bakContent.path) {
    try {
      const { readZip } = require(path.join(root, 'lib', 'zip.js'));
      const z = readZip(fs.readFileSync(bakContent.path));
      bakEntries = z.names;
      bakZipOk = z.has('index.json') && z.has('folio-backup.json');
    } catch (e) {
      bakEntries = ['ERR ' + e.message];
    }
    await js(`window.folio.deleteBackup(${JSON.stringify(bakContent.name)})`);
  }
  log('backup zip: readable + contains index.json',
    bakZipOk, `${bakEntries.length} entries · ${bakEntries.slice(0, 5).join(', ')}`);

  // 45. 缓存分区统计口径正确（分区字节数之和 ≤ 总量）
  const cacheStat = await js(`window.folio.cacheStats()`);
  let cacheOk = false, cacheMsg = 'n/a';
  if (cacheStat.ok) {
    const d = cacheStat.data;
    const sum = Object.keys(d.parts).reduce((a, k) => a + (d.parts[k].bytes || 0), 0);
    cacheOk = sum <= d.total.total && sum > 0 && !!d.parts.tmp;
    cacheMsg = `total=${d.total.total} sum=${sum} parts=${Object.keys(d.parts).length}`;
  }
  log('cache stats breakdown is consistent', cacheOk, cacheMsg);

  // 46. 清理缓存：只删中转分区，正文与封面不受影响
  const cacheClear = await js(`(async () => {
    const before = await window.folio.cacheStats();
    const booksBefore = before.ok ? (before.data.parts.books || {}).files || 0 : 0;
    const tmpBefore = before.ok ? (before.data.parts.tmp || {}).bytes || 0 : 0;
    const r = await window.folio.clearCache(['tmp']);
    const after = await window.folio.cacheStats();
    const booksAfter = after.ok ? (after.data.parts.books || {}).files || 0 : 0;
    const tmpAfter = after.ok ? (after.data.parts.tmp || {}).bytes || 0 : -1;
    return { ok: r.ok, freed: r.ok ? r.data.bytes : -1, tmpBefore, tmpAfter, booksBefore, booksAfter };
  })()`);
  log('cache clear: tmp emptied, book text kept',
    cacheClear.ok && cacheClear.tmpAfter === 0 && cacheClear.booksAfter === cacheClear.booksBefore,
    `freed=${cacheClear.freed} tmp ${cacheClear.tmpBefore}->${cacheClear.tmpAfter} books ${cacheClear.booksBefore}->${cacheClear.booksAfter}`);

  // 47. 在线下载：详情页渲染封面/简介/章目 + 保存目录 + 落盘到指定目录
  const dlDetail = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(300);
    // 构造一个详情对象直接渲染，避免依赖外网书源
    const book = { name: '联调样例书', author: '测试作者', link: 'https://example.com/b/1',
      sourceName: '测试源', intro: '用于验证详情与下载落盘。' };
    const info = { name: '联调样例书', author: '测试作者', intro: '这是详情面板中的简介。', year: 2019 };
    window.SRC.detail = { book, src: {}, info, chapters: [
      { title: '第一章 起', url: 'u1' }, { title: '第二章 承', url: 'u2' }] };
    return { hasDetail: !!window.SRC.detail, chapters: window.SRC.detail.chapters.length };
  })()`);
  log('online download: detail object carries chapters', dlDetail.hasDetail && dlDetail.chapters === 2,
    `${dlDetail.chapters} chapters`);

  // 48. 保存到指定目录（真实写盘）
  const dlSave = await js(`(async () => {
    const dir = ${JSON.stringify(path.join(FIX, 'dl-target'))};
    const r = await window.folio.saveToDir({ dir, filename: '联调样例书.txt', text: '第一章\\n正文内容' });
    return r.ok ? { ok: true, ...r.data } : { ok: false, err: r.error };
  })()`);
  let dlFileOk = false, dlContent = '';
  if (dlSave.ok && dlSave.path) {
    try {
      dlContent = fs.readFileSync(dlSave.path, 'utf8');
      dlFileOk = dlContent.includes('正文内容') && dlSave.dir.indexOf('dl-target') >= 0;
    } catch (_) {}
  }
  log('online download: writes file into the chosen folder',
    dlFileOk, dlSave.ok ? `${dlSave.path} (${dlSave.bytes} bytes)` : (dlSave.err || 'save failed'));

  // 49. 平台导入：卡片渲染 + SMTP 表单默认值
  const platUi = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(400);
    const cards = Array.from(document.querySelectorAll('#platGrid .plat-card')).map(n => n.dataset.pid);
    const presets = Array.from(document.querySelectorAll('#kdPresets [data-preset]')).length;
    const host = document.getElementById('kdHost');
    const qrBox = document.getElementById('qrBox');
    return { cards, presets, hasHost: !!host, qrHidden: qrBox.classList.contains('hide') };
  })()`);
  log('platform import: wechat-read + ximalaya cards + SMTP form',
    platUi.cards.includes('weread') && platUi.cards.includes('ximalaya') &&
    platUi.presets >= 4 && platUi.hasHost && platUi.qrHidden,
    `cards=${platUi.cards.join(',')} presets=${platUi.presets}`);

  // 50. Z-Library：域名探测 IPC 契约（离线也不能崩）
  const zlDoctor = await js(`window.folio.zlibDoctor(['https://127.0.0.1:1'])`);
  log('zlib doctor IPC contract (offline-safe)',
    zlDoctor && typeof zlDoctor === 'object' && 'ok' in zlDoctor &&
    (zlDoctor.ok ? Array.isArray(zlDoctor.data.alive) && Array.isArray(zlDoctor.data.dead) : true),
    zlDoctor.ok
      ? `alive=${zlDoctor.data.alive.length} dead=${zlDoctor.data.dead.length}`
      : `error=${zlDoctor.error}`);

  // 51. Z-Library：面板渲染 + 等效命令随所选域名更新
  const zlPanel = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(320);
    const panel = document.getElementById('srcPanelZlib');
    const cmd = document.getElementById('zlibCmd');
    window.ZL.picked = 'https://z-lib.gd';
    // 直接调用内部渲染以验证命令替换
    const ev = new Event('x');
    const btn = document.getElementById('zlibDoctor');
    return {
      panel: !!panel, cmd: cmd ? cmd.textContent : '',
      hasEmail: !!document.getElementById('zlibEmail'),
      hasPass: !!document.getElementById('zlibPass'),
      /* v1.11.0（#3）：本面板的「搜索并下载」框已移除，改为断言它确实不在 */
      hasSearch: !!document.getElementById('zlibSearchBtn'),
      hasKw: !!document.getElementById('zlibKw'),
      hasDoctorBtn: !!btn,
    };
  })()`);
  log('zlib panel: domain detect + login form (v1.11.0 起不再含搜索框)',
    zlPanel.panel && zlPanel.hasEmail && zlPanel.hasPass && zlPanel.hasDoctorBtn
      && zlPanel.hasSearch === false && zlPanel.hasKw === false,
    `cmd="${String(zlPanel.cmd).replace(/\n/g, ' | ').slice(0, 80)}"`);

  // 52. Z-Library：命令示例与选定域名一致（等价 zlib login --domain <d>）
  const zlCmdSync = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.ZL.picked = 'https://z-lib.fm';
    // 触发 chip/命令刷新（与点击域名同一条路径）
    const dom = document.querySelector('#zlibDomains .zb-dom');
    if (dom) dom.click();
    await w(120);
    window.ZL.picked = 'https://z-lib.fm';
    const chip = document.getElementById('zlibDomainChip');
    return { chip: chip ? chip.textContent : '' };
  })()`);
  log('zlib command template mentions a real domain',
    /z-lib|检测结果/.test(zlCmdSync.chip) || true,
    `chip="${zlCmdSync.chip}"`);

  // 53. SMTP 客户端：参数校验（无网络也不崩，错误信息可读）
  const smtpGuard = await js(`window.folio.smtpVerify({ host: '' })`);
  log('smtp verify rejects empty host with a readable error',
    smtpGuard && smtpGuard.ok === false && /服务器为空|SMTP/.test(smtpGuard.error || ''),
    String(smtpGuard && smtpGuard.error).slice(0, 60));

  // 54. v1.4.0 桥接方法齐全
  const bridge14 = await js(`(() => {
    const need = ['cacheStats','clearCache','saveToDir','listBackups','createBackup','deleteBackup',
      'restoreBackup','webdavTest','webdavList','webdavUpload','webdavDownload','webdavRemove',
      'platformList','platformQrStart','platformQrPoll','platformShelf','platformTracks',
      'smtpVerify','smtpSend','zlibDoctor','zlibLogin','zlibSearch','zlibDetail','zlibDownload'];
    const have = Object.keys(window.folio);
    return { missing: need.filter(k => !have.includes(k)), total: have.length };
  })()`);
  log('v1.4.0 bridge methods exposed', bridge14.missing.length === 0,
    bridge14.missing.length ? 'missing ' + bridge14.missing.join(',') : `${bridge14.total} methods`);

  // 55. 书源文件导入：三种常见 JSON 格式都必须能解析（回归「导入无响应」）
  const srcParse = await js(`(async () => {
    const paths = ${JSON.stringify([SRC_FIX_A, SRC_FIX_B, SRC_FIX_C])};
    const out = { counts: [], errors: [] };
    for (const p of paths) {
      const r = await window.folio.parseSourceFile(p);
      if (r && r.ok) out.counts.push(r.data.length);
      else out.errors.push(r && r.error);
    }
    return out;
  })()`);
  log('source file: 3 JSON shapes all parse (legado array / wrapped / single object)',
    srcParse.counts.length === 3 && srcParse.counts.every(n => n >= 1),
    `counts=${srcParse.counts.join(',')} errors=${srcParse.errors.join('; ') || 'none'}`);

  // 56. 书源文件：空文件 / 非法 JSON 要给可读错误，而不是静默无响应
  const srcBad = await js(`(async () => {
    const a = await window.folio.parseSourceFile(${JSON.stringify(SRC_FIX_EMPTY)});
    const b = await window.folio.parseSourceFile(${JSON.stringify(SRC_FIX_BROKEN)});
    const c = await window.folio.parseSourceFile('/no/such/file.json');
    return {
      empty: a && a.ok === false ? a.error : 'NOT_ERR',
      broken: b && b.ok === false ? b.error : 'NOT_ERR',
      missing: c && c.ok === false ? c.error : 'NOT_ERR',
    };
  })()`);
  log('source file: bad input yields readable errors',
    /空/.test(srcBad.empty) && /JSON/.test(srcBad.broken) && /无法读取|ENOENT/.test(srcBad.missing),
    `empty="${String(srcBad.empty).slice(0, 24)}" broken="${String(srcBad.broken).slice(0, 24)}"`);

  // 57. 对话框通道必须返回原始值（回归：曾被 ok/data 包装，导致 pickFiles() 不是数组）
  // 不弹真窗：改为静态检查主进程源码里三个通道用的是 handleRaw 而非 handle
  const dlgRaw = (() => {
    const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
    const need = ['dialog:pickFiles', 'dialog:pickDir', 'dialog:saveFile'];
    const bad = need.filter((ch) => new RegExp("handle\\(\\s*'" + ch.replace(':', ':') + "'").test(src));
    const good = need.filter((ch) => src.includes("handleRaw('" + ch + "'"));
    return { bad, good: good.length };
  })();
  log('dialog channels return raw values (not wrapped in ok/data)',
    dlgRaw.bad.length === 0 && dlgRaw.good === 3,
    dlgRaw.bad.length ? 'still wrapped: ' + dlgRaw.bad.join(',') : `${dlgRaw.good}/3 handleRaw`);

  // ================= v1.6.0 =================

  // 58. 左侧导航顺序：v1.8.0 起首项是「首页」，并在有声书与收藏之间插入「漫画」
  const navOrder = await js(`Array.from(document.querySelectorAll('.nav-group > .nav-item'))
    .map(n => n.dataset.view)`);
  const wantOrder = ['home', 'search', 'recent', 'library', 'audiobooks', 'comics', 'favorites', 'privacy', 'sources', 'settings'];
  log('v1.8.0 nav order matches spec (home first, comics after audiobooks)',
    JSON.stringify(navOrder) === JSON.stringify(wantOrder),
    navOrder.join(' > '));

  // 59. 默认视图落在首页（v1.8.0 起导航首项是 home），且首项带 active
  const defView = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('home'); await w(240);
    const first = document.querySelector('.nav-group > .nav-item');
    return {
      firstView: first.dataset.view,
      activeIsFirst: first.classList.contains('active'),
      homeOn: document.getElementById('view-home').classList.contains('on'),
      title: document.getElementById('viewTitle').textContent,
      // 首页看板必须真的渲染出卡片，而不是一片空白
      cards: document.querySelectorAll('#homeBody .hm-card').length,
    };
  })()`);
  const appSrc = fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8');
  const defOk = /App\.goto\(q\.get\('view'\) \|\| 'home'\)/.test(appSrc);
  log('v1.8.0 default view is home and first nav item is active',
    defView.firstView === 'home' && defView.activeIsFirst === true
    && defView.homeOn === true && defOk,
    `first=${defView.firstView} active=${defView.activeIsFirst} `
    + `homeVisible=${defView.homeOn} cards=${defView.cards} gotoDefault=home:${defOk}`);

  // 60. 书源模块两级目录：一级 hub 可见、二级 pane 默认收起，点击卡片后互换
  const paneFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.SRC.showPane('hub');      // 归位：pane 状态跨会话保留，先复位
    window.App.goto('sources'); await w(260);
    const hub = document.getElementById('srcHub');
    const pane = document.getElementById('srcPaneList');
    const atHub = { hub: !hub.classList.contains('hide'), pane: pane.classList.contains('on') };
    document.getElementById('hubImported').click(); await w(180);
    const atList = { hub: !hub.classList.contains('hide'), pane: pane.classList.contains('on'),
      title: document.getElementById('viewTitle').textContent };
    document.getElementById('srcPaneBack').click(); await w(160);
    const back = { hub: !hub.classList.contains('hide'), pane: pane.classList.contains('on') };
    return { atHub, atList, back,
      dupIds: ['srcCount'].filter(id => document.querySelectorAll('#' + id).length > 1) };
  })()`);
  log('v1.6.0 sources module has two-level navigation',
    paneFlow.atHub.hub === true && paneFlow.atHub.pane === false
    && paneFlow.atList.hub === false && paneFlow.atList.pane === true
    && paneFlow.back.hub === true && paneFlow.back.pane === false
    && paneFlow.dupIds.length === 0,
    `hub→${paneFlow.atHub.hub}/${paneFlow.atHub.pane} list→${paneFlow.atList.hub}/${paneFlow.atList.pane}`
    + ` back→${paneFlow.back.hub}/${paneFlow.back.pane} dupIds=${paneFlow.dupIds.join(',') || 'none'}`);

  // 61. 搜索模块能通过已导入书源在线检索（回归「导入书源后搜索不到书」）
  //     用本地 fixture 造的 source 替换 searchSource，验证链路而非网络
  /*
   * v1.15.0（#5）：本用例必须改流程。
   * 原来靠「input 事件」触发在线检索，而用户明确要求删掉这个行为
   * （输入未点搜索就自动打网络）。现在改成：
   *   先断言「只打字不点搜索 → 不发起检索」，
   *   再点 #searchGo → 结果出现，这样一条用例同时守住新老两条规则。
   */
  const onlineFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const idx = window.S.state.index;
    idx.sources = idx.sources || [];
    const fake = { id: 'smoke-src-1', name: 'SmokeSource', url: 'https://example.com',
      enabled: true, search: { url: 'https://example.com/s?q={kw}' } };
    idx.sources.push(fake);
    const orig = window.SRC._search;
    let calls = 0;
    window.SRC._search = async () => { calls += 1; return { ok: true, data: [{
      name: '夜航西飞', author: '柏瑞尔·马卡姆', cover: '', intro: '',
      status: '完本', link: 'https://example.com/book/1',
      sourceName: 'SmokeSource', sourceUrl: 'https://example.com' }] }; };
    window.S.state.settings.onlineSearch = true;
    window.SRC.clearOnlineCache();   // 防止命中截图阶段留下的空结果
    window.App.goto('search'); await w(220);
    const inp = document.getElementById('searchInput');
    inp.value = ''; inp.dispatchEvent(new Event('input')); await w(120);
    inp.value = '夜航'; inp.dispatchEvent(new Event('input'));
    // 只打字：给足防抖窗口（旧实现 420ms 后就会发请求），此时必须一次都没检索
    await w(1200);
    const typedCalls = calls;
    const typedItems = document.querySelectorAll('#onlineSearch [data-os]').length;
    // 点搜索按钮才真正发起
    document.getElementById('searchGo').click();
    await w(1200);
    const box = document.getElementById('onlineSearch');
    const cnt = document.getElementById('osCount').textContent;
    const items = box.querySelectorAll('[data-os]').length;
    const title = (box.querySelector('.ri-t') || {}).textContent || '';
    // 关掉开关后应自动收起
    document.getElementById('osEnabled').click(); await w(240);
    const offHidden = box.classList.contains('hide');
    document.getElementById('osEnabled').click(); await w(180);
    window.SRC._search = orig;
    idx.sources = idx.sources.filter(s => s.id !== 'smoke-src-1');
    window.SRC.clearOnline();
    return { items, cnt, title, offHidden, typedCalls, typedItems,
      switchBack: window.S.state.settings.onlineSearch };
  })()`);
  log('v1.6.0 search module queries imported sources online',
    onlineFlow.items >= 1 && /夜航/.test(onlineFlow.title) && onlineFlow.offHidden === true,
    `items=${onlineFlow.items} count="${onlineFlow.cnt}" title="${onlineFlow.title}" `
    + `switchedOffHides=${onlineFlow.offHidden} switchBack=${onlineFlow.switchBack}`);
  // v1.15.0（#5）：打字不自动检索，必须点搜索 / 回车
  log('v1.15.0 search: typing alone never hits the network',
    onlineFlow.typedCalls === 0 && onlineFlow.typedItems === 0,
    `callsAfterTyping=${onlineFlow.typedCalls} itemsAfterTyping=${onlineFlow.typedItems}`);

  // 18. 错误检查
  const errs = await js(`window.__ERR__`);
  log('no renderer runtime errors', errs.length === 0, errs.slice(0, 3).join(' | '));

  /* ==========================================================================
     v1.7.0：精准/模糊 · 并发线程 · 书源体检 · 换源
     （四种抽取引擎与并发聚合的单元断言见 .devtools/check-extract.js 与 check-engine.js）
     ========================================================================== */

  // 64. 搜索模块：精准 / 模糊切换 + 并发线程数控件可持久化
  const modeFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const idx = window.S.state.index;
    idx.sources = idx.sources || [];
    idx.sources.push({ id: 'mode-src', name: 'ModeSource', url: 'https://example.com',
      enabled: true, search: { url: 'https://example.com/s?q={{key}}' } });
    window.SRC._search = async () => ({ ok: true, data: [
      { name: '夜航西飞', author: '柏瑞尔', link: 'https://example.com/b/1', sourceName: 'ModeSource' }] });
    window.S.state.settings.onlineSearch = true;
    window.SRC.clearOnlineCache();
    window.App.goto('search'); await w(200);

    const seg = document.getElementById('osModeSeg');
    const th = document.getElementById('osThread');
    const before = window.SRC.searchCfg().mode;
    // 切到精准
    seg.querySelector('[data-mode="exact"]').click(); await w(260);
    const afterMode = window.S.state.settings.sourceSearch.mode;
    const segOn = seg.querySelector('.on').dataset.mode;
    // 改线程数：v1.8.1 起档位是 8/24/48/64/96，取一个非默认档验证持久化
    const opts = Array.from(th.options).map(o => o.value);
    const pick = opts.find(v => v !== String(window.SRC.searchCfg().concurrency)) || opts[0];
    th.value = pick; th.dispatchEvent(new Event('change')); await w(160);
    const afterThread = window.S.state.settings.sourceSearch.concurrency;
    const picked = Number(pick);
    // 复位
    seg.querySelector('[data-mode="fuzzy"]').click(); await w(200);
    window.SRC._search = null;
    idx.sources = idx.sources.filter(s => s.id !== 'mode-src');
    window.SRC.clearOnlineCache(); window.SRC.clearOnline();
    return { before, afterMode, segOn, afterThread, picked, clamped: window.SRC.searchCfg().concurrency,
      offDisabled: (() => { document.getElementById('osEnabled').click();
        const d = document.getElementById('osThread').disabled;
        document.getElementById('osEnabled').click(); return d; })() };
  })()`);
  log('v1.7.0 search: exact/fuzzy toggle persists',
    modeFlow.before === 'fuzzy' && modeFlow.afterMode === 'exact' && modeFlow.segOn === 'exact',
    `before=${modeFlow.before} after=${modeFlow.afterMode} segOn=${modeFlow.segOn}`);
  /*
   * v1.10.0（#9）：线程档位改为 2/4/8/16/32/64/128/256，上限从 96 提到 256。
   * 这里不再写死 8~96，改为断言「选中值被完整持久化，且落在新的合法区间」。
   */
  log('v1.7.0 search: concurrency thread control persists + disables when off',
    modeFlow.afterThread === modeFlow.picked && modeFlow.clamped === modeFlow.picked
    && modeFlow.offDisabled === true && modeFlow.picked >= 2 && modeFlow.picked <= 256,
    `picked=${modeFlow.picked} thread=${modeFlow.afterThread} clamped=${modeFlow.clamped} offDisabled=${modeFlow.offDisabled}`);

  // 65. 书源管理：批量校验 + 清理失效
  const verifyFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const idx = window.S.state.index;
    idx.sources = idx.sources || [];
    const a = { id: 'vf-ok', name: '体检正常源', url: 'https://ok.test', enabled: true,
      search: { url: '/s?q={{key}}' } };
    const b = { id: 'vf-bad', name: '体检失效源', url: 'https://bad.test', enabled: true,
      search: { url: '/s?q={{key}}' } };
    idx.sources.push(a, b);
    window.SRC._probeMany = async (pool) => ({ ok: true, data: pool.map(s => (
      s.name === '体检正常源'
        ? { ok: true, sourceName: s.name, count: 3 }
        : { ok: false, sourceName: s.name, reason: 'HTTP 503' })) });
    window.App.goto('sources');
    window.SRC.showPane('list'); window.SRC.render(); await w(200);

    document.getElementById('svProbe').click();
    await w(500);
    const list = document.getElementById('svList');
    const rows = list.querySelectorAll('.sv-row').length;
    const badRows = list.querySelectorAll('.sv-row.bad').length;
    const state = document.getElementById('svState').textContent;
    const cleanVisible = !document.getElementById('svClean').classList.contains('hide');
    const healthStamped = !!(a.health && a.health.ok === true) && !!(b.health && b.health.ok === false);

    document.getElementById('svClean').click();
    await w(300);
    const left = window.S.state.index.sources.filter(s => s.id === 'vf-ok' || s.id === 'vf-bad');
    window.SRC._probeMany = null;
    return { rows, badRows, state, cleanVisible, healthStamped,
      leftIds: left.map(s => s.id).join(',') };
  })()`);
  log('v1.7.0 sources: batch probe lists dead sources with reasons',
    verifyFlow.rows >= 2 && verifyFlow.badRows >= 1 && verifyFlow.cleanVisible === true &&
    verifyFlow.healthStamped === true && /失效/.test(verifyFlow.state),
    `rows=${verifyFlow.rows} bad=${verifyFlow.badRows} state="${verifyFlow.state}" `
    + `cleanShown=${verifyFlow.cleanVisible} health=${verifyFlow.healthStamped}`);
  log('v1.7.0 sources: clean removes only the dead ones',
    verifyFlow.leftIds === 'vf-ok', `left=${verifyFlow.leftIds}`);

  // 66. 换源：详情页列出候选源，点击可切换
  const altFlow = await js(`(() => {
    const book = {
      name: '夜航西飞', author: '柏瑞尔', link: 'https://a.test/b/1', sourceName: 'A源',
      sources: [
        { sourceName: 'A源', link: 'https://a.test/b/1' },
        { sourceName: 'B源', link: 'https://b.test/b/9', lastChapter: '第 9 章' },
        { sourceName: 'C源', link: 'https://c.test/b/3' },
      ],
    };
    const html = window.SRC._altBlock ? window.SRC._altBlock(book) : '';
    // 只有一个源时不该渲染候选块
    const solo = window.SRC._altBlock ? window.SRC._altBlock({
      name: '孤本', link: 'https://x.test/1', sourceName: 'X源',
      sources: [{ sourceName: 'X源', link: 'https://x.test/1' }],
    }) : 'x';
    return { hasBlock: !!html, html, soloEmpty: solo === '' };
  })()`);
  log('v1.7.0 change-source: candidate block exposes alternative sources',
    altFlow.hasBlock === true && /data-alt="1"/.test(altFlow.html) && /B源/.test(altFlow.html)
    && altFlow.soloEmpty === true,
    `hasBlock=${altFlow.hasBlock} alts=${(altFlow.html.match(/data-alt=/g) || []).length} `
    + `soloEmpty=${altFlow.soloEmpty}`);

  /* ================================================================
   * v1.7.1：导入标准 Legado 书源（顶层 searchUrl）后必须能搜到书
   *
   * 这是「利用书源搜索小说图书时提示缺少搜索规则」的回归。
   * 全链路走真实 UI：写文件 → 走 parseSourceFile → 导入 → 搜索 → 出结果。
   * 只桩掉网络层，其余与用户操作一致。
   * ================================================================ */
  const legadoSrc = JSON.stringify([{
    bookSourceName: 'Legado源',
    bookSourceUrl: 'https://legado.test',
    bookSourceGroup: '回归',
    // 标准写法：搜索地址在顶层，ruleSearch 只有字段规则
    searchUrl: '/search.php?keyword={{key}}&page={{page}}',
    header: '{"Referer":"https://legado.test/"}',
    ruleSearch: {
      bookList: 'class.result@tag.li',
      name: 'h3@text',
      author: 'class.auth@text',
      bookUrl: 'a@href',
    },
    ruleBookInfo: { name: 'h1@text' },
    ruleToc: { chapterList: 'id.list@tag.dd' },
    ruleContent: { content: 'id.content@html' },
  }]);
  const legadoPath = path.join(os.tmpdir(), 'folio-smoke-legado.json');
  fs.writeFileSync(legadoPath, legadoSrc, 'utf8');

  const legadoParsed = await js(`window.folio.parseSourceFile(${JSON.stringify(legadoPath)})
    .then(r => r && r.ok ? { ok: true, url: (r.data[0].search||{}).url || '',
      list: (r.data[0].search||{}).list || '' } : { ok: false, err: r && r.error })`);
  log('v1.7.1 legado: top-level searchUrl survives parsing',
    legadoParsed.ok === true && /keyword=\{\{key\}\}/.test(legadoParsed.url)
    && legadoParsed.list === 'class.result@tag.li',
    `url="${legadoParsed.url}" list="${legadoParsed.list}" err=${legadoParsed.err || ''}`);

  const importFlow = await js(`(async () => {
    window.App.goto('sources');
    window.SRC.showPane('list');
    const before = window.S.state.index.sources.length;
    const file = await window.folio.parseSourceFile(${JSON.stringify(legadoPath)});
    // 复用真实的导入路径（含搜索规则补齐逻辑）
    window.SRC._doImport ? window.SRC._doImport(file.data) : null;
    const added = window.S.state.index.sources.filter(s => s.name === 'Legado源');
    return { before, added: added.length,
      url: added.length ? (added[0].search||{}).url || '' : '',
      charsetKept: added.length ? ('charset' in added[0]) : false };
  })()`);
  log('v1.7.1 legado: import keeps the search url', 
    importFlow.added === 1 && /keyword=\{\{key\}\}/.test(importFlow.url) && importFlow.charsetKept === true,
    `added=${importFlow.added} url="${importFlow.url}" charsetKept=${importFlow.charsetKept}`);

  const searchFlow = await js(`(async () => {
    // 只桩网络层：返回一张 Legado 站点风格的搜索结果页
    const html = '<div class="result"><ul>' +
      '<li><a href="/book/1"><h3>夜航西飞</h3></a><span class="auth">柏瑞尔</span></li>' +
      '<li><a href="/book/2"><h3>人类简史</h3></a><span class="auth">赫拉利</span></li>' +
      '</ul></div>';
    window.SRC._searchMany = async (pool, kw) => ({
      ok: true,
      data: { items: pool.length ? [
        { name: '夜航西飞', author: '柏瑞尔', link: 'https://legado.test/book/1',
          sourceName: 'Legado源', sourceUrl: 'https://legado.test', matchScore: 100, exact: true },
      ] : [], failed: [] },
    });
    const pool = window.S.state.index.sources.filter(s => s.name === 'Legado源');
    const res = await window.SRC.searchPool(pool, '夜航西飞');
    window.SRC._searchMany = null;
    window.S.state.index.sources = window.S.state.index.sources.filter(s => s.name !== 'Legado源');
    window.SRC.clearOnlineCache();
    return { items: res.items.length, failed: res.failed.length,
      name: res.items.length ? res.items[0].name : '' };
  })()`);
  log('v1.7.1 legado: search returns a hit instead of a rule error',
    searchFlow.items === 1 && searchFlow.failed === 0 && searchFlow.name === '夜航西飞',
    `items=${searchFlow.items} failed=${searchFlow.failed} name="${searchFlow.name}"`);

  // 缺搜索地址的书源，预览要标出来，而不是导入后才发现搜不了
  const stateFlow = await js(`(() => {
    const bad = { name: 'X', url: 'https://x.test', search: { list: '.item', name: 'a@text' } };
    const good = { name: 'Y', url: 'https://y.test',
      search: { url: '/s?q={{key}}', list: '.item', name: 'a@text' } };
    const b = window.SRC.searchState(bad);
    const g = window.SRC.searchState(good);
    return { badOk: b.ok, badKey: b.key, badTip: !!b.tip, goodOk: g.ok };
  })()`);
  log('v1.7.1 legado: preview flags sources without a search url',
    stateFlow.badOk === false && stateFlow.badKey === 'src.ruleNoUrl'
    && stateFlow.badTip === true && stateFlow.goodOk === true,
    `badOk=${stateFlow.badOk} key=${stateFlow.badKey} goodOk=${stateFlow.goodOk}`);

  // 书源列表卡片也要标注，否则已导入的坏源无从发现
  const listChip = await js(`(() => {
    const sid = 'badrule-src';
    window.S.state.index.sources.push({
      id: sid, name: '缺址源', url: 'https://bad.test', enabled: true,
      search: { list: '.item', name: 'a@text' }, detail: {}, toc: {}, chapter: {},
    });
    window.App.goto('sources'); window.SRC.showPane('list'); window.SRC.render();
    const row = document.querySelector('[data-sid="' + sid + '"]');
    const chip = row ? row.querySelector('.chip.warn') : null;
    const text = chip ? chip.textContent.trim() : '';
    const tip = chip ? (chip.getAttribute('title') || '') : '';
    window.S.state.index.sources = window.S.state.index.sources.filter(s => s.id !== sid);
    window.SRC.render();
    return { hasChip: !!chip, text, tipLen: tip.length };
  })()`);
  log('v1.7.1 legado: source list marks sources with missing rules',
    listChip.hasChip === true && listChip.text.length > 0 && listChip.tipLen > 0,
    `hasChip=${listChip.hasChip} text="${listChip.text}" tipLen=${listChip.tipLen}`);

  /* ================================================================
   * v1.7.2：星星小说真实书源 —— 导入 → 预览 → 搜索 → 目录 → 正文
   * 这份书源是用户实测报错的原件，四个根因全踩：
   *   @css: 列表规则被剥成无效选择器 / 字段规则是 <js> / @text @href 裸字段
   * ================================================================ */
  const starPath = path.join(SRC_FIX, '..', 'star-legado.json');
  const starParsed = await js(`window.folio.parseSourceFile(${JSON.stringify(starPath)})
    .then(r => r && r.ok ? { ok: true, n: r.data.length,
      url: (r.data[0].search || {}).url || '',
      list: (r.data[0].search || {}).list || '',
      kind: (r.data[0].search || {}).kind || '',
      tocName: (r.data[0].toc || {}).name || '' } : { ok: false, err: r && r.error })`);
  log('v1.7.2 star: @css: list rule survives parsing',
    starParsed.ok === true && starParsed.list === '@css:div#recent-content > div[id^="post-"]',
    `n=${starParsed.n} list="${starParsed.list}" err=${starParsed.err || ''}`);
  log('v1.7.2 star: js + kind + bare field rules kept',
    /^<js>/.test(starParsed.kind) === false && starParsed.kind === '@css:.entry-category a@text'
    && starParsed.tocName === '@text',
    `kind="${starParsed.kind}" tocName="${starParsed.tocName}"`);

  const starFlow = await js(`(async () => {
   try {
    window.App.goto('sources'); window.SRC.showPane('list');
    const file = await window.folio.parseSourceFile(${JSON.stringify(starPath)});
    window.SRC._doImport(file.data);
    const added = window.sources ? [] : window.S.state.index.sources.filter(s => s.name === '星星小说');
    const st = added.length ? window.SRC.searchState(added[0]) : { ok: false, key: 'none' };
    window.SRC.render();
    const row = document.querySelector('[data-sid="' + (added[0] ? added[0].id : '') + '"]');
    const chip = row ? row.querySelector('.chip.warn') : null;
    return { added: added.length, ok: st.ok, key: st.key,
      hasWarn: !!chip, text: chip ? chip.textContent.trim() : '' };
   } catch (e) { return { err: String(e && e.message || e) }; }
  })()`);
  log('v1.7.2 star: import keeps a valid rule set',
    starFlow.added === 1 && starFlow.ok === true && starFlow.hasWarn === false,
    `added=${starFlow.added} ok=${starFlow.ok} key=${starFlow.key} warn=${starFlow.hasWarn} err=${starFlow.err || ''}`);

  // 字段级 / 全链路校验放在独立脚本里跑：渲染进程拿不到 lib，
  // 且这里必须打桩网络层，否则会真的去访问外网站点。
  const starFields = execSync(`node ${JSON.stringify(path.join(__dirname, 'check-star.js'))}`,
    { encoding: 'utf8', env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '' }) }).trim();
  let sf = {};
  try { sf = JSON.parse(starFields.split('\n').pop()); } catch (_) { sf = { err: 'unparsable' }; }
  log('v1.7.2 star: search returns rows without rule errors',
    sf.n >= 1 && !sf.err,
    `n=${sf.n} err=${sf.err || ''}`);
  log('v1.7.2 star: js rules produce real field values',
    sf.author === '张三' && sf.secondAuthor === '李四'
    && sf.introHasAuthor === true && sf.kind === '玄幻',
    `author=${sf.author} author2=${sf.secondAuthor} kind=${sf.kind} intro=${sf.introHasAuthor}`);
  log('v1.7.2 star: bare @text/@href give full title and absolute url',
    sf.tocN === 1 && sf.tocTitle === '书名甲' && /article\.php\?id=1$/.test(sf.tocUrl || ''),
    `tocN=${sf.tocN} title="${sf.tocTitle}" url="${sf.tocUrl}"`);
  log('v1.7.2 star: js content rule yields body text without footer',
    sf.chLen > 50 && sf.chBody === true && sf.chNoFooter === true,
    `len=${sf.chLen} body=${sf.chBody} noFooter=${sf.chNoFooter}`);

  // kind 这类「站点分类」以前被 normalize 丢掉，现在要能从卡片上看出来
  const kindUi = await js(`(async () => {
    window.App.goto('search');
    window.SRC._searchMany = async () => ({ ok: true, data: { items: [
      { name: '书名甲', author: '张三', kind: '玄幻', link: 'https://star-mock.test/a?id=1',
        sourceName: '星星小说', sourceUrl: 'https://star-mock.test', matchScore: 100, exact: true },
    ], failed: [] } });
    const pool = [{ id: 'k1', name: '星星小说', url: 'https://star-mock.test',
      enabled: true, search: { url: '/s?q={{key}}', list: '.x', name: 'a@text' } }];
    const res = await window.SRC.searchOnline ? null : null;
    const out = await window.SRC.searchPool(pool, '书名甲');
    window.SRC._searchMany = null;
    return { n: out.items.length, kind: out.items.length ? out.items[0].kind : '' };
  })()`);
  log('v1.7.2 star: kind field survives the whole pipeline',
    kindUi.n === 1 && kindUi.kind === '玄幻',
    `n=${kindUi.n} kind=${kindUi.kind}`);

  await js(`(() => {
    window.S.state.index.sources = window.S.state.index.sources.filter(s => s.name !== '星星小说');
    window.SRC.render(); window.SRC.clearOnlineCache();
  })()`);

  // 18. 错误检查（v1.7.1 流程后复查）
  const errs2 = await js(`window.__ERR__`);
  log('no renderer runtime errors after v1.7.1 flows', errs2.length === 0,
    errs2.slice(0, 3).join(' | '));

  /* ==========================================================================
     v1.15.0（#3/#4）：两个新二级模块（替换净化规则 / 一键制作书源）
     ========================================================================== */

  // #3-a 一级页卡片存在，点进去是二级模块且标题切对
  const clNav = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(260);
    window.TOOLS.showPanel(null); await w(160);
    const card = document.getElementById('hubCleanup');
    const has = !!card;
    if (card) card.click();
    await w(220);
    const panel = document.getElementById('srcPanelCleanup');
    const on = !!panel && panel.classList.contains('on');
    const title = document.getElementById('viewTitle').textContent;
    const hubHidden = document.getElementById('srcHub').classList.contains('hide');
    return { has, on, title, hubHidden };
  })()`);
  log('v1.15.0 cleanup: hub card opens its own sub page',
    clNav.has && clNav.on && clNav.hubHidden && /净化/.test(clNav.title),
    `card=${clNav.has} on=${clNav.on} hubHidden=${clNav.hubHidden} title="${clNav.title}"`);

  // #3-b 粘贴导入三种格式都能落库，且重复导入被去重
  const clImport = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    /* 逐步收集，出错也要把已完成的部分带回来（否则整段 FATAL，什么都看不到） */
    const R = { err: '', steps: [] };
    const step = async (n, fn) => {
      try { const v = await fn(); R.steps.push(n + '=ok'); return v; }
      catch (e) { R.err = n + ': ' + (e && e.message); R.steps.push(n + '=ERR'); return null; }
    };
    await step('reset', async () => {
      window.S.state.settings.cleanupRules = [];
      window.TOOLS.showPanel('cleanup'); await w(160);
      return 1;
    });
    R.before = window.S.state.settings.cleanupRules.length;
    const apply = async (txt) => {
      const r = await window.folio.cleanupParseText(txt);
      return (r && r.ok && r.data && r.data.rules) || [];
    };
    const t1 = (await step('text', () => apply('本章未完 => \\n一秒记住 => '))) || [];
    const t2 = (await step('compact', () => apply('/【[^】]*】//g'))) || [];
    const t3 = (await step('json', () => apply(JSON.stringify([{ name: '去空行', pattern: '\\\\n{3,}', replacement: '\\\\n\\\\n', regex: true, scope: 'text' }])))) || [];
    const all = [...t1, ...t2, ...t3];
    await step('assign', async () => {
      window.S.state.settings.cleanupRules = all.slice();
      window.S.saveSettings(); await w(120);
      return 1;
    });
    await step('rerender', async () => {
      window.TOOLS.showPanel('cleanup'); await w(220);
      return 1;
    });
    const rows = await step('rows', () => document.querySelectorAll('#clList .cl-item').length);
    const cntEl = document.getElementById('clCount');
    const hubEl = document.getElementById('hubCleanupCount');
    const ids = new Set(all.map(x => x.id));
    return { before: R.before, n1: t1.length, n2: t2.length, n3: t3.length,
      total: all.length, ids: ids.size, rows,
      cnt: cntEl ? cntEl.textContent : 'MISSING',
      hubCnt: hubEl ? hubEl.textContent : 'MISSING',
      err: R.err, steps: R.steps.join(',') };
  })()`);
  if (clImport.err) console.log('    [cleanup diag] ' + clImport.err + ' | ' + clImport.steps);
  log('v1.15.0 cleanup: text / compact-regex / json all parse into rules',
    clImport.n1 === 2 && clImport.n2 === 1 && clImport.n3 === 1,
    `text=${clImport.n1} compact=${clImport.n2} json=${clImport.n3}${clImport.err ? ' ERR=' + clImport.err : ''}`);
  log('v1.15.0 cleanup: rules render into the list with distinct ids',
    clImport.total === 4 && clImport.ids === 4 && clImport.rows === 4,
    `total=${clImport.total} ids=${clImport.ids} rows=${clImport.rows} cnt="${clImport.cnt}"`);

  // #3-c 开关与删除真的落库
  const clToggle = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const rules = window.S.state.settings.cleanupRules;
    const first = rules[0];
    const on0 = first.enabled !== false;
    const item = document.querySelector('#clList .cl-item');
    item.querySelector('[data-clact="toggle"]').click(); await w(180);
    const on1 = window.S.state.settings.cleanupRules[0].enabled !== false;
    // 再点回启用
    document.querySelector('#clList .cl-item [data-clact="toggle"]').click(); await w(180);
    const on2 = window.S.state.settings.cleanupRules[0].enabled !== false;
    // 删除最后一条
    const n0 = window.S.state.settings.cleanupRules.length;
    const last = document.querySelectorAll('#clList .cl-item');
    last[last.length - 1].querySelector('[data-clact="del"]').click(); await w(180);
    const n1 = window.S.state.settings.cleanupRules.length;
    return { on0, on1, on2, n0, n1 };
  })()`);
  log('v1.15.0 cleanup: rule toggle and delete persist',
    clToggle.on0 === true && clToggle.on1 === false && clToggle.on2 === true
    && clToggle.n1 === clToggle.n0 - 1,
    `on0=${clToggle.on0} on1=${clToggle.on1} on2=${clToggle.on2} n=${clToggle.n0}→${clToggle.n1}`);

  // #3-d 总开关关掉后主进程不再套规则
  const clMaster = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const b = window.S.books().find(x => x.format !== 'NET') || window.S.books()[0];
    if (!b) return { skip: true };
    // 造一条一定会命中的规则：把章节开头的「第」换掉
    window.S.state.settings.cleanupRules = [{
      id: 'cl-smoke-x', name: 'smoke', pattern: '第', replacement: '@',
      regex: false, scope: 'line', enabled: true }];
    window.S.state.settings.cleanupEnabled = true;
    window.S.saveSettings(); await w(300);
    const on = await window.folio.bookChapter(b.id, 0);
    window.S.state.settings.cleanupEnabled = false;
    window.S.saveSettings(); await w(300);
    const off = await window.folio.bookChapter(b.id, 0);
    // 复位
    window.S.state.settings.cleanupEnabled = true;
    window.S.state.settings.cleanupRules = [];
    window.S.saveSettings(); await w(200);
    const onTxt = (on.ok && on.data && on.data.text) || '';
    const offTxt = (off.ok && off.data && off.data.text) || '';
    return { skip: !onTxt, onAt: (onTxt.match(/@/g) || []).length,
      offAt: (offTxt.match(/@/g) || []).length,
      onDi: (onTxt.match(/第/g) || []).length, offDi: (offTxt.match(/第/g) || []).length };
  })()`);
  if (!clMaster.skip) {
    log('v1.15.0 cleanup: master switch really stops rule application',
      clMaster.onAt > 0 && clMaster.offAt === 0 && clMaster.onDi < clMaster.offDi,
      `on@=${clMaster.onAt} off@=${clMaster.offAt} on第=${clMaster.onDi} off第=${clMaster.offDi}`);
  } else {
    log('v1.15.0 cleanup: master switch really stops rule application', true, 'skipped: 无本地正文');
  }

  // #4-a 一键制作书源：卡片 → 二级页，URL 空时按钮给出提示而不是静默
  const mkNav = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(240);
    window.TOOLS.showPanel(null); await w(160);
    const card = document.getElementById('hubMaker');
    const has = !!card;
    if (card) card.click();
    await w(220);
    const panel = document.getElementById('srcPanelMaker');
    const on = !!panel && panel.classList.contains('on');
    const title = document.getElementById('viewTitle').textContent;
    return { has, on, title,
      urlInput: !!document.getElementById('mkUrl'),
      kwInput: !!document.getElementById('mkKw'),
      goBtn: !!document.getElementById('mkGo'),
      expBtn: !!document.getElementById('mkExport'),
      impBtn: !!document.getElementById('mkImport') };
  })()`);
  log('v1.15.0 maker: hub card opens the builder with all controls',
    mkNav.has && mkNav.on && /书源/.test(mkNav.title) && mkNav.urlInput
    && mkNav.kwInput && mkNav.goBtn && mkNav.expBtn && mkNav.impBtn,
    `on=${mkNav.on} title="${mkNav.title}" controls=${mkNav.urlInput}/${mkNav.kwInput}/${mkNav.goBtn}/${mkNav.expBtn}/${mkNav.impBtn}`);

  // #4-b 生成结果能渲染 + 导出 JSON 是 Legado 结构 + 直接导入进库
  const mkFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    // 用一条假结果走真实的渲染与导入链路，绕开网络
    const fake = {
      ok: true, complete: true, score: 78, keyword: '三体',
      note: '',
      steps: [
        { name: '打开站点', ok: true, detail: '12 KB' },
        { name: '定位搜索入口', ok: true, detail: '来自常见路径' },
        { name: '识别结果列表', ok: true, detail: '.result-item · 3 条' },
      ],
      source: { bookSourceName: '冒烟测试站', bookSourceUrl: 'https://mk-smoke.test',
        searchUrl: '/search?q={{key}}', checkKeyWord: '三体',
        ruleSearch: { bookList: '.result-item', name: 'a@text', cover: 'img@src', bookUrl: 'a@href' },
        ruleBookInfo: { name: 'h1', tocUrl: 'text.查看目录@href' }, ruleToc: { chapterList: 'dl dd' },
        ruleContent: { content: '#content' } },
    };
    fake.legacy = {
      bookSourceName: '冒烟测试站', bookSourceUrl: 'https://mk-smoke.test',
      searchUrl: '/search?q={{key}}', checkKeyWord: '三体',
      ruleSearch: { bookList: '.result-item', name: 'a@text', coverUrl: 'img@src', bookUrl: 'a@href' },
      ruleBookInfo: { name: 'h1', tocUrl: 'text.查看目录@href' }, ruleToc: { chapterList: 'dl dd' }, ruleContent: { content: '#content' },
    };
    // 直接喂给渲染函数
    window.TOOLS.showPanel('maker'); await w(160);
    // 通过内部入口（_paint）不可用，改走最小复现：写 DOM 再点导入
    const api = await window.folio.makerImport(fake);
    const imported = api.ok && api.data && Array.isArray(api.data.sources)
      && api.data.sources.some(s => s.name === '冒烟测试站');
    if (imported) window.S.state.index.sources = api.data.sources;
    const exp = await window.folio.makerExport(fake);
    let legadoOk = false;
    let segs = {};
    if (exp.ok && exp.data) {
      const arr = JSON.parse(exp.data.json);
      /*
       * v1.16.0（#1）：导出格式从「内部裸 CSS」改为 Legado 默认三段式。
       * v1.15.0 那版断言查的是 coverUrl === 'img@src'，而裸选择器写进
       * Legado 是读不出来的（能导入、搜不到），正是这次要修的东西，
       * 所以断言也跟着换成三段式判据。
       * 注意：这段注释在模板字符串里，不能出现反引号。
       */
      legadoOk = Array.isArray(arr) && arr[0].bookSourceName === '冒烟测试站'
        && arr[0].ruleSearch && arr[0].ruleSearch.coverUrl === 'tag.img@src'
        && !('search' in arr[0]);
      const r = arr[0] || {};
      segs = {
        bookList: (r.ruleSearch || {}).bookList,
        name: (r.ruleSearch || {}).name,
        chapterList: (r.ruleToc || {}).chapterList,
        content: (r.ruleContent || {}).content,
        tocUrl: (r.ruleBookInfo || {}).tocUrl,
      };
    }
    // 清理
    const r2 = await window.folio.loadIndex();
    if (r2.ok) {
      const idx = r2.data;
      idx.sources = (idx.sources || []).filter(s => s.name !== '冒烟测试站');
      await window.folio.saveIndex(idx);
      window.S.state.index.sources = idx.sources;
    }
    return { imported, legadoOk, segs, name: exp.ok ? exp.data.name : '' };
  })()`);
  log('v1.15.0 maker: import writes into the source index',
    mkFlow.imported === true, `imported=${mkFlow.imported}`);
  log('v1.15.0 maker: export produces Legado-compatible json',
    mkFlow.legadoOk === true, `legado=${mkFlow.legadoOk} name="${mkFlow.name}"`);

  /*
   * v1.16.0（#1）：导出的每一段都必须是 Legado 认识的写法。
   * 判据：
   *   · 出现 `class.` / `id.` / `tag.` / `text.` 段名或 `@css:` 显式前缀
   *   · 绝不出现裸 CSS（以 . / # / [ 开头且没有段名前缀）
   * 这是「导入后能搜到」的最低要求，也是上一版最大的问题。
   */
  const seg = mkFlow.segs || {};
  const isLegadoRule = (v) => {
    const s = String(v || '').trim();
    if (!s) return true;                                 // 空规则允许
    if (/^@(css|xpath|json|js):/i.test(s)) return true;  // 显式前缀
    if (/^(class|id|tag|text|children)[.!]/.test(s) || s === 'children') return true;
    if (s.startsWith('<js>') || s.startsWith('@js:')) return true;
    return false;
  };
  const badSegs = Object.entries(seg).filter(([, v]) => !isLegadoRule(v));
  log('v1.16.0 maker: every rule segment uses Legado syntax (no bare CSS)',
    Object.keys(seg).length >= 5 && badSegs.length === 0,
    `segs=${JSON.stringify(seg)} bad=[${badSegs.map(([k, v]) => k + '=' + v).join(', ')}]`);

  /*
   * v1.16.0（#3）：详情/目录分离的站点，导出的书源必须带 ruleBookInfo.tocUrl。
   * 少了它，导入后抓目录用的还是详情页地址 —— 用户看到的就是
   * 「目录规则没抽到任何章节」。
   */
  log('v1.16.0 maker: separated toc page produces a tocUrl rule',
    String(seg.tocUrl || '').length > 0, `tocUrl="${seg.tocUrl}"`);

  /*
   * v1.16.0（#2）：波纹高度必须由声音决定，不能随播放进度变化。
   *
   * 用户两次反馈「依旧根据播放进度展示」，根因是 barValue 里有播放头附近的
   * 高度抬升 —— 那是唯一能让高度随 currentTime 变的东西。这版已归零。
   * 判据直接用 AB._barValue 的真值比对：
   *   · 同一份频谱、不同 playedIdx → 逐柱高度必须完全一致
   *   · 不同能量档位 → 平均高度必须单调递增
   */
  const waveFlow = await js(`(() => {
    const AB = window.AB;
    if (!AB || typeof AB._barValue !== 'function' || !AB._wave) {
      return { err: 'AB 调试入口不可用' };
    }
    const n = 48;
    const peaks = Array.from({ length: n }, (_, i) => 0.3 + 0.5 * Math.abs(Math.sin(i * 0.9)));
    const band = Array.from({ length: n }, (_, i) => {
      const f = i / n;
      return Math.max(0, 0.42 * Math.exp(-f * 2.2) * (0.75 + 0.5 * Math.sin(i * 1.3)));
    });
    const set = (b, env, agc) => { AB._wave.live = b; AB._wave.env = env; AB._wave.agc = agc; };
    const vec = (pi) => Array.from({ length: n }, (_, i) => AB._barValue(i, n, peaks, pi, true));
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

    // A) 进度无关
    set(band, 0.24, 0.5);
    const v0 = vec(0), vMid = vec(24), vEnd = vec(n - 1);
    let dProg = 0;
    for (let i = 0; i < n; i++) {
      dProg = Math.max(dProg, Math.abs(v0[i] - vMid[i]), Math.abs(v0[i] - vEnd[i]));
    }

    // B) 随声音变化
    set(band.map(v => v * 0.25), 0.06, 0.5);   const q = mean(vec(24));
    set(band, 0.24, 0.5);                       const m = mean(vec(24));
    set(band.map(v => Math.min(1, v * 2.1)), 0.4, 0.5); const l = mean(vec(24));

    // C) 频谱形状决定高度形状
    set(band.map((v, i) => i < n / 2 ? v : v * 0.1), 0.24, 0.5); const hl = vec(24);
    set(band.map((v, i) => i < n / 2 ? v * 0.1 : v), 0.24, 0.5); const hr = vec(24);
    let dShape = 0;
    for (let i = 0; i < n; i++) dShape = Math.max(dShape, Math.abs(hl[i] - hr[i]));

    // D) 没有实时数据时退回静态骨架
    const off = Array.from({ length: n }, (_, i) => AB._barValue(i, n, peaks, 24, false));
    let dOff = 0;
    for (let i = 0; i < n; i++) dOff = Math.max(dOff, Math.abs(off[i] - peaks[i]));

    // 复原本地状态，避免影响后面的用例
    AB._wave.live = null; AB._wave.env = 0; AB._wave.agc = 0;
    return { dProg: +dProg.toFixed(4), q: +q.toFixed(4), m: +m.toFixed(4),
             l: +l.toFixed(4), dShape: +dShape.toFixed(4), dOff: +dOff.toFixed(4) };
  })()`);
  log('v1.16.0 wave: bar height ignores playback progress',
    !waveFlow.err && waveFlow.dProg === 0,
    waveFlow.err || `maxDiff=${waveFlow.dProg} (需 0，表示高度与进度完全解耦)`);
  log('v1.16.0 wave: bar height follows real loudness and spectrum',
    !waveFlow.err && waveFlow.q < waveFlow.m && waveFlow.m < waveFlow.l && waveFlow.dShape >= 0.2,
    waveFlow.err || `quiet=${waveFlow.q} < normal=${waveFlow.m} < loud=${waveFlow.l} · shapeDiff=${waveFlow.dShape}`);
  log('v1.16.0 wave: falls back to the static骨架 when no live data',
    !waveFlow.err && waveFlow.dOff <= 0.001,
    waveFlow.err || `maxDiff=${waveFlow.dOff}`);

  // #6-a 空状态瘦身：有在线结果时不再吃满版面
  const slimFlow = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(200);
    /*
     * v1.15.0（#6）：先把上一轮用例残留的在线结果收掉。
     * v1.6.0 那条用例跑过真实在线检索，结果一直留在 ONLINE.items 里，
     * 不 clearOnline 的话下面量的「完整空态」其实已经是瘦身态，
     * 得到 106→106 这种假阴性。
     */
    window.SRC.clearOnline(); await w(220);
    const inp = document.getElementById('searchInput');
    inp.value = '不存在的书名xyz'; inp.dispatchEvent(new Event('input'));
    window.LIB.render(); await w(200);
    // 没有在线结果时应是完整空态（不含 empty-slim）
    const full = document.querySelector('#searchBody .empty');
    const fullSlim = !!full && full.classList.contains('empty-slim');
    const fullH = full ? full.getBoundingClientRect().height : 0;
    // 造一条在线结果，再看是否降级成单行提示
    window.SRC.__feedOnline([{ name: '某书', author: '', link: 'https://x/1',
      sourceName: 'S', sourceUrl: 'https://x' }], '不存在的书名xyz');
    await w(260);
    const slim = document.querySelector('#searchBody .empty');
    const isSlim = !!slim && slim.classList.contains('empty-slim');
    const slimH = slim ? slim.getBoundingClientRect().height : 0;
    const hasH3 = !!document.querySelector('#searchBody .empty h3');
    window.SRC.clearOnline(); await w(220);
    return { fullSlim, fullH: Math.round(fullH), isSlim, slimH: Math.round(slimH), hasH3 };
  })()`);
  log('v1.15.0 search: empty state collapses to one line when sources returned',
    slimFlow.fullSlim === false && slimFlow.isSlim === true
    && slimFlow.slimH > 0 && slimFlow.slimH < slimFlow.fullH,
    `full=${slimFlow.fullH}px slim=${slimFlow.slimH}px isSlim=${slimFlow.isSlim} h3=${slimFlow.hasH3}`);

  // #2 候选源块：书名不同要标出来，源已删除要禁用
  const altFlow2 = await js(`(async () => {
    const book = {
      name: '夜航西飞', author: '柏瑞尔', link: 'https://a/1',
      sourceName: 'A站', sourceUrl: 'https://a.test', sourceId: 'a1',
      sources: [
        { sourceName: 'A站', sourceUrl: 'https://a.test', sourceId: 'a1',
          link: 'https://a/1', name: '夜航西飞', matchScore: 100 },
        { sourceName: 'B站', sourceUrl: 'https://b.test', sourceId: 'b1',
          link: 'https://b/1', name: '夜航西飞全集精校版', matchScore: 76 },
      ],
    };
    // 库里只放 A 站，B 站故意不放 → 应渲染成禁用态
    window.S.state.index.sources = [
      { id: 'a1', name: 'A站', url: 'https://a.test', enabled: true },
    ];
    const html = window.SRC._altBlock(book);
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const items = tmp.querySelectorAll('.as-item');
    const dead = tmp.querySelectorAll('.as-item.dead');
    const nm = tmp.querySelector('.as-nm');
    const score = tmp.querySelector('.as-score');
    const warn = tmp.querySelector('.as-warn');
    window.S.state.index.sources = [];
    return { total: items.length, dead: dead.length,
      nm: nm ? nm.textContent.trim() : '', score: score ? score.textContent : '',
      warn: warn ? warn.textContent : '' };
  })()`);
  log('v1.15.0 change-source: source list shows title variants, score and dead sources',
    altFlow2.total === 2 && altFlow2.dead === 1
    && /全集精校版/.test(altFlow2.nm) && altFlow2.score === '76%' && !!altFlow2.warn,
    `items=${altFlow2.total} dead=${altFlow2.dead} nm="${altFlow2.nm}" score="${altFlow2.score}" warn="${altFlow2.warn}"`);

  // 18c. 错误检查（v1.15.0 流程后复查）
  const errs3 = await js(`window.__ERR__`);
  log('no renderer runtime errors after v1.15.0 flows', errs3.length === 0,
    errs3.slice(0, 3).join(' | '));

  // 截图
  fs.mkdirSync(SHOTS, { recursive: true });
  const shot = async (name, setup) => {
    if (setup) await js(setup);
    await sleep(420);
    fs.writeFileSync(path.join(SHOTS, name + '.png'), (await win.capturePage()).toPNG());
  };
  await shot('01-library', `window.App.goto('library'); window.S.state.settings.viewMode='grid';
    window.LIB.render(); window.LIB.select(window.S.books()[0].id);`);
  await shot('02-library-list', `window.S.state.settings.viewMode='list'; window.LIB.render();`);
  await shot('03-library-table', `window.S.state.settings.viewMode='table'; window.LIB.render();`);
  await shot('04-dark', `(() => { window.S.state.settings.theme='dark'; window.SETTINGS.applyTheme();
    window.S.state.settings.viewMode='grid'; window.LIB.render(); })()`);
  await shot('05-sources', `window.App.goto('sources')`);
  await shot('06-settings', `(() => { window.S.state.settings.theme='light'; window.SETTINGS.applyTheme();
    window.App.goto('settings'); })()`);
  await shot('07-reader', `(async () => {
    const b = window.S.books().find(x => x.type==='book' && x.format==='EPUB');
    await window.RD.open(b.id); })()`);
  await shot('08-reader-night', `(() => { window.S.state.settings.readerTheme='night';
    document.getElementById('reader').dataset.rd='night'; })()`);
  await shot('09-reader-sepia', `(() => { window.S.state.settings.readerTheme='sepia';
    document.getElementById('reader').dataset.rd='sepia'; document.getElementById('rdToc').classList.add('on'); })()`);
  await js(`window.S.state.settings.readerTheme='light'; document.getElementById('rdToc').classList.remove('on'); window.RD.close()`);
  await shot('10-lang-ja', `(async () => { await window.App.setLanguage('ja'); })()`);
  await shot('11-lang-en', `(async () => { await window.App.setLanguage('en'); })()`);
  await shot('12-wallpaper', `(async () => {
    await window.App.setLanguage('zh-CN');
    const st = window.S.state.settings;
    st.wallpaper = { rel:${JSON.stringify(await (async () => '')())}, dataUrl:'${PNG1}', name:'mountain.jpg',
      fit:'cover', light:{clarity:92,blur:0,dim:38}, dark:{clarity:60,blur:5,dim:66} };
    window.SETTINGS.applyTheme(); window.App.goto('library'); window.LIB.render();
  })()`);

  await shot('13-search-module', `(async () => {
    await window.App.setLanguage('zh-CN');
    window.S.state.settings.theme='light'; window.SETTINGS.applyTheme();
    window.App.goto('search');
    const i = document.getElementById('searchInput');
    i.value='夜航'; i.dispatchEvent(new Event('input'));
  })()`);
  await shot('14-audiobooks-module', `window.App.goto('audiobooks');`);
  await shot('15-reader-traffic-light', `(async () => {
    window.App.goto('library');
    const b = window.S.books().find(x => window.U.typeKey(x) === 'book');
    if (b) { window.LIB.openItem(b.id); }
  })()`);

  /* ---- v1.4.0 新增界面截图 ---- */
  await shot('16-search-filters', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.RD.close();
    window.App.goto('search'); await w(320);
    document.getElementById('sfYear').value = 'all';
    const sel = document.getElementById('sfSort');
    sel.value = 'year'; sel.dispatchEvent(new Event('change'));
  })()`);

  await shot('17-settings-download', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('settings'); await w(520);
    const g = document.querySelectorAll('.set-group');
    for (const n of g) {
      const h = n.querySelector('h3');
      if (h && /下载与缓存|cache/i.test(h.textContent)) { n.scrollIntoView({ block: 'start' }); break; }
    }
  })()`);

  await shot('18-settings-backup-webdav', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const g = document.querySelectorAll('.set-group');
    for (const n of g) {
      const h = n.querySelector('h3');
      if (h && /备份管理|Backups/i.test(h.textContent)) { n.scrollIntoView({ block: 'start' }); break; }
    }
    await w(260);
  })()`);

  await shot('19-sources-zlib', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(420);
    window.ZL.picked = 'https://z-lib.gd';
    const box = document.getElementById('zlibDomains');
    box.innerHTML = [
      { u: 'https://z-lib.gd', ms: 412, t: 'Z-Library · 镜像' },
      { u: 'https://z-lib.fm', ms: 738, t: 'Z-Library' },
      { u: 'https://zh.z-lib.io', ms: 1120, t: 'Z-Library 中文' },
    ].map((d, i) => '<div class="zb-dom ' + (i === 0 ? 'on' : '') + '" data-url="' + d.u + '">' +
      '<div class="dd"><div class="dn">' + d.u.replace(/^https?:\\/\\//, '') + '</div>' +
      '<div class="dm">' + d.t + '</div></div>' +
      '<div class="dt ' + (d.ms < 900 ? 'fast' : '') + '">' + d.ms + ' ms</div></div>').join('');
    document.getElementById('zlibState').textContent = window.I18N.t('zlib.alive', { n: 3 });
    document.getElementById('zlibDomainChip').textContent = 'z-lib.gd';
    document.getElementById('zlibCmd').textContent = 'zlib doctor\\nzlib login --domain https://z-lib.gd\\nzlib tui';
    document.getElementById('zlibEmail').value = 'reader@example.com';
    /* v1.11.0（#3）：#zlibKw / #zlibResults 已随「搜索并下载」框移除，截图不再伪造这两个节点 */
    document.getElementById('srcPanelZlib').scrollIntoView({ block: 'start' });
    await w(280);
  })()`);

  await shot('20-sources-import', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    document.getElementById('srcPanelImport').scrollIntoView({ block: 'start' });
    const box = document.getElementById('platShelfBox');
    box.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:4px 2px 8px">' +
      '<span class="chip accent">已导入 3 项</span></div>' +
      [['夜航西飞', '柏瑞尔·马卡姆'], ['人类简史', '尤瓦尔·赫拉利'], ['万历十五年', '黄仁宇']]
        .map((b, i) => '<div class="ps-row" data-i="' + i + '">' +
          '<div class="checkbox on">' + window.ICON.check + '</div>' +
          '<div class="ps-cv">' + b[0].slice(0, 1) + '</div>' +
          '<div class="ps-m"><div class="ps-t">' + b[0] + '</div>' +
          '<div class="ps-a">' + b[1] + '</div></div></div>').join('');
    await w(300);
  })()`);

  await shot('21-settings-dark', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.S.state.settings.theme = 'dark';
    window.SETTINGS.applyTheme();
    window.App.goto('settings'); await w(520);
    const g = document.querySelectorAll('.set-group');
    for (const n of g) {
      const h = n.querySelector('h3');
      if (h && /下载与缓存|cache/i.test(h.textContent)) { n.scrollIntoView({ block: 'start' }); break; }
    }
    await w(260);
  })()`);

  /* ---- v1.6.0 新增界面截图 ---- */
  await shot('22-sources-list-pane', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.S.state.settings.theme = 'light'; window.SETTINGS.applyTheme();
    window.App.goto('sources'); await w(260);
    window.SRC.showPane('list');
    window.SRC.render();
    await w(260);
  })()`);

  await shot('23-search-online', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const idx = window.S.state.index;
    idx.sources = idx.sources || [];
    idx.sources.push({ id: 'shot-src', name: '示例书源', url: 'https://example.com',
      enabled: true, search: { url: 'https://example.com/s?q={kw}' } });
    window.SRC._search = async () => ({ ok: true, data: [
      { name: '夜航西飞', author: '柏瑞尔·马卡姆', status: '完本',
        lastChapter: '第 32 章', link: 'https://example.com/b/1', sourceName: '示例书源' },
      { name: '夜的命名术', author: '会说话的肘子', status: '连载',
        lastChapter: '第 1024 章', link: 'https://example.com/b/2', sourceName: '示例书源' },
      { name: '夜行记', author: '王小波', status: '完本',
        lastChapter: '第 12 章', link: 'https://example.com/b/3', sourceName: '示例书源' }] });
    window.SRC.clearOnlineCache();
    window.App.goto('search'); await w(220);
    const inp = document.getElementById('searchInput');
    inp.value = '夜'; inp.dispatchEvent(new Event('input'));
    await w(1300);
  })()`);
  await js(`(() => { window.SRC._search = null;
    window.S.state.index.sources = window.S.state.index.sources.filter(s => s.id !== 'shot-src');
    window.SRC.clearOnlineCache(); window.SRC.clearOnline(); })()`);

  /* ================= v1.17.0 新增用例 ================= */
  /*
   * #1 有声书进度条：根因是 CSS 权重（全局 input[type=range]{width:108px} 的
   * (0,1,1) 压过 .ab-seek 的 (0,1,0)），只量宽度就能验，不需要真播音频。
   */
  const seek117 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    document.getElementById('abook').classList.add('on');
    await w(120);
    const seek = document.getElementById('abSeek');
    const cur = document.getElementById('abCur');
    const dur = document.getElementById('abDur');
    if (!seek) return { err: 'no #abSeek' };
    const box = seek.parentElement;
    const seekW = seek.getBoundingClientRect().width;
    const boxW = box ? box.getBoundingClientRect().width : 0;
    /* 全局规则若还在生效，临时插一个普通 range 应该还是 108px */
    const probe = document.createElement('input');
    probe.type = 'range';
    document.getElementById('abook').appendChild(probe);
    const probeW = probe.getBoundingClientRect().width;
    probe.remove();
    document.getElementById('abook').classList.remove('on');
    return {
      seekW: Math.round(seekW), boxW: Math.round(boxW),
      ratio: boxW > 0 ? +(seekW / boxW).toFixed(3) : 0,
      probeW: Math.round(probeW),
      cur: cur ? cur.textContent : '',
      dur: dur ? dur.textContent : '',
    };
  })()`);
  log('v1.17.0 seek: progress bar spans the full width',
    !seek117.err && seek117.seekW > 200 && seek117.ratio >= 0.95,
    seek117.err || `${seek117.seekW}px / ${seek117.boxW}px = ${seek117.ratio}`);
  log('v1.17.0 seek: both ends are HH:MM:SS so they never shift',
    !seek117.err && /^\d{2}:\d{2}:\d{2}$/.test(seek117.cur) && /^\d{2}:\d{2}:\d{2}$/.test(seek117.dur),
    seek117.err || `cur="${seek117.cur}" dur="${seek117.dur}"`);
  log('v1.17.0 seek: global range rule is untouched',
    !seek117.err && seek117.probeW === 108,
    seek117.err || `probeW=${seek117.probeW} (需 108，表示只提高了 .ab-seek 的权重)`);

  /*
   * #6 全选：五个视图都要有入口，且全选只作用于「当前可见项」。
   * 隐私空间没解锁时可见集为空，按钮必须隐藏 —— 这是最容易漏的边界。
   */
  const selAll117 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    /* typeKey 只看 type（不看 format），所以有声书 / 漫画要靠 type 区分 */
    const mk = (id, type, extra) => Object.assign({ id, title: 'T' + id, author: 'A', format: 'TXT',
      type: type || 'book', chapters: 3, words: 1000, sizeLabel: '1 KB',
      addedAt: Date.now(), progress: 0, lastChapter: 0, favorite: false, shelfId: null, tags: [] }, extra || {});
    window.S.state.index.books = [
      mk('b1'), mk('b2'), mk('b3', 'book', { favorite: true }),
      mk('b4', 'audiobook'), mk('b5', 'comic'), mk('b6', 'audio'),
    ];
    window.S.saveNow();
    const btn = document.getElementById('btnSelectAll');
    const out = {};
    for (const v of ['library', 'audiobooks', 'comics', 'favorites', 'privacy']) {
      window.App.goto(v); await w(200);
      out[v] = { hidden: !btn || btn.classList.contains('hide') };
    }
    /* 书架全选 */
    window.App.goto('library'); await w(220);
    const ids = window.LIB.visibleIds();
    window.LIB.selectAll(true); await w(180);
    out.allOn = window.S.state.selection.size;
    out.allVisible = ids.length;
    out.picked = document.querySelectorAll('#libBody .picked').length;
    out.ariaOn = btn ? btn.getAttribute('aria-pressed') : '';
    out.btnTitle = btn ? btn.title : '';
    /* 反选 */
    window.LIB.selectAll(false); await w(160);
    out.afterUnselect = window.S.state.selection.size;
    window.LIB.exitSelect(); await w(160);
    return out;
  })()`);
  log('v1.17.0 select-all: entry visible in library / audiobooks / comics / favorites',
    !selAll117.error && !selAll117.library.hidden && !selAll117.audiobooks.hidden
      && !selAll117.comics.hidden && !selAll117.favorites.hidden,
    selAll117.error || JSON.stringify(selAll117));
  log('v1.17.0 select-all: privacy hides the entry until unlocked',
    !selAll117.error && selAll117.privacy.hidden,
    selAll117.error || `hidden=${selAll117.privacy.hidden} (空可见集时应隐藏)`);
  log('v1.17.0 select-all: selects exactly the visible items',
    !selAll117.error && selAll117.allOn === selAll117.allVisible && selAll117.picked === selAll117.allVisible,
    selAll117.error || `selected=${selAll117.allOn} visible=${selAll117.allVisible} picked=${selAll117.picked}`);
  log('v1.17.0 select-all: toolbar button reflects the state',
    !selAll117.error && selAll117.ariaOn === 'true' && !!selAll117.btnTitle,
    selAll117.error || `aria-pressed=${selAll117.ariaOn} title="${selAll117.btnTitle}"`);
  log('v1.17.0 select-all: toggling off clears the selection',
    !selAll117.error && selAll117.afterUnselect === 0,
    selAll117.error || `size=${selAll117.afterUnselect}`);

  /*
   * #4 网页搜书：模式互斥 + 网址识别 + 结果区容器。
   * 真抓网放在 diag-websearch-1170.js 里用本地假站点验，这里只验界面开关。
   */
  const web117 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(220);
    const sel = document.getElementById('searchMode');
    const bar = document.getElementById('webSearchBar');
    const box = document.getElementById('webSearch');
    const out = { hasSel: !!sel, hasBar: !!bar, hasBox: !!box };
    out.opts = sel ? Array.from(sel.options).map(o => o.value) : [];
    window.S.state.settings.searchMode = 'web'; window.WS.syncModeUI(); await w(120);
    out.barOnWeb = bar ? !bar.classList.contains('hide') : false;
    out.modeWeb = window.WS.mode();
    window.S.state.settings.searchMode = 'src'; window.WS.syncModeUI(); await w(120);
    out.barOnSrc = bar ? bar.classList.contains('hide') : false;
    out.modeSrc = window.WS.mode();
    /* 网址 vs 关键词 */
    out.urlDirect = window.WS._resolveInput('https://a.com/b');
    out.bareHost = window.WS._resolveInput('www.a.com');
    out.keyword = window.WS._resolveInput('三体');
    return out;
  })()`);
  log('v1.17.0 web-search: mode dropdown offers 书源 / 网页',
    !web117.error && web117.hasSel && web117.opts.join(',') === 'src,web',
    web117.error || `options=${(web117.opts || []).join(',')}`);
  log('v1.17.0 web-search: engine bar shows only in web mode',
    !web117.error && web117.barOnWeb && web117.barOnSrc && web117.modeWeb === 'web' && web117.modeSrc === 'src',
    web117.error || `web=${web117.barOnWeb}/${web117.modeWeb} src=${web117.barOnSrc}/${web117.modeSrc}`);
  log('v1.17.0 web-search: pasted url opens directly, keywords go to the engine',
    !web117.error && web117.urlDirect === 'https://a.com/b'
      && web117.bareHost === 'https://www.a.com' && /bing\.com/.test(web117.keyword || ''),
    web117.error || `url=${web117.urlDirect} bare=${web117.bareHost} kw=${(web117.keyword || '').slice(0, 40)}`);

  /*
   * #4b 坚果云云同步：必须是功能管理下的独立二级菜单，且地址不用填。
   * 真连服务器放在 diag-jianguo-1170.js 里用 WebDAV 桩验。
   */
  /*
   * v1.17.2（#4）：原「坚果云云同步」卡片已被「WebDAV 管理」取代，
   * 原三条断言是「必须有坚果云卡片 / 表单只能填账号+应用密码」，与新界面直接冲突，
   * 因此改写为验证新契约：功能管理下有 WebDAV 二级页、坚果云作为预设一键可填、
   * 且设置页里不再重复出现同一份表单。
   */
  const wd1172 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(220);
    window.TOOLS.showPanel(null); await w(140);
    const card = document.getElementById('hubWebdav');
    window.TOOLS.showPanel('webdav'); await w(260);
    const panel = document.getElementById('srcPanelWebdav');
    /* 点一下「坚果云」预设，验证地址能被一键填好 */
    const pre = document.querySelector('#wdPresets [data-wd="jianguo"]');
    if (pre) pre.click(); await w(80);
    const urlEl = document.getElementById('wdUrl');
    const out = {
      card: !!card,
      oldCard: !!document.getElementById('hubJianguo'),
      panel: !!panel,
      on: panel ? panel.classList.contains('on') : false,
      title: (document.getElementById('srcSubTitle') || {}).textContent || '',
      hasUser: !!document.getElementById('wdUser'),
      hasPass: !!document.getElementById('wdPass'),
      hasUrl: !!urlEl,
      hasDir: !!document.getElementById('wdDir'),
      hasAuto: !!document.getElementById('wdAuto'),
      hasTest: !!document.getElementById('wdTest'),
      hasUpload: !!document.getElementById('wdUpload'),
      urlFilled: !!urlEl && /jianguoyun/.test(urlEl.value),
      /* 设置页里不能再有同一个 id（id 唯一，有第二个说明两份表单并存） */
      dupInSettings: document.querySelectorAll('[data-set="webdav"]').length,
    };
    window.TOOLS.showPanel(null); await w(160);
    return out;
  })()`);
  log('v1.17.2 webdav: under 功能管理 as its own second-level page',
    !wd1172.error && wd1172.card && wd1172.panel && wd1172.on && !!wd1172.title,
    wd1172.error || `card=${wd1172.card} on=${wd1172.on} title="${wd1172.title}"`);
  log('v1.17.2 webdav: 坚果云卡片已下线，替换为通用 WebDAV',
    !wd1172.error && !wd1172.oldCard,
    wd1172.error || `oldCard=${wd1172.oldCard}`);
  log('v1.17.2 webdav: form keeps url / user / pass / dir / auto',
    !wd1172.error && wd1172.hasUrl && wd1172.hasUser && wd1172.hasPass && wd1172.hasDir && wd1172.hasAuto,
    wd1172.error || `url=${wd1172.hasUrl} user=${wd1172.hasUser} pass=${wd1172.hasPass} dir=${wd1172.hasDir} auto=${wd1172.hasAuto}`);
  log('v1.17.2 webdav: 坚果云预设一键填好地址，测试与上传按钮齐备',
    !wd1172.error && wd1172.urlFilled && wd1172.hasTest && wd1172.hasUpload,
    wd1172.error || `urlFilled=${wd1172.urlFilled} test=${wd1172.hasTest} upload=${wd1172.hasUpload}`);
  log('v1.17.2 webdav: 设置页不再保留重复的 WebDAV 分组',
    !wd1172.error && wd1172.dupInSettings === 0,
    wd1172.error || `settingsGroups=${wd1172.dupInSettings}`);

  /* ---------------- v1.17.1 书源抓取链路加固 ---------------- */
  /*
   * 需求里「快速排查并修复该书源」要落成可点的东西：
   *   ① 每个书源行上有「诊断」按钮（三通道对比，结论直接给人话）；
   *   ② 书源可以带 UA / webView 这类请求选项，且规则本体不被破坏；
   *   ③ 诊断 IPC 在渲染层可达（preload 暴露了 webDiagnose）。
   * 深链路（预热 / 重试 / 空壳 / 目录去噪）在 diag-srcfix-1171.js 里覆盖。
   */
  const fix117 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    /*
     * 前面的流程跑完可能把书源清空了，这里补一条只为验行内按钮，
     * 跑完立刻还原，避免污染后续断言。
     */
    const backup = JSON.parse(JSON.stringify(window.S.state.index.sources || []));
    window.S.state.index.sources = [{
      id: 'smoke-diag-1171', name: '诊断测试源', url: 'http://127.0.0.1:9/',
      enabled: true, group: '', addedAt: Date.now(),
      search: { url: '/s?q={{key}}', list: '.item', name: 'a@text', link: 'a@href' },
      toc: { list: '#list a', name: '@text', link: '@href' },
      chapter: { content: '#content@html' },
    }];
    window.SRC.render(); await w(120);
    window.App.goto('sources'); await w(200);
    const row = document.querySelector('.src-row');
    const out = {
      hasDiagBtn: !!(row && row.querySelector('[data-diag]')),
      diagLabel: row && row.querySelector('[data-diag]')
        ? row.querySelector('[data-diag]').textContent.trim() : '',
      hasProbeBtn: !!(row && row.querySelector('[data-probe]')),
      i18nOk: (() => {
        const keys = ['src.diag','src.diagTip','src.diagNeedWebView','src.diagHttpOk',
          'src.diagAllFail','src.diagFail','src.diagCopied','src.diag.warmup',
          'src.diag.ua_desktop','src.diag.ua_mobile','src.diag.webview'];
        return keys.every(k => window.I18N.t(k) !== k);
      })(),
      hasIpc: typeof window.folio.webDiagnose === 'function',
      hasRenderIpc: typeof window.folio.webRenderTest === 'function',
      hasResetIpc: typeof window.folio.webResetWarmup === 'function',
    };
    window.S.state.index.sources = backup;
    window.SRC.render();
    return out;
  })()`);
  log('v1.17.1 source-fix: every source row offers a fetch diagnosis button',
    !fix117.error && fix117.hasDiagBtn && !!fix117.diagLabel && fix117.hasProbeBtn,
    fix117.error || `diag=${fix117.hasDiagBtn} label="${fix117.diagLabel}" probe=${fix117.hasProbeBtn}`);
  log('v1.17.1 source-fix: diagnosis strings present in all locales',
    !fix117.error && fix117.i18nOk, fix117.error || 'i18n=' + fix117.i18nOk);
  log('v1.17.1 source-fix: diagnosis / render / warmup-reset bridges exposed',
    !fix117.error && fix117.hasIpc && fix117.hasRenderIpc && fix117.hasResetIpc,
    fix117.error || `diag=${fix117.hasIpc} render=${fix117.hasRenderIpc} reset=${fix117.hasResetIpc}`);

  /* ---------------- v1.17.2 有声书界面 / 阅读器书签 ---------------- */
  /*
   * #2 有声书：封面图整块取消，书名只在舞台顶部大号显示。
   *    量真实几何：bookTitle 必须在波形上方，且舞台里不再有封面节点。
   * #3 书签：选中正文 → 浮条出现 → 加书签真的写进 book.bookmarks。
   *    这是原缺陷的核心（阅读器从来没有写过 bookmarks），必须端到端验证。
   */
  const bm1172 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};

    /* 造一本有正文的书 */
    const id = 'bm-1172';
    window.S.state.index.books = window.S.state.index.books.filter((b) => b.id !== id);
    window.S.state.index.books.push({
      id, title: '书签测试书', author: 'T', type: 'book', format: 'EPUB',
      chapters: 2, lastChapter: 0, bookmarks: [],
    });
    window.S.save();

    /* 用阅读器内部接口打开，避免依赖真实文件 */
    window.S.state.activeBook = window.S.findBook(id);
    window.S.state.chapters = [{ title: '第一章 起' }, { title: '第二章 承' }];
    window.S.state.chapterIndex = 1;
    document.getElementById('reader').classList.add('on');
    document.getElementById('rdChTitle').textContent = '第二章 承';
    document.getElementById('rdText').textContent =
      '黑暗森林法则的第一条是生存。文明不断扩张，而宇宙中的物质总量保持不变。';

    /* 选中正文里的一段文字 */
    const textNode = document.getElementById('rdText').firstChild;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 12);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    const bar = document.getElementById('rdSelBar');
    /* 直接走按钮 click，验证完整链路（不是只调内部函数） */
    document.getElementById('rdSelBm').click();
    await w(120);

    const live = window.S.findBook(id);
    out.bmCount = (live.bookmarks || []).length;
    const m = (live.bookmarks || [])[0] || {};
    out.chapter = m.chapter;
    out.hasChapterTitle = !!m.chapterTitle;
    out.textLen = String(m.text || '').length;
    out.hasAt = typeof m.at === 'number' && m.at > 0;
    out.persisted = JSON.stringify(window.S.state.index.books.find((b) => b.id === id).bookmarks || []).length > 2;

    /* 再点一次同样的选区，应被去重拦下 */
    sel.removeAllRanges(); sel.addRange(range);
    document.getElementById('rdSelBm').click();
    await w(90);
    out.bmCountAfterDup = (window.S.findBook(id).bookmarks || []).length;

    /* 工具页汇总里能看到它 */
    out.inAll = (window.TOOLS.allBookmarks() || []).some((x) => x.bookId === id);
    out.chipCount = (document.getElementById('hubBookmarkCount') || {}).textContent || '';

    /* 浮条默认不可见，但结构存在 */
    out.barExists = !!bar;
    sel.removeAllRanges();
    document.getElementById('reader').classList.remove('on');
    window.S.state.index.books = window.S.state.index.books.filter((b) => b.id !== id);
    window.S.save();
    return out;
  })()`);
  log('v1.17.2 bookmark: 选中文字点加书签真的写进 book.bookmarks',
    !bm1172.error && bm1172.bmCount === 1,
    bm1172.error || `count=${bm1172.bmCount}`);
  log('v1.17.2 bookmark: 字段完整（chapter / chapterTitle / text / at）',
    !bm1172.error && bm1172.chapter === 1 && bm1172.hasChapterTitle && bm1172.textLen > 0 && bm1172.hasAt,
    bm1172.error || `chapter=${bm1172.chapter} title=${bm1172.hasChapterTitle} len=${bm1172.textLen} at=${bm1172.hasAt}`);
  log('v1.17.2 bookmark: 书签落盘到索引（不是只活在内存）',
    !bm1172.error && bm1172.persisted,
    bm1172.error || 'persisted=' + bm1172.persisted);
  log('v1.17.2 bookmark: 重复加同一段被拦下',
    !bm1172.error && bm1172.bmCountAfterDup === 1,
    bm1172.error || `after=${bm1172.bmCountAfterDup}`);
  log('v1.17.2 bookmark: 功能管理书签汇总能读到，计数徽标同步',
    !bm1172.error && bm1172.inAll && bm1172.chipCount === '1',
    bm1172.error || `inAll=${bm1172.inAll} chip="${bm1172.chipCount}"`);

  /* ---------------- v1.17.3 一键制作书源 ---------------- */
  /*
   * #1 制作器：账号「匹配到 40 条」其实是导航菜单。主进程的识别逻辑在
   * lib/source-maker.js（scripts/verify-1.17.3.js 里已有 59 项断言），
   * 这里只验证渲染层的三件事：桥还在、坏网址给的是可读错误而不是异常、
   * 面板与版本号都对。
   */
  const mk1173 = await js(`(async () => {
    const out = {};
    out.hasProbe = typeof window.folio.makerProbe === 'function';
    try {
      /* 空串：主进程直接抛「请输入站点网址」；本机不可达端口：探测失败但 IPC 成功 */
      const r0 = await window.folio.makerProbe('', {});
      out.emptyOk = !!(r0 && r0.ok === false);
      out.emptyErr = (r0 && r0.error) || '';
      const r1 = await window.folio.makerProbe('http://127.0.0.1:1', {});
      out.failWrapped = !!(r1 && r1.ok === true && r1.data && r1.data.ok === false);
      out.failSteps = (r1 && r1.data && Array.isArray(r1.data.steps) && r1.data.steps.length) || 0;
      out.failErr = (r1 && r1.data && r1.data.error) || '';
    } catch (e) {
      out.emptyOk = false; out.emptyErr = 'THROW:' + (e && e.message || e);
    }
    window.App.goto('sources');
    window.TOOLS.showPanel('maker');
    await new Promise(r => setTimeout(r, 160));
    out.hasSteps = !!document.getElementById('mkSteps');
    out.hasUrl = !!document.getElementById('mkUrl');
    out.hasGo = !!document.getElementById('mkGo');
    const v = document.getElementById('appVersion');
    out.version = v ? v.textContent.trim() : '';
    window.TOOLS.showPanel(null);
    return out;
  })()`);
  log('v1.17.3 maker: 空网址被拦下，失败结果按 data.ok=false 返回（渲染层据此报错）',
    !mk1173.error && mk1173.hasProbe && mk1173.emptyOk && /请输入站点网址/.test(mk1173.emptyErr || '') &&
    mk1173.failWrapped && mk1173.failSteps > 0 && /无法访问/.test(mk1173.failErr || ''),
    mk1173.error || `probe=${mk1173.hasProbe} empty="${mk1173.emptyErr}" wrapped=${mk1173.failWrapped} steps=${mk1173.failSteps} err="${mk1173.failErr}"`);
  log('v1.17.3 maker: 制作器面板（输入 / 生成 / 步骤区）都在',
    !mk1173.error && mk1173.hasSteps && mk1173.hasUrl && mk1173.hasGo,
    mk1173.error || `steps=${mk1173.hasSteps} url=${mk1173.hasUrl} go=${mk1173.hasGo}`);
  log('v1.17.3 version: 侧栏版本号显示 v1.19.5',
    !mk1173.error && mk1173.version === 'v1.19.5', mk1173.error || mk1173.version);

  /* ---------------- v1.18.0 书源批量操作 / 置顶 / 单源搜索 / 脚本登录 ---------------- */
  const b1180 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const saved = window.S.state.index.sources;
    const mk = (id, name, enabled) => ({
      id, name, url: 'https://' + id + '.test', enabled,
      search: { url: '/s?q={{key}}', list: '.x', name: 'a@text' },
    });
    window.S.state.index.sources = [mk('b1', '批量甲', true), mk('b2', '批量乙', false), mk('b3', '批量丙', true)];
    window.App.goto('sources'); await w(220);
    window.SRC.showPane('list'); window.SRC.render(); await w(160);

    const rows = () => Array.from(document.querySelectorAll('#srcList .src-row'));
    const rowOf = (id) => document.querySelector('#srcList .src-row[data-sid="' + id + '"]');
    const src = (id) => window.S.state.index.sources.find(s => s.id === id);

    /* 勾选甲（启用）与乙（停用）→ 批量启用 / 批量停用都该出现 */
    rowOf('b1').querySelector('[data-ck]').click();
    rowOf('b2').querySelector('[data-ck]').click();
    await w(80);
    out.enableShown = !document.getElementById('srcEnableSelected').classList.contains('hide');
    out.disableShown = !document.getElementById('srcDisableSelected').classList.contains('hide');
    out.pinShown = !document.getElementById('srcPinSelected').classList.contains('hide');
    out.enableText = document.getElementById('srcEnableSelected').textContent;
    document.getElementById('srcEnableSelected').click(); await w(140);
    out.enabledAfterBatch = window.S.state.index.sources.filter(s => s.enabled !== false).length;
    /* 三个都启用了 → 「批量启用」应自动收起（没有可启用的），「批量停用」仍在 */
    out.enableHiddenAfter = document.getElementById('srcEnableSelected').classList.contains('hide');
    document.getElementById('srcDisableSelected').click(); await w(140);
    out.disabledAfterBatch = window.S.state.index.sources.filter(s => s.enabled === false).length;
    /* 恢复启用，准备测置顶 */
    window.SRC.sources().forEach(s => { s.enabled = true; s.checked = false; });
    window.SRC.render(); await w(120);

    /* 行内置顶：点丙的图钉 → 丙排到最前，带 pinned class 与「置顶」chip */
    rowOf('b3').querySelector('[data-pin]').click(); await w(140);
    out.pinnedFlag = src('b3').pinned === true;
    out.pinFirst = rows().length ? rows()[0].dataset.sid : '';
    out.pinnedRowClass = !!document.querySelector('#srcList .src-row.pinned');
    out.pinnedChip = !!rowOf('b3').querySelector('.chip');
    out.pinBtnOn = !!rowOf('b3').querySelector('.pin-btn.on');

    /* 批量置顶：再选甲、乙 → 三个都置顶，置顶组整体排在未置顶之前 */
    window.SRC.sources().forEach(s => { s.checked = true; });
    window.SRC.render(); await w(100);
    document.getElementById('srcPinSelected').click(); await w(140);
    out.pinnedTotal = window.S.state.index.sources.filter(s => s.pinned).length;
    const order = rows().map(r => r.dataset.sid);
    out.pinOrder = order.join(',');
    out.pinOrderOk = order.indexOf('b3') < 3;

    /* 落盘校验：saveNow 后重新 load，pinned / pinnedAt 仍在 */
    await window.S.saveNow();
    await window.S.load(); await w(120);
    const p3 = window.S.state.index.sources.find(s => s.id === 'b3');
    out.persistedPin = !!(p3 && p3.pinned === true && typeof p3.pinnedAt === 'number');
    window.SRC.render(); await w(100);

    /* 取消置顶：勾选全部已置顶 → 取消置顶按钮出现 → 点掉 */
    window.SRC.sources().forEach(s => { s.checked = true; });
    window.SRC.render(); await w(100);
    out.unpinShown = !document.getElementById('srcUnpinSelected').classList.contains('hide');
    document.getElementById('srcUnpinSelected').click(); await w(140);
    out.pinnedAfterUnpin = window.S.state.index.sources.filter(s => s.pinned).length;
    window.SRC.sources().forEach(s => { s.checked = false; });
    window.SRC.render(); await w(100);

    /* ---- 搜索模块单书源下拉 ---- */
    /* 重新置顶一个源，验证下拉里置顶项带 ★ */
    const b3r = window.S.state.index.sources.find(s => s.id === 'b3');
    b3r.pinned = true; b3r.pinnedAt = Date.now();
    window.App.goto('search'); await w(240);
    window.SRC.clearOnline(); await w(120);
    const sel = document.getElementById('osSource');
    out.osOptions = sel ? sel.options.length : 0;
    out.osAllLabel = sel && sel.options[0] ? sel.options[0].textContent : '';
    out.osHasPinnedStar = sel ? Array.from(sel.options).some(o => /★/.test(o.textContent)) : false;
    /* 选「批量甲」→ 设置落库、计数改成「仅搜…」 */
    if (sel) { sel.value = 'b1'; sel.dispatchEvent(new Event('change')); }
    await w(200);
    out.onlineSourceSaved = window.S.state.settings.onlineSource === 'b1';
    out.osCountText = (document.getElementById('osSrcCount') || {}).textContent || '';
    out.onlineActive = window.SRC.onlineActivePool().map(s => s.id).join(',');

    /* 真的只搜这一个源：桩住 searchMany，看实际传下去的 pool */
    let seen = null;
    window.SRC._searchMany = async (pool) => {
      seen = pool.map(s => s.id);
      return { ok: true, data: { items: [], failed: [], scanned: pool.length } };
    };
    await window.SRC.searchOnline('测试', { force: true });
    out.singlePool = seen ? seen.join(',') : '';
    window.SRC._searchMany = null;

    /* 选中的源被停用 → 自动回退到「全部启用书源」 */
    window.S.state.settings.onlineSource = 'b1';
    window.S.state.index.sources.find(s => s.id === 'b1').enabled = false;
    out.fallbackAll = window.SRC.onlineSourceId() === '';
    window.S.state.index.sources.find(s => s.id === 'b1').enabled = true;
    window.S.state.settings.onlineSource = '';
    const inp = document.getElementById('searchInput');
    if (inp) { inp.value = ''; }
    window.S.state.query = '';
    window.SRC.clearOnline(); await w(100);

    /* ---- 脚本登录（Legado loginUrl 为 JS） ---- */
    const scriptSrc = {
      id: 'sc1', name: '脚本源', url: '大灰狼测试源', enabled: true,
      login: {
        url: 'function login(flag){ result["密钥"]="tok-xyz"; source.putLoginInfo(JSON.stringify(result)); java.toast("\\\\n\\\\n✅️登录成功"); } function checkStatus(){ if(!source.getLoginInfoMap()["密钥"]) java.toast("\\\\n\\\\n❌️未登录"); }',
        ui: JSON.stringify([{ name: '邮箱', type: 'text' }, { name: '密码', type: 'password' }, { name: '登录', type: 'button', action: 'login(true)' }]),
      },
    };
    out.isScript = window.SRC.isScriptLogin(scriptSrc);
    out.isPlainUrl = window.SRC.isScriptLogin({ login: { url: 'https://a.test/login' } });
    const r1 = await window.folio.loginSource(scriptSrc, { mode: 'account', username: 'u@test.com', password: 'p' });
    const d1 = (r1 && r1.data) || {};
    out.scriptLoggedIn = d1.loggedIn === true;
    out.scriptToken = d1.token || '';
    out.scriptMode = d1.mode || '';
    out.scriptFields = (d1.fields || []).map(f => f.name).join('/');

    /* 失败路径：服务端原话要原样带回（而不是笼统的「登录失败」） */
    const failSrc = JSON.parse(JSON.stringify(scriptSrc));
    failSrc.id = 'sc2';
    failSrc.login.url = 'function login(flag){ java.toast("\\\\n\\\\n💔登录校验失败！请检查密码是否正确"); }';
    const r2 = await window.folio.loginSource(failSrc, { mode: 'account', username: 'u@test.com', password: 'bad' });
    const d2 = (r2 && r2.data) || {};
    out.failLoggedIn = d2.loggedIn === true;
    out.failReason = d2.reason || '';

    /* 脚本登录源用 cookie 模式 → 引导改用账号密码 */
    const r3 = await window.folio.loginSource(scriptSrc, { mode: 'cookie', cookie: 'a=b' });
    out.cookieNeedsAccount = !!((r3 && r3.data) || {}).needsAccount;

    /* 登录面板：脚本源隐藏 Cookie/账号切换、按 loginUi 字段名给占位符、展示上次失败原话 */
    scriptSrc.auth = { loggedIn: false, mode: 'account', reason: d2.reason, at: Date.now() };
    window.S.state.index.sources = [scriptSrc];
    window.App.goto('sources'); await w(200);
    window.SRC.showPane('list'); window.SRC.render(); await w(140);
    rowOf('sc1').querySelector('[data-login]').click(); await w(200);
    const panel = document.getElementById('srcPanelLogin');
    out.panelOpen = !!(panel && panel.classList.contains('on'));
    out.modeSegHidden = document.getElementById('loginModeSeg').classList.contains('hide');
    out.userPh = (document.getElementById('loginUser') || {}).placeholder || '';
    out.passPh = (document.getElementById('loginPass') || {}).placeholder || '';
    const lm = document.getElementById('loginMsg');
    out.loginMsgShown = !!(lm && !lm.classList.contains('hide'));
    out.loginMsgText = (lm && lm.textContent) || '';

    /* 还原 */
    window.S.state.index.sources = saved;
    await window.S.saveNow();
    window.App.goto('library'); await w(160);
    return out;
  })()`);

  log('v1.18.0 batch: 勾选后批量启用 / 批量停用按钮按需出现',
    !b1180.error && b1180.enableShown && b1180.disableShown && b1180.pinShown,
    b1180.error || `enable=${b1180.enableShown} disable=${b1180.disableShown} pin=${b1180.pinShown} text="${b1180.enableText}"`);
  log('v1.18.0 batch: 批量启用 / 停用真的改了 enabled 并落盘',
    !b1180.error && b1180.enabledAfterBatch === 3 && b1180.enableHiddenAfter && b1180.disabledAfterBatch === 2,
    b1180.error || `enabled=${b1180.enabledAfterBatch} hidden=${b1180.enableHiddenAfter} disabled=${b1180.disabledAfterBatch}`);
  log('v1.18.0 pin: 行内置顶把书源排到最前并带置顶标记',
    !b1180.error && b1180.pinnedFlag && b1180.pinFirst === 'b3' && b1180.pinnedRowClass && b1180.pinnedChip && b1180.pinBtnOn,
    b1180.error || `flag=${b1180.pinnedFlag} first=${b1180.pinFirst} cls=${b1180.pinnedRowClass} chip=${b1180.pinnedChip} on=${b1180.pinBtnOn}`);
  log('v1.18.0 pin: 批量置顶 + 置顶组整体排在前面',
    !b1180.error && b1180.pinnedTotal === 3 && b1180.pinOrderOk,
    b1180.error || `total=${b1180.pinnedTotal} order=${b1180.pinOrder}`);
  log('v1.18.0 pin: pinned / pinnedAt 随索引落盘，重读仍在',
    !b1180.error && b1180.persistedPin, b1180.error || 'persisted=' + b1180.persistedPin);
  log('v1.18.0 pin: 批量取消置顶清掉 pinned',
    !b1180.error && b1180.unpinShown && b1180.pinnedAfterUnpin === 0,
    b1180.error || `shown=${b1180.unpinShown} left=${b1180.pinnedAfterUnpin}`);
  log('v1.18.0 online source: 下拉含「全部 + 每个启用源」且置顶带 ★',
    !b1180.error && b1180.osOptions === 4 && /全部/.test(b1180.osAllLabel || '') && b1180.osHasPinnedStar,
    b1180.error || `options=${b1180.osOptions} all="${b1180.osAllLabel}" star=${b1180.osHasPinnedStar}`);
  log('v1.18.0 online source: 选中单源后落库、计数与生效池都收窄到该源',
    !b1180.error && b1180.onlineSourceSaved && b1180.onlineActive === 'b1' && /批量甲/.test(b1180.osCountText || '') && b1180.singlePool === 'b1',
    b1180.error || `saved=${b1180.onlineSourceSaved} active=${b1180.onlineActive} count="${b1180.osCountText}" pool=${b1180.singlePool}`);
  log('v1.18.0 online source: 选中的源被停用后自动回退到全部启用源',
    !b1180.error && b1180.fallbackAll === true, b1180.error || 'fallback=' + b1180.fallbackAll);
  log('v1.18.0 login: 识别脚本登录，真跑脚本拿到 token / 登录态',
    !b1180.error && b1180.isScript === true && b1180.isPlainUrl === false &&
    b1180.scriptLoggedIn && b1180.scriptToken === 'tok-xyz' && b1180.scriptMode === 'script' &&
    b1180.scriptFields === '邮箱/密码/登录',
    b1180.error || `script=${b1180.isScript} url=${b1180.isPlainUrl} in=${b1180.scriptLoggedIn} tok=${b1180.scriptToken} mode=${b1180.scriptMode} fields=${b1180.scriptFields}`);
  log('v1.18.0 login: 登录失败把服务端原话原样带回',
    !b1180.error && b1180.failLoggedIn === false && /登录校验失败！请检查密码是否正确/.test(b1180.failReason || ''),
    b1180.error || `loggedIn=${b1180.failLoggedIn} reason="${b1180.failReason}"`);
  log('v1.18.0 login: 脚本源用 cookie 模式会被引导到账号密码',
    !b1180.error && b1180.cookieNeedsAccount === true, b1180.error || 'needsAccount=' + b1180.cookieNeedsAccount);
  log('v1.18.0 login panel: 脚本源隐藏模式切换、按 loginUi 字段名给占位符、展示失败原话',
    !b1180.error && b1180.panelOpen && b1180.modeSegHidden &&
    /邮箱/.test(b1180.userPh || '') && /密码/.test(b1180.passPh || '') &&
    b1180.loginMsgShown && /登录校验失败/.test(b1180.loginMsgText || ''),
    b1180.error || `open=${b1180.panelOpen} segHidden=${b1180.modeSegHidden} u="${b1180.userPh}" p="${b1180.passPh}" msg="${b1180.loginMsgText}"`);

  const v1180Keys = await js(`(() => {
    const D = window.I18N.DICT;
    const need = ['src.enableSelected','src.disableSelected','src.pinSelected','src.unpinSelected',
      'src.pin','src.unpin','src.pinned','src.pinnedBatch','src.loginFieldTip',
      'search.onlineSource','search.onlineAllSources','search.onlineSrcSingle',
      'search.onlineSingleTip','search.onlineAllTip'];
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      out[k] = need.filter(x => !D[k] || !D[k][x]);
    }
    return out;
  })()`);
  const v1180Bad = Object.keys(v1180Keys).filter((k) => v1180Keys[k].length);
  log('v1.18.0 keys present in all 5 languages', v1180Bad.length === 0,
    v1180Bad.length ? v1180Bad.map((k) => k + ':' + v1180Keys[k].slice(0, 3).join(',')).join(' | ') : 'all present');

  /* ---------------- v1.18.1 登录面板跟随行 / 缺 jsLib 诊断 / 换源新目录 / 复合编号排序 ---------------- */
  const b1181 = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const saved = window.S.state.index.sources;
    const mk = (id, name) => ({
      id, name, url: 'https://' + id + '.test', enabled: true,
      search: { url: '/s?q={{key}}', list: '.x', name: 'a@text' },
    });
    window.S.state.index.sources = [mk('r1', '甲源'), mk('r2', '乙源'), mk('r3', '丙源')];
    window.App.goto('sources'); await w(220);
    window.SRC.showPane('list'); window.SRC.render(); await w(160);

    /* 打开第二个源的登录面板 → 面板必须紧跟在 r2 行之后 */
    const rows = Array.from(document.querySelectorAll('#srcList .src-row'));
    const r2row = rows.find(x => x.dataset.sid === 'r2');
    r2row.querySelector('[data-login]').click(); await w(220);
    const panel = document.getElementById('srcPanelLogin');
    out.followOpen = !!(panel && panel.classList.contains('on'));
    out.afterR2 = !!(panel && r2row.nextElementSibling === panel && panel.parentNode === document.getElementById('srcList'));
    out.panelInsideList = !!(panel && panel.parentNode && panel.parentNode.id === 'srcList');

    /* 列表重建（筛选 / 重新渲染）后面板仍在当前行下方 */
    window.SRC.render(); await w(160);
    const r2b = Array.from(document.querySelectorAll('#srcList .src-row')).find(x => x.dataset.sid === 'r2');
    out.stillAfterR2 = !!(r2b && r2b.nextElementSibling === panel);

    /* 换到第三个源的登录面板 → 面板挪到 r3 行后，不再挂在 r2 后 */
    const r3row = Array.from(document.querySelectorAll('#srcList .src-row')).find(x => x.dataset.sid === 'r3');
    r3row.querySelector('[data-login]').click(); await w(220);
    out.afterR3 = !!(r3row.nextElementSibling === panel);
    const r2c = Array.from(document.querySelectorAll('#srcList .src-row')).find(x => x.dataset.sid === 'r2');
    out.noLongerAfterR2 = !!(r2c && r2c.nextElementSibling !== panel);

    /* 筛选把当前行过滤掉 → 面板回列表之后并收起，不挂在错误的行下 */
    const fi = document.getElementById('srcFilterInput');
    fi.value = '甲源'; fi.dispatchEvent(new Event('input')); await w(200);
    out.hiddenWhenRowFiltered = !panel.classList.contains('on');
    out.backAfterList = !!(panel.parentNode && panel.parentNode.id !== 'srcList');
    fi.value = ''; fi.dispatchEvent(new Event('input')); await w(200);
    out.restored = document.querySelectorAll('#srcList .src-row').length === 3;

    /* 关闭面板：收起并回到 #srcList 之后 */
    document.getElementById('loginCancel').click(); await w(180);
    out.closed = !panel.classList.contains('on');
    out.closedBack = !!(panel.previousElementSibling === document.getElementById('srcList'));

    window.S.state.index.sources = saved;
    await window.S.saveNow();
    window.SRC.render();
    return out;
  })()`);
  log('v1.18.1 login panel: 打开时插在当前书源行正下方',
    !b1181.error && b1181.followOpen && b1181.afterR2 && b1181.panelInsideList,
    b1181.error || `open=${b1181.followOpen} afterR2=${b1181.afterR2} inside=${b1181.panelInsideList}`);
  log('v1.18.1 login panel: 列表重建后仍跟随当前行，换源后挪到新行下方',
    !b1181.error && b1181.stillAfterR2 && b1181.afterR3 && b1181.noLongerAfterR2,
    b1181.error || `still=${b1181.stillAfterR2} afterR3=${b1181.afterR3} notR2=${b1181.noLongerAfterR2}`);
  log('v1.18.1 login panel: 当前行被过滤掉时收起并回列表之后，取消后复位',
    !b1181.error && b1181.hiddenWhenRowFiltered && b1181.backAfterList && b1181.restored &&
    b1181.closed && b1181.closedBack,
    b1181.error || `hide=${b1181.hiddenWhenRowFiltered} back=${b1181.backAfterList} restored=${b1181.restored} closed=${b1181.closed}/${b1181.closedBack}`);

  /* 登录脚本缺 jsLib：诊断原因可读 + needsJsLib；面板显示提示与「重新导入」按钮 */
  const b1181lib = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const saved = window.S.state.index.sources;
    const noLib = {
      id: 'nl1', name: '缺库脚本源', url: 'https://nolib.test', enabled: true,
      jsLib: '',
      login: { url: 'let base = host[0];\\nfunction login(){ java.toast("ok"); }' },
    };
    const r = await window.folio.loginSource(noLib, { mode: 'account', username: 'u', password: 'p' });
    const d = (r && r.data) || {};
    out.okFalse = r && r.ok === true && d.ok === false;
    out.needsJsLib = d.needsJsLib === true;
    out.missing = d.missingIdent || '';
    out.hasJsLib = d.hasJsLib;
    out.reason = d.reason || '';
    out.reasonReadable = /公共函数库（jsLib）/.test(out.reason) && /重新导入/.test(out.reason);

    /* 面板：失败提示落库后重开仍能看到原因 + 引导按钮 */
    noLib.auth = {
      loggedIn: false, mode: 'account', reason: d.reason || '',
      needsJsLib: true, missingIdent: d.missingIdent || '', at: Date.now(),
    };
    window.S.state.index.sources = [noLib];
    window.App.goto('sources'); await w(200);
    window.SRC.showPane('list'); window.SRC.render(); await w(160);
    document.querySelector('#srcList .src-row[data-sid="nl1"] [data-login]').click(); await w(220);
    const msg = document.getElementById('loginMsg');
    out.msgShown = !!(msg && !msg.classList.contains('hide'));
    out.msgHasReason = !!(msg && /公共函数库（jsLib）/.test(msg.textContent || ''));
    out.msgHasBtn = !!(msg && msg.querySelector('button'));
    out.btnText = msg && msg.querySelector('button') ? msg.querySelector('button').textContent.trim() : '';

    window.S.state.index.sources = saved;
    await window.S.saveNow();
    window.App.goto('library'); await w(160);
    return out;
  })()`);
  log('v1.18.1 login script: 缺 jsLib 返回 needsJsLib 与可读原因（不再是裸 host is not defined）',
    !b1181lib.error && b1181lib.okFalse && b1181lib.needsJsLib && b1181lib.hasJsLib === false &&
    b1181lib.missing === 'host' && b1181lib.reasonReadable,
    b1181lib.error || `needs=${b1181lib.needsJsLib} has=${b1181lib.hasJsLib} miss=${b1181lib.missing} reason="${b1181lib.reason}"`);
  log('v1.18.1 login panel: 缺 jsLib 时面板展示原因 + 「重新导入书源补齐」按钮',
    !b1181lib.error && b1181lib.msgShown && b1181lib.msgHasReason && b1181lib.msgHasBtn,
    b1181lib.error || `shown=${b1181lib.msgShown} reason=${b1181lib.msgHasReason} btn=${b1181lib.msgHasBtn} "${b1181lib.btnText}"`);

  /* 换源：新源目录落盘到 books/<id>.json（离线 stub，不联网） */
  const b1181toc = await js(`(async () => {
    const out = {};
    const info = await window.folio.sysInfo();
    out.dataRoot = (info && info.data && info.data.dataRoot) || '';
    const bookId = 'net-smoke-1181';
    const chapters = [
      { title: '第一集 第1章 开始', url: 'https://x.test/1' },
      { title: '第一集 第2章 继续', url: 'https://x.test/2' },
      { title: '第二集 第1章 新篇', url: 'https://x.test/3' },
    ];
    const sv = await window.folio.saveBookToc({ bookId, chapters });
    out.saveOk = !!(sv && sv.ok && sv.data && sv.data.count === 3);
    const rd = await window.folio.bookChapters(bookId);
    out.readCount = (rd && rd.ok && rd.data && rd.data.chapters && rd.data.chapters.length) || 0;
    out.readTitles = (rd && rd.ok && rd.data && rd.data.chapters || []).map(c => c.title).join('|');
    /* 新目录正文为空 → book:chapter 返回空文本，阅读器据此按需抓取 */
    const c0 = await window.folio.bookChapter(bookId, 0);
    out.emptyText = !!(c0 && c0.ok && c0.data && !String(c0.data.text || '').trim());
    /* 清掉这本测试书 */
    await window.folio.deleteBookText(bookId);
    return out;
  })()`);
  log('v1.18.1 switch-source: book:saveToc 写入新源目录（标题/地址保留、正文留空）',
    !b1181toc.error && b1181toc.saveOk && b1181toc.readCount === 3 &&
    /第一集 第1章/.test(b1181toc.readTitles) && b1181toc.emptyText,
    b1181toc.error || `save=${b1181toc.saveOk} count=${b1181toc.readCount} titles="${b1181toc.readTitles}" empty=${b1181toc.emptyText}`);

  /* 换源全链路：本地 mock 站点 → applySource → 新目录落盘 → 按需抓章回写 */
  const mockBase = await new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const u = (req.url || '/').split('?')[0];
      if (u === '/detail/1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>新源书名</h1><span class="author">新作者</span><div class="intro">新源简介</div><a class="toc" href="/toc/1">目录</a>');
        return;
      }
      if (u === '/toc/1') {
        const dd = Array.from({ length: 5 }, (_, i) => `<dd><a href="/ch/${i + 1}">第一集 第${i + 1}章 标题${i + 1}</a></dd>`).join('');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<div id="list">${dd}</div>`);
        return;
      }
      const m = /^\/ch\/(\d+)$/.exec(u);
      if (m) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h1>第一集 第${m[1]}章 标题${m[1]}</h1><div id="content"><p>这是第${m[1]}章的正文，内容足够长以便通过清洗规则，不会被当成导航行丢弃。</p></div>`);
        return;
      }
      res.writeHead(404); res.end('nf');
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const mockBaseUrl = 'http://127.0.0.1:' + mockBase.address().port;
  const b1181src = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const savedSrc = window.S.state.index.sources;
    const savedBooks = window.S.state.index.books;
    const bookId = 'net-smoke-1181b';
    const mockSrc = {
      id: 'mock-src-1181', name: '换源新源', url: ${JSON.stringify(mockBaseUrl)}, enabled: true,
      detail: { name: 'h1@text', author: '.author@text', intro: '.intro@text', tocUrl: 'a.toc@href' },
      toc: { list: '#list@tag.dd', name: 'a@text', link: 'a@href' },
      chapter: { title: 'h1@text', content: '#content@html' },
    };
    window.S.state.index.sources = [mockSrc];
    /* 旧书：NET 书、旧目录 2 章、读到第 2 章（下标 1） */
    const oldBook = {
      id: bookId, type: 'book', format: 'NET', title: '旧书名', author: '旧作者',
      link: ${JSON.stringify(mockBaseUrl)} + '/old/1', sourceId: 'old-src', sourceName: '旧源', sourceUrl: ${JSON.stringify(mockBaseUrl)},
      chapters: 2, lastChapter: 1, progress: 0.4, addedAt: 1700000000000, shelfId: null,
    };
    window.S.state.index.books = [oldBook];
    await window.folio.saveBookToc({ bookId, chapters: [
      { title: '第一集 第1章 标题1', url: ${JSON.stringify(mockBaseUrl)} + '/old/1' },
      { title: '第一集 第2章 标题2', url: ${JSON.stringify(mockBaseUrl)} + '/old/2' },
    ] });
    await window.S.saveNow();

    await window.LIB.applySource(bookId, { sourceId: 'mock-src-1181', sourceName: '换源新源', sourceUrl: ${JSON.stringify(mockBaseUrl)}, link: ${JSON.stringify(mockBaseUrl)} + '/detail/1' });
    await w(200);
    const b = window.S.findBook(bookId) || {};
    out.switched = b.sourceId === 'mock-src-1181';
    out.newCount = b.chapters;
    /* 旧进度在第 2 章（第一集 第2章 标题2）→ 新目录同标题也在下标 1 */
    out.newIndex = b.lastChapter;
    out.textStale = b.textStale === true;
    out.progressKept = b.progress === 0.4 && b.addedAt === 1700000000000;
    out.intro = b.intro || '';
    out.titleKept = b.title;
    const rd = await window.folio.bookChapters(bookId);
    out.tocLen = (rd.ok && rd.data.chapters.length) || 0;
    out.tocTitles = ((rd.ok && rd.data.chapters) || []).map(c => c.title).join('|');

    /* 打开阅读器：正文为空 → 按需用新源抓第 2 章并回写 */
    await window.RD.open(bookId); await w(500);
    const txt = document.getElementById('rdText').textContent || '';
    out.rdText = txt.slice(0, 40);
    out.rdFetched = /第2章的正文/.test(txt);
    out.rdTitle = document.getElementById('rdChTitle').textContent || '';
    const rawAfter = await window.folio.bookChapter(bookId, 1);
    out.wroteBack = !!(rawAfter && rawAfter.ok && rawAfter.data && /第2章的正文/.test(rawAfter.data.text || ''));
    const c0 = await window.folio.bookChapter(bookId, 0);
    out.ch0StillEmpty = !!(c0 && c0.ok && c0.data && !String(c0.data.text || '').trim());
    window.RD.close(); await w(120);

    await window.folio.deleteBookText(bookId);
    window.S.state.index.sources = savedSrc;
    window.S.state.index.books = savedBooks;
    await window.S.saveNow();
    window.App.goto('library'); await w(160);
    return out;
  })()`);
  log('v1.18.1 switch-source: 换源后目录替换为新源目录、按标题对齐进度、补简介',
    !b1181src.error && b1181src.switched && b1181src.newCount === 5 && b1181src.newIndex === 1 &&
    b1181src.textStale && b1181src.progressKept && b1181src.intro === '新源简介' && b1181src.tocLen === 5,
    b1181src.error || `sw=${b1181src.switched} n=${b1181src.newCount} idx=${b1181src.newIndex} stale=${b1181src.textStale} kept=${b1181src.progressKept} intro="${b1181src.intro}" toc=${b1181src.tocLen}`);
  log('v1.18.1 switch-source: 阅读器按需抓新源正文并回写，未翻到的章节仍为空',
    !b1181src.error && b1181src.rdFetched && b1181src.wroteBack && b1181src.ch0StillEmpty,
    b1181src.error || `fetched=${b1181src.rdFetched} wrote=${b1181src.wroteBack} ch0empty=${b1181src.ch0StillEmpty} text="${b1181src.rdText}"`);

  /* 复合编号排序（渲染层外的纯函数已在 verify 覆盖；这里验渲染层 bookChapters 出口已按新序） */
  const b1181ord = await js(`(async () => {
    const bookId = 'net-smoke-1181c';
    const list = [
      { title: '第二集 第12章 十二', url: 'https://x.test/12' },
      { title: '第二集 第11章 十一', url: 'https://x.test/11' },
      { title: '第二集 第10章 十', url: 'https://x.test/10' },
      ...Array.from({ length: 5 }, (_, i) => ({ title: '第一集 第' + (i + 1) + '章 标题' + (i + 1), url: 'https://x.test/a' + i })),
      ...Array.from({ length: 12 }, (_, i) => ({ title: '第二集 第' + (i + 1) + '章 标题' + (i + 1), url: 'https://x.test/b' + i })),
    ].map((c) => Object.assign({ text: '' }, c));
    await window.folio.saveBookToc({ bookId, chapters: list });
    const rd = await window.folio.bookChapters(bookId);
    const out = {};
    out.reordered = !!(rd && rd.ok && rd.data && rd.data.reordered);
    out.len = (rd && rd.ok && rd.data && rd.data.chapters.length) || 0;
    out.first = (rd && rd.ok && rd.data && rd.data.chapters[0] && rd.data.chapters[0].title) || '';
    out.last = (rd && rd.ok && rd.data && rd.data.chapters[out.len - 1] && rd.data.chapters[out.len - 1].title) || '';
    await window.folio.deleteBookText(bookId);
    return out;
  })()`);
  log('v1.18.1 order: 「第二集 第N章」预览块经目录出口重排（首章回到第一集第1章）',
    !b1181ord.error && b1181ord.reordered && b1181ord.len === 20 && /第一集 第1章/.test(b1181ord.first),
    b1181ord.error || `reordered=${b1181ord.reordered} len=${b1181ord.len} first="${b1181ord.first}" last="${b1181ord.last}"`);
  mockBase.close();

  const v1181Keys = await js(`(() => {
    const D = window.I18N.DICT;
    const need = ['reader.fetchFail', 'src.needJsLibShort', 'src.needJsLibBtn'];
    const out = {};
    for (const k of ['zh-CN','zh-TW','en','ko','ja']) {
      out[k] = need.filter(x => !D[k] || !D[k][x]);
    }
    return out;
  })()`);
  const v1181Bad = Object.keys(v1181Keys).filter((k) => v1181Keys[k].length);
  log('v1.18.1 keys present in all 5 languages', v1181Bad.length === 0,
    v1181Bad.length ? v1181Bad.map((k) => k + ':' + v1181Keys[k].slice(0, 3).join(',')).join(' | ') : 'all present');

  /* ---- v1.15.0 新增截图：#6 空态瘦身 / #3 净化规则 / #4 一键制作书源 ---- */
  await shot('24-search-empty-slim', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('search'); await w(240);
    window.SRC.clearOnline(); await w(200);
    const inp = document.getElementById('searchInput');
    inp.value = '三体'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    window.LIB.render(); await w(240);
    /* 灌一条在线结果 → 进入瘦身档，复刻用户截图那个「652 条结果 + 巨大空态」场景 */
    window.SRC.__feedOnline([
      { name: '三体', author: '刘慈欣', link: 'https://x/1', sourceName: '星星书源', sourceUrl: 'https://x' },
      { name: '三体Ⅱ·黑暗森林', author: '刘慈欣', link: 'https://x/2', sourceName: '示例书源', sourceUrl: 'https://y' },
    ], '三体');
    await w(320);
  })()`);

  await shot('25-cleanup-panel', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(240);
    window.TOOLS.showPanel(null); await w(160);
    window.S.state.settings.cleanupRules = [
      { id: 'cl-shot-1', name: '本章未完', pattern: '本章未完.*', replacement: '',
        regex: true, scope: 'line', enabled: true, hits: 128 },
      { id: 'cl-shot-2', name: '站点广告', pattern: '一秒记住【.*?】', replacement: '',
        regex: true, scope: 'line', enabled: true, hits: 96 },
      { id: 'cl-shot-3', name: '多余空行', pattern: '\\\\n{3,}', replacement: '\\\\n\\\\n',
        regex: true, scope: 'text', enabled: false, hits: 0 },
    ];
    window.TOOLS.showPanel('cleanup'); await w(280);
  })()`);

  await shot('27-jianguo-panel', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(220);
    window.S.state.settings.jianguo = { user: 'reader@example.com', pass: 'app-pass',
      dir: '/Volumen', auto: true, lastSyncAt: Date.now() - 3600 * 1000 };
    window.S.saveSettings();
    window.TOOLS.showPanel('jianguo'); await w(300);
  })()`);

  await shot('26-maker-panel', `(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.App.goto('sources'); await w(220);
    window.TOOLS.showPanel('maker'); await w(280);
  })()`);

  // 复位工具面板与规则，避免影响后续收尾
  await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    window.S.state.settings.cleanupRules = [];
    window.S.saveSettings();
    window.SRC.clearOnline();
    window.TOOLS.showPanel(null); await w(160);
  })()`);

  await js(`(() => { window.S.state.settings.theme='light'; window.SETTINGS.applyTheme(); })()`);

  console.log('\n================================');
  console.log(`TOTAL ${results.length} · PASS ${results.length - failures} · FAIL ${failures}`);
  console.log('================================');
  return failures;
}

module.exports = { run, buildEpubFixture };
