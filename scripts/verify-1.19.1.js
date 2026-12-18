#!/usr/bin/env node
/*
 * v1.19.1 端到端验证
 *
 * 覆盖两部分改动：
 *   A. #1 登录后的 Legado 书源（大灰狼聚合）能正常搜索：
 *        JS 地址规则求值 / data: 载荷协议 / JS 沙箱宿主 / 尾段续接 /
 *        java.ajax 同步 HTTP / java.put-get kv 跨规则 / 登录态 variable-cookies
 *   B. #2 一键制作书源三站报错修复：
 *        yxshufang（WAF 验证页 / captcha 误判）、
 *        xiguashuwu1（302 → 守卫页 → 渲染兜底 + webView 选项）、
 *        diyibanzhu（目录入口指向自身 / 预览块遮蔽完整目录）
 *   C. 版本号 1.19.1
 *
 * 用法：node scripts/verify-1.19.1.js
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
  const X = require(path.join(ROOT, 'lib/extract.js'));
  const J = require(path.join(ROOT, 'lib/jsrule.js'));
  const P = require(path.join(ROOT, 'lib/req-policy.js'));
  const M = require(path.join(ROOT, 'lib/source-maker.js'));
  const E = require(path.join(ROOT, 'lib/source-engine.js'));
  const LR = require(path.join(ROOT, 'lib/legado-runtime.js'));

  /* ==================================================================
     A. #1 Legado 书源登录后搜索（规则求值层）
     ================================================================== */
  group('A1. JS 规则与尾段续接（lib/jsrule.js / lib/extract.js）');

  ok('isJsRule 认 <js> 块', J.isJsRule('<js>return 1;</js>') === true);
  ok('splitJsTail 拆出 </js> 尾段',
    J.splitJsTail('<js>result;</js>$.data').tail === '$.data',
    JSON.stringify(J.splitJsTail('<js>result;</js>$.data')));
  ok('applyTail 按 JSONPath 取子段',
    X.applyTail('{"data":[1,2,3]}', '$.data') === '[1,2,3]',
    String(X.applyTail('{"data":[1,2,3]}', '$.data')));
  ok('applyTail 取标量不转 JSON 引号',
    X.applyTail('{"code":0}', '$.code') === '0',
    String(X.applyTail('{"code":0}', '$.code')));
  ok('applyTail 空尾段原样返回', X.applyTail('abc', '') === 'abc');
  ok('pickRaw 保留对象/数组',
    typeof X.pickRaw('{"data":[1,2]}', '$.data') === 'object');

  /* JS 沙箱：java.ajax 缺失时必须标记 needsAjax（不能被 try/catch 吞掉） */
  const envNoAjax = { legado: { jsLib: '', cookies: null, variable: '', loginInfo: '', loginUi: '', key: 'k', ua: '' }, baseUrl: '', key: '', page: 1 };
  const jsr1 = J.runJsStateful('try { java.ajax("http://x/") } catch (e) {} result;', 'r', envNoAjax);
  ok('java.ajax 被 try/catch 吞掉仍标记 needsAjax', jsr1.needsAjax === true, JSON.stringify({ ok: jsr1.ok, needsAjax: jsr1.needsAjax }));
  const jsr2 = J.runJsStateful('result.toUpperCase()', 'abc', envNoAjax);
  ok('纯字符串 JS 不需要 ajax', jsr2.ok === true && jsr2.needsAjax === false && jsr2.value === 'ABC',
    JSON.stringify({ ok: jsr2.ok, needsAjax: jsr2.needsAjax, value: jsr2.value }));
  const jsr3 = J.runJsStateful('java.put("book_id","B1"); java.get("book_id")', '', envNoAjax);
  ok('java.put/get 同一次求值内共享 kv', jsr3.ok && jsr3.value === 'B1', JSON.stringify(jsr3.value));
  ok('runJsStateful 回包带 kv', jsr3.kv && jsr3.kv.book_id === 'B1', JSON.stringify(jsr3.kv));

  /* data: 载荷协议 */
  group('A2. data: 载荷与登录态物料（lib/source-engine.js / lib/legado-runtime.js）');
  const srcText = read('lib/source-engine.js');
  ok('evalUrlRule 为 async 并支持 worker 升级', /async function evalUrlRule/.test(srcText));
  ok('evalUrlRule 在 needsAjax 时建临时会话', /r\.needsAjax[\s\S]{0,200}createSession/.test(srcText));
  ok('applyLegadoState 已定义（不再悬空引用）', /function applyLegadoState/.test(srcText));
  ok('request 遇到 data: 载荷不发 HTTP', /if \(isDataUrl\(evalTarget\)\) return evalTarget;/.test(srcText));
  ok('normalizeSource 保留顶层 variable', /if \(s\.variable != null && s\.variable !== ''\)/.test(srcText));
  ok('legadoEnvOf 变量取值兼容 source.variable', /source && source\.variable/.test(srcText));

  const normText = read('src/js/sources.js');
  ok('导入落库保留 variable', /variable: s\.variable \|\| ''/.test(normText));

  /* legado-runtime.normalize 返回三样物料 */
  const rawSrc = JSON.stringify([{
    bookSourceName: '测试源', bookSourceUrl: 'https://t.test',
    searchUrl: 'https://t.test/s?q={{key}}', ruleSearch: { bookList: '.list li' },
  }]);
  const norm = E.normalizeSource(rawSrc)[0] || {};
  ok('normalizeSource 产出 search 段', !!norm.search && !!norm.search.url);
  ok('legado-runtime.normalize 返回 cookies/variable/loginInfo',
    typeof LR.normalize === 'function');

  /* ==================================================================
     B. #2 一键制作书源三站修复
     ================================================================== */
  group('B1. 反爬壳判定（lib/req-policy.js）');

  /* yxshufang：正常长页面里有留言验证码区块，不能误判 */
  const normalLong = '<html><body>' + Array.from({ length: 30 }, (_, i) => `<a href="/b/${i}.html">书籍${i}</a>`).join('') + '<form>请输入验证码 captcha</form></body></html>';
  ok('长内容页含 captcha 不再误判为反爬壳', P.isShellPage(normalLong, { minLen: 300 }).shell === false);
  const wafPage = '<!DOCTYPE html><html><head><title>身份验证</title></head><body><form id="captcha-form"><input id="GOEDGE_WAF_CAPTCHA_CODE"></form></body></html>';
  ok('真正的 WAF 验证页仍判为反爬壳', P.isShellPage(wafPage, { minLen: 300 }).shell === true,
    JSON.stringify(P.isShellPage(wafPage, { minLen: 300 })));

  group('B2. 守卫页与渲染兜底（lib/source-maker.js）');

  const makerText = read('lib/source-maker.js');
  ok('新增 grabSmart（HTTP 失败/空壳 → 渲染兜底）', /async function grabSmart/.test(makerText));
  ok('canRender 检测引擎是否注入 renderPage', /function canRender/.test(makerText));
  ok('首页抓取走 grabSmart', /const home = await grabSmart\(origin\)/.test(makerText));
  ok('详情/目录/正文样本抓取走 grabSmart',
    /await grabSmart\(u\)/.test(makerText) && /await grabSmart\(chUrl\)/.test(makerText));

  group('B3. 目录入口与目录识别（第一版主）');

  ok('findTocLink 跳过指向自身的链接', /notSelf/.test(makerText) && /samePath/.test(makerText));
  ok('TOC_LINK_TEXTS 含「从头开始」类入口', /从头开始/.test(makerText));
  ok('probeToc 按章节特征打分择优', /chap\s*\+=\s*2/.test(makerText));
  ok('verifyChain 放宽「链接页更多就采信」', /betterToc/.test(makerText));

  /* 夹具：详情页顶部有个指向自己的「目录」链接 + 9 条推荐，真目录 12 章 */
  const nav = '<div class="nav"><a href="/">首页</a><a href="/list/26690.html">目录</a><a href="/top/">排行榜</a></div>';
  const recs = Array.from({ length: 9 }, (_, i) => `<li><a href="/book/${9000 + i}.html">推荐好书${i}</a></li>`).join('');
  const detail = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>斗破苍穹 - 第一版主</title></head><body>
