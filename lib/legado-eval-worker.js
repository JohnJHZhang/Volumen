'use strict';
/**
 * Legado 字段 / 地址 JS 规则执行器 —— 运行在独立 worker 线程里（v1.19.1）。
 *
 * 为什么需要第二个 worker（登录用的那个在 legado-worker.js）：
 *   大灰狼这类聚合源把「取书页」写在字段规则里：
 *     ruleBookInfo.init      → java.ajax('/detail?book_id=…') 拿 JSON
 *     ruleToc.chapterList    → java.ajax('/catalog?…') 拿章节数组
 *     ruleContent.content    → java.ajax('/content?…') 拿正文
 *   这些规则在「搜索 → 详情 → 目录 → 正文」同步抽取链路里被调用，
 *   主线程不能阻塞在 HTTP 上（Atomics.wait 在主线程被禁用，且会冻界面），
 *   所以整段规则（jsLib + 脚本）放进 worker，worker 内用嵌套 worker + Atomics.wait
 *   做同步 java.ajax。
 *
 * 一次任务可以带多条「规则求值」（主进程按顺序跑，等结果回来再决定下一条），
 * 因为 ruleToc 的 chapterUrl 依赖 chapterList 里 `java.put('book_id', …)` 的写入：
 * 所以 worker 的 kv 表与 cookie 罐在同一个任务内是**跨规则共享**的。
 *
 * 消息协议：
 *   主 → worker: task | quit
 *    worker → 主: { id, ok, value, tail?, error, variable, loginInfo,
 *                   cookies, kv, toasts, logs, needsAjax }
 */
const { parentPort } = require('worker_threads');
const vm = require('vm');
const { syncHttp, splitAjaxUrl, normalizeAjaxOpts } = require('./legado-sync-http');
const X = require('./extract');

/* ---------------- cookie 罐（与 legado-worker.js 同构） ---------------- */

const jar = new Map();          // host -> Map(name -> value)
let variable = '';
let loginInfoStr = '';
let kv = new Map();
let sourceKey = 'src';
let loginUi = '';
let jsLib = '';
const toasts = [];
const logs = [];
let ctx = null;
let sandbox = null;

function hostOf(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const withProto = /^[a-z]+:\/\//i.test(s) ? s : 'http://' + s;
    return new URL(withProto).hostname.toLowerCase();
  } catch (_) {
    return s.toLowerCase().replace(/^[a-z]+:\/\//i, '').split('/')[0];
  }
}
function jarGet(u) {
  const h = hostOf(u);
  if (!h) return '';
  const parts = [];
  for (const [k, m] of jar) {
    if (k === h || h.endsWith('.' + k) || k.endsWith('.' + h)) {
      for (const [n, v] of m) parts.push(`${n}=${v}`);
    }
  }
  return parts.join('; ');
}
function jarSet(u, raw) {
  const h = hostOf(u);
  if (!h) return;
  if (!jar.has(h)) jar.set(h, new Map());
  const m = jar.get(h);
  for (const seg of String(raw || '').split(';')) {
    const t = seg.trim();
    if (!t) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    if (/^(path|expires|max-age|domain|secure|httponly|samesite)$/i.test(k)) continue;
    m.set(k, t.slice(eq + 1).trim());
  }
}
function jarLoad(map) {
  if (!map || typeof map !== 'object') return;
  for (const h of Object.keys(map)) jarSet(h, map[h]);
}
function jarKey(u, name) {
  const h = hostOf(u);
  if (!h) return '';
  const keys = [h];
  for (const k of jar.keys()) if (k !== h && (h.endsWith('.' + k) || k.endsWith('.' + h))) keys.push(k);
  for (const k of keys) {
    const m = jar.get(k);
    if (m && m.has(name)) return m.get(name);
  }
  return '';
}
function jarDump() {
  const out = {};
  for (const [k, m] of jar) out[k] = Array.from(m.entries()).map(([a, b]) => `${a}=${b}`).join('; ');
  return out;
}

/* ---------------- jsLib 与沙箱共享的状态 ---------------- */

/*
 * 注意：jsLib 里的 `setArguments(key, value)` 用了 `const { source } = this;`，
 * 说明它要靠「以沙箱为 this」的方式调用。所以脚本本体与 jsLib 都直接跑在
 * 同一个 vm 上下文里，全局 `source` / `java` / `cookie` 就是那套宿主对象。
 */

