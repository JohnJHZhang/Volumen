'use strict';
/**
 * v1.15.0（#4）一键制作书源。
 *
 * 用户的要求是「按书源制作教程，输个网址就能生成一个书源，然后导出 .json 或直接导入」。
 * 真正的书源制作是人工读站点 HTML、写选择器；这里能做的是把它变成
 * 「按站点常见形态逐项试探 + 结果验证」，能成的站点直接出规则，
 * 不能成的把每一步的失败原因如实报回去，用户至少知道卡在哪一环。
 *
 * 探测分五步，每步都独立可失败：
 *   1. 站点可访问性 + 编码（gbk / utf-8 / big5）
 *   2. 搜索入口：把常见搜索路径模板 + 站点首页里抓出的搜索表单逐个试，
 *      用「返回页里像书名的链接数」判分，取最高分那个
 *   3. 结果列表：在搜索页上试常见列表选择器，取「能抽出 ≥2 条带链接的同级节点」
 *   4. 详情 / 目录：拿第 1 条结果进去，试常见标题、作者、目录选择器
 *   5. 正文：拿目录第 1 条进去，试 `#content` / `.content` / `article` 等
 *
 * 输出是 Legado 兼容结构（顶层 searchUrl + ruleSearch / ruleBookInfo / ruleToc /
 * ruleContent），这样既能被本软件导入，也能被其他阅读 App 认。
 */

const { textOf, parse: parseHtml, htmlOf } = require('./html');
const X = require('./extract');
const P = require('./req-policy');

/* ==========================================================================
   v1.17.3（#1）：把「导航菜单 / 表头」和「真正的书籍列表」区分开
   --------------------------------------------------------------------------
   老实现的 probeList 只做了一件事：拿 LIST_SELS 逐个试，抽出「2~60 字的
   链接文本」就算命中，再按条数打分。于是出现了一个真实事故：

     打开站点 https://www.piaotia.com
     定位搜索入口   来自站点搜索表单 · 匹配到 40 条
     识别结果列表   规则 .grid tr · 首条「作者」
     识别详情页     未取到书名
     识别目录       详情页既没有章节列表，也没找到「目录 / 开始阅读」入口
     识别正文       跳过（目录未识别）

   40 条并不是书，而是站点顶部的导航条（设为首页 / 新手帮助 / 网站首页 …）
   和搜索结果表格的表头（文章名称 / 最新章节 / 作者 / 字数 …）。因为这些
   词恰好都在「2~60 字」范围内，按长度打分反而比分高的书还高。

   修复分三层：
     1. 先把「导航词 / 表头词 / 纯数字 / 锚点链接」这类噪声条目过滤掉
     2. 打分改成看「像不像详情页」——链接里带数字 ID、路径有层级、
        同名模板成批出现、标题长度分布像书名
     3. 拿列表第 1 条真的走一遍详情→目录→正文，走不通就换下一个候选，
        而不是先宣布「匹配到 40 条」再把后面全判失败
   ========================================================================== */

/* 导航词：站点顶部/底部菜单里一定会出现的词，出现即判为噪声 */
const NOISE_EXACT = new Set([
  '首页', '设为首页', '加入收藏', '返回首页', '网站首页', '回到首页', '帮助', '新手帮助', '使用帮助',
  '登录', '注册', '注销', '书架', '我的书架', '全部小说', '排行榜', '分类', '最近更新', '加入书签',
  '繁体', '简体', '手机版', '返回', '更多', '下一页', '上一页', '尾页', '末页', '下一页>', '<<上一页',
  '订阅', '公告', '评论', '目录', '投票', '推荐', '本周', '本月', '最新', '热门', '全本', '完本',
  '全本小说', '全本小说网', '完结小说', '安卓版', '苹果版', '电脑版', '繁體', '简体中文',
  '章节列表', '开始阅读', '查看目录', '返回列表', '加入书架', '关闭', '展开', '收起', 'TOP',
  '首页>', '作品分类', '阅读记录', '下载APP', '客户端',
]);

/* 表头词：搜索结果通常是一张表，<th> 里的列名绝不能被当成书名 */
const NOISE_HEADER_RE = new RegExp('^(' + [
  '文章名称', '书籍名称', '小说名称', '作品名称', '书名', '书籍', '小说', '作品',
  '最新章节', '最新章节列表', '最新更新', '最后更新', '最近更新',
  '作者', '作者名', '字数', '更新', '更新时间', '状态', '分类', '类型', '类别',
  '简介', '介绍', '操作', '投票', '点击', '点击数', '大小', '时间', '序号', '封面',
  '阅读', '下载', '进度', '来源', '章节', '最新章节(更新时间)', '最新章节/更新时间',
].join('|') + ')$');

/* 分类栏目词：导航里的「玄幻 / 修真 / 都市」这类 2~4 字栏目名，
 * 长得像书名，但点进去是分类列表页而不是书籍详情页。 */
const GENRE_WORDS = new Set([
  '玄幻', '玄幻魔法', '奇幻', '奇幻魔法', '武侠', '武侠修真', '仙侠', '仙侠修真', '修真', '修仙',
  '都市', '都市言情', '言情', '历史', '历史军事', '军事', '科幻', '科幻灵异', '网游', '网游竞技',
  '竞技', '灵异', '悬疑', '恐怖', '其他', '女生', '男生', '女频', '男频', '同人', '耽美', '穿越',
  '重生', '官场', '职场', '校园', '青春', '古言', '现言', '轻小说', '二次元', '动漫', '文学',
  '名著', '社科', '哲学', '传记', '财经', '管理', '励志', '生活', '教育', '科技', '体育', '游戏',
  '娱乐', '音乐', '影视', '短篇', '全本', '完本', '完结', '连载', '免费', 'VIP', '最新', '热门',
]);

/* 路径里出现这些词，说明是「分类 / 排行 / 列表」入口，不是书籍详情页 */
const CATEGORY_PATH_RE = /\/(booksort|bookclass|sort|class|category|cate|fenlei|channel|booktop|top|rank|paihang|quanben)[\/_-]?\d*/i;

/** 标题是不是「噪声」（导航词 / 表头 / 纯数字 / 时间） */
function isNoiseTitle(title) {
  const s = String(title || '').replace(/\s+/g, ' ').trim();
  if (!s) return true;
  if (s.length > 60) return true;
  if (NOISE_EXACT.has(s.replace(/\s/g, ''))) return true;
  if (NOISE_HEADER_RE.test(s.replace(/\s/g, ''))) return true;
  if (/^[\d\s.,:%\-/+]+$/.test(s)) return true;          // 纯数字 / 日期 / 页码
  if (/^\d+(\.\d+)?\s*(k|w|千|万|亿|字)(字|字左右)?$/i.test(s)) return true;  // 「1200万字」这类字数统计
  if (/^(上一章|下一章|上一页|下一页)$/.test(s)) return true;
  return false;
}

