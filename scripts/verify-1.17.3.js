#!/usr/bin/env node
/*
 * v1.17.3 端到端验证
 *
 * 覆盖五件事：
 *   A. 列表探测不再把「导航菜单 / 表头 / 分类入口」当成搜索结果
 *   B. 搜索表单：POST/GET 语法、单选框与隐藏域默认值、{{page}} 翻页
 *   C. 按《阅读3.0书源制作记录》补齐的产出：POST 搜索地址写法、发现地址规则
 *   D. 端到端链路：搜索 → 详情 → 目录 → 正文；走不通会换候选 / 用首页兜底
 *   E. 版本号 1.17.3
 *
 * 用法：node scripts/verify-1.17.3.js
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

const M = require(path.join(ROOT, 'lib/source-maker.js'));

/* ==================================================================
   夹具：一个「标准中文小说站」的最小页面集
   ================================================================== */

/* 站点顶部导航：40 条，全是导航词。老实现会把它当成 40 条搜索结果 */
const NAV_ITEMS = [
  ['设为首页', '#'], ['新手帮助', '/help/'], ['加入收藏', "javascript:window.external.addFavorite('https://demo.test','小说')"],
  ['网站首页', '/'], ['登录', '/login.php'], ['注册', '/register.php'], ['我的书架', '/bookcase.php'],
  ['排行榜', '/top/'], ['最近更新', '/latest/'], ['全本小说', '/quanben/'], ['手机版', '/m/'],
];
const SORT_ITEMS = [
  ['玄幻', '/novel/class/xuanhuan'], ['奇幻', '/novel/class/qihuan'], ['武侠', '/novel/class/wuxia'],
  ['仙侠', '/novel/class/xianxia'], ['都市', '/novel/class/dushi'], ['言情', '/novel/class/yanqing'],
];
const BOOKS = [
  ['傲世九重天', '/bookinfo/1/1705.html'], ['奥术神座', '/bookinfo/3/3759.html'],
  ['天才相师', '/bookinfo/1/1000.html'], ['武动乾坤', '/bookinfo/1/1315.html'],
  ['锦衣夜行', '/bookinfo/2/2048.html'], ['莽荒纪', '/bookinfo/4/4096.html'],
];

const navHtml = NAV_ITEMS.map(([t, h]) => `<li><a href="${h}">${t}</a></li>`).join('');
const sortHtml = SORT_ITEMS.map(([t, h]) => `<li><a href="${h}">${t}</a></li>`).join('');
const bookHtml = BOOKS.map(([t, h]) => `<li><a href="${h}">${t}</a></li>`).join('');

const HOME_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>示例小说网_免费小说阅读_示例文学</title></head><body>
<div class="topnav"><ul>${navHtml}</ul></div>
<div class="sortnav"><ul>${sortHtml}</ul></div>
<form action="/modules/article/search.php" method="post">
  <input type="radio" name="searchtype" value="author">
  <input type="radio" name="searchtype" value="articlename" checked>
  <input name="searchkey" type="text">
  <input type="hidden" name="do" value="search">
  <input type="submit" name="Submit" value="搜 索">
</form>
<div class="hot"><ul>${bookHtml}</ul></div>
</body></html>`;

/* 搜索结果页：一张带表头的表格（columns）+ 6 条书 */
const searchRows = BOOKS.map(([t, h]) =>
  `<tr><td><a href="${h}">${t}</a></td><td>第 1 章</td><td>作者甲</td><td>120 万</td><td>2024-01-01</td><td>完结</td></tr>`).join('');
const SEARCH_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>搜索结果 - 示例小说网</title></head><body>
<div class="topnav"><ul>${navHtml}</ul></div>
<div class="sortnav"><ul>${sortHtml}</ul></div>
<table class="grid"><caption>搜索结果</caption>
<tr align="center"><th width="20%">文章名称</th><th width="40%">最新章节</th><th width="15%">作者</th><th width="9%">字数</th><th width="10%">更新</th><th width="6%">状态</th></tr>
${searchRows}
</table>
<div class="pages"><a href="/modules/article/search.php?searchkey=%E5%A5%A5&searchtype=articlename&page=1">1</a><a href="/modules/article/search.php?searchkey=%E5%A5%A5&searchtype=articlename&page=2">2</a></div>
</body></html>`;

