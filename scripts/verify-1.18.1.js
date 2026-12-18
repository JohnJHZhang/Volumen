#!/usr/bin/env node
/*
 * v1.18.1 端到端验证
 *
 * 覆盖四件事：
 *   A. 章节排序：复合编号（「第二十一集 第29章 …」）解析与预览块重排
 *   B. 登录脚本缺 jsLib 诊断（needsJsLib / missingIdent / 可读原因）
 *   C. 换源：新源详情 + 目录落盘 + 按需抓取正文（含本地 mock 站点）
 *   D. 登录面板跟随当前书源行（DOM 位置逻辑：源码契约）
 *   E. i18n ×5 对齐 + 版本号 1.18.1
 *
 * 用法：node scripts/verify-1.18.1.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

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

/* ================================================================== */
(async () => {
  const rt = require(path.join(ROOT, 'lib/legado-runtime.js'));
  const eng = require(path.join(ROOT, 'lib/source-engine.js'));
  const co = require(path.join(ROOT, 'lib/chapter-order.js'));
  const store = require(path.join(ROOT, 'lib/store.js'));

  /* ==================================================================
     A. 章节排序：复合编号
     ================================================================== */
  group('A. 章节排序：集/篇/部/卷 + 章 复合编号');

  const p1 = co.chapterNum('第二十一集 第29章 星辰');
  ok('复合编号解析出章号 29', p1 && p1.num === 29, JSON.stringify(p1));
  ok('复合编号解析出卷号 21', p1 && p1.vol === 21, JSON.stringify(p1));
  const p2 = co.chapterNum('第十二集 第27章 永恒 （大结局）');
  ok('「第十二集 第27章」解析为 {vol:12, num:27}', p2 && p2.vol === 12 && p2.num === 27, JSON.stringify(p2));
  const p3 = co.chapterNum('第五篇 第11章 独自留下');
  ok('「第五篇 第11章」同样按复合编号解析', p3 && p3.vol === 5 && p3.num === 11, JSON.stringify(p3));
  const p4 = co.chapterNum('第二十一集');
  ok('只有集号时标成 volOnly', p4 && p4.volOnly === true && p4.num === 21, JSON.stringify(p4));
  const p5 = co.chapterNum('第29章 星辰');
  ok('普通「第 N 章」不受影响', p5 && p5.num === 29 && !p5.vol, JSON.stringify(p5));

  /* 合成用例：预览块（第二集后 3 章倒序）+ 正文（第一集 1..5 + 第二集 1..12） */
  const mk = (t) => ({ title: t, url: 'u:' + t, text: '' });
  const mkList = () => [
    mk('第二集 第12章 十二'), mk('第二集 第11章 十一'), mk('第二集 第10章 十'),
    ...Array.from({ length: 5 }, (_, i) => mk('第一集 第' + (i + 1) + '章 标题' + (i + 1))),
    ...Array.from({ length: 12 }, (_, i) => mk('第二集 第' + (i + 1) + '章 标题' + (i + 1))),
  ];
  const rA = co.sortChapters(mkList());
  ok('复合编号预览块被识别并重排', rA.reordered === true && rA.reason === 'preview-block-front',
    rA.reason);
  ok('重排后条目数不变（20）', rA.chapters.length === 20, String(rA.chapters.length));
  ok('重排后首章是「第一集 第1章」', rA.chapters[0] && rA.chapters[0].title === '第一集 第1章 标题1',
    rA.chapters[0] && rA.chapters[0].title);
  ok('同集内按章号不递减（第二集 1..12 顺序不乱）',
    (() => {
      const s = rA.chapters.map((c) => co.chapterNum(c.title)).filter((p) => p && p.vol === 2);
      for (let i = 1; i < s.length; i += 1) if (s[i].num < s[i - 1].num) return false;
      return s.length === 15 && s[0].num === 1 && s[s.length - 1].num === 12;
    })());

  /* 预览块与正文重合（同号同题）时，重复项折掉且 remap 指向保留项 */
  const mkDup = () => [
    mk('第二集 第12章 标题12'), mk('第二集 第11章 标题11'), mk('第二集 第10章 标题10'),
    ...Array.from({ length: 5 }, (_, i) => mk('第一集 第' + (i + 1) + '章 标题' + (i + 1))),
    ...Array.from({ length: 12 }, (_, i) => mk('第二集 第' + (i + 1) + '章 标题' + (i + 1))),
  ];
  const rD = co.sortChapters(mkDup());
  ok('重合预览项被折掉（17 项 → 17 项保留 12+5）', rD.reordered === true && rD.chapters.length === 17,
    `len=${rD.chapters.length} reason=${rD.reason}`);
  ok('remap 把被折掉的旧下标指到保留项',
    typeof rD.remap === 'function' && rD.remap(0) === rD.chapters.findIndex((c) => c.title === '第二集 第12章 标题12'),
    `remap(0)=${rD.remap && rD.remap(0)}`);

  /* 真实书库样本（若存在） */
  const realBook = path.join(os.homedir(), 'Library/Application Support/Volumen/library/books/net-07ab3eb432c7a81f.json');
  if (fs.existsSync(realBook)) {
    try {
      const raw = JSON.parse(fs.readFileSync(realBook, 'utf8'));
      const rr = co.sortChapters(raw.chapters || []);
      ok('真实样本（吞噬星空2起源大陆 490 章）重排后同卷内单调',
        Array.isArray(rr.chapters) && rr.chapters.length > 0 &&
        (() => {
          const s = rr.chapters.map((c) => co.chapterNum(c.title)).filter(Boolean);
          let prevVol = null; let prevNum = -1;
          for (const p of s) {
            const v = p.vol || prevVol;
            if (v === prevVol && p.num < prevNum) return false;
            prevVol = v; prevNum = p.num;
          }
          return true;
        })(), `len=${rr.chapters && rr.chapters.length} reason=${rr.reason}`);
    } catch (e) {
      lines.push('  SKIP  真实样本读取失败：' + e.message);
    }
  } else {
    lines.push('  SKIP  真实书库样本不在本机（' + realBook + '）');
  }

  /* ==================================================================
     B. 登录脚本缺 jsLib 诊断
     ================================================================== */
  group('B. 登录脚本缺 jsLib 诊断');

  const srcNoLib = {
    name: '无库源', url: 'https://nolib.test', jsLib: '',
    login: { url: "let base = host[0];\nfunction login(){ java.toast('ok'); }" },
    loginUi: '[]',
  };
  const b1 = await rt.runLegadoLogin(srcNoLib, { mode: 'account', username: 'u', password: 'p' }, {});
  ok('缺 jsLib：返回 ok:false', b1.ok === false);
  ok('缺 jsLib：needsJsLib=true', b1.needsJsLib === true);
  ok('缺 jsLib：hasJsLib=false', b1.hasJsLib === false);
  ok('缺 jsLib：missingIdent=host', b1.missingIdent === 'host', b1.missingIdent);
  ok('缺 jsLib：原因说明缺公共函数库（不再只报 host is not defined）',
    /缺少公共函数库（jsLib）/.test(b1.reason) && /host/.test(b1.reason) && /重新导入/.test(b1.reason),
    b1.reason);

  const srcWithLib = {
    name: '有库源', url: 'https://withlib.test',
    jsLib: "var host = ['https://withlib.test'];",
    login: { url: "let base = host[0];\nfunction login(){ java.toast('登录成功'); }" },
    loginUi: '[]',
  };
  const b2 = await rt.runLegadoLogin(srcWithLib, { mode: 'account', username: 'u', password: 'p' }, {});
  ok('带 jsLib：正常走通脚本（loggedIn=true）', b2.ok === true && b2.loggedIn === true, b2.reason);
  ok('带 jsLib：needsJsLib=false', b2.needsJsLib === false);

  const srcBadLib = {
    name: '坏库源', url: 'https://badlib.test',
    jsLib: 'var host = [ ;',
    login: { url: 'let base = host[0];' },
    loginUi: '[]',
  };
  const b3 = await rt.runLegadoLogin(srcBadLib, { mode: 'account', username: 'u', password: 'p' }, {});
  ok('jsLib 语法错：needsJsLib=true 且原因指出 jsLib 加载失败',
    b3.needsJsLib === true && /公共函数库（jsLib）加载失败/.test(b3.reason), b3.reason);

  const srcOther = {
    name: '别的问题', url: 'https://other.test',
    jsLib: "var host = ['https://other.test'];",
    login: { url: 'let x = notInLib[0];' },
    loginUi: '[]',
  };
  const b4 = await rt.runLegadoLogin(srcOther, { mode: 'account', username: 'u', password: 'p' }, {});
  ok('脚本自身未定义变量：needsJsLib=false 且指明变量名',
    b4.needsJsLib === false && b4.missingIdent === 'notInLib' && /notInLib/.test(b4.reason), b4.reason);

  /* 源码契约：doImport 按 URL 补齐 jsLib / login.ui；其余导入路径也补齐 */
  const srcJs = read('src/js/sources.js');
  ok('doImport 建立 byUrl 索引（同 URL 不同名也补齐）', /const byUrl = new Map\(\)/.test(srcJs) && /byUrl\.get\(String\(s\.url \|\| ''\)\)/.test(srcJs));
  ok('doImport 补齐 jsLib / login.ui', /if \(!old\.jsLib && s\.jsLib\) \{ old\.jsLib = s\.jsLib; patched = true; \}/.test(srcJs));
  ok('登录面板缺 jsLib 时给出可读提示', /needJsLib/.test(srcJs) && /showLoginMsg\(/.test(srcJs));
  ok('登录面板缺 jsLib 时带「重新导入」按钮', /src\.needJsLibBtn/.test(srcJs));
  const toolsJs = read('src/js/tools.js');
  ok('坚果云合并补齐 jsLib / login.ui', /if \(!old\.jsLib && s\.jsLib\) \{ old\.jsLib = s\.jsLib; patched = true; \}/.test(toolsJs) && /healed\+\+/.test(toolsJs));
  const mainJs = read('main.js');
  ok('maker:import 同 URL 更新时保留旧 jsLib', /if \(dup && !row\.jsLib && dup\.jsLib\) row\.jsLib = dup\.jsLib/.test(mainJs));
  ok('jianguo:downloadSources 走 normalizeSource', /jianguo:downloadSources[\s\S]{0,600}engine\.normalizeSource/.test(mainJs));

  /* ==================================================================
     C. 换源：新源目录落盘 + 按需抓章
     ================================================================== */
  group('C. 换源：新源目录落盘 + 按需抓正文');

  const preload = read('preload.js');
  ok('preload 暴露 saveBookToc', /saveBookToc: \(payload\) => invoke\('book:saveToc', payload\)/.test(preload));
  ok('preload 暴露 fetchBookChapter', /fetchBookChapter: \(payload\) => invoke\('book:fetchChapter', payload\)/.test(preload));
  ok('main 注册 book:saveToc', /handle\('book:saveToc'/.test(mainJs));
  ok('main 注册 book:fetchChapter', /handle\('book:fetchChapter'/.test(mainJs));
  ok('book:saveToc 落盘并清排序缓存',
    /handle\('book:saveToc'[\s\S]{0,700}store\.saveBookText\(bookId, chapters\)[\s\S]{0,200}store\.clearOrderCache\(bookId\)/.test(mainJs));
  ok('book:fetchChapter 用当前源抓正文并回写',
    /handle\('book:fetchChapter'[\s\S]{0,1400}engine\.fetchChapter\(source, url\)[\s\S]{0,700}store\.saveBookText\(bookId, raw\.chapters\)/.test(mainJs));

  const libJs = read('src/js/library.js');
  ok('LIB.applySource 走 sourceDetailToc 拿新源详情 + 目录',
    /LIB\.applySource = async function[\s\S]{0,1600}sourceDetailToc\(src, r\.link\)/.test(libJs));
  ok('LIB.applySource 把新目录写入 books/<id>.json',
    /saveBookToc\(\{ bookId: id, chapters \}\)/.test(libJs));
  ok('LIB.applySource 标记 textStale 并重置 tocOrderFixed',
    /textStale: true[\s\S]{0,80}tocOrderFixed: false/.test(libJs));
  ok('LIB.applySource 读取旧目录按标题对齐进度', /bookChapters\(id\)/.test(libJs) && /matchChapterIndex\(chapters, oldChapter, oldTitle, oldTotal\)/.test(libJs));

  const rdJs = read('src/js/reader.js');
  ok('阅读器翻到空正文章节时按需抓取',
    /const needFetch = b\.format === 'NET' && b\.link/.test(rdJs) && /fetchBookChapter\(\{ bookId: b\.id, index, source: src \}\)/.test(rdJs));
  ok('按需抓取失败时给出可读提示', /t\('reader\.fetchFail'/.test(rdJs));

  /* 行为层：本地 mock 站点跑 detail+toc → store 落盘 → 按需抓章回写 */
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'volumen-verify-1181-'));
  store.init(tmpRoot);
  eng.setNetFetcher(async (url) => {
    const u = new URL(url);
    if (u.pathname === '/detail/1') {
      return { status: 200, body: '<h1>新源书名</h1><span class="author">新作者</span><div class="intro">新源简介</div><a class="toc" href="/toc/1">目录</a>', headers: {} };
    }
    if (u.pathname === '/toc/1') {
      const dd = Array.from({ length: 5 }, (_, i) => `<dd><a href="/ch/${i + 1}">第一集 第${i + 1}章 标题${i + 1}</a></dd>`).join('');
      return { status: 200, body: `<div id="list">${dd}</div>`, headers: {} };
    }
    if (u.pathname.startsWith('/ch/')) {
      const n = u.pathname.split('/').pop();
      return { status: 200, body: `<h1>第一集 第${n}章 标题${n}</h1><div id="content"><p>这是第${n}章的正文，内容足够长以便通过清洗规则，不会被当成导航行丢弃。</p></div>`, headers: {} };
    }
    return { status: 404, body: 'nf', headers: {} };
  });
  const mockSrv = http.createServer((req, res) => { res.writeHead(404); res.end('nf'); });
  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mockSrv.address().port;
  mockSrv.close();

  const newSrc = {
    name: '新源', url: mockBase, enabled: true,
    detail: { name: 'h1@text', author: '.author@text', intro: '.intro@text', tocUrl: 'a.toc@href' },
    toc: { list: '#list@tag.dd', name: 'a@text', link: 'a@href' },
    chapter: { title: 'h1@text', content: '#content@html' },
  };
  const dto = await eng.fetchDetailAndToc(newSrc, mockBase + '/detail/1');
  ok('新源详情拿到书名/作者/简介',
    dto.detail.name === '新源书名' && dto.detail.author === '新作者' && dto.detail.intro === '新源简介',
    JSON.stringify(dto.detail));
  ok('新源目录拿到 5 章且标题为集章格式', dto.chapters.length === 5 && /第一集 第1章/.test(dto.chapters[0].title),
    String(dto.chapters.length));
  ok('tocErr 为空', dto.tocErr === '', dto.tocErr);

  /* 模拟 book:saveToc 的落盘形态：正文留空、url 保留 */
  const bookId = 'net-verify-1181';
  store.saveBookText(bookId, dto.chapters.map((c) => ({ title: c.title, url: c.url, text: '' })));
  store.clearOrderCache(bookId);
  const saved = store.loadBookText(bookId);
  ok('目录已落盘（books/<id>.json）且正文为空',
    saved && saved.chapters && saved.chapters.length === 5 && saved.chapters.every((c) => c.text === '' && c.url));
  ok('落盘目录保留章节地址', /\/ch\/1$/.test(saved.chapters[0].url), saved.chapters[0].url);

  /* 按需抓章：用落盘里的 url 抓第一章 */
  const ch1 = await eng.fetchChapter(newSrc, saved.chapters[0].url);
  ok('按需抓章拿到正文', /第1章的正文/.test(ch1.content), ch1.content.slice(0, 60));
  saved.chapters[0].text = ch1.content;
  store.saveBookText(bookId, saved.chapters);
  const saved2 = store.loadBookText(bookId);
  ok('正文回写后再次读取可见', /第1章的正文/.test(saved2.chapters[0].text));
  ok('其余章节仍为空（真正按需）', saved2.chapters.slice(1).every((c) => c.text === ''));

  /* 卷节点（无 url）不应被当正文抓 */
  const volChapters = [{ title: '第一集', url: '', isVolume: true }];
  store.saveBookText('net-verify-vol', volChapters.map((c) => ({ title: c.title, url: c.url, text: '', isVolume: true })));
  const savedVol = store.loadBookText('net-verify-vol');
  ok('卷节点 isVolume 标记保留', savedVol.chapters[0].isVolume === true);

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  /* ==================================================================
     D. 登录面板跟随当前书源行
     ================================================================== */
  group('D. 登录面板跟随当前登录书源行');

  ok('placeLoginPanel 存在', /function placeLoginPanel\(\)/.test(srcJs));
  ok('render 重建列表后重挂登录面板', /placeLoginPanel\(\);\s*\n\s*updateDelBtn\(\);/.test(srcJs));
  ok('openLogin 展开面板前先调用 placeLoginPanel', /placeLoginPanel\(\);[\s\S]{0,120}panel\.classList\.add\('on'\);/.test(srcJs));
  ok('closeLogin 收起后把面板放回列表之后', /function closeLogin\(\)[\s\S]{0,300}placeLoginPanel\(\);/.test(srcJs));
  ok('面板插到当前书源行之后（insertAdjacentElement afterend）',
    /row\.insertAdjacentElement\('afterend', panel\)/.test(srcJs));
  ok('行不在当前列表时面板回列表后并收起',
    /if \(SRC\.loginId\) panel\.classList\.remove\('on'\)/.test(srcJs));
  const css = read('src/css/app.css');
  ok('CSS 为行下方面板留出间距', /#srcList > #srcPanelLogin\.on/.test(css));

  /* ==================================================================
     E. i18n ×5 对齐 + 版本号 1.18.1
     ================================================================== */
  group('E. i18n 五语言对齐');
  const i18n = read('src/js/i18n.js');
  const newKeys = ['reader.fetchFail', 'src.needJsLibShort', 'src.needJsLibBtn'];
  const miss = [];
  for (const k of newKeys) {
    const n = (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;
    if (n < 5) miss.push(k + '×' + n);
  }
  ok('3 个新词条 × 5 语言齐全', miss.length === 0, miss.join(' '));

  group('F. 版本号 1.18.1');
  const html = read('src/index.html');
  ok('package.json 为 1.18.1', /"version":\s*"1\.18\.1"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.18.1', /id="appVersion"[^>]*>v1\.18\.1</.test(html));
  ok('index.html 关于页版本为 v1.18.1', /id="aboutVer">v1\.18\.1</.test(html));
  ok('app.js 兜底版本为 1.18.1', (read('src/js/app.js').match(/1\.18\.1/g) || []).length >= 2);
  ok('冒烟版本断言已更新为 v1.18.1', /mk1173\.version === 'v1\.18\.1'/.test(read('.devtools/smoke.js')));

  /* ================================================================== */
  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('验证脚本异常：', e && e.stack || e);
  process.exit(1);
});
