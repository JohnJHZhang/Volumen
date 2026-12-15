'use strict';
/**
 * 章节排序：把「最新章节预览块 + 正文目录」拼在一起的目录复原成正确顺序。
 *
 * v1.17.2 新增。问题来源见 CLAUDE 报的截图：
 *
 *   后记 · 35虫子 · 33.智子 · 32.监听员 · … · 24.叛乱 · 1.疯狂年代 · 2.寂静的春天 · … · 23.红岸之六
 *
 * 这是典型的中文小说站目录结构：页面顶部先摆一块「最新章节」预览（最近更新的
 * N 条，倒序），下面才是从第 1 章开始的正式目录。抓取时两段用的是同一个
 * 选择器，节点顺序照抄页面顺序，于是拼成上面这种「先倒序、后正序」的序列。
 *
 * 正确顺序应当是：1…23, 24…33, 35, 后记。
 *
 * 难点在于**必须保守**：
 *   - 毛选（01、02、03…）、资本论（第一章、第二章…）本来就对，不能动；
 *   - 《原则》这种「序言 + 1 我的探险…」的排版，序号不是主排序键；
 *   - 有书的标题干脆没有序号（Page 1 / Page 2，那是页不是章）。
 * 所以这里只在**能证明它错序**时才重排，判据是「序号序列出现断裂式回退」。
 */

/* ============================== 序号解析 ============================== */

/** 中文数字 → 阿拉伯数字（覆盖常见的 0~99 与「百千」简写） */
const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 两: 2, 壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000, 拾: 10, 佰: 100, 仟: 1000 };

/**
 * 解析中文数字串（「二十三」「一百零五」「十二」）。
 * 只支持到千位 —— 章节号不会更大，多余的精度没有意义。
 */
function cnToNum(s) {
  const str = String(s || '');
  if (!str) return NaN;
  /* 纯阿拉伯数字直接返回 */
  if (/^\d+$/.test(str)) return Number(str);
  let total = 0;
  let section = 0;
  let num = 0;
  for (const ch of str) {
    if (CN_DIGIT[ch] != null) {
      num = CN_DIGIT[ch];
    } else if (CN_UNIT[ch] != null) {
      const unit = CN_UNIT[ch];
      /* 「十二」这种开头就是十位，num 缺省按 1 算 */
      section += (num || 1) * unit;
      num = 0;
    } else {
      return NaN;
    }
  }
  total = section + num;
  return total || NaN;
}

/**
 * 从标题里抠出「章节序号」。
 *
 * 按优先级尝试，命中即返回：
 *   1. 第 N 章 / 第 N 节 / 第 N 回 / 第 N 卷      （标准写法，N 可为中文或阿拉伯）
 *   2. N.xxx / N、xxx / N xxx                    （「24.叛乱」「01、中国社会…」）
 *   3. Chapter N / CHAPTER N / Ch. N
 *   4. 纯数字标题                                  （「35」「12」—— 有声书分集常见）
 *
 * 返回 `{ num, kind }`，kind 标明命中的是哪种写法 —— 同一个目录里
 * 混用两种写法（有的「第1章」有的「1.xxx」）时，分类型排序会错，
 * 所以调用方会用「多数派kind」统一口径。
 */
function chapterNum(title) {
  const s = String(title || '').trim();
  if (!s) return null;

  /* 1. 第 N 章/节/回/卷/篇/集/话 */
  const cn = /第\s*([零一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟\d]+)\s*[章节回卷篇集话幕]/;
  let m = cn.exec(s);
  if (m) {
    const n = cnToNum(m[1]);
    if (!Number.isNaN(n)) return { num: n, kind: 'di' };
  }

  /* 2. N.xxx / N、xxx / N xxx（数字后面必须跟分隔符或空格，避免 "1984" 这种书名被解析） */
  m = /^(\d{1,4})\s*[.、．,，:：]\s*\S/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'dot' };

  /* 「35虫子」这种数字紧贴汉字的：要求数字后紧跟中文，且整串不太长 */
  m = /^(\d{1,4})(?=[\u4e00-\u9fff])/.exec(s);
  if (m && s.length <= 40) return { num: Number(m[1]), kind: 'plain' };

  /* 3. Chapter N */
  m = /^(?:chapter|ch\.?)\s*(\d{1,4})/i.exec(s);
  if (m) return { num: Number(m[1]), kind: 'en' };

  /* 4. 纯数字 */
  m = /^(\d{1,4})$/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'bare' };

  return null;
}

