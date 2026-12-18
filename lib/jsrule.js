'use strict';
/**
 * Legado 书源的 JS 规则执行器。
 *
 * Legado 允许任何字段规则写成 JS：
 *   <js>result</js>
 *   @js: var t = String(result||''); t.trim()
 *   <js>...</js>$.data          ← v1.19.1：JS 之后还能接一段普通规则
 *
 * 语义（对齐 Legado 的 AnalyzeRule）：
 *   · `result` 是「上一个引擎取到的内容」，可能是字符串，也可能是节点/列表；
 *   · 整个脚本的最后一个表达式（或 return）的值就是字段值；
 *   · 脚本里可能读写 `baseUrl`、`book`、`key`、`page` 等环境变量。
 *
 * v1.19.1：补上 Legado 书源脚本真正依赖的宿主环境。
 *
 * 以前这里只有 `{result, baseUrl, key, page, book, java:{log,ajax}}`，
 * 而真实书源（大灰狼等聚合源）的 searchUrl / 字段规则里会直接调用
 * `source.getVariable()`、`cookie.getCookie(host)`、`java.base64Encode()`，
 * 并依赖顶层 `jsLib` 里定义的 `getArguments / host` 等公共函数。
 * 这些全都没有 → 求值必然报 ReferenceError → 搜索地址拿不到 →
 * 「登录了也搜不出书」。现在按需注入：
 *   cookie  —— 书源的 cookie 罐（来自登录结果，按 host 存）
 *   source  —— getVariable/setVariable/getLoginInfo/putLoginInfo…
 *   java    —— base64/hex/时间/deviceID 等纯函数 + 同步 ajax 的占位
 *   jsLib   —— 书源顶层公共函数库，执行前先跑一遍
 *
 * 安全边界：用 vm 跑在独立上下文里，禁 require / process / fs，
 * 只注入几个纯字符串/数字变量与上述受控宿主；超时 2s 强制中断。
 * 书源是用户主动导入的，本机执行不可避免，但至少要挡住「越权读写文件」这条路。
 */
const vm = require('vm');

const TIMEOUT_MS = 2000;

/** 判定规则是否为 JS：`<js>...</js>` 与 `@js:...` 两种写法 */
function isJsRule(rule) {
  const s = String(rule || '').trim();
  if (!s) return false;
  if (/^<js>/i.test(s) || /^<js\s/i.test(s)) return true;
  if (/^@js\s*:/i.test(s)) return true;
  return false;
}

/**
 * 剥掉 <js> 包裹 / @js: 前缀，返回纯脚本。
 * 兼容 `</js>` 之后还有内容（`</js>$.data`）：只取 <js>…</js> 之间的脚本。
 */
function stripJs(rule) {
  let s = String(rule || '').trim();
  const m = /^<js>([\s\S]*)<\/js>\s*$/i.exec(s);
  if (m) return m[1];
  /* 闭合标签之后还跟着别的规则（如 `</js>$.data`）：切到最后一个 </js> */
  const at = s.lastIndexOf('</js>');
  if (at > 0 && /^<js>/i.test(s)) return s.slice(4, at);
  // 没闭合的 <js> 也容错：去掉开标签就行
  if (/^<js>/i.test(s)) return s.slice(4);
  const m2 = /^@js\s*:\s*([\s\S]*)$/i.exec(s);
  if (m2) return m2[1];
  if (/^<js\s/i.test(s)) return s.replace(/^<js[^>]*>/i, '');
  return s;
}

/**
 * 把 `<js>…</js>$.data` 拆成 { code, tail }（v1.19.1）。
 * tail 是 JS 之后接的普通规则（JSONPath / CSS / @js: 等），由调用方继续求值。
 */
function splitJsTail(rule) {
  const s = String(rule || '').trim();
  if (!isJsRule(s)) return { code: s, tail: '' };
  if (/^@js\s*:/i.test(s)) return { code: stripJs(s), tail: '' };
  const at = s.lastIndexOf('</js>');
  if (at < 0) return { code: stripJs(s), tail: '' };
  const tail = s.slice(at + 5).trim();
  return { code: stripJs(s), tail };
}

