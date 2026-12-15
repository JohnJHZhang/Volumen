/*
 * v1.17.1 书源抓取链路加固 验证。
 *
 * 本轮需求来自三处实测反馈 + 用户给的排查步骤：
 *   ① 书源搜索 / 目录规则 / 章节列表抓取的健壮性优化；
 *   ② 「排查反爬虫与网络环境」三条：WebView 加载、换 UA、检查网络；
 *   ③ 参考资料里的通病：首次请求缺会话上下文、Cloudflare 挑战页、
 *      目录带「最新章节」预览区、倒序站、GBK 站乱码、正文夹推广行。
 *
 * 对应实现：
 *   lib/req-policy.js   UA 预设 / 规则选项 / 退避重试 / 空壳判定 / 编码优先级 / og meta
 *   lib/source-engine.js 请求层重写 + 目录增强 + 正文清洗 + 详情 meta 兜底
 *   main.js            decodeBody 接入 / 隐藏 BrowserWindow 渲染 / web:diagnose
 *
 * 全部用本地 HTTP 桩，不依赖外网。
 */
'use strict';

const path = require('path');
const http = require('http');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-srcfix-1171'));

require('../../main.js');

const P = require('../../lib/req-policy');
const engine = require('../../lib/source-engine');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = '';
let hits = {};          // 各路径命中次数，用于验重试与预热
let flaky = {};         // 前 N 次故意失败的路径

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = (req.url || '/').split('?')[0];
      hits[u] = (hits[u] || 0) + 1;
      const ua = String(req.headers['user-agent'] || '');
      res.setHeader('content-type', 'text/html; charset=utf-8');

      /* ---- 首页：下发会话 Cookie，验证「预热」链路 ---- */
      if (u === '/') {
        res.setHeader('set-cookie', 'sess=abc123; Path=/');
        res.end('<html><body>首页</body></html>');
        return;
      }

      /* ---- 不稳定接口：前 2 次 503，第 3 次正常 → 验退避重试 ---- */
      if (u === '/flaky') {
        const n = hits[u];
        if (n <= 2) { res.statusCode = 503; res.end('busy'); return; }
        res.end('<html><body><div id="c">重试成功</div></body></html>');
        return;
      }

      /* ---- 永远 404：验「不该重试 4xx」 ---- */
      if (u === '/missing') { res.statusCode = 404; res.end('nope'); return; }

      /* ---- 永远 403：验换 UA 后仍失败但不死循环 ---- */
      if (u === '/forbidden') {
        if (!/iPhone/.test(ua)) { res.statusCode = 403; res.end('denied'); return; }
        res.end('<html><body><div id="c">手机 UA 通过</div></body></html>');
        return;
      }

      /* ---- 空壳页：200 但内容是 Cloudflare 挑战 ---- */
      if (u === '/shell') {
        res.end('<html><head><title>Just a moment...</title></head>' +
          '<body>Checking your browser before accessing. Enable JavaScript and cookies.</body></html>');
        return;
      }

      /* ---- 登录重定向：目录页其实是登录页 ---- */
      if (u === '/loginpage') {
        res.end('<html><head><title>用户登录</title></head><body><form>登录</form></body></html>');
        return;
      }

      /* ---- 详情页：带 og: meta，且没有任何可用的 h1/作者选择器 ---- */
      if (u === '/book/meta') {
        res.end(`<html><head>
          <meta property="og:novel:book_name" content="深海余生">
          <meta property="og:novel:author" content="林某">
          <meta property="og:novel:read_url" content="/list/meta">
          <meta property="og:image" content="/img/cover.jpg">
          <meta property="og:description" content="一场关于深海的长夜。">
          <meta property="og:novel:status" content="连载中">
          <meta property="og:novel:latest_chapter_name" content="第七十二章 归途">
        </head><body><div class="nothing">这个站的详情全靠 meta，页面上没有书名节点</div></body></html>`);
        return;
      }

      /* ---- 目录页：开头有「最新章节」预览块 + 卷标题 + 导航行 ---- */
      if (u === '/list/meta' || u === '/list/preview') {
        res.end(`<html><body>
          <div class="hd"><h3>最新章节</h3></div>
          <ul id="list">
            <li><a href="/c/12">第十二章 尾声</a></li>
            <li><a href="/c/11">第十一章 暗涌</a></li>
            <li><a href="/c/10">第十章 破晓</a></li>
          </ul>
          <div class="hd"><h3>正文</h3></div>
          <ul id="list2">
            <li><a href="#">展开全部</a></li>
            <li class="v">第一卷 沉船</li>
            <li><a href="/c/1">第一章 出发</a></li>
            <li><a href="/c/2">第二章 风暴</a></li>
            <li><a href="/c/3">第三章 孤岛</a></li>
            <li><a href="/c/12">第十二章 尾声</a></li>
            <li><a href="/c/11">第十一章 暗涌</a></li>
            <li><a href="/c/10">第十章 破晓</a></li>
          </ul>
        </body></html>`);
        return;
      }

      /* ---- 倒序目录：从最新章往下排 ---- */
      if (u === '/list/reverse') {
        res.end(`<html><body><ul id="list">
          <li><a href="/c/5">第五章 终局</a></li>
          <li><a href="/c/4">第四章 转折</a></li>
          <li><a href="/c/3">第三章 迷雾</a></li>
          <li><a href="/c/2">第二章 起程</a></li>
          <li><a href="/c/1">第一章 开篇</a></li>
        </ul></body></html>`);
        return;
      }

      /* ---- 正文页：夹着导航行与推广行 ---- */
      if (/^\/c\/\d+$/.test(u)) {
        res.end(`<html><body>
          <h1>第一章 出发</h1>
          <div id="content">
            天还没亮，码头上的雾贴着水面。<br><br>
            <a href="/">首页</a><br>
            请记住本站域名 www.example.com，最快更新！<br>
            他把行李扔上甲板，回头看了一眼身后的城市。<br>
            本章未完，点击下一页继续阅读<br>
            <a href="/c/2">下一章</a>
            <p>船笛响了三声。</p>
          </div>
        </body></html>`);
        return;
      }

      res.statusCode = 404;
      res.end('404');
    });
    srv.listen(0, '127.0.0.1', () => {
      BASE = 'http://127.0.0.1:' + srv.address().port;
      resolve(srv);
    });
  });
}

