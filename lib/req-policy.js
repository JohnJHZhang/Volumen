'use strict';
/**
 * 请求策略：书源抓取链路上的「环境层」。
 *
 * v1.17.1 新增。动机来自三份实测反馈（XIU2/Yuedu #44、so-novel 流水线笔记、
 * TRNovel 书源生成器 SKILL）以及用户给出的排查步骤：
 *
 *  1. 「第一次搜索必然获取目录失败，重进 App 就好了」——
 *     不是规则写错，而是**首次请求没有会话上下文**：直接请求目录页/搜索接口
 *     时站点没有发过 cookie，反爬中间件判成机器流量，返回 200 空壳。
 *     解法是抓页前先访问一次站点首页，把 Set-Cookie 带进后续请求（预热）。
 *
 *  2. 「部分网站引入了 Cloudflare 验证或动态 JS 渲染」——
 *     纯 HTTP 抓取拿到的是一段 <script> 挑战页。书源可在规则末尾写
 *     `##{"webView":true}` 要求改用真实浏览器内核渲染后再抽 DOM。
 *
 *  3. 「如果网站屏蔽了默认抓取请求，可在 Header 里填常规的手机或电脑浏览器 UA」——
 *     很多中文小说站按 UA 分流，桌面 UA 拿到的是精简页面（目录只给前 30 章），
 *     手机 UA 才是完整页。因此 UA 不能写死成一个常量。
 *
 * 另外把「重试退避」「空壳判定」「编码优先级」也收进这里，
 * 让 lib/source-engine.js 只关心「怎么解析」，不关心「怎么把页面拿到」。
 */

/* ============================== UA 预设 ============================== */

/**
 * 三个预设：
 *  - desktop：桌面 Chrome。默认值，兼容性最好。
 *  - mobile ：iPhone Safari。中文小说站移动版通常目录更全、广告更少。
 *  - bot    ：守规矩的爬虫标识。少数站点见到它会走「友善爬虫」通道放行。
 */
const UA_PRESETS = {
  desktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mobile: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  bot: 'Mozilla/5.0 (compatible; Volumen/1.17.1; +https://github.com/JohnJHZhang/Volumen)',
};

/** UA 别名的宽松映射：书源里 `ua` 字段的写法五花八门 */
const UA_ALIASES = {
  desktop: 'desktop', pc: 'desktop', computer: 'desktop', chrome: 'desktop',
  mac: 'desktop', windows: 'desktop', win: 'desktop', default: 'desktop',
  mobile: 'mobile', phone: 'mobile', iphone: 'mobile', android: 'mobile',
  m: 'mobile', touch: 'mobile', wap: 'mobile',
  bot: 'bot', spider: 'bot', crawler: 'bot',
};

/**
 * 取一个 UA。
 * @param {string} kind 预设名或别名；也允许直接传完整 UA 串
 */
function pickUA(kind) {
  const s = String(kind || '').trim();
  if (!s) return UA_PRESETS.desktop;
  if (UA_PRESETS[s]) return UA_PRESETS[s];
  const alias = UA_ALIASES[s.toLowerCase()];
  if (alias) return UA_PRESETS[alias];
  /* 已经是一整串 UA（含 Mozilla/ 等），原样用 */
  if (/mozilla\/|applewebkit|curl\/|python/i.test(s)) return s;
  return UA_PRESETS.desktop;
}

/**
 * 从书源自带的 header 里认出用户想要的 UA。
 *
 * 需求原文是「在书源的 Header 里填入常规的手机或电脑浏览器 UA」，
 * 也就是用户可能直接把整串 UA 写在 `header` 的 User-Agent 上。
 * 这里识别几种情况：
 *   - header 里显式给了完整 UA  → 用它的
 *   - header 里写 `"User-Agent": "mobile"` 这种短名 → 展开成预设
 *   - 书源顶层写了 `ua` 字段 → 用它的
 * 注意大小写：Legado 书源里 `user-agent` / `User-Agent` / `USER-AGENT` 都出现过。
 */
function uaFromHeader(header, sourceUA) {
  const h = header || {};
  let raw = '';
  for (const k of Object.keys(h)) {
    if (/^user-?agent$/i.test(k)) { raw = h[k]; break; }
  }
  if (!raw) raw = sourceUA || '';
  return pickUA(raw);
}

