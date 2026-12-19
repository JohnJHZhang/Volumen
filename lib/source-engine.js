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
const { textOf, parse: parseHtml, htmlOf } = require('./html');
const X = require('./extract');
const P = require('./req-policy');
const J = require('./jsrule');

/**
 * 默认 UA。
 * v1.17.1：从写死常量改为走 req-policy 的预设表 ——
 * 很多中文小说站按 UA 分流，桌面 UA 拿到的是精简页（目录只给前 30 章），
 * 手机 UA 才是完整页。书源可在 header 或规则选项里覆盖。
 */
const UA = P.UA_PRESETS.desktop;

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
let render = null;
function setNetFetcher(fn) { net = fn; }
/**
 * v1.17.1：注入「浏览器渲染取页」。
 * 纯 HTTP 抓取拿不到 JS 渲染出来的目录/正文（React/Vue 站、Cloudflare 挑战页），
 * 书源可以在规则末尾写 `##{"webView":true}` 要求改用真实内核渲染。
 * 具体实现留主进程（隐藏 BrowserWindow），引擎只依赖这个函数形状：
 *   render(url, { headers, timeout, wait }) → Promise<string>（渲染后的 HTML）
 */
function setRenderer(fn) { render = fn; }

/* ============================== 请求层 ============================== */

/**
 * 单次 HTTP 取页（不重试）。
 * v1.17.1：UA / Accept / Referer 交给 req-policy 组装，
 * 书源里写 `"User-Agent": "mobile"` 这种短名会被展开成真实 UA。
 */
async function fetchOnce(url, opts = {}) {
  if (!net) throw new Error('网络模块未初始化');
  const headers = P.buildHeaders(Object.assign({}, opts.headers), opts.sourceURL || url);
  if (opts.referer) headers['Referer'] = opts.referer;
  const res = await net(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
    timeout: opts.timeout || 20000,
    // 书源显式声明的编码优先于 content-type 里的 charset——
    // 不少老站点 content-type 写 utf-8，页面实际是 gbk
    charset: opts.charset,
  });
  if (res.status >= 400) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

/**
 * 带重试的取页。
 *
 * v1.17.1 新增。原来的 fetchText 一次不成就抛错，而中文小说站的失败
 * 大多是一次性的（首包被中间件掐断、限速返回 429、CDN 回源 502）。
 * 三轮搜索里只要有几十个源这样挂掉，用户就会觉得「搜不全」。
 *
 * 策略：
 *   - 默认重试 2 次（共 3 次机会），指数退避 + 0~500ms 抖动
 *   - 403 不重试 HTTP 层，改为换一个 UA 再试一次（站点常见按 UA 拒）
 *   - 4xx（除 408/425/429）直接失败，别浪费用户时间
 *
 * @param {string} url
 * @param {object} opts `{ retry, quiet, ... }`
 */
async function fetchText(url, opts = {}) {
  const retry = opts.retry == null ? 2 : Math.max(0, Math.min(5, Number(opts.retry) || 0));
  let lastErr = null;
  let uaSwapped = false;
  for (let attempt = 0; attempt <= retry; attempt += 1) {
    if (attempt > 0) await P.sleep(P.backoffDelay(attempt));
    try {
      const o = Object.assign({}, opts);
      /* 403 后换身份：这一轮用另一个预设 UA */
      if (uaSwapped) {
        o.headers = Object.assign({}, opts.headers);
        for (const k of Object.keys(o.headers)) {
          if (/^user-?agent$/i.test(k)) delete o.headers[k];
        }
        o.headers['User-Agent'] = uaSwapped === true
          ? P.alternateUA(opts.ua) : o.headers['User-Agent'];
      }
      const res = await fetchOnce(url, o);
      return res.body;
    } catch (e) {
      lastErr = e;
      /* 403：换 UA 允许再试一次，且不计入正常重试次数 */
      if (e.status === 403 && !uaSwapped && retry > 0) {
        uaSwapped = true;
        continue;
      }
      if (!P.isRetryable(e) || attempt >= retry) throw e;
    }
  }
  throw lastErr || new Error('请求失败');
}

/**
 * 用浏览器内核渲染取页（v1.17.1）。
 * 主进程没注入 renderer 时明确报错，而不是静默回落到 HTTP ——
 * 回落会得到一个「200 但空壳」的页面，上层只会报「规则没抽到节点」，
 * 用户根本不知道是 webView 没生效。
 */
