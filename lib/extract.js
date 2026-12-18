'use strict';
/**
 * 统一字段抽取器 —— 一本书源规则里可以混用四种引擎。
 *
 * 语法总览（`|` 分隔备用规则，从左到右取第一个非空结果）：
 *
 *   CSS        .item .title@text      →  CSS 选择器 + @text/@html/@href/@src/@attrs
 *   XPath      //div[@class="item"]/a/text()
 *              //h1/text()  ·  //img/@src  ·  //div[1]/span[last()]/text()
 *   JSONPath   $.data.list[*].title   ·  $.books[0].name  ·  $..author
 *   Regex      re:/书名：(.*?)</  ·  re:/<h1>(.+?)<\/h1>/s
 *
 * CSS 走 lib/html.js 的既有实现（成熟且被大量断言覆盖），
 * XPath / JSONPath / Regex 在本文件内自实现，只为书源这一场景服务。
 */
const { parse, select, textOf, htmlOf } = require('./html');
const { isJsRule, stripJs, splitJsTail, runJs } = require('./jsrule');

/* ============================== 判定与分发 ============================== */

/**
 * 规则引擎判定：显式前缀优先，其次按特征嗅探。
 * 前缀同时认两种写法 —— 本 App 自己的 `css:` 与 Legado 的 `@css:`；
 * `@json:` 是 Legado 对 JSONPath 的写法，和 `jsonpath:` 等价。
 */
