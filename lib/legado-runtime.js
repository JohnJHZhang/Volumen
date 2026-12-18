'use strict';
/**
 * Legado（阅读 3.0）书源脚本运行时 —— 主进程侧封装。
 *
 * 1.17.3 及以前，「登录验证」只会两件事：
 *   · cookie 模式：把 Cookie 头塞进请求，抓首页用关键词猜有没有登录；
 *   · account 模式：按 source.login.url 当普通 URL 发 POST。
 * 这对「登录逻辑写成 JS 脚本」的书源（绝大多数 Legado 源，例如大灰狼）
 * 完全无效 —— loginUrl 是 60KB 的脚本，不是网址；账号密码字段名也是
 * 脚本自己从 loginUi 里读的「邮箱 / 密码」，不是 username / password。
 * 用户点了验证只会得到「登录校验失败」，根本原因是脚本压根没被执行。
 *
 * 本模块负责：
 *   · 识别 loginUrl 是脚本还是普通接口；
 *   · 解析 loginUi 表单字段（文本 / 密码 / 按钮）；
 *   · 把界面上的账号密码映射成脚本要的 result 字段名；
 *   · 在独立 worker 里执行 jsLib + loginUrl，收集 toast / cookie / 登录信息；
 *   · 从脚本输出判定「登录成功 / 服务端拒绝（带原始原因）/ 脚本报错」。
 */
const { Worker } = require('worker_threads');
const path = require('path');

const WORKER = path.join(__dirname, 'legado-worker.js');
const RUN_TIMEOUT_MS = 90000;

/** 登录地址是不是一段 JS 脚本（而不是 http 接口） */
function isScriptLogin(source) {
  const lg = (source && source.login) || {};
  const u = String(lg.url || '').trim();
  if (!u) return false;
  if (/^https?:\/\//i.test(u)) return false;
  if (u.length > 200) return true;
  return /\bfunction\s+[A-Za-z_$]/.test(u) || /\b(source|cookie|java)\./.test(u);
}

/** 解析 loginUi（可能是 JSON 字符串或数组），返回字段定义列表 */
function parseLoginUi(source) {
  const lg = (source && source.login) || {};
  let raw = lg.ui != null ? lg.ui : (source && source.loginUi);
  if (!raw) return [];
  let arr = raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return [];
    try { arr = JSON.parse(s); } catch (_) { return []; }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && typeof x === 'object' && x.name)
    .map((x) => ({
      name: String(x.name),
      type: String(x.type || 'text').toLowerCase(),
      action: x.action ? String(x.action) : '',
      style: x.style || null,
    }));
}

/** 从 loginUi 里挑出「账号 / 密码」两个输入框的名字 */
function pickCredFields(fields) {
  const list = fields || [];
  const inputs = list.filter((f) => f.type !== 'button');
  const passField = inputs.find((f) => f.type === 'password')
    || inputs.find((f) => /密码|password|pass|pwd/i.test(f.name)) || null;
  const userField = inputs.find((f) => f !== passField && /邮箱|账号|帐号|用户名|手机|email|user|account|mail/i.test(f.name))
    || inputs.find((f) => f !== passField) || null;
  return { userField, passField };
}

/**
 * 把界面上的凭据填进 result 对象（键 = loginUi 字段名）。
 * 默认只填账号与密码两项；额外字段（如自定义服务器）若在 cred.extra 里给了就一并写入。
 */
function buildLoginResult(source, cred) {
  cred = cred || {};
  const fields = parseLoginUi(source);
  const { userField, passField } = pickCredFields(fields);
  const out = {};
  if (userField) out[userField.name] = String(cred.username || '');
  if (passField) out[passField.name] = String(cred.password || '');
  if (!userField && !passField) {
    /* loginUi 没写字段名时的兜底：沿用 Legado 常见的两个键 */
    out['邮箱'] = String(cred.username || '');
    out['密码'] = String(cred.password || '');
  }
  if (cred.extra && typeof cred.extra === 'object') {
    for (const k of Object.keys(cred.extra)) {
      const v = cred.extra[k];
      if (v != null && String(v) !== '') out[k] = String(v);
    }
  }
  return { result: out, fields, userField, passField };
}

/** 从脚本吐出的 toast 里去掉前后空行与表情前缀，留下可读文本 */
function cleanToast(s) {
  return String(s == null ? '' : s)
    .replace(/^\s+|\s+$/g, '')
    .replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '')
    .trim();
}

/** 从报错文本里抠出「哪个标识符没定义」（`host is not defined` → `host`） */
function missingIdentOf(err) {
  const m = /([A-Za-z_$][\w$]*)\s+is not defined/.exec(String(err || ''));
  return m ? m[1] : '';
}

