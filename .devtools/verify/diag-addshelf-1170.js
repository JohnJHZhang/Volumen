/*
 * v1.17.0（#2/#3）「搜索后无法加入书架 / 必拉目录」验证。
 *
 * 根因回顾：老实现把「抓目录」设成「入架」的前置条件。
 * 目录抓取是书源链路最脆弱的一环（反爬 / 改版 / 目录页分离 / 需登录），
 * 让它当门槛 = 书能不能进书架取决于最不稳定的那个页面。
 *
 * 现在拆成「先入架，后补正文」。本脚本用一个本地 HTTP 服务精确控制目录是否可抓：
 *   /book|toc/ok/*    详情正常 + 目录 5 章  → 走原路径（入架且带章节）
 *   /book|toc/bad/*   详情正常 + 目录 0 章  → 走新路径（入架，章节 0，tocErr 有值）
 *   /book|toc/flaky/* 目录按请求次数放行    → 验证 refillToc 成功路径
 *                     （第 1 次返回空壳、之后返回 5 章，模拟站点临时抽风）
 *
 * 判据：
 *   ① /bad 条目确实进了书架（用户报的 bug 正面）；
 *   ② 该条目 chapters=0、tocErr 非空、元数据（书名/作者/链接/format）齐全；
 *   ③ net:addToShelf 的 id 与 net:downloadBook 完全一致（否则补正文对不上条目）；
 *   ④ /flaky 首次入架 0 章 → refillToc 后 chapters=5 且 tocErr 清空；
 *   ⑤ /ok 仍走旧路径 chapters=5（没把正常链路改坏）。
 */
'use strict';