function engineOf(rule) {
  const s = String(rule || '').trim();
  if (!s) return 'css';
  // JS 规则优先：`<js>...</js>` / `@js:...` 里可以出现任何字符，
  // 必须先截住，否则会被下面的特征嗅探当成 CSS/XPath 处理。
  if (isJsRule(s)) return 'js';
  // 正则前缀：书源里 re: / re| / @re: 几种写法都出现过，都归一到正则引擎。
  // （`re` 单独出现不是合法规则，所以这里的 `|` 不会被误当成备用分隔符）
  if (/^@?re\s*[:|]/i.test(s)) return 'regex';
  if (/^@?xpath:/i.test(s)) return 'xpath';
  if (/^@?css:/i.test(s)) return 'css';
  if (/^@?(jsonpath|json):/i.test(s)) return 'jsonpath';
  // Legado 的 AllInOne 正则：以单个冒号开头，其后整串都是正则
  if (/^:[^:]/.test(s)) return 'regex';
  // 裸 XPath：以 // 或 / 开头（排除 URL 的 "/path" 会被 joinUrl 处理的场景——
  // 抽取表达式不会是 http(s) 开头，这里只认 // 与 /tagname）
  if (/^\/{1,2}[A-Za-z*@\[]/.test(s)) return 'xpath';
  // 裸 JSONPath：$. 或 $[
  if (/^\$[.[]/.test(s)) return 'jsonpath';
  return 'css';
}

/** 去掉显式引擎前缀 */
function stripPrefix(rule, engine) {
  const s = String(rule || '').trim();
  if (engine === 'regex') {
    const m = /^@?re\s*[:|]\s*/i.exec(s);
    if (m) return s.slice(m[0].length);
    if (/^:[^:]/.test(s)) return s.slice(1);
    return s;
  }
  if (engine === 'xpath') return s.replace(/^@?xpath:/i, '');
  if (engine === 'css') return s.replace(/^@?css:/i, '');
  if (engine === 'jsonpath') return s.replace(/^@?(jsonpath|json):/i, '');
  return s;
}

/**
 * 切出 `规则##正则##替换` 的替换段。
 * 必须在按 `|` 拆备用规则之前做 —— 替换用的正则里常含 `|`（分支），
 * 先拆备用会把一条规则拆坏。
 *   .title@text##^【.*?】              去掉前缀（省略替换 = 替换成空）
 *   .author@text##作者[:：]?##        只替换第一个（末尾多一个 #）
 *
 * JS 规则例外：`<js>` / `@js:` 里可以出现 `##`（如 JS 的注释或字符串拼接），
 * 不能当替换分隔符切，整条原样返回。
 */
function splitReplace(rule) {
  const s = String(rule || '');
  if (isJsRule(s)) return { body: s, rep: null };
  const i = s.indexOf('##');
  if (i < 0) return { body: s, rep: null };
  const rest = s.slice(i + 2);
  const j = rest.indexOf('##');
  if (j < 0) {
    // 只有一对 ##：`规则##正则`，等于替换成空
    return { body: s.slice(0, i), rep: { re: rest, rep: '', once: false } };
  }
  const re = rest.slice(0, j);
  let tail = rest.slice(j + 2);
  // `##正则##替换###` 末尾多出的 `###` 表示「只替换第一个匹配」。
  // 必须在切完前两对 ## 之后再判断，否则会把替换文本末尾的 # 误当标记。
  let once = false;
  if (tail.endsWith('###')) { once = true; tail = tail.slice(0, -3); }
  return { body: s.slice(0, i), rep: { re, rep: tail, once } };
}

function applyReplace(v, rep) {
  if (!v || !rep || !rep.re) return v;
  try {
    const re = new RegExp(rep.re, rep.once ? '' : 'g');
    return String(v).replace(re, rep.rep);
  } catch (_) {
    return v;
  }
}

/**
 * 拆分备用规则。
 * 书源里 `|` 是「取第一个非空」的备用分隔符，但正则表达式里也常有 `|`（或分支）
 * 和 `\|`（字面量）。所以正则规则的拆分要跳到收尾分隔符之后再切：
 *   re:/id=(\d+)|name=(\w+)/        → 一条规则，内部的 | 属于正则
 *   re:/<h1>(.+?)<\/h1>/i|.title    → 两条规则
 * 前缀写法同时认 `re:` 与 `re|`（后者把 | 当写法分隔符，不是备用分隔符）。
 */
function splitAlternatives(rule) {
  const s = String(rule || '');
  // JS 规则内不动刀：脚本里 `|` 是位或 / 正则分支 / 字符串内容，切开必然坏掉。
  if (isJsRule(s)) return [s];
  const out = [];
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const m = /^\s*re\s*[:|]\s*([/#~])/.exec(rest);
    if (m) {
      const delim = m[1];
      // 从分隔符后开始找未转义的收尾分隔符
      let j = i + m[0].length;
      let end = -1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === delim) { end = j; break; }
        j += 1;
      }
      if (end > -1) {
        // 吃掉尾随 flags
        let k = end + 1;
        while (k < s.length && /[gimsuy]/.test(s[k])) k += 1;
        out.push(s.slice(i, k).trim());
        i = k;
        // 跳过紧随的 |
        while (i < s.length && /[\s|]/.test(s[i])) i += 1;
        continue;
      }
      // 没有配对分隔符：整段当一条（交给 byRegex 兜底）
      out.push(rest.trim());
      break;
    }
    // 非 re: 规则：普通按 | 拆
    const bar = s.indexOf('|', i);
    if (bar < 0) { out.push(s.slice(i).trim()); break; }
    out.push(s.slice(i, bar).trim());
    i = bar + 1;
  }
  return out.filter(Boolean);
}

/**
 * 从任意响应体（HTML 或 JSON）中抽取单个值。
 * @param {string} body   响应正文
 * @param {string} rule   抽取规则（可含 | 备用、##正则##替换）
 * @param {string} baseUrl 相对链接补全基准
 * @returns {string}
 */
function pick(body, rule, baseUrl, env) {
  const { body: core, rep } = splitReplace(rule);
  /* v1.19.1：`<js>…</js>$.data` 这种 JS 后续接普通规则的写法 */
  const sp = splitJsTail(core);
  if (sp.tail) {
    const head = pickOne(body, core.slice(0, core.length - sp.tail.length).trim(), baseUrl, env);
    for (const alt of splitAlternatives(sp.tail)) {
      const v = pickOne(head, alt, baseUrl, env);
      if (v) return applyReplace(v, rep).trim();
    }
    return '';
  }
  for (const alt of splitAlternatives(core)) {
    const v = pickOne(body, alt, baseUrl, env);
    if (v) return applyReplace(v, rep).trim();
  }
  return '';
}

/** 抽取全部（用于列表类字段） */
function pickAll(body, rule, baseUrl, env) {
  const { body: core, rep } = splitReplace(rule);
  const sp = splitJsTail(core);
  if (sp.tail) {
    const head = pickOne(body, core.slice(0, core.length - sp.tail.length).trim(), baseUrl, env);
    for (const alt of splitAlternatives(sp.tail)) {
      const v = pickAllOne(head, alt, baseUrl, env);
      if (v.length) return rep ? v.map((x) => applyReplace(x, rep).trim()).filter(Boolean) : v;
    }
    return [];
  }
  for (const alt of splitAlternatives(core)) {
    const v = pickAllOne(body, alt, baseUrl, env);
    if (v.length) return rep ? v.map((x) => applyReplace(x, rep).trim()).filter(Boolean) : v;
  }
  return [];
}

/**
 * Legado 的 `{{$.field}}` / `{{$.field}} 后缀` 模板（v1.19.1）。
 *
 * 真实书源的字段规则里很常见这种写法：
 *   kind:        {{$.status}},{{$.score}},{{$.tags}}
 *   lastChapter: {{$.source}} {{$.last_chapter_title}}
 * 语义是「把 {{…}} 里的规则各自求值后拼进字符串」。
 * 老实现把它当 CSS 选择器，抽不到任何东西 —— 书名/作者能出来，
 * 但分类、最新章节全是空的，用户看着就像「书源半残」。
 *
 * 只处理 `{{` 开头且 `}}` 收尾的整条规则（避免误伤 CSS 的 `{`）；
 * 模板里若含 JS 规则（`{{@js:…}}`）也走同一套求值。
 */
function isTplRule(rule) {
  const s = String(rule || '').trim();
  if (!s || !s.includes('{{') || !s.includes('}}')) return false;
  if (isJsRule(s)) return false;
  return /^\{\{[\s\S]*\}\}/.test(s);
}

function evalTplRule(body, rule, baseUrl, env) {
  return String(rule).replace(/\{\{([\s\S]*?)\}\}/g, (_, inner) => {
    const r = String(inner || '').trim();
    if (!r) return '';
    try {
      if (isJsRule(r)) return runJs(r, jsResult(body), Object.assign({ baseUrl: baseUrl || '' }, env || {}));
      return pickOne(body, r, baseUrl, env);
    } catch (_) { return ''; }
  }).trim();
}

/**
 * JS 规则的 `result`：Legado 里它是「当前规则的输入内容」。
 * 列表项场景下就是一个节点，必须给 outerHTML——
 * 书源的 JS 常写 `result.match(/<div class="entry-summary">([\s\S]*?)<\/div>/)`，
 * 给纯文本会让这类正则全部失配。
 */
function jsResult(body) {
  if (body && typeof body === 'object' && body.tag) return htmlOf(body);
  if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  const s = String(body == null ? '' : body);
  /*
   * v1.19.1：Legado 的字段 JS 规则里，`result` 对 JSON 接口是「对象」——
   * 大灰狼的 bookUrl 写的是 `let book_id = result.book_id`，而 detail 的
   * intro 又是 `let { book_id, tab } = result`。我们手里只有 JSON 字符串，
   * 直接给字符串会让 `result.book_id` 得到 undefined。
   *
   * 这里给一个「String 壳 + 解析出的自身属性」：字符串方法（match / replace /
   * JSON.parse / hexDecodeToString）照旧可用，属性访问（result.book_id）
   * 也能拿到值，两种写法都兼容。
   */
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
    } catch (_) { /* 不是合法 JSON：按原始字符串给 */ }
  }
  return s;
}

function pickOne(body, rule, baseUrl, env) {
  if (isTplRule(rule)) return evalTplRule(body, rule, baseUrl, env);
  const engine = engineOf(rule);
  const expr = stripPrefix(rule, engine);
  try {
    if (engine === 'js') {
      const v = runJs(rule, jsResult(body), Object.assign({ baseUrl: baseUrl || '' }, env || {}));
      return String(v == null ? '' : v).trim();
    }
    if (engine === 'regex') return byRegex(asText(body), expr);
    if (engine === 'xpath') return byXPath(body, expr, baseUrl);
    if (engine === 'jsonpath') return byJsonPath(asJsonText(body), expr);
    return byCss(body, expr, baseUrl);
  } catch (_) {
    return '';
  }
}