async function fetchRendered(url, opts = {}) {
  if (!render) throw new Error('当前环境不支持 WebView 加载（渲染器未初始化）');
  const html = await render(url, {
    headers: P.buildHeaders(Object.assign({}, opts.headers), opts.sourceURL || url),
    timeout: opts.timeout || 30000,
    wait: opts.wait || 0,
  });
  return String(html || '');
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
 * 会话预热（v1.17.1）。
 *
 * 直接对应 XIU2/Yuedu #44 那个经典现象：
 * 「第一次搜索必然获取目录失败，重进 App 就好了」。
 *
 * 根因不是规则，而是**首次请求没有会话上下文**：一上来就请求
 * `/book/123/` 或搜索接口，站点没有发过任何 cookie，缺 Referer、
 * 缺 CF 的 __cf_bm、缺「已读过首页」的会话标记，反爬中间件判成机器流量，
 * 返回 200 但正文是空壳。第二次进 App 时 cookie 已经落盘，于是就好了。
 *
 * 做法：每个 host 第一次抓页前先 GET 一次站点根，把 Set-Cookie 记住。
 * 主进程的 net.fetch 走 Chromium 网络栈，cookie 由 session 自动管理，
 * 所以这里主要是**建立会话**（让站点发一次 cookie + 记录访问痕迹），
 * 顺带拿到 Set-Cookie 供不支持 cookie jar 的场景手动带。
 *
 * 每个 host 只预热一次，失败不影响主流程（很多站点不需要预热）。
 */
const warmedHosts = new Map();
let warmupCookieOf = new Map();

/** 预热标记 / cookie 的清理（测试与「换源重试」时用） */
function resetWarmup() {
  warmedHosts.clear();
  warmupCookieOf = new Map();
}

async function warmup(origin, opts = {}) {
  if (!origin) return '';
  if (warmedHosts.has(origin)) return warmupCookieOf.get(origin) || '';
  /* 先登记再请求：并发场景下同一个 host 只预热一次，后来的直接跳过 */
  warmedHosts.set(origin, Date.now());
  let cookie = '';
  try {
    const res = await net(origin + '/', {
      method: 'GET',
      headers: P.buildHeaders({}, origin),
      timeout: Math.min(8000, opts.timeout || 8000),
    });
    const sc = res && res.headers && (res.headers['set-cookie'] || res.headers['Set-Cookie']);
    if (sc) {
      const arr = Array.isArray(sc) ? sc : [String(sc)];
      cookie = arr.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ');
      warmupCookieOf.set(origin, cookie);
    }
  } catch (_) {
    /* 预热失败没关系，正式请求还会跑；不能因为首页挂了就把整个抓取判死 */
  }
  return cookie;
}

/**
 * 构造 Legado JS 规则的环境（v1.19.1）。
 *
 * 真实书源（大灰狼等聚合源）的 searchUrl / 字段规则会调用
 * `source.getVariable()`、`cookie.getCookie(host)`，并依赖顶层 jsLib。
 * 这些值在登录成功后由 `legado-runtime` 产出、存在 `source.auth` 上：
 *   auth.variable  书源变量（JSON 串，如 {"server":"https://v5.…"}）
 *   auth.cookies   per-host cookie 罐（host → "a=1; b=2"）
 *   auth.loginInfo 登录表单的键值（含「密钥」）
 */
function legadoEnvOf(source, extra) {
  const auth = (source && source.auth) || {};
  const st = (source && source.__legadoState) || {};
  /* 变量取值顺序：本次会话的实时值 → auth（登录写下的）→ 书源自带 variable */
  const varRaw = st.variable != null ? st.variable
    : (auth.variable != null ? auth.variable : (source && source.variable));
  const legado = {
    jsLib: String((source && source.jsLib) || ''),
    cookies: st.cookies || auth.cookies || null,
    variable: String(varRaw == null ? '' : varRaw),
    loginInfo: (() => {
      const v = st.loginInfo != null ? st.loginInfo : auth.loginInfo;
      return v ? (typeof v === 'string' ? v : JSON.stringify(v)) : '';
    })(),
    loginUi: (source && source.login && source.login.ui) || '',
    key: (source && (source.id || source.url || source.name)) || 'src',
    ua: '',
  };
  return Object.assign({ baseUrl: '', key: '', page: 1 }, extra || {}, { legado });
}

/* ====================== v1.19.1：JS 规则异步求值层 ======================
 *
 * 大灰狼这类聚合源的规则几乎全是 JS，且 JS 里直接 `java.ajax(...)` 发同步 HTTP：
 *   ruleBookInfo.init   → 拿 data: 载荷里的 book_id，POST /detail
 *   ruleToc.chapterList → POST /catalog，`java.put('book_id', …)` 写进共享表
 *   ruleToc.chapterUrl  → `java.get('book_id')` 读出来拼下一段 data: 载荷
 *   ruleContent.content → POST /content
 *
 * 同步 HTTP 只能放进 worker 里做（见 lib/legado-eval-worker.js），
 * 所以这里提供一组 `*Async` 抽取函数：规则是 JS 就交给 worker 求值，
 * 不是 JS 就原地走 extract 的同步实现（零开销）。
 * 一次抓取（详情 → 目录 → 正文）共用一个会话，kv / cookie 罐 / variable 在会话内共享。
 */

let _legadoEval = null;
function legadoEvalMod() {
  if (!_legadoEval) _legadoEval = require('./legado-eval');
  return _legadoEval;
}

/** 规则里是否含 JS（`<js>` / `@js:` / 模板里的 `{{@js:…}}`） */
function ruleHasJs(rule) {
  const s = String(rule || '');
  if (!s) return false;
  if (J.isJsRule(s.trim())) return true;
  if (s.includes('</js>')) return true;
  if (/\{\{[\s\S]*?@js\s*:/.test(s)) return true;
  return false;
}

/**
 * 一次抓取会话：串起 worker 与 source.auth 之间的 kv / variable / cookies。
 *
 * v1.19.1 的难点在于「状态要在规则之间传」：
 *   ruleToc.chapterList 里 `java.put('book_id', …)` → ruleToc.chapterUrl 里 `java.get('book_id')`
 *   规则里 `setArguments('server', …)` 改了 variable → 下一条规则 / 下一次请求要用新值
 * 所以这个对象同时持有：
 *   · state.kv        —— java.put/java.get 的共享表（主线程同步求值与 worker 都要看到同一份）
 *   · state.variable  —— 书源变量
 *   · state.cookies   —— per-host cookie 罐
 *   · state.loginInfo —— 登录表单键值
 * 每次求值（不管走主线程还是 worker）结束后都把变化吸收回 state 与 source.auth。
 */
/**
 * 把一次规则求值的回包写回书源对象（auth + __legadoState）。
 * 供 evalUrlRule 的临时会话与 makeLegadoRun.absorb 共用。
 */
function applyLegadoState(source, r) {
  if (!source || typeof source !== 'object' || !r) return;
  const st = Object.assign(
    { variable: '', cookies: {}, loginInfo: '', kv: {} },
    source.__legadoState || {}
  );
  if (r.variable != null) st.variable = String(r.variable);
  if (r.loginInfo != null) st.loginInfo = String(r.loginInfo);
  if (r.cookies && typeof r.cookies === 'object') st.cookies = Object.assign({}, st.cookies, r.cookies);
  if (r.kv && typeof r.kv === 'object') st.kv = Object.assign({}, st.kv, r.kv);
  source.__legadoState = st;
  if (source.auth && typeof source.auth === 'object') {
    if (st.variable !== source.auth.variable) source.auth.variable = st.variable;
    if (st.loginInfo !== source.auth.loginInfo) source.auth.loginInfo = st.loginInfo;
    source.auth.cookies = Object.assign({}, source.auth.cookies || {}, st.cookies);
  }
  return st;
}

function makeLegadoRun(source) {
  const auth = (source && source.auth) || (source && source.__legadoState) || {};
  const state = {
    variable: String(auth.variable == null ? '' : auth.variable),
    cookies: Object.assign({}, auth.cookies || {}),
    loginInfo: auth.loginInfo ? (typeof auth.loginInfo === 'string' ? auth.loginInfo : JSON.stringify(auth.loginInfo)) : '',
    kv: Object.assign({}, (source && source.__legadoState && source.__legadoState.kv) || {}),
  };
  let session = null;
  let closed = false;

  /** 当前状态下的 Legado 环境（每次取都带最新的 variable/cookies/kv） */
  const envOf = (extra) => {
    const base = legadoEnvOf(source, extra);
    base.legado = Object.assign({}, base.legado, {
      variable: state.variable,
      cookies: state.cookies,
      loginInfo: state.loginInfo,
      kv: Object.assign({}, state.kv),
    });
    return base;
  };

  /** 把一次求值的回包吸收回 state 与 source.auth */
  const absorb = (r) => {
    if (!r) return;
    if (r.variable != null) state.variable = String(r.variable);
    if (r.loginInfo != null) state.loginInfo = String(r.loginInfo);
    if (r.cookies && typeof r.cookies === 'object') {
      for (const h of Object.keys(r.cookies)) state.cookies[h] = String(r.cookies[h]);
    }
    if (r.kv && typeof r.kv === 'object') {
      for (const k of Object.keys(r.kv)) state.kv[k] = r.kv[k] == null ? '' : String(r.kv[k]);
    }
    /* 回写 source.auth：下次请求（以及下一次 IPC）才能用上新的登录态/线路 */
    if (source && typeof source === 'object') {
      if (source.auth && typeof source.auth === 'object') {
        if (state.variable !== source.auth.variable) source.auth.variable = state.variable;
        if (state.loginInfo !== source.auth.loginInfo) source.auth.loginInfo = state.loginInfo;
        source.auth.cookies = Object.assign({}, source.auth.cookies || {}, state.cookies);
      }
      /* kv（java.put/get）挂到书源对象上：详情→目录→正文是三次独立 IPC，
         只有挂在同一个 source 对象上，chapterUrl 才读得到 chapterList 写的 book_id */
      source.__legadoState = {
        variable: state.variable, cookies: state.cookies,
        loginInfo: state.loginInfo, kv: Object.assign({}, state.kv),
      };
    }
  };

  /** 走 worker 执行一条规则（含同步 java.ajax） */
  const run = (task) => {
    if (!session) {
      session = legadoEvalMod().createSession(Object.assign({}, envOf().legado, { key: (source && (source.id || source.url || source.name)) || 'src' }));
    }
    return session.run(task).then((r) => { absorb(r); return r; });
  };

  const close = () => {
    if (session && !closed) {
      closed = true;
      try { session.close(); } catch (_) { /* 忽略 */ }
    }
  };
  return { run, close, state, envOf, absorb };
}

/**
 * 异步抽取单个值（规则是 JS 时走 worker）。
 * 非 JS 规则直接走 X.pick，行为与老实现完全一致。
 *
 * 两级执行：
 *   1. 先在主线程同步试跑（vm，无 HTTP）—— 绝大多数 JS 字段规则只做字符串处理，
 *      这一步几毫秒就完事，不用为每条规则都开 worker；
 *   2. 一旦发现脚本调过 `java.ajax`（needsAjax）或同步求值失败，再升级到 worker
 *      里重跑（worker 内用嵌套 worker + Atomics.wait 做同步 HTTP）。
 * @returns {Promise<string>}
 */
async function pickAsync(body, rule, baseUrl, env, ses) {
  const r0 = String(rule || '');
  if (!r0 || !ruleHasJs(r0)) return X.pick(body, r0, baseUrl, env).trim();
  const sp = J.splitJsTail(r0);
  /* 给 worker 的 result 传原始字符串：worker 里的 toResult 会自己装成
     「String 壳 + 属性」，结构化克隆传不了带附加属性的 String 对象 */
  const rawResult = (body && typeof body === 'object' && !body.tag) ? body : String(body == null ? '' : body);
  const resIn = (body && typeof body === 'object' && !body.tag) ? body : X.jsResult(body);
  const liveEnv = (ses && ses.envOf)
    ? ses.envOf({ baseUrl: baseUrl || '', key: (env && env.key) || '', page: (env && env.page) || 1 })
    : Object.assign({ baseUrl: baseUrl || '' }, env || {});
  const sr = J.runJsStateful(r0, resIn, liveEnv);
  if (sr.ok && !sr.needsAjax) {
    if (ses && ses.absorb) ses.absorb(sr);
    const v = String(sr.value == null ? '' : sr.value);
    const mid = sp.tail ? X.applyTail(v, sp.tail) : v;
    return String(mid == null ? '' : mid).trim();
  }
  if (!ses || typeof ses.run !== 'function') {
    /* 没有 worker 可用（测试 / 纯同步场景）：退回同步结果，至少不炸 */
    const v = String(sr.value == null ? '' : sr.value);
    const mid = sp.tail ? X.applyTail(v, sp.tail) : v;
    return String(mid == null ? '' : mid).trim();
  }
  const wr = await ses.run({
    code: sp.code,
    tail: sp.tail || '',
    result: rawResult,
    baseUrl: baseUrl || '',
    key: (env && env.key) || '',
    page: (env && env.page) || 1,
    book: (env && env.book) || null,
  });
  if (!wr || !wr.ok) return '';
  return String(wr.value == null ? '' : wr.value).trim();
}

/**
 * 异步解析列表节点（规则是 JS 时走 worker，如 `ruleToc.chapterList` 的
 * `<js>…java.ajax(catalog)…</js>$.data`）。
 * @returns {Promise<{nodes:Array, json:*}>}
 */
async function nodesOfAsync(body, rule, env, ses) {
  const r0 = String(rule || '');
  if (!r0 || !ses || !ruleHasJs(r0)) return X.nodesOf(body, r0, env);
  const s = r0.trim();
  const sp = J.splitJsTail(s);
  const res = await ses.run({
    code: sp.code,
    tail: '',
    result: (body && typeof body === 'object' && !body.tag) ? body : String(body == null ? '' : body),
    baseUrl: (env && env.baseUrl) || '',
    key: (env && env.key) || '',
    page: (env && env.page) || 1,
    book: (env && env.book) || null,
  });
  if (!res || !res.ok) return { nodes: [], json: null };
  const mid = String(res.value == null ? '' : res.value);
  if (sp.tail) return X.nodesOf(mid, sp.tail, env);
  /* 纯 JS 列表规则：与 X.nodesOf 的纯 JS 分支同语义（JSON 数组 / 含数组的对象 / HTML） */
  const t = mid.trim();
  if (!t) return { nodes: [], json: null };
  if (/^[\[{]/.test(t)) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j)) return { nodes: [], json: j.length ? j : null };
      if (j && typeof j === 'object') {
        const arr = Object.values(j).find((v) => Array.isArray(v));
        return { nodes: [], json: arr && arr.length ? arr : null };
      }
    } catch (_) { /* 按 HTML 处理 */ }
  }
  return X.nodesOf(t, 'css:body', env);
}

/**
 * 执行「取页型」JS 规则（ruleBookInfo.init / ruleToc.chapterList / ruleContent.content）。
 * 这类规则用 java.ajax 自己把页面/接口拉回来，请求地址就是它们的「入参」：
 *   · `data:;base64,…` 协议：把载荷当 result、完整 data URL 当 baseUrl（脚本自己判断）
 *   · 普通地址：把地址当 baseUrl，result 传空串
 * @returns {Promise<{ok:boolean, body:string, error:string}>}
 */
async function runFetchRule(rule, targetUrl, env, ses, opts = {}) {
  const s = String(rule || '').trim();
  if (!s || !J.isJsRule(s)) return { ok: false, body: '', error: 'not-js' };
  const sp = J.splitJsTail(s);
  let result = '';
  let baseUrl = String(targetUrl || '');
  if (/^data:/i.test(baseUrl)) {
    result = dataUrlPayload(baseUrl);
  } else if (opts.result != null) {
    result = opts.result;
  }
  const res = await ses.run({
    code: sp.code,
    tail: '',
    result,
    baseUrl,
    key: (env && env.key) || '',
    page: (env && env.page) || 1,
    book: (env && env.book) || null,
  });
  if (!res || !res.ok) {
    return { ok: false, body: '', error: (res && res.error) || '规则执行失败' };
  }
  let body = String(res.value == null ? '' : res.value);
  if (sp.tail) body = X.applyTail(body, sp.tail);
  return { ok: true, body, error: '' };
}

/** `data:;base64,<b64>,{"type":"qingtian"}` → 去掉 `,{…}` 后缀后的 base64 载荷 */
function dataUrlPayload(u) {
  const s = String(u || '');
  const m = /^data:[^,]*,\s*([\s\S]*)$/i.exec(s);
  if (!m) return '';
  let p = m[1];
  const i = p.indexOf(',{');
  if (i >= 0) p = p.slice(0, i);
  return p.trim();
}

/** 判断一个地址是不是 Legado 的 data: 载荷（不发 HTTP，交给规则自己解） */
function isDataUrl(u) {
  return /^data:/i.test(String(u || '').trim());
}

/**
 * 对「地址规则」求值（v1.19.1）。
 *
 * Legado 的 searchUrl / ruleBookInfo.init 等允许写成 `<js>…</js>`，
 * 脚本返回的才是真正的请求地址（往往还带一段 `,{...}` 请求选项）。
 * 老实现把它当普通 URL 模板直接拼接，结果请求的是一个以 `<js>` 开头的
 * 非法地址 → 搜索必然 0 结果 —— 这就是「书源登录后仍搜不出书」的根因。
 *
 * 求值先走主线程（无 HTTP，毫秒级）；一旦脚本里调了 `java.ajax`
 * （needsAjax），升级到 worker 里重跑。
 *
 * @returns {Promise<{url:string, options:object|null, variable?:string, error?:string}>}
 */
async function evalUrlRule(source, tpl, vars) {
  const s = String(tpl == null ? '' : tpl);
  if (!J.isJsRule(s.trim())) return { url: s, options: null };
  const env = legadoEnvOf(source, {
    baseUrl: (vars && vars.baseUrl) || (source && source.url) || '',
    key: (vars && (vars.key != null ? vars.key : vars.keyword)) || '',
    page: (vars && vars.page) || 1,
  });
  /* Legado 的 JS 地址规则拿不到 result，传空串 */
  let r = J.runJsStateful(s.trim(), '', env);
  if (r.needsAjax) {
    const ses = legadoEvalMod().createSession(env.legado);
    try {
      const wr = await ses.run({
        code: J.splitJsTail(s.trim()).code,
        tail: '',
        result: '',
        baseUrl: env.baseUrl || '',
        key: env.key || '',
        page: env.page || 1,
      });
      if (wr && wr.ok) {
        r = { value: wr.value, ok: true, error: '', variable: wr.variable, toasts: wr.toasts || [] };
        applyLegadoState(source, wr);
      } else {
        r = { value: '', ok: false, error: (wr && wr.error) || '脚本执行失败', variable: wr && wr.variable, toasts: [] };
      }
    } finally {
      ses.close();
    }
  }
  const raw = String(r.value == null ? '' : r.value).trim();
  const out = { url: raw, options: null, variable: r.variable, jsError: r.ok ? '' : r.error, toasts: r.toasts };
  if (!raw) return out;
  /* 脚本返回的地址后面可能跟 Legado 的 `,{...}` 请求选项段 */
  const sp = splitLegadoOptions(raw);
  if (sp.options) {
    out.url = sp.url;
    out.options = sp.options;
  }
  return out;
}

/**
 * 拆 Legado 运行时产生的 `,{...}` 请求选项段。
 * 只认「最后一个 ,{ 起、以 } 收尾、且能解析成对象」的写法 ——
 * 地址正文里的逗号（`/search?ids=1,2`）不会被误切。
 */
function splitLegadoOptions(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || !s.endsWith('}')) return { url: s, options: null };
  const at = s.lastIndexOf(',{');
  if (at < 0) return { url: s, options: null };
  const tail = s.slice(at + 1).trim();
  const opt = parseLooseJson(tail);
  if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return { url: s, options: null };
  return { url: s.slice(0, at).trim(), options: opt };
}