/**
 * 让一段脚本「有返回值」。
 * 书源的 JS 通常是以表达式结尾的语句块（最后一行就是结果），
 * 直接 `vm.runInContext` 只会拿到最后一条 **语句** 的完成值，
 * 对 `var a=1; a.trim()` 这种能拿到，但对 `if(...){...}  \n a` 也能拿到，
 * 唯独 `a\n// 注释` 之后会失效。所以这里额外尝试包成函数体 + return。
 */
function toProgram(code) {
  return `(function(){ ${code}\n })()`;
}

/* ============================== Legado 宿主对象 ============================== */

/** hex 解不出来就按 base64 试（大灰狼等聚合源里两种写法混用） */
function tolerantDecode(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return '';
  if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) {
    try { return Buffer.from(t, 'hex').toString('utf8'); } catch (_) { /* 继续 */ }
  }
  try { return Buffer.from(t, 'base64').toString('utf8'); } catch (_) { return ''; }
}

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

/**
 * cookie 罐：host → Map(name → value)。
 * 登录成功后主进程把 worker 的 `cookies`（host→"a=1; b=2"）存进 source.auth.cookies，
 * 这里回灌成同样结构的罐，脚本里 `cookie.getCookie(base_url)` 才能取到 qttoken。
 */
function makeJar(cookieMap) {
  const jar = new Map();
  const put = (host, raw) => {
    const h = hostOf(host);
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
  };
  if (cookieMap && typeof cookieMap === 'object') {
    for (const h of Object.keys(cookieMap)) put(h, cookieMap[h]);
  }
  const dump = () => {
    const out = {};
    for (const [h, m] of jar) out[h] = Array.from(m.entries()).map(([a, b]) => `${a}=${b}`).join('; ');
    return out;
  };
  return { jar, put, dump };
}

function buildCookie(jarWrap) {
  const get = (u) => {
    const h = hostOf(u);
    if (!h) return '';
    const parts = [];
    for (const [k, m] of jarWrap.jar) {
      if (k === h || h.endsWith('.' + k) || k.endsWith('.' + h)) {
        for (const [n, v] of m) parts.push(`${n}=${v}`);
      }
    }
    return parts.join('; ');
  };
  const getKey = (u, name) => {
    const h = hostOf(u);
    const keys = [h];
    for (const k of jarWrap.jar.keys()) {
      if (k !== h && (h.endsWith('.' + k) || k.endsWith('.' + h))) keys.push(k);
    }
    for (const k of keys) {
      const m = jarWrap.jar.get(k);
      if (m && m.has(name)) return m.get(name);
    }
    return '';
  };
  return {
    getCookie: get,
    setCookie: (u, v) => jarWrap.put(u, v),
    getKey,
    removeCookie: (u) => { const h = hostOf(u); if (h) jarWrap.jar.delete(h); },
    length: () => jarWrap.jar.size,
    cookieMap: () => jarWrap.dump(),
  };
}

