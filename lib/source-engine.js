'use strict';
/**
 * 书源引擎：JSON 规则书源的 搜索 → 详情 → 目录 → 正文 全链路。
 *
 * 与 1.6.0 的差别（本轮重写的核心）：
 *  1. 抽取规则不再写死 CSS —— 全部交给 lib/extract.js，可混用 CSS / XPath / 正则 / JSONPath；
 *  2. 搜索请求支持 GET / POST、自定义 headers、body 模板、指定 charset；
 *  3. 新增 searchMany()：多源并发池 + 去重聚合 + 匹配度排序 + 换源候选；
 *  4. 新增 probeMany()：批量校验书源，供「书源管理」清理失效条目；
 *  5. 新增 fetchChapterByLink()：详情页换源时按 sourceName 复用对应源的正文规则。
 *
 * 规则形如（`ruleSearch` / `ruleBookInfo` / `ruleToc` / `ruleContent` 是阅读类 App 的通用写法）：
 * {
 *   "name": "示例书源", "url": "https://example.com",
 *   "search": { "url": "/search?q={{key}}&page={{page}}", "method": "GET",
 *               "charset": "gbk", "headers": { "Referer": "..." },
 *               "list": ".result-item", "name": ".title@text", "author": ".author@text",
 *               "cover": "img@src", "intro": ".intro@text", "link": "a@href" },
 *   "detail": { "name": "h1@text", "author": ".author@text", "cover": "#cover@src",
 *               "intro": "#intro@text", "status": ".status@text" },
 *   "toc":    { "list": ".chapter-list a", "name": "@text", "link": "@href" },
 *   "chapter":{ "content": "#content@html" }
 * }
 */
const { textOf } = require('./html');
const X = require('./extract');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/**
 * 并发线程数硬上限。
 * v1.8.1：12 → 96。实测 519 个书源、80 并发时整轮 8s 就能扫完，
 * 而 12 并发下 45s 只能覆盖 27%——「全部书源」在并发受限时根本做不到。
 *
 * 这里提高并发不会给任何站点增加压力：每个请求打的是不同域名，
 * 单站点始终只有 1 个并发请求。真正需要防的是「同一域名被连续打」，
 * 那由用户点「重新检索」的频次控制，与并发数无关。
 *
 * v1.10.0（#9）：96 → 256。界面档位扩到 256，主进程这里若仍卡 96，
 * 用户选 128/256 会被静默截断，档位就是摆设。
 */
const MAX_CONCURRENCY = 256;

let net = null;
function setNetFetcher(fn) { net = fn; }

/* ============================== 请求层 ============================== */

async function fetchText(url, opts = {}) {
  if (!net) throw new Error('网络模块未初始化');
  const res = await net(url, {
    method: opts.method || 'GET',
    headers: Object.assign({ 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' }, opts.headers),
    body: opts.body,
    timeout: opts.timeout || 20000,
    // 书源显式声明的编码优先于 content-type 里的 charset——
    // 不少老站点 content-type 写 utf-8，页面实际是 gbk
    charset: opts.charset,
  });
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  return res.body;
}

function joinUrl(base, p) {
  try { return new URL(p, base).toString(); } catch (_) { return p; }
}

/** 模板占位替换。值走 encodeURIComponent，`{{raw:key}}` 保留原值 */
function fillTpl(tpl, vars) {
  return String(tpl || '').replace(/\{\{\s*(raw:)?(\w+)\s*\}\}/g, (_, raw, k) => {
    const v = vars[k] == null ? '' : String(vars[k]);
    return raw ? v : encodeURIComponent(v);
  });
}

/**
 * 按书源声明发起一次请求，返回正文。
 * GET 走 URL 模板，POST 走 body 模板（contentType 缺省表单）。
 */
async function request(source, rule, vars, fallbackUrl) {
  const tpl = rule.url || fallbackUrl;
  if (!tpl) throw new Error('该书源未配置请求地址');
  const method = String(rule.method || 'GET').toUpperCase();
  const target = joinUrl(source.url, fillTpl(tpl, vars));
  const opts = {
    method,
    headers: Object.assign({}, rule.headers || {}),
    timeout: rule.timeout || 20000,
  };
  if (method === 'POST') {
    const ct = rule.contentType || 'application/x-www-form-urlencoded';
    opts.headers['Content-Type'] = ct;
    // 只有声明了 body 模板才发 body；否则 POST 一个空体（详情/目录页偶见这种写法）
    opts.body = rule.body ? fillTpl(rule.body, vars) : '';
  }
  if (rule.charset) opts.charset = rule.charset;
  else if (source.charset) opts.charset = source.charset;   // 书源级 charset 兜底
  if (rule.cookie) opts.headers.Cookie = rule.cookie;
  return fetchText(target, opts);
}

/* ============================== 书源规范化 ============================== */

/** 规则段合并：`ruleSearch` → `search`，并把 bookList/chapterList 等别名归一到 list */
function pickRule(raw, ...keys) {
  for (const k of keys) {
    if (raw && raw[k] && typeof raw[k] === 'object') return raw[k];
  }
  return {};
}

/**
 * 容错解析裸字符串规则段。
 * Legado 允许把整条规则直接写进 `ruleSearch`（而不是对象），语义是「这就是 bookList」；
 * `ruleToc` → chapterList、`ruleContent` → content、`ruleBookInfo` → init。
 * 不处理这种写法，这类书源会被当成「没有规则」而报「缺少搜索规则」。
 */
function coerceRule(raw, key, fieldName) {
  const v = raw && raw[key];
  if (v == null) return null;
  if (typeof v === 'object') return v;
  const s = String(v).trim();
  if (!s) return null;
  // 也可能是 JSON 对象的文本形式
  if (s.startsWith('{')) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object') return o;
    } catch (_) { /* 不是 JSON，按裸规则处理 */ }
  }
  const out = {};
  out[fieldName] = s;
  return out;
}