function buildHost() {
  const deviceId = 'volumen-' + String(sourceKey || 'src').replace(/[^\w]/g, '').slice(0, 16);
  let ua = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

  const java = {
    log: (...a) => { logs.push(a.map((x) => (x && x.message) || String(x)).join(' ')); },
    toast: (m) => { toasts.push(String(m == null ? '' : m)); },
    longToast: (m) => { toasts.push(String(m == null ? '' : m)); },
    ajax: (raw) => {
      const { url, opts } = splitAjaxUrl(raw);
      if (!/^https?:/i.test(url)) throw new Error('不支持的地址：' + String(url).slice(0, 60));
      const r = syncHttp(url, normalizeAjaxOpts(opts));
      if (r.error) throw new Error(r.error);
      return String(r.body == null ? '' : r.body);
    },
    get: function (a, b) {
      /*
       * 注意：Legado 里 `java.get` 有两种签名 ——
       *   java.get(key)            → 取跨规则共享的键值（大灰狼 chapterUrl 用）
       *   java.get(url[, opts])    → GET 请求
       * 按参数个数分流，两种写法都兼容。
       */
      if (b !== undefined) {
        const opt = Object.assign({}, typeof b === 'string' ? { headers: b } : (b || {}), { method: 'GET' });
        return java.ajax(JSON.stringify(opt) === '{}' ? String(a) : String(a) + ',' + JSON.stringify(opt));
      }
      const v = kv.get(String(a));
      return v == null ? '' : String(v);
    },
    httpGet: (url, o) => {
      const opt = Object.assign({}, typeof o === 'string' ? { headers: o } : (o || {}), { method: 'GET' });
      return java.ajax(JSON.stringify(opt) === '{}' ? String(url) : String(url) + ',' + JSON.stringify(opt));
    },
    androidId: () => '',
    deviceID: () => deviceId,
    base64Encode: (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('base64'),
    base64Decode: (s) => Buffer.from(String(s == null ? '' : s), 'base64').toString('utf8'),
    hexDecodeToString: (s) => {
      const t = String(s == null ? '' : s).trim();
      if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) {
        try { return Buffer.from(t, 'hex').toString('utf8'); } catch (_) { /* 继续 */ }
      }
      try { return Buffer.from(t, 'base64').toString('utf8'); } catch (_) { return ''; }
    },
    hexEncodeToString: (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('hex'),
    strToBytes: (s) => Buffer.from(String(s == null ? '' : s), 'utf8'),
    bytesToStr: (b) => Buffer.from(b || []).toString('utf8'),
    timeFormat: (t) => {
      let ms = NaN;
      if (t instanceof Date) ms = t.getTime();
      else if (typeof t === 'number') ms = t;
      else if (typeof t === 'string' && /^\d+$/.test(t)) ms = Number(t);
      if (!Number.isFinite(ms)) return String(t == null ? '' : t);
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    },
    refreshExplore: () => {},
    startBrowser: () => {},
    startBrowserAwait: () => ({ body: () => '' }),
    startBrowserDp: () => {},
    showBrowser: () => {},
    showReadingBrowser: () => {},
    createSymmetricCrypto: () => { throw new Error('symmetric crypto unsupported'); },
    lang: 'zh',
    /* v1.19.1：跨规则共享的键值表 */
    put: (k, v) => { kv.set(String(k), v == null ? '' : String(v)); return v; },
    remove: (k) => { kv.delete(String(k)); },
    getWebViewUA: () => ua,
    getCookie: (u) => jarGet(u),
  };

  const cookie = {
    getCookie: (u) => jarGet(u),
    setCookie: (u, v) => jarSet(u, v),
    getKey: (u, k) => jarKey(u, k),
    removeCookie: (u) => { const h = hostOf(u); if (h) jar.delete(h); },
    length: () => jar.size,
    cookieMap: () => jarDump(),
  };

  const source = {
    getKey: () => String(sourceKey || 'src'),
    getVariable: () => variable,
    setVariable: (v) => { variable = String(v == null ? '' : v); },
    getLoginInfo: () => loginInfoStr,
    putLoginInfo: (v) => { loginInfoStr = String(v == null ? '' : v); return true; },
    setLoginInfo: (v) => { loginInfoStr = String(v == null ? '' : v); },
    getLoginInfoMap: () => {
      try {
        const o = JSON.parse(loginInfoStr || '{}');
        return o && typeof o === 'object' ? o : {};
      } catch (_) { return {}; }
    },
    loginUi: loginUi || '',
  };

  return { java, cookie, source };
}

/** 任何访问都「看起来存在、一用就抛」的 Java 类占位 */
function javaClassStub() {
  const fn = function () { throw new Error('Java class not available'); };
  return new Proxy(fn, {
    get: () => javaClassStub(),
    apply: () => { throw new Error('Java class not available'); },
    construct: () => { throw new Error('Java class not available'); },
  });
}

const cacheMap = new Map();

function initContext() {
  const host = buildHost();
  const cache = {
    get: (k) => (cacheMap.has(String(k)) ? cacheMap.get(String(k)) : ''),
    put: (k, v) => { cacheMap.set(String(k), v); },
    getFromMemory: (k) => (cacheMap.has(String(k)) ? cacheMap.get(String(k)) : ''),
    putMemory: (k, v) => { cacheMap.set(String(k), v); },
    delete: (k) => { cacheMap.delete(String(k)); },
  };
  const book = {
    getVariable: () => null,
    setVariable: () => {},
    readConfig: null,
    getUseReplaceRule: () => true,
    setUseReplaceRule: () => {},
    durChapterIndex: 0,
    durChapterTitle: '',
    durChapterTime: 0,
    name: '',
    author: '',
    bookUrl: '',
    type: 0,
    order: 1,
    variable: '',
    imageStyle: '',
  };
  sandbox = {
    console: {
      log: (...a) => { logs.push(a.map(String).join(' ')); },
      warn: () => {}, error: () => {}, info: () => {},
    },
    java: host.java,
    cookie: host.cookie,
    source: host.source,
    cache,
    book,
    Packages: new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : javaClassStub()) }),
    JavaImporter: function JavaImporter() {
      this.importClass = () => {};
      this.importPackage = () => {};
    },
    javaImport: () => ({}),
    result: '',
    baseUrl: '',
    key: '',
    page: 1,
  };
  sandbox.global = sandbox;
  ctx = vm.createContext(sandbox);
  /* jsLib 只跑一遍：它定义公共函数（getArguments / setArguments / host …） */
  if (jsLib) {
    try {
      vm.runInContext(jsLib, ctx, { timeout: 8000, displayErrors: false, filename: 'jsLib' });
    } catch (e) {
      logs.push('jsLib 预载失败：' + String((e && e.message) || e));
      jsLibError = String((e && e.message) || e);
    }
  }
}