/* ============================== 错序判定与重排 ============================== */

/**
 * 主入口：修复「预览块在前」的目录顺序。只在**能证明**存在预览块时才动。
 *
 * 核心判断（必须同时满足，缺一不可）：
 *   1. 从头开始能找到一段**严格递减**的序号序列，长度 ≥ 3 项，且首项值明显大；
 *   2. 这段递减序列之后（可跳过一个非序号项）出现一段从**小值（≤5）起**
 *      的严格递增序列，长度 ≥ 3 项。
 *
 * 这两个条件同时成立，几乎只可能是「最新章节预览块（倒序）+ 正文目录（正序）」
 * 这一种页面结构。其它合法形态都会被放行：
 *
 *   - 毛选 / 资本论 / 十宗罪：多卷结构，每卷从「第一章」重新数。
 *     章号是 1,2,3,1,2,3…，没有「高位→低位」的断崖，条件 1 不成立。
 *   - 《原则》：正文是「1 我的探险召唤」，序号与序言/封面混排，条件 1 不成立。
 *   - 纯数字分页（Page 1 / 2 / 3）：递增，条件 1 不成立。
 *
 * 修法也**只做最小移动**：把递减块整段摘出来，按序号插回有序段里的正确位置，
 * 其余条目一个不动。比「全局按序号排序」安全得多 —— 后者会把多卷书的
 * 卷内章号混在一起排，反而破坏本来正确的目录。
 *
 * @param {Array<{title:string, text?:string}>} chapters
 * @param {{force?:boolean}} opts
 * @returns {{ chapters:Array, reordered:boolean, reason:string }}
 */
