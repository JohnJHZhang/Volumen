'use strict';
/**
 * Legado 字段 / 地址 JS 规则的**异步入口**（v1.19.1）。
 *
 * 主进程其余地方要用 JS 规则的结果时，走这里：
 *   const r = await evalJs({ jsLib, code, result, baseUrl, legado:{...} });
 *   → { ok, value, variable, cookies, kv, toasts, logs, error }
 *
 * 为什么要开 worker 而不是直接跑 lib/jsrule.js：
 *   聚合源（大灰狼）的字段规则里有 `java.ajax(...)` 这类同步 HTTP。
 *   主线程阻塞在 HTTP 上会冻住界面（而且主线程不允许 Atomics.wait）。
 *   所以整段规则（jsLib + 脚本）放进 worker，worker 内再用嵌套 worker + Atomics.wait
 *   做同步 java.ajax —— 见 lib/legado-eval-worker.js。
 *
 * 另外，一次「抓一本书」要连续跑多条规则（init → intro → tocUrl → chapterList
 * → chapterUrl → content），其中 `java.put('book_id', …)` 的值要被后面的规则读到。
 * 所以这里提供一个可复用的会话（createSession）：同一个 worker 内连续跑多条，
 *  kv / cookie 罐 / variable 在会话内共享，调用方拿回结果后可以继续下一条。
 */
const path = require('path');
const { Worker } = require('worker_threads');

const WORKER = path.join(__dirname, 'legado-eval-worker.js');
const DEFAULT_TIMEOUT = 45000;

/**
 * 起一个规则执行会话。
 * @param {object} init { jsLib, cookies, variable, loginInfo, key, loginUi }
 */
function createSession(init) {
  const cfg = init || {};
  const w = new Worker(WORKER, { workerData: { jsLib: String(cfg.jsLib || '') } });
  let seq = 0;
  let first = true;
  const pending = new Map();
  let dead = '';
  let ready = false;
  const readyWaiters = [];

  w.on('message', (m) => {
    if (m && m.ready) {
      ready = true;
      for (const f of readyWaiters.splice(0)) f();
      return;
    }
    if (!m || typeof m !== 'object') return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    p.resolve(m);
  });
  w.on('error', (e) => {
    dead = String((e && e.message) || e);
    for (const p of pending.values()) { clearTimeout(p.timer); p.resolve({ ok: false, error: '规则线程异常：' + dead }); }
    pending.clear();
  });
  w.on('exit', (code) => {
    dead = dead || ('规则线程已退出（code ' + code + '）');
    for (const p of pending.values()) { clearTimeout(p.timer); p.resolve({ ok: false, error: dead }); }
    pending.clear();
  });

  /**
   * 在会话里跑一条 JS 规则。
   * @param {object} task { code, result, baseUrl, key, page, book, jsLib, timeout }
   */
  function run(task) {
    if (dead) return Promise.resolve({ ok: false, error: dead });
    const id = ++seq;
    /*
     * v1.19.1：初始配置（cookies / variable / loginInfo / kv）只在**第一条**
     * 任务里下发一次；之后 worker 自己维护这些状态 —— 每条规则求值都可能
     * 改写 variable（切线路）、cookies（换 token）、kv（java.put），
     * 若每条任务都把初始值再盖一遍，前面的改动就全丢了。
     * 调用方显式在 task 里带的值仍然生效（可用于主动回灌）。
     */
    const base = first ? {
      jsLib: cfg.jsLib != null ? String(cfg.jsLib) : undefined,
      cookies: cfg.cookies || null,
      variable: cfg.variable != null ? String(cfg.variable) : undefined,
      loginInfo: cfg.loginInfo != null ? String(cfg.loginInfo) : undefined,
      kv: cfg.kv || null,
      source: { key: cfg.key || 'src', loginUi: cfg.loginUi || '' },
    } : {};
    first = false;
    const payload = Object.assign({}, base, task, { id });
    if (!payload.source) payload.source = { key: cfg.key || 'src', loginUi: cfg.loginUi || '' };
    const timeout = Math.max(1000, Number(task && task.timeout) || DEFAULT_TIMEOUT);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: '规则执行超时（' + Math.round(timeout / 1000) + 's）' });
      }, timeout);
      pending.set(id, { resolve, timer });
      try { w.postMessage(payload); }
      catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        resolve({ ok: false, error: '无法投递规则任务：' + ((e && e.message) || e) });
      }
    });
  }

  function close() {
    try { w.postMessage({ id: ++seq, quit: true }); } catch (_) { /* 忽略 */ }
    try { w.terminate(); } catch (_) { /* 已结束 */ }
  }

  return { run, close };
}

/**
 * 一次性执行一条 JS 规则（不开会话复用），适合零散调用（搜索地址规则等）。
 * @returns {Promise<object>} 同 worker 回包
 */
async function evalJs(task) {
  const s = createSession({
    jsLib: task && task.jsLib,
    cookies: task && task.cookies,
    variable: task && task.variable,
    loginInfo: task && task.loginInfo,
    key: task && task.key,
    loginUi: task && task.loginUi,
    kv: task && task.kv,
  });
  try {
    const r = await s.run(task);
    return r;
  } finally {
    s.close();
  }
}

module.exports = { createSession, evalJs };
