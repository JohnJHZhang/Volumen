'use strict';
/**
 * 纯文本处理：编码嗅探（UTF-8 / UTF-16 / GBK-GB18030）、章节切分、字数统计。
 *
 * v1.19.0（#6）：新增 HTML / Markdown 的「结构化纯文本」转换。
 * 以前 .html / .md 走的是和 .txt 一模一样的 splitChapters —— HTML 的
 * 标签、<script>/<style> 内容、Markdown 的 `#`、`**`、链接语法会被原样当
 * 正文塞进阅读器，表现就是「打开后满屏标签 / 内容不全 / 没有目录」。
 * 现在按扩展名先把 HTML / MD 规整成「带章节标记的纯文本」，再切章节。
 */

function sniffDecode(buf) {
  // BOM
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(buf), encoding: 'UTF-16LE' };
  }
  if (buf.length > 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(buf), encoding: 'UTF-16BE' };
  }
  if (buf.length > 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'UTF-8' };
  }
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text: t, encoding: 'UTF-8' };
  } catch (_) {
    try {
      return { text: new TextDecoder('gb18030').decode(buf), encoding: 'GB18030' };
    } catch (_e) {
      return { text: buf.toString('latin1'), encoding: 'Latin-1' };
    }
  }
}

/* 常见 HTML 实体解码（够用即可，覆盖正文里会出现的那些） */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&emsp;/g, '\u2003')
    .replace(/&ensp;/g, '\u2002')
    .replace(/&thinsp;/g, '\u2009')
    .replace(/&ldquo;/g, '\u201c').replace(/&rdquo;/g, '\u201d')
    .replace(/&lsquo;/g, '\u2018').replace(/&rsquo;/g, '\u2019')
    .replace(/&hellip;/g, '\u2026').replace(/&mdash;/g, '\u2014').replace(/&ndash;/g, '\u2013')
    .replace(/&middot;/g, '\u00b7').replace(/&times;/g, '\u00d7').replace(/&divide;/g, '\u00f7')
    .replace(/&copy;/g, '\u00a9').replace(/&reg;/g, '\u00ae').replace(/&deg;/g, '\u00b0')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#0?39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch (_e) { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(Number(d)); } catch (_e) { return ''; }
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&'); // &amp; 放最后，避免二次解码
}

/**
 * HTML → 带章节标记的纯文本。
 *   · 彻底丢掉 <script>/<style>/<head>/<!-- -->
 *   · h1~h6 转成独立成行的「章节标题行」，行首打 \u0002 记号（供精确切章）
 *   · 块级元素（p/div/li/br/tr/section/article/blockquote…）转换为换行
 *   · 其余标签去掉只留文本，实体解码，压掉多余空白
 */