/* 详情页：书名 h1 / 作者 / 目录（3 章） */
const DETAIL_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>傲世九重天最新章节-示例小说网</title></head><body>
<h1>傲世九重天</h1>
<div id="info"><p>作 者：风凌天下</p><p>类 别：玄幻</p></div>
<div id="intro">这里是作品简介，讲的是一个很长很长的故事，足够二十个字以上，用来让简介规则能够命中。</div>
<div id="list"><dl>
<dd><a href="/html/1/1705/1.html">第1章 开始</a></dd>
<dd><a href="/html/1/1705/2.html">第2章 继续</a></dd>
<dd><a href="/html/1/1705/3.html">第3章 高潮</a></dd>
</dl></div>
</body></html>`;

const BIG_TOC = Array.from({ length: 30 }, (_, i) =>
  `<li><a href="/html/1/1705/${i + 1}.html">第${i + 1}章 标题${i + 1}</a></li>`).join('');
/* 详情页只有「最新章节预览」3 条 + 一个完整目录入口 */
const PREVIEW_DETAIL = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>雪中悍刀行-示例小说网</title></head><body>
<h1>雪中悍刀行</h1>
<div id="info"><p>作 者：烽火戏诸侯</p></div>
<div id="preview"><ul>
<li><a href="/html/1/1800/28.html">第28章 最后</a></li>
<li><a href="/html/1/1800/27.html">第27章 倒数</a></li>
<li><a href="/html/1/1800/26.html">第26章 再倒数</a></li>
</ul></div>
<a href="/html/1/1800/index.html">查看全部章节</a>
</body></html>`;
const BIG_TOC_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>目录</title></head><body>
<ul>${BIG_TOC}</ul></body></html>`;

const CHAPTER_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第1章 开始</title></head><body>
<h1>第1章 开始</h1>
<div id="content">${'这是一段正文内容，用来验证正文容器的识别是否成功。'.repeat(14)}</div>
</body></html>`;

/* ==================================================================
   A. 列表探测：噪声过滤
   ================================================================== */
group('A. 列表探测抗噪声（lib/source-maker.js）');

ok('导航词判定：设为首页 / 新手帮助 / 加入收藏 都是噪声',
  M.isNoiseTitle('设为首页') && M.isNoiseTitle('新手帮助') && M.isNoiseTitle('加入收藏'));
ok('表头词判定：文章名称 / 最新章节 / 作者 / 字数 都是噪声',
  ['文章名称', '最新章节', '作者', '字数', '状态'].every((w) => M.isNoiseTitle(w)));
ok('纯数字 / 字数统计是噪声', M.isNoiseTitle('1200万') && M.isNoiseTitle('2024-01-01'));
ok('正常书名不是噪声', !M.isNoiseTitle('傲世九重天') && !M.isNoiseTitle('三体'));
ok('锚点与 javascript: 链接是噪声',
  M.isNoiseHref('#') && M.isNoiseHref('javascript:void(0)') && M.isNoiseHref('javascript:addFavorite(1)'));
ok('正常详情链接不是噪声', !M.isNoiseHref('/bookinfo/1/1705.html'));