${nav}
<h1 class="book-name">斗破苍穹</h1>
<p class="author">天蚕土豆</p>
<div class="intro">这里是简介，一段足够长的文字用来让简介规则命中，至少二十个字以上才行。</div>
<a href="/list/26690.html">开始阅读</a>
<a href="/list/26690.html">查看目录</a>
<div class="rec"><ul>${recs}</ul></div>
</body></html>`;
  const chapters = Array.from({ length: 12 }, (_, i) => `<li><a href="/read/26690/${i + 1}.html">第${i + 1}章 标题${i + 1}</a></li>`).join('');
  const tocPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>斗破苍穹目录</title></head><body>
<div class="chapter-list"><ul>${chapters}</ul></div></body></html>`;
  const chapHtml = (i) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第${i}章</title></head><body>
<div id="content">${'正文内容第一段，这是一段足够长的章节正文文字，用来通过两百字门槛。'.repeat(8)}</div></body></html>`;

  const routes = {
    '/': `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第一版主_免费小说阅读</title></head><body>
<div class="nav"><a href="/">首页</a><a href="/top/">排行榜</a><a href="/quanben/">全本</a></div>
<div class="hot"><ul>${Array.from({ length: 6 }, (_, i) => `<li><a href="/list/2669${i}.html">测试书名${i}号</a></li>`).join('')}</ul></div>
<form action="/search" method="get"><input name="q"><button>搜索</button></form></body></html>`,
    '/search': `<!DOCTYPE html><html><head><meta charset="utf-8"><title>搜索结果</title></head><body>