function pickAllOne(body, rule, baseUrl, env) {
  if (isTplRule(rule)) {
    const v = evalTplRule(body, rule, baseUrl, env);
    return v ? [v] : [];
  }
  const engine = engineOf(rule);
  const expr = stripPrefix(rule, engine);
  try {
    if (engine === 'js') {
      const v = runJs(rule, jsResult(body), Object.assign({ baseUrl: baseUrl || '' }, env || {}));
      const s = String(v == null ? '' : v).trim();
      return s ? s.split('\n').map((x) => x.trim()).filter(Boolean) : [];
    }
    if (engine === 'regex') return byRegexAll(asText(body), expr);
    if (engine === 'xpath') return byXPathAll(body, expr, baseUrl);
    if (engine === 'jsonpath') return byJsonPathAll(asJsonText(body), expr);
    return byCssAll(body, expr, baseUrl);
  } catch (_) {
    return [];
  }
}

/* 入参可以是「HTML 字符串」也可以是「已解析的节点」——
   书源搜索是「先选列表节点、再在节点内抽字段」，节点先解析好能省掉 N 次重复解析。 */
function asRoot(input) {
  if (input && typeof input === 'object' && input.tag) return input;
  return parse(input);
}

/** 抽成纯文本：节点取 textOf，字符串原样 */
function asText(input) {
  if (input && typeof input === 'object' && input.tag) return textOf(input);
  return String(input == null ? '' : input);
}

/** JSON 抽取用：节点先取 outerHTML 再尝试解析 */
function asJsonText(input) {
  if (input && typeof input === 'object' && input.tag) return htmlOf(input);
  return String(input == null ? '' : input);
}

/* ============================== CSS ============================== */

/**
 * 末段可当作「取值字段」的名字。
 * 不在这张表里的一律按选择器链处理 —— 因为 Legado 的 `@` 既是字段分隔符也是
 * 子选择器连接符（`.box@ul@li` 等价 `.box ul li`），只靠 `@` 拆不开。
 * 判定顺序是「先认字段，不像字段就当链」，所以 `li` / `div` / `tr` 这类标签名
 * 不会被误当成属性名。
 */
const CSS_FIELDS = new Set([
  'text', 'html', 'outerhtml', 'all', 'owntext', 'textnodes',
  'href', 'src', 'title', 'alt', 'content', 'class', 'id', 'name', 'value',
  'type', 'rel', 'target', 'style', 'poster', 'datetime', 'lang', 'width', 'height',
]);

function isCssField(seg) {
  const t = String(seg || '').trim();
  if (!t) return false;
  if (/^!?-?\d+$/.test(t)) return false;          // 索引不是字段
  const low = t.toLowerCase();
  if (CSS_FIELDS.has(low)) return true;
  return /^data-[\w-]+$/.test(low);               // data-src / data-original 等
}

/** Legado 选择器简写：class.x → .x，tag.x → x，id.x → #x */
function legadoSel(part) {
  const p = String(part || '').trim();
  let m = /^class\.(.+)$/.exec(p);
  if (m) return '.' + m[1].split('.').filter(Boolean).join('.');
  m = /^tag\.(.+)$/.exec(p);
  if (m) return m[1];
  m = /^id\.(.+)$/.exec(p);
  if (m) return '#' + m[1];
  /*
   * v1.16.0（#1）：`text.查看更多` —— Legado 默认语法里的「按文本找元素」段，
   * 含义是「先在所有元素里挑文本包含这个串的那个」，等价于 Jsoup 的
   * `:containsOwn` / `:contains`。
   * 本项目内部用 `:contains()` 表达（lib/html.js 里已实现）。
   *
   * 为什么必须支持：一键制作书源在识别「查看目录 / 开始阅读」这类入口时，
   * 最稳的写法就是这个（id/class 常常是随机串），导出的书源里因此会有
   * `text.查看目录@href`。如果本地解析器不认，就会出现「导出的源自己都
   * 用不了」——导入后详情页拿不到目录地址，报的正是用户反馈的那句话。
   *
   * 注意 `text` 也可能是字段名（`@text`），但那种情况在 splitCssField 里
   * 走的是另一条分支，不会进到这里。
   */
  m = /^text\.(.+)$/.exec(p);
  if (m) {
    const v = m[1].trim().replace(/[()]/g, '');
    return v ? `:contains(${v})` : '*';
  }
  return p;
}

/**
 * 把某一段复合选择器末端的 `.N` 索引改写成 `:eq(N)`。
 * Legado 的 `li.1` 表示「第 2 个 li」，lib/html.js 不认识这种写法，
 * 但它支持 `:eq(N)`；索引只在**单个复合段**上生效，所以这里按段处理，
 * `li.1 h3` 这种中间带索引的也能正确落到 `li:eq(1) h3`。
 */
function legadoIndexSel(sel) {
  const s = String(sel || '').trim();
  if (!s || !/\.[-\d]/.test(s)) return s;
  return s.replace(/([^\s>+~]+)/g, (comp) => {
    // 跳过以点开头的纯类名（`.a.1` 这类无意义写法，交回原样）
    const m = /^(.*?)\.(-?\d+)$/.exec(comp);
    if (!m || !m[1] || m[1].endsWith(':')) return comp;
    return `${m[1]}:eq(${m[2]})`;
  });
}

/** 拆出选择器末端的下标：`a.1` → {sel:'a', idx:1}，`tr!0` → {sel:'tr', excl:0} */
function splitIndex(part) {
  const p = String(part || '').trim();
  let m = /^(.*?)(?:\.(-?\d+))$/.exec(p);
  if (m) return { sel: m[1], idx: Number(m[2]), excl: null };
  m = /^(.*?)!(-?\d+)$/.exec(p);
  if (m) return { sel: m[1], idx: null, excl: Number(m[2]) };
  return { sel: p, idx: null, excl: null };
}

/**
 * 解析 CSS 规则为 { sel, field, idx, excl, alt }。
 * `alt` 是兜底解释：末段既不像字段也不像纯选择器时，另一种拆法的结果。
 */