function htmlToText(html) {
  let s = String(html || '');
  // 去掉 BOM 之外的控制噪声
  s = s.replace(/\r\n?/g, '\n');
  // 整块丢弃不可见 / 脚本内容
  s = s.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '');

  // 标题：规整为「\u0002标题文本」独立成行（\u0002 是精确切章记号，渲染前清掉）
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lv, inner) => {
    const txt = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return '\n\n' + HEAD_MARK + txt + '\n\n';
  });

  // 块级 / 换行类标签 → 换行
  s = s.replace(/<\/(p|div|section|article|header|footer|li|ul|ol|tr|table|blockquote|pre|h[1-6]|figure|figcaption)>/gi, '\n');
  s = s.replace(/<(br|hr)\s*\/?>/gi, '\n');
  s = s.replace(/<\/(td|th)>/gi, '\t');
  s = s.replace(/<li\b[^>]*>/gi, '\n');
  s = s.replace(/<p\b[^>]*>/gi, '\n');

  // 丢掉剩余所有标签
  s = s.replace(/<[^>]+>/g, '');
  // 实体解码
  s = decodeEntities(s);
  // 压空白：每行去首尾空格（保留行首 \u0002 记号）、把超过 2 个连续空行压成 1 个空行
  s = s.split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trimEnd()).join('\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/* 章节标题行记号：仅在转换阶段内部使用，splitHtmlMd 切完即清除 */
const HEAD_MARK = '\u0002';

/**
 * Markdown → 带章节标记的纯文本。
 *   · `# 标题` / `## 标题` 等转成「\u0002标题」独立成行（供精确切章）
 *   · 去掉 **强调** / *斜体* / `代码` / 链接保留文字 / 图片丢弃 / 引用去 >
 *   · 代码块 ``` 内容原样保留（不做行内清洗）
 */
function mdToText(md) {
  const src = String(md || '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const out = [];
  let inFence = false;
  for (let raw of lines) {
    const fence = /^\s*(```|~~~)/.test(raw);
    if (fence) { inFence = !inFence; continue; } // 去掉围栏行本身，正文保留
    if (inFence) { out.push(raw); continue; }

    let line = raw;
    // ATX 标题：# ~ ###### → 章节标题行（去掉 # 和尾部 #）
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const title = inlineClean(h[2]).trim();
      out.push('');
      out.push(HEAD_MARK + title);
      out.push('');
      continue;
    }
    // 分隔线 / 表格分隔 → 空行
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(''); continue; }
    // 引用：去掉开头 >
    line = line.replace(/^\s{0,3}>\s?/, '');
    // 列表符号：- * + 或 1. → 保留内容，去掉项目符号
    line = line.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/, '');
    out.push(inlineClean(line));
  }
  let s = out.join('\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/* Markdown 行内语法清洗 */
function inlineClean(s) {
  return String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')              // 图片丢弃
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')            // 链接保留文字
    .replace(/`([^`]+)`/g, '$1')                        // 行内代码
    .replace(/(\*\*|__)(.*?)\1/g, '$2')                 // 粗体
    .replace(/(\*|_)(.*?)\1/g, '$2')                    // 斜体
    .replace(/~~(.*?)~~/g, '$1')                        // 删除线
    .replace(/[ \t]+/g, ' ');
}

/* v1.19.3（#1）：TXT 切章识别更多章节标题形态（「01-99」「第一话 01」「****(01)」「[12]」） */
const chapterOrder = require('./chapter-order');

const CHAPTER_RE = new RegExp(
  '^[\\s　]*(?:' +
  /* v1.19.4（#1）：范围型「第243-252章」「第12－20节」 */
  '第[零一二三四五六七八九十百千万两0-9]+\\s*[-–—~～－−]\\s*[零一二三四五六七八九十百千万两0-9]+[章节回卷篇集部幕话]' +
  '|第[零一二三四五六七八九十百千万两0-9]+[章节回卷篇集部幕话]' +
  '|Chapter\\s+\\d+' +
  '|CHAPTER\\s+\\d+' +
  '|[Ss]ection\\s+\\d+' +
  '|序章|楔子|引子|前言|序言|序$|后记|尾声|终章|番外' +
  ')[^\\n]{0,40}$',
  'm'
);

/* 扩展形态：连字符编号 / 括号编号 / 方括号编号 / 纯数字开头（需配合标题特征校验） */
/* v1.19.4（#1）：补上范围型写法（「（243-252）」「第243-252章」）与全角连字符 */
const LOOSE_CHAPTER_RE = new RegExp(
  '^(?:' +
  '\\d{1,4}\\s*[-–—~～－−]\\s*(?:\\d{1,4}|[^\\s\\d])' +
  '|.{0,24}[（(]\\s*(?:\\d{1,4}|[零一二三四五六七八九十百千两]{1,6})' +
  '\\s*(?:[-–—~～－−]\\s*(?:\\d{1,4}|[零一二三四五六七八九十百千两]{1,6})\\s*)?[）)]' +
  '|.{0,16}[\\[【〔]\\s*(?:\\d{1,4}|[零一二三四五六七八九十百千两]{1,6})' +
  '\\s*(?:[-–—~～－−]\\s*(?:\\d{1,4}|[零一二三四五六七八九十百千两]{1,6})\\s*)?[\\]】〕]' +
  '|\\d{1,3}\\s+\\S' +
  ')[^\\n]*$'
);

function isChapterLine(t) {
  if (!t || t.length > 40) return false;
  if (CHAPTER_RE.test(t)) return true;
  /* 扩展形态：必须能解析出序号，且整行不像正文句子 */
  if (!LOOSE_CHAPTER_RE.test(t)) return false;
  if (/[。！？；…]/.test(t)) return false;
  const n = chapterOrder.chapterNum(t);
  return !!(n && Number.isFinite(n.num));
}

function splitChapters(text) {
  const norm = String(text || '').replace(/\r\n?/g, '\n');
  const lines = norm.split('\n');
  const marks = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    if (t.length > 40) return;
    if (isChapterLine(t)) marks.push({ line: i, title: t });
  });

  // 标记过少或过密则视为无章节结构（按非空行数衡量，避免短篇被误判）
  const nonEmpty = lines.filter((l) => l.trim()).length;
  if (marks.length < 2 || marks.length > Math.max(3, nonEmpty * 0.62)) {
    return [{ title: '', text: norm.trim() }];
  }

  const chapters = [];
  const head = lines.slice(0, marks[0].line).join('\n').trim();
  if (head.length > 80) chapters.push({ title: '开始', text: head });

  marks.forEach((m, idx) => {
    const end = idx + 1 < marks.length ? marks[idx + 1].line : lines.length;
    const body = lines.slice(m.line + 1, end).join('\n').trim();
    if (body.length === 0 && idx + 1 === marks.length) return;
    chapters.push({ title: m.title, text: body });
  });
  return chapters.length ? chapters : [{ title: '', text: norm.trim() }];
}

/**
 * 按「标题行」切章节 —— 用于 HTML / Markdown。
 * HTML 的 h1~h6、Markdown 的 # 标题在转换时已被规整成「独立成行、前后空行」
 * 的短标题行；这里据此切，比 CHAPTER_RE（只认「第 N 章」式）更贴合这两类文档。
 *
 * markLines：判定某一行是否标题行的函数（拿到 trim 后的行文本与上下文）。
 * 兜底：若切出来的章节 < 2，退回 splitChapters（可能是「第 N 章」式纯文本正文）。
 */
function splitByHeadings(text, headingLines) {
  const norm = String(text || '').replace(/\r\n?/g, '\n');
  const lines = norm.split('\n');
  const set = headingLines instanceof Set ? headingLines : new Set(headingLines || []);
  const marks = [];
  for (let i = 0; i < lines.length; i++) {
    if (set.has(i)) marks.push({ line: i, title: lines[i].trim() });
  }
  if (marks.length < 2) {
    // 没有可用标题 → 退回通用切分（纯正文或「第 N 章」式）
    return splitChapters(norm);
  }
  const chapters = [];
  const head = lines.slice(0, marks[0].line).join('\n').trim();
  if (head.length > 80) chapters.push({ title: '开始', text: head });
  marks.forEach((m, idx) => {
    const end = idx + 1 < marks.length ? marks[idx + 1].line : lines.length;
    const body = lines.slice(m.line + 1, end).join('\n').trim();
    chapters.push({ title: m.title, text: body });
  });
  return chapters.length ? chapters : [{ title: '', text: norm.trim() }];
}

/**
 * 统一文档解析入口：按扩展名把原始 buffer 规整成 { text, encoding, chapters }。
 * ext 允许带或不带前导点，大小写无所谓。
 *   · html/htm/xhtml → htmlToText + 按标题记号切章
 *   · md/markdown    → mdToText   + 按标题记号切章
 *   · 其余（txt/text/log/rtf…）→ 纯文本 + splitChapters
 */
function parseDocument(buf, ext) {
  const { text: decoded, encoding } = sniffDecode(buf);
  const e = String(ext || '').replace(/^\./, '').toLowerCase();

  if (e === 'html' || e === 'htm' || e === 'xhtml' || e === 'shtml') {
    const marked = htmlToText(decoded);
    const r = splitHtmlMd(marked);
    return { text: r.text, encoding, chapters: r.chapters };
  }
  if (e === 'md' || e === 'markdown' || e === 'mdown' || e === 'mkd') {
    const marked = mdToText(decoded);
    const r = splitHtmlMd(marked);
    return { text: r.text, encoding, chapters: r.chapters };
  }
  // 纯文本族
  const text = decoded;
  return { text, encoding, chapters: splitChapters(text) };
}

/**
 * HTML / MD 转换后正文的切章：转换时标题行已被打上行首 HEAD_MARK 记号。
 * 这里据记号精确切章，并返回「清掉记号后的纯正文 text」+ chapters。
 * 切不出 ≥2 章（如整篇无标题）时，退回 splitChapters 兜底。
 */
function splitHtmlMd(marked) {
  const norm = String(marked || '').replace(/\r\n?/g, '\n');
  const lines = norm.split('\n');
  const marks = [];
  lines.forEach((line, i) => {
    if (line.startsWith(HEAD_MARK)) marks.push({ line: i, title: line.slice(HEAD_MARK.length).trim() });
  });
  // 清掉记号得到展示用纯正文
  const cleanText = norm.split('\n').map((l) => (l.startsWith(HEAD_MARK) ? l.slice(HEAD_MARK.length) : l)).join('\n').trim();

  if (marks.length < 2) {
    // 无标题或仅 1 个标题 → 退回通用切分（也许正文是「第 N 章」式）
    return { text: cleanText, chapters: splitChapters(cleanText) };
  }
  const chapters = [];
  const head = lines.slice(0, marks[0].line).join('\n').replace(new RegExp(HEAD_MARK, 'g'), '').trim();
  if (head.length > 80) chapters.push({ title: '开始', text: head });
  marks.forEach((m, idx) => {
    const end = idx + 1 < marks.length ? marks[idx + 1].line : lines.length;
    const body = lines.slice(m.line + 1, end).join('\n').replace(new RegExp(HEAD_MARK, 'g'), '').trim();
    chapters.push({ title: m.title, text: body });
  });
  return { text: cleanText, chapters: chapters.length ? chapters : [{ title: '', text: cleanText }] };
}

/**
 * 字数统计：CJK 按字计，其余按词计。
 */
function countWords(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const words = (s.replace(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .match(/[A-Za-z0-9_']+/g) || []).length;
  return cjk + words;
}

module.exports = {
  sniffDecode, splitChapters, countWords,
  htmlToText, mdToText, parseDocument, splitByHeadings, decodeEntities,
};