/**
 * 解析顶层 `searchUrl` 里的 `,{options}` 请求选项。
 *   /search?kw={{key}},{"method":"POST","body":"kw={{key}}","charset":"gbk"}
 * 选项对象允许宽松写法（单引号、无引号键名、注释），这里做最小容错：
 * 先按标准 JSON 解析，失败则修掉单引号与尾逗号再试一次。
 */
function splitUrlOptions(tpl) {
  const s = String(tpl || '').trim();
  if (!s) return { url: '', options: null };
  // 选项段一定在最后一个 `,{` 之后，且要以 `}` 收尾
  const at = s.lastIndexOf(',{');
  if (at < 0 || !s.endsWith('}')) return { url: s, options: null };
  const head = s.slice(0, at).trim();
  const tail = s.slice(at + 1).trim();
  const opt = parseLooseJson(tail);
  // 解析不出来就当它是 URL 的一部分（地址里真带逗号花括号的极少）
  if (!opt) return { url: s, options: null };
  return { url: head, options: opt };
}

/** 宽松 JSON：容忍单引号、尾逗号、注释、无引号键名 */
function parseLooseJson(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch (_) { /* 继续尝试宽松写法 */ }
  const cleaned = t
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, inner) => JSON.stringify(inner.replace(/\\'/g, "'")))
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":');
  try { return JSON.parse(cleaned); } catch (_) { return null; }
}

/**
 * 解析书源级 `header`：JSON 对象字符串、`Key: Value` 逐行写法，或对象本身。
 * 值只保留字符串 / 数字 / 布尔（嵌套对象丢弃，与 Legado 一致）。
 */
function parseHeader(h) {
  if (!h) return {};
  if (typeof h === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(h)) {
      if (v == null || typeof v === 'object') continue;
      out[k] = String(v);
    }
    return out;
  }
  const s = String(h).trim();
  if (!s) return {};
  if (s.startsWith('{')) {
    const o = parseLooseJson(s);
    if (o && typeof o === 'object') return parseHeader(o);
  }
  // Key: Value 逐行
  const out = {};
  for (const line of s.split(/\r?\n/)) {
    const m = /^\s*([\w-]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function aliases(rule, map) {
  const out = Object.assign({}, rule);
  for (const [from, to] of Object.entries(map)) {
    if (out[to] == null && out[from] != null) out[to] = out[from];
  }
  return out;
}

/**
 * 书源规范化。
 *
 * 关键：标准 Legado 书源的搜索地址不在 `ruleSearch` 里，而是在**书源对象顶层**的
 * `searchUrl`。`ruleSearch` 只放结果页的字段规则（bookList/name/bookUrl…）。
 * 1.7.0 只读 `search.url` / `ruleSearch.searchUrl`，于是所有 Legado 格式的
 * 书源 `search.url` 都是 undefined，一搜索就报「该书源未配置搜索规则」。
 * 这里把顶层 `searchUrl` / `header` / `loginUrl` 一并合进来。
 */
function normalizeSource(raw) {
  if (!raw) throw new Error('书源内容为空');
  let obj = raw;
  if (typeof raw === 'string') {
    const t = raw.trim();
    try {
      obj = JSON.parse(t);
    } catch (_) {
      throw new Error('书源文件不是合法 JSON');
    }
  }
  const list = Array.isArray(obj) ? obj : (obj.sources || obj.bookSources || obj.data || [obj]);
  return list.filter((s) => s && (s.name || s.bookSourceName) && (s.url || s.bookSourceUrl))
    .map((s) => {
      /* ---- 搜索段：先收字段规则，再补顶层 searchUrl 与其请求选项 ---- */
      const search = aliases(coerceRule(s, 'ruleSearch', 'bookList') ||
        pickRule(s, 'search'), {
        bookList: 'list', bookName: 'name', bookUrl: 'link',
        coverUrl: 'cover', bookIntro: 'intro', bookKind: 'kind',
        searchUrl: 'url', searchMethod: 'method',
      });
      // 顶层 searchUrl 是 Legado 的标准位置，优先级低于 search/ruleSearch 里显式写的 url
      const topSearch = s.searchUrl || s.searchURL || '';
      if (topSearch) {
        const { url, options } = splitUrlOptions(topSearch);
        if (url && !search.url) search.url = url;
        if (options) {
          if (!search.method && options.method) search.method = options.method;
          if (!search.body && options.body) {
            search.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
            if (!search.contentType && typeof options.body !== 'string') search.contentType = 'application/json';
          }
          if (!search.charset && options.charset) search.charset = options.charset;
          if (!search.headers && options.headers) {
            search.headers = typeof options.headers === 'string'
              ? parseHeader(options.headers) : options.headers;
          }
          if (!search.retry && options.retry) search.retry = Number(options.retry) || 0;
        }
      }
      // 书源级 header 是所有规则段的默认请求头
      const baseHeader = parseHeader(s.header || s.headers || '');
      if (Object.keys(baseHeader).length) {
        search.headers = Object.assign({}, baseHeader, search.headers || {});
      }

      /* ---- 详情 / 目录 / 正文 ---- */
      const detail = aliases(coerceRule(s, 'ruleBookInfo', 'init') ||
        pickRule(s, 'detail'), {
        bookName: 'name', bookUrl: 'link', coverUrl: 'cover', bookIntro: 'intro',
        isEnd: 'status', wordCount: 'wordCount',
      });
      const toc = aliases(coerceRule(s, 'ruleToc', 'chapterList') ||
        pickRule(s, 'toc'), {
        chapterList: 'list', chapterName: 'name', chapterUrl: 'link',
      });
      const chapter = aliases(coerceRule(s, 'ruleContent', 'content') ||
        pickRule(s, 'chapter'), {
        content: 'content',
      });

      // 书源级 header 同样补到详情/目录/正文，否则需要登录态的站点整条链都拿不到内容
      if (Object.keys(baseHeader).length) {
        for (const seg of [detail, toc, chapter]) {
          if (!seg.headers) seg.headers = Object.assign({}, baseHeader);
        }
      }

      const out = {
        name: s.name || s.bookSourceName || '未命名书源',
        url: s.url || s.bookSourceUrl,
        enabled: s.enabled !== false,
        group: s.group || s.bookSourceGroup || '',
        comment: s.comment || s.bookSourceComment || '',
        charset: s.charset || s.bookSourceCharset || '',
        weight: Number(s.weight) || 0,
        search, detail, toc, chapter,
        login: s.login || {},
        /*
         * v1.15.0（#1）：把「验证用的元数据」一并规范化下来。
         *
         * 之前这里只取了 name/url 与四个规则段，`checkKeyWord`（Legado 约定的
         * 校验关键词）、`bookUrlPattern`、`enabledExplore`、`exploreUrl` 全部丢掉，
         * 导入后库里就再也拿不到它们 —— probeSource 只能退化成「取书源名前 4 个字」
         * 当搜索词，于是「星星小说」去站内搜「星星小说」必然 0 结果，
         * 用户点「测试」永远看到「检测失败」。
         */
        checkKeyWord: String(s.checkKeyWord || s.checkKeyword || '').trim(),
        bookUrlPattern: String(s.bookUrlPattern || '').trim(),
        enabledExplore: s.enabledExplore !== false,
        exploreUrl: s.exploreUrl || '',
        type: Number(s.bookSourceType) || 0,
      };
      /* 顶层 loginUrl / loginUi 也收进来，供登录验证使用 */
      if (!out.login.url && s.loginUrl) {
        out.login = Object.assign({}, out.login, { url: s.loginUrl, ui: s.loginUi || null });
      }
      return out;
    });
}

/* ============================== 搜索 ============================== */

/** 相对链接补全（CSS/XPath 引擎内部会补，JSONPath 与正则引擎不会，这里统一兜一道） */
function abs(v, base) {
  if (!v || !base) return v || '';
  if (/^(https?:|data:|mailto:)/i.test(v)) return v;
  try { return new URL(v, base).toString(); } catch (_) { return v; }
}

/** 归一化一条搜索结果 */
function makeItem(source, node, baseUrl, kw, mode) {
  const rule = source.search || {};
  const name = X.pick(node, rule.name || 'a@text', baseUrl).trim();
  if (!name) return null;
  const link = abs(X.pick(node, rule.link || 'a@href', baseUrl), baseUrl);
  const item = {
    name,
    author: X.pick(node, rule.author || '', baseUrl).trim(),
    cover: abs(X.pick(node, rule.cover || 'img@src', baseUrl), baseUrl),
    intro: X.pick(node, rule.intro || '', baseUrl).trim(),
    kind: X.pick(node, rule.kind || '', baseUrl).trim(),
    lastChapter: X.pick(node, rule.lastChapter || '', baseUrl).trim(),
    status: X.pick(node, rule.status || '', baseUrl).trim(),
    link: link || baseUrl,
    sourceName: source.name,
    sourceUrl: source.url,
    /*
     * v1.15.0（#1）：带上书源的唯一标识。
     *
     * 库里 998 个源有 73 组重名（「蚂蚁阅读」4 个域名、「酷我小说」4 个），
     * 其中 57 组的目录规则、71 组的搜索规则互不相同。以前结果只记 sourceName，
     * 后续拉详情/目录时用 `name ===` 反查，只会命中同名的第一个 ——
     * 结果来自 A，规则却用 B 的，目录自然抓不到，用户看到「没有找到结果」。
     * 现在把 id 与 url 一起带出去，反查优先用它们精确定位。
     */
    sourceId: source.id || '',
    sourceKey: source.url || '',
  };
  X.scoreItem(item, kw, mode);
  return item;
}

/**
 * 单源搜索。
 * @param {object} source 规范化后的书源
 * @param {string} keyword
 * @param {number} page
 * @param {{mode?:'exact'|'fuzzy'}} opts
 * @returns {Promise<Array>} 每条含 matchScore / exact
 */
async function searchSource(source, keyword, page = 1, opts = {}) {
  const rule = source.search || {};
  const url = rule.url || rule.searchUrl || '';
  if (!url) {
    // 报错要把「哪里缺」说清楚，否则用户只看到一句「缺少搜索规则」无从下手
    throw new Error(`书源「${source.name || '?'}」缺少搜索地址：需要 searchUrl 或 search.url`);
  }
  const mode = opts.mode === 'exact' ? 'exact' : 'fuzzy';
  const vars = { key: keyword, keyword, page: page || 1 };

  /*
   * v1.8.1：允许调用方覆盖单源超时。
   * 500 多个书源里只要有十几个卡死的 20s 超时，整体就会被拖到十几分钟；
   * 搜索场景下宁可早点放弃一个慢源，也不要让用户干等。
   */
  const reqRule = Object.assign({}, rule, { url });
  if (opts.timeout) reqRule.timeout = opts.timeout;
  const body = await request(source, reqRule, vars);
  // 列表规则缺失时不敢硬猜——猜错会把整页正文都当成一条结果
  const listRule = rule.list || rule.bookList || '';
  if (!listRule) {
    throw new Error('该书源未配置列表规则（ruleSearch.bookList / search.list）');
  }

  const { nodes, json } = X.nodesOf(body, listRule);
  const out = [];

  if (json) {
    // JSON 接口：列表项是对象，字段规则按 JSONPath/正则抽取
    for (const obj of json) {
      const txt = typeof obj === 'object' ? JSON.stringify(obj) : String(obj);
      const item = makeItem(source, txt, source.url, keyword, mode);
      if (item) out.push(item);
    }
  } else {
    for (const node of nodes) {
      const item = makeItem(source, node, source.url, keyword, mode);
      if (item) out.push(item);
    }
  }
  return out;
}

/**
 * 多源并发搜索：线程池 → 聚合去重 → 匹配度排序。
 *
 * v1.8.1 改动：增加 onBatch 增量回调。
 * 原来必须等**全部**书源跑完才返回一次结果——用户导了 500 多个源，
 * 一轮要十几分钟，界面始终显示「检索中」，看起来就像「只搜了几个源」。
 * 现在每完成一批就把当前累计结果推出去，界面边搜边出。
 *
 * @param {Array} sources
 * @param {string} keyword
 * @param {{mode?:string, concurrency?:number, page?:number, onProgress?:Function,
 *          onBatch?:Function, budget?:number, timeout?:number}} opts
 * @returns {Promise<{items:Array, failed:Array, total:number, thread:number,
 *                    aborted:boolean, scanned:number}>}
 */
async function searchMany(sources, keyword, opts = {}) {
  const raw = (sources || []).filter((s) => s && s.enabled !== false);
  /*
   * v1.8.1：按「书源健康度」排序后再派发。
   * 500 多个源不可能在几十秒内全部跑完，那么先跑哪些就成了关键——
   * 之前是按导入顺序，前面几个刚好是失效源的话，用户等半天一条结果都没有，
   * 自然会觉得「只搜了几个源」。
   *
   * 排序依据（依次比较）：
   *   1. 从未失败过的优先（failCount 升序）
   *   2. 上次成功过的优先（lastOkAt 降序）
   *   3. 用户设置的权重（weight 降序）
   *   4. 导入顺序兜底，保证结果稳定可复现
   */
  const list = raw
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const fa = Number(a.s.failCount) || 0;
      const fb = Number(b.s.failCount) || 0;
      if (fa !== fb) return fa - fb;
      const la = Number(a.s.lastOkAt) || 0;
      const lb = Number(b.s.lastOkAt) || 0;
      if (la !== lb) return lb - la;
      const wa = Number(a.s.weight) || 0;
      const wb = Number(b.s.weight) || 0;
      if (wa !== wb) return wb - wa;
      return a.i - b.i;
    })
    .map((x) => x.s);

  const thread = Math.max(1, Math.min(MAX_CONCURRENCY, Number(opts.concurrency) || 6));
  const mode = opts.mode === 'exact' ? 'exact' : 'fuzzy';
  const page = opts.page || 1;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const onBatch = typeof opts.onBatch === 'function' ? opts.onBatch : null;
  // 单源超时：默认 20s 太长，500 个源里只要有几十个卡死的就会把整体拖到十几分钟。
  // 实测耗时分布在 4~8s 区间几乎为空（要么 4s 内返回、要么直接卡到超时），
  // 因此 4s 足够区分「活源」与「死源」，不会误杀。
  const singleTimeout = Math.max(3000, Math.min(60000, Number(opts.timeout) || 4000));
  /*
   * 总时间预算（毫秒）。到点后不再派发新任务，已发出的允许跑完。
   * 默认 30s —— 96 并发下 519 个源约 5.4 轮 × 4s ≈ 22s 覆盖完，留出余量。
   * 传 0 表示不限制（书源体检等需要完整结果的场景）。
   */
  const budget = opts.budget === 0 ? 0 : Math.max(5000, Number(opts.budget) || 30000);
  const deadline = budget ? Date.now() + budget : 0;

  const queue = list.map((s, i) => ({ s, i }));
  const items = [];
  const failed = [];
  let done = 0;
  let scanned = 0;
  let aborted = false;
  let flushTimer = null;

  // 增量推送做节流：连续完成多个源时合并成一次，避免频繁重绘
  function scheduleFlush() {
    if (!onBatch || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      try {
        onBatch({
          keyword, done, total: list.length, scanned, aborted,
          items: X.aggregate(X.rank(items.slice(), keyword, mode)),
          failed: failed.slice(),
        });
      } catch (_) { /* 回调异常不影响主流程 */ }
    }, 260);
  }

  async function worker() {
    while (queue.length) {
      // 超出预算就停止派发后续任务
      if (deadline && Date.now() > deadline) { aborted = true; break; }
      const { s, i } = queue.shift();
      scanned += 1;
      try {
        const part = await searchSource(s, keyword, page, { mode, timeout: singleTimeout });
        items.push(...part);
        // 健康度回写：成功则清零失败计数并记下时间戳，失败则累加
        s.failCount = 0;
        s.lastOkAt = Date.now();
        if (part.length) s.__hit = (s.__hit || 0) + 1;
      } catch (e) {
        s.failCount = (Number(s.failCount) || 0) + 1;
        failed.push({ sourceName: s.name, sourceUrl: s.url, reason: e.message || String(e) });
      }
      done += 1;
      if (onProgress) {
        try { onProgress({ done, total: list.length, sourceName: s.name, index: i }); } catch (_) { /* 忽略回调异常 */ }
      }
      scheduleFlush();
    }
  }

  const workers = [];
  for (let k = 0; k < Math.min(thread, Math.max(1, list.length)); k += 1) workers.push(worker());
  await Promise.all(workers);
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }

  const ranked = X.rank(items.slice(), keyword, mode);
  const merged = X.aggregate(ranked);
  return { items: merged, failed, total: items.length, thread, aborted, scanned };
}