/**
 * 把运行时选项（Legado 风格：headers 可以是对象或 JSON 串、body 可以是对象）
 * 折进请求配置。运行时选项优先级高于书源级 header（脚本自己算出来的
 * cookie 就是最新的登录态），但低于 `##{...}` 选项段里显式写的东西。
 */
function mergeRuntimeOptions(rule, method0, headers0) {
  const o = (rule && rule.__rtOpts) || null;
  let method = method0;
  const headers = Object.assign({}, headers0 || {});
  let body = null;
  if (o) {
    if (o.method) method = String(o.method).toUpperCase();
    let h = o.headers;
    if (typeof h === 'string') {
      try { h = JSON.parse(h); } catch (_) { h = null; }
    }
    if (h && typeof h === 'object') {
      for (const k of Object.keys(h)) {
        if (h[k] == null) continue;
        headers[k] = String(h[k]);
      }
    }
    if (o.body != null) body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  }
  return { method, headers, body };
}

/**
 * 按书源声明发起一次请求，返回正文。
 * GET 走 URL 模板，POST 走 body 模板（contentType 缺省表单）。
 *
 * v1.17.1 在这条链路上加了四层：
 *   1. 规则末尾 `##{...}` 选项段（webView / ua / referer / retry / timeout / wait）
 *   2. 首次请求前预热会话（解决「第一次拉目录必失败」）
 *   3. webView 走私进程隐藏窗口渲染，其余走带重试的 HTTP
 *   4. 拿到正文后做空壳判定，命中就抛可读的错误，而不是把空壳丢给抽取器
 */
