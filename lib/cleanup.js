'use strict';
/**
 * v1.15.0（#3）替换与净化规则引擎。
 *
 * 阅读器的「净化」需求在各个阅读 App 里都是标配：正文里混进广告行、
 * 章节末尾的「本章未完，请点击下一页」、站点水印、全角空格缩进……
 * 这些东西每本书、每个书源都不一样，只能由用户自己维护一张规则表。
 *
 * 本模块只做两件事：
 *   1. parse(text) —— 把用户给的文件 / 网址 / 粘贴内容解析成规则数组；
 *   2. apply(text, rules) —— 把启用中的规则依次套到正文上。
 *
 * 支持的输入形态（自动识别，不需要用户选「格式」）：
 *
 *   A. JSON 数组（推荐，和 Legado 的 replaceRule 语义对齐）
 *      [{"name":"去掉广告行","pattern":"^本章未完.*$","replacement":"","regex":true,"scope":"line"}]
 *
 *   B. JSON 对象包一层
 *      {"rules":[...]}  /  {"replaceRules":[...]}
 *
 *   C. 纯文本「查找 => 替换」逐行
 *      本章未完，请点击下一页 => 
 *      一秒记住【..】 => 
 *      注意：`=>` 左侧按字面量匹配，除非用 /正则/ 包裹
 *
 *   D. 纯文本「/正则/替换/标志」逐行
 *      /【[^】]*】//g
 *
 * 为什么同时支持四种：用户手上的规则来源五花八门（自己整理的 txt、
 * 从别处导出的 json、论坛里贴的一行正则），要求他们先转格式等于把功能废了。
 */

/** 规则唯一标识：内容哈希，便于导入去重（同一条规则重复导入不会叠加） */
function rid(s) {
  let h = 5381;
  const t = String(s || '');
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
  return 'cl-' + h.toString(36);
}

/**
 * 单条规则规范化。
 * 字段含义：
 *   name     显示名（缺省由 pattern 截取）
 *   pattern  查找内容；regex 为真时按正则解释
 *   replacement 替换为（可以空串，表示删除）
 *   regex    是否正则（缺省按「是否被 / 包裹」推断）
 *   scope    line=逐行处理（默认） / text=整篇处理
 *   enabled  是否启用
 *   hits     应用次数（运行时统计，落库但无意义，仅用于排序展示）
 */
function normalizeRule(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') return normalizeRule(parseLine(raw));
  const pattern = raw.pattern != null ? String(raw.pattern)
    : (raw.from != null ? String(raw.from)
      : (raw.find != null ? String(raw.find) : (raw.regexp != null ? String(raw.regexp) : '')));
  if (!pattern) return null;
  const out = {
    name: String(raw.name || raw.title || '').trim() || pattern.slice(0, 24),
    pattern,
    replacement: raw.replacement != null ? String(raw.replacement)
      : (raw.to != null ? String(raw.to) : (raw.replace != null ? String(raw.replace) : '')),
    regex: raw.regex === true || raw.isRegex === true || (raw.regex !== false && looksRegex(pattern)),
    scope: raw.scope === 'text' ? 'text' : 'line',
    enabled: raw.enabled !== false,
    hits: Number(raw.hits) || 0,
  };
  /* 兜底：正则编译不了就退回字面量，别让一条坏规则废掉整张表 */
  if (out.regex) {
    try { new RegExp(out.pattern, 'g'); } catch (_) { out.regex = false; }
  }
  out.id = String(raw.id || '') || rid(out.pattern + '\u0000' + out.replacement + '\u0000' + (out.regex ? 1 : 0));
  return out;
}

/** 看起来像正则吗：以 / 开头并以 /flags 结尾 */
function looksRegex(s) {
  const t = String(s || '');
  return t.length > 2 && t.startsWith('/') && /\/[gimsuy]*$/.test(t);
}

/** 把「/pat/repl/flags」这种紧凑写法拆开 */
function splitCompact(s) {
  const t = String(s || '');
  const m = /^\/(.+?)\/([^/]*)\/([gimsuy]*)$/.exec(t);
  if (!m) return null;
  /* 紧凑写法允许带标志；缺 m 时补上，让 ^$ 在整篇模式下也能按行生效 */
  const flags = /m/.test(m[3]) ? m[3] : m[3] + 'm';
  return { pattern: m[1], replacement: m[2], regex: true, flags };
}

/**
 * 解析单行文本规则。
 * 优先级：/正则/替换/标志 > 「查找 => 替换」 > 「查找 == 替换」 > 单独一条查找（删除用）
 */