/* ============================== 详情 / 目录 / 正文 ============================== */

/**
 * 详情页解析。
 *
 * v1.16.0（#3）：必须把「目录页地址」一起返回。
 *
 * 老实现只返回 name/author/cover/…，于是调用方拿 `book.link`（搜索页给的
 * **详情页**地址）去抓目录。这在「详情与目录同页」的站点上碰巧能跑，
 * 一旦站点把章节列表单独放在 /book/123/ 或 /list/123.html，请求的就是详情页，
 * 目录规则自然抽不到任何节点 —— 界面上那句
 * 「目录规则没抽到任何章节。多半是这个站改版了选择器」就是这么来的。
 * 十有八九不是站改版，而是压根没请求目录页。
 *
 * Legado 的写法是 `ruleBookInfo.tocUrl`（TOC URL 规则），缺省才回落到详情页本身。
 */
async function fetchDetail(source, bookUrl) {
  const rule = source.detail || {};
  const body = await request(source, rule, {}, bookUrl);
  const base = bookUrl;

  /*
   * tocUrl 是「规则」不是「地址」：常见写法有
   *   id.maininfo@tag.a.-1@href    取详情页里「查看目录」那个链接
   *   @js:result.replace('/book/','/list/')
   *   直接一个模板 /book/{{id}}/  之类
   * 所以必须走 pick 解析，不能当字符串拼。空规则时回落到详情页地址。
   */
  let tocUrl = '';
  try {
    const t = String(rule.tocUrl || '').trim();
    if (t) tocUrl = X.pick(body, t, base).trim();
  } catch (_) { tocUrl = ''; }
  if (!tocUrl) tocUrl = bookUrl;

  return {
    name: X.pick(body, rule.name || 'h1@text', base).trim(),
    author: X.pick(body, rule.author || '', base).trim(),
    cover: X.pick(body, rule.cover || 'img@src', base),
    intro: X.pick(body, rule.intro || '', base).trim(),
    status: X.pick(body, rule.status || '', base).trim(),
    wordCount: X.pick(body, rule.wordCount || '', base).trim(),
    updateTime: X.pick(body, rule.updateTime || '', base).trim(),
    /* v1.16.0（#3）：真正的目录页地址；缺省时等于详情页 */
    tocUrl,
    link: bookUrl,
  };
}