/** 轮换用：返回与给定 UA 不同的「另一个」预设，用于偶发 403 时换一次身份 */
function alternateUA(kind) {
  const cur = pickUA(kind);
  for (const k of ['mobile', 'desktop', 'bot']) {
    if (UA_PRESETS[k] !== cur) return UA_PRESETS[k];
  }
  return UA_PRESETS.desktop;
}

/* ============================== 规则后缀选项 ============================== */

/**
 * 解析规则末尾的 `##{...}` 选项段。
 *
 * 书源规则的 `##` 本来就有两个含义：`规则##正则##替换` 是替换段。
 * v1.17.1 起追加第三种：`##{"webView":true}` 是**请求选项**。
 * 两者靠内容区分 —— 选项段必须以 `{` 开头且能解析成对象。
 *
 *   .chapter-list a##{"webView":true}
 *   .result-item##{"ua":"mobile","retry":3,"referer":"https://x.com/"}
 *
 * 支持的键：
 *   webView  {boolean} 用真实浏览器内核渲染后再取 DOM
 *   ua       {string}  UA 预设或完整 UA
 *   referer  {string}  覆盖 Referer
 *   retry    {number}  重试次数（覆盖默认）
 *   timeout  {number}  超时毫秒
 *   wait     {number}  webView 模式下额外等待渲染的毫秒
 *   warmup   {boolean} 是否先访问首页预热 cookie（默认 true）
 *   cookie   {string}  直接塞 Cookie
 *
 * 返回 `{ body, opts }`，body 是去掉选项段之后可以继续喂给抽取引擎的规则。
 */
function splitRuleOptions(rule) {
  const s = String(rule || '');
  const at = s.lastIndexOf('##{');
  if (at < 0 || !s.endsWith('}')) return { body: s, opts: null };
  const tail = s.slice(at + 2).trim();
  const obj = parseLooseJson(tail);
  /*
   * 只有「确实解析成对象」才当选项段。
   * `.title@text##^【.*?】` 这类替换规则不能被误切 —— 它不以 `{` 开头，
   * 上面 lastIndexOf('##{') 已经排除；但形如 `##{2,3}` 的**量词正则**是真会
   * 撞上来的，靠 parseLooseJson 返回非对象挡掉。
   */
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { body: s, opts: null };
  return { body: s.slice(0, at), opts: obj };
}

/** 宽松 JSON：容忍单引号、尾逗号、注释、无引号键名（与 source-engine 同策略） */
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

/** 选项段归一：只留认识的键，并做类型收敛 */
function normRuleOptions(o) {
  if (!o) return null;
  const out = {};
  if (o.webView === true || o.webView === 'true' || o.webview === true) out.webView = true;
  if (o.ua) out.ua = String(o.ua);
  if (o.referer) out.referer = String(o.referer);
  if (o.cookie) out.cookie = String(o.cookie);
  if (o.retry != null) out.retry = Math.max(0, Math.min(5, Number(o.retry) || 0));
  if (o.timeout != null) out.timeout = Math.max(2000, Math.min(60000, Number(o.timeout) || 20000));
  if (o.wait != null) out.wait = Math.max(0, Math.min(15000, Number(o.wait) || 0));
  if (o.warmup === false || o.warmup === 'false') out.warmup = false;
  /* 全空的对象等于没写 */
  return Object.keys(out).length ? out : null;
}

/* ============================== 重试与退避 ============================== */

/** 0~max 的随机抖动，避免同批请求同一毫秒重发 */
function jitter(max) {
  return Math.floor(Math.random() * (max + 1));
}

/**
 * 指数退避等待。
 * 第 n 次重试前等 base * 2^(n-1) + 抖动。
 * base 默认 600ms、抖动上限 0~500ms（参考 so-novel 的取值），
 * 单次最长不超过 8s —— 搜索场景下用户不会等更久。
 */
