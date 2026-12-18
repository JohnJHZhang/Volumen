'use strict';
/**
 * Legado（阅读 3.0）登录脚本执行器 —— 运行在独立 worker 线程里。
 *
 * 为什么单独一个 worker：
 *   Legado 的登录脚本是**同步**写法的：`JSON.parse(java.ajax(url, options))`
 *   直接拿返回值往下走。Node 没有同步 HTTP，唯一不阻塞主进程的办法是
 *   把整段脚本放进 worker，worker 里再用一个嵌套 worker 发请求、
 *   用 Atomics.wait 等结果。主进程照常跑，UI 不卡。
 *
 * 沙箱边界：
 *   vm 上下文里只注入 Legado 约定的宿主对象（java / cookie / source / cache /
 *   Packages / JavaImporter），没有 require / process / fs；
 *   `Packages.*` 是「怎么用都抛错」的占位 —— 让 putLoginInfo 里
 *   AES + Base64 那条路走不通，脚本自己就会回退到 source.putLoginInfo()。
 */
const { workerData, parentPort, Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const vm = require('vm');

const cfg = workerData || {};
const toasts = [];
const logs = [];
const steps = [];

/* ---------------- 同步 HTTP（嵌套 worker + Atomics.wait） ---------------- */

const SYNC_HTTP_SRC = `
const { workerData } = require('worker_threads');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { url, opts, port, sab } = workerData;
const ia = new Int32Array(sab);
function done(p) {
  try { port.postMessage(p); }
  catch (e) { try { port.postMessage({ error: String((e && e.message) || e) }); } catch (_) {} }
  Atomics.store(ia, 0, 1);
  Atomics.notify(ia, 0);
}
function decode(buf, ct) {
  const m = /charset=([\\w-]+)/i.exec(String(ct || ''));
  const cs = (m && m[1] || 'utf-8').toLowerCase();
  try {
    if (/^(gbk|gb2312|gb18030)$/.test(cs)) return new TextDecoder('gb18030').decode(buf);
    return new TextDecoder(cs).decode(buf);
  } catch (e) { return buf.toString('utf8'); }
}
try {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? https : http;
  const req = mod.request({
    protocol: u.protocol,
    hostname: u.hostname,
    port: u.port || undefined,
    path: u.pathname + u.search,
    method: String(opts.method || 'GET').toUpperCase(),
    headers: opts.headers || {},
    timeout: Number(opts.timeout) || 15000,
  }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const buf = Buffer.concat(chunks);
      const ct = (res.headers && (res.headers['content-type'] || res.headers['Content-Type'])) || '';
      done({ status: res.statusCode, headers: res.headers || {}, body: decode(buf, ct) });
    });
  });
  req.on('timeout', () => req.destroy(new Error('请求超时')));
  req.on('error', (e) => done({ error: String((e && e.message) || e) }));
  if (opts.body != null && opts.body !== '') req.write(String(opts.body));
  req.end();
} catch (e) { done({ error: String((e && e.message) || e) }); }
`;

function syncHttp(url, opts) {
  opts = opts || {};
  const timeout = Math.max(1000, Math.min(60000, Number(opts.timeout) || 15000));
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  const { port1, port2 } = new MessageChannel();
  let w = null;
  try {
    w = new Worker(SYNC_HTTP_SRC, {
      eval: true,
      workerData: { url, opts, port: port2, sab },
      transferList: [port2],
    });
    Atomics.wait(ia, 0, 0, timeout + 3000);
    const m = receiveMessageOnPort(port1);
    return (m && m.message) || { error: '请求超时' };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  } finally {
    try { if (w) w.terminate(); } catch (_) { /* 已结束 */ }
  }
}

/* ---------------- Legado 的 `url,{options}` 形式拆解 ---------------- */

/**
 * Legado 的 java.ajax 支持两种写法：
 *   java.ajax('https://a.b/c')
 *   java.ajax('https://a.b/c,{"method":"POST","body":"...","headers":{...}}')
 * 逗号后面紧跟 `{` 才是选项段，正文里的逗号不受影响。
 */
function splitAjaxUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const i = s.indexOf(',{');
  if (i < 0) return { url: s, opts: {} };
  const url = s.slice(0, i).trim();
  const tail = s.slice(i + 1).trim();
  let opts = {};
  try {
    const j = JSON.parse(tail);
    if (j && typeof j === 'object') opts = j;
  } catch (_) {
    /* 不是合法 JSON：当作没有选项段，整串原样给 HTTP 层 */
    return { url: s, opts: {} };
  }
  return { url, opts };
}

