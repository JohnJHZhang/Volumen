/*
 * v1.17.0（#4a）网页搜书 验证。
 *
 * 参考 MoRead「网页搜书（搜索页的一种模式）」：
 *   搜索框左侧下拉【书源 / 网页】；网页模式用搜索引擎找站（必应/百度/搜狗/360）；
 *   也可以把小说站的网址直接粘进来；抓回页面后在本机识别目录与正文，认得出就能入架。
 *
 * 判定全在主进程 web:fetch 里做，所以要验证的是「六类分类是否分得准」：
 *   serp     搜索引擎结果页 → 拆出站点列表
 *   toc      目录页（≥3 章）→ 可入架
 *   content  正文页（≥200 字）→ 可入架
 *   book     像书的详情页 → 提示再跟一次目录
 *   blocked  反爬 / 验证页 / HTTP≥400 → 给可读原因
 *   unknown  认不出来
 *
 * 另外三件容易出错的：
 *   ① web:makeSource 必须返回**内部规范化格式**（url/toc.list/chapter.content），
 *      否则入架成功但一章都抓不到；
 *   ② 入架后书源真的进了 index.sources，且同站第二次入架复用同一个源（不堆重复）；
 *   ③ 模式切换：书源 ↔ 网页 互斥，网页模式要拦住书源检索。
 */
'use strict';

const path = require('path');
const http = require('http');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-websearch-1170'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 本地假站点：覆盖六类页面 + 一个假搜索引擎 ---------- */
let BASE = '';

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = req.url || '';
      res.setHeader('content-type', 'text/html; charset=utf-8');

      /* 假必应结果页：域名用 bing.test 骗过 isSerpHost 判定 */
      if (/^\/serp/.test(u)) {
        /*
         * 真实结果页的每条结果都指向**不同的外部站点**。
         * 早期版本这里全用 127.0.0.1 生成，被「同 host 跳过」的规则正确剔掉了，
         * 于是 serpProbe 剩 0 条 —— 那是测试数据不真实，不是逻辑错。
         */
        const items = [
          ['某小说站 - 免费在线阅读', 'http://book-a.test/toc/1'],
          ['另一站 · 全文阅读', 'http://book-b.test/book/1'],
          ['笔趣阁最新章节列表', 'http://book-c.test/list'],
          ['顶点小说 在线阅读', 'http://book-d.test/'],
          ['无弹窗小说网', 'http://book-e.test/x/1'],
          ['图片', 'http://book-f.test/nav'],
          ['某某ICP备12345号', 'http://example.org/beian'],
        ];
        res.end(`<html><head><title>搜索结果</title></head><body>
          <ol id="b_results">${items.map(([t, h]) =>
            `<li class="b_algo"><h2><a href="${h}">${t}</a></h2></li>`).join('')}
          </ol></body></html>`);
        return;
      }

      /* 目录页：8 章 */
      if (/^\/toc\//.test(u)) {
        res.end(`<html><body><h1 class="bt">目录样本</h1>
          <ul id="list">${Array.from({ length: 8 }, (_, i) =>
            `<li><a href="/c/${i + 1}">第${i + 1}章 正文</a></li>`).join('')}
          </ul></body></html>`);
        return;
      }

      /* 正文页：够长，能过 200 字门槛 */
      if (/^\/c\/|^\/content/.test(u)) {
        const body = ('这是正文段落，用来验证正文识别是否生效。').repeat(30);
        res.end(`<html><body><h1>第一章</h1><div id="content">${body}</div></body></html>`);
        return;
      }

      /* 详情页：有 h1，虽然 host 不像小说站，也判 book */
      if (/^\/book\//.test(u)) {
        res.end('<html><body><h1 class="bt">详情样本</h1><div class="intro">简介</div></body></html>');
        return;
      }

      /* 反爬页：短 + cloudflare 关键词 */
      if (/^\/blocked/.test(u)) {
        res.end('<html><head><title>Just a moment</title></head><body>' +
          '<div class="cf-browser-verification">Checking your browser before accessing. ' +
          'Cloudflare Ray ID</div></body></html>');
        return;
      }

      /* 认不出来：没 h1、没目录、没正文、host 也不像小说站 */
      if (/^\/unknown/.test(u)) {
        res.end('<html><body><p>hi</p></body></html>');
        return;
      }

      res.statusCode = 404;
      res.end('nf');
    });
    srv.listen(0, '127.0.0.1', () => {
      BASE = 'http://127.0.0.1:' + srv.address().port;
      resolve(srv);
    });
  });
}

