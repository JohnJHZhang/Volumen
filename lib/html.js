'use strict';
/**
 * 极小 HTML 解析器 + CSS 选择器（子集）+ 字段抽取。
 * 支持: tag / .class / #id / [attr] / [attr=v] / [attr*=v] / [attr^=v] / [attr$=v]
 *       后代空格 / 子代 > / :first-child / :nth-child(n) / :eq(n)
 * 抽取: "selector@text|@html|@href|@src|@attrname" 以及 "|" 备用选择器、","  多选择器
 */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr']);

function parse(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  const src = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m, last = 0;

  const appendText = (txt) => {
    if (!txt) return;
    const t = txt.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    if (t.trim()) cur.children.push({ tag: '#text', text: t, attrs: {}, children: [], parent: cur });
  };

  while ((m = re.exec(src))) {
    appendText(src.slice(last, m.index));
    last = re.lastIndex;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || '';
    const selfClose = m[4] === '/';

    if (closing) {
      let n = cur;
      while (n && n.tag !== tag) n = n.parent;
      if (n && n.parent) cur = n.parent;
      continue;
    }
    if (tag === 'script' || tag === 'style') {
      const end = src.toLowerCase().indexOf('</' + tag, last);
      if (end > -1) { last = end; re.lastIndex = end; }
    }
    const attrs = {};
    const aRe = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let a;
    while ((a = aRe.exec(attrStr))) {
      attrs[a[1].toLowerCase()] = a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : '';
    }
    const node = { tag, attrs, children: [], parent: cur };
    cur.children.push(node);
    if (!selfClose && !VOID.has(tag)) cur = node;
  }
  appendText(src.slice(last));
  return root;
}

function textOf(node) {
  if (!node) return '';
  if (node.tag === '#text') return node.text;
  return node.children.map(textOf).join('');
}

function htmlOf(node) {
  if (!node) return '';
  if (node.tag === '#text') return node.text;
  const a = Object.entries(node.attrs || {}).map(([k, v]) => ` ${k}="${v}"`).join('');
  const inner = node.children.map(htmlOf).join('');
  if (node.tag === '#root') return inner;
  return `<${node.tag}${a}>${inner}</${node.tag}>`;
}

function allNodes(root) {
  if (!root._flat) {
    const out = [];
    (function walk(n) {
      for (const c of n.children) { if (c.tag !== '#text') out.push(c); walk(c); }
    })(root);
    root._flat = out;
  }
  return root._flat;
}

function splitSelector(sel) {
  // 返回 [[comp, combinator], ...]
  const parts = [];
  let buf = '';
  let comb = '';
  const s = sel.trim();
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '>') { if (buf.trim()) parts.push([buf.trim(), comb]); buf = ''; comb = '>'; i++; continue; }
    if (/\s/.test(ch)) { if (buf.trim()) { parts.push([buf.trim(), comb]); buf = ''; comb = ' '; } i++; continue; }
    if (ch === '[') {
      const end = s.indexOf(']', i);
      buf += s.slice(i, end + 1); i = end + 1; continue;
    }
    /*
     * v1.16.0（#1）：括号内的内容整体吞掉，不参与空格切分。
     * `a:contains(查看 目录)` 这种带空格的选择器，以前会被从中间劈成
     * 两段（`a:contains(查看` 和 `目录)`），第二段直接被当成标签名丢弃。
     * 现在跳过整对括号，选择器保持完整。
     */
    if (ch === '(') {
      const end = s.indexOf(')', i);
      if (end > 0) { buf += s.slice(i, end + 1); i = end + 1; continue; }
    }
    buf += ch; i++;
  }
  if (buf.trim()) parts.push([buf.trim(), comb]);
  return parts;
}