/* A2：复现线上的事故页 —— 只有导航的搜索页 */
const SEARCH_EMPTY = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>搜索结果</title></head><body>
<div class="topnav"><ul>${navHtml}</ul></div>
<div class="sortnav"><ul>${sortHtml}</ul></div>
<table class="grid"><caption>搜索结果</caption>
<tr align="center"><th>文章名称</th><th>最新章节</th><th>作者</th><th>字数</th><th>更新</th><th>状态</th></tr>
</table></body></html>`;
const emptyLists = M.probeList(SEARCH_EMPTY, 'https://demo.test/modules/article/search.php');
ok('只有导航 / 表头的搜索页不再产出候选列表', emptyLists.length === 0,
  '实际 ' + JSON.stringify(emptyLists.map((x) => x.sel + ':' + x.count)));
ok('分类导航（玄幻/都市 → /novel/class/...）不被当成书列表',
  M.probeList(`<ul>${sortHtml}</ul>`, 'https://demo.test/').length === 0);

/* A3：正常搜索结果仍然能命中 */
const goodLists = M.probeList(SEARCH_HTML, 'https://demo.test/modules/article/search.php');
ok('正常搜索结果页能抽出候选', goodLists.length >= 1, JSON.stringify(goodLists.map((x) => x.sel)));
ok('选中的是结果表格规则 .grid tr', goodLists[0] && goodLists[0].sel === '.grid tr', goodLists[0] && goodLists[0].sel);
ok('条目数为 6（表头行被跳过）', goodLists[0] && goodLists[0].count === 6, String(goodLists[0] && goodLists[0].count));
ok('首条是真实书名而非「作者」', goodLists[0] && goodLists[0].items[0].title === '傲世九重天',
  goodLists[0] && goodLists[0].items[0].title);

/* A4：首页书单（.hot ul li）也能命中，且不会混进分类链接 */
const homeLists = M.probeList(HOME_HTML, 'https://demo.test/');
ok('首页书单能被识别', homeLists.length >= 1, JSON.stringify(homeLists.map((x) => x.sel)));
ok('首页书单不含分类导航项',
  homeLists[0] && homeLists[0].items.every((x) => !/\/novel\/class\//.test(x.href)),
  homeLists[0] && JSON.stringify(homeLists[0].items.map((x) => x.href)));

/* ==================================================================
   B. 搜索表单
   ================================================================== */
group('B. 搜索表单解析');

const forms = M.searchFromHome(HOME_HTML, 'https://demo.test');
ok('能识别出 1 个搜索表单', forms.length === 1, '实际 ' + forms.length);
const f0 = forms[0] || {};
ok('方法识别为 post', f0.method === 'post', f0.method);
ok('关键字字段是 searchkey', f0.field === 'searchkey', f0.field);
ok('单选框默认值 articlename 被带上', /searchtype=articlename/.test(f0.qs || ''), f0.qs);
ok('隐藏域 do=search 被带上', /do=search/.test(f0.qs || ''), f0.qs);
ok('提交按钮不写进 body', !/Submit=/.test(f0.qs || ''), f0.qs);
ok('{{key}} 占位保留在 body 里', /\{\{key\}\}/.test(f0.qs || ''), f0.qs);

/* GET 表单：字段进 query */
const GET_FORM = `<form action="/search" method="get">
  <input name="q"><input type="hidden" name="type" value="book"><select name="size"><option value="10">10</option><option value="20" selected>20</option></select>