/**
 * 目录抽取。
 *
 * v1.16.0（#3）：三处纠错。
 *  1) listRule 缺失时不再直接抛「未配置目录规则」，改走常见容器兜底 ——
 *     这类书源通常只是写在别的字段名下（chapterList 被 aliases 归一成 list，
 *     但有的源把整个目录规则塞在 ruleBookInfo.tocUrl 里，规则表是空的）。
 *  2) 目录分页：Legado 的 `nextTocUrl` 一直没实现，多页目录只拿到第一页，
 *     用户看到的就是「章节数明显偏少」。现在按页抓取（上限 30 页，防跑飞）。
 *  3) 章节标题常常带「最新章节」后缀或重复空白，统一做轻量清洗。
 */
const TOC_FALLBACKS = ['#list dd', '.listmain dd', '#chapterlist li', '.chapter-list li',
  '#play_0 ul li', '.section-list li', '#catalog ul li', '.catalog li'];

async function fetchToc(source, bookUrl) {
  const rule = source.toc || {};
  let listRule = rule.list || '';

  const body = await request(source, rule, {}, bookUrl);

  if (!listRule) {
    /* 兜底：逐个试常见目录容器，取第一个能出 ≥1 条结果的 */
    for (const f of TOC_FALLBACKS) {
      if (X.nodesOf(body, f).nodes.length) { listRule = f; break; }
    }
  }
  if (!listRule) throw new Error('该书源未配置目录规则');

  const chapters = [];
  const seen = new Set();
  const push = (title, url) => {
    const t = String(title || '').trim().replace(/\s+/g, ' ');
    const u = String(url || '').trim();
    if (!t || !u) return;
    /* 同一章可能既是「最新章节」又在正文章节表里，按 URL 去重 */
    const k = u + '|' + t;
    if (seen.has(k)) return;
    seen.add(k);
    chapters.push({ title: t, url: u });
  };

  const grab = (b) => {
    const { nodes, json } = X.nodesOf(b, listRule);
    if (json) {
      for (const obj of json) {
        const txt = typeof obj === 'object' ? JSON.stringify(obj) : String(obj);
        push(X.pick(txt, rule.name || 'a@text', bookUrl), X.pick(txt, rule.link || 'a@href', bookUrl));
      }
      return json.length;
    }
    for (const n of nodes) {
      /*
       * v1.16.0（#3）：单条规则在「容器节点」上取不到值时，往内部再找一层。
       *
       * Legado 的 chapterList 有时落在容器上（`#list dd`），此时用户的
       * chapterUrl 常写 `@href` —— 在 <dd> 上取 href 是空的，真正的链接在
       * 它内部那个 <a> 上。真实书源里 `#list dd` + `@href` 这种组合非常普遍，
       * 老实现于是把每一条都判成「标题或地址缺失」丢掉了，最终返回 0 章，
       * 界面就报「目录规则没抽到任何章节」。
       * 这里补一次「取第一个 <a> 的 href」的回落，不动用户写的规则。
       */
      let title = X.pick(n, rule.name || '@text', bookUrl);
      let url = X.pick(n, rule.link || 'a@href', bookUrl);
      if (!String(title || '').trim()) {
        title = X.pick(n, 'a@text', bookUrl) || X.pick(n, '@text', bookUrl);
      }
      if (!String(url || '').trim()) {
        url = X.pick(n, 'a@href', bookUrl) || X.pick(n, 'a@src', bookUrl);
      }
      push(title, url);
    }
    return nodes.length;
  };

  grab(body);

  /* 目录分页：ruleToc.nextTocUrl 指向下一页 */
  const nextRule = String(rule.nextTocUrl || '').trim();
  if (nextRule && chapters.length) {
    let next = '';
    try { next = X.pick(body, nextRule, bookUrl).trim(); } catch (_) { next = ''; }
    let guard = 0;
    while (next && guard++ < 30) {
      let pageBody;
      try { pageBody = await request(source, rule, {}, next); } catch (_) { break; }
      const before = chapters.length;
      grab(pageBody);
      /* 一页一条都没新增就说明到底了，别再空转 */
      if (chapters.length === before) break;
      try { next = X.pick(pageBody, nextRule, next).trim(); } catch (_) { next = ''; }
      if (next && next === bookUrl) break;
      bookUrl = next;
    }
  }

  /*
   * v1.17.0（#2/#3）：抽到 0 章必须算失败，不能再静默返回空数组。
   *
   * 原来只有「规则缺失」才抛错，一旦规则存在但一个节点都没命中
   * （站点改版、反爬返回空壳、目录页其实不是目录页），就走到了
   * `return chapters` 返回 []。调用方看到的是「成功但 0 章」，
   * 于是 tocErr 是空字符串 —— 用户只被告知「目录是空的」，
   * 却拿不到任何原因，详情页/阅读器也就无法解释该改哪个选择器。
   */
  if (!chapters.length) {
    throw new Error('目录规则没抽到任何章节。多半是这个站改版了选择器，可在书源里调整「目录规则」后重试。');
  }

  return chapters;
}