function normalizeAjaxOpts(o) {
  const out = {};
  if (!o || typeof o !== 'object') return out;
  out.method = String(o.method || 'GET').toUpperCase();
  if (o.body != null) out.body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  let h = o.headers || {};
  if (typeof h === 'string') {
    try { h = JSON.parse(h); } catch (_) { h = {}; }
  }
  const headers = {};
  for (const k of Object.keys(h || {})) headers[k] = String(h[k]);
  /* 书源脚本里常不写 UA，这里补一个，免得被中间层直接掐掉 */
  if (!Object.keys(headers).some((k) => /^user-agent$/i.test(k))) {
    headers['User-Agent'] = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
  }
  if (out.body != null && !Object.keys(headers).some((k) => /^content-type$/i.test(k))) {
    headers['Content-Type'] = 'application/json';
  }
  out.headers = headers;
  out.timeout = Number(o.timeout) || 15000;
  return out;
}

/* ---------------- cookie 罐 ---------------- */

const jar = new Map();   // host -> Map(name -> value)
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
function jarRemove(u) {
  const h = hostOf(u);
  if (h) jar.delete(h);
}

/* ---------------- 书源变量 / 登录信息 ---------------- */

let variable = String(cfg.variable || '');
let loginInfoStr = String(cfg.loginInfo || '');
const cacheMap = new Map();

function asJsonObject(s) {
  try {
    const j = JSON.parse(String(s || ''));
    return j && typeof j === 'object' ? j : {};
  } catch (_) { return {}; }
}

/* ---------------- 宿主对象 ---------------- */

const deviceId = 'volumen-' + String(cfg.source && cfg.source.key || 'src').replace(/[^\w]/g, '').slice(0, 16);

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
  get: (url, o) => {
    const opt = Object.assign({}, typeof o === 'string' ? { headers: o } : (o || {}), { method: 'GET' });
    return java.ajax(JSON.stringify(opt) === '{}' ? String(url) : String(url) + ',' + JSON.stringify(opt));
  },
  post: (url, body, o) => {
    const opt = Object.assign({}, (o && typeof o === 'object') ? o : {}, { method: 'POST', body });
    return java.ajax(String(url) + ',' + JSON.stringify(opt));
  },
  ajaxAll: (urls) => (Array.isArray(urls) ? urls : []).map((u) => { try { return java.ajax(u); } catch (_) { return ''; } }),
  androidId: () => '',
  deviceID: () => deviceId,
  base64Encode: (s) => Buffer.from(String(s == null ? '' : s), 'utf8').toString('base64'),
  base64Decode: (s) => Buffer.from(String(s == null ? '' : s), 'base64').toString('utf8'),
  hexDecodeToString: (s) => Buffer.from(String(s == null ? '' : s), 'hex').toString('utf8'),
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
  startBrowserAwait: () => '',
  startBrowserDp: () => {},
  showBrowser: () => {},
  showReadingBrowser: () => {},
  createSymmetricCrypto: () => { throw new Error('symmetric crypto unsupported'); },
  lang: 'zh',
};

const cookie = {
  getCookie: (u) => jarGet(u),
  setCookie: (u, v) => jarSet(u, v),
  getKey: (u, k) => jarKey(u, k),
  removeCookie: (u) => jarRemove(u),
  length: () => jar.size,
  cookieMap: () => jarDump(),
};

const source = {
  getKey: () => String((cfg.source && cfg.source.key) || 'src'),
  getVariable: () => variable,
  setVariable: (v) => { variable = String(v == null ? '' : v); },
  getLoginInfo: () => loginInfoStr,
  putLoginInfo: (v) => { loginInfoStr = String(v == null ? '' : v); return true; },
  setLoginInfo: (v) => { loginInfoStr = String(v == null ? '' : v); },
  getLoginInfoMap: () => asJsonObject(loginInfoStr),
  loginUi: (cfg.source && cfg.source.loginUi) || '',
};

const cache = {
  get: (k) => (cacheMap.has(String(k)) ? cacheMap.get(String(k)) : ''),
  put: (k, v) => { cacheMap.set(String(k), v); },
  getFromMemory: (k) => (cacheMap.has(String(k)) ? cacheMap.get(String(k)) : ''),
  putMemory: (k, v) => { cacheMap.set(String(k), v); },
  delete: (k) => { cacheMap.delete(String(k)); },
};

/** 任何访问都「看起来存在、一用就抛」的 Java 类占位 */
function javaClassStub() {
  const fn = function () { throw new Error('Java class not available'); };
  return new Proxy(fn, {
    get: () => javaClassStub(),
    apply: () => { throw new Error('Java class not available'); },
    construct: () => { throw new Error('Java class not available'); },
  });
}
const Packages = new Proxy({}, {
  get: (t, k) => (k === 'then' ? undefined : javaClassStub()),
});