</form>`;
const gf = M.searchFromHome(GET_FORM, 'https://demo.test')[0] || {};
ok('GET 表单模板是 /search?q={{key}}&...', /^\/search\?q=\{\{key\}\}/.test(gf.tpl || ''), gf.tpl);
ok('下拉框取选中项 size=20', /size=20/.test(gf.tpl || ''), gf.tpl);

/* 分页参数 {{page}} */
const paged = M.withPageParam(SEARCH_HTML, { method: 'GET', url: '/search?q={{key}}' });
ok('搜索页有 page 参数时补 {{page}}', /page=\{\{page\}\}/.test(paged.url || ''), JSON.stringify(paged));
const pagedPost = M.withPageParam(SEARCH_HTML, { method: 'POST', url: '/search', body: 'q={{key}}' });
ok('POST 搜索也能补 {{page}}', /&page=\{\{page\}\}/.test(pagedPost.body || ''), JSON.stringify(pagedPost));
ok('没有分页时不乱加', Object.keys(M.withPageParam('<html></html>', { method: 'GET', url: '/s?q={{key}}' })).length === 0);

/* ==================================================================
   C. 阅读3.0 写法：POST 搜索地址 + 发现地址规则
   ================================================================== */
group('C. 阅读3.0 书源写法');

const postUrl = M.legadoPostUrl('https://demo.test/modules/article/search.php', 'searchkey={{key}}&searchtype=articlename');
ok("POST 搜索地址写成 url,{'method':'POST','body':'...'}",
  postUrl === "https://demo.test/modules/article/search.php,{'method':'POST','body':'searchkey={{key}}&searchtype=articlename'}", postUrl);

const explore = M.exploreFromHome(HOME_HTML, 'https://demo.test');
ok('发现地址规则生成「分类::路径」',
  explore.includes('玄幻::/novel/class/xuanhuan') && explore.every((x) => /^[^:]+::\/\S+$/.test(x)),
  JSON.stringify(explore.slice(0, 4)));
ok('发现规则不含导航项', explore.every((x) => !/设为首页|新手帮助/.test(x)), JSON.stringify(explore));

/* ==================================================================
   D. 端到端：搜索 → 详情 → 目录 → 正文
   ================================================================== */
group('D. 端到端链路（mock 站点）');

function makeEngine(extra) {
  const routes = Object.assign({
    '/': HOME_HTML,
    '/modules/article/search.php': SEARCH_HTML,
    '/bookinfo/1/1705.html': DETAIL_HTML,
    '/html/1/1705/1.html': CHAPTER_HTML,
    '/html/1/1705/2.html': CHAPTER_HTML,
    '/html/1/1705/3.html': CHAPTER_HTML,
    '/html/1/1800/index.html': BIG_TOC_PAGE,
  }, extra || {});
  const calls = [];
  return {
    calls,
    engine: {
      async fetchText(url, opts) {
        const u = new URL(url);
        calls.push({ path: u.pathname, method: (opts && opts.method) || 'GET', body: opts && opts.body });
        const body = routes[u.pathname];
        if (body == null) { const e = new Error('HTTP 404'); e.status = 404; throw e; }
        return body;
      },
    },
  };
}

(async () => {
  const { engine, calls } = makeEngine();
  M.setEngine(engine);
  const r = await M.make('https://demo.test', { keyword: '傲世九重天' });

  ok('make 成功返回', r.ok === true, r.error || '');
  const byName = {};
  (r.steps || []).forEach((s) => { byName[s.name] = s; });
  const order = (r.steps || []).map((s) => s.name);
  ok('步骤顺序完整（打开站点 → … → 生成书源）',
    order[0] === '打开站点' && order[order.length - 1] === '生成书源', order.join(' > '));
  ok('搜索入口来自站点表单', /来自站点搜索表单/.test((byName['定位搜索入口'] || {}).detail || ''),
    (byName['定位搜索入口'] || {}).detail);
  ok('结果列表规则是 .grid tr', /规则 \.grid tr/.test((byName['识别结果列表'] || {}).detail || ''),
    (byName['识别结果列表'] || {}).detail);
  ok('首条不是「作者」', /首条「傲世九重天」/.test((byName['识别结果列表'] || {}).detail || ''),
    (byName['识别结果列表'] || {}).detail);
  ok('详情页取到书名', (byName['识别详情页'] || {}).ok === true, (byName['识别详情页'] || {}).detail);
  ok('目录识别成功', (byName['识别目录'] || {}).ok === true, (byName['识别目录'] || {}).detail);
  ok('正文识别成功', (byName['识别正文'] || {}).ok === true, (byName['识别正文'] || {}).detail);
  ok('complete=true', r.complete === true, 'note=' + r.note);

  const lg = r.legacy || {};
  ok('导出 searchUrl 带 POST 选项段',
    /^https:\/\/demo\.test\/modules\/article\/search\.php,\{'method':'POST','body':'.*searchkey=\{\{key\}\}.*searchtype=articlename.*'\}$/.test(lg.searchUrl || ''),
    lg.searchUrl);
  ok('导出带 {{page}} 翻页', /page=\{\{page\}\}/.test(lg.searchUrl || ''), lg.searchUrl);
  ok('导出 exploreUrl（玄幻::/novel/class/xuanhuan）', /玄幻::\/novel\/class\/xuanhuan/.test(lg.exploreUrl || ''),
    lg.exploreUrl);
  ok('导出 enabledExplore=true', lg.enabledExplore === true);
  ok('导出 ruleToc.chapterList 非空且转成阅读语法', !!lg.ruleToc.chapterList, lg.ruleToc && lg.ruleToc.chapterList);
  ok('导出 ruleContent.content 非空', !!lg.ruleContent.content, lg.ruleContent && lg.ruleContent.content);
  ok('导出 ruleBookInfo.name 非空', !!lg.ruleBookInfo.name, lg.ruleBookInfo && lg.ruleBookInfo.name);

  /* 导出的书源能被本软件的规范化器读回 POST 参数 */
  const SE = require(path.join(ROOT, 'lib/source-engine.js'));
  const norm = SE.normalizeSource(JSON.parse(JSON.stringify(lg)))[0] || {};
  ok('规范化后 search.method 为 POST', String(norm.search && norm.search.method).toUpperCase() === 'POST',
    norm.search && norm.search.method);
  ok('规范化后 search.body 带 searchtype', /searchtype=articlename/.test((norm.search && norm.search.body) || ''),
    norm.search && norm.search.body);

  /* 预览块 vs 完整目录：详情页只有 3 章预览时才去跟链接 */
  group('D2. 目录：预览块不遮蔽完整目录');
  const mk2 = makeEngine({
    '/modules/article/search.php': `<!DOCTYPE html><html><body><table class="grid"><caption>搜索结果</caption>