function parseLine(line) {
  let s = String(line || '');
  if (!s.trim()) return null;
  /* 允许用 # 或 // 开头写注释（但 // 也可能是正则开头，所以只认行首 #） */
  if (/^\s*#/.test(s)) return null;

  const compact = splitCompact(s.trim());
  if (compact) {
    return {
      pattern: compact.pattern, replacement: compact.replacement,
      regex: true, scope: 'text',
      name: s.trim().slice(0, 24),
    };
  }
  let m = /^(.*?)\s*(?:=>|==>|⇒)\s*(.*)$/.exec(s);
  if (m) {
    return { pattern: m[1], replacement: m[2], regex: looksRegex(m[1]) ? true : false };
  }
  m = /^(.*?)\s*(?:==|＝＞)\s*(.*)$/.exec(s);
  if (m) {
    return { pattern: m[1], replacement: m[2], regex: looksRegex(m[1]) ? true : false };
  }
  /* 只有左边：语义是「删掉这一串」 */
  return { pattern: s, replacement: '', regex: looksRegex(s) };
}

/**
 * 解析任意来源的规则文本。
 * @returns {{rules: Array, form: string, errors: string[]}}
 */
function parse(text) {
  const out = { rules: [], form: 'text', errors: [] };
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
  if (!raw) return out;

  /* 先试 JSON：以 { 或 [ 开头才试，避免把普通文本丢进 JSON.parse 报一堆错 */
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let data = null;
    try { data = JSON.parse(raw); } catch (e) {
      out.errors.push('JSON 解析失败：' + (e.message || String(e)));
    }
    if (data) {
      let arr = data;
      if (!Array.isArray(arr)) {
        arr = data.rules || data.replaceRules || data.cleanup || data.list || [];
        if (!Array.isArray(arr)) arr = [];
      }
      out.form = 'json';
      arr.forEach((r, i) => {
        const n = normalizeRule(r);
        if (n) out.rules.push(n);
        else out.errors.push(`第 ${i + 1} 条规则缺少 pattern，已跳过`);
      });
      return out;
    }
    /* JSON 坏了就继续按文本试，说不定只是一行普通替换 */
  }

  out.form = 'text';
  raw.split(/\r?\n/).forEach((line, i) => {
    const n = normalizeRule(line);
    if (n) out.rules.push(n);
    else if (line.trim() && !/^\s*#/.test(line)) {
      /* 单行里没有 => 也没有 /.../，仍按「删除这一串」处理，不报错 */
    }
  });
  return out;
}

/* ---------------- 应用 ---------------- */

/** 编译一条规则成可复用的器（directions: 每次 apply 重建会拖慢整篇处理） */
function compile(rule) {
  if (!rule || !rule.pattern) return null;
  if (rule.regex) {
    /*
     * 正则统一带 g + m。
     * g 是必须的（要替换全部匹配）；m 也是必须的 —— 用户写 `^本章未完.*$`
     * 时想表达的是「按行匹配」，没有 m 标志时 ^ 只认整篇开头、$ 只认结尾，
     * 一条都不会命中。逐行模式下 m 无副作用（每段本来就只有一行）。
     */
    try { return { type: 're', re: new RegExp(rule.pattern, 'gm') }; } catch (_) { return null; }
  }
  return { type: 'lit', s: rule.pattern };
}

/**
 * 把启用中的规则套到正文上。
 *
 * scope 的差别很关键：
 *   line —— 逐行判断。正则里的 ^ $ 只对单行生效，用 `^广告.*$` 能精确清掉
 *           整行广告而不误伤正文中出现同样字样的句子；
 *   text —— 整篇一次性替换。适合跨行匹配（`\n{3,}` → `\n\n`）这类需求。
 *
 * 逐行模式还要保住段落结构：把行拆开处理完再拼回去，不能顺手 trim，
 * 否则正文缩进（很多站点用全角空格做首行缩进）会被一起吃掉。
 */
function apply(text, rules) {
  let s = String(text == null ? '' : text);
  const list = Array.isArray(rules) ? rules : [];
  for (const r of list) {
    if (!r || r.enabled === false) continue;
    const c = compile(r);
    if (!c) continue;
    const rep = String(r.replacement == null ? '' : r.replacement);
    if (r.scope === 'text') {
      s = c.type === 're' ? s.replace(c.re, rep) : splitJoin(s, (line) => line.split(c.s).join(rep));
    } else {
      /* 逐行：保留换行符本身，只替换行内容 */
      s = splitJoin(s, (line) => (c.type === 're' ? line.replace(c.re, rep) : line.split(c.s).join(rep)));
    }
  }
  return s;
}

/** 按行处理再拼回，换行风格（\r\n / \n）原样保留 */
function splitJoin(s, fn) {
  const parts = String(s).split(/(\r?\n)/);
  for (let i = 0; i < parts.length; i += 2) parts[i] = fn(parts[i]);
  return parts.join('');
}

/** 统计一条规则在给定文本里能命中多少处（界面上给「试一下」按钮用） */
function count(text, rule) {
  const c = compile(rule);
  if (!c) return 0;
  const s = String(text || '');
  let n = 0;
  if (c.type === 'lit') {
    if (!c.s) return 0;
    let at = 0;
    while (true) {
      const i = s.indexOf(c.s, at);
      if (i < 0) break;
      n += 1; at = i + c.s.length;
    }
    return n;
  }
  const m = s.match(c.re);
  return m ? m.length : 0;
}

/** 单条规则的「样例预览」：把命中的第一处前后文截出来 */
function preview(text, rule, pad) {
  const c = compile(rule);
  if (!c) return '';
  const s = String(text || '');
  const p = pad == null ? 40 : pad;
  let idx = -1, len = 0;
  if (c.type === 'lit') {
    idx = s.indexOf(c.s);
    len = c.s.length;
  } else {
    const re = new RegExp(c.re.source, c.re.flags.replace('g', ''));
    const m = re.exec(s);
    if (m) { idx = m.index; len = m[0].length; }
  }
  if (idx < 0) return '';
  return s.slice(Math.max(0, idx - p), idx + len + p).replace(/\n/g, '⏎');
}

module.exports = {
  parse, apply, count, preview,
  normalizeRule, looksRegex, splitCompact, parseLine, rid,
};
