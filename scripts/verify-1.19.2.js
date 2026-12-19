#!/usr/bin/env node
/*
 * v1.19.2 端到端验证
 *
 * 覆盖三处修复 + 版本号：
 *   A. #1 阅读器目录第一章点不动（拖拽区穿透全屏覆盖层）
 *   B. #2 在线书源正文显示「（本章内容为空）」（空正文规则兜底 / 占位符判定 /
 *        历史无 url 章节按标题回补地址 / 目录预览块错序）
 *   C. #3 书架中在线书源书籍不显示书名（name/title 兜底 / undefined 覆盖 / 回填）
 *   D. 版本号 1.19.2
 *
 * 用法：node scripts/verify-1.19.2.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
const lines = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; lines.push('  PASS  ' + name); }
  else { fail += 1; lines.push('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function group(title) { lines.push('\n' + title); }

(async () => {
  const E = require(path.join(ROOT, 'lib/source-engine.js'));
  const CO = require(path.join(ROOT, 'lib/chapter-order.js'));
  const M = require(path.join(ROOT, 'lib/source-maker.js'));

  /* ==================================================================
     A. #1 目录第一章点不动
     ================================================================== */
  group('A. #1 阅读器目录第一章可点击（拖拽区穿透修复）');

  const css = read('src/css/app.css');
  const rdRule = (css.match(/\.reader\s*\{[\s\S]*?\n\}/) || [''])[0];
  ok('.reader 规则块显式声明 -webkit-app-region: no-drag', /-webkit-app-region:\s*no-drag/.test(rdRule));
  ok('覆盖层统一 no-drag（.comic/.abook/.privlock/.menu/.scrim/.sheet/.rd-pop/.rd-selbar/.job）',
    /\.comic,\s*\.abook,\s*\.privlock,\s*\.menu,\s*\.scrim,\s*\.sheet,\s*\.rd-pop,\s*\.rd-selbar,\s*\.job\s*\{[\s\S]{0,80}-webkit-app-region:\s*no-drag/.test(css));
  ok('.rd-toc-item cursor 为 pointer', /\.rd-toc-item\s*\{[\s\S]{0,200}cursor:\s*pointer/.test(css));
  ok('阅读器顶栏自身仍保留 drag（不被误伤）', /\.rd-bar\s*\{[^}]*-webkit-app-region:\s*drag/.test(css));

  const rd = read('src/js/reader.js');
  ok('目录点击走容器事件委托 pointerdown', /list\.addEventListener\('pointerdown'/.test(rd));
  ok('委托里按 data-i 调 RD.goChapter', /closest\('\.rd-toc-item'\)[\s\S]{0,260}RD\.goChapter\(i,\s*true\)/.test(rd));
  ok('新增 syncToc 统一同步目录高亮', /const syncToc = \(\) =>/.test(rd));
  ok('lastChapter 脏数据先归一化成整数', /const rawLast = Number\(b\.lastChapter\)/.test(rd) && /Number\.isFinite\(rawLast\)/.test(rd));
  ok('阅读器顶栏书名缺失时兜底「未命名」', /#rdTitle'\)\.textContent\s*=\s*String\(b\.title \|\| ''\)\.trim\(\) \|\| t\('nav\.untitled'\)/.test(rd));

  /* ==================================================================
     B. #2 「（本章内容为空）」
     ================================================================== */
  group('B1. #2 引擎层：空正文规则兜底（lib/source-engine.js）');

  const engText = read('lib/source-engine.js');
  ok('CONTENT_FALLBACKS 含 #nr1@html', /'#nr1@html'/.test(engText));
  ok('新增 contentLoosePick 文本块兜底', /function contentLoosePick\(/.test(engText));
  ok('fetchChapter 先剥规则选项段（splitRuleOptions(rule.content)）',
    /P\.splitRuleOptions\(String\(rule\.content \|\| ''\)\)/.test(engText));
  ok('空正文抛错（不再静默返回空串）', /正文规则没有抽到内容/.test(engText));
  ok('有渲染能力时按需 fetchRendered 重试', /fetchRendered\(chapterUrl/.test(engText));
  ok('新增目录预览块剔除 dropTocPreviewGroups', /function dropTocPreviewGroups\(/.test(engText));
  ok('空目录规则兜底按有效章节数择优（不再第一个非空就停）',
    /for \(let fi = 0; fi < TOC_FALLBACKS\.length; fi \+= 1\)/.test(engText) && /score > best\.score/.test(engText));

  /*
   * 真实站点夹具（第一版主 m.diyibanzhu3.online 的页面形态）：
   *   - 详情页两段 ul.list 都是 .chapter-list li：前一段是「最新章节」预览（06,05,04），
   *     后一段是完整目录（01..06）；
   *   - 正文容器是 #nr1，正文里大量 <br> 分段。
   */
  const detailHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>新婚小娇妻</title></head><body>
<h1>新婚小娇妻</h1><div class="book-intro">简介文字</div>
<div class="mod block update chapter-list"><div class="hd"><h4>最新章节</h4></div><div class="bd">
<ul class="list">
<li><a href="/view/6.html">【新婚小娇妻】（06）（完）</a> 06-06</li>
<li><a href="/view/5.html">【新婚小娇妻】（05）</a> 06-06</li>
<li><a href="/view/4.html">【新婚小娇妻】（04）</a> 06-06</li>
</ul></div></div>
<div class="mod block update chapter-list"><div class="hd"><h4>章节列表</h4></div><div class="bd">
<ul class="list">
<li><a href="/view/1.html">【新婚小娇妻】（01）</a> 06-06</li>
<li><a href="/view/2.html">【新婚小娇妻】（02）</a> 06-06</li>
<li><a href="/view/3.html">【新婚小娇妻】（03）</a> 06-06</li>
<li><a href="/view/4.html">【新婚小娇妻】（04）</a> 06-06</li>
<li><a href="/view/5.html">【新婚小娇妻】（05）</a> 06-06</li>
<li><a href="/view/6.html">【新婚小娇妻】（06）（完）</a> 06-06</li>
</ul></div></div>
<div class="rec"><ul class="list"><li><a href="/list/9001.html">推荐别的书</a></li><li><a href="/list/9002.html">另一本推荐</a></li></ul></div>
</body></html>`;
  const bodyText = '正文内容第一段，这是一段足够长的章节正文文字，用来通过两百字门槛。'.repeat(8);
  const chapterHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第1章</title></head><body>
<div id="nr1">${bodyText}<br />${bodyText}<br />${bodyText}</div></body></html>`;

  const routes = {
    '/list/5965.html': detailHtml,
    '/view/1.html': chapterHtml,
    '/view/2.html': chapterHtml,
    '/view/3.html': chapterHtml,
  };
  E.setNetFetcher(async (url) => {
    const u = new URL(url);
    const b = routes[u.pathname];
    if (b == null) return { status: 404, body: '', headers: {} };
    return { status: 200, body: b, headers: {} };
  });
  E.setRenderer(async () => null);

  const emptySrc = {
    name: 'm.diyibanzhu3.online', url: 'https://m.diyibanzhu3.online',
    search: { url: 'https://m.diyibanzhu3.online/wap.php?action=search', method: 'POST', body: 'wd={{key}}&objectType=2', list: 'ul > li', name: 'a@text', link: 'a@href' },
    detail: { name: 'h1@text', intro: '.book-intro' },
    toc: { list: '', name: '@text', link: '@href' },
    chapter: { content: '' },
  };

  const toc = await E.fetchToc(emptySrc, 'https://m.diyibanzhu3.online/list/5965.html');
  ok('空目录规则兜底抽到完整 6 章（不是 3 条预览）', toc.length === 6, `len=${toc.length} titles=${toc.map((c) => c.title).join('|')}`);
  ok('目录顺序从 01 到 06（预览块 06,05,04 不在前）',
    /（01）/.test(toc[0].title) && /（06）/.test(toc[5].title),
    toc.map((c) => c.title).join(' | '));

  const ch = await E.fetchChapter(emptySrc, 'https://m.diyibanzhu3.online/view/1.html', { title: toc[0].title });
  ok('空正文规则兜底抽到 #nr1 正文（≥200 字）', ch.content.length >= 200, `len=${ch.content.length}`);
  ok('正文内容来自 #nr1', ch.content.includes('正文内容第一段'), ch.content.slice(0, 40));

  /* 预览块剔除函数的直接行为（含多卷书不误伤） */
  const volHtml = '<ul>' +
    Array.from({ length: 3 }, (_, v) => '<li><a href="/v' + v + '/1.html">第一卷' + v + ' 第1章</a></li><li><a href="/v' + v + '/2.html">第一卷' + v + ' 第2章</a></li>').join('') +
    '</ul><ul><li><a href="/v0/1.html">第一卷 第1章</a></li><li><a href="/v0/2.html">第一卷 第2章</a></li></ul>';
  ok('不同容器且互不包含的节点不误删（多卷目录）', (() => {
    const X = require(path.join(ROOT, 'lib/extract.js'));
    const nodes = X.nodesOf(volHtml, 'li').nodes;
    return nodes.length === 8;
  })());

  group('B2. #2 持久化层：占位符判定与历史章节回补（main.js）');

  const mainJs = read('main.js');
  ok('定义 PLACEHOLDER_RE / isPlaceholder', /const PLACEHOLDER_RE = /.test(mainJs) && /function isPlaceholder\(/.test(mainJs));
  ok('book:chapter 把占位符当空正文返回', /text: isPlaceholder\(rawText\) \? '' : withClean\(rawText\)/.test(mainJs));
  ok('book:fetchChapter 遇到占位符视为未抓取（重新抓）', /if \(!isPlaceholder\(ch\.text\) && !p\.force\)/.test(mainJs));
  ok('book:fetchChapter 缺 url 时按目录标题回补（resolveChapterUrl）', /resolveChapterUrl/.test(mainJs) && /engine\.fetchToc\(source, tocBase\)/.test(mainJs));
  ok('book:fetchChapter 抓不到正文不写占位符（text 留空）', /const gotText = String\(r\.content \|\| ''\)/.test(mainJs));
  ok('net:downloadBook 把占位符章节视为未抓取', /filter\(\(x\) => !out\[x\.i\] \|\| isPlaceholder\(out\[x\.i\]\.text\)\)/.test(mainJs));
  ok('net:downloadBook 章节记录补存 url', /out\[i\] = \{ title: c\.title \|\| r\.title \|\| '', url: base\.url, text \}/.test(mainJs));

  group('B3. #2 阅读器按需重抓 + 目录重排（src/js/reader.js / lib/chapter-order.js）');

  ok('needFetch 视占位符为空正文', /const ph = \/\^（\(\?:本章内容为空/.test(rd) && /ph\.test\(bodyText\)/.test(rd));

  const short = ['【新婚小娇妻】（06）（完） 06-06', '【新婚小娇妻】（05） 06-06', '【新婚小娇妻】（04） 06-06',
    '【新婚小娇妻】（01） 06-06', '【新婚小娇妻】（02） 06-06', '【新婚小娇妻】（03） 06-06'].map((title) => ({ title }));
  const rs = CO.sortChapters(short);
  ok('短篇「06,05,04,01,02,03」被识别并重排', rs.reordered === true && rs.reason === 'preview-block-front', rs.reason);
  ok('重排后首章为 01、末章为 06', /（01）/.test(rs.chapters[0].title) && /（06）/.test(rs.chapters[5].title),
    rs.chapters.map((c) => c.title).join(' | '));
  ok('括号编号（06）解析为序号 6', (() => { const p = CO.chapterNum('【新婚小娇妻】（06）（完） 06-06'); return p && p.num === 6; })());

  group('B4. #2 一键制作书源目录识别（lib/source-maker.js）');

  const makerText = read('lib/source-maker.js');
  ok('probeToc 剔除预览块分组（dropTocPreviewGroups）', /function dropTocPreviewGroups\(/.test(makerText) && /nodes = dropTocPreviewGroups\(nodes, pageUrl\)/.test(makerText));
  ok('probeToc 跳过「与当前页同模板」的推荐书链接', /hrefTemplate\(abs, pageUrl\) === pageTpl/.test(makerText));
  ok('verifyChain 正文渲染痕迹计入 rendered', /contentRendered/.test(makerText));

  const pt = M.probeToc(detailHtml, 'http://m.diyibanzhu3.online/list/5965.html');
  ok('probeToc 在真实详情页上选中 .chapter-list li（不是 ul li）', pt && pt.sel === '.chapter-list li', JSON.stringify(pt && pt.sel));
  ok('probeToc 计数为完整 6 章（推荐书不混入）', pt && pt.count === 6, pt && String(pt.count));

  /* ==================================================================
     C. #3 在线书源书籍不显示书名
     ================================================================== */
  group('C. #3 书名兜底（main.js / state.js / library.js / app.js）');

  ok('net:downloadBook 书名按 name/title 双字段兜底', /title: book\.name \|\| book\.title \|\| ''/.test(mainJs));
  ok('net:downloadBook author/sourceName/sourceId 一并兜底',
    /author: book\.author \|\| book\.name \|\| book\.title \|\| ''/.test(mainJs) && /sourceName: book\.sourceName \|\| \(source && source\.name\) \|\| ''/.test(mainJs));
  ok('net:addToShelf 书名 name 兜底', /title: d\.name \|\| book\.name \|\| book\.title \|\| ''/.test(mainJs));

  const stateJs = read('src/js/state.js');
  ok('upsertBook 过滤 undefined（不再覆盖旧字段）', /if \(book\[k\] !== undefined\) clean\[k\] = book\[k\]/.test(stateJs));

  const lib = read('src/js/library.js');
  ok('LIB.downloadNet 同时传 name 与 title', /book: \{ name: b\.title, title: b\.title,/.test(lib));
  ok('渲染层统一 bookTitle 兜底「未命名」', /function bookTitle\(b\)/.test(lib) && /return s \|\| t\('nav\.untitled'\)/.test(lib));
  ok('渲染层不再直接 esc(b.title)', !/esc\(b\.title\)/.test(lib));
  ok('新增 backfillTitles 启动回填历史书名', /LIB\.backfillTitles = async function/.test(lib) && /window\.folio\.sourceDetail\(src, b\.link\)/.test(lib));

  const appJs = read('src/js/app.js');
  ok('启动时触发 backfillTitles', /LIB\.backfillTitles\(\)/.test(appJs));

  /* ==================================================================
     D. 版本号 1.19.2
     ================================================================== */
  group('D. 版本号 1.19.2');
  const htmlNow = read('src/index.html');
  ok('package.json 为 1.19.2', /"version":\s*"1\.19\.2"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.19.2', /id="appVersion"[^>]*>v1\.19\.2</.test(htmlNow));
  ok('index.html 关于页版本为 v1.19.2', /id="aboutVer">v1\.19\.2</.test(htmlNow));
  ok('app.js 兜底版本为 1.19.2', (read('src/js/app.js').match(/'1\.19\.2'/g) || []).length >= 2);
  ok('冒烟版本断言已更新为 v1.19.2', /mk1173\.version === 'v1\.19\.2'/.test(read('.devtools/smoke.js')));

  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('验证脚本异常：', e && e.stack || e);
  process.exit(1);
});