/** 链接是不是「噪声」（锚点 / 脚本 / 邮件电话） */
function isNoiseHref(href) {
  const s = String(href || '').trim();
  if (!s) return true;
  if (/^(#|javascript:|mailto:|tel:|void\s*\()/i.test(s)) return true;
  return false;
}

/** 链接大概的形态：是否带数字 ID、路径有几层 */
function hrefShape(href, baseUrl) {
  try {
    const u = new URL(href, baseUrl || 'https://x/');
    const segs = u.pathname.split('/').filter(Boolean);
    return { path: u.pathname, depth: segs.length, hasId: /\d/.test(u.pathname), search: u.search };
  } catch (_) {
    return { path: '', depth: 0, hasId: false, search: '' };
  }
}

/**
 * 把 URL 里的数字换成占位符，用来判断「这一批链接是不是同一个模板」。
 * /bookinfo/1/1705.html 与 /bookinfo/1/1315.html → /bookinfo/N/N.html
 * 同一模板成批出现，是结果列表 / 目录页的典型特征。
 */
function hrefTemplate(href, baseUrl) {
  try {
    const u = new URL(href, baseUrl || 'https://x/');
    return u.pathname.replace(/\d+/g, 'N');
  } catch (_) { return ''; }
}

/* 常见搜索路径模板。{{key}} 由引擎按书源规则替换，这里只生成模板本身。 */
const SEARCH_TPLS = [
  '/search.php?keyword={{key}}',
  '/search.php?q={{key}}',
  '/search?keyword={{key}}',
  '/search?q={{key}}',
  '/search?wd={{key}}',
  '/search?searchkey={{key}}',
  '/search/{{key}}',
  '/s?q={{key}}',
  '/s/{{key}}',
  '/so/{{key}}',
  '/index.php?m=search&keyword={{key}}',
  '/e/search/index.php',
];

/* 结果列表的常见选择器。顺序即优先级：越具体的排前面，`li` 这种太宽的排最后 */
const LIST_SELS = [
  '.result-item', '.bookbox', '.book-item', '.booklist li', '.result-list li',
  '.novelslist li', '.listmain dd', '.hot_sale', '.book-list li', '.search-list li',
  '.librarylist li', '.grid tr', '#list li', '#hotcontent .item',
  '.content li', 'ul.list li', '.result li', 'dl dd', 'ul > li',
];

/* 详情页字段 */
const NAME_SELS = ['h1', '.bookname h1', '#info h1', '.book-info h1', '.book h1', '.title h1', 'h2', '.name'];
const AUTHOR_SELS = ['#info p', '.author', '.book-info .author', '.booktag', '.info p', 'p.author', '.book .info'];
const COVER_SELS = ['#fmimg img', '.book-img img', '.cover img', '.bookinfo img', 'img'];
const INTRO_SELS = ['#intro', '.intro', '.book-intro', '#bookIntro', '.desc', '.summary', '#content'];

/* 目录页 */
const TOC_SELS = [
  '#list dd', '.listmain dd', '#chapterlist li', '.chapter-list li',
  '.chapterlist li', '#play_0 li', '.list-chapter li',
  'dl dd', '.toc li', '#toc li', 'ul.chapters li',
  /* v1.17.0（#4）：网页搜书要认「没写过书源的站」，
   * 这几种是中文小说站最常见的目录容器写法，之前漏在列表外 */
  '#list li', '#chapterList li', '#list ul li', '#booklist li', '.volume-wrap li',
  /* v1.17.3：目录页用无 id 的 <ul><li> 分卷很常见（飘天文学 /html/1/1705/index.html），
   * 放最后兜底 —— 只有「每项都带链接且至少有 3 章」才会被采用 */
  '#chapterlist li', '.chapter li', 'ul li',
];

/* 正文页 */
const CONTENT_SELS = [
  '#content', '.content', '#chaptercontent', '.chapter-content',
  '#booktxt', '.read-content', 'article', '.text', '#nr1', '#htmlContent',
];

/**
 * 探测一件站点需要网络。这里不直接 require 主进程，而是从
 * source-engine 借 fetchText —— 它已经处理了 net.fetch、编码、UA、超时。
 *
 * v1.19.1：还要借 renderPage —— 有些站（西瓜书屋 xiguashuwu1 → xiguashuwu6、
 * 第一版主 m.diyibanzhu3）首页只回 39 字节的 `<script src="/_guard/auto.js">`
 * 守卫页，HTTP 通道怎么抓都是空壳，只有真浏览器跑完 JS 才会下发真实页面。
 */
let engine = null;
function setEngine(e) { engine = e; }

/** 渲染器是否可用（主进程注入了 renderPage 才有） */
function canRender() {
  return !!(engine && typeof engine.renderPage === 'function');
}

/** 调一次渲染取页；失败返回 null，不抛 */
async function renderGrab(url, opts) {
  if (!canRender()) return null;
  try {
    const html = await engine.renderPage(String(url), opts || {});
    return html == null ? null : String(html);
  } catch (_) { return null; }
}

function hostOf(u) {
  try { return new URL(String(u || '')).host.toLowerCase(); } catch (_) { return ''; }
}
function originOf(u) {
  try {
    const x = new URL(String(u || ''));
    return x.origin;
  } catch (_) { return ''; }
}

/** 两段 HTML 是不是同一页（搜索结果页退化成首页时的识别） */
function sameDoc(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > Math.max(300, b.length * 0.03)) return false;
  const head = (x) => x.replace(/\s+/g, '').slice(0, 600);
  return head(a) === head(b);
}

/** 抓一页；失败不抛，返回 {ok, body, error, ms} */
async function grab(url, opts) {
  const t0 = Date.now();
  try {
    const body = await engine.fetchText(url, opts || {});
    return { ok: true, body: body || '', ms: Date.now() - t0, url };
  } catch (e) {
    return { ok: false, body: '', error: (e && e.message) || String(e), ms: Date.now() - t0, url };
  }
}

/**
 * 抓一页（v1.19.1：带渲染兜底）。
 *
 * 什么时候升级到浏览器渲染：
 *   1. HTTP 直接失败 / 返回过短（< 200 字节）；或
 *   2. 命中了反爬壳（`_guard/auto.js` 守卫页、Cloudflare 挑战页、WAF 验证页）；
 *   3. HTTP 成功但正文区域抽不到东西（调用方传 `opts.probe` 做二次确认）。
 *
 * 渲染回来的页面如果还是壳，就原样返回 HTTP 的结果，由上层照常报错 ——
 * 绝不因为「渲染也没用」而吞掉真实错误。
 */
async function grabSmart(url, opts) {
  opts = opts || {};
  const r = await grab(url, opts);
  if (!r.ok && /^HTTP 4\d\d/.test(String(r.error || ''))) return r;
  const weak = !r.ok || String(r.body || '').trim().length < 200
    || P.isShellPage(r.body, { minLen: 200 }).shell;
  if (!weak || !canRender()) return r;
  const html = await renderGrab(url, {
    wait: opts.wait || 1500,
    timeout: opts.timeout || 30000,
    headers: opts.headers,
  });
  if (!html) return r;
  if (P.isShellPage(html, { minLen: 200 }).shell) return r;
  return { ok: true, body: html, ms: Date.now() - r.ms, url, rendered: true };
}

/** 相对链接转绝对；失败返回 '' */
function absOf(href, base) {
  try { return new URL(String(href || ''), base || 'https://x/').toString(); } catch (_) { return ''; }
}

/** 列表候选的最低分。低于这个分数宁可当「没探到」，也不要推给下一步 */
const MIN_LIST_SCORE = 40;

/**
 * 判断一段 HTML 像不像「搜索结果页」，并抽出候选条目。
 *
 * v1.17.3：不再「能抽到 2 条链接就算命中」。先剔除导航词 / 表头词 /
 * 锚点链接，再按「链接像不像详情页」打分，分太低的候选直接丢掉。
 */
function probeList(html, pageUrl) {
  const out = [];
  for (const sel of LIST_SELS) {
    let nodes = [];
    try { nodes = X.nodesOf(html, sel).nodes || []; } catch (_) { continue; }
    if (nodes.length < 2) continue;
    const seen = new Set();
    const items = [];
    for (const n of nodes.slice(0, 60)) {
      const anchor = firstAnchor(n);
      if (!anchor) continue;
      if (isNoiseHref(anchor.href)) continue;
      const title = String(textOf(anchor.node) || '').replace(/\s+/g, ' ').trim();
      if (title.length < 2 || title.length > 60) continue;
      if (isNoiseTitle(title)) continue;
      const abs = absOf(anchor.href, pageUrl);
      if (!abs || seen.has(abs)) continue;
      /* 分类 / 排行入口不是书，直接剔除 —— 站点导航里这类链接最常见 */
      if (CATEGORY_PATH_RE.test(hrefShape(abs, pageUrl).path)) continue;
      seen.add(abs);
      items.push({ title, href: anchor.href, abs });
    }
    if (items.length < 2) continue;
    const score = scoreOf(items, pageUrl);
    if (score < MIN_LIST_SCORE) continue;
    out.push({ sel, count: items.length, items, score });
  }
  out.sort((a, b) => b.score - a.score || b.count - a.count);
  return out;
}

/** 从节点里找一个带 href 的 a（可能是节点自身，也可能是子节点） */
function firstAnchor(node) {
  try {
    if (node.tag === 'a' && node.attrs && node.attrs.href) {
      return { href: node.attrs.href, node };
    }
    const found = findTag(node, 'a', 0);
    if (!found || !found.attrs || !found.attrs.href) return null;
    return { href: found.attrs.href, node: found };
  } catch (_) { return null; }
}

/**
 * v1.19.2（#2）：目录候选里的「预览块」整组剔除（按父容器分组）。
 * 详情页顶部「最新章节」预览与完整目录常用同一个容器类名（两个 ul.list），
 * 直接照单全收会让目录顺序错乱。判据：某一组的链接集合是另一组的真子集。
 */
function tocNodeKey(node, base) {
  const a = firstAnchor(node);
  if (a && a.href) {
    const abs = absOf(a.href, base);
    return 'h:' + (abs || a.href);
  }
  const t = String(textOf(node) || '').replace(/\s+/g, ' ').trim();
  return t ? 't:' + t : '';
}

function dropTocPreviewGroups(nodes, base) {
  if (!Array.isArray(nodes) || nodes.length < 2) return nodes;
  const groups = [];
  const idxOf = new Map();
  for (const n of nodes) {
    const p = n && (n.parent || n);
    let gi = idxOf.get(p);
    if (gi == null) { gi = groups.length; idxOf.set(p, gi); groups.push({ nodes: [] }); }
    groups[gi].nodes.push(n);
  }
  if (groups.length < 2) return nodes;
  const sets = groups.map((g) => new Set(g.nodes.map((n) => tocNodeKey(n, base)).filter(Boolean)));
  const drop = new Set();
  for (let i = 0; i < groups.length; i += 1) {
    const si = sets[i];
    if (!si.size) continue;
    for (let j = 0; j < groups.length; j += 1) {
      if (i === j) continue;
      const sj = sets[j];
      if (sj.size <= si.size) continue;
      let all = true;
      for (const k of si) { if (!sj.has(k)) { all = false; break; } }
      if (all) { drop.add(i); break; }
    }
  }
  if (!drop.size) return nodes;
  const out = [];
  groups.forEach((g, i) => { if (!drop.has(i)) for (const n of g.nodes) out.push(n); });
  return out.length ? out : nodes;
}

function findTag(node, name, depth) {
  if (!node || depth > 6) return null;
  if (node.tag === name) return node;
  const kids = node.children || [];
  for (const k of kids) {
    const r = findTag(k, name, depth + 1);
    if (r) return r;
  }
  return null;
}

/**
 * 结果质量打分：核心问题是「这批链接像不像一个个书籍详情页」。
 *
 * 老版本只看「条数 + 标题长度分布」，导航栏（设为首页 / 新手帮助 / 网站首页）
 * 条数多、长度也落在 3~24，于是分数比真列表还高。现在改成：
 *   · 链接是否带数字 ID（/bookinfo/1/1705.html 才是详情页）
 *   · 路径是否成层级（/help/ 只有一层，是说明页）
 *   · 整批链接是否共享同一个 URL 模板（结果列表的强特征）
 *   · 标题是否 4~20 字、是否互不相同
 *   · 短词占比高 / 标题重复 → 扣分
 */
function scoreOf(items, pageUrl) {
  if (!items.length) return 0;
  const n = items.length;
  const lens = items.map((x) => x.title.length);
  const avg = lens.reduce((a, b) => a + b, 0) / n;

  let score = Math.min(24, Math.round(n * 2));
  if (avg >= 3 && avg <= 24) score += 16;

  /* 链接重复 = 导航 / 页脚（同一地址反复出现） */
  const uniq = new Set(items.map((x) => x.abs || x.href)).size;
  score -= Math.round((1 - uniq / n) * 30);

  /* 链接形态 */
  const shapes = items.map((x) => hrefShape(x.href, pageUrl));
  const idRatio = shapes.filter((s) => s.hasId).length / n;
  score += Math.round(idRatio * 20);
  const deepRatio = shapes.filter((s) => s.depth >= 2).length / n;
  score += Math.round(deepRatio * 10);

  /* 分类 / 排行 / 列表入口：路径里带 sort/class/top 这类词，点进去是目录页不是书 */
  const catRatio = shapes.filter((s) => CATEGORY_PATH_RE.test(s.path)).length / n;
  if (catRatio > 0.5) score -= 25;

  /* 栏目名（玄幻 / 修真 / 都市…）：长得像书名，其实是分类按钮 */
  const genreRatio = items.filter((x) => GENRE_WORDS.has(String(x.title).replace(/\s/g, ''))).length / n;
  if (genreRatio > 0.5) score -= 30;

  /* 同一个 URL 模板成批出现 —— 结果列表最可靠的特征 */
  const tpls = new Set(items.map((x) => hrefTemplate(x.href, pageUrl)).filter(Boolean));
  if (tpls.size === 1 && n >= 3) score += 12;
  else if (tpls.size > 1 && tpls.size <= 3) score += 6;

  /* 标题像书名（4~20 字）的比例 */
  const bookRatio = lens.filter((l) => l >= 4 && l <= 20).length / n;
  score += Math.round(bookRatio * 14);

  /* 全是 2~3 字的短词基本是菜单 / 分类入口 */
  const shortRatio = lens.filter((l) => l <= 3).length / n;
  if (shortRatio > 0.5) score -= 26;
  if (bookRatio < 0.25) score -= 12;

  /* 全是同一个标题 = 模板占位（「暂无数据」重复 N 次） */
  if (new Set(items.map((x) => x.title)).size === 1) score -= 20;

  return score;
}

/**
 * 从首页找搜索表单，生成候选搜索模板。
 *
 * v1.17.3：除了「哪个输入框是关键字」，还要把表单里**其它控件的默认值**
 * 一起带上。飘天文学（piaotia.com）的表单就是这样：
 *
 *   <form action="/modules/article/search.php" method="post">
 *     <input type="radio" name="searchtype" value="author">
 *     <input type="radio" name="searchtype" value="articlename" checked>
 *     <input name="searchkey">
 *   </form>
 *
 * 老实现只取 searchkey 一个字段，服务端拿不到 searchtype 就按默认分支走，
 * 于是「能访问、没报错、但结果表永远是空的」——这也是「匹配到 40 条」
 * 那种假象的来源之一（那 40 条其实是导航菜单，见 probeList 的注释）。
 *
 * 现在把 hidden / radio(checked) / checkbox(checked) / select(选中项)
 * 都按浏览器提交的顺序收进 body 或 query。
 */
function searchFromHome(html, base) {
  const out = [];
  try {
    const forms = X.nodesOf(html, 'form').nodes || [];
    for (const f of forms) {
      const action = ((f.attrs && f.attrs.action) || '').trim();
      const method = String((f.attrs && f.attrs.method) || 'get').toLowerCase();
      const inputs = [];
      const selects = [];
      (function walk(n, d) {
        if (!n || d > 6) return;
        if (n.tag === 'input') inputs.push(n);
        if (n.tag === 'select') selects.push(n);
        (n.children || []).forEach((k) => walk(k, d + 1));
      })(f, 0);

      /* 只认「能打字」的输入框作为关键字字段 */
      const textInputs = inputs.filter((i) => {
        const a = i.attrs || {};
        const t = String(a.type || 'text').toLowerCase();
        return a.name && (t === 'text' || t === 'search' || t === '');
      });
      if (!textInputs.length) continue;
      const pick = textInputs.find((i) => /^(keyword|key|wd|q|word|searchkey|searchkey2|kw|k|name|search)$/i.test(i.attrs.name))
        || textInputs[textInputs.length - 1];
      const field = pick.attrs.name;

      /* 其它字段：同名 radio/checkbox 只取「被选中」的那个，
       * 都没有 checked 就取第一个（浏览器默认选第一个）。 */
      const extra = [];
      const used = new Set([field]);
      const groups = new Map();
      for (const i of inputs) {
        const a = i.attrs || {};
        if (!a.name || used.has(a.name)) continue;
        const t = String(a.type || 'text').toLowerCase();
        if (t === 'submit' || t === 'image' || t === 'button' || t === 'reset' || t === 'file') continue;
        if (t === 'radio' || t === 'checkbox') {
          if (!groups.has(a.name)) groups.set(a.name, []);
          groups.get(a.name).push(a);
          continue;
        }
        if (t === 'hidden' || t === 'text') {
          used.add(a.name);
          extra.push([a.name, a.value == null ? '' : a.value]);
        }
      }
      for (const [name, arr] of groups) {
        const on = arr.find((a) => Object.prototype.hasOwnProperty.call(a, 'checked')) || arr[0];
        if (on) extra.push([name, on.value == null ? '' : on.value]);
      }
      for (const s of selects) {
        const a = s.attrs || {};
        if (!a.name || used.has(a.name)) continue;
        const opts = X.nodesOf(s, 'option').nodes || [];
        const sel = opts.find((o) => Object.prototype.hasOwnProperty.call(o.attrs || {}, 'selected')) || opts[0];
        if (!sel) continue;
        extra.push([a.name, (sel.attrs && sel.attrs.value) != null ? sel.attrs.value : String(textOf(sel) || '').trim()]);
      }

      const encVal = (v) => (String(v).includes('{{key}}') ? String(v) : encodeURIComponent(String(v)));
      const qs = [[field, '{{key}}'], ...extra]
        .map(([k, v]) => encodeURIComponent(k) + '=' + encVal(v))
        .join('&');
      const tpl = (action || '') + (action.includes('?') ? '&' : '?') + qs;
      out.push({ tpl, qs, method, field, action });
    }
  } catch (_) {}
  return out;
}

/** 把搜索页里的第一条结果作为「详情页样本」 */
function pickSample(listItems, pageUrl) {
  const it = listItems[0];
  if (!it) return '';
  try { return new URL(it.href, pageUrl).toString(); } catch (_) { return ''; }
}

/**
 * 在详情页上试字段选择器。
 * `pick` 返回字符串；这里只关心「取到了非空的、长度合理的文本」。
 */
function probeField(html, sels, opts) {
  for (const sel of sels) {
    let v = '';
    try { v = X.pick(html, sel); } catch (_) { continue; }
    v = String(v || '').trim();
    if (!v) continue;
    if (opts && opts.min && v.length < opts.min) continue;
    if (opts && opts.max && v.length > opts.max) continue;
    return { sel, value: v };
  }
  return null;
}

/** 目录：要求抽到 ≥3 个带链接的章节项 */
/**
 * 在详情页里找「去目录」的入口链接（v1.16.0 #1/#3）。
 *
 * 大量站点的详情页上只有简介 + 一个「开始阅读 / 查看目录」按钮，真正的
 * 章节列表在另一个地址。教程里这就是 `ruleBookInfo.tocUrl` 的用途。
 * 老版本制作器不做这一步，于是这类站点一律「识别目录失败」，
 * 导出的书源也必须靠人工补 tocUrl 才能读。
 *
 * 返回 { href, text } 或 null。
 */
const TOC_LINK_TEXTS = ['开始阅读', '查看目录', '目录', '章节目录', '全部章节',
  '点击阅读', '在线阅读', '查看全部', '章节列表', '开始看',
  /* v1.19.1（#2）：第一版主这类站点详情页写的是「从头开始阅读」 */
  '从头开始', '从头阅读', '完整目录', '全部目录', '进入目录', '查看全部章节'];

/** 两个 URL 是不是同一页（忽略 hash 与末尾斜杠差异） */
function samePath(a, b) {
  try {
    const x = new URL(a); const y = new URL(b);
    if (x.host !== y.host) return false;
    const norm = (p) => p.replace(/\/+$/, '') || '/';
    return norm(x.pathname) === norm(y.pathname) && (x.search || '') === (y.search || '');
  } catch (_) { return false; }
}

function findTocLink(html, pageUrl) {
  let anchors = [];
  try { anchors = X.nodesOf(html, 'a').nodes || []; } catch (_) { return null; }
  const baseHost = hostOf(pageUrl);
  /*
   * v1.19.1（#2）：自己指向自己的「目录 / 查看目录」按钮不能当目录入口 ——
   * 第一版主详情页（/list/26690.html）顶部就有一个 `href="/list/26690.html"` 的
   * 「目录」链接，老实现按文本命中直接返回它，于是「跟随目录入口」抓回的还是
   * 详情页本身，目录识别当然拿不到完整章节表。
   */
  const notSelf = (abs) => abs && !samePath(abs, pageUrl);
  for (const a of anchors.slice(0, 400)) {
    const attrs = a.attrs || {};
    const href = attrs.href || '';
    const txt = String(textOf(a) || '').trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    /* 同站才算，外链多半是广告 */
    let abs;
    try { abs = new URL(href, pageUrl).toString(); } catch (_) { continue; }
    if (hostOf(abs) !== baseHost) continue;
    if (!notSelf(abs)) continue;
    /* 文本命中优先 */
    if (TOC_LINK_TEXTS.some((k) => txt.includes(k))) return { href: abs, text: txt };
  }
  /*
   * 文本对不上时按 URL 形态兜底：/list/123、/book/123/、/index/123
   * 这类「像目录页」的链接。要求至少两段且末段是数字。
   */
  for (const a of anchors.slice(0, 400)) {
    const attrs = a.attrs || {};
    const href = attrs.href || '';
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    let abs;
    try { abs = new URL(href, pageUrl).toString(); } catch (_) { continue; }
    if (hostOf(abs) !== baseHost) continue;
    if (!notSelf(abs)) continue;
    const path = new URL(abs).pathname;
    if (/(list|chapter|mulu|catalog|index)[\/_-]?\d+/i.test(path)) {
      return { href: abs, text: String(textOf(a) || '').trim() };
    }
  }
  return null;
}

/**
 * 给「目录入口链接」生成一条能在详情页里再次找到它的规则（v1.16.0 #1）。
 *
 * 生成的是 Legado 默认语法（Jsoup 三段式），因为这条规则会写进
 * `ruleBookInfo.tocUrl`，最终要交给 Legado 或本软件的抽取器去跑。
 * 优先级：
 *   1. 链接有 id → `id.xxx@href`
 *   2. 链接有 class → `class.xxx@tag.a@href`
 *   3. 只认文本 → `text.开始阅读@href`（Legado 支持 text. 段）
 * 都拿不到就返回空串，调用方回落到「不写 tocUrl」(等同目录在详情页)。
 */
function tocLinkSelector(html, absHref) {
  let anchors = [];
  try { anchors = X.nodesOf(html, 'a').nodes || []; } catch (_) { return ''; }
  for (const a of anchors.slice(0, 400)) {
    const attrs = a.attrs || {};
    const href = attrs.href || '';
    if (!href) continue;
    let abs;
    try { abs = new URL(href, 'https://x/').toString(); } catch (_) { continue; }
    /* 用 pathname 比对，避免域名/协议差异 */
    let p1, p2;
    try { p1 = new URL(abs).pathname; p2 = new URL(absHref).pathname; } catch (_) { continue; }
    if (p1 !== p2) continue;

    const id = (attrs.id || '').trim();
    if (id) return 'id.' + id + '@href';
    const cls = String(attrs.class || '').trim().split(/\s+/).filter(Boolean)[0];
    if (cls) return 'class.' + cls + '@tag.a@href';
    const txt = String(textOf(a) || '').trim();
    if (txt && txt.length <= 12) return 'text.' + txt + '@href';
  }
  return '';
}

function probeToc(html, pageUrl) {
  /*
   * v1.19.1（#2）：老实现「第一个命中 ≥3 个节点的选择器就返回」。
   * 第一版主这类站点详情页顶部有个「推荐阅读 / 猜你喜欢」小列表（3~9 条），
   * 恰好也匹配 `.chapter-list li` / `ul li`，于是被当成目录采信，
   * 导出的书源只能读到那几条推荐链接。
   *
   * 现在把所有候选都探一遍，按「条目数 → 选择器优先级」排序取最优；
   * 条目里必须真的是章节链接（标题像章节名，或链接像章节页）。
   */
  const cands = [];
  const pageTpl = hrefTemplate(pageUrl, pageUrl);
  for (let si = 0; si < TOC_SELS.length; si += 1) {
    const sel = TOC_SELS[si];
    let nodes = [];
    try { nodes = X.nodesOf(html, sel).nodes || []; } catch (_) { continue; }
    if (nodes.length < 3) continue;
    /*
     * v1.19.2（#2）：详情页/目录页顶部常有一块「最新章节」预览（3 条倒序），
     * 它与完整目录用同一个容器类名（第一版主：两个 ul.list 都是 .chapter-list li），
     * 整组收进来会让目录顺序变成 06,05,04,01,02,03。这里按父容器分组，
     * 把「链接集合是另一组真子集」的组整组剔除。
     */
    nodes = dropTocPreviewGroups(nodes, pageUrl);
    let items = [];
    for (const n of nodes.slice(0, 40)) {
      const a = firstAnchor(n);
      if (!a) continue;
      const title = String(textOf(a.node) || '').trim();
      if (!title) continue;
      if (isNoiseTitle(title)) continue;
      const abs = absOf(a.href, pageUrl);
      /* v1.19.2（#2）：链接形态与「当前页自身」相同（如详情页 /list/5965.html
       * 里的 /list/26693.html）是「推荐阅读 / 猜你喜欢」里的其它书，
       * 不是本书章节 —— 留着它们会让 ul li 这类泛选择器把推荐块也当成目录。 */
      if (abs && pageTpl && hrefTemplate(abs, pageUrl) === pageTpl) continue;
      items.push({ title, href: a.href, abs });
    }
    if (items.length < 3) continue;
    /* 章节链接得分：标题像「第 N 章 / 序章 / 楔子」或链接末段是数字/页码 */
    let chap = 0;
    for (const it of items) {
      const abs = it.abs || absOf(it.href, pageUrl);
      if (/第\s*[0-9一二三四五六七八九十百千万零两]+\s*[章节回卷话]|序章|楔子|引子|尾声|番外/.test(it.title)) chap += 2;
      else if (/\d+/.test(hrefShape(abs, pageUrl).path)) chap += 1;
    }
    cands.push({ sel, idx: si, count: items.length, items: items.length, chap, sample: items.slice(0, 5) });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => (b.chap - a.chap) || (b.count - a.count) || (a.idx - b.idx));
  const best = cands[0];
  /* 章节特征一个都没命中、又只有「ul li」这种泛容器时，宁可不认 */
  if (best.chap === 0 && best.sel === 'ul li') return null;
  return { sel: best.sel, count: best.count, sample: best.sample };
}

/** 正文：要求文本长度 ≥200 字才算抽到了 */
function probeContent(html) {
  let best = null;
  for (const sel of CONTENT_SELS) {
    let v = '';
    try { v = X.pick(html, sel); } catch (_) { continue; }
    v = String(v || '').trim();
    if (v.length < 200) continue;
    if (!best || v.length > best.len) best = { sel, len: v.length, value: v };
  }
  return best;
}

/* ==========================================================================
   v1.17.3：端到端候选验证
   --------------------------------------------------------------------------
   老流程是「先把搜索入口定下来 → 再做详情 → 再做目录 → 再做正文」。
   搜索入口一旦选错（导航菜单 / 分类页 / 空结果表），后面全链失败，
   最后只给用户一句「规则不完整」。分步都对，合起来却废了 —— 因为中间的
   失败没有回头路。

   现在改成：把「结果列表」当候选，一个候选走不完全链就换下一个；
   全部走不通时，用首页书籍列表兜底（搜索坏了但站点还能读的站，
   至少把详情 / 目录 / 正文和发现规则做出来）。
   ========================================================================== */

/** 搜索页里若出现 page 参数，就把它补进模板，导出的书源才能翻页（{{page}}） */
function withPageParam(body, cand) {
  const has = /[?&]page=\d|name\s*=\s*["']?page["']?/i.test(body || '');
  if (!has) return {};
  if (cand.method === 'POST') {
    if (/\{\{page\}\}/.test(cand.body || '')) return {};
    return { body: (cand.body || '') + '&page={{page}}' };
  }
  const u = cand.url || '';
  if (/\{\{page\}\}/.test(u)) return {};
  return { url: u + (u.includes('?') ? '&' : '?') + 'page={{page}}' };
}

/**
 * 首页分类导航 → 阅读3.0 的「发现地址规则」：`分类名::路径`
 *   玄幻::/novel/class/xuanhuan
 * 有它导出的书源在阅读里「发现」页才不是空的。
 */
function exploreFromHome(html, origin) {
  const out = [];
  const seen = new Set();
  let anchors = [];
  try { anchors = X.nodesOf(html, 'a').nodes || []; } catch (_) { return []; }
  const h = hostOf(origin);
  for (const a of anchors.slice(0, 600)) {
    const href = (a.attrs && a.attrs.href) || '';
    if (isNoiseHref(href)) continue;
    const txt = String(textOf(a) || '').replace(/\s+/g, ' ').trim();
    if (txt.length < 2 || txt.length > 8) continue;
    if (isNoiseTitle(txt)) continue;
    const abs = absOf(href, origin);
    if (!abs || hostOf(abs) !== h) continue;
    const sh = hrefShape(abs, origin);
    if (!CATEGORY_PATH_RE.test(sh.path)) continue;
    const key = sh.path + sh.search;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`${txt}::${sh.path}${sh.search}`);
    if (out.length >= 12) break;
  }
  return out;
}

/** 阅读3.0 的 POST 搜索写法：url,{'method':'POST','body':'...'} */
function legadoPostUrl(url, body) {
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `${url},{'method':'POST','body':'${esc(body)}'}`;
}

/**
 * 拿一个候选结果列表走完整条链：详情 → 目录 → 正文。
 * 步骤先收集到数组里，谁最终被选用就推谁 —— 避免「候选 A 失败」的步骤
 * 和「候选 B 成功」的步骤混在一起，用户看得云里雾里。
 */
async function verifyChain(ev) {
  const steps = [];
  const list = ev.list;
  const detail = {};
  let tocSel = '', tocUrlSel = '', tocPageUrl = '', contentSel = '';
  let sampleUrl = '';
  let det = { ok: false, error: '没有可用的结果链接' };
  /* v1.19.2（#2）：正文页是否靠渲染才抽到（计入 rendered，供 make() 补 webView） */
  let contentRendered = false;

  /* 第 1 条打不开就试第 2、3 条 —— 结果里混着已下架的书很常见 */
  for (const it of list.items.slice(0, 3)) {
    const u = it.abs || absOf(it.href, ev.filled);
    if (!u) continue;
    const r = await grabSmart(u);
    if (!r.ok) continue;
    sampleUrl = u;
    det = r;
    break;
  }

  /* 详情页也可能是反爬壳（Cloudflare 1015 / 5 秒盾） */
  if (det.ok) {
    const dsh = P.isShellPage(det.body, { minLen: 200 });
    if (dsh && dsh.shell) {
      steps.push({ name: '识别详情页', ok: false, detail: `详情页被拦截：${dsh.reason}` });
      det = { ok: false, error: '详情页被拦截', shell: true };
    }
  }

  if (det.ok) {
    const nm = probeField(det.body, NAME_SELS, { min: 1, max: 60 });
    const au = probeField(det.body, AUTHOR_SELS, { min: 1, max: 80 });
    const cv = probeField(det.body, COVER_SELS, { min: 8, max: 300 });
    const intro = probeField(det.body, INTRO_SELS, { min: 20, max: 20000 });
    let toc = probeToc(det.body, sampleUrl);
    detail.name = nm ? nm.sel : '';
    detail.author = au ? au.sel : '';
    detail.cover = cv ? cv.sel : '';
    detail.intro = intro ? intro.sel : '';
    tocSel = toc ? toc.sel : '';
    steps.push({ name: '识别详情页', ok: !!(nm || au), detail: nm ? `书名 ${nm.sel} → 「${nm.value.slice(0, 20)}」` : '未取到书名' });

    /*
     * 详情页没有目录时，跟着「开始阅读 / 查看目录」进去再探。
     * 这是阅读3.0 里 `ruleBookInfo.tocUrl` 的由来。
     *
     * v1.17.3：详情页里已经有「最新章节预览」块时，老实现直接采信这 15 条，
     * 导出的书源就只能读到最新的 15 章。现在两处都探一遍，
     * 链接页的章数明显更多（>2 倍）就改用链接页，并把 tocUrl 规则写出来。
     */
    const link = findTocLink(det.body, sampleUrl);
    let linkToc = null;
    if (link) {
      const tp = await grabSmart(link.href);
      if (tp.ok) linkToc = probeToc(tp.body, link.href);
    }
    /*
     * v1.19.1（#2）：阈值从「>2 倍或 +20」放宽为「更多就换」。
     * 旧阈值在「详情页 9 条推荐 / 链接页 12 章」时判为不换，导出的书源只读得到
     * 推荐块；目录页只要确实有完整章节表（≥3 章且比详情页多），就该采信链接页。
     * 详情页只有「最新章节预览」3 条、链接页 30 章的场景依旧命中（30 > 3）。
     */
    const betterToc = linkToc && (!toc || (linkToc.count >= 3 && linkToc.count > (toc.count || 0)));
    if (betterToc) {
      toc = linkToc;
      tocSel = linkToc.sel;
      tocUrlSel = tocLinkSelector(det.body, link.href) || '';
      tocPageUrl = link.href;
      steps.push({ name: '识别目录', ok: true, detail: `跟随「${link.text || '目录入口'}」→ ${linkToc.sel} · ${linkToc.count} 章` });
    } else if (toc) {
      steps.push({ name: '识别目录', ok: true, detail: `${toc.sel} · ${toc.count} 章（详情页内含）` });
    } else if (link && !linkToc) {
      steps.push({ name: '识别目录', ok: false, detail: `跟随「${link.text || '目录入口'}」后仍未找到章节列表` });
    } else {
      steps.push({ name: '识别目录', ok: false, detail: '详情页既没有章节列表，也没找到「目录 / 开始阅读」入口' });
    }
  } else if (!steps.some((s) => s.name === '识别详情页')) {
    steps.push({ name: '识别详情页', ok: false, detail: det.error || '样本链接打不开' });
  }

  if (det.ok && tocSel) {
    const tocBody = tocPageUrl && tocPageUrl !== sampleUrl
      ? ((await grabSmart(tocPageUrl)).body || det.body)
      : det.body;
    let nodes = [];
    try { nodes = X.nodesOf(tocBody, tocSel).nodes || []; } catch (_) {}
    const first = nodes.map(firstAnchor).filter(Boolean)[0];
    if (first) {
      const baseForCh = tocPageUrl || sampleUrl;
      const chUrl = absOf(first.href, baseForCh);
      if (chUrl) {
        let ch = await grabSmart(chUrl);
        /* v1.17.3：先按常见容器名找，找不到再按「文本块」兜底 */
        let c = ch.ok ? (probeContent(ch.body) || probeContentLoose(ch.body)) : null;
        /*
         * v1.19.2（#2）：HTTP 抓回来的页面抽不到正文、但页面本身不像反爬壳时，
         * 再用浏览器渲染试一次 —— 有些站正文是 JS 渲染出来的，纯 HTTP 只有空壳。
         * 渲染成功时把 ch.rendered 置真，让 make() 给规则补 webView 选项。
         */
        if (!c && ch.ok && !ch.rendered && canRender() && !P.isShellPage(ch.body, { minLen: 200 }).shell) {
          const rh = await renderGrab(chUrl, { wait: 1500, timeout: 30000 });
          if (rh && !P.isShellPage(rh, { minLen: 200 }).shell) {
            const c2 = probeContent(rh) || probeContentLoose(rh);
            if (c2) { ch = { ok: true, body: rh, rendered: true }; c = c2; }
          }
        }
        if (c) {
          contentSel = c.sel;
          contentRendered = !!ch.rendered;
          steps.push({ name: '识别正文', ok: true, detail: `${c.sel} · 首章 ${c.len} 字${ch.rendered ? '（渲染）' : ''}` });
        } else {
          /* v1.17.3：被 Cloudflare / WAF 拦下时要说是「被拦截」，不能笼统报
           * 「抽不到 200 字」，否则用户只会去改选择器（改了也没用）。 */
          const sh = ch.ok ? P.isShellPage(ch.body, { minLen: 200 }) : null;
          /* 裸文本（没有容器节点）单独说清楚，否则用户只会一遍遍换容器名 */
          const bare = ch.ok && !(sh && sh.shell) && (ch.body.match(/<br/gi) || []).length >= 5;
          steps.push({
            name: '识别正文', ok: false,
            detail: !ch.ok ? ch.error
              : (sh && sh.shell ? `章节页被拦截：${sh.reason}`
                : (bare ? '正文直接裸露在页面里（没有容器节点），需要手工指定正文规则'
                  : '常见正文容器都抽不到 200 字以上')),
          });
        }
      }
    }
  }
  if (!contentSel) {
    const already = steps.some((s) => s.name === '识别正文');
    if (!already) steps.push({ name: '识别正文', ok: false, detail: tocSel ? '目录里没取到章节链接' : '跳过（目录未识别）' });
  }

  return {
    ev, steps, detail, sampleUrl,
    tocSel, tocUrlSel, tocPageUrl, contentSel,
    complete: !!(tocSel && contentSel),
    /*
     * v1.19.1（#2）：这一轮验证里是否有页面必须靠渲染才拿到内容。
     * v1.19.2（#2）：正文页的渲染痕迹也要计入 —— 以前只看详情页，
     * 正文页需要渲染时不会补 webView，导出的书源一读正文就空。
     */
    rendered: !!(det && det.rendered) || !!contentRendered,
  };
}

/**
 * 正文兜底：没有 id / class 可用的老式页面（v1.17.3）。
 *
 * 飘天文学这类 2010 年代的站，章节正文直接写在表格单元格里、用 <br> 分段，
 * 既没有 `#content` 也没有 `.content`，任何「常见容器名」都匹配不到。
 * 这里按「文本块」找：取包含 ≥5 个 <br>、纯文本 ≥200 字的**最小**容器，
 * 再拼一个 CSS 选择器（优先 id → class → 结构路径），最后用选择器回抽一次
 * 验证 —— 抽不到就作废，绝不产出没验证过的规则。
 */
function elementText(n) {
  let s = '';
  (function walk(x) {
    if (!x) return;
    if (x.tag === '#text') { s += x.text; return; }
    if (x.tag === 'script' || x.tag === 'style') return;
    if (x.tag === 'br') { s += '\n'; return; }
    const block = /^(p|div|td|tr|li|h[1-6]|section|article|table|ul|dd)$/.test(x.tag);
    if (block && s && !s.endsWith('\n')) s += '\n';
    (x.children || []).forEach(walk);
    if (block && s && !s.endsWith('\n')) s += '\n';
  })(n);
  return s;
}

function cssPathOf(node) {
  try {
    if (node.attrs && node.attrs.id) return '#' + node.attrs.id;
    const cls = String((node.attrs && node.attrs.class) || '').trim().split(/\s+/).filter(Boolean)[0];
    if (cls) return '.' + cls;
    const parts = [];
    let n = node;
    let guard = 0;
    while (n && n.tag !== '#root' && n.parent && guard++ < 6) {
      if (n.attrs && n.attrs.id) { parts.unshift('#' + n.attrs.id); break; }
      const sibs = (n.parent.children || []).filter((c) => c.tag !== '#text');
      const idx = sibs.indexOf(n) + 1;
      if (idx <= 0) break;
      parts.unshift(n.tag + ':nth-child(' + idx + ')');
      n = n.parent;
    }
    return parts.join(' > ');
  } catch (_) { return ''; }
}

function probeContentLoose(html) {
  let root;
  try { root = parseHtml(html); } catch (_) { return null; }
  let best = null;
  (function walk(n) {
    if (!n) return;
    for (const c of (n.children || [])) {
      if (c.tag === '#text') continue;
      if (['div', 'td', 'article', 'section', 'p', 'pre'].includes(c.tag)) {
        const len = elementText(c).replace(/\s+/g, '').length;
        if (len >= 200 && len <= 60000 && (!best || len < best.len)) {
          let brs = 0;
          try { brs = (htmlOf(c).match(/<br/gi) || []).length; } catch (_) { brs = 0; }
          if (brs >= 5) {
            const sel = cssPathOf(c);
            if (sel) best = { sel, len };
          }
        }
      }
      walk(c);
    }
  })(root);
  if (!best) return null;
  /* 拼出来的选择器必须真的能抽到东西，否则作废 */
  let v = '';
  try { v = X.pick(html, best.sel); } catch (_) { v = ''; }
  if (String(v || '').trim().length < 200) return null;
  return { sel: best.sel, len: String(v).trim().length, value: String(v) };
}

/**
 * 主流程。
 * @param {string} siteUrl 站点首页或任意页地址
 * @param {object} opts    { keyword, onStep }
 * @returns {object} { ok, source, steps, error }
 */
async function make(siteUrl, opts) {
  opts = opts || {};
  const steps = [];
  const push = (name, ok, detail) => {
    steps.push({ name, ok, detail: detail || '' });
    if (typeof opts.onStep === 'function') {
      try { opts.onStep({ name, ok, detail }); } catch (_) {}
    }
  };
  const pushAll = (arr) => { (arr || []).forEach((s) => push(s.name, s.ok, s.detail)); };

  const origin = originOf(siteUrl);
  if (!origin) {
    return { ok: false, steps, error: '网址格式不对，需要形如 https://example.com 的完整地址' };
  }
  const host = hostOf(origin);

  /* ---------- 1. 站点可访问 ---------- */
  /* v1.19.1：首页可能是 `_guard/auto.js` 守卫页 / WAF 验证页，纯 HTTP 只能拿到
     空壳；先 HTTP，壳就升级浏览器渲染（主进程注入了 renderPage 才有）。 */
  const home = await grabSmart(origin);
  if (!home.ok) {
    push('打开站点', false, home.error);
    return { ok: false, steps, error: '站点无法访问：' + home.error };
  }
  const homeHtml = home.body;
  if (homeHtml.length < 200) {
    push('打开站点', false, `只收到 ${homeHtml.length} 字节`);
    return { ok: false, steps, error: '站点返回内容过短，可能被拦截或需要登录' };
  }
  /*
   * v1.17.3：反爬壳要在第一步就识别出来。
   * 老实现只看长度，Cloudflare 的 5 秒盾页面有 5KB+，「打开站点」照样打勾，
   * 然后搜索入口判失败，用户以为「这站没搜索」——其实是被拦了。
   */
  const shell = P.isShellPage(homeHtml, { minLen: 300 });
  if (shell && shell.shell) {
    push('打开站点', false, `拿到的是验证页（${shell.reason}）`);
    return {
      ok: false, steps,
      error: `站点返回的是反爬验证页（${shell.reason}），后台探测拿不到真实内容。` +
        '这类站点需要浏览器渲染，建议在书源规则末尾追加 ##{"webView":true} 后手工导入。',
    };
  }
  push('打开站点', true, `${(homeHtml.length / 1024).toFixed(0)} KB · ${home.ms} ms`);

  /* ---------- 2. 搜索入口：收集候选 ---------- */
  const homeLists = probeList(homeHtml, origin + '/');
  const kw = String(opts.keyword || '').trim()
    || (homeLists[0] && homeLists[0].items[0] && homeLists[0].items[0].title)
    || guessKeyword(homeHtml) || '小说';

  const cands = [];
  const formCands = searchFromHome(homeHtml, origin);
  for (const f of formCands) {
    if (f.method === 'post') {
      cands.push({ url: f.action || origin, body: f.qs, method: 'POST', from: 'form' });
    } else {
      cands.push({ url: f.tpl, method: 'GET', from: 'form' });
    }
  }
  for (const tpl of SEARCH_TPLS) cands.push({ url: tpl, method: 'GET', from: 'guess' });

  const evaluated = [];
  const tried = Math.min(14, cands.length);
  let fetched = 0, emptyish = 0, firstErr = '';
  for (const c of cands.slice(0, tried)) {
    const target = /^https?:/.test(c.url) ? c.url : origin + (c.url.startsWith('/') ? '' : '/') + c.url;
    const filled = target.replace(/\{\{key\}\}/g, encodeURIComponent(kw));
    const grabFn = home.rendered ? grabSmart : grab;
    const r = c.method === 'POST'
      ? await grabFn(target, { method: 'POST', body: (c.body || '').replace(/\{\{key\}\}/g, encodeURIComponent(kw)) })
      : await grabFn(filled);
    if (!r.ok) { if (!firstErr) firstErr = r.error || ''; continue; }
    fetched += 1;
    /*
     * v1.17.3：很多站点「未知搜索路径」会直接回落到首页。
     * 首页上那 40 多本书于是被当成「搜索结果」，列表看起来很真，
     * 但 searchUrl 是错的。返回内容和首页一模一样就判定无效。
     */
    if (sameDoc(r.body, homeHtml)) { emptyish += 1; continue; }
    const lists = probeList(r.body, filled);
    if (!lists.length) { emptyish += 1; continue; }
    const top = lists[0];
    evaluated.push({
      cand: Object.assign({}, c, withPageParam(r.body, c)),
      body: r.body, filled, list: top,
      score: top.score + (c.from === 'form' ? 10 : 0),
    });
    /* 表单候选分数够高就直接采用，别把 14 个模板全跑一遍浪费用户时间 */
    if (c.from === 'form' && top.score >= 60) break;
  }
  evaluated.sort((a, b) => b.score - a.score);

  /* ---------- 3. 端到端验证：一个候选走不通就换下一个 ---------- */
  const attempts = [];
  for (const ev of evaluated.slice(0, 4)) {
    const a = await verifyChain(ev);
    attempts.push(a);
    if (a.complete) break;
  }

  /*
   * 搜索接口返回 0 条，但首页有书籍列表 —— 用首页兜底。
   * 飘天文学（piaotia.com）就是这种站：站很好用，站内搜索却是死的。
   * 兜底能给出详情 / 目录 / 正文和发现规则，搜索部分留待用户验证。
   */
  let fallback = false;
  if (!evaluated.length && homeLists.length) {
    fallback = true;
    const fc = formCands[0];
    attempts.push(await verifyChain({
      cand: fc
        ? (fc.method === 'post'
          ? { url: fc.action || origin, body: fc.qs, method: 'POST', from: 'form' }
          : { url: fc.tpl, method: 'GET', from: 'form' })
        : { url: origin, method: 'GET', from: 'home' },
      body: homeHtml,
      filled: origin + '/',
      list: homeLists[0],
      score: homeLists[0].score,
    }));
  }

  if (!attempts.length) {
    const detail = fetched
      ? (emptyish
        ? `试过 ${tried} 个搜索入口，页面能打开但解析不出书籍条目（${emptyish} 个页面只有导航 / 表头）`
        : `试过 ${tried} 个搜索入口，都没有可用的结果列表`)
      : `试过 ${tried} 个搜索入口，全部请求失败${firstErr ? '：' + firstErr : ''}`;
    push('定位搜索入口', false, detail);
    return {
      ok: false, steps,
      error: emptyish
        ? '站点搜索页能打开，但返回的页面里没有任何书籍条目 —— 该站的搜索可能已失效、需要登录，' +
          '或必须走浏览器渲染。可以换个关键词再试，或先「从网址导入」现成书源。'
        : '没找到可用的搜索入口。该站点可能需要登录、搜索走 AJAX，或结构与常见书站差别较大 —— ' +
          '可以先用「从网址导入」拿一份现成书源，或手工补规则后导入。',
    };
  }

  const win = attempts.find((a) => a.complete) || attempts.find((a) => a.tocSel) || attempts[0];
  const ev = win.ev;
  const list = ev.list;

  push('定位搜索入口', true,
    `${fallback ? '搜索不可用，改用首页书籍列表' : (ev.cand.from === 'form' ? '来自站点搜索表单' : '来自常见路径')}` +
    ` · 匹配到 ${list.count} 条` + (attempts.length > 1 ? ` · 已试 ${attempts.length} 个候选` : ''));
  push('识别结果列表', true, `规则 ${list.sel} · 首条「${list.items[0].title}」`);
  pushAll(win.steps);

  /* ---------- 5. 组装书源 ---------- */
  const name = siteName(homeHtml) || host;
  const listSel = list.sel;
  const tocSel = win.tocSel || '';
  const contentSel = win.contentSel || '';
  const tocUrlSel = win.tocUrlSel || '';
  const detail = win.detail || {};

  /* 搜索地址：GET 直接写模板；POST 按阅读3.0 的写法带上 ,{'method':...}。
   * 统一补成绝对地址（{{key}} 不会被 URL 编码），导出的 json 拿到别处也能用。 */
  const sc = ev.cand || {};
  const scRaw = sc.url || origin;
  const scUrl = /^https?:/i.test(scRaw) ? scRaw : (absOf(scRaw, origin) || scRaw);
  const searchUrl = sc.method === 'POST'
    ? legadoPostUrl(scUrl, sc.body || '')
    : scUrl;

  const explore = exploreFromHome(homeHtml, origin);

  /*
   * v1.19.1（#2）：探测阶段只要有一页是靠浏览器渲染才拿到内容的
   * （首页 39 字节守卫页 / WAF 验证页 / 目录懒加载），说明纯 HTTP 通道
   * 对这本书源不够用 —— 在抓页的三条规则末尾追加 `##{"webView":true}`，
   * 让运行时也走隐藏窗口渲染，否则导入后「制作时能读、一搜就空」。
   */
  const needRender = !!(home.rendered || win.rendered);
  const WV = '##{"webView":true}';
  const withRender = (rule) => {
    const t = String(rule || '');
    if (!needRender || !t) return t;
    if (t.includes('"webView"')) return t;
    return t + WV;
  };

  const source = {
    bookSourceName: name,
    bookSourceUrl: origin,
    bookSourceGroup: '自动生成',
    bookSourceComment: `由竹卷 · Volumen 一键制作生成，探测时间 ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    bookSourceType: 0,
    enabled: true,
    enabledExplore: explore.length > 0,
    exploreUrl: explore.join('\n'),
    checkKeyWord: kw,
    searchUrl: withRender(searchUrl),
    ruleSearch: {
      bookList: listSel,
      name: 'a@text',
      author: '.author@text||.booktag@text||p@text',
      cover: 'img@src',
      intro: '.intro@text||.desc@text||p@text',
      bookUrl: 'a@href',
      kind: '.cat@text||.sort@text',
      lastChapter: '.update@text||.latest@text',
    },
    ruleBookInfo: {
      name: detail.name || '',
      author: detail.author || '',
      coverUrl: detail.cover || '',
      intro: detail.intro || '',
      /* v1.16.0（#1/#3）：目录在独立页面时，这里指明怎么找到它 */
      tocUrl: tocUrlSel || '',
    },
    ruleToc: {
      chapterList: withRender(tocSel || ''),
      chapterName: '@text',
      chapterUrl: '@href',
    },
    ruleContent: {
      content: withRender(contentSel || ''),
    },
  };

  const usable = !!(listSel && tocSel && contentSel) && !fallback;
  push('生成书源', usable,
    usable
      ? `${name} · 搜索 + ${tocSel ? '目录' : ''}${contentSel ? ' + 正文' : ''}`
      : (fallback ? '搜索未验证（站点搜索无结果），已用首页列表探出详情/目录/正文' : '规则不完整，导入后可能搜得到但读不了'));

  let note = '';
  if (fallback) {
    note = '站点搜索接口没有返回任何书籍条目，书源的搜索部分未能验证；' +
      '下面已用首页书籍列表探出详情 / 目录 / 正文规则，导入后建议先手动搜一次确认。';
  } else if (!usable) {
    note = '规则不完整：能搜到结果，但详情/目录/正文至少有一环没探到，建议导入后手工补。';
  }
  if (needRender) {
    note += (note ? ' ' : '') + '该站点纯 HTTP 抓不到内容（首页是反爬守卫页 / 验证页），' +
      '已在搜索、目录、正文规则末尾追加 ##{"webView":true}，运行时改用浏览器渲染。';
  }

  return {
    ok: true,
    source,
    legacy: toLegado(source),
    steps,
    score: (ev.score || 0) + (tocSel ? 20 : 0) + (contentSel ? 30 : 0),
    complete: usable,
    keyword: kw,
    note,
  };
}

/** 从首页 title 猜站点名 */
function siteName(html) {
  try {
    const t = String(X.pick(html, 'title') || '').trim();
    if (!t) return '';
    /* 「三体小说_三体全文阅读_xxx小说网」→ 取最后一个下划线段，通常是站名 */
    const seg = t.split(/[_\-|–—]/).map((s) => s.trim()).filter(Boolean);
    const last = seg[seg.length - 1] || t;
    return last.replace(/官方网站|首页|小说网$/, '') ? last.slice(0, 20) : '';
  } catch (_) { return ''; }
}

/** 从首页猜一个搜索词（用首页里出现最多的书名链接文本，失败就退回固定词） */
function guessKeyword(html) {
  try {
    const nodes = X.nodesOf(html, 'a').nodes || [];
    const cnt = new Map();
    for (const n of nodes.slice(0, 300)) {
      const s = String(textOf(n) || '').trim();
      if (s.length >= 3 && s.length <= 12) cnt.set(s, (cnt.get(s) || 0) + 1);
    }
    const arr = Array.from(cnt.entries()).sort((a, b) => b[1] - a[1]);
    return arr.length ? arr[0][0] : '';
  } catch (_) { return ''; }
}

/* ==========================================================================
   v1.16.0（#1）：CSS → Legado 默认规则（Jsoup 三段式）转换
   --------------------------------------------------------------------------
   教程里 Legado 的默认语法是「类型.名称.位置 @ 分段」：
     class.novelslistss@tag.li      class="novelslistss" 下所有 li
     id.list@tag.dd                 id="list" 下所有 dd
     tag.a.0@text                   第一个 a 的文本
     id.info@tag.p.2@text##更新时间：  取第 3 个 p 并删掉「更新时间：」前缀
   而本软件内部的抽取器吃的是标准 CSS。两边不能混用：
   `.book-item` 丢给 Legado 会被当成 `class.book-item` 之外的未知语法，
   直接不命中 —— 上一版导出的 .json 拿到 Legado 里“能导入但搜不到”，
   根因就在这里。

   这里做的是保守转换：只转能一一对应的形态，遇到转不了的就用
   `@css:` 前缀显式声明（Legado 支持 `@css:`，本软件也认）。
   ========================================================================== */

/** 纯 CSS 选择器里的简单段 → Jsoup 段；转不了返回 '' */
function segToJsoup(seg) {
  const s = String(seg || '').trim();
  if (!s) return '';
  /*
   * 顺序很重要：`h2.entry-title` 同时满足「tag.class」和「纯标签」两个模式。
   * 先排除「tag.class」这种带标签限定的复合类：Jsoup 的 class 段不带标签约束，
   * 转成 class.entry-title 会把所有同类元素放宽（含别的标签），
   * 而 Legado 也没有「同标签 + class」的写法，所以一律退回 @css:，
   * 宁可显式声明也不要悄悄改变语义。
   */
  let m = /^([a-zA-Z][\w-]*)\.([\w-]+)$/.exec(s);
  if (m) return '';                                          // tag.class → 不转
  m = /^([a-zA-Z][\w-]*)?#([\w-]+)$/.exec(s);                // tag#id / #id
  if (m) return 'id.' + m[2];
  m = /^\.([\w-]+)$/.exec(s);                                // .class
  if (m) return 'class.' + m[1];
  /*
   * 纯标签。注意用 `*` 而不是 `+`：HTML 里存在单字母标签（a / p / b / i），
   * `[\w-]+` 要求 ≥2 字符，会把 `a`（最常见的链接标签）判成转换失败，
   * 于是 chapterUrl 只能退回 `@css:a@href`——能用，但导出后处处是 @css 前缀。
   */
  m = /^([a-zA-Z][\w-]*)$/.exec(s);
  if (m) return 'tag.' + m[1];
  return '';
}

/**
 * 标准 CSS 选择器 → Legado 默认规则。
 * 只处理「后代选择器」这一种最常见形态；`> + ~`、属性选择器、伪类
 * 一律放弃转换，退回 `@css:` 显式前缀（两边都支持，不会错）。
 */
function cssToLegado(sel, field) {
  const s = String(sel || '').trim();
  if (!s) return '';
  const f = String(field || '').trim();
  /*
   * 已经是 Legado 原生写法，原样放行，不要再包一层 @css:。
   * `text.查看目录` / `class.xxx` / `id.xxx` / `tag.xxx` / `children` 都是
   * Jsoup 默认语法的段名，把它们当成 CSS 选择器会转出
   * `@css:text.查看目录@href` 这种谁也读不懂的东西。
   */
  if (/^(text|class|id|tag|children)[.!]/.test(s) || s === 'children') {
    return f ? s + '@' + f : s;
  }
  /* 已经带前缀的别再包一层 */
  if (/^@?(css|xpath|json):/i.test(s) || s.startsWith('$')) return s;
  /* 含组合符 / 属性 / 伪类 → 不猜，显式声明 CSS */
  if (/[>+~\[\]:*()]/.test(s) || /\s{2,}/.test(s)) {
    return '@css:' + s + (f ? '@' + f : '');
  }
  const parts = s.split(/\s+/).filter(Boolean);
  const segs = [];
  for (const p of parts) {
    /* 段尾的 .N 索引单独拿出来，Jsoup 写成 .N */
    const im = /^(.*?)\.(-?\d+)$/.exec(p);
    const core = im ? im[1] : p;
    const idx = im ? im[2] : '';
    const conv = segToJsoup(core);
    if (!conv) return '@css:' + s + (f ? '@' + f : '');
    segs.push(idx ? conv + '.' + idx : conv);
  }
  if (!segs.length) return f ? '@' + f : '';
  return segs.join('@') + (f ? '@' + f : '');
}

/**
 * 把内部 source 的四个规则段整体翻成 Legado 能跑的写法。
 * 每个字段单独判：能转就转，不能转就 `@css:` 保底，绝不产出空规则。
 */
function legadoize(src) {
  const s = src || {};
  /*
   * v1.19.1（#2）：内部规则末尾可能带 `##{"webView":true}` 选项段
   * （站点必须浏览器渲染才抓得到内容）。选项段必须落在**整条规则的最后**，
   * 而 cssToLegado 会在后面拼 `@html` / `@href` —— 所以先摘下来，
   * 等转换完再补回去，否则会导出 `@css:#content##{...}@html` 这种断规则。
   */
  const WV_RE = /##\s*\{[^{}]*"webView"\s*:\s*true[^{}]*\}\s*$/i;
  const stripWv = (v) => String(v == null ? '' : v).replace(WV_RE, '');
  const wvOf = (v) => (WV_RE.test(String(v == null ? '' : v)) ? '##{"webView":true}' : '');
  const withWv = (out, raw) => (out ? out + wvOf(raw) : '');
  const rs0 = s.ruleSearch || {};
  const rs = {};
  for (const k of Object.keys(rs0)) rs[k] = stripWv(rs0[k]);
  const bi0 = s.ruleBookInfo || {};
  const bi = {};
  for (const k of Object.keys(bi0)) bi[k] = stripWv(bi0[k]);
  const tc0 = s.ruleToc || {};
  const tc = {};
  for (const k of Object.keys(tc0)) tc[k] = stripWv(tc0[k]);
  const ct0 = s.ruleContent || {};
  const ct = {};
  for (const k of Object.keys(ct0)) ct[k] = stripWv(ct0[k]);
  /* 保留原始串，用于判断要不要补回 webView 选项 */
  const rawWv = {
    bookList: wvOf(rs0.bookList), chapterList: wvOf(tc0.chapterList),
    content: wvOf(ct0.content), searchUrl: wvOf(s.searchUrl),
  };

  /*
   * 列表规则（bookList / chapterList）不带字段，直接转选择器本身。
   * 展开后的「字段规则」是相对**单条结果节点**求值的，所以第一段
   * 可以省略 —— Legado 里写 `tag.a.0@text` 就是在当前节点内找 a。
   */
  const listOnly = (sel) => {
    const v = String(sel || '').trim();
    if (!v) return '';
    return cssToLegado(v, '');
  };
  /**
   * 字段规则。
   *
   * 内部规则里的字段写法有两种：`#info h1`（字段由键名隐含，如 coverUrl→src）
   * 和 `a@href`（字段写在规则里）。转换前必须先把规则自带的 `@字段` 摘掉，
   * 否则会拼成 `@css:a@href@href` 这种重复尾巴。
   */
  const field = (sel, f) => {
    const v = String(sel || '').trim();
    if (!v) return '';
    /* 已经是纯自取写法（@text / @href），原样保留 */
    if (/^@[A-Za-z][\w-]*$/.test(v)) return v;
    /* 摘掉末尾的 @字段（含 @字段.N 索引形态） */
    const m = /^([\s\S]*?)@([A-Za-z][\w-]*)(\.-?\d+)?$/.exec(v);
    let core = v;
    let fieldName = f;
    let idxSuffix = '';
    if (m && m[1].trim()) {
      core = m[1].trim();
      fieldName = m[2];               /* 规则里写的字段优先于键名默认值 */
      idxSuffix = m[3] || '';
    }
    const out = cssToLegado(core, '');
    if (!out) return '';
    return out + '@' + fieldName + idxSuffix;
  };

  return {
    bookSourceName: s.bookSourceName || '',
    bookSourceUrl: s.bookSourceUrl || '',
    bookSourceGroup: s.bookSourceGroup || '',
    bookSourceComment: s.bookSourceComment || '',
    bookSourceType: 0,
    enabled: s.enabled !== false,
    /* v1.17.3：发现地址规则（`分类::路径`）跟着一起导出，阅读里「发现」页才有内容 */
    enabledExplore: !!s.exploreUrl,
    exploreUrl: s.exploreUrl || '',
    /* searchUrl 本身没被剥离，选项段已经在串尾了，不能再补一次 */
    searchUrl: s.searchUrl || '',
    checkKeyWord: s.checkKeyWord || '',
    ruleSearch: {
      bookList: listOnly(rs.bookList) + rawWv.bookList,
      name: field(rs.name, 'text'),
      author: field(rs.author, 'text'),
      coverUrl: field(rs.coverUrl || rs.cover, 'src'),
      intro: field(rs.intro, 'text'),
      bookUrl: field(rs.bookUrl, 'href'),
      kind: field(rs.kind, 'text'),
      lastChapter: field(rs.lastChapter, 'text'),
    },
    ruleBookInfo: {
      init: bi.init ? listOnly(bi.init) : '',
      name: field(bi.name, 'text'),
      author: field(bi.author, 'text'),
      coverUrl: field(bi.coverUrl || bi.cover, 'src'),
      intro: field(bi.intro, 'text'),
      /* v1.16.0（#3）：目录页与详情页分离时必须有它，否则一定读到空目录 */
      tocUrl: field(bi.tocUrl, 'href'),
      lastChapter: field(bi.lastChapter, 'text'),
    },
    ruleToc: {
      chapterList: listOnly(tc.chapterList || tc.list) + rawWv.chapterList,
      chapterName: field(tc.chapterName || tc.name, 'text') || '@text',
      chapterUrl: field(tc.chapterUrl || tc.link, 'href') || '@href',
      nextTocUrl: field(tc.nextTocUrl, 'href'),
    },
    ruleContent: {
      content: (field(ct.content, 'html') || '@css:#content@html') + rawWv.content,
      nextContentUrl: field(ct.nextContentUrl, 'href'),
    },
  };
}

/**
 * 转成 Legado 原生字段名。
 * 本软件内部用的是 search / detail / toc / chapter 四段结构（更好读），
 * 但导出给别人用时必须说 Legado 的话，否则「导出 .json」这个需求就白做了。
 */
function toLegado(src) {
  /*
   * v1.16.0（#1）：改为走 legadoize —— 每条规则都翻成 Legado 默认语法
   * （class.xxx@tag.li / id.xxx@tag.dd@text），转不了的用 @css: 显式保底。
   * 不再把本软件的纯 CSS 选择器直接塞进 Legado 字段。
   */
  return legadoize(src);
}

module.exports = {
  make, toLegado, legadoize, cssToLegado,
  setEngine, probeList, probeToc, probeContent, SEARCH_TPLS,
  /* v1.17.3 新增，供验证脚本直接测 */
  isNoiseTitle, isNoiseHref, scoreOf, searchFromHome, exploreFromHome,
  legadoPostUrl, verifyChain, withPageParam, probeContentLoose,
};