function sortChapters(chapters, opts = {}) {
  const list = Array.isArray(chapters) ? chapters.slice() : [];
  if (list.length < 5) return { chapters: list, reordered: false, reason: 'too-few' };

  const parsed = list.map((c) => chapterNum(c && c.title));
  const withNum = parsed.filter(Boolean).length;
  if (withNum < 4) return { chapters: list, reordered: false, reason: 'no-numbers' };

  /* ---- 定位第一段：头部递减块 ---- */
  /* 允许递减块之前有「后记」「封面」这类无序号项，它们本身不参与序列 */
  let idx = [];
  parsed.forEach((p, i) => { if (p) idx.push(i); });
  if (idx.length < 6) return { chapters: list, reordered: false, reason: 'too-few-numbered' };

  const seqOf = (arr) => arr.map((i) => parsed[i].num);

  /* 从第 0 个有序号项开始，取最长严格递减前缀 */
  let decLen = 1;
  while (decLen < idx.length && parsed[idx[decLen]].num < parsed[idx[decLen - 1]].num) {
    decLen += 1;
  }
  /*
   * 递减块的门槛：≥3 项且首项 ≥ 8。
   * 「首项 ≥ 8」是为了把「3,2,1」这种小规模正常倒装挡在外面 ——
   * 真正的预览块首项都是最新章，数值必然不小。
   */
  const decHead = idx.slice(0, decLen);
  const decNums = seqOf(decHead);
  const decOk = decLen >= 3 && decNums[0] >= 8;

  /* ---- 定位第二段：递减块之后从 1 附近起的递增块 ---- */
  let incStart = decLen;
  let incLen = 0;
  let incLow = 0;
  if (decOk && incStart < idx.length) {
    incLow = parsed[idx[incStart]].num;
    incLen = 1;
    while (incStart + incLen < idx.length
      && parsed[idx[incStart + incLen]].num > parsed[idx[incStart + incLen - 1]].num) {
      incLen += 1;
    }
  }
  const incOk = incLen >= 3 && incLow <= 5;

  let preview = [];
  let rest = idx.slice();
  let reason = '';

  if (opts.force) {
    /* 手动触发：把「头部递减块」当预览块处理（不满足条件也照做，但只搬这一段） */
    if (decLen >= 2) { preview = decHead; rest = idx.slice(decLen); reason = 'forced'; }
  } else if (decOk && incOk) {
    preview = decHead;
    rest = idx.slice(decLen);
    reason = 'preview-block-front';
  }

  if (!preview.length) {
    return { chapters: list, reordered: false, reason: 'already-ordered' };
  }

  /*
   * ---- 搬迁：把预览块里的每一项按序号插到 rest 中的正确位置 ----
   *
   * 只移动预览块，rest 内部的相对顺序完全不变。
   * 插入位置用「第一个序号大于它的位置」，序号相同则插在其后
   * （预览块与正文目录重合的章节天然合并成一条）。
   */
  const previewSet = new Set(preview);
  const outIdx = rest.slice();
  /* 标题去重：预览块里可能有一条已经在正文目录里（同序号），此时不再插入 */
  const previewItems = preview
    .map((i) => ({ i, num: parsed[i].num, title: String(list[i].title || '').trim() }));

  for (const item of previewItems) {
    /* 同序号同标题 → 正文目录已有，丢掉预览里这条 */
    const dup = outIdx.find((j) => parsed[j].num === item.num
      && String(list[j].title || '').trim() === item.title);
    if (dup != null) continue;
    let at = outIdx.length;
    for (let k = 0; k < outIdx.length; k += 1) {
      if (parsed[outIdx[k]].num > item.num) { at = k; break; }
    }
    outIdx.splice(at, 0, item.i);
  }

  /*
   * 无序号项（后记 / 封面 / 前言…）的处理：
   * 它们原本可能夹在预览块中间（三体那本的「后记」就在最前面），
   * 搬迁后按关键词分边：前置件放最前，后置件放最后，其余按原位置保留。
   */
  const FRONT = /^(封面|扉页|版权|书名页|内容简介|内容提要|总目录|目录|前言|序言|序$|自序|代序|译者序|出版说明|引言|导言|楔子|引子)/;
  const BACK = /^(后记|附录|致谢|尾声|终章|跋|编后记|审校后记|完结|全文完)/;

  const front = [];
  const back = [];
  const middle = [];
  list.forEach((c, i) => {
    if (parsed[i]) return;                 // 有序号的已在 outIdx
    if (previewSet.has(i)) return;         // 预览块里的无序号项不单独处理（极少见）
    const title = String((c && c.title) || '').trim();
    if (FRONT.test(title)) { front.push(i); return; }
    if (BACK.test(title)) { back.push(i); return; }
    middle.push(i);
  });

  const out = [];
  front.forEach((i) => out.push(list[i]));
  outIdx.forEach((i) => out.push(list[i]));
  middle.forEach((i) => out.push(list[i]));
  back.forEach((i) => out.push(list[i]));

  if (out.length !== list.length) {
    return { chapters: list, reordered: false, reason: 'length-mismatch' };
  }

  /*
   * 索引映射：oldIndex → newIndex。
   *
   * 这一步是**必须**的 —— 书目里记的 `lastChapter` 是旧数组的下标，
   * 重排后同一个数字指向了别的章节。三体那本的 `lastChapter = 4`
   * 原本是「31.古筝行动」，重排后它在第 30 位；不做迁移，
   * 用户下次打开会从「5.台球」开始读。
   */
  const map = new Map();
  out.forEach((c, newIdx) => {
    const oldIdx = list.indexOf(c);
    if (oldIdx >= 0) map.set(oldIdx, newIdx);
  });
  const remap = (oldIdx) => {
    const v = Number(oldIdx);
    if (!Number.isFinite(v) || v < 0) return oldIdx;
    const n = map.get(v);
    return n == null ? oldIdx : n;
  };

  return {
    chapters: out,
    reordered: true,
    reason,
    moved: previewItems.length,
    decLen,
    incLen,
    remap,
  };
}

module.exports = { sortChapters, chapterNum, cnToNum };