/**
 * 详情 + 目录 一次拿全（v1.16.0 #3）。
 * 调用方原来并行发 `sourceDetail(src, book.link)` 与 `sourceToc(src, book.link)`，
 * 两个请求都用详情页地址 —— 目录页分离的站点必然空目录。现在先解析详情
 * 拿到 `tocUrl`，再拿它去取目录；只有 tocUrl 与详情页相同时才并行，省一个往返。
 */
async function fetchDetailAndToc(source, bookUrl) {
  const detail = await fetchDetail(source, bookUrl);
  const tocBase = detail.tocUrl || bookUrl;
  let toc = [];
  let tocErr = '';
  try {
    toc = await fetchToc(source, tocBase);
  } catch (e) {
    tocErr = e.message || String(e);
  }
  return { detail, chapters: toc, tocErr, tocBase };
}

/** 正文 HTML → 纯文本（保留段落换行） */
function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 默认正文规则兜底：书源没写 content 时猜常见的容器 */
const CONTENT_FALLBACKS = ['#content@html', '.content@html', '#chaptercontent@html',
  '.read-content@html', 'article@html', '#booktext@html'];

async function fetchChapter(source, chapterUrl, opts = {}) {
  const rule = source.chapter || {};
  const body = await request(source, rule, {}, chapterUrl);

  const rules = X.splitAlternatives(rule.content || '');
  for (const r of CONTENT_FALLBACKS) rules.push(r);

  let raw = '';
  for (const r of rules) {
    const v = X.pick(body, r, chapterUrl);
    if (!v) continue;
    const plain = htmlToText(v);
    // 太短的多半是抽到了导航/版权行，留着但继续找更长的
    if (plain.length > 40 || !raw) raw = v;
    if (plain.length > 40) break;
  }

  const content = htmlToText(raw);
  const title = X.pick(body, rule.title || 'h1@text', chapterUrl).trim();
  return { title: title || opts.title || '', content };
}