function buildJava(ctxState) {
  const logs = ctxState.logs;
  const toasts = ctxState.toasts;
  /*
   * v1.19.1：java.put / java.get 的键值表。
   *
   * 真实聚合书源（大灰狼）把「跨规则共享的上下文」写进 java.put：
   *   ruleBookInfo.tocUrl 里 `java.put("book_id", book_id)`
   *   ruleToc.chapterList 里 `java.put('book_id', book_id)`
   *   ruleToc.chapterUrl 里 `let book_id = java.get("book_id")`
   * 三处规则分属不同的 JS 求值上下文，只有主进程里维护同一张表
   * （由 source-engine 串起来）才能让 chapterUrl 拿到 chapterList 写的值。
   * 所以 kv 表允许由外部传入 / 回写。
   */
  const kv = ctxState.kv || (ctxState.kv = new Map());
  const fmt = (t) => {
    let ms = NaN;
    if (t instanceof Date) ms = t.getTime();
    else if (typeof t === 'number') ms = t;
    else if (typeof t === 'string' && /^\d+$/.test(t)) ms = Number(t);
    if (!Number.isFinite(ms)) return String(t == null ? '' : t);
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  const unsupported = (name) => () => { throw new Error('java.' + name + ' 在本地规则求值里不可用'); };
  /*
   * v1.19.1：java.ajax 需要「同步 HTTP」。
   * 主线程里的 vm 做不到（Atomics.wait 不允许），所以这里抛一个可识别的
   * 标记错误 `NEED_ASYNC_AJAX`，由 lib/legado-eval.js 升级到 worker 里重跑
   * （worker 用嵌套 worker + Atomics.wait 实现同步 ajax，见 legado-worker.js）。
   */
  /*
   * v1.19.1：标记「本脚本调用过 java.ajax」。
   * 只靠抛 NEED_ASYNC_AJAX 不够 —— 真实书源（大灰狼的 init / content）
   * 会把 java.ajax 包在 try/catch 里做线路切换，标记错误会被吞掉，
   * 脚本照常返回空字符串，看起来「求值成功」其实一个请求都没发。
   * 所以主线程求值一旦发现 ajaxUsed，就升级到 worker 里重跑。
   */
  const markAjax = () => { ctxState.ajaxUsed = true; };
  const needAjax = () => {
    markAjax();
    const e = new Error('NEED_ASYNC_AJAX');
    e.code = 'NEED_ASYNC_AJAX';
    throw e;
  };
  return {
    log: (...a) => { logs.push(a.map((x) => (x && x.message) || String(x)).join(' ')); },
    toast: (m) => { toasts.push(String(m == null ? '' : m)); },
    longToast: (m) => { toasts.push(String(m == null ? '' : m)); },
    base64Encode: (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('base64'),
    base64Decode: (s) => Buffer.from(String(s == null ? '' : s), 'base64').toString('utf8'),
    hexDecodeToString: (s) => tolerantDecode(s),
    hexEncodeToString: (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('hex'),
    strToBytes: (s) => Buffer.from(String(s == null ? '' : s), 'utf8'),
    bytesToStr: (b) => Buffer.from(b || []).toString('utf8'),
    timeFormat: fmt,
    deviceID: () => ctxState.deviceId,
    androidId: () => '',
    getWebViewUA: () => ctxState.ua || 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
    getCookie: (u) => (ctxState.cookie ? ctxState.cookie.getCookie(u) : ''),
    ajax: (raw) => {
      markAjax();
      if (ctxState.ajax) return ctxState.ajax(raw);
      return needAjax();
    },
    /*
     * Legado 里 `java.get` 有两种签名：
     *   java.get(key)          → 取 java.put 写入的键值（大灰狼 chapterUrl 用）
     *   java.get(url[, opts])  → GET 请求
     * 按参数个数分流。
     */
    get: function (a, b) {
      if (b !== undefined) {
        markAjax();
        const opt = Object.assign({}, typeof b === 'string' ? { headers: b } : (b || {}), { method: 'GET' });
        const raw = String(a) + ',' + JSON.stringify(opt);
        if (ctxState.ajax) return ctxState.ajax(raw);
        return needAjax();
      }
      const v = kv.get(String(a));
      return v == null ? '' : String(v);
    },
    post: (url, body, o) => {
      markAjax();
      const opt = Object.assign({}, (o && typeof o === 'object') ? o : {}, { method: 'POST', body });
      if (ctxState.ajax) return ctxState.ajax(String(url) + ',' + JSON.stringify(opt));
      return needAjax();
    },
    ajaxAll: (urls) => (Array.isArray(urls) ? urls : []).map((u) => {
      try { return ctxState.ajax ? ctxState.ajax(u) : ''; } catch (_) { return ''; }
    }),
    startBrowser: () => {},
    startBrowserAwait: () => ({ body: () => '' }),
    showBrowser: () => {},
    qread: () => { throw new Error('qread unavailable'); },
    /* v1.19.1：跨规则共享的键值表（同一次抓取链路内有效） */
    put: (k, v) => { kv.set(String(k), v == null ? '' : String(v)); return v; },
    remove: (k) => { kv.delete(String(k)); },
  };
}

function buildSource(state) {
  const j = (v) => String(v == null ? '' : v);
  return {
    getKey: () => j(state.key || 'src'),
    getVariable: () => j(state.variable),
    setVariable: (v) => { state.variable = j(v); return v; },
    getLoginInfo: () => j(state.loginInfo),
    putLoginInfo: (v) => { state.loginInfo = j(v); return true; },
    setLoginInfo: (v) => { state.loginInfo = j(v); },
    getLoginInfoMap: () => {
      try {
        const o = JSON.parse(state.loginInfo || '{}');
        return o && typeof o === 'object' ? o : {};
      } catch (_) { return {}; }
    },
    loginUi: state.loginUi || '',
  };
}

/**
 * 组装执行沙箱。
 * @param {object} env  runJs 的 env（可含 legado:{jsLib,cookies,variable,loginInfo,...}）
 * @returns {{sandbox: object, state: object}}
 */
function buildSandbox(env) {
  const L = (env && env.legado) || null;
  /* v1.19.1：跨规则共享的 java.put/java.get 键值表（可由调用方传入，也可回写） */
  const kvIn = L && L.kv;
  let kv = new Map();
  if (kvIn instanceof Map) kv = kvIn;
  else if (kvIn && typeof kvIn === 'object') {
    for (const k of Object.keys(kvIn)) kv.set(k, kvIn[k] == null ? '' : String(kvIn[k]));
  }
  const state = {
    key: (L && L.key) || '',
    variable: L ? String(L.variable == null ? '' : L.variable) : '',
    loginInfo: L ? String(L.loginInfo == null ? '' : L.loginInfo) : '',
    loginUi: (L && L.loginUi) || '',
    logs: [],
    toasts: [],
    kv,
    /* 由 worker 注入的同步 ajax（主线程里没有，见 lib/legado-eval.js） */
    ajax: (L && typeof L.ajax === 'function') ? L.ajax : null,
    deviceId: 'volumen-' + String((L && L.key) || 'src').replace(/[^\w]/g, '').slice(0, 16),
    ua: (L && L.ua) || '',
  };
  const jarWrap = makeJar(L && L.cookies);
  const cookie = buildCookie(jarWrap);
  state.cookie = cookie;
  /* v1.19.1：`book` 上的常用成员给足，脚本里的 `book.getVariable('custom')`、
     `book.readConfig`、`book.setUseReplaceRule(false)` 才不会抛错中断脚本 */
  const bookObj = {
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
  state.book = bookObj;
  const source = buildSource(state);
  const java = buildJava(state);

  const sandbox = Object.assign(
    {
      result: '',
      // Legado 里这些是常用全局量，给成字符串/数字，避免脚本里 typeof 判断失手
      baseUrl: '',
      key: '',
      page: 1,
      book: bookObj,
      // 极小的工具集：书源脚本里最常出现的几个方法
      java,
      cookie,
      source,
    },
    env || {},
    { console: { log: (...a) => { state.logs.push(a.map(String).join(' ')); }, warn: () => {}, error: () => {}, info: () => {} } },
  );
  /* legado 只作为入参载体，不暴露给脚本 */
  if (sandbox.legado) delete sandbox.legado;
  sandbox.global = sandbox;
  /* 脚本里 `this.java` / `this.cookie` / `this.source` 的写法依赖全局对象 */
  /* Java 类占位：jsLib 里常有 Packages.xxx / JavaImporter 的探测代码 */
  const javaClassStub = () => {
    const fn = function () { throw new Error('Java class not available'); };
    return new Proxy(fn, {
      get: () => javaClassStub(),
      apply: () => { throw new Error('Java class not available'); },
      construct: () => { throw new Error('Java class not available'); },
    });
  };
  sandbox.Packages = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : javaClassStub()) });
  sandbox.JavaImporter = function JavaImporter() {
    this.importClass = () => {};
    this.importPackage = () => {};
  };
  sandbox.javaImport = sandbox.javaImport || (() => ({}));
  return { sandbox, state };
}

/** 把 jsLib 与脚本拼成一段（同一个脚本作用域，jsLib 里的 var/function 都能被脚本读到） */
function compose(lib, code) {
  const l = String(lib || '').trim();
  if (!l) return code;
  return l + '\n;\n' + code;
}

/**
 * 执行 JS 规则。
 * @param {string} rule   原始规则文本（含 <js> 包裹或 @js: 前缀）
 * @param {*} result      `result` 变量（上一个引擎的输出）
 * @param {object} env    额外环境变量：baseUrl / key / page / book ...
 *                        以及 legado 宿主配置（见 buildSandbox）
 * @returns {string}      执行结果字符串；出错返回 ''
 */
function runJs(rule, result, env) {
  const { code } = splitJsTail(rule);
  if (!String(code || '').trim()) return '';
  const { sandbox, state } = buildSandbox(env);
  /* `result` 是规则入参（不是环境变量），单独绑到沙箱上 */
  sandbox.result = result;
  const lib = (env && env.legado && env.legado.jsLib) || '';
  const src = compose(lib, code);
  const ctx = vm.createContext(sandbox);
  const attempts = [src, toProgram(compose(lib, code))];
  for (const s of attempts) {
    try {
      const v = vm.runInContext(s, ctx, { timeout: TIMEOUT_MS, displayErrors: false });
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) return v.map((x) => String(x == null ? '' : x)).filter(Boolean).join('\n');
      return String(v);
    } catch (_) {
      /* 换下一种包装再试 */
    }
  }
  /* 让调用方知道脚本吐了什么（比如 longToast 里的错误原因） */
  if (env && typeof env === 'object') {
    env.__jsLogs = state.logs;
    env.__jsToasts = state.toasts;
  }
  return '';
}