function matchCompound(node, comp) {
  if (node.tag === '#text') return false;
  let tag = comp.match(/^[a-zA-Z][\w-]*/);
  let rest = comp;
  if (tag) { if (node.tag !== tag[0].toLowerCase()) return false; rest = comp.slice(tag[0].length); }
  else if (comp.startsWith('*')) rest = comp.slice(1);

  // 伪类：:first-child / :last-child / :nth-child(n) / :eq(n) / :contains(s)
  // 注意 p[1] 是**整段**（含括号里的数字），判断类目时要先剥掉括号部分——
  // 早先直接拿 p[1] 和 'nth-child' / 'eq' 比较，永远不相等，
  // 于是这两个伪类一直被静默忽略（等价于无条件匹配）。
  const pseudoRe = /:(first-child|last-child|nth-child\(\s*(-?\d+)\s*\)|eq\(\s*(-?\d+)\s*\)|contains\(\s*([^)]*?)\s*\))/g;
  let p;
  while ((p = pseudoRe.exec(rest))) {
    const name = p[1].replace(/\(.*$/, '');
    const sibs = node.parent ? node.parent.children.filter((c) => c.tag !== '#text') : [node];
    const idx = sibs.indexOf(node);
    if (name === 'first-child' && idx !== 0) return false;
    if (name === 'last-child' && idx !== sibs.length - 1) return false;
    if (name === 'nth-child') {
      // CSS 语义：1-based，支持负数从尾部数
      const n = Number(p[2]);
      if (idx !== (n < 0 ? sibs.length + n : n - 1)) return false;
    }
    if (name === 'eq') {
      // jQuery 语义：0-based，支持负数从尾部数
      const n = Number(p[3]);
      if (idx !== (n < 0 ? sibs.length + n : n)) return false;
    }
    /*
     * :contains(s) —— 本文件私有扩展，对应 Legado 的 `text.xxx` 段。
     * 语义是「自身或子孙文本里含有 s」，大小写不敏感、忽略首尾空白。
     * 补它的原因：一键制作书源会生成 `text.查看目录@href` 这类规则，
     * 若它只存在于导出文件里、本项目自己读不了，那「导出的源能不能用」
     * 就无从验证（导入自己的产物反而搜不到章节，是这个功能最刺眼的坑）。
     */
    if (name === 'contains') {
      const need = String(p[4] || '').trim().toLowerCase();
      if (need && !textOf(node).toLowerCase().includes(need)) return false;
    }
  }
  const clean = rest.replace(pseudoRe, '');

  const clsRe = /\.([\w-]+)/g;
  let c;
  while ((c = clsRe.exec(clean))) {
    const cls = (node.attrs.class || '').split(/\s+/);
    if (!cls.includes(c[1])) return false;
  }
  const idRe = /#([\w-]+)/g;
  let id;
  while ((id = idRe.exec(clean))) if (node.attrs.id !== id[1]) return false;

  const attrRe = /\[([\w:-]+)(?:([*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/g;
  let at;
  while ((at = attrRe.exec(clean))) {
    const name = at[1].toLowerCase();
    const op = at[2];
    const val = at[3] !== undefined ? at[3] : at[4] !== undefined ? at[4] : at[5];
    if (!(name in node.attrs)) return false;
    if (!op) continue;
    const actual = node.attrs[name];
    if (op === '=' && actual !== val) return false;
    if (op === '*=' && !actual.includes(val)) return false;
    if (op === '^=' && !actual.startsWith(val)) return false;
    if (op === '$=' && !actual.endsWith(val)) return false;
  }
  return true;
}

function select(root, selector) {
  const results = [];
  for (const s of selector.split(',').map((x) => x.trim()).filter(Boolean)) {
    const parts = splitSelector(s);
    if (!parts.length) continue;
    let pool = [root];
    for (let pi = 0; pi < parts.length; pi++) {
      const [comp, comb] = parts[pi];
      const depth = pi === 0 ? -1 : comb === '>' ? 1 : 0;
      const next = [];
      for (const base of pool) {
        if (depth === 0) {
          for (const n of allNodes(base)) if (matchCompound(n, comp) && !next.includes(n)) next.push(n);
        } else if (depth === 1) {
          for (const n of base.children) if (n.tag !== '#text' && matchCompound(n, comp)) next.push(n);
        } else {
          for (const n of allNodes(base)) if (matchCompound(n, comp) && !next.includes(n)) next.push(n);
        }
      }
      pool = next;
      if (!pool.length) break;
    }
    for (const n of pool) if (!results.includes(n)) results.push(n);
  }
  return results;
}

function extract(root, expr, baseUrl) {
  if (!expr) return '';
  const alternatives = String(expr).split('|');
  for (const alt of alternatives) {
    const trimmed = alt.trim();
    if (!trimmed) continue;
    const at = trimmed.lastIndexOf('@');
    let sel = trimmed, field = 'text';
    if (at > 0) { sel = trimmed.slice(0, at).trim(); field = trimmed.slice(at + 1).trim(); }
    const q = sel === '' || sel === 'this' ? [root] : (sel === 'root' ? [root] : select(root, sel));
    if (!q.length) continue;
    if (field === 'text') {
      const v = q.map((n) => textOf(n).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
      if (v) return v;
      continue;
    }
    if (field === 'html') {
      const v = q.map((n) => htmlOf(n)).join('\n');
      if (v) return v;
      continue;
    }
    const v = q.map((n) => n.attrs[field.toLowerCase()] || '').filter(Boolean).join('\n');
    if (!v) continue;
    if (baseUrl && (field === 'href' || field === 'src')) {
      try { return new URL(v.split('\n')[0], baseUrl).toString(); } catch (_) { return v.split('\n')[0]; }
    }
    return v.split('\n')[0];
  }
  return '';
}

function extractAll(root, expr, baseUrl) {
  const out = [];
  for (const alt of String(expr || '').split('|')) {
    const trimmed = alt.trim();
    if (!trimmed) continue;
    const at = trimmed.lastIndexOf('@');
    let sel = trimmed, field = 'text';
    if (at > 0) { sel = trimmed.slice(0, at).trim(); field = trimmed.slice(at + 1).trim(); }
    for (const n of select(root, sel)) {
      let v;
      if (field === 'text') v = textOf(n).replace(/\s+/g, ' ').trim();
      else if (field === 'html') v = htmlOf(n);
      else v = n.attrs[field.toLowerCase()] || '';
      if (v) out.push({ value: v, node: n });
    }
    if (out.length) break;
  }
  return out;
}

module.exports = { parse, select, extract, extractAll, textOf, htmlOf };