/** 判断一段 toast 是不是「登录成功」类提示 */
function isSuccessText(s) {
  return /登录成功|登陆成功|已登录|密钥登录成功|success/i.test(String(s || ''));
}
/** 判断是不是「登录失败 / 被拒」类提示 */
function isFailText(s) {
  return /失败|错误|重试|未找到|请先|无效|过期|封禁|❌|⛔|💔|🚫/.test(String(s || ''));
}

/**
 * 在独立 worker 里跑一次登录脚本。
 * @returns {Promise<object>} 见下方 normalize
 */
function runScript(source, cred, opts) {
  opts = opts || {};
  const lg = (source && source.login) || {};
  const action = opts.action || 'login';
  const built = buildLoginResult(source, cred || {});
  const payload = {
    jsLib: String(source.jsLib || ''),
    script: String(lg.url || ''),
    source: {
      key: String(source.url || source.name || 'src'),
      url: String(source.url || ''),
      name: String(source.name || ''),
      loginUi: lg.ui || '',
    },
    variable: String(source.variable || ''),
    loginInfo: JSON.stringify(built.result),
    action,
  };

  return new Promise((resolve) => {
    let settled = false;
    let w = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (w) w.terminate(); } catch (_) { /* 已结束 */ }
      resolve(res);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: '登录脚本执行超时', stages: [], toasts: [], logs: [], cookies: {} });
    }, Math.max(5000, Number(opts.timeout) || RUN_TIMEOUT_MS));

    try {
      w = new Worker(WORKER, { workerData: payload });
    } catch (e) {
      finish({ ok: false, error: '无法启动脚本线程：' + ((e && e.message) || e), stages: [], toasts: [], logs: [], cookies: {} });
      return;
    }
    w.on('message', (m) => finish(m || { ok: false, error: '脚本线程没有返回结果' }));
    w.on('error', (e) => finish({ ok: false, error: '脚本线程异常：' + ((e && e.message) || e), stages: [], toasts: [], logs: [], cookies: {} }));
    w.on('exit', (code) => {
      if (!settled) finish({ ok: false, error: '脚本线程提前退出（code ' + code + '）', stages: [], toasts: [], logs: [], cookies: {} });
    });
  });
}

/**
 * 把 worker 的原始输出收敛成界面能直接用的结论。
 *
 * 判定顺序：
 *   1. 脚本阶段本身报错 → 失败，原因 = 阶段错误；
 *   2. loginInfo 里出现「密钥」或 cookie 里拿到 qttoken → 成功；
 *   3. toast 里出现成功提示 → 成功；
 *   4. 否则失败，原因取脚本吐出的最后一条有效提示（这就是服务端原话，
 *      例如「登录校验失败！请检查密码是否正确」「多次登录失败，请2小时后重试！」）。
 *
 * v1.19.1（#1）：登录成功后必须把「登录态的物料」一并带出去 ——
 *   variable  —— 书源变量（`{"server":"https://v5…","sources":"全部"}`）。
 *                聚合源的 searchUrl 脚本靠 `source.getVariable()` 取服务器线路，
 *                登录脚本在登录过程中会用 setArgument 把线路/搜索源写进 variable，
 *                不带回去 → 下次搜索仍按默认值走 → 搜不出结果。
 *   cookies   —— 按 host 分开的 cookie 罐（host → "qttoken=…; deviceId=…"）。
 *                老实现把多个 host 的 cookie 拼成一串，服务端会看到重复的 qttoken。
 *   loginInfo —— 登录表单的全部键值（邮箱/密码/密钥/自定义项），脚本里的
 *                `source.getLoginInfoMap()` 靠它取「手动填写的 token」等。
 */
