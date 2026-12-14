/*
 * v1.16.0（#3）目录规则诊断 —— 本地夹具版。
 *
 * 上一版这个脚本直接抓真实站点，站点改版/限流后会挂住几分钟，既不能当
 * 回归也读不出结论。这里改成用 setNetFetcher 打桩，把「详情页 / 目录页
 * 分离」这种最常见的结构复现出来，直接验证两条修复：
 *
 *   · ruleBookInfo.tocUrl 是否被真正读取（旧版从不读，永远抓详情页）
 *   · 容器节点（#list dd）上取 @href 失败时是否往内部 <a> 回落
 */
'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const E = require(path.join(ROOT, 'lib/source-engine.js'));

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

/* ---------- 夹具：详情页与目录页是两个不同 URL ---------- */
const PAGES = {
  'https://t.com/book/1.html': `<!doctype html><html><body>
    <div class="bookinfo">
      <h1>测试之书</h1>
      <p class="author">作者：某人</p>
      <p class="intro">这是一本用来验证目录规则的书。</p>
      <a class="read" href="/list/1.html">查看目录</a>
    </div>
    <div class="hot"><a href="/book/2.html">另一本</a></div>
  </body></html>`,

  'https://t.com/list/1.html': `<!doctype html><html><body>
    <div id="list">
      <dl>
        <dd><a href="/read/1_1.html">第一章 起</a></dd>
        <dd><a href="/read/1_2.html">第二章 承</a></dd>
        <dd><a href="/read/1_3.html">第三章 转</a></dd>
      </dl>
    </div>
    <div class="crumb"><a href="/">首页</a><a href="/book/1.html">返回</a></div>
  </body></html>`,

  'https://t.com/read/1_1.html': `<!doctype html><html><body>
    <div id="content"><p>正文第一段。</p><p>正文第二段。</p></div>
  </body></html>`,
};

E.setNetFetcher(async (url) => {
  const u = String(url).split('#')[0];
  if (PAGES[u]) return { status: 200, body: PAGES[u], headers: {} };
  return { status: 404, body: '', headers: {} };
});

const SRC = {
  name: '诊断源',
  search: { url: 'https://t.com/search?q={kw}', list: '.result', name: 'a@text', link: 'a@href' },
  detail: { name: 'h1@text', author: '.author@text', intro: '.intro@text', tocUrl: 'text.查看目录@href' },
  toc: { list: '#list dd', name: '@text', link: 'a@href' },
  content: { content: '#content@html' },
};

(async () => {
  /*
   * 注意：这几个引擎函数的契约不是 {ok,data}。
   *   fetchDetail → 直接返回 detail 对象
   *   fetchToc    → 直接返回 chapter 数组
   *   fetchDetailAndToc → { detail, chapters, tocErr, tocBase }
   * 失败是 throw，不是返回 ok:false。所以这里用 try 包起来。
   */
  const tryCall = async (fn, ...a) => {
    try { return { ok: true, data: await fn(...a) }; }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  };
  const ok = (r) => (r && r.ok ? r.data : null);

  /* ---- 1. fetchDetail 必须解析出 tocUrl，且 link 是详情页 ---- */
  const d = await tryCall(E.fetchDetail, SRC, 'https://t.com/book/1.html');
  const dd = ok(d);
  push(!!dd, `fetchDetail 成功${dd ? '' : '：' + (d.error || '')}`);
  if (dd) {
    push(dd.link === 'https://t.com/book/1.html',
      `detail.link 指向详情页：${dd.link}`);
    push(dd.tocUrl === 'https://t.com/list/1.html',
      `detail.tocUrl 解析正确：${dd.tocUrl}`);
    push(dd.name === '测试之书', `detail.name = ${dd.name}`);
  }

  /* ---- 2. 旧路径：拿详情页地址去抓目录 → 应失败（复现用户报错） ---- */
  const bad = await tryCall(E.fetchToc, SRC, 'https://t.com/book/1.html');
  const badN = (ok(bad) || []).length;
  push(badN === 0, `旧路径（详情页地址当目录）抽到 ${badN} 章 —— 复现「没抽到任何章节」`);

  /* ---- 3. 新路径：fetchDetailAndToc 自动跟随 tocUrl ---- */
  const r = await tryCall(E.fetchDetailAndToc, SRC, 'https://t.com/book/1.html');
  const p = ok(r);
  push(!!p, `fetchDetailAndToc 成功${p ? '' : '：' + (r.error || '')}`);
  if (p) {
    push(p.tocBase === 'https://t.com/list/1.html', `tocBase 跟随到目录页：${p.tocBase}`);
    push(p.tocErr === '', `无 tocErr：${p.tocErr || '(空)'}`);
    push(p.chapters.length === 3, `章节数 = ${p.chapters.length}（期望 3）`);
    const c0 = (p.chapters || [])[0] || {};
    push(/第一章/.test(c0.title || ''), `首章标题 = ${c0.title}`);
    push(/1_1\.html$/.test(c0.url || ''), `首章链接 = ${c0.url}`);
  }

  /* ---- 4. 容器节点取 @href 失败时的回落（rule.link 写成 @href） ---- */
  const S2 = JSON.parse(JSON.stringify(SRC));
  S2.toc = { list: '#list dd', name: '', link: '@href' };
  const r2 = await tryCall(E.fetchToc, S2, 'https://t.com/list/1.html');
  const p2 = ok(r2) || [];
  push(p2.length === 3, `容器节点 @href 回落到内部 <a>：${p2.length} 章`);
  push(/第一章/.test((p2[0] || {}).title || ''),
    `回落后的标题 = ${(p2[0] || {}).title}`);

  /* ---- 5. 目录未配置时走兜底容器 ---- */
  const S3 = JSON.parse(JSON.stringify(SRC));
  S3.toc = { list: '', name: '@text', link: 'a@href' };
  const r3 = await tryCall(E.fetchToc, S3, 'https://t.com/list/1.html');
  push((ok(r3) || []).length === 3,
    `空目录规则走兜底容器：#list dd → ${(ok(r3) || []).length} 章`);

  console.log('\n=== v1.16.0 目录规则诊断（本地夹具）===');
  log.forEach((l) => console.log(l));
  const badN2 = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${badN2 === 0 ? 'ALL PASS' : badN2 + ' FAILED'}  (${log.length} 项)`);
  process.exit(badN2 === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