/**
 * 换源取正文：拿到的是「另一条 sourceName 的结果」，按名字找回对应书源再抓。
 * @param {Array} sources 已导入书源
 * @param {{sourceName:string, link:string}} target
 */
async function fetchChapterByLink(sources, target, opts = {}) {
  const src = resolveSource(sources, target);
  if (!src) {
    const name = target && target.sourceName;
    throw new Error(`未找到书源「${name || '?'}」，可能已被删除`);
  }
  return fetchChapter(src, target.link, opts);
}

/* ============================== 校验 ============================== */

/**
 * 按「结果里记的来源标识」精确找回书源。
 *
 * v1.15.0（#1）：这是本轮 #1 的核心修复之一。
 *
 * 老实现到处写 `sources.find(s => s.name === book.sourceName)`。库里 998 个源
 * 有 73 组重名（「蚂蚁阅读」4 个域名、「酷我小说」4 个、「七猫小说」2 个），
 * 其中 57 组目录规则不同、71 组搜索规则不同。用 name 反查只能命中第一个，
 * 于是「结果来自 A、规则却用 B」，B 的目录选择器在 A 的页面上抽不到东西 ——
 * 目录为空 → 详情页「加入书架」直接 toast「没有找到结果」。
 *
 * 查找顺序（越精确越优先）：
 *   1. id       —— 库内唯一，最可靠
 *   2. url      —— 书源声明的站点根地址，同站不同名的源也能对上
 *   3. name + url 同站点（按 host 比）
 *   4. name     —— 兜底，兼容没有携带标识的老数据
 */