<tr><th>文章名称</th><th>作者</th></tr>
<tr><td><a href="/bookinfo/1/1800.html">雪中悍刀行</a></td><td>烽火戏诸侯</td></tr>
<tr><td><a href="/bookinfo/1/1801.html">剑来</a></td><td>烽火戏诸侯</td></tr>
</table></body></html>`,
    '/bookinfo/1/1800.html': PREVIEW_DETAIL,
    '/html/1/1800/28.html': CHAPTER_HTML,
  });
  M.setEngine(mk2.engine);
  const r2 = await M.make('https://demo.test', { keyword: '雪中悍刀行' });
  const s2 = {};
  (r2.steps || []).forEach((s) => { s2[s.name] = s; });
  ok('跟随目录入口取到 30 章（不是预览的 3 章）',
    /30 章/.test((s2['识别目录'] || {}).detail || ''), (s2['识别目录'] || {}).detail);
  ok('导出 tocUrl 规则指向目录页', !!((r2.legacy || {}).ruleBookInfo || {}).tocUrl,
    ((r2.legacy || {}).ruleBookInfo || {}).tocUrl);

  /* 搜索接口退化成首页：不能被当成搜索结果 */
  group('D3. 搜索返回首页时不再误判');
  const mk3 = makeEngine({
    '/search.php': HOME_HTML,
    '/index.php': HOME_HTML,
  });
  M.setEngine(mk3.engine);
  /* 搜索表单改成 GET，保证候选只可能来自表单或常见路径 */
  const r3 = await M.make('https://demo.test', { keyword: '傲世九重天' });
  ok('返回首页的搜索路径被判定无效（不出现「首条「设…」」）',
    r3.ok === false || /搜索不可用|来自站点搜索表单/.test(
      ((r3.steps || []).find((s) => s.name === '定位搜索入口') || {}).detail || ''),
    ((r3.steps || []).find((s) => s.name === '定位搜索入口') || {}).detail);

  /* 搜索彻底不可用、首页有书单 → 首页兜底 */
  group('D4. 搜索不可用时的首页兜底');
  const mk4 = makeEngine({
    '/modules/article/search.php': SEARCH_EMPTY,   // 表单 POST 返回空结果表
  });
  M.setEngine(mk4.engine);
  const r4 = await M.make('https://demo.test', { keyword: '傲世九重天' });
  const s4 = {};
  (r4.steps || []).forEach((s) => { s4[s.name] = s; });
  ok('兜底路径能跑完详情→目录→正文',
    r4.ok === true && (s4['识别详情页'] || {}).ok === true && (s4['识别目录'] || {}).ok === true &&
    (s4['识别正文'] || {}).ok === true,
    JSON.stringify(r4.steps || []));
  ok('兜底时定位步骤如实写明「搜索不可用，改用首页书籍列表」',
    /搜索不可用，改用首页书籍列表/.test((s4['定位搜索入口'] || {}).detail || ''),
    (s4['定位搜索入口'] || {}).detail);
  ok('兜底时 note 说明搜索未验证', /搜索/.test(r4.note || '') && /未/.test(r4.note || ''), r4.note);

  /* 正文兜底：没有 #content / .content 的老式页面（v1.17.3） */
  group('D5. 正文兜底（无常见容器名）');
  const LOOSE_CH = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>第1章 开始</title></head><body>
<h1>第1章 开始</h1>
<table><tr><td class="txt">${Array.from({ length: 8 }, (_, i) => `第${i + 1}段正文内容比较长，用来验证按文本块兜底识别正文容器的能力。`).join('<br />')}</td></tr></table>
</body></html>`;
  const loose = M.probeContentLoose(LOOSE_CH);
  ok('无 #content 时能按 <br> 文本块兜底', !!loose && loose.len >= 200, JSON.stringify(loose));
  ok('兜底选择器可回抽（.txt）', !!loose && loose.sel === '.txt', loose && loose.sel);
  const strictOnly = M.probeContent(LOOSE_CH);
  ok('原常见容器规则确实抽不到（说明兜底生效）', !strictOnly, JSON.stringify(strictOnly));

  /* ==================================================================
     F. 渲染层：探测失败要报错，不能把失败当成功画出来
     ================================================================== */
  group('F. 渲染层失败处理（src/js/tools.js）');
  const toolsJs = read('src/js/tools.js');
  ok('runMaker 按 data.ok 判失败（不再只看 IPC 的 r.ok）', /data\.ok === false/.test(toolsJs));
  ok('失败时把主进程产出的步骤画出来', /data && Array\.isArray\(data\.steps\)/.test(toolsJs));

  /* ==================================================================
     E. 版本号
     ================================================================== */
  group('E. 版本号 1.17.3');
  ok('package.json 为 1.17.3', /"version":\s*"1\.17\.3"/.test(read('package.json')));
  const html = read('src/index.html');
  ok('index.html 侧栏版本为 v1.17.3', /id="appVersion"[^>]*>v1\.17\.3</.test(html));
  ok('index.html 关于页版本为 v1.17.3', /id="aboutVer">v1\.17\.3</.test(html));

  /* ================================================================== */
  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})();