app.whenReady().then(async () => {
  await startServer();
  await sleep(200);

  /* ============ A. UA 预设与请求头 ============ */
  push(/Chrome\/131/.test(P.pickUA('desktop')), 'UA 预设 desktop 是桌面 Chrome');
  push(/iPhone/.test(P.pickUA('mobile')), 'UA 预设 mobile 是 iPhone Safari');
  push(/iPhone/.test(P.pickUA('PHONE')), 'UA 别名 PHONE 归一到 mobile');
  push(/Volumen/.test(P.pickUA('bot')), 'UA 预设 bot 带应用标识');
  push(/Mozilla/.test(P.pickUA('Mozilla/5.0 Foo')), '完整 UA 串原样使用');

  const h1 = P.buildHeaders({}, 'https://abc.com/book/1');
  push(/Chrome/.test(h1['User-Agent']), '未指定 UA 时用桌面预设');
  push(h1.Referer === 'https://abc.com/', '缺 Referer 时补站点根（很多站缺了直接 403）');
  const h2 = P.buildHeaders({ 'user-agent': 'mobile' }, 'https://abc.com/');
  push(/iPhone/.test(h2['User-Agent']), 'header 里写短名 mobile 会展开成真 UA');
  push(!Object.keys(h2).some((k) => k === 'user-agent'), '大小写不规范的 UA 键被归一');

  /* ============ B. 规则选项段 ============ */
  let sp = P.splitRuleOptions('.chapter-list a##{"webView":true}');
  push(sp.body === '.chapter-list a' && sp.opts.webView === true,
    '规则末尾 ##{"webView":true} 被切出，规则本体保留');
  sp = P.splitRuleOptions('#list dd##{"ua":"mobile","referer":"https://x.com/","wait":2000}');
  push(sp.opts.ua === 'mobile' && sp.opts.referer === 'https://x.com/' && sp.opts.wait === 2000,
    '选项段支持 ua / referer / wait 组合');
  sp = P.splitRuleOptions('.title@text##^【.*?】');
  push(sp.opts === null && sp.body === '.title@text##^【.*?】',
    '普通替换规则不会被误当成选项段');
  sp = P.splitRuleOptions('a##{2,3}');
  push(sp.opts === null, '量词正则 ##{2,3} 不会被误判选项段');
  const no = P.normRuleOptions({ webView: 'true', retry: 99, timeout: 1, unknown: 1 });
  push(no.webView === true && no.retry === 5 && no.timeout === 2000 && no.unknown === undefined,
    '选项值做类型收敛与范围钳制');

  /* ============ C. 空壳判定 ============ */
  push(P.isShellPage('<html>' + 'x'.repeat(400) + '</html>').shell === false, '正常页面不判空壳');
  push(P.isShellPage('too short').shell === true, '过短内容判空壳');
  push(P.isShellPage('<title>Just a moment...</title>' + 'x'.repeat(400)).shell === true,
    'Cloudflare 挑战页判空壳');
  push(P.isShellPage('captcha' + 'x'.repeat(400)).shell === true, 'captcha 页判空壳');
  push(P.isShellPage('x'.repeat(5000) + 'intercept 拦截').shell === false,
    '长正文里出现「拦截」二字不误判');

  /* ============ D. 页面类型识别 ============ */
  push(P.pageKind('<title>用户登录</title>').kind === 'login', '登录页被识别');
  push(P.pageKind('<title>404 页面不存在</title>').kind === 'notfound', '404 页被识别');
  push(P.pageKind('<title>第一章 出发</title>').kind === 'page', '普通章节页不误判');

  /* ============ E. og: meta ============ */
  const metaHtml = '<meta property="og:novel:book_name" content="深海余生">' +
    '<meta name="og:novel:author" content="林某">' +
    '<meta property="og:image" content="/c.jpg">';
  const mi = P.pickMeta(metaHtml);
  push(mi.name === '深海余生', `og 书名 = ${mi.name}`);
  push(mi.author === '林某', `og 作者（name= 写法也认）= ${mi.author}`);
  push(mi.cover === '/c.jpg', 'og 封面');

  /* ============ F. 编码优先级 ============ */
  const textlib = require('../../lib/text');
  const gbkBuf = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);   // 「中文」的 GBK 字节
  push(P.decodeBody('gbk', gbkBuf, textlib).text === '中文', '声明 gbk 能正确解码');
  push(P.decodeBody('gb2312', gbkBuf, textlib).encoding === 'GB18030',
    'gb2312 升格到 gb18030（超集兼容生僻字）');
  push(P.decodeBody('utf-8', gbkBuf, textlib).text === '中文',
    '声明 utf-8 但字节是 gbk → 回落到嗅探（老站迁移常见）');
  push(P.decodeBody('', Buffer.from('正常'), textlib).text === '正常', '无声明走严格 utf-8');

  /* ============ G. 退避与重试 ============ */
  const d1 = P.backoffDelay(1, 600);
  push(d1 >= 600 && d1 <= 1100, `首次退避 ${d1}ms 落在 600~1100`);
  const d3 = P.backoffDelay(3, 600);
  push(d3 >= 2400 && d3 <= 2900, `第三次退避 ${d3}ms 落在 2400~2900（指数增长）`);
  const ds = new Set();
  for (let i = 0; i < 12; i += 1) ds.add(P.backoffDelay(1, 600));
  push(ds.size > 3, `抖动生效（12 次取到 ${ds.size} 种不同值）`);
  push(P.isRetryable(new Error('HTTP 503')) === true, '5xx 可重试');
  push(P.isRetryable(new Error('HTTP 429')) === true, '429 可重试');
  push(P.isRetryable(new Error('HTTP 404')) === false, '404 不重试');
  push(P.isRetryable(new Error('request ECONNRESET')) === true, '连接重置可重试');
  push(P.isRetryable(Object.assign(new Error('x'), { __shell: true })) === true,
    '空壳页可重试（可能是瞬时反爬）');

  /* ============ H. 真实请求：重试链路 ============ */
  hits = {};
  const okBody = await engine.fetchText(BASE + '/flaky', { retry: 2 });
  push(/重试成功/.test(okBody), '前两次 503，第三次成功（退避重试生效）');
  push(hits['/flaky'] === 3, `/flaky 共请求 ${hits['/flaky']} 次（需 3）`);

  hits = {};
  let e404 = '';
  try { await engine.fetchText(BASE + '/missing', { retry: 2 }); } catch (e) { e404 = e.message; }
  push(/HTTP 404/.test(e404), `404 直接失败：${e404}`);
  push(hits['/missing'] === 1, `404 只请求 ${hits['/missing']} 次（不该重试）`);

  hits = {};
  const okPhone = await engine.fetchText(BASE + '/forbidden', { retry: 2 });
  push(/手机 UA 通过/.test(okPhone), '403 后换手机 UA 拿到内容');
  push(hits['/forbidden'] === 2, `/forbidden 请求 ${hits['/forbidden']} 次（1 次 403 + 1 次换 UA）`);

  /* ============ I. 会话预热 ============ */
  hits = {};
  engine.resetWarmup();
  const src = engine.normalizeSource({
    name: '桩站', url: BASE, charset: '',
    ruleSearch: { bookList: '#list a', bookName: 'a@text', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1@text' },
    ruleToc: { chapterList: '#list a', chapterName: '@text', chapterUrl: '@href' },
    ruleContent: { content: '#content@html' },
    searchUrl: '/search?q={{key}}',
  })[0];
  push(!!src, '书源规范化成功');
  await engine.fetchDetail(src, BASE + '/book/meta');
  push((hits['/'] || 0) >= 1, `首次抓取前访问了首页预热（${hits['/'] || 0} 次）`);

  /* ============ J. 详情页 og meta 兜底 ============ */
  const det = await engine.fetchDetail(src, BASE + '/book/meta');
  push(det.name === '深海余生', `详情书名走 og meta = ${det.name}`);
  push(det.author === '林某', `详情作者走 og meta = ${det.author}`);
  push(det.tocUrl === BASE + '/list/meta', `目录地址取 og:read_url = ${det.tocUrl}`);
  push(/深海/.test(det.intro), '简介走 og:description');
  push(det.lastChapter === '第七十二章 归途', '最新章走 og:latest_chapter_name');

  /* ============ K. 目录去噪 / 卷标题 / 预览区 ============ */
  const tocSrc = Object.assign({}, src, {
    toc: { list: '#list2 li, #list li', name: 'a@text', link: 'a@href' },
  });
  const toc = await engine.fetchToc(tocSrc, BASE + '/list/preview');
  const titles = toc.map((c) => c.title);
  push(!titles.some((x) => /展开全部/.test(x)), '「展开全部」被过滤');
  push(titles.includes('第一卷 沉船'), '卷标题被保留（isVolume）');
  const vol = toc.find((c) => c.title === '第一卷 沉船');
  push(vol && vol.isVolume === true && vol.url === '', '卷标题标记为 isVolume 且无地址');
  const real = toc.filter((c) => !c.isVolume);
  push(real.length === 6, `正式章节 ${real.length} 条（3 主 + 3 预览，需 6）`);
  push(new Set(real.map((c) => c.url)).size === real.length, '章节 URL 无重复');

  /* ============ L. 倒序翻转 ============ */
  const revSrc = Object.assign({}, src, {
    toc: { list: '#list a', name: '@text', link: '@href', reverse: true },
  });
  const rev = await engine.fetchToc(revSrc, BASE + '/list/reverse');
  push(/第一章/.test(rev[0].title), `倒序站翻转后首章 = ${rev[0].title}`);
  push(/第五章/.test(rev[rev.length - 1].title), `末章 = ${rev[rev.length - 1].title}`);
  const noRev = await engine.fetchToc(Object.assign({}, revSrc, {
    toc: { list: '#list a', name: '@text', link: '@href' },
  }), BASE + '/list/reverse');
  push(/第五章/.test(noRev[0].title), '未声明 reverse 时不翻转（保持原序）');

  /* ============ M. 正文清洗 ============ */
  const ch = await engine.fetchChapter(src, BASE + '/c/1', { title: '第一章 出发' });
  push(/码头上的雾/.test(ch.content), '正文主体保留');
  push(!/请记住本站域名/.test(ch.content), '推广行被清掉');
  push(!/本章未完/.test(ch.content), '「本章未完」提示行被清掉');
  push(!/^首页$/m.test(ch.content), '纯导航链接行被清掉');
  push(/船笛响了三声/.test(ch.content), '末尾正常段落保留');
  push(!/\n{3,}/.test(ch.content), '连续空行被压缩');
  push(!/第一章 出发/.test(ch.content), '与章节标题重复的行被清掉');

  /* ============ N. 空壳 / 登录 / 404 的可读报错 ============ */
  const mkSrc = (tocRule) => Object.assign({}, src, { toc: tocRule });
  let shellErr = '';
  try {
    await engine.fetchToc(mkSrc({ list: '#list a', name: '@text', link: '@href' }), BASE + '/shell');
  } catch (e) { shellErr = e.message; }
  push(/反爬|webView/.test(shellErr), `空壳页报错可执行：${shellErr.slice(0, 60)}…`);
  push(/webView/.test(shellErr), '空壳报错里给出了 ##{"webView":true} 的解法');

  let loginErr = '';
  try {
    await engine.fetchToc(mkSrc({ list: '#list a', name: '@text', link: '@href' }), BASE + '/loginpage');
  } catch (e) { loginErr = e.message; }
  push(/登录/.test(loginErr), `登录页报错指明要配 Cookie：${loginErr.slice(0, 50)}…`);

  /* ============ O. 规则选项段贯通真实请求 ============ */
  hits = {};
  const optSrc = Object.assign({}, src, {
    toc: { list: '#list2 li##{"ua":"mobile"}', name: 'a@text', link: 'a@href' },
  });
  const optToc = await engine.fetchToc(optSrc, BASE + '/list/preview');
  push(optToc.length >= 6, `规则带选项段仍能正常抽目录（${optToc.length} 条）`);

  /* ============ P. 主进程诊断 IPC ============ */
  const diag = await global.__diagnose(BASE + '/list/preview');
  push(Array.isArray(diag.steps) && diag.steps.length >= 3, `诊断返回 ${diag.steps && diag.steps.length} 个步骤`);
  const warm = diag.steps.find((s) => s.step === 'warmup');
  push(warm && /Cookie/.test(warm.detail), `预热步骤：${warm && warm.detail}`);
  const deskStep = diag.steps.find((s) => s.step === 'ua:desktop');
  push(deskStep && deskStep.ok === true, `桌面 UA 通道成功：${deskStep && deskStep.detail}`);
  push(diag.recommend === 'http', `诊断结论 = ${diag.recommend}（需 http）`);

  const diag2 = await global.__diagnose(BASE + '/shell');
  const say = diag2.steps.find((s) => s.step === 'ua:desktop');
  push(say && say.ok === false, `空壳页在诊断里被判失败：${say && say.detail}`);

  /* ============ 汇总 ============ */
  const pass = log.filter((l) => l.startsWith('PASS')).length;
  const fail = log.filter((l) => l.startsWith('FAIL')).length;
  console.log('\n' + log.join('\n'));
  console.log(`\n=== ${fail === 0 ? 'ALL PASS' : 'HAS FAIL'}  ${pass}/${pass + fail} ===`);
  app.exit(fail === 0 ? 0 : 1);
}).catch((e) => {
  console.log('诊断脚本异常：', e && e.stack || e);
  app.exit(1);
});