/**
 * 带状态回写的求值：返回 { value, variable, loginInfo, toasts, logs, cookies }。
 * v1.19.1：searchUrl 这类脚本里可能调用 source.setVariable() 切线路，
 * 需要把改过的 variable 带回去才能下次生效。
 */
function runJsStateful(rule, result, env) {
  const { code, tail } = splitJsTail(rule);
  const { sandbox, state } = buildSandbox(env);
  sandbox.result = result;
  const lib = (env && env.legado && env.legado.jsLib) || '';
  const src = compose(lib, code);
  const ctx = vm.createContext(sandbox);
  let value = '';
  let err = '';
  let needsAjax = false;
  const attempts = [src, toProgram(src)];
  let ok = false;
  for (const s of attempts) {
    try {
      const v = vm.runInContext(s, ctx, { timeout: TIMEOUT_MS, displayErrors: false });
      if (v === undefined || v === null) { if (!ok) continue; }
      value = Array.isArray(v) ? v.map((x) => String(x == null ? '' : x)).filter(Boolean).join('\n') : String(v == null ? '' : v);
      ok = true;
      break;
    } catch (e) {
      err = String((e && e.message) || e);
      if (e && e.code === 'NEED_ASYNC_AJAX') { needsAjax = true; break; }
    }
  }
  const out = {
    value,
    tail,
    ok,
    needsAjax: needsAjax || !!state.ajaxUsed,
    error: ok ? '' : err,
    variable: state.variable,
    loginInfo: state.loginInfo,
    kv: state.kv ? Object.fromEntries(state.kv) : {},
    toasts: state.toasts.slice(),
    logs: state.logs.slice(),
    cookies: typeof state.cookie.cookieMap === 'function' ? state.cookie.cookieMap() : {},
  };
  if (env && typeof env === 'object') {
    env.__jsLogs = out.logs;
    env.__jsToasts = out.toasts;
  }
  return out;
}

module.exports = {
  isJsRule, stripJs, splitJsTail, runJs, runJsStateful,
  /* 供单测直接验宿主对象 */
  buildCookie, makeJar, tolerantDecode, compose,
};