app.whenReady().then(async () => {
  await startServer();
  await sleep(2500);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.error('no window'); app.exit(2); return; }
  const js = (c) => win.webContents.executeJavaScript(c, true);

  const r = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const B = ${JSON.stringify(BASE)};

    /* ---------- 起手：清空索引，模拟全新安装 ---------- */
    await window.folio.saveIndex({ version: 3, books: [], shelves: [], sources: [] });
    await window.S.load();
    out.sources0 = (window.S.state.index.sources || []).length;

    /* ---------- A：六类分类 ---------- */
    const kinds = {};
    const urls = {
      serp: B + '/serp',
      toc: B + '/toc/1',
      content: B + '/c/1',
      book: B + '/book/1',
      blocked: B + '/blocked',
      unknown: B + '/unknown',
    };
    for (const [k, u] of Object.entries(urls)) {
      let res;
      try { res = await window.folio.webFetch(u, { timeout: 15000 }); } catch (e) {
        res = { ok: false, error: e.message || String(e) };
      }
      kinds[k] = {
        ok: !!(res && res.ok),
        kind: res && res.ok ? res.data.kind : ('ERR:' + ((res && res.error) || '')),
        count: res && res.ok ? ((res.data.items || []).length || res.data.chapters || res.data.words || 0) : 0,
        hasSel: res && res.ok ? !!(res.data.tocSel || res.data.contentSel) : false,
        error: res && res.ok ? (res.data.error || '') : '',
      };
    }
    out.kinds = kinds;

    /* serp 的两条无效项（导航「图片」、备案号）应被过滤掉 */
    out.serpCount = kinds.serp.count;

    /* ---------- B：web:makeSource 返回内部格式 ---------- */
    const mk = await window.folio.webMakeSource({
      url: B + '/toc/1', name: '127.0.0.1',
      tocSel: (await window.folio.webFetch(B + '/toc/1')).data.tocSel, contentSel: '',
    });
    out.made = mk && mk.ok ? {
      ok: true,
      hasUrl: !!mk.data.source.url,
      hasLegadoUrl: !!mk.data.source.bookSourceUrl,
      tocList: (mk.data.source.toc && mk.data.source.toc.list) || '',
      chapterContent: (mk.data.source.chapter && mk.data.source.chapter.content) || '',
      name: mk.data.source.name || '',
    } : { ok: false, error: mk && mk.error };

    /* ---------- C：入架 + 书源入库 + 同站复用 ---------- */
    const d1 = (await window.folio.webFetch(B + '/toc/1')).data;
    const before = (window.S.state.index.sources || []).length;
    await window.WS.addToShelf(d1);
    await w(400);
    const after1 = (window.S.state.index.sources || []).length;
    const book1 = (window.S.state.index.books || [])[0];
    out.add1 = {
      srcDelta: after1 - before,
      bookCount: (window.S.state.index.books || []).length,
      title: book1 ? book1.title : '',
      format: book1 ? book1.format : '',
      chapters: book1 ? book1.chapters : -1,
      sourceId: book1 ? (book1.sourceId || '') : '',
      sourceName: book1 ? (book1.sourceName || '') : '',
      inShelf: book1 ? !!window.S.findBook(book1.id) : false,
    };

    /* 再入一次同站的书：源不该重复增长 */
    const d2 = (await window.folio.webFetch(B + '/toc/1?again=1')).data;
    d2.name = '第二次入架';
    await window.WS.addToShelf(d2);
    await w(400);
    out.add2 = {
      srcDelta: (window.S.state.index.sources || []).length - after1,
      bookCount: (window.S.state.index.books || []).length,
    };

    /* ---------- D：模式切换 ---------- */
    out.mode0 = window.WS.mode();
    window.S.state.settings.searchMode = 'web';
    window.WS.syncModeUI();
    out.modeWeb = window.WS.mode();
    out.barVisible = !document.getElementById('webSearchBar').classList.contains('hide');
    window.S.state.settings.searchMode = 'src';
    window.WS.syncModeUI();
    out.modeSrc = window.WS.mode();
    out.barHidden = document.getElementById('webSearchBar').classList.contains('hide');

    /* ---------- E：网址识别（关键词 vs 网址）---------- */
    out.resolve = [
      window.WS._resolveInput ? window.WS._resolveInput('三体') : '',
      window.WS._resolveInput ? window.WS._resolveInput('https://a.com/b') : '',
      window.WS._resolveInput ? window.WS._resolveInput('www.a.com') : '',
      window.WS._resolveInput ? window.WS._resolveInput('a.com/b') : '',
    ];

    return out;
  })()`);

  console.log('\n=== v1.17.0 网页搜书诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    push(r.sources0 === 0, `起手书源清空（${r.sources0}）`);

    /* A 六类 */
    push(r.kinds.serp.kind === 'serp', `引擎结果页 → ${r.kinds.serp.kind}（需 serp）`);
    push(r.serpCount === 5, `seep 过滤后剩 ${r.serpCount} 条（需 5：导航项与备案号要剔掉）`);
    push(r.kinds.toc.kind === 'toc', `目录页 → ${r.kinds.toc.kind}（需 toc）`);
    push(r.kinds.toc.count === 8, `目录识别 ${r.kinds.toc.count} 章（需 8）`);
    push(r.kinds.toc.hasSel, '目录页给出了 chapterList 选择器');
    push(r.kinds.content.kind === 'content', `正文页 → ${r.kinds.content.kind}（需 content）`);
    push(r.kinds.content.hasSel, '正文页给出了 content 选择器');
    push(r.kinds.book.kind === 'book', `详情页 → ${r.kinds.book.kind}（需 book）`);
    push(r.kinds.blocked.kind === 'blocked', `反爬页 → ${r.kinds.blocked.kind}（需 blocked）`);
    push(r.kinds.blocked.error === 'cloudflare', `反爬原因 = ${r.kinds.blocked.error}（需 cloudflare）`);
    push(r.kinds.unknown.kind === 'unknown', `无关页 → ${r.kinds.unknown.kind}（需 unknown）`);

    /* B 内部格式 */
    push(r.made.ok, 'web:makeSource 成功');
    push(!!r.made.hasUrl, '书源带内部 url 字段（不是 bookSourceUrl）');
    push(!r.made.hasLegadoUrl, '不再残留 Legado 的 bookSourceUrl');
    push(!!r.made.tocList, `目录规则已归一化：${r.made.tocList}`);

    /* C 入架 */
    push(r.add1.srcDelta === 1, `首次入架新增 ${r.add1.srcDelta} 个书源（需 1）`);
    push(r.add1.inShelf, '条目确实进了书架');
    push(r.add1.format === 'NET', `format=${r.add1.format}（需 NET）`);
    push(!!r.add1.title, `书名已登记「${r.add1.title}」`);
    push(!!r.add1.sourceId, 'sourceId 已绑定到书源');
    push(r.add2.srcDelta === 0, `同站再入架书源增长 ${r.add2.srcDelta}（需 0，不能堆重复）`);
    push(r.add2.bookCount === 2, `两本书都在书架（${r.add2.bookCount}）`);

    /* D 模式 */
    push(r.mode0 === 'src', `默认模式 = ${r.mode0}（需 src）`);
    push(r.modeWeb === 'web', `切到网页模式 = ${r.modeWeb}`);
    push(r.barVisible, '网页工具条已显示');
    push(r.modeSrc === 'src' && r.barHidden, '切回书源模式，工具条隐藏');

    /* E 网址识别 */
    push(/bing\.com/.test(r.resolve[0]), `关键词「三体」→ 走引擎（${r.resolve[0].slice(0, 46)}…）`);
    push(r.resolve[1] === 'https://a.com/b', `完整网址直开（${r.resolve[1]}）`);
    push(r.resolve[2] === 'https://www.a.com', `裸 www 补协议（${r.resolve[2]}）`);
    push(r.resolve[3] === 'https://a.com/b', `域名+路径补协议（${r.resolve[3]}）`);
  } else {
    push(false, '诊断脚本抛错：' + JSON.stringify(r && r.err));
  }

  const pass = log.filter((l) => l.startsWith('PASS')).length;
  const fail = log.filter((l) => l.startsWith('FAIL')).length;
  console.log('\n' + log.join('\n'));
  console.log(`\n=== ${fail === 0 ? 'ALL PASS' : 'HAS FAIL'}  ${pass}/${pass + fail} ===`);
  app.exit(fail === 0 ? 0 : 1);
});