function splitCssField(expr) {
  const raw = String(expr || '').trim();
  const s = raw.startsWith('@@') ? raw.slice(1) : raw;
  const isBareField = isCssField(s) && !/[.#\[\]\s>+~]/.test(s);
  if (isBareField) {
    // 裸属性简写：`href` 等价 `*@href`
    return { sel: '*', field: s, idx: null, excl: null, alt: null };
  }
  /*
   * Legado 的「取自身」写法：规则直接以 `@字段` 开头，中间没有选择器——
   *   @text  取当前节点的全部文本
   *   @href  取当前节点的 href
   * 这跟 `h3@text`（先选 h3 再取文本）语义完全不同。
   * 早期版本把 `@text` 也当成 `*@text`（从子节点找），
   * 结果 `ruleToc.chapterName = "@text"` 只拿到第一个子节点的文字，目录名被截断。
   */
  const self = /^@([A-Za-z][\w-]*)(?:\.(-?\d+)|!(-?\d+))?$/.exec(s);
  if (self && isCssField(self[1])) {
    return {
      sel: 'this',
      field: self[1].toLowerCase(),
      idx: self[2] !== undefined ? Number(self[2]) : null,
      excl: self[3] !== undefined ? Number(self[3]) : null,
      alt: null,
    };
  }
  if (s.indexOf('@') < 0) {
    const { sel, idx, excl } = splitIndex(s);
    return { sel: legadoSel(sel) || '*', field: 'text', idx, excl, alt: null };
  }
  const parts = s.split('@');
  // 前导 @ / @@：第一个空段丢掉，表示「从当前节点开始」
  if (parts.length && parts[0].trim() === '') parts.shift();

  let field = 'text';
  let idx = null;
  let excl = null;
  let k = parts.length - 1;
  // 末段可能是索引（@0 / @-1 / @!0）
  if (k >= 0 && /^!?-?\d+$/.test(parts[k].trim())) {
    const t = parts[k].trim();
    if (t.startsWith('!')) excl = Number(t.slice(1));
    else idx = Number(t);
    k -= 1;
  }
  if (k >= 0 && isCssField(parts[k])) {
    field = parts[k].trim().toLowerCase();
    k -= 1;
  }
  const chain = parts.slice(0, k + 1).map(legadoSel).filter(Boolean);
  // 链尾可能带下标：class.list@div.0 这类写法
  if (chain.length) {
    const last = splitIndex(chain[chain.length - 1]);
    if (last.idx !== null || last.excl !== null) {
      chain[chain.length - 1] = last.sel;
      if (idx === null) idx = last.idx;
      if (excl === null) excl = last.excl;
    }
  }
  const sel = chain.join(' ').trim() || (k < 0 ? '*' : '');
  const out = { sel: sel || '*', field, idx, excl, alt: null };
  // 末段是未知属性名时，另给一条「当它是属性」的解释，供 byCss 兜底
  if (field === 'text' && parts.length > 1 && k === parts.length - 1 && chain.length) {
    const cand = parts[parts.length - 1].trim();
    if (cand && !/[.#\[\]\s>+~]/.test(cand) && !isCssField(cand)) {
      const selOnly = parts.slice(0, -1).map(legadoSel).filter(Boolean).join(' ');
      out.alt = { sel: selOnly || '*', field: cand.toLowerCase(), idx, excl };
    }
  }
  return out;
}

/** 按下标规则裁剪节点列表 */
function sliceNodes(nodes, idx, excl) {
  if (idx !== null && idx !== undefined) {
    const i = idx < 0 ? nodes.length + idx : idx;
    return nodes[i] ? [nodes[i]] : [];
  }
  if (excl !== null && excl !== undefined) {
    const i = excl < 0 ? nodes.length + excl : excl;
    return nodes.filter((_, n) => n !== i);
  }
  return nodes;
}

/** 取节点上某字段的值（不含相对链接补全） */
function fieldOf(node, field) {
  if (field === 'text') return textOf(node).replace(/\s+/g, ' ').trim();
  if (field === 'owntext') {
    return node.children.filter((c) => c.tag === '#text').map((c) => c.text).join('')
      .replace(/\s+/g, ' ').trim();
  }
  if (field === 'html' || field === 'all') return htmlOf(node);
  if (field === 'outerhtml') return htmlOf(node);
  return node.attrs[field.toLowerCase()] || '';
}

function absolutize(v, field, baseUrl) {
  if (!v || !baseUrl) return v;
  if (field !== 'href' && field !== 'src') return v;
  try { return new URL(v, baseUrl).toString(); } catch (_) { return v; }
}

/** 按选择器取节点；空选择器 / `this` / `.` 返回入参本身 */
function cssNodes(input, sel) {
  const s = (sel || '').trim();
  if (!s || s === 'this' || s === '.') return [asRoot(input)];
  // 先试原样，再试 Legado 的 `.N` 索引改写（改写只在末段是纯数字索引时才有意义）
  try {
    const direct = select(asRoot(input), s);
    if (direct.length) return direct;
  } catch (_) { /* 交给改写后的形式再试 */ }
  return select(asRoot(input), legadoIndexSel(s));
}

/**
 * 单值抽取：命中多个节点时只取第一个。
 * 注意 lib/html.js 的 extract() 会把多命中用 \n 拼起来（列表语义），
 * 而书源里的标量字段（书名/作者/封面）必须是单值，所以这里不走它。
 */
function byCss(body, expr, baseUrl) {
  const p = splitCssField(expr);
  const tries = [p];
  if (p.alt) tries.push(p.alt);
  for (const t of tries) {
    const nodes = sliceNodes(cssNodes(body, t.sel), t.idx, t.excl);
    for (const n of nodes) {
      const v = absolutize(fieldOf(n, t.field), t.field, baseUrl);
      if (v) return v;
    }
  }
  return '';
}

function byCssAll(body, expr, baseUrl) {
  const p = splitCssField(expr);
  const tries = [p];
  if (p.alt) tries.push(p.alt);
  for (const t of tries) {
    const out = [];
    for (const n of sliceNodes(cssNodes(body, t.sel), t.idx, t.excl)) {
      const v = absolutize(fieldOf(n, t.field), t.field, baseUrl);
      if (v) out.push(v);
    }
    if (out.length) return out;
  }
  return [];
}

/* ============================== XPath（子集） ==============================
 * 支持：
 *   //tag  /tag  .  *  @attr
 *   [n]  [last()]  [@attr]  [@attr="v"]  [@attr!="v"]  [contains(@a,"v")]
 *   [text()="v"]  [starts-with(@a,"v")]
 *   /text()  /@attr  /node()  结尾
 *   // 与 / 混用、轴简化写法
 * 不支持：命名空间、函数计算（count/sum）、条件布尔组合。
 */

function xpathTokens(expr) {
  // 切成 step 序列：[{axis, tag, preds:[]}]
  const s = String(expr).trim();
  const steps = [];
  let i = 0;
  while (i < s.length) {
    let axis = '/';
    if (s.startsWith('//', i)) { axis = '//'; i += 2; }
    else if (s[i] === '/') { axis = '/'; i += 1; }
    else if (i === 0 && s[i] === '.') { steps.push({ axis: 'self', tag: '.', preds: [] }); i += 1; continue; }
    if (i >= s.length) break;

    let tag;
    if (s[i] === '@') {
      // 属性收尾：@href
      let j = i + 1;
      while (j < s.length && !'[/'.includes(s[j])) j += 1;
      tag = '@' + s.slice(i + 1, j).trim();
      i = j;
    } else {
      // 读 tag / text() / node() / *（可能为空）
      let j = i;
      while (j < s.length && !'[/@'.includes(s[j])) j += 1;
      tag = s.slice(i, j).trim();
      i = j;
    }

    const preds = [];
    // 读谓词
    while (i < s.length && s[i] === '[') {
      let depth = 0, k = i;
      for (; k < s.length; k += 1) {
        if (s[k] === '[') depth += 1;
        else if (s[k] === ']') { depth -= 1; if (depth === 0) { k += 1; break; } }
      }
      if (k <= i) { i += 1; break; }   // 未闭合，止损
      preds.push(s.slice(i + 1, k - 1));
      i = k;
    }
    steps.push({ axis, tag, preds });
  }
  return steps;
}

function xpathNodes(body, expr) {
  const root = asRoot(body);
  // 根伪节点。节点入参时把当前节点当作根，XPath 只在它内部找。
  const self = { tag: '#root', attrs: {}, children: root.children, parent: null };
  root.children.forEach((c) => { if (c.tag !== '#text') c.parent = self; });
  let pool = [self];
  const steps = xpathTokens(expr);
  for (let si = 0; si < steps.length; si += 1) {
    const st = steps[si];
    const last = si === steps.length - 1;
    // 收尾：text() / node() / @attr —— 此处不再向下走，直接返回当前池
    if (last && (st.tag === 'text()' || st.tag === 'node()' || st.tag.startsWith('@'))) {
      // 谓词加在收尾步上（如 //a/text()[1]）时先按兄弟下标过滤
      const nodes = st.preds.length ? pool.filter((n) => matchPreds(n, st.preds)) : pool;
      return {
        kind: st.tag === 'text()' || st.tag === 'node()' ? 'text' : 'attr',
        attr: st.tag.startsWith('@') ? st.tag.slice(1) : '',
        nodes,
      };
    }
    const next = [];
    for (const base of pool) {
      const cands = [];
      if (st.axis === 'self') { cands.push(base); } else {
        const walk = (n) => {
          for (const c of n.children) {
            if (c.tag === '#text') continue;
            if (st.axis === '/') {
              // 首步的 / 视为绝对路径（从根找）；中间 / 表示直接子节点
              if (si === 0) walkDeep(c, cands); else cands.push(c);
            } else {
              walkDeep(c, cands);
            }
          }
        };
        walk(base);
      }
      for (const n of cands) if (matchXTag(n, st.tag) && matchPreds(n, st.preds)) next.push(n);
    }
    pool = dedupe(next);
    if (!pool.length) break;
  }
  return { kind: 'node', attr: '', nodes: pool };
}

function walkDeep(n, out) {
  out.push(n);
  for (const c of n.children) if (c.tag !== '#text') walkDeep(c, out);
}

function dedupe(arr) {
  const out = [];
  const seen = new Set();
  for (const n of arr) { if (!seen.has(n)) { seen.add(n); out.push(n); } }
  return out;
}

function matchXTag(node, tag) {
  if (!tag || tag === '*' || tag === 'node()') return true;
  return node.tag === tag.toLowerCase();
}

function matchPreds(node, preds) {
  const sibs = node.parent ? node.parent.children.filter((c) => c.tag !== '#text') : [node];
  const idx = sibs.indexOf(node);
  for (const p of preds) {
    const t = String(p || '').trim();
    if (!t) continue;
    if (/^-?\d+$/.test(t)) {
      const n = Number(t);
      if (n > 0 && idx !== n - 1) return false;
      if (n < 0 && idx !== sibs.length + n) return false;
      continue;
    }
    if (t === 'last()') { if (idx !== sibs.length - 1) return false; continue; }
    let m;
    if ((m = /^@([\w:-]+)\s*=\s*["']([^"']*)["']$/.exec(t))) {
      if ((node.attrs[m[1].toLowerCase()] || '') !== m[2]) return false; continue;
    }
    if ((m = /^@([\w:-]+)\s*!=\s*["']([^"']*)["']$/.exec(t))) {
      if ((node.attrs[m[1].toLowerCase()] || '') === m[2]) return false; continue;
    }
    if ((m = /^@([\w:-]+)$/.exec(t))) {
      if (!(m[1].toLowerCase() in node.attrs)) return false; continue;
    }
    if ((m = /^contains\(\s*@([\w:-]+)\s*,\s*["']([^"']*)["']\s*\)$/.exec(t))) {
      if (!(node.attrs[m[1].toLowerCase()] || '').includes(m[2])) return false; continue;
    }
    if ((m = /^starts-with\(\s*@([\w:-]+)\s*,\s*["']([^"']*)["']\s*\)$/.exec(t))) {
      if (!(node.attrs[m[1].toLowerCase()] || '').startsWith(m[2])) return false; continue;
    }
    if ((m = /^text\(\)\s*=\s*["']([^"']*)["']$/.exec(t))) {
      if (textOf(node).replace(/\s+/g, ' ').trim() !== m[1]) return false; continue;
    }
    if ((m = /^(class|id|tag)\(\s*\)\s*=\s*["']([^"']*)["']$/i.exec(t))) {
      const kind = m[1].toLowerCase();
      if (kind === 'tag' && node.tag !== m[2].toLowerCase()) return false;
      if (kind === 'id' && (node.attrs.id || '') !== m[2]) return false;
      continue;
    }
    // 无法识别的谓词：不匹配（避免静默放大结果）
    return false;
  }
  return true;
}

function byXPath(body, expr, baseUrl) {
  const r = xpathNodes(body, expr);
  if (!r.nodes.length) return '';
  if (r.kind === 'attr') {
    const v = r.nodes.map((n) => n.attrs[r.attr.toLowerCase()] || '').filter(Boolean)[0] || '';
    if (baseUrl && v && (r.attr === 'href' || r.attr === 'src')) {
      try { return new URL(v, baseUrl).toString(); } catch (_) { return v; }
    }
    return v;
  }
  return r.nodes.map((n) => textOf(n).replace(/\s+/g, ' ').trim()).filter(Boolean)[0] || '';
}

function byXPathAll(body, expr, baseUrl) {
  const r = xpathNodes(body, expr);
  if (r.kind === 'attr') {
    return r.nodes.map((n) => n.attrs[r.attr.toLowerCase()] || '').filter(Boolean)
      .map((v) => {
        if (baseUrl && (r.attr === 'href' || r.attr === 'src')) {
          try { return new URL(v, baseUrl).toString(); } catch (_) { return v; }
        }
        return v;
      });
  }
  return r.nodes.map((n) => textOf(n).replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/* ============================== JSONPath（子集） ==============================
 * 支持：
 *   $                根
 *   .key  ['key']    属性
 *   [n]  负数索引    数组下标
 *   [*]  .*          全部
 *   ..key            递归下降
 *   [*].key          组合
 * 不支持：过滤器表达式 [?(@.x>1)]、切片 [1:3]（切片已实现，见下）、函数。
 */

function jsonPathTokens(expr) {
  const s = String(expr).trim().replace(/^\$/, '');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('..', i)) {
      i += 2;
      let j = i;
      while (j < s.length && !'.['.includes(s[j])) j += 1;
      tokens.push({ type: 'descend', key: s.slice(i, j) });
      i = j;
      continue;
    }
    if (s[i] === '.') {
      i += 1;
      let j = i;
      while (j < s.length && !'.['.includes(s[j])) j += 1;
      const key = s.slice(i, j);
      if (key === '*') tokens.push({ type: 'wildcard' });
      else if (key) tokens.push({ type: 'key', key });
      i = j;
      continue;
    }
    if (s[i] === '[') {
      const end = s.indexOf(']', i);
      if (end < 0) break;
      const inner = s.slice(i + 1, end).trim();
      i = end + 1;
      if (inner === '*') { tokens.push({ type: 'wildcard' }); continue; }
      const q = /^['"](.+)['"]$/.exec(inner);
      if (q) { tokens.push({ type: 'key', key: q[1] }); continue; }
      const slice = /^(-?\d*)\s*:\s*(-?\d*)$/.exec(inner);
      if (slice) {
        tokens.push({ type: 'slice', from: slice[1] === '' ? null : Number(slice[1]),
          to: slice[2] === '' ? null : Number(slice[2]) });
        continue;
      }
      if (/^-?\d+$/.test(inner)) { tokens.push({ type: 'index', index: Number(inner) }); continue; }
      // 不支持的过滤器：整条规则判无效
      return null;
    }
    i += 1;
  }
  return tokens;
}

function jsonPathEval(data, tokens) {
  if (!tokens) return [];
  let cur = [data];
  for (const t of tokens) {
    const next = [];
    for (const v of cur) {
      if (v == null) continue;
      if (t.type === 'key') {
        if (typeof v === 'object' && !Array.isArray(v) && t.key in v) next.push(v[t.key]);
      } else if (t.type === 'index') {
        if (Array.isArray(v)) {
          const idx = t.index < 0 ? v.length + t.index : t.index;
          if (idx >= 0 && idx < v.length) next.push(v[idx]);
        }
      } else if (t.type === 'wildcard') {
        if (Array.isArray(v)) next.push(...v);
        else if (v && typeof v === 'object') next.push(...Object.values(v));
      } else if (t.type === 'slice') {
        if (Array.isArray(v)) {
          const from = t.from == null ? 0 : (t.from < 0 ? v.length + t.from : t.from);
          const to = t.to == null ? v.length : (t.to < 0 ? v.length + t.to : t.to);
          next.push(...v.slice(from, to));
        }
      } else if (t.type === 'descend') {
        const hunt = (node) => {
          if (node == null) return;
          if (Array.isArray(node)) { for (const c of node) hunt(c); return; }
          if (typeof node === 'object') {
            if (!t.key) { next.push(node); }
            else if (t.key in node) next.push(node[t.key]);
            for (const v2 of Object.values(node)) hunt(v2);
          }
        };
        hunt(v);
      }
    }
    cur = next;
  }
  return cur;
}

function parseJsonSafe(body) {
  try { return JSON.parse(body); } catch (_) { return undefined; }
}

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function byJsonPath(body, expr) {
  const data = parseJsonSafe(body);
  if (data === undefined) return '';
  const vals = jsonPathEval(data, jsonPathTokens(expr));
  for (const v of vals) {
    const t = asText(v);
    if (t) return t;
  }
  return '';
}

function byJsonPathAll(body, expr) {
  const data = parseJsonSafe(body);
  if (data === undefined) return [];
  return jsonPathEval(data, jsonPathTokens(expr)).map(asText).filter(Boolean);
}

/**
 * 取 JSONPath 的**原始值**（对象 / 数组不转成字符串）（v1.19.1）。
 *
 * `<js>…</js>$.data` 这种「JS 后面接一段 JSONPath」的规则里，
 * `$.data` 经常是一个对象（详情）或数组（章节列表），
 * 而 byJsonPath 只认标量 —— 对象会被 asText 转成空串，续接就断了。
 * 这里直接返回 jsonPathEval 的原始结果，由调用方决定怎么用。
 */
function pickRaw(body, expr) {
  let data = body;
  if (typeof body === 'string') data = parseJsonSafe(body);
  if (data === undefined) return undefined;
  const e = stripPrefix(String(expr || '').trim(), 'jsonpath');
  try {
    const vals = jsonPathEval(data, jsonPathTokens(e));
    return vals.length ? vals[0] : undefined;
  } catch (_) { return undefined; }
}

/**
 * `<js>…</js>$.data` / `<js>…</js>$.content` 的尾段续接（v1.19.1）。
 * 先跑完 JS 拿到中间结果（JSON 文本 / 对象），再用尾段普通规则继续取。
 * 尾段是纯 JSONPath 时返回**原始值**（对象/数组保留形态），
 * 否则按普通规则抽成字符串。worker 与主线程共用这一份实现。
 */
function applyTail(head, tail) {
  const t = String(tail || '').trim();
  if (!t) return head;
  if (head == null) return '';
  if (/^\$[.[]/.test(t) || /^@?json(path)?:/i.test(t)) {
    const raw = pickRaw(head, t);
    if (raw === undefined || raw === null) return '';
    return (typeof raw === 'object') ? JSON.stringify(raw) : String(raw);
  }
  const s = (typeof head === 'object') ? JSON.stringify(head) : String(head);
  try { return String(pick(s, t, '') || ''); } catch (_) { return ''; }
}

/* ============================== 正则 ==============================
 * 写法：re:/书名：(.*?)</  或  re:/<h1>(.+?)<\/h1>/is
 * 分隔符可用 / 或 # 或 ~；尾随 flag 支持 i s m g。
 * 无分隔符时整串当正则，取第 1 个捕获组（无捕获组取整体）。
 */

function parseRegexRule(expr) {
  const s = String(expr || '').trim();
  const m = /^([/#~])(.*)\1([gimsuy]*)$/s.exec(s);
  if (m) return { re: new RegExp(m[2], m[3].replace(/g/g, '')), global: m[3].includes('g') };
  return { re: new RegExp(s), global: false };
}

function byRegex(body, expr) {
  const { re } = parseRegexRule(expr);
  const m = re.exec(String(body || ''));
  if (!m) return '';
  return String(m[1] !== undefined ? m[1] : m[0]).trim();
}

function byRegexAll(body, expr) {
  const { re } = parseRegexRule(expr);
  const out = [];
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : 'g' + re.flags);
  let m;
  while ((m = g.exec(String(body || '')))) {
    out.push(String(m[1] !== undefined ? m[1] : m[0]).trim());
    if (m.index === g.lastIndex) g.lastIndex += 1;  // 零宽匹配保护
  }
  return out.filter(Boolean);
}

/* ============================== 匹配度 ==============================
 * 书源搜索结果没有"标准答案"，用标题相似度作为排序依据。
 * 打分维度：完全相等 > 前缀命中 > 包含 > 词序列重合；作者命中额外加权。
 */

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[《》「」『』()（）\[\]【】:：,，.。!！?？'"“”‘’·—\-_\/\\]/g, '');
}

function bigrams(s) {
  const t = normalize(s);
  const out = [];
  for (let i = 0; i < t.length - 1; i += 1) out.push(t.slice(i, i + 2));
  if (t.length === 1) out.push(t);
  return out;
}

/**
 * 相似度：Dice(bigram) 与「短串覆盖率」的加权。
 * 纯 Dice 对"夜航"这种被"夜航西飞"完整包含的短查询给分过低（0.5），
 * 而书源搜索恰恰常见"打个前缀看有没有"的用法，所以混入覆盖率：
 *    coverage = 命中 bigram 数 / 短串 bigram 数
 * 两者 7:3 加权，identical 仍为 1，完全无关仍为 0。
 */
function similarity(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.length || !B.length) return 0;
  const pool = new Map();
  for (const g of B) pool.set(g, (pool.get(g) || 0) + 1);
  let hit = 0;
  for (const g of A) {
    const n = pool.get(g) || 0;
    if (n > 0) { hit += 1; pool.set(g, n - 1); }
  }
  const dice = (2 * hit) / (A.length + B.length);
  const coverage = hit / Math.min(A.length, B.length);
  return Math.min(1, 0.7 * dice + 0.3 * coverage);
}

/**
 * 计算一条结果与关键词的匹配度（0–100）
 * @param {object} item  { name, author }
 * @param {string} kw    关键词
 * @param {'exact'|'fuzzy'} mode 精准 / 模糊
 */
function scoreItem(item, kw, mode) {
  const name = item && item.name ? item.name : '';
  const nk = normalize(name);
  const q = normalize(kw);
  if (!q) return 0;

  let score = 0;
  if (nk === q) score = 100;
  else if (nk.startsWith(q)) score = 88;
  else if (nk.includes(q)) score = 76;
  else score = Math.round(similarity(nk, q) * 70);

  // 作者命中：用户也可能搜"作者名"
  const author = normalize(item && item.author);
  if (author && q && author.includes(q)) score = Math.max(score, 72);
  // 关键词被完整覆盖的短标题略微靠前（避免"夜航西飞全集精校版"盖过"夜航西飞"）
  if (nk.includes(q) && nk.length > q.length) score -= Math.min(8, nk.length - q.length);

  score = Math.max(0, Math.min(100, score));
  item.matchScore = score;
  // 精确模式的判据：标题规范化后包含关键词即为"精准命中"
  item.exact = nk === q || nk.startsWith(q) || nk.includes(q);
  return score;
}

/** 按模式过滤 + 排序（精准模式只留 exact，模糊模式全留） */
function rank(items, kw, mode = 'fuzzy') {
  const scored = items.map((it) => {
    scoreItem(it, kw, mode);
    return it;
  });
  const pool = mode === 'exact' ? scored.filter((it) => it.exact) : scored;
  pool.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    // 同分：标题短的优先（更像"原书"），再按来源名稳定排序
    const la = String(a.name || '').length, lb = String(b.name || '').length;
    if (la !== lb) return la - lb;
    return String(a.sourceName || '').localeCompare(String(b.sourceName || ''));
  });
  return pool;
}

/** 作者是否可视为同一人：空值不参与判断，其余按前缀相容 */
function authorCompatible(a, b) {
  const x = normalize(a), y = normalize(b);
  if (!x || !y) return true;            // 一方缺作者时不阻断归并
  if (x === y) return true;
  return x.startsWith(y) || y.startsWith(x);
}

/** 书名是否可视为同一本：完全相等，或一方是另一方的前缀/包含（短串至少 2 字） */
function titleCompatible(a, b) {
  const x = normalize(a), y = normalize(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = short === x ? y : x;
  return short.length >= 2 && long.includes(short);
}

/**
 * 聚合去重：同一本书在不同源出现时合并，其余源记为换源候选。
 * 归并判据为「书名相容 + 作者相容」，而不是死板的字符串相等——
 * 书源站常出现「夜航西飞」/「夜航西飞全集精校版」、「柏瑞尔」/「柏瑞尔·马卡姆」
 * 这类同书不同写法，靠死等号会把它们拆成多条，换源列表就失效了。
 */
function aggregate(items) {
  const groups = [];
  for (const it of items) {
    let g = groups.find((x) => titleCompatible(x.name, it.name) && authorCompatible(x.author, it.author));
    if (!g) {
      g = Object.assign({}, it, { sources: [] });
      groups.push(g);
    }
    g.sources.push({
      sourceName: it.sourceName,
      sourceUrl: it.sourceUrl,
      /* v1.15.0（#1）：来源唯一标识，供渲染层精确找回书源（防重名错配） */
      sourceId: it.sourceId || '',
      link: it.link,
      /*
       * v1.15.0（#2）：把这一条书源自己报出的书名也记下来。
       * 聚合判据是「书名相容」（包含即算同一本），所以同一组里可能混着
       * 「夜航西飞」和「夜航西飞全集精校版」两种标题。换源面板要让用户看见
       * 每个源到底给的是哪本书，否则切过去发现是删减版/合集都不知道为什么。
       */
      name: it.name || '',
      author: it.author || '',
      lastChapter: it.lastChapter || '',
      status: it.status || '',
      matchScore: it.matchScore || 0,
    });
    // 主条目保留匹配度最高的那份元数据（sources 不能被覆盖掉）
    if ((it.matchScore || 0) > (g.matchScore || 0)) {
      const keepSources = g.sources;
      Object.assign(g, it, { sources: keepSources });
    }
    // 补全缺失字段
    for (const f of ['cover', 'intro', 'author', 'lastChapter', 'status', 'wordCount']) {
      if (!g[f] && it[f]) g[f] = it[f];
    }
  }
  return groups.map((g) => {
    g.sourceCount = g.sources.length;
    return g;
  });
}

/**
 * 把「列表规则」解析成节点数组（书源里的 bookList / chapterList 用）。
 * 列表规则几乎总是 CSS，但为了兼容也接受 XPath 与「以 $ 开头的 JSONPath」——
 * 后两者在这里返回不了节点，交给调用方退回 itemPick 逐个抽。
 * @returns {{nodes: Array, json: *}}  nodes 为空且 json 非空表示走 JSON 列表
 */
function nodesOf(body, rule, env) {
  let s = String(rule || '').trim();
  if (!s) return { nodes: [], json: null };
  // Legado 列表规则前加 `-` 表示整个列表倒序（目录页常见「最新章节在前」）
  let reverse = false;
  if (s.startsWith('-')) { reverse = true; s = s.slice(1).trim(); }
  const finish = (r) => {
    if (reverse) {
      if (r.nodes && r.nodes.length) r.nodes = r.nodes.slice().reverse();
      if (r.json && r.json.length) r.json = r.json.slice().reverse();
    }
    return r;
  };
  const jsEnv = Object.assign({ baseUrl: '', result: body }, env || {});
  /*
   * v1.19.1：列表规则也可以写成 `<js>…</js>$.data`（大灰狼的 ruleToc.chapterList
   * 就是这种写法：先在 JS 里 java.ajax 拉目录并整理成 JSON，再 `</js>$.data` 取列表）。
   * JS 求值后接一段普通列表规则（JSONPath / CSS），结果照样当列表用。
   */
  const sp = splitJsTail(s);
  if (sp.tail) {
    const js = runJs(s.slice(0, s.length - sp.tail.length).trim(), jsResult(body), jsEnv);
    return nodesOf(js, sp.tail, env);
  }
  if (isJsRule(s)) {
    /*
     * 纯 JS 列表规则：脚本通常返回一段 JSON（数组或含数组的对象）或 HTML。
     * 是 JSON 就按「根对象/根数组」交给 JSON 引擎，否则按 HTML 长 DOM 解析。
     */
    const js = runJs(s, jsResult(body), jsEnv);
    const t = String(js || '').trim();
    if (!t) return finish({ nodes: [], json: null });
    if (/^[\[{]/.test(t)) {
      try {
        const j = JSON.parse(t);
        if (Array.isArray(j)) return finish({ nodes: [], json: j.length ? j : null });
        if (j && typeof j === 'object') {
          const arr = Object.values(j).find((v) => Array.isArray(v));
          return finish({ nodes: [], json: arr && arr.length ? arr : null });
        }
      } catch (_) { /* 不是 JSON，按 HTML 处理 */ }
    }
    const nodes = cssNodes(t, 'body');
    return finish({ nodes, json: null });
  }
  if (/^\$[.[]/.test(s) || /^@?json(path)?:/i.test(s)) {
    const data = parseJsonSafe(body);
    if (data === undefined) return { nodes: [], json: null };
    const vals = jsonPathEval(data, jsonPathTokens(stripPrefix(s, 'jsonpath')));
    /*
     * v1.19.1：`$.data` 这种「末段本身就是数组」的 JSONPath，jsonPathEval 会把
     * 整个数组当成**一个**值返回（`[ [ {...}, {...} ] ]`）。不摊平的话，
     * searchSource 的 `if (json)` 只会拿到 1 个「对象」，而它其实是个数组：
     * JSON.stringify 后 field 规则按 `$.book_name` 在数组上取不到值，
     * 结果每一本聚合书源（大灰狼等）都只出 1 条空书名 → 「搜索无结果」。
     * 摊平到「真正的列表项」：若结果里恰好只有一个数组元素，就展开它。
     */
    const flat = (vals.length === 1 && Array.isArray(vals[0])) ? vals[0] : vals;
    return finish({ nodes: [], json: flat.length ? flat : null });
  }
  if (engineOf(s) === 'xpath') {
    const r = xpathNodes(body, stripPrefix(s, 'xpath'));
    return finish({ nodes: r.kind === 'node' ? r.nodes : [], json: null });
  }
  /*
   * CSS 列表规则必须先把 `@css:` / `css:` 前缀剥掉。
   * 之前这里直接把整串丢给 splitCssField，`@css:div#a > div[id^="post-"]`
   * 的 `@` 被当成字段分隔符吃掉，剩下 `css:div#a > ...`——一个永远选不中
   * 任何节点的无效选择器，于是 bookList 拿到 0 项，整条搜索链路返回空。
   * 这是「导入书源后搜索无结果、提示规则失效」的直接根因。
   */
  const core = stripPrefix(splitReplace(s).body, 'css');
  const { sel, idx, excl } = splitCssField(core);
  const nodes = sel ? sliceNodes(cssNodes(body, sel), idx, excl) : [];
  return finish({ nodes, json: null });
}

module.exports = {
  engineOf, pick, pickAll, scoreItem, rank, aggregate,
  similarity, normalize, splitAlternatives, splitReplace, nodesOf,
  pickRaw, applyTail, isTplRule, evalTplRule, jsResult,
  // 供测试直接调用
  _byRegex: byRegex, _byRegexAll: byRegexAll,
  _byXPath: byXPath, _byXPathAll: byXPathAll,
  _byJsonPath: byJsonPath, _byJsonPathAll: byJsonPathAll,
  _byCss: byCss, _byCssAll: byCssAll,
  _splitCssField: splitCssField,
};