function JavaImporter() {
  this.importClass = () => {};
  this.importPackage = () => {};
}

const sandbox = {
  console: {
    log: (...a) => { logs.push(a.map(String).join(' ')); },
    warn: () => {}, error: () => {}, info: () => {},
  },
  java, cookie, source, cache, Packages, JavaImporter,
  result: asJsonObject(loginInfoStr),
  baseUrl: String((cfg.source && cfg.source.url) || ''),
  key: '', page: 1, book: {},
};
sandbox.global = sandbox;
const ctx = vm.createContext(sandbox);

function runCode(code, filename, timeout) {
  try {
    const v = vm.runInContext(code, ctx, { timeout: timeout || 8000, displayErrors: false, filename });
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ---------------- 执行阶段 ---------------- */

function runStage(name, code) {
  const before = toasts.length;
  const t0 = Date.now();
  const r = runCode(code, name, 30000);
  const stage = {
    name,
    ok: r.ok,
    error: r.ok ? '' : r.error,
    toasts: toasts.slice(before),
    ms: Date.now() - t0,
  };
  steps.push(stage);
  return stage;
}

/*
 * 从运行时报错里提取「哪个标识符没定义」。
 * vm.runInContext 抛出的信息形如 `host is not defined` 或
 * `ReferenceError: host is not defined`，两种都要认。
 */
function missingIdentOf(err) {
  const m = /([A-Za-z_$][\w$]*)\s+is not defined/.exec(String(err || ''));
  return m ? m[1] : '';
}

function main() {
  const out = { ok: false, loggedIn: false, stages: [], toasts: [], logs: [], cookies: {}, loginInfo: loginInfoStr, variable };
  out.hasJsLib = !!String(cfg.jsLib || '').trim();
  out.missingIdent = '';
  out.jsLibError = '';
  try {
    /* 1) 预载书源自带 jsLib（很多脚本靠里面的 getArguments / host 等函数） */
    if (cfg.jsLib) {
      const r = runCode(String(cfg.jsLib), 'jsLib', 8000);
      steps.push({ name: 'jsLib', ok: r.ok, error: r.ok ? '' : r.error, toasts: [], ms: 0 });
      if (!r.ok) {
        logs.push('jsLib 预载失败：' + r.error);
        out.jsLibError = r.error;
      }
    }
    /* 2) 登录脚本本体 */
    if (cfg.script) {
      const r = runCode(String(cfg.script), 'loginUrl', 8000);
      steps.push({ name: 'loginUrl', ok: r.ok, error: r.ok ? '' : r.error, toasts: [], ms: 0 });
      if (!r.ok) {
        /*
         * v1.18.1（#2）：老版本导入的书源把顶层 jsLib 丢掉了，登录脚本里的
         * `let controlUrl = host[0]` 一类取值会在加载阶段直接抛
         * `host is not defined`。这里把缺失的标识符单独带出去，由运行时
         * 翻译成「缺 jsLib / jsLib 加载失败」这类能照着修的原因，
         * 而不是甩给用户一句看不懂的 ReferenceError。
         */
        out.missingIdent = missingIdentOf(r.error);
        out.stages = steps;
        out.error = '登录脚本加载失败：' + r.error;
        parentPort.postMessage(out);
        return;
      }
    }
    /* 3) 把 result 摆成登录表单里的字段名 -> 值 */
    sandbox.result = asJsonObject(loginInfoStr);
    try { vm.runInContext('result = ' + JSON.stringify(sandbox.result), ctx, { timeout: 1000 }); } catch (_) {}

    const action = String(cfg.action || 'login');
    if (action === 'logout') {
      if (typeof sandbox.logout === 'function') runStage('logout', 'logout()');
    } else if (action === 'check') {
      if (typeof sandbox.checkStatus === 'function') runStage('check', 'checkStatus()');
    } else {
      if (typeof sandbox.login === 'function') {
        runStage('login', 'login(true)');
        /* 登录完再跑一遍 checkStatus：脚本自己会把「真已登录 / 失败原因」说出来 */
        if (typeof sandbox.checkStatus === 'function') runStage('check', 'checkStatus()');
      } else {
        out.error = '书源登录脚本里没有 login() 函数';
      }
    }

    out.stages = steps;
    out.toasts = toasts;
    out.logs = logs;
    out.cookies = jarDump();
    out.loginInfo = loginInfoStr;
    out.variable = variable;
    out.ok = true;
  } catch (e) {
    out.error = String((e && e.message) || e);
    out.stages = steps;
    out.toasts = toasts;
    out.logs = logs;
    out.cookies = jarDump();
    out.loginInfo = loginInfoStr;
  }
  parentPort.postMessage(out);
}

main();