function normalize(source, cred, raw, action) {
  const lg = (source && source.login) || {};
  const out = {
    ok: false,
    loggedIn: false,
    mode: 'script',
    cookie: '',
    cookies: {},
    variable: '',
    loginInfo: '',
    token: '',
    reason: '',
    action: action || 'login',
    fields: parseLoginUi(source),
    messages: [],
    stages: [],
    serverMsg: '',
    /* v1.18.1（#2）：缺 jsLib 时的诊断信息（渲染层据此引导重新导入） */
    needsJsLib: false,
    missingIdent: '',
    hasJsLib: !!(String(source && source.jsLib || '').trim()),
  };
  if (!raw || !raw.ok) {
    const stages0 = (raw && raw.stages) || [];
    out.stages = stages0;
    let reason = (raw && raw.error) || '登录脚本执行失败';
    const missing = String((raw && raw.missingIdent) || '') || missingIdentOf(reason);
    /*
     * v1.18.1（#2）：登录脚本加载失败且报「xxx is not defined」时，绝大多数
     * 情况不是脚本写错，而是这本书源是用旧版本导入的 —— 旧版没保存顶层
     * jsLib（公共函数库，大灰狼这类聚合源里 `var host = [...]` 就放在里面），
     * 脚本一加载就取不到 `host`。把原因说清楚，别让用户对着
     * 「host is not defined」干瞪眼。
     */
    if (missing) {
      const libStage = stages0.find((s) => s.name === 'jsLib');
      const libFailed = !!(libStage && !libStage.ok);
      const hadLib = !!(String(source && source.jsLib || '').trim());
      out.missingIdent = missing;
      out.needsJsLib = !hadLib || libFailed;
      if (!hadLib) {
        reason = '登录脚本缺少公共函数库（jsLib）：脚本里用到的 `' + missing +
          '` 在 jsLib 中定义，当前书源没有保存 jsLib。请重新导入同一份书源文件补齐。';
      } else if (libFailed) {
        reason = '书源的公共函数库（jsLib）加载失败，脚本取不到 `' + missing + '`：' +
          String(libStage.error || '').slice(0, 120);
      } else {
        reason = '登录脚本引用了未定义的 `' + missing + '`（脚本加载失败）。';
      }
    }
    out.reason = reason;
    out.messages = (raw && raw.toasts) || [];
    return out;
  }

  const stages = raw.stages || [];
  out.stages = stages.map((s) => ({ name: s.name, ok: !!s.ok, error: s.error || '', ms: s.ms || 0 }));
  const badStage = stages.find((s) => !s.ok && s.name !== 'jsLib');
  if (badStage) {
    out.reason = '登录脚本报错：' + (badStage.error || badStage.name);
    out.messages = raw.toasts || [];
    return out;
  }

  const toasts = (raw.toasts || []).map(cleanToast).filter(Boolean);
  out.messages = toasts;

  /* 登录信息里拿到了密钥，或 cookie 里出现 qttoken —— 都说明脚本走通了登录 */
  let info = {};
  try { info = JSON.parse(raw.loginInfo || '{}') || {}; } catch (_) { info = {}; }
  const key = String(info['密钥'] || '').trim();
  const cookies = raw.cookies || {};
  const hasToken = Object.keys(cookies).some((h) => /(?:^|;\s*)qttoken=/.test(cookies[h]) || /(?:^|;\s*)token=/i.test(cookies[h]));
  const okText = toasts.some(isSuccessText);
  /* v1.19.1：登录态物料原样带回（variable / per-host cookies / loginInfo） */
  out.cookies = cookies && typeof cookies === 'object' ? Object.assign({}, cookies) : {};
  out.variable = String(raw.variable == null ? '' : raw.variable);
  out.loginInfo = String(raw.loginInfo == null ? '' : raw.loginInfo);
  /*
   * 兼容用的一串 cookie：只取「含 token 的那个 host」，
   * 老逻辑把所有 host 拼起来会让请求头里出现重复的 qttoken。
   */
  const tokenHost = Object.keys(cookies).find((h) => /(?:^|;\s*)(?:qttoken|token)=/i.test(String(cookies[h] || '')));
  const flatCookie = tokenHost ? String(cookies[tokenHost]) : '';

  if (key && key !== 'undefined' && key !== 'null') {
    out.ok = true;
    out.loggedIn = true;
    out.token = key;
    out.cookie = flatCookie;
    out.reason = '';
    return out;
  }
  if (okText && (hasToken || action === 'login')) {
    out.ok = true;
    out.loggedIn = hasToken || okText;
    out.cookie = flatCookie;
    out.reason = '';
    return out;
  }

  /*
   * 失败：把脚本里最像「服务端原因」的那句挑出来。
   * 优先取 login 阶段自己吐的提示 —— 它才是「登录接口返回了什么」；
   * checkStatus 在登录失败后必然会再报一次「未找到密钥」，那是后果不是原因。
   */
  const loginStage = stages.find((s) => s.name === 'login');
  const loginToasts = ((loginStage && loginStage.toasts) || []).map(cleanToast).filter(Boolean);
  const pickFail = (arr) => {
    const hits = arr.filter(isFailText);
    return hits.length ? hits[hits.length - 1] : (arr[arr.length - 1] || '');
  };
  const msg = pickFail(loginToasts.length ? loginToasts : toasts)
    .replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  out.reason = msg || '登录脚本没有返回结果';
  out.serverMsg = msg;
  out.ok = true;          /* 脚本本身执行成功，只是登录没通过 */
  out.loggedIn = false;
  out.cookie = flatCookie;
  return out;
}

/**
 * 对外入口：跑一次脚本登录 / 检测 / 退出。
 * @param {object} source 规范化后的书源
 * @param {object} cred   { mode, username, password, cookie, extra }
 * @param {object} opts   { action: 'login'|'check'|'logout' }
 */
async function runLegadoLogin(source, cred, opts) {
  opts = opts || {};
  const action = opts.action || 'login';
  const raw = await runScript(source, cred, { action, timeout: opts.timeout });
  return normalize(source, cred, raw, action);
}

module.exports = {
  isScriptLogin,
  parseLoginUi,
  pickCredFields,
  buildLoginResult,
  runScript,
  normalize,
  runLegadoLogin,
  cleanToast,
};