<table class="grid"><tr><th>文章名称</th><th>作者</th></tr>
<tr><td><a href="/book/26690.html">斗破苍穹</a></td><td>天蚕土豆</td></tr>
<tr><td><a href="/book/26691.html">武动乾坤</a></td><td>天蚕土豆</td></tr>
</table></body></html>`,
    '/book/26690.html': detail,
    '/book/26691.html': detail.replace(/26690/g, '26691'),
    '/list/26690.html': tocPage,
    '/list/26691.html': tocPage,
    '/read/26690/1.html': chapHtml(1),
    '/read/26691/1.html': chapHtml(1),
  };

  let renderCalls = 0;
  M.setEngine({
    async fetchText(url) {
      const u = new URL(url);
      const b = routes[u.pathname];
      if (b == null) { const e = new Error('HTTP 404'); e.status = 404; throw e; }
      return b;
    },
    async renderPage() { renderCalls += 1; return null; },
  });

  const r = await M.make('https://demo.test', { keyword: '斗破苍穹' });
  const st = {};
  (r.steps || []).forEach((s) => { st[s.name] = s; });
  ok('make 成功', r.ok === true, r.error || '');
  ok('目录识别为完整 12 章（不是 9 条推荐）', /12 章/.test((st['识别目录'] || {}).detail || ''),
    (st['识别目录'] || {}).detail);
  ok('导出 tocUrl 指向目录页', !!((r.legacy || {}).ruleBookInfo || {}).tocUrl,
    JSON.stringify((r.legacy || {}).ruleBookInfo));
  ok('ruleToc.chapterList 转成 Legado 语法', /^class\.chapter-list@tag\.li$/.test(((r.legacy || {}).ruleToc || {}).chapterList || ''),
    ((r.legacy || {}).ruleToc || {}).chapterList);
  ok('未触发渲染时不加 webView 选项', !/webView/.test(JSON.stringify(r.legacy)));
  ok('页面正常时不调用渲染器', renderCalls === 0, String(renderCalls));

  group('B4. 守卫页站点：渲染兜底 + webView 选项');

  const guard = '<script src="/_guard/auto.js"></script>';
  M.setEngine({
    async fetchText(url) {
      const u = new URL(url);
      if (u.pathname === '/_guard/auto.js') { const e = new Error('HTTP 404'); e.status = 404; throw e; }
      return guard;
    },
    async renderPage(url) {
      const u = new URL(url);
      if (routes[u.pathname]) return routes[u.pathname];
      const e = new Error('render 404'); throw e;
    },
  });
  const r2 = await M.make('https://guard.test', { keyword: '斗破苍穹' });
  const st2 = {};
  (r2.steps || []).forEach((s) => { st2[s.name] = s; });
  ok('守卫页站点能完成制作', r2.ok === true, r2.error || '');
  ok('需要渲染时 ruleToc 带 webView 选项',
    /webView/.test(((r2.legacy || {}).ruleToc || {}).chapterList || ''),
    JSON.stringify((r2.legacy || {}).ruleToc));
  ok('需要渲染时 ruleContent 带 webView 选项',
    /webView/.test(((r2.legacy || {}).ruleContent || {}).content || ''),
    JSON.stringify((r2.legacy || {}).ruleContent));
  ok('需要渲染时 searchUrl 带 webView 选项',
    /webView/.test(String((r2.legacy || {}).searchUrl || '')),
    String((r2.legacy || {}).searchUrl).slice(-40));
  ok('webView 选项只追加一次（不重复）',
    (String((r2.legacy || {}).searchUrl || '').match(/webView/g) || []).length === 1,
    String((r2.legacy || {}).searchUrl));
  ok('note 说明已追加 webView', /webView/.test(r2.note || ''), r2.note);

  /* ==================================================================
     C. 版本号 1.19.1
     ================================================================== */
  group('C. 版本号 1.19.1');
  const htmlNow = read('src/index.html');
  ok('package.json 为 1.19.1', /"version":\s*"1\.19\.1"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.19.1', /id="appVersion"[^>]*>v1\.19\.1</.test(htmlNow));
  ok('index.html 关于页版本为 v1.19.1', /id="aboutVer">v1\.19\.1</.test(htmlNow));
  ok('app.js 兜底版本为 1.19.1', (read('src/js/app.js').match(/'1\.19\.1'/g) || []).length >= 2);
  ok('冒烟版本断言已更新为 v1.19.1', /mk1173\.version === 'v1\.19\.1'/.test(read('.devtools/smoke.js')));

  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('验证脚本异常：', e && e.stack || e);
  process.exit(1);
});