async function request(source, rule0, vars, fallbackUrl) {
  /* 规则里可能带 `##{"webView":true}` 之类选项段，先切出来 */
  const { body: ruleBody, opts: rawOpts } = P.splitRuleOptions(rule0.url || fallbackUrl || '');
  const rule = Object.assign({}, rule0);
  if (rule.url) rule.url = ruleBody;
  /* url 缺失时 fallbackUrl 本身就是地址，不受选项段影响 */
  const tpl = rule.url || fallbackUrl;
  if (!tpl) throw new Error('该书源未配置请求地址');

  /* 其余规则字段（content/localName…）也可能带选项段，逐个剥一遍 */
  const extraOpts = {};
  for (const k of ['content', 'list', 'name', 'link', 'tocUrl', 'nextTocUrl']) {
    if (typeof rule[k] === 'string' && rule[k].includes('##{')) {
      const r = P.splitRuleOptions(rule[k]);
      rule[k] = r.body;
      if (r.opts) Object.assign(extraOpts, r.opts);
    }
  }
  const ropts = P.normRuleOptions(rawOpts) || {};
  const opts2 = P.normRuleOptions(Object.assign({}, extraOpts, ropts)) || {};

  /*
   * v1.19.1（#1）：JS 地址规则求值。
   *
   * Legado 的 `searchUrl` / `ruleBookInfo.init` 等可以写成 `<js>…</js>`，
   * 脚本返回的才是真正的地址，且往往附带 `,{...}` 请求选项
   * （例如把登录后的 qttoken 放进 headers.cookie 里）。
   * 老实现把整段 `<js>` 文本当 URL 模板拼，请求的是一个以 `<js>` 开头的
   * 非法地址 —— 这就是「书源登录后仍搜不出书」的直接原因。
   *
   * 求值后：脚本里 `source.setVariable()` 改过的变量就地回写到
   * `source.auth.variable`（线路故障自动切换服务器要靠它下次生效）。
   */
  let rtOpts = null;
  let evalTarget = String(tpl);
  if (J.isJsRule(evalTarget.trim())) {
    const ev = await evalUrlRule(source, evalTarget, vars || {});
    if (ev.jsError) {
      const err = new Error('书源地址规则的脚本执行失败：' + ev.jsError);
      err.__jsRule = true;
      throw err;
    }
    if (!ev.url) {
      const err = new Error('书源地址规则的脚本没有返回地址');
      err.__jsRule = true;
      throw err;
    }
    evalTarget = ev.url;
    rtOpts = ev.options || null;
    if (ev.variable != null && source && source.auth && typeof source.auth === 'object'
      && ev.variable !== source.auth.variable) {
      source.auth.variable = ev.variable;
    }
  }

  /*
   * v1.19.1：`data:;base64,…` 载荷协议（大灰狼等聚合源用它把参数从
   * 搜索结果带到详情/目录/正文）。它不是可请求的地址 —— 遇到时不发 HTTP，
   * 把整串原样返回，由 fetchDetail/fetchToc/fetchChapter 里的 JS 规则自己解包。
   */
  if (isDataUrl(evalTarget)) return evalTarget;

  let method = String(rule.method || 'GET').toUpperCase();
  /* 脚本返回的地址可能带 `,{...}` 选项段；模板形式的地址也允许（少数书源这么写） */
  if (!rtOpts) {
    const sp = splitLegadoOptions(evalTarget);
    if (sp.options) { evalTarget = sp.url; rtOpts = sp.options; }
  }
  const target = joinUrl(source.url, fillTpl(evalTarget, vars));

  /* 请求头：书源级 header 已由 normalizeSource 并进来，这里再叠选项段的 */
  let headers = Object.assign({}, rule.headers || {});
  if (opts2.ua) headers['User-Agent'] = P.pickUA(opts2.ua);
  if (opts2.referer) headers['Referer'] = opts2.referer;
  /*
   * v1.19.0（#1）：登录态 Cookie 注入。
   *
   * 用户在书源「登录验证」面板里验证成功后，拿到的 Cookie 存在
   * `source.auth.cookie` 上。但搜索 / 详情 / 目录 / 正文四段请求规则里
   * 都没有这个字段，于是「需要登录才返回结果」的站点，登录之后再去搜索
   * 依旧是 0 结果 —— 用户的直观感受就是「登录了也搜不出书」。
   *
   * 这四段请求全都经过本函数，所以在这里统一把登录 Cookie 作为**默认**
   * Cookie 注入：优先级低于规则里显式写的 cookie（rule.cookie / 选项段
   * cookie 仍可覆盖），但高于匿名预热拿到的 Cookie —— 带着身份的
   * Cookie 永远比没登录的 warmup Cookie 更该用。token 若存在也顺带带上，
   * 供需要鉴权头的站点使用。
   *
   * v1.19.1：脚本自带的 `,{headers:{cookie:…}}` 选项段优先级最高 ——
   * 那是脚本按当前 host 从 cookie 罐里现取出来的，比把多 host 拼成一串
   * 的 auth.cookie 准确（多 host 拼接会让服务端看到重复的 qttoken）。
   */
  const auth = (source && source.auth && source.auth.loggedIn) ? source.auth : null;
  const authCookie = auth ? String(auth.cookie || '').trim() : '';
  if (authCookie) headers['Cookie'] = authCookie;
  if (auth && auth.token && !headers['Authorization'] && !headers['authorization']) {
    headers['Authorization'] = String(auth.token).trim();
  }
  if (rule.cookie) headers['Cookie'] = rule.cookie;
  if (opts2.cookie) headers['Cookie'] = opts2.cookie;

  /* 运行时选项（来自 JS 地址规则）叠在最上层：method / headers / body */
  if (rtOpts) {
    const m = mergeRuntimeOptions({ __rtOpts: rtOpts }, method, headers);
    method = m.method;
    headers = m.headers;
    if (m.body != null) rule.__rtBody = m.body;
  }

  const timeout = opts2.timeout || rule.timeout || 20000;
  const origin = (() => { try { return new URL(target).origin; } catch (_) { return ''; } })();
  const wantWarm = opts2.warmup !== false && origin;
  const needCookie = Object.keys(headers).every((k) => !/^cookie$/i.test(k));

  /* ---- 路线 A：浏览器渲染 ---- */
  if (opts2.webView) {
    /*
     * webView 也预热，但目的不同：渲染窗口和 net.fetch 共享 session，
     * 预热过 cookie 的站点在渲染时不会立刻弹验证。
     */
    if (wantWarm) await warmup(origin, { timeout });
    const html = await fetchRendered(target, {
      headers, sourceURL: source.url, timeout: Math.max(timeout, 30000), wait: opts2.wait,
    });
    const chk = P.isShellPage(html, { minLen: 300 });
    if (chk.shell) {
      const err = new Error(`WebView 渲染后仍拿到反爬页：${chk.reason}。` +
        '可尝试在规则里加 "wait" 延长渲染等待，或改用手机版入口。');
      err.__shell = true;
      throw err;
    }
    return html;
  }

  /* ---- 路线 B：普通 HTTP（带预热 + 重试） ---- */
  if (wantWarm && needCookie) {
    const c = await warmup(origin, { timeout });
    if (c) headers['Cookie'] = c;
  }

  const reqOpts = { method, headers, timeout, sourceURL: source.url, ua: opts2.ua };
  reqOpts.retry = opts2.retry == null ? (Number(rule.retry) || 2) : opts2.retry;
  if (method === 'POST') {
    const ct = rule.contentType || 'application/x-www-form-urlencoded';
    reqOpts.headers = Object.assign({}, headers, { 'Content-Type': ct });
    // 只有声明了 body 模板才发 body；否则 POST 一个空体（详情/目录页偶见这种写法）
    // v1.19.1：JS 地址规则返回的 `` ,{body:…} `` 选项段优先于 rule.body
    reqOpts.body = rule.__rtBody != null
      ? String(rule.__rtBody)
      : (rule.body ? fillTpl(rule.body, vars) : '');
  }
  if (rule.charset) reqOpts.charset = rule.charset;
  else if (source.charset) reqOpts.charset = source.charset;   // 书源级 charset 兜底

  const body = await fetchText(target, reqOpts);

  /*
   * 空壳判定放最后：拿到 200 不代表拿到页面。
   * 命中时抛带 __shell 标记的错误，调用方可以据此提示「该站开了反爬验证，
   * 请在书源规则末尾加 ##{"webView":true}」，而不是笼统说「规则失效」。
   *
   * v1.17.1：这一层**只看反爬特征，不看长度**（minLen: 0）。
   * 长度阈值放在目录/正文层 —— 那里才知道这个页面「本该有多少东西」。
   * 放在这里会误伤短页面：登录页、空搜索结果页都只有几十字节，
   * 但它们是**有意义**的页面，应该由上层报出「需要登录」「没有结果」，
   * 而不是被这里抢先说成「疑似反爬」。
   */
  const chk = P.isShellPage(body, { minLen: 0 });
  if (chk.shell) {
    const err = new Error(`${chk.reason}。该站可能需要浏览器渲染，` +
      '可在目录/搜索规则末尾加 ##{"webView":true} 后重试。');
    err.__shell = true;
    err.challenge = !!chk.challenge;
    throw err;
  }
  return body;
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
      /*
       * v1.18.0（#2）：Legado 书源把公共函数放在顶层 `jsLib`，登录脚本
       * （loginUrl）会直接调用里面的 getArguments / host 等，不预载就报
       * ReferenceError。以前这里把它整段丢掉了，登录脚本永远跑不通。
       */
      if (s.jsLib) out.jsLib = String(s.jsLib);
      if (s.loginUi && !out.login.ui) out.login.ui = s.loginUi;
      /*
       * v1.19.1（#1）：Legado 书源顶层的 `variable`（书源变量，如
       * {"server":"https://v5…","sources":"全部"}）以前整段丢掉。
       * 登录脚本 `setArgument('server', …)` 写下的线路就存在这里，
       * 丢了它下次打开书源 `getArguments(source.getVariable(), 'server')`
       * 只能拿到默认值 —— 登录选过的线路/搜索源白选了。
       */
      if (s.variable != null && s.variable !== '') {
        out.variable = typeof s.variable === 'string' ? s.variable : JSON.stringify(s.variable);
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

/** 归一化一条搜索结果（异步版：字段规则可能是带 java.ajax 的 JS） */
async function makeItemAsync(source, node, baseUrl, kw, mode, run) {
  const rule = source.search || {};
  /*
   * v1.19.1：JS 字段规则要能拿到书源的 Legado 环境（jsLib / variable / cookies）。
   * 以前只传 baseUrl，脚本里 `getArguments(source.getVariable(), …)` 必然
   * ReferenceError，于是 bookUrl 这类用 JS 拼出来的地址全部为空。
   */
  const env = legadoEnvOf(source, { baseUrl: baseUrl || '' });
  const pick = (r, dflt) => pickAsync(node, r || dflt, baseUrl, env, run);
  const name = await pick(rule.name, 'a@text');
  if (!name) return null;
  const link = abs(await pick(rule.link, 'a@href'), baseUrl);
  const item = {
    name,
    author: await pick(rule.author, ''),
    cover: abs(await pick(rule.cover, 'img@src'), baseUrl),
    intro: await pick(rule.intro, ''),
    kind: await pick(rule.kind, ''),
    lastChapter: await pick(rule.lastChapter, ''),
    status: await pick(rule.status, ''),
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

/** 归一化一条搜索结果（同步版，保留给不需要异步的调用方 / 测试） */
function makeItem(source, node, baseUrl, kw, mode) {
  const rule = source.search || {};
  const env = legadoEnvOf(source, { baseUrl: baseUrl || '' });
  const pick = (r, dflt) => X.pick(node, r || dflt, baseUrl, env).trim();
  const name = pick(rule.name, 'a@text');
  if (!name) return null;
  const link = abs(pick(rule.link, 'a@href'), baseUrl);
  const item = {
    name,
    author: pick(rule.author, ''),
    cover: abs(pick(rule.cover, 'img@src'), baseUrl),
    intro: pick(rule.intro, ''),
    kind: pick(rule.kind, ''),
    lastChapter: pick(rule.lastChapter, ''),
    status: pick(rule.status, ''),
    link: link || baseUrl,
    sourceName: source.name,
    sourceUrl: source.url,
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
  let listRule = rule.list || rule.bookList || '';
  /* v1.17.1：列表规则也可能带 `##{"webView":true}`，匹配前必须剥掉选项段 */
  if (String(listRule).includes('##{')) listRule = P.splitRuleOptions(listRule).body;
  if (!listRule) {
    throw new Error('该书源未配置列表规则（ruleSearch.bookList / search.list）');
  }

  const env = legadoEnvOf(source, { baseUrl: source.url || '' });
  const needRun = ruleHasJs(listRule)
    || ['name', 'author', 'cover', 'intro', 'kind', 'lastChapter', 'status', 'link']
      .some((k) => ruleHasJs(rule[k]));
  const run = needRun ? makeLegadoRun(source) : null;
  try {
    const { nodes, json } = await nodesOfAsync(body, listRule, env, run);
    const out = [];

    if (json) {
      // JSON 接口：列表项是对象，字段规则按 JSONPath/正则抽取
      for (const obj of json) {
        const txt = typeof obj === 'object' ? JSON.stringify(obj) : String(obj);
        const item = await makeItemAsync(source, txt, source.url, keyword, mode, run);
        if (item) out.push(item);
      }
    } else {
      for (const node of nodes) {
        const item = await makeItemAsync(source, node, source.url, keyword, mode, run);
        if (item) out.push(item);
      }
    }
    return out;
  } finally {
    if (run) run.close();
  }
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
  const run = makeLegadoRun(source);
  try {
    /*
     * v1.19.1：取详情内容。
     *   · `data:;base64,…` 载荷：不发 HTTP，把载荷当 result 交给 init 脚本
     *   · 普通地址：先抓页，再按 Legado 语义把页内容当 result 交给 init 脚本
     *     （init 是「详情页初始化规则」，其返回值替换后续字段规则的输入）
     */
    let body;
    let page = '';
    if (isDataUrl(bookUrl)) {
      page = '';
    } else {
      page = await request(source, rule, {}, bookUrl);
    }
    const env = run.envOf({ baseUrl: bookUrl || '' });
    if (J.isJsRule(String(rule.init || '').trim())) {
      const target = isDataUrl(bookUrl) ? dataUrlPayload(bookUrl) : page;
      const r = await runFetchRule(rule.init, bookUrl, env, run, { result: target });
      if (!r.ok) throw new Error('书源详情初始化规则执行失败：' + r.error);
      body = r.body;
    } else {
      body = isDataUrl(bookUrl) ? dataUrlPayload(bookUrl) : page;
    }
    const base = bookUrl;

    /*
     * tocUrl 是「规则」不是「地址」：常见写法有
     *   id.maininfo@tag.a.-1@href    取详情页里「查看目录」那个链接
     *   @js:result.replace('/book/','/list/')
     *   直接一个模板 /book/{{id}}/  之类
     * 所以必须走 pick 解析，不能当字符串拼。空规则时回落到详情页地址。
     * v1.19.1：tocUrl 也可能是 `<js>…` 拼出下一段 `data:;base64,…` 载荷。
     */
    let tocUrl = '';
    try {
      const t = String(rule.tocUrl || '').trim();
      if (t) tocUrl = await pickAsync(body, t, base, env, run);
    } catch (_) { tocUrl = ''; }

    /*
     * v1.17.1：og: meta 兜底。
     *
     * 视图元素（h1 / .author）随站点改版就变，而 og:novel:* 是站点为了
     * 搜索结果好看才加的，站长改版时基本不动。所以「选择器抽不到」时
     * 先用 meta 补，而不是直接给空值 —— 这是很多详情页「书名空白、
     * 作者空白」的真正原因（选择器其实没错，只是那个节点在移动版里被删了）。
     *
     * 顺序：书源规则 > og: meta > 硬编码兜底。
     */
    const meta = P.pickMeta(body);
    const firstOf = (a, b) => {
      const x = String(a == null ? '' : a).trim();
      return x || String(b == null ? '' : b).trim();
    };

    const name = firstOf(await pickAsync(body, rule.name || 'h1@text', base, env, run), meta.name);
    /* og:novel:read_url 常常就是目录页，比 tocUrl 规则更可靠 */
    if (!tocUrl && meta.link) {
      try { tocUrl = abs(meta.link, base); } catch (_) { tocUrl = ''; }
    }
    if (!tocUrl) tocUrl = bookUrl;

    return {
      name,
      author: firstOf(await pickAsync(body, rule.author || '', base, env, run), meta.author),
      cover: firstOf(await pickAsync(body, rule.cover || 'img@src', base, env, run), meta.cover),
      intro: firstOf(await pickAsync(body, rule.intro || '', base, env, run), meta.intro),
      status: firstOf(await pickAsync(body, rule.status || '', base, env, run), meta.status),
      wordCount: (await pickAsync(body, rule.wordCount || '', base, env, run)).trim(),
      updateTime: firstOf(await pickAsync(body, rule.updateTime || '', base, env, run), meta.updateTime),
      lastChapter: firstOf(await pickAsync(body, rule.lastChapter || '', base, env, run), meta.lastChapter),
      /* v1.16.0（#3）：真正的目录页地址；缺省时等于详情页 */
      tocUrl,
      link: bookUrl,
    };
  } finally {
    run.close();
  }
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

/**
 * v1.19.2（#2）：目录兜底/抽取时的「预览块」剔除。
 *
 * 中文小说站的详情页/目录页顶部常先摆一块「最新章节」预览（3~12 条，倒序），
 * 下面才是从第 1 章开始的完整目录，两段用的是**同一个容器类名**
 * （第一版主详情页两段都是 `.chapter-list li`，各是一个 `ul.list`）。
 * 以前把两段照单全收再按 url|title 去重，预览里的 06/05/04 排在前面，
 * 去重后目录顺序变成 `06,05,04,01,02,03` —— 第一章不在开头、上一章/下一章乱跳。
 *
 * 判据：按父容器分组，如果某一组的链接/文本集合是另一组（更大）的真子集，
 * 那它就是预览块，整组丢掉。多卷书「每卷一 ul」的目录各卷互不重合，
 * 不会被误删。
 */
function tocFirstHref(node) {
  let href = '';
  (function walk(n) {
    if (href || !n) return;
    if (n.tag === 'a' && n.attrs && n.attrs.href) { href = String(n.attrs.href).trim(); return; }
    for (const c of (n.children || [])) walk(c);
  })(node);
  return href;
}

function tocNodeKey(node, base) {
  const h = tocFirstHref(node);
  if (h) {
    try { return 'h:' + new URL(h, base || 'https://x/').toString(); } catch (_) { return 'h:' + h; }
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

/**
 * 目录里「不是章节」的条目（v1.17.1）。
 *
 * 中文小说站的目录页开头经常先摆一块「最新章节」预览（最近更新的 3~12 条），
 * 下面才是从第 1 章开始的正式目录。两段用的是**同一个容器类名**，
 * 按 `url|title` 去重能挡住重复的部分，但预览区里「比最新章更旧、又不在
 * 第一章附近」的错位条目会漏网，表现为目录顺序乱、章节数偏多。
 *
 * 另外这些按钮行本来就不该进章节表：
 *   展开全部 / 查看全部 / 更多章节 / 加入书签 / 投推荐票 / 上一页 / 下一页
 */
const TOC_JUNK = [
  /^(展开|收起|查看|显示)(全部|更多|剩余)/,
  /^更多(章节|目录)?$/,
  /^(加入书签|添加书签|投推荐票|投月票|打赏|举报|返回目录|目录|上一页|下一页|首页|尾页)$/,
  /^(最新章节|最近更新|更新列表|章节目录|正文卷?)$/,
  /^(&nbsp;|\s|\.)+$/,
];

/** 这条标题看起来像不像「预览区/导航」而不是真章节 */
function isTocJunk(title) {
  const t = String(title || '').trim();
  if (!t) return true;
  if (t.length > 60) return true;   // 一句话简介被当成条目
  return TOC_JUNK.some((re) => re.test(t));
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
 *
 * v1.17.1 追加：
 *  4) `reverse: true` 倒序。倒序站的目录是从最新章往下排的，不翻转的话
 *     第 1 章其实是最后一章，阅读器「下一章」会跳到全书结尾。
 *     同时把倒序站的「最新章节」预览区识别出来丢掉 —— 那一段在倒序页上
 *     恰好在末尾，翻转后跑到开头，会把目录首章变成最新章。
 *  5) `skip` 显式跳过的标题（正则或字面量），对应书源的 skip 字段。
 *  6) 卷标题：与章节同一容器、但内部**没有链接**的节点是卷名（「第一卷 …」）。
 *     老实现把它当「地址缺失」丢掉，导致读者看不到分卷。现在保留为
 *     `{ title, url:'', isVolume:true }`，由上层决定如何展示。
 */
/** 把「JS 规则求值后的文本」变成列表：JSON 数组 / 含数组的对象 / HTML 节点 */
function listFromResult(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return { nodes: [], json: null };
  if (/^[\[{]/.test(t)) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j)) return { nodes: [], json: j.length ? j : null };
      if (j && typeof j === 'object') {
        const arr = Object.values(j).find((v) => Array.isArray(v));
        if (arr && arr.length) return { nodes: [], json: arr };
      }
    } catch (_) { /* 不是 JSON，按 HTML 处理 */ }
  }
  return { nodes: X.nodesOf(t, 'css:body').nodes, json: null };
}

async function fetchToc(source, bookUrl) {
  const rule = source.toc || {};
  let listRule = rule.list || '';
  const options = P.normRuleOptions(P.splitRuleOptions(listRule).opts) || {};
  if (options.webView || (listRule || '').includes('##{')) {
    /* 选项段已被 request() 消费，这里只取 body 用于节点匹配 */
    listRule = P.splitRuleOptions(listRule).body;
  }

  const run = makeLegadoRun(source);
  try {
    /* v1.19.1：目录地址也可能是 data: 载荷（大灰狼），此时不发 HTTP */
    const dataMode = isDataUrl(bookUrl);
    const page = dataMode ? '' : await request(source, rule, {}, bookUrl);
    const env = run.envOf({ baseUrl: bookUrl || '' });

    /**
     * 取目录列表。
     * v1.19.1：`ruleToc.chapterList` 可能是 `<js>…java.ajax(catalog)…</js>$.data`
     * —— 这种「取页型」JS 规则自己把目录拉回来，不能再让 request() 先去请求
     * 一次目录地址（那要么是 data: 载荷、要么根本没有可请求的页面）。
     */
    const grabList = async (pageBody, targetUrl) => {
      if (!listRule) return { nodes: [], json: null };
      if (!ruleHasJs(listRule)) return X.nodesOf(pageBody, listRule, env);
      const s = listRule.trim();
      const sp = J.splitJsTail(s);
      const isData = isDataUrl(targetUrl);
      const resultIn = isData ? dataUrlPayload(targetUrl) : String(pageBody || '');
      const liveEnv = run.envOf({ baseUrl: targetUrl || '' });
      /* 先主线程试跑（纯字符串处理类规则毫秒级返回，不必起 worker） */
      const sr = J.runJsStateful(s, resultIn, liveEnv);
      let ok = false;
      let mid = '';
      if (sr.ok && !sr.needsAjax) { ok = true; mid = String(sr.value == null ? '' : sr.value); run.absorb(sr); }
      else {
        const wr = await run.run({
          code: sp.code,
          tail: '',
          result: resultIn,
          baseUrl: targetUrl || '',
          key: env.key || '',
          page: env.page || 1,
        });
        if (wr && wr.ok) { ok = true; mid = String(wr.value == null ? '' : wr.value); }
      }
      if (!ok) return { nodes: [], json: null };
      if (sp.tail) mid = X.applyTail(mid, sp.tail);
      return listFromResult(mid);
    };

    const initial = await grabList(page, bookUrl);
    /*
     * v1.19.2（#2）：空目录规则兜底不再「第一个能出 ≥1 条就停」。
     * 以前 `.chapter-list li` 先命中详情页的「最新章节」预览块（3 条）就采信，
     * 完整目录（同一个选择器、在另一段）整个被丢掉；或者顺序错成 06,05,04,01…
     * 现在把每个候选都试一遍，按「有效章节数（剔除预览块后）」择优，
     * 章节数相同时按 TOC_FALLBACKS 的优先级取靠前的。
     */
    if (!listRule) {
      let best = null;
      for (let fi = 0; fi < TOC_FALLBACKS.length; fi += 1) {
        const f = TOC_FALLBACKS[fi];
        let hit = { nodes: [], json: null };
        try { hit = X.nodesOf(page, f, env) || hit; } catch (_) { continue; }
        if (!hit.nodes.length && !hit.json) continue;
        const nodes = dropTocPreviewGroups(hit.nodes || [], bookUrl);
        const usable = nodes.filter((n) => !!tocNodeKey(n, bookUrl)).length;
        const score = hit.json ? hit.json.length : usable;
        if (score < 1) continue;
        if (!best || score > best.score || (score === best.score && fi < best.fi)) {
          best = { fi, sel: f, score, nodes, json: hit.json || null };
        }
      }
      if (best) {
        listRule = best.sel;
        initial.nodes = best.nodes;
        initial.json = best.json;
      }
    }
    if (!listRule) throw new Error('该书源未配置目录规则');

    /* 显式跳过规则：`skip` 可以是数组、`|` 分隔串，或单个正则 */
    let skipRes = [];
    const skipRaw = rule.skip != null ? rule.skip : source.skip;
    if (skipRaw) {
      const arr = Array.isArray(skipRaw) ? skipRaw
        : String(skipRaw).split(/\s*\|\s*/).filter(Boolean);
      skipRes = arr.map((s) => {
        try { return new RegExp(s); } catch (_) { return null; }
      }).filter(Boolean);
    }
    const skipHit = (t) => skipRes.some((re) => re.test(t));

    const chapters = [];
    const seen = new Set();
    /* 倒序站的预览区会先出现最新章；记下首次出现的「第 N 章」序号用于判别 */
    const push = (title, url, isVolume) => {
      const t = String(title || '').trim().replace(/\s+/g, ' ');
      const u = String(url || '').trim();
      if (!t) return;
      if (!isVolume && isTocJunk(t)) return;
      if (skipHit(t)) return;
      if (isVolume) {
        /* 卷标题没有地址，按标题去重即可 */
        const k = 'vol:' + t;
        if (seen.has(k)) return;
        seen.add(k);
        chapters.push({ title: t, url: '', isVolume: true });
        return;
      }
      if (!u) return;
      /* 同一章可能既是「最新章节」又在正文章节表里，按 URL 去重 */
      const k = u + '|' + t;
      if (seen.has(k)) return;
      seen.add(k);
      chapters.push({ title: t, url: u });
    };

    const grab = async (parsed, base) => {
      const { json } = parsed;
      /* v1.19.2（#2）：预览块整组剔除，避免 06,05,04 排在目录最前 */
      const nodes = dropTocPreviewGroups(parsed.nodes || [], base);
      if (json) {
        for (const obj of json) {
          const txt = typeof obj === 'object' ? JSON.stringify(obj) : String(obj);
          push(
            await pickAsync(txt, rule.name || 'a@text', base, env, run),
            await pickAsync(txt, rule.link || 'a@href', base, env, run),
          );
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
        let title = await pickAsync(n, rule.name || '@text', base, env, run);
        let url = await pickAsync(n, rule.link || 'a@href', base, env, run);
        if (!String(title || '').trim()) {
          title = (await pickAsync(n, 'a@text', base, env, run)) || (await pickAsync(n, '@text', base, env, run));
        }
        if (!String(url || '').trim()) {
          /*
           * v1.17.1：补 `@href` 一级。
           * `chapterList: "#list a"` 配 `chapterUrl: "a@href"` 是真实书源里常见的
           * 写法 —— 列表已经选到 <a> 了，再往下找 <a> 自然找不到。
           * 老实现只回落 a@href / a@src，于是这种源一条都抽不出来。
           */
          url = (await pickAsync(n, '@href', base, env, run)) || (await pickAsync(n, 'a@href', base, env, run))
            || (await pickAsync(n, '@src', base, env, run)) || (await pickAsync(n, 'a@src', base, env, run));
        }
        /*
         * v1.17.1：既没链接又不像导航词的，判成「卷标题」保留下来。
         * 必须放在兜底取链接之后 —— 否则卷节点刚被取到 a@href 为空就被丢掉。
         */
        const noLink = !String(url || '').trim();
        if (noLink && !isTocJunk(title) && /卷|部|篇|集|Season|Volume/i.test(String(title || ''))) {
          push(title, '', true);
          continue;
        }
        push(title, url);
      }
      return nodes.length;
    };

    await grab(initial, bookUrl);

    /* 目录分页：ruleToc.nextTocUrl 指向下一页 */
    let nextRule = String(rule.nextTocUrl || '').trim();
    if (nextRule.includes('##{')) nextRule = P.splitRuleOptions(nextRule).body;
    if (nextRule && chapters.length) {
      let next = '';
      try { next = (await pickAsync(page, nextRule, bookUrl, env, run)).trim(); } catch (_) { next = ''; }
      let guard = 0;
      while (next && guard++ < 30) {
        let pageBody;
        try { pageBody = await request(source, rule, {}, next); } catch (_) { break; }
        const before = chapters.length;
        await grab(await grabList(pageBody, next), next);
        /* 一页一条都没新增就说明到底了，别再空转 */
        if (chapters.length === before) break;
        try { next = (await pickAsync(pageBody, nextRule, next, env, run)).trim(); } catch (_) { next = ''; }
        if (next && next === bookUrl) break;
        bookUrl = next;
      }
    }

  /* ---- v1.17.1：倒序翻转 ---- */
  const wantReverse = rule.reverse === true || rule.reverse === 'true'
    || source.reverse === true || source.reverse === 'true';
  if (wantReverse) {
    /*
     * 倒序站的目录是从最新章往下排的，不翻转的话第 1 章其实是最后一章，
     * 阅读器「下一章」会直接跳到全书结尾。
     *
     * 关于「最新章节」预览块：不需要额外处理。
     * 倒序页上预览块在头部，与正文目录前几条是同一批 URL，
     * push() 里的 `url|title` 去重会保留首次出现的那条、丢掉后面的重复，
     * 于是收集结果天然就是 [最新 … 最旧]，整体翻转即为正确顺序。
     *
     * （早先这里还加了一段「从尾部裁掉与头部重复的条目」，
     *  翻转后头部与尾部本就是同一批 URL，那段裁剪会把整个目录清零 ——
     *  已在验证脚本里被 L 组断言抓出来。）
     */
    chapters.reverse();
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
  const realChapters = chapters.filter((c) => !c.isVolume);
  if (!realChapters.length) {
    /*
     * 空目录时给出「更可能是哪种原因」的提示。
     * v1.17.1：把「登录页 / 404 页 / 反爬挑战页」从「规则失效」里分出来 ——
     * 三种原因对应的修法完全不同（补 Cookie / 换域名 / 开 webView），
     * 一律说「改选择器」只会让人白折腾。
     *
     * 判空壳只用「挑战特征 + 极短」两个条件，不拿长度硬卡 ——
     * 目录页本身就可能很精简（20 个 <li> 的目录不到 1KB），
     * 按长度判会把正常小站点误报成反爬，反而误导用户去开 webView。
     */
    const pk = P.pageKind(page);
    if (pk.kind === 'login') {
      throw new Error(`目录页被重定向到登录页（标题「${pk.title}」）。该站需要登录态，请在书源里配置 Cookie 或使用「登录」按钮。`);
    }
    if (pk.kind === 'notfound') {
      throw new Error(`目录页是 404（标题「${pk.title}」）。该书源域名可能已失效，建议在详情页点「换源」。`);
    }
    const chk = P.isShellPage(page, { minLen: 60 });
    if (chk.shell) {
      throw new Error(`目录页像反爬验证页（${chk.reason}）。可在目录规则末尾加 ##{"webView":true} 后重试。`);
    }
    throw new Error('目录规则没抽到任何章节。多半是这个站改版了选择器，可在书源里调整「目录规则」后重试。');
  }

    return chapters;
  } finally {
    run.close();
  }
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
  '.read-content@html', 'article@html', '#booktext@html',
  /* v1.19.2（#2）：中文小说站（第一版主系 / 移动版）最常见的正文容器是 #nr1，
   * 书源正文规则为空时以前抽不到任何东西，页面就显示「（本章内容为空）」。 */
  '#nr1@html', '.nr1@html', '#txtContent@html', '.txtnav@html', '#chapterContent@html',
  '.content-body@html', '.chapter-content@html', '#booktxt@html', '.text@html'];

/**
 * v1.19.2（#2）：正文兜底（没有 id/class 可用的老式页面）。
 * 取「含 ≥5 个 <br>、纯文本 ≥200 字」的最小容器作为正文。
 * 找不到返回 ''。
 */
function contentLoosePick(body, minLen = 200) {
  try {
    const root = parseHtml(String(body || ''));
    let best = null;
    (function walk(n) {
      if (!n) return;
      for (const c of (n.children || [])) {
        if (c.tag === '#text') continue;
        if (['div', 'td', 'article', 'section', 'p', 'pre'].includes(c.tag)) {
          let len = 0;
          let brs = 0;
          let h = '';
          try {
            h = htmlOf(c);
            brs = (h.match(/<br/gi) || []).length;
            len = htmlToText(h).replace(/\s+/g, '').length;
          } catch (_) { len = 0; }
          if (len >= minLen && len <= 60000 && brs >= 5 && (!best || len < best.len)) {
            best = { len, html: h };
          }
        }
        walk(c);
      }
    })(root);
    return best ? best.html : '';
  } catch (_) { return ''; }
}

/**
 * 正文启发式清洗（v1.17.1）。
 *
 * 抓下来的正文 HTML 里通常混着这些东西：
 *   - 「请记住本站域名 xxx.com」「手机阅读请访问 m.xxx.com」这类推广行
 *   - 「上一章 ← 目录 → 下一章」导航行（有些站放在正文容器内部）
 *   - 每章都一样的「本章未完，点击下一页继续阅读」
 *   - 缩进用的连续 <br>，转文本后变成一大片空行
 *
 * 直接按行丢会误伤正常短句，所以只在**高置信度**时才丢：
 *   1. 长度 < 8 且内部含 <a> 的行 —— 纯导航链接行
 *   2. 章节标题行（和 opts.title 完全相同的行）
 *   3. 命中站点推广词表且长度 < 30 的行
 * 其余短行一律保留（「他说：」「三天后。」这类是正经正文）。
 *
 * @param {string} rawHtml 正文容器的 HTML
 * @param {{title?:string}} opts
 */
function cleanContentHtml(rawHtml, opts = {}) {
  const html = String(rawHtml || '');
  if (!html) return '';

  /*
   * 先把「短且含链接」的整行删掉。
   * 用 <br> / 块级闭合标签切行，判断该行文本长度与是否含 <a>。
   */
  let out = html.replace(/(<br\s*\/?>|<\/(?:p|div|h[1-6]|li|tr)>)/gi, '$1\u0001');
  const parts = out.split('\u0001');
  const promo = /(请记住|记住本站|本站域名|最快更新|无弹窗|全文阅读|手机阅读|手机版阅读|请访问|首发地址|最新章节请|本章未完|点击下一页|加入书架|投推荐票|一秒记住|百度搜索|搜索.{0,6}(?:即可|找到)|天才一秒)/;
  const titleNorm = String(opts.title || '').trim().replace(/\s+/g, ' ');

  const kept = parts.filter((seg) => {
    if (!seg || !seg.trim()) return true;   // 空段留给后面压缩
    const hasLink = /<a\b/i.test(seg);
    const plain = htmlToText(seg).replace(/\s+/g, ' ').trim();
    if (hasLink && plain.length < 8) return false;              // 规则 1
    if (titleNorm && plain === titleNorm) return false;          // 规则 2
    if (promo.test(plain) && plain.length < 30) return false;    // 规则 3
    return true;
  });
  out = kept.join('');
  return out;
}

async function fetchChapter(source, chapterUrl, opts = {}) {
  const rule = source.chapter || {};
  const run = makeLegadoRun(source);
  try {
    /*
     * v1.19.1：正文地址也可能是 data: 载荷（大灰狼 chapterUrl 返回的就是
     * `data:;base64,…{"type":"qingtian3"}`），此时不发 HTTP，把载荷交给
     * ruleContent.content 的 JS 规则自己解包、自己 java.ajax 取正文。
     */
    const dataMode = isDataUrl(chapterUrl);
    /*
     * v1.19.2（#2）：正文规则可能带 `##{"webView":true}` 选项段。
     * 以前这里直接用**原始** rule.content 去 splitAlternatives，
     * 选项段被当成替换段 / 选择器的一部分，规则必然抽不到东西。
     * 先剥掉选项段，再用干净的规则体做抽取。
     */
    const contentSplit = P.splitRuleOptions(String(rule.content || ''));
    const contentRule = String(contentSplit.body || '').trim();
    const contentOpts = P.normRuleOptions(contentSplit.opts) || {};
    let body;
    let page = '';
    if (!dataMode) page = await request(source, rule, {}, chapterUrl);
    const env = run.envOf({ baseUrl: chapterUrl || '' });

    const contentIsJs = J.isJsRule(contentRule);
    if (contentIsJs) {
      const target = dataMode ? dataUrlPayload(chapterUrl) : page;
      const r = await runFetchRule(contentRule, chapterUrl, env, run, { result: target });
      if (!r.ok) throw new Error('书源正文规则执行失败：' + r.error);
      body = r.body;
    } else {
      body = dataMode ? dataUrlPayload(chapterUrl) : page;
    }

    /*
     * v1.19.1：正文规则本身是 JS 时，runFetchRule 已经把它求值并（按 `</js>` 尾段）
     * 抽成了正文 HTML，不能把这条 JS 规则再丢进 pickAsync 二次执行 ——
     * 那会把已抽好的 HTML 当 result 再喂进脚本，hexDecode 解出乱码后 JSON.parse 抛错，
     * 结果反而拿到空串。所以 JS 正文规则直接以 body 为候选，再补通用兜底规则。
     */
    const rules = [];
    if (!contentIsJs) {
      for (const r of X.splitAlternatives(contentRule)) rules.push(r);
    } else if (body) {
      rules.push('__jsBody__');
    }
    for (const r of CONTENT_FALLBACKS) rules.push(r);

    const title = (await pickAsync(body, rule.title || 'h1@text', chapterUrl, env, run)).trim()
      || String(opts.title || '').trim();

    let raw = '';
    for (const r of rules) {
      const v = (r === '__jsBody__') ? body : await pickAsync(body, r, chapterUrl, env, run);
      if (!v) continue;
      const plain = htmlToText(v);
      // 太短的多半是抽到了导航/版权行，留着但继续找更长的
      if (plain.length > 40 || !raw) raw = v;
      if (plain.length > 40) break;
    }

    /*
     * v1.19.2（#2）：规则与常见容器都没抽到 → 再试一次「按文本块兜底」
     * （含 ≥5 个 <br> 的最小容器），仍为空则再尝试一次浏览器渲染。
     * 老实现这里直接返回空串，调用方把空串写成「（本章内容为空）」落盘，
     * 阅读器此后永远把占位符当正文，再也不会重抓 —— 用户看到的正是这句提示。
     */
    let cleaned = cleanContentHtml(raw, { title });
    let content = htmlToText(cleaned);
    if (!content && body) {
      const loose = contentLoosePick(body);
      if (loose) {
        cleaned = cleanContentHtml(loose, { title });
        content = htmlToText(cleaned);
      }
    }
    if (!content && !dataMode && render && (contentOpts.webView || contentOpts.wait)) {
      /* 规则要求渲染、但上面拿到的页可能是壳：显式渲染一次再抽 */
      try {
        const html = await fetchRendered(chapterUrl, {
          sourceURL: source.url, timeout: 30000, wait: contentOpts.wait || 0,
        });
        let raw2 = '';
        for (const r of rules) {
          const v = (r === '__jsBody__') ? html : await pickAsync(html, r, chapterUrl, env, run);
          if (!v) continue;
          const plain = htmlToText(v);
          if (plain.length > 40 || !raw2) raw2 = v;
          if (plain.length > 40) break;
        }
        if (!raw2) raw2 = contentLoosePick(html);
        cleaned = cleanContentHtml(raw2, { title });
        content = htmlToText(cleaned);
      } catch (_) { /* 渲染失败不覆盖已有结论 */ }
    }
    if (!content) {
      /*
       * 空正文必须抛出可读错误，让调用方把章节标记为「待重抓」，
       * 而不是把占位符当正文落盘。
       */
      throw new Error('正文规则没有抽到内容（书源正文规则可能为空或已失效）');
    }
    return { title, content };
  } finally {
    run.close();
  }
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
 *
 * v1.18.0（#2）：当书源的 loginUrl 是一段 JS 脚本（Legado 标准写法，大灰狼等）
 * 时，上面两条都走不通 —— 脚本不是网址，字段名也不是 username/password。
 * 这时交给 Legado 运行时真正执行 login(true)，把服务端原话带回来。
 */
async function verifyLogin(source, cred = {}) {
  const rt = require('./legado-runtime');
  const scriptLogin = rt.isScriptLogin(source);
  if (scriptLogin) {
    const action = cred.action || (cred.mode === 'check' ? 'check' : 'login');
    /* cookie 模式：脚本登录不认手工粘贴的 Cookie，明确告诉用户该填账号密码 */
    if (action === 'login' && cred.mode === 'cookie') {
      const fields = rt.parseLoginUi(source);
      const { userField, passField } = rt.pickCredFields(fields);
      return {
        ok: true,
        loggedIn: false,
        mode: 'script',
        cookie: String(cred.cookie || '').trim(),
        token: '',
        reason: '该书源的登录由脚本完成，请改用「账号密码」方式验证',
        needsAccount: true,
        fields,
        userField: userField ? userField.name : '',
        passField: passField ? passField.name : '',
      };
    }
    const r = await rt.runLegadoLogin(source, cred, { action });
    r.fields = r.fields || rt.parseLoginUi(source);
    return r;
  }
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
  setNetFetcher, setRenderer, fetchText, fetchOnce, fetchRendered, request, joinUrl, fillTpl,
  resetWarmup, warmup,
  normalizeSource,
  searchSource, searchMany,
  fetchDetail, fetchToc, fetchChapter, fetchChapterByLink,
  fetchDetailAndToc,
  probeSource, probeMany, probeKeywords, resolveSource,
  verifyLogin, htmlToText, cleanContentHtml, isTocJunk,
  UA_PRESETS: P.UA_PRESETS, pickUA: P.pickUA, pickMeta: P.pickMeta,
  splitRuleOptions: P.splitRuleOptions, isShellPage: P.isShellPage,
  MAX_CONCURRENCY,
};