const path = require('path');
const http = require('http');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-addshelf-1170'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 本地假站点 ---------- */
let BASE = '';
const tocHits = {};   /* flaky 目录页被请求次数 */

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = req.url || '';
      res.setHeader('content-type', 'text/html; charset=utf-8');

      const detailHtml = (name, author, tocPath) => `<html><body>
          <h1 class="bt">${name}</h1>
          <span class="au">${author}</span>
          <div class="intro">简介文本</div>
          <a class="tocLink" href="${tocPath}">查看目录</a>
        </body></html>`;
      const tocHtml = (n) => `<html><body><ul id="list">${
        Array.from({ length: n }, (_, i) =>
          `<li><a href="/c/x/${i + 1}">第${i + 1}章 测试</a></li>`).join('')
      }</ul></body></html>`;
      const emptyToc = '<html><body><div id="list"></div></body></html>';

      if (/^\/book\/bad\//.test(u)) { res.end(detailHtml('失败目录样本', '某作者', '/toc/bad/1')); return; }
      if (/^\/toc\/bad\//.test(u)) { res.end(emptyToc); return; }

      if (/^\/book\/ok\//.test(u)) { res.end(detailHtml('正常样本', '正常作者', '/toc/ok/1')); return; }
      if (/^\/toc\/ok\//.test(u)) { res.end(tocHtml(5)); return; }

      if (/^\/book\/flaky\//.test(u)) { res.end(detailHtml('时好时坏样本', '摇摆作者', '/toc/flaky/1')); return; }
      if (/^\/toc\/flaky\//.test(u)) {
        tocHits.flaky = (tocHits.flaky || 0) + 1;
        /* 第一次给空壳，之后给完整目录 */
        res.end(tocHits.flaky === 1 ? emptyToc : tocHtml(5));
        return;
      }

      if (/^\/c\//.test(u)) {
        res.end('<html><body><div id="content"><p>正文段落内容。</p></div></body></html>');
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

/** 三个源规则一致，靠各自 id / 名称区分 */
const mkSrc = (id, name, base) => ({
  id, name, url: base + '/',
  search: { list: '#sr', name: 'a@text', link: 'a@href' },
  detail: { name: 'h1.bt@text', author: '.au@text', intro: '.intro@text', tocUrl: 'a.tocLink@href' },
  toc: { list: '#list li', name: 'a@text', link: 'a@href' },
  chapter: { content: '#content@text' },
});

app.whenReady().then(async () => {
  const srv = await startServer();
  await sleep(2500);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.error('no window'); app.exit(2); return; }
  const js = (c) => win.webContents.executeJavaScript(c, true);

  const srcOk = mkSrc('src-1170-ok', '本地书源-正常', BASE);
  const srcBad = mkSrc('src-1170-bad', '本地书源-坏目录', BASE);
  const srcFlaky = mkSrc('src-1170-flaky', '本地书源-时好时坏', BASE);

  await js(`window.__SRC_OK__ = ${JSON.stringify(srcOk)};
           window.__SRC_BAD__ = ${JSON.stringify(srcBad)};
           window.__SRC_FLAKY__ = ${JSON.stringify(srcFlaky)}; 0`);

  const r = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const OK = window.__SRC_OK__, BAD = window.__SRC_BAD__, FLAKY = window.__SRC_FLAKY__;
    await window.folio.saveIndex({ version: 3, books: [], shelves: [], sources: [OK, BAD, FLAKY] });
    await window.S.load();
    out.srcCount = (window.S.state.index.sources || []).length;

    /* ---------- A：正常源，走原路径 ---------- */
    const bookOk = { name: '正常样本', link: '${BASE}/book/ok/1',
      sourceName: OK.name, sourceUrl: OK.url, sourceId: OK.id };
    const tOk = await window.folio.sourceDetailToc(OK, bookOk.link);
    out.okToc = {
      ok: !!(tOk && tOk.ok),
      chapters: ((tOk && tOk.ok && tOk.data && tOk.data.chapters) || []).length,
      tocErr: (tOk && tOk.ok && tOk.data && tOk.data.tocErr) || '',
    };
    const dOk = await window.folio.downloadBook({ source: OK, book: bookOk,
      chapters: (tOk.data && tOk.data.chapters) || [], concurrency: 2 });
    out.okDl = { ok: !!(dOk && dOk.ok), id: dOk && dOk.ok ? dOk.data.book.id : '',
      chapters: dOk && dOk.ok ? dOk.data.book.chapters : -1 };
    if (dOk && dOk.ok) window.S.upsertBook(dOk.data.book);

    /* ---------- B：坏目录源 —— 关键用例 ---------- */
    const bookBad = { name: '失败目录样本', link: '${BASE}/book/bad/1',
      sourceName: BAD.name, sourceUrl: BAD.url, sourceId: BAD.id };
    const tBad = await window.folio.sourceDetailToc(BAD, bookBad.link);
    out.badToc = {
      ok: !!(tBad && tBad.ok),
      chapters: ((tBad && tBad.ok && tBad.data && tBad.data.chapters) || []).length,
      tocErr: (tBad && tBad.ok && tBad.data && tBad.data.tocErr) || '',
    };

    /* 只登记条目 —— 这就是「目录失败也能入架」的新路径 */
    const addBad = await window.folio.addToShelf({ source: BAD, book: bookBad,
      chapters: [], detail: (tBad.data && tBad.data.detail) || null });
    out.addBad = {
      ok: !!(addBad && addBad.ok),
      id: addBad && addBad.ok ? addBad.data.book.id : '',
      title: addBad && addBad.ok ? addBad.data.book.title : '',
      author: addBad && addBad.ok ? addBad.data.book.author : '',
      chapters: addBad && addBad.ok ? addBad.data.book.chapters : -1,
      link: addBad && addBad.ok ? addBad.data.book.link : '',
      format: addBad && addBad.ok ? addBad.data.book.format : '',
      tocUrl: addBad && addBad.ok ? addBad.data.book.tocUrl : '',
    };
    if (addBad && addBad.ok) {
      const nb = addBad.data.book;
      nb.tocErr = out.badToc.tocErr;
      window.S.upsertBook(nb);
    }
    out.shelfHasBad = !!(addBad && addBad.ok && window.S.findBook(addBad.data.book.id));

    /* ---------- C：id 一致性 ---------- */
    const dBad = await window.folio.downloadBook({ source: BAD, book: bookBad,
      chapters: [], concurrency: 1 });
    out.badDlId = dBad && dBad.ok ? dBad.data.book.id : '';
    out.idMatch = out.addBad.id === out.badDlId;

    /* ---------- D：refillToc 成功路径（flaky 源） ---------- */
    /*
     * 真实链路里 SRC.download() 会先打一次 sourceDetailToc，
     * 那一次拿到空壳 → 走「先入架」。这里照同样顺序来，
     * 让 flaky 的第 1 次请求被 download 消耗掉，refillToc 才拿到第 2 次的完整目录。
     */
    const bookFlaky = { name: '时好时坏样本', link: '${BASE}/book/flaky/1',
      sourceName: FLAKY.name, sourceUrl: FLAKY.url, sourceId: FLAKY.id };
    const tFlaky = await window.folio.sourceDetailToc(FLAKY, bookFlaky.link);
    out.flakyToc = {
      chapters: ((tFlaky && tFlaky.ok && tFlaky.data && tFlaky.data.chapters) || []).length,
      tocErr: (tFlaky && tFlaky.ok && tFlaky.data && tFlaky.data.tocErr) || '',
    };
    const addFlaky = await window.folio.addToShelf({ source: FLAKY, book: bookFlaky,
      chapters: [], detail: (tFlaky.data && tFlaky.data.detail) || null });
    out.addFlaky = { ok: !!(addFlaky && addFlaky.ok),
      id: addFlaky && addFlaky.ok ? addFlaky.data.book.id : '',
      chapters: addFlaky && addFlaky.ok ? addFlaky.data.book.chapters : -1 };
    if (addFlaky && addFlaky.ok) {
      const nb = addFlaky.data.book;
      nb.tocErr = out.flakyToc.tocErr || '首次目录为空';
      window.S.upsertBook(nb);
    }
    const rr = await window.SRC.refillToc(out.addFlaky.id);
    out.refill = { ok: !!(rr && rr.ok), chapters: (rr && rr.chapters) || 0, error: (rr && rr.error) || '' };
    const after = window.S.findBook(out.addFlaky.id);
    out.afterRefillChapters = after ? after.chapters : -1;
    out.afterRefillTocErr = after ? (after.tocErr || '(空)') : '(无条目)';

    return out;
  })()`);

  console.log('\n=== v1.17.0 加入书架诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    push(r.srcCount === 3, `书源已就绪（${r.srcCount} 个）`);

    /* A 正常链路未被改坏 */
    push(r.okToc.ok && r.okToc.chapters === 5, `正常源目录抓到 ${r.okToc.chapters} 章（需 5）`);
    push(r.okDl.ok && r.okDl.chapters === 5, `正常源入架且 chapters=${r.okDl.chapters}（需 5）`);

    /* B 目录失败仍能入架 —— 用户报的 bug 正面 */
    push(r.badToc.ok, '坏目录源：详情仍能解析（ok=true）');
    push(r.badToc.chapters === 0, `坏目录源：目录 0 章（实为 ${r.badToc.chapters}）`);
    push(!!r.badToc.tocErr, `坏目录源：记录了失败原因 "${r.badToc.tocErr}"`);
    push(r.addBad.ok, '坏目录源：addToShelf 调用成功');
    push(r.shelfHasBad, '坏目录源：条目已进入书架（#2/#3 的核心修复）');
    push(r.addBad.chapters === 0, `坏目录源：条目 chapters=0（实为 ${r.addBad.chapters}）`);
    push(!!r.addBad.title, `坏目录源：书名已登记 "${r.addBad.title}"`);
    push(!!r.addBad.link, '坏目录源：链接已留痕');
    push(r.addBad.format === 'NET', `坏目录源：format=${r.addBad.format}（需 NET）`);

    /* C id 一致性 */
    push(r.idMatch && !!r.addBad.id, `id 一致（addToShelf=${r.addBad.id} / downloadBook=${r.badDlId}）`);

    /* D 补目录 */
    push(r.flakyToc.chapters === 0 && !!r.flakyToc.tocErr,
      `flaky 源首次目录 0 章且有原因（${r.flakyToc.chapters} 章）`);
    push(r.addFlaky.ok && r.addFlaky.chapters === 0,
      `flaky 源首次入架 0 章（实为 ${r.addFlaky.chapters}）`);
    push(r.refill.ok && r.refill.chapters === 5, `补目录成功，返回 ${r.refill.chapters} 章（需 5）`);
    push(r.afterRefillChapters === 5, `补目录后 chapters=${r.afterRefillChapters}（需 5）`);
    push(r.afterRefillTocErr === '(空)', `补目录后 tocErr 已清空（现为 ${r.afterRefillTocErr}）`);
  } else {
    push(false, `脚本失败：${JSON.stringify(r)}`);
  }

  console.log('\n--- 结果 ---');
  log.forEach((l) => console.log(l));
  const bad = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${bad === 0 ? 'ALL PASS' : bad + ' FAILED'}  (${log.length} 项)`);
  srv.close();
  app.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(2); });