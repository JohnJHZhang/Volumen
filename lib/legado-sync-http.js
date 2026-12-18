'use strict';
/**
 * Legado 脚本的「同步 HTTP」最小实现（v1.19.1）。
 *
 * 为什么需要：
 *   Legado 的书源脚本是同步写法 —— `java.ajax(url)` 直接拿返回值往下走。
 *   Node 没有同步 HTTP，而 vm 上下文里也不能 await。唯一的办法是：
 *   在 worker 里再开一个嵌套 worker 发请求，本线程用 Atomics.wait 等结果。
 *   （主线程里直接 Atomics.wait 会被 Node 禁止；worker 里允许。）
 *
 * 本模块被两处复用：
 *   · lib/legado-worker.js —— 登录脚本（loginUrl）执行；
 *   · lib/legado-eval-worker.js —— 抽取时 JS 规则（init/intro/chapterList/content）。
 */
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');

/** 内嵌源码：一次请求一个 worker，结束后通过 MessageChannel 把结果递回 */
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

/**
 * 在当前 worker 线程里同步发一次 HTTP。
 * @returns {{status?:number, headers?:object, body?:string, error?:string}}
 */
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

module.exports = { SYNC_HTTP_SRC, syncHttp, splitAjaxUrl, normalizeAjaxOpts };