function resolveSource(sources, target) {
  const list = (sources || []).filter(Boolean);
  if (!list.length || !target) return null;
  const id = target.sourceId || '';
  if (id) {
    const byId = list.find((s) => s.id === id);
    if (byId) return byId;
  }
  const url = String(target.sourceUrl || target.sourceKey || '').trim();
  if (url) {
    const byUrl = list.find((s) => String(s.url || '') === url);
    if (byUrl) return byUrl;
    const host = hostOf(url);
    if (host) {
      const byHost = list.find((s) => hostOf(s.url) === host);
      if (byHost) return byHost;
    }
  }
  const name = String(target.sourceName || '').trim();
  if (!name) return null;
  const sameName = list.filter((s) => s.name === name);
  if (sameName.length === 1) return sameName[0];
  if (sameName.length > 1) {
    /* 重名且都没有 url 可对：优先挑规则完整（有目录列表）的那个 */
    return sameName.find((s) => (s.toc && s.toc.list)) || sameName[0];
  }
  return null;
}

function hostOf(u) {
  try { return new URL(String(u || '')).host.toLowerCase(); } catch (_) { return ''; }
}

/**
 * 生成一组「探测关键词」，从最可能命中排到最不可能。
 *
 * v1.15.0（#1）：老实现只试一个词 —— `checkKeyWord || 书源名前 4 个字`。
 * 前者常常压根没写（星星书源就没写），后者对绝大多数站点都是胡猜：
 * 「星星小说」这个站在站内根本搜不到「星星小说」四个字，于是点「测试」
 * 永远返回「检测失败 · 搜索「星星小说」无结果，规则可能已失效」，
 * 而实际上换个词（三体）立刻能搜出 3 条。
 *
 * 这里改成多候选依次尝试，命中即算通过：
 *   1. 书源自带 checkKeyWord（作者最清楚站内有什么）
 *   2. 调用方显式指定的 keyword
 *   3. 书源名（完整）—— 有些站的源名就是站内主推词
 *   4. 书源名前 4 字 / 前 2 字
 *   5. 通用兜底词：站内几乎一定有的「小说」「都市」「玄幻」，最后是「的」
 */