let jsLibError = '';

/**
 * 把消息里的 result 装成脚本能用的形态（与 lib/extract.js 的 jsResult 一致）：
 *   · HTML 文本 → 原样字符串
 *   · JSON 文本 → String 壳 + 解析出的自身属性（`String(result)` 与 `result.x` 都能用）
 *   · 对象（非数组）→ 直接给对象
 */
function toResult(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof String)) return v;
  const s = String(v == null ? '' : v);
  const t = s.trim();
  if (/^[\[{]/.test(t)) {
    try {
      const j = JSON.parse(t);
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const box = new String(s);
        for (const k of Object.keys(j)) {
          if (k === 'toString' || k === 'valueOf' || k === 'length' || k === '0') continue;
          try { box[k] = j[k]; } catch (_) { /* 只读属性跳过 */ }
        }
        return box;
      }
    } catch (_) { /* 不是 JSON：按字符串给 */ }
  }
  return s;
}

/** 跑一段 JS（jsLib 已在上下文里） */
function runCode(code, filename, timeout) {
  try {
    const v = vm.runInContext(code, ctx, { timeout: timeout || 12000, displayErrors: false, filename });
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * 让一段脚本「有返回值」。
 * 书源脚本多以「最后一条表达式」作为结果（`data;` / `result` / 模板串）。
 *
 * v1.19.1 关键修正：**每条规则必须包在块作用域里**。
 * vm 上下文里 `let tab = …` 这样的顶层词法声明会留在上下文的全局词法环境里，
 * 同一会话再跑一条同样写 `let tab` 的规则就会抛
 * `SyntaxError: Identifier 'tab' has already been declared`。
 * vm 上下文必须跨规则共享（jsLib 的公共函数在里面），所以把每条脚本包成
 * 一个 `{ … }` 块：`let/const` 落进块作用域，而 `var` 与未声明赋值
 * （`content_url = …`）仍然挂到全局对象上 —— 大灰狼依赖这一点取结果。
 * 块的完成值就是最后一条语句的值，和 Legado 的求值语义一致。
 */
function evalValue(code) {
  const body = String(code || '');
  const block = '{\n' + body + '\n}';
  const attempts = [block, body];
  let err = '';
  for (const s of attempts) {
    const r = runCode(s, 'rule');
    if (r.ok) {
      if (r.value === undefined || r.value === null) { err = ''; continue; }
      if (r.value && typeof r.value === 'object') {
        try { return { ok: true, value: JSON.stringify(r.value), raw: r.value }; } catch (_) { /* 落到下面 */ }
      }
      return { ok: true, value: String(r.value) };
    }
    err = r.error;
    /* 语法错误重试也没意义 */
    if (/SyntaxError/.test(err)) break;
  }
  return { ok: false, error: err, value: '' };
}

/**
 * 执行「JS 规则 + 尾段普通规则」的整体求值（v1.19.1）。
 *
 * 大灰狼的规则普遍是 `<js>…result</js>$.data` / `<js>…data;</js>$.content`：
 * 先跑 JS 拿到 JSON 文本（或对象），再用尾段 JSONPath / CSS 继续取。
 * 尾段是普通规则，**不能**丢回 vm 里当 JS 跑（`$.data` 不是合法 JS 表达式），
 * 所以在 worker 里直接用 extract 的同步实现处理（applyTail 与主线程共用）。
 */
function applyTail(head, tail) {
  return X.applyTail(head, tail);
}

function handleTask(msg) {
  const out = {
    id: msg.id,
    ok: false,
    value: '',
    error: '',
    variable,
    loginInfo: loginInfoStr,
    cookies: jarDump(),
    toasts: [],
    logs: [],
    jsLibError,
  };
  try {
    if (msg.quit) { parentPort.postMessage(out); return; }
    /* 重置本次任务 */
    toasts.length = 0;
    logs.length = 0;
    if (msg.source) {
      sourceKey = String(msg.source.key || sourceKey || 'src');
      loginUi = msg.source.loginUi || loginUi || '';
    }
    if (msg.cookies) jarLoad(msg.cookies);
    if (msg.variable != null) variable = String(msg.variable);
    if (msg.loginInfo != null) loginInfoStr = String(msg.loginInfo);
    if (msg.kv && typeof msg.kv === 'object') {
      kv = new Map();
      for (const k of Object.keys(msg.kv)) kv.set(k, msg.kv[k] == null ? '' : String(msg.kv[k]));
    }
    if (msg.jsLib != null) {
      const next = String(msg.jsLib || '');
      /* jsLib 变了（换了一个书源）→ 丢弃旧上下文重建 */
      if (ctx && next !== jsLib) {
        ctx = null;
        cacheMap.clear();
        jsLibError = '';
      }
      jsLib = next;
    }
    /* 上下文只建一次（jsLib 已预载）；后续任务沿用同一个上下文里的函数定义 */
    if (!ctx) initContext();
    /* 每条消息的 result / baseUrl / key / page 都不同，逐个写进沙箱 */
    const pre = [];
    pre.push('baseUrl = ' + JSON.stringify(String(msg.baseUrl == null ? '' : msg.baseUrl)) + ';');
    pre.push('key = ' + JSON.stringify(String(msg.key == null ? '' : msg.key)) + ';');
    pre.push('page = ' + JSON.stringify(Number(msg.page) || 1) + ';');
    if (msg.book && typeof msg.book === 'object') {
      pre.push('Object.assign(book, ' + JSON.stringify(msg.book) + ');');
    }
    /* result 单独设：JSON 文本要给成「String 壳 + 属性」，书源的 `result.book_id`
       与 `String(result)` / `JSON.parse(result)` 两种写法都得能用（与 extract.js 一致） */
    sandbox.result = toResult(msg.result);
    for (const p of pre) {
      try { vm.runInContext(p, ctx, { timeout: 1000, displayErrors: false }); } catch (_) { /* 忽略 */ }
    }
    const code = String(msg.code || '');
    const r = evalValue(code);
    out.ok = r.ok;
    out.value = r.ok ? String(r.value == null ? '' : r.value) : '';
    out.error = r.ok ? '' : r.error;
    out.tail = '';
    /* v1.19.1：`<js>…</js>$.data` 的尾段规则在这里续接（worker 侧用同步 extract） */
    if (r.ok && msg.tail) {
      try { out.value = applyTail(r.value, msg.tail); } catch (e) { out.value = ''; }
      out.tail = String(msg.tail);
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  out.variable = variable;
  out.loginInfo = loginInfoStr;
  out.cookies = jarDump();
  out.kv = Object.fromEntries(kv);
  out.toasts = toasts.slice();
  out.logs = logs.slice();
  out.jsLibError = jsLibError;
  parentPort.postMessage(out);
}

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.quit) {
    parentPort.postMessage({ id: msg.id, ok: true, value: '', error: '', cookies: jarDump(), variable, loginInfo: loginInfoStr, toasts: [], logs: [] });
    return;
  }
  handleTask(msg);
});

/* 首条消息可能带 jsLib 等初始配置；用一条 "init" 也能初始化上下文 */
parentPort.postMessage({ ready: true });
