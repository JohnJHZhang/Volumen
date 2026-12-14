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

const { textOf } = require('./html');
const X = require('./extract');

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
];

/* 正文页 */
const CONTENT_SELS = [
  '#content', '.content', '#chaptercontent', '.chapter-content',
  '#booktxt', '.read-content', 'article', '.text', '#nr1', '#htmlContent',
];

/**
 * 探测一件站点需要网络。这里不直接 require 主进程，而是从
 * source-engine 借 fetchText —— 它已经处理了 net.fetch、编码、UA、超时。
 */
let engine = null;
function setEngine(e) { engine = e; }

function hostOf(u) {
  try { return new URL(String(u || '')).host.toLowerCase(); } catch (_) { return ''; }
}
function originOf(u) {
  try {
    const x = new URL(String(u || ''));
    return x.origin;
  } catch (_) { return ''; }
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
 * 判断一段 HTML 像不像「搜索结果页」，并抽出候选条目。
 * 判据：候选节点里有 ≥2 个节点能取到「2~40 字的文本 + 一个 href」。
 * 不依赖具体站点结构，因此对各站通用。
 */
function probeList(html, pageUrl) {
  const out = [];
  for (const sel of LIST_SELS) {
    let nodes = [];
    try { nodes = X.nodesOf(html, sel).nodes || []; } catch (_) { continue; }
    if (nodes.length < 2) continue;
    const items = [];
    for (const n of nodes.slice(0, 40)) {
      const anchor = firstAnchor(n);
      if (!anchor) continue;
      const title = String(textOf(anchor.node) || '').trim();
      if (title.length < 2 || title.length > 60) continue;
      items.push({ title, href: anchor.href });
    }
    if (items.length >= 2) out.push({ sel, count: items.length, items, score: scoreOf(items) });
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
 * 结果质量打分：书名的「像不像书名」+ 是否有章节/作者等伴随信息。
 * 只看数量会把「导航栏链接」当成结果（每页都有十几个导航链接），
 * 所以加了长度分布与重复度惩罚。
 */
function scoreOf(items) {
  if (!items.length) return 0;
  let score = Math.min(30, items.length * 3);
  const lens = items.map((x) => x.title.length);
  const avg = lens.reduce((a, b) => a + b, 0) / lens.length;
  /* 书名典型长度 4~20 字 */
  if (avg >= 3 && avg <= 24) score += 20;
  /* 标题重复度高 = 多半是导航 / 页脚 */
  const uniq = new Set(items.map((x) => x.title)).size;
  const dup = 1 - uniq / items.length;
  score -= Math.round(dup * 25);
  /* 全是 2~3 字的短词基本是菜单 */
  const shortRatio = lens.filter((n) => n <= 3).length / lens.length;
  if (shortRatio > 0.6) score -= 15;
  return score;
}

/**
 * 从首页找搜索表单，生成候选搜索模板。
 * 很多站点的搜索是 `search.php?keyword=` 这种，纯靠猜路径经常猜不中，
 * 但首页上就摆着一个 <form action="/search.php" ...><input name="keyword">。
 */
function searchFromHome(html, base) {
  const out = [];
  try {
    const forms = X.nodesOf(html, 'form').nodes || [];
    for (const f of forms) {
      const action = (f.attrs && f.attrs.action) || '';
      const method = String((f.attrs && f.attrs.method) || 'get').toLowerCase();
      const inputs = [];
      (function walk(n, d) {
        if (!n || d > 5) return;
        if (n.tag === 'input') inputs.push(n);
        (n.children || []).forEach((k) => walk(k, d + 1));
      })(f, 0);
      const named = inputs.filter((i) => i.attrs && i.attrs.name && i.attrs.type !== 'submit');
      if (!named.length) continue;
      /* 优先选名字里带 key/word/q/name 的输入框 */
      const pick = named.find((i) => /^(keyword|key|wd|q|word|searchkey|k|name)$/i.test(i.attrs.name))
        || named[named.length - 1];
      const field = pick.attrs.name;
      const tpl = (action || '') + (action.includes('?') ? '&' : '?') + field + '={{key}}';
      out.push({ tpl, method, field, action });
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
function probeToc(html, pageUrl) {
  for (const sel of TOC_SELS) {
    let nodes = [];
    try { nodes = X.nodesOf(html, sel).nodes || []; } catch (_) { continue; }
    if (nodes.length < 3) continue;
    const items = [];
    for (const n of nodes.slice(0, 20)) {
      const a = firstAnchor(n);
      if (!a) continue;
      const title = String(textOf(a.node) || '').trim();
      if (!title) continue;
      items.push({ title, href: a.href });
    }
    if (items.length >= 3) return { sel, count: items.length, sample: items.slice(0, 5) };
  }
  return null;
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

  const origin = originOf(siteUrl);
  if (!origin) {
    return { ok: false, steps, error: '网址格式不对，需要形如 https://example.com 的完整地址' };
  }
  const host = hostOf(origin);

  /* ---------- 1. 站点可访问 ---------- */
  const home = await grab(origin);
  if (!home.ok) {
    push('打开站点', false, home.error);
    return { ok: false, steps, error: '站点无法访问：' + home.error };
  }
  const homeHtml = home.body;
  if (homeHtml.length < 200) {
    push('打开站点', false, `只收到 ${homeHtml.length} 字节`);
    return { ok: false, steps, error: '站点返回内容过短，可能被拦截或需要登录' };
  }
  push('打开站点', true, `${(homeHtml.length / 1024).toFixed(0)} KB · ${home.ms} ms`);

  /* ---------- 2. 搜索入口 ---------- */
  const kw = String(opts.keyword || '').trim() || guessKeyword(homeHtml) || '小说';
  const cands = [];
  /* 2a. 首页表单 */
  for (const f of searchFromHome(homeHtml, origin)) {
    if (f.method === 'post') {
      cands.push({ url: f.action || origin, body: `${f.field}={{key}}`, method: 'POST', from: 'form' });
    } else {
      cands.push({ url: f.tpl, method: 'GET', from: 'form' });
    }
  }
  /* 2b. 常见路径 */
  for (const tpl of SEARCH_TPLS) cands.push({ url: tpl, method: 'GET', from: 'guess' });

  let best = null;
  for (const c of cands.slice(0, 14)) {
    const target = /^https?:/.test(c.url) ? c.url : origin + (c.url.startsWith('/') ? '' : '/') + c.url;
    const tplFilled = target.replace(/\{\{key\}\}/g, encodeURIComponent(kw));
    const r = c.method === 'POST'
      ? await grab(target, { method: 'POST', body: (c.body || '').replace(/\{\{key\}\}/g, encodeURIComponent(kw)) })
      : await grab(tplFilled);
    if (!r.ok) continue;
    const lists = probeList(r.body, tplFilled);
    if (!lists.length) continue;
    const top = lists[0];
    const rec = { cand: c, tplFilled, lists, score: top.score + (c.from === 'form' ? 10 : 0) };
    if (!best || rec.score > best.score) best = rec;
    /* 分数够高就收工，别把 14 个模板全跑一遍浪费用户时间 */
    if (best.score >= 45) break;
  }
  if (!best) {
    push('定位搜索入口', false, `试过 ${Math.min(14, cands.length)} 个常见搜索路径，都没有解析出结果列表`);
    return {
      ok: false, steps,
      error: '没找到可用的搜索入口。该站点可能需要登录、搜索走 AJAX，或结构与常见书站差别较大 —— ' +
        '可以先用「从网址导入」拿一份现成书源，或手工补规则后导入。',
    };
  }
  push('定位搜索入口', true,
    `${best.cand.from === 'form' ? '来自站点搜索表单' : '来自常见路径'} · 匹配到 ${best.lists[0].count} 条`);
  push('识别结果列表', true, `规则 ${best.lists[0].sel} · 首条「${best.lists[0].items[0].title}」`);

  /* ---------- 3. 详情页 ---------- */
  const sampleUrl = pickSample(best.lists[0].items, best.tplFilled);
  const det = sampleUrl ? await grab(sampleUrl) : { ok: false };
  let detail = {};
  let tocSel = '';
  if (det.ok) {
    const nm = probeField(det.body, NAME_SELS, { min: 1, max: 60 });
    const au = probeField(det.body, AUTHOR_SELS, { min: 1, max: 80 });
    const cv = probeField(det.body, COVER_SELS, { min: 8, max: 300 });
    const intro = probeField(det.body, INTRO_SELS, { min: 20, max: 20000 });
    const toc = probeToc(det.body, sampleUrl);
    detail = {
      name: nm ? nm.sel : '',
      author: au ? au.sel : '',
      cover: cv ? cv.sel : '',
      intro: intro ? intro.sel : '',
    };
    tocSel = toc ? toc.sel : '';
    push('识别详情页', !!(nm || au), nm ? `书名 ${nm.sel} → 「${nm.value.slice(0, 20)}」` : '未取到书名');
    if (toc) push('识别目录', true, `${toc.sel} · ${toc.count} 章`);
    else push('识别目录', false, '详情页没找到章节列表，可能需要先进「开始阅读」页');
  } else {
    push('识别详情页', false, det.error || '样本链接打不开');
  }

  /* ---------- 4. 正文 ---------- */
  let contentSel = '';
  if (det.ok && tocSel) {
    let nodes = [];
    try { nodes = X.nodesOf(det.body, tocSel).nodes || []; } catch (_) {}
    const first = nodes.map(firstAnchor).filter(Boolean)[0];
    if (first) {
      const chUrl = (() => { try { return new URL(first.href, sampleUrl).toString(); } catch (_) { return ''; } })();
      if (chUrl) {
        const ch = await grab(chUrl);
        const c = ch.ok ? probeContent(ch.body) : null;
        if (c) {
          contentSel = c.sel;
          push('识别正文', true, `${c.sel} · 首章 ${c.len} 字`);
        } else {
          push('识别正文', false, ch.ok ? '常见正文容器都抽不到 200 字以上' : ch.error);
        }
      }
    }
  }
  if (!contentSel) push('识别正文', false, '跳过（目录未识别）');

  /* ---------- 5. 组装书源 ---------- */
  const name = siteName(homeHtml) || host;
  const listSel = best.lists[0].sel;
  const source = {
    bookSourceName: name,
    bookSourceUrl: origin,
    bookSourceGroup: '自动生成',
    bookSourceComment: `由竹卷 · Volumen v1.15.0 一键制作生成，探测时间 ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    bookSourceType: 0,
    enabled: true,
    enabledExplore: false,
    checkKeyWord: kw,
    searchUrl: best.cand.method === 'POST' ? (best.cand.url || origin) : best.cand.url,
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
    },
    ruleToc: {
      chapterList: tocSel || '',
      chapterName: '@text',
      chapterUrl: '@href',
    },
    ruleContent: {
      content: contentSel || '',
    },
  };
  if (best.cand.method === 'POST') {
    source.searchUrl = best.cand.url || origin;
    source.ruleSearch = Object.assign({}, source.ruleSearch, {
      method: 'POST',
      body: best.cand.body || '',
    });
  }

  const usable = !!(listSel && (tocSel || contentSel));
  push('生成书源', usable,
    usable ? `${name} · 搜索 + ${tocSel ? '目录' : ''}${contentSel ? ' + 正文' : ''}` : '规则不完整，导入后可能搜得到但读不了');

  return {
    ok: true,
    source,
    legacy: toLegado(source),
    steps,
    score: (best.score || 0) + (tocSel ? 20 : 0) + (contentSel ? 30 : 0),
    complete: usable,
    keyword: kw,
    note: usable ? '' : '规则不完整：能搜到结果，但详情/目录/正文至少有一环没探到，建议导入后手工补。',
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

/**
 * 转成 Legado 原生字段名。
 * 本软件内部用的是 search / detail / toc / chapter 四段结构（更好读），
 * 但导出给别人用时必须说 Legado 的话，否则「导出 .json」这个需求就白做了。
 */
function toLegado(src) {
  const s = src || {};
  return {
    bookSourceName: s.bookSourceName,
    bookSourceUrl: s.bookSourceUrl,
    bookSourceGroup: s.bookSourceGroup || '',
    bookSourceComment: s.bookSourceComment || '',
    bookSourceType: 0,
    enabled: s.enabled !== false,
    enabledExplore: false,
    searchUrl: s.searchUrl || '',
    checkKeyWord: s.checkKeyWord || '',
    ruleSearch: {
      bookList: (s.ruleSearch && s.ruleSearch.bookList) || '',
      name: (s.ruleSearch && s.ruleSearch.name) || '',
      author: (s.ruleSearch && s.ruleSearch.author) || '',
      coverUrl: (s.ruleSearch && s.ruleSearch.cover) || '',
      intro: (s.ruleSearch && s.ruleSearch.intro) || '',
      bookUrl: (s.ruleSearch && s.ruleSearch.bookUrl) || '',
      kind: (s.ruleSearch && s.ruleSearch.kind) || '',
      lastChapter: (s.ruleSearch && s.ruleSearch.lastChapter) || '',
    },
    ruleBookInfo: s.ruleBookInfo || {},
    ruleToc: s.ruleToc || {},
    ruleContent: s.ruleContent || {},
  };
}

module.exports = { make, toLegado, setEngine, probeList, probeToc, probeContent, SEARCH_TPLS };