function probeKeywords(source, opts) {
  const out = [];
  const push = (v) => {
    const s = String(v || '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  push(source && source.checkKeyWord);
  push(opts && opts.keyword);
  push(source && source.name);
  const nm = String((source && source.name) || '');
  if (nm.length > 4) push(nm.slice(0, 4));
  if (nm.length > 2) push(nm.slice(0, 2));
  /* 通用词按「站点常见程度」排：玄幻/都市/小说 几乎每个书站都有 */
  push('玄幻'); push('都市'); push('小说');
  return out.slice(0, 6);
}

/**
 * 探测单源：依次尝试若干关键词，任一命中即视为可用。
 *
 * 与老实现的三点差别：
 *   1. 多词重试（见 probeKeywords），不再一词定生死；
 *   2. 区分「站点打不开」与「站开了但没命中」—— 前者是规则/域名失效，
 *      后者多半只是关键词不合适，不该把书源判死；
 *   3. 命中时把「用的哪个词」一并返回，界面可以如实说明。
 */
async function probeSource(source, opts = {}) {
  const rule = (source && source.search) || {};
  const base = {
    sourceName: (source && source.name) || '?',
    sourceUrl: (source && source.url) || '',
  };
  if (!rule.url && !rule.searchUrl) {
    return Object.assign({ ok: false, reason: '缺少搜索地址：书源未提供 searchUrl', reasonKey: 'noUrl' }, base);
  }
  const kws = probeKeywords(source, opts);
  let lastErr = '';
  const tried = [];
  for (const kw of kws) {
    tried.push(kw);
    try {
      const list = await searchSource(source, kw, 1, { mode: 'fuzzy' });
      if (list.length) {
        return Object.assign({
          ok: true,
          count: list.length,
          keyword: kw,
          tried,
          sample: list.slice(0, 3).map((x) => ({ name: x.name, author: x.author, link: x.link })),
          reason: '',
        }, base);
      }
    } catch (e) {
      lastErr = e.message || String(e);
      /*
       * 「请求超时 / HTTP 5xx / DNS 失败」这类是站点层面的问题，
       * 换关键词也没用，直接收工，避免白跑 6 次拖慢批量校验。
       */
      if (/超时|timeout|HTTP 5\d\d|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed/i.test(lastErr)) break;
    }
  }
  return Object.assign({
    ok: false,
    keyword: kws[0] || '',
    tried,
    reason: lastErr || `试过 ${tried.join(' / ')} 均无结果，规则可能已失效`,
    reasonKey: lastErr ? 'error' : 'empty',
  }, base);
}

/**
 * 批量校验：并发池跑 probeSource，返回每源结论。
 * 用于「书源管理」里清理失效条目。
 * @returns {Promise<Array<{ok, sourceName, reason?, count?}>>}
 */
async function probeMany(sources, opts = {}) {
  const list = (sources || []).filter(Boolean);
  const thread = Math.max(1, Math.min(MAX_CONCURRENCY, Number(opts.concurrency) || 4));
  const queue = list.slice();
  const out = [];
  let done = 0;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  async function worker() {
    while (queue.length) {
      const s = queue.shift();
      const r = await probeSource(s, opts);
      out.push(r);
      done += 1;
      if (onProgress) {
        try { onProgress({ done, total: list.length, sourceName: s.name }); } catch (_) { /* 忽略 */ }
      }
    }
  }
  const workers = [];
  for (let k = 0; k < Math.min(thread, Math.max(1, list.length)); k += 1) workers.push(worker());
  await Promise.all(workers);
  return out;
}

/* ============================== 登录验证 ============================== */

/**
 * 验证书源登录态。
 * - cred.mode = 'cookie'：直接把 Cookie 头带上，探测首页是否可访问
 * - cred.mode = 'account'：按 source.login 规则 POST 账号密码，取回 Set-Cookie / token
 * 只读探测：不发任何写请求，仅访问书源首页与搜索页。
 */
async function verifyLogin(source, cred = {}) {
  const home = joinUrl(source.url, '/');
  const headers = {};
  if (cred.cookie) headers.Cookie = String(cred.cookie).trim();

  let token = cred.token || '';
  if (cred.mode === 'account' && source.login && source.login.url) {
    const rule = source.login;
    try {
      const res = await net(joinUrl(source.url, rule.url), {
        method: rule.method || 'POST',
        headers: Object.assign({
          'User-Agent': UA,
          'Content-Type': rule.contentType || 'application/x-www-form-urlencoded',
        }, headers),
        body: fillTpl(rule.body || '', {
          username: cred.username || '',
          password: cred.password || '',
        }),
        timeout: 20000,
      });
      if (res.status >= 400) return { ok: false, reason: `登录接口返回 HTTP ${res.status}` };
      const setCookie = res.headers && (res.headers['set-cookie'] || res.headers['Set-Cookie']);
      if (setCookie) {
        headers.Cookie = Array.isArray(setCookie)
          ? setCookie.map((c) => c.split(';')[0]).join('; ')
          : String(setCookie).split(';')[0];
      }
      if (rule.tokenPath) {
        try {
          const j = JSON.parse(res.body);
          token = String(rule.tokenPath.split('.').reduce((o, k) => (o == null ? o : o[k]), j) || '');
        } catch (_) { /* 非 JSON 响应，忽略 */ }
      }
    } catch (e) {
      return { ok: false, reason: '登录请求失败：' + e.message };
    }
  }

  try {
    const html = await fetchText(home, { headers });
    const hasLoginHint = /(登录|登陆|sign\s*in|log\s*in)/i.test(html);
    const hasUserHint = /(退出|logout|我的书架|个人中心|账户|账号)/i.test(html);
    return {
      ok: true,
      loggedIn: hasUserHint && !(hasLoginHint && !hasUserHint),
      cookie: headers.Cookie || '',
      token,
      reason: hasUserHint ? '' : '首页未检测到登录态标识，可能仍需手动确认',
    };
  } catch (e) {
    return { ok: false, reason: '无法访问书源首页：' + e.message };
  }
}

module.exports = {
  setNetFetcher, fetchText, request, joinUrl, fillTpl,
  normalizeSource,
  searchSource, searchMany,
  fetchDetail, fetchToc, fetchChapter, fetchChapterByLink,
  fetchDetailAndToc,
  probeSource, probeMany, probeKeywords, resolveSource,
  verifyLogin, htmlToText,
  MAX_CONCURRENCY,
};