function backoffDelay(attempt, base) {
  const b = Number(base) || 600;
  const raw = b * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(8000, raw) + jitter(500);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/**
 * 可重试的错误判定。
 * 只重试「这次可能是运气不好」的情况：
 *   - 网络层抖动（超时 / ECONNRESET / ENOTFOUND / socket hang up）
 *   - 5xx、429、408
 *   - 空壳页面（单独由调用方判断后抛 __shell 标记）
 * 4xx 里的 403/404 不重试 —— 403 是站点明确拒绝，重试只会更糟（由 UA 轮换处理一次）。
 */
function isRetryable(err) {
  if (!err) return false;
  if (err.__shell) return true;
  const msg = String(err.message || err);
  if (err.__aborted) return false;
  if (/HTTP\s*(4\d\d)/i.test(msg)) {
    return /HTTP\s*(408|425|429)/i.test(msg);
  }
  if (/HTTP\s*5\d\d/i.test(msg)) return true;
  return /超时|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|aborted/i.test(msg);
}

/* ============================== 空壳判定 ============================== */

/** 空壳页面的特征片段（Cloudflare / 百度云加速 / 安全狗 / 通用 JS 挑战） */
const CHALLENGE_MARKS = [
  'just a moment', 'checking your browser', 'enable javascript and cookies',
  '__cf_chl', 'cf-browser-verification', 'cf_chl_opt', 'ray id',
  'ddos-guard', 'security check', 'captcha', '人机验证', '安全验证',
  '请开启javascript', '请启用javascript', '正在验证您的浏览器',
  'waf.', 'safedog', 'yunsuo', '拦截',
];

/**
 * 泛词（v1.19.1）。
 *
 * 这些词在**正常页面**里出现是家常便饭：帖子/评论表单自带「请输入验证码」
 * （captcha 出图接口 / 图片 class）、页脚的「安全验证」文案、站长挂的
 * yunsuo/safedog 统计脚本。以前它们在长页上也被判成反爬壳，于是
 * 幽香书房（yxshufang.com）这种 44KB 的正常首页被 `isShellPage` 拦下，
 * 一键制作书源直接报「站点返回的是反爬验证页（命中「captcha」）」。
 *
 * 真正的反爬挑战页仍然是短页 + 强特征（just a moment / __cf_chl / …），
 * 所以这里只对「当下不像正经内容页」的长页放行：页面足够长，或者内部
 * 有一批站内链接（说明已经是渲染好的列表页/正文页），就不再拿泛词定罪。
 */
const WEAK_CHALLENGE_MARKS = new Set([
  'captcha', '人机验证', '安全验证', 'security check', 'waf.', 'safedog', 'yunsuo', '拦截',
]);

/** 页面是否「看起来像正经内容页」：正文文本够多或链接很多（纯 <script> 撑出来的长度不算） */
function looksLikeContentPage(s) {
  if (!s) return false;
  const links = (s.match(/<a\b/gi) || []).length;
  if (links >= 20) return true;
  const text = String(s)
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return text.length > 1500;
}

/**
 * 判断拿到的 body 是不是「200 但没内容」。
 *
 * 这是抓取链路上最隐蔽的失败：状态码 200、长度也不为 0，但正文其实是
 * 一段挑战脚本或「请开启 JavaScript」提示。上层看到抓取成功，
 * 抽取规则匹配到 0 个节点，最终报「目录规则没抽到任何章节」——
 * 用户据此去改选择器，怎么改都没用。
 *
 * 判定顺序（两个条件任一命中即算空壳）：
 *   1. 长度低于 minLen —— 但要放得很低（默认 60 字节）。
 *      目录页/空搜索结果页本身就可能只有几百字节，那不是反爬；
 *      只有「几乎是空的响应」才值得怀疑。
 *   2. 命中反爬挑战特征串 —— 这才是**主要**判据，与长度无关。
 *
 * @param {string} body 页面 HTML / 文本
 * @param {object} opts `{ minLen, need }`
 *   minLen 低于此长度直接判空壳（默认 60）
 *   need   已抽到的条目数，>0 时不判空壳（调用方抽到了东西就说明页面有效）
 */
function isShellPage(body, opts = {}) {
  const s = String(body || '');
  const minLen = opts.minLen == null ? 60 : opts.minLen;
  if (Number(opts.need) > 0) return { shell: false };
  const low = s.toLowerCase();
  for (const m of CHALLENGE_MARKS) {
    if (low.includes(m)) {
      /* 「拦截」「waf.」这类泛词只在页面确实很短时才算（正文里出现很正常） */
      if (m.length <= 4 && s.length > 4000) continue;
      /*
       * v1.19.1：泛词（captcha / 安全验证 / …）在长内容页上不算证据 ——
       * 正常站点的表单、评论框、页脚都会出现这些字样（yxshufang.com 的
       * 首页有个正常的留言验证码区块，以前会被误判成反爬挑战页）。
       * 强特征（just a moment / __cf_chl / cf-browser-verification / …）
       * 不受这条约束，仍然一律判壳。
       */
      if (WEAK_CHALLENGE_MARKS.has(m) && looksLikeContentPage(s)) continue;
      return { shell: true, reason: '疑似反爬验证页（命中「' + m + '」）', challenge: true };
    }
  }
  /* minLen 传 0 表示「只管反爬特征，不管长度」（由上层按场景判断） */
  if (minLen > 0 && s.trim().length < minLen) {
    return { shell: true, reason: '页面内容过短（' + s.length + ' 字节）' };
  }
  return { shell: false };
}

/**
 * 从 HTML 的 <title> 与 og: 元信息判断这是不是登录页 / 错误页。
 * 用于区分「目录规则失效」与「被重定向到登录页」。
 */
function pageKind(html) {
  const s = String(html || '');
  const title = (/<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(s) || [])[1] || '';
  const t = title.replace(/\s+/g, ' ').trim();
  if (/登录|登陆|sign\s*in|log\s*in/i.test(t) && t.length < 40) return { kind: 'login', title: t };
  if (/404|找不到|不存在|not\s*found|页面不存在/i.test(t) && t.length < 40) return { kind: 'notfound', title: t };
  if (/错误|出错|error|forbidden|禁止/i.test(t) && t.length < 40) return { kind: 'error', title: t };
  return { kind: 'page', title: t };
}

/* ============================== og: 元信息 ============================== */

/**
 * 抽取 `og:` / 小说站通用 meta。
 *
 * 为什么优先用它：可见元素（h1、.author）随模板改版而变，
 * 而 `og:novel:book_name` / `og:novel:author` 是站点为了搜索结果好看
 * 才加的，站长改版时基本不会动。TRNovel 的书源生成器就是先抓这套 meta，
 * 抽不到才回落到选择器。
 *
 * 支持的键（中文小说站常见）：
 *   og:novel:book_name / og:title          → name
 *   og:novel:author   / og:novel:writer    → author
 *   og:novel:read_url / og:url             → link（目录页）
 *   og:image                               → cover
 *   og:description                         → intro
 *   og:novel:category / og:novel:tag       → kind
 *   og:novel:status                        → status
 *   og:novel:update_time / article:modified_time → updateTime
 *   og:novel:latest_chapter_name           → lastChapter
 */
function pickMeta(html) {
  const out = {};
  const s = String(html || '');
  const re = /<meta\b[^>]*>/gi;
  let m;
  while ((m = re.exec(s))) {
    const tag = m[0];
    const key = (/\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1];
    if (!key) continue;
    const val = (/\bcontent\s*=\s*["']([\s\S]*?)["']/i.exec(tag) || [])[1];
    if (val == null) continue;
    out[key.trim().toLowerCase()] = decodeEntities(val).trim();
  }
  /* 没有 og: 时退回标准 meta */
  const get = (...keys) => {
    for (const k of keys) { if (out[k]) return out[k]; }
    return '';
  };
  return {
    name: get('og:novel:book_name', 'og:title', 'book:title', 'title'),
    author: get('og:novel:author', 'og:novel:writer', 'book:author', 'author'),
    link: get('og:novel:read_url', 'og:url'),
    cover: get('og:image', 'og:image:url', 'twitter:image'),
    intro: get('og:description', 'description'),
    kind: get('og:novel:category', 'og:novel:tag', 'article:section', 'category'),
    status: get('og:novel:status'),
    updateTime: get('og:novel:update_time', 'article:modified_time', 'og:updated_time'),
    lastChapter: get('og:novel:latest_chapter_name'),
    /* 原始表也带出去，方便界面展示「这个站到底有哪些 meta」 */
    _raw: out,
  };
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

/* ============================== 编码优先级 ============================== */

/**
 * 编码解析优先级（v1.17.1 修正）。
 *
 * 老实现（main.js fetchText）是：调用方指定 > content-type > 嗅探，
 * 并且「声明了非 utf-8 就直接按声明解」。两个坑：
 *
 *  1. 书源里写 `"charset": "gbk"` 的极多，但 GBK 是 GB18030 的子集，
 *     真页面里常混着 GB18030 才有的字（镕、喆、堃…）。按 gbk 解会得到
 *     一堆 U+FFFD，正文里偶尔冒出「�」。统一升到 gb18030 解，
 *     GBK 页面照样正确（编码是超集，向后兼容）。
 *  2. 站点 content-type 常写 `utf-8` 而页面实际是 gbk（老站迁移没改），
 *     这时「信任声明」反而更糟。所以声明为 utf-8 时仍做一次严格校验，
 *     不合法就回落到嗅探。
 *
 * @param {string} declared 调用方 / content-type 声明
 * @param {Buffer} buf 原始字节
 * @param {{sniffDecode:Function}} textlib
 * @returns {{text:string, encoding:string}}
 */
function decodeBody(declared, buf, textlib) {
  const d = String(declared || '').trim().toLowerCase();
  const bufOk = Buffer.isBuffer(buf) && buf.length;
  if (!bufOk) return { text: '', encoding: 'empty' };

  /* 无声明 / auto：直接嗅探（嗅探内部已是 utf8 严格 → gb18030 的顺序） */
  if (!d || d === 'auto' || d === 'detect' || d === 'sniff') {
    return textlib.sniffDecode(buf);
  }

  /* GBK / GB2312 → 统一按 gb18030 解，超集兼容且不丢生僻字 */
  const normalized = /^(gbk|gb2312|gb-2312|cp936|gb_2312-80)$/.test(d) ? 'gb18030' : d;

  /* 声明为 utf-8 的：先严格校验，避免 content-type 写错导致整页乱码 */
  if (/^utf-?8$/.test(normalized)) {
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'UTF-8' };
    } catch (_) {
      /* 声明 utf-8 但字节不合法 → 实际多半是 gbk，走嗅探 */
      return textlib.sniffDecode(buf);
    }
  }

  try {
    return { text: new TextDecoder(normalized).decode(buf), encoding: normalized.toUpperCase() };
  } catch (_) {
    return textlib.sniffDecode(buf);
  }
}

/* ============================== 请求头归一 ============================== */

/**
 * 组装最终请求头。
 *
 * 顺序（后者覆盖前者）：
 *   1. 环境默认（UA / Accept-Language / Accept）
 *   2. 书源级 header
 *   3. 规则级 header
 *   4. 选项段显式值（ua / referer / cookie）
 *
 * Referer 缺省取站点根：不少站点校验 Referer，缺了直接 403。
 */
function buildHeaders(base, sourceURL) {
  const h = Object.assign({
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  }, base || {});
  /* 用户自己写了 User-Agent 就不再塞默认值 */
  const hasUA = Object.keys(h).some((k) => /^user-?agent$/i.test(k));
  if (!hasUA) h['User-Agent'] = UA_PRESETS.desktop;
  else {
    /* 把大小写不一致的写法统一成标准名，顺便把 `mobile` 这类短名展开 */
    for (const k of Object.keys(h)) {
      if (/^user-?agent$/i.test(k)) {
        const v = pickUA(h[k]);
        delete h[k];
        h['User-Agent'] = v;
        break;
      }
    }
  }
  const hasRef = Object.keys(h).some((k) => /^referer$/i.test(k));
  if (!hasRef && sourceURL) {
    try { h['Referer'] = new URL(sourceURL).origin + '/'; } catch (_) { /* 非法 URL 忽略 */ }
  }
  return h;
}

module.exports = {
  UA_PRESETS, pickUA, alternateUA, uaFromHeader,
  splitRuleOptions, normRuleOptions, parseLooseJson,
  backoffDelay, jitter, sleep, isRetryable,
  isShellPage, pageKind, CHALLENGE_MARKS,
  pickMeta, decodeEntities,
  decodeBody, buildHeaders,
};
