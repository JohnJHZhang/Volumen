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
 *   1. 第 N 章 / 第 N 节 / 第 N 回 / 第 N 卷 / 第 N 篇 / 第 N 集 / 第 N 话 / 第 N 幕
 *   2. 「第 N 集/篇/部/卷 … 第 M 章」（**复合编号**，如「第十二集 第27章 永恒」）：
 *      返回 `{ num: M, kind:'di', vol: N }`。这正是用户报的「第二十一集 第29章 **」
 *      这类标题 —— 旧实现只取第一个「第 N 集」当序号，同一集里的每一章
 *      都是同一个号，目录顺序因此完全丢失（排序退化成 no-op），
 *      卷内的章号也全部挤在一起。
 *   3. N.xxx / N、xxx / N xxx                    （「24.叛乱」「01、中国社会…」）
 *   4. Chapter N / CHAPTER N / Ch. N
 *   5. 纯数字标题                                  （「35」「12」—— 有声书分集常见）
 *
 * 返回 `{ num, kind }`（复合编号另带 `vol`），kind 标明命中的是哪种写法 ——
 * 同一个目录里混用两种写法（有的「第1章」有的「1.xxx」）时，分类型排序会错，
 * 所以调用方会用「多数派kind」统一口径。
 */
const CN_NUM_RE = '[零一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟\\d]+';
/* 卷级单位：集 / 篇 / 部 / 卷；章级单位：章 / 节 / 回 / 话 / 幕 */
const RE_VOLUME = new RegExp('第\\s*(' + CN_NUM_RE + ')\\s*[集篇部卷]');
const RE_CHAPTER = new RegExp('第\\s*(' + CN_NUM_RE + ')\\s*([章节回话幕])');
const RE_CHAPTER_G = new RegExp('第\\s*(' + CN_NUM_RE + ')\\s*([章节回话幕])', 'g');
/*
 * v1.19.4（#1）：「第243-252章」「第243－252节」这类**范围型**章节标题。
 * 旧实现只认单个数字，范围写法（「第243-252章 标题」）整篇解析不出序号，
 * 目录重排与「预览块在前」修正全部失效（reason = no-numbers）。
 */
const RE_CHAPTER_RANGE = new RegExp(
  '第\\s*(' + CN_NUM_RE + ')\\s*[-–—~～－−]\\s*(' + CN_NUM_RE + ')\\s*([章节回话幕])'
);
/* 连字符 / 破折号（含全角 － 与数学减号 −） */
const DASH_CLS = '[-–—~～－−]';

/** 全角数字 → 半角数字（「第１２章」「（０１）」这类排版） */
function toHalfDigits(s) {
  return String(s || '').replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/**
 * v1.19.4（#1）：判断「A-B」是**范围**还是「卷-章」序号。
 * 「01-003」「01-999」这类前段带前导零的写法是卷-章序号（v1.19.3 已按卷号处理），
 * 「243-252」「1-9999」这种没有补零的才是「起始章-结束章」的范围。
 */
function isZeroPadded(raw) {
  return /^0\d/.test(String(raw || ''));
}

function chapterNum(rawTitle) {
  const s = toHalfDigits(String(rawTitle || '')).trim();
  if (!s) return null;

  /*
   * 0. v1.19.4（#1）：「第243-252章 标题」「第243－252节」—— 范围型章节标题。
   *    必须在普通「第 N 章」之前识别，否则 RE_CHAPTER 会把「第243」当成章号、
   *    后半段的「-252」被丢掉，整本目录的序号都塌成同一个起点。
   *    返回 `{ num: 结束号, start: 起始号, range: true, kind:'range' }`。
   */
  const mrg = RE_CHAPTER_RANGE.exec(s);
  if (mrg) {
    const a = cnToNum(mrg[1]);
    const b = cnToNum(mrg[2]);
    if (!Number.isNaN(a) && !Number.isNaN(b) && a > 0 && b > 0 && b > a) {
      const mvr = RE_VOLUME.exec(s);
      if (mvr && mvr.index < mrg.index) {
        const vol = cnToNum(mvr[1]);
        if (!Number.isNaN(vol)) return { num: a, start: a, end: b, range: true, vol, kind: 'range' };
      }
      return { num: a, start: a, end: b, range: true, kind: 'range' };
    }
  }

  /*
   * 1. 「第 N 集/篇/部/卷 … 第 M 章/节/回/话/幕」复合编号。
   *    只认「卷级在前、章级在后」且卷号能解析的情形；卷级与章级都返回时
   *    以章号为主序（num），卷号单独挂在 vol 上，供 sortChapters 做复合键。
   */
  const mv = RE_VOLUME.exec(s);
  const chaps = [];
  RE_CHAPTER_G.lastIndex = 0;
  let cm = null;
  while ((cm = RE_CHAPTER_G.exec(s)) !== null) {
    const n = cnToNum(cm[1]);
    if (!Number.isNaN(n)) chaps.push({ num: n, unit: cm[2], index: cm.index, end: cm.index + cm[0].length });
  }
  const mc = chaps[0] || null;

  if (mv && mc && mv.index < mc.index) {
    const vol = cnToNum(mv[1]);
    if (!Number.isNaN(vol)) {
      /*
       * v1.19.3（#1）：「第一集 第一章 第一话」这种三级编号 —— 集号作卷，
       * 章后还有「第 M 话/节」时取更细的那一级作为章号，否则同章下的
       * 各话会挤成同一个号。
       */
      const finer = chaps.length >= 2 ? chaps[1] : null;
      const num = finer ? finer.num : mc.num;
      return finer ? { num, kind: 'di', vol, sub: mc.num } : { num, kind: 'di', vol };
    }
  }

  /*
   * v1.19.3（#1）：「第一章 第一话」「第12章 第3话」—— 章 + 话/节 两级编号。
   * 第一级（章）作卷号 vol，第二级（话/节/回/幕）作章号 num，
   * 这样同一章下的各话可以继续按话号排序，不会全部并列。
   */
  if (chaps.length >= 2) {
    return { num: chaps[1].num, kind: 'di', vol: chaps[0].num, sub: chaps[1].num };
  }

  /* 2. 第 N 章/节/回/话/幕（标准写法） */
  if (mc) {    /*
     * v1.19.3（#1）：「第一话 01」—— 第 N 话 后面还跟一个独立的数字
     * （分话 / 分节序号）。话号作卷、尾部数字作章号；否则同一话下的
     * 01、02、03… 会被解析成同一个号，顺序无从排起。
     */
    const rest = s.slice(mc.end);
    const tm = /^[\s:：、.．\-—~～]*(0\d{1,2}|\d{1,3})(?=$|[\s:：、.．\-—（(【\[])/.exec(rest);
    if (tm) {
      const tail = tm[1];
      const after = rest.slice(tm.index + tm[0].length);
      /* 「第一话 01 标题」可取；「第三章 100 天」这类数字+量词的不当成序号 */
      const padded = /^0\d+$/.test(tail);
      if (padded || !after.trim()) {
        const vol = mv && mv.index < mc.index ? cnToNum(mv[1]) : mc.num;
        if (!Number.isNaN(vol)) return { num: Number(tail), kind: 'di', vol };
      }
    }
    return { num: mc.num, kind: 'di' };
  }

  /* 3. 只有「第 N 集/篇/部/卷」没有章号（卷标题 / 分集目录） */
  if (mv) {
    const n = cnToNum(mv[1]);
    if (!Number.isNaN(n)) return { num: n, kind: 'di', volOnly: true };
  }

  let m = null;

  /*
   * v1.19.3（#1）：「01-99」「1—99」「01-01 标题」「1—2」这类「卷-章」
   * 连字符 / 破折号编号。两个数字都在时前者作卷号、后者作章号；
   * 「12—标题」「12 - 标题」这种只有前导数字的，数字作章号。
   */
  m = /^(\d{1,4})\s*[-–—~～]\s*(\d{1,4})(?=$|[\s:：、.．\-—（(【\[]|[\u4e00-\u9fff])/.exec(s);
  if (m) {
    const vol = Number(m[1]);
    const num = Number(m[2]);
    if (vol > 0 && num > 0) {
      /*
       * 「01-99」这类两位数编号：第二个数更像章号（01..99 递增），
       * 第一个数当卷号；但若第二个数比第一个数还小（如「12-01」），
       * 说明它是「12-1」这种章-节写法，仍按卷-章处理（vol=12,num=1）。
       */
      return { num, kind: 'range', vol };
    }
  }
  m = /^(\d{1,4})\s*[-–—]\s*[^\d\s]/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'dash' };

  /* 4. N.xxx / N、xxx / N xxx（数字后面必须跟分隔符或空格，避免 "1984" 这种书名被解析） */
  m = /^(\d{1,4})\s*[.、．,，:：]\s*\S/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'dot' };

  /*
   * v1.19.2（#2）：括号编号（「【新婚小娇妻】（06）（完）」「第1章（2）」之外的
   * 「（一）」「（12）」这类写法）。老实现只认「第 N 章 / N.xxx」，括号编号
   * 整篇解析不出序号，目录重排与「预览块在前」修正全部失效。
   * 放在「第 N 章」等明确写法之后，避免误伤标题里的年份/卷次。
   *
   * v1.19.3（#1）：支持「****(01)」「【****】(01)」这类标题 + 括号编号
   * （最多 3 位，01~999）；括号里是范围（「(01-999)」）时按卷-章拆开。
   * 方括号 / 书名号样式的「[12]」「【12】」同样识别。
   *
   * v1.19.4（#1）：「【*****】（243-252）（小说）」「【*****】（1-9999）（小说）」
   * 这类**范围型**括号编号（前段没有补零）不再当卷-章复合键 ——
   * 旧实现给它们挂上 vol=243，排序键变成 243*100000+252 这种巨数，
   * 与正文的 1、2、3 完全不在一个量级，预览块判定与全局排序全部失灵。
   * 现在按「范围」处理：num 取结束号，start 记起始号，不再有 vol。
   */
  m = new RegExp('[（(]\\s*(\\d{1,4})\\s*' + DASH_CLS + '\\s*(\\d{1,4})\\s*[）)]').exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 0 && b > 0) {
      /* 「(01-003)」是补零的卷-章写法（卷 1 第 3 章），允许 a === b（(01-001)） */
      if (isZeroPadded(m[1])) return { num: b, kind: 'paren', vol: a };
      if (b > a) return { num: a, start: a, end: b, range: true, kind: 'range' };
      if (b === a) return { num: a, start: a, end: b, range: true, kind: 'range' };
    }
  }
  m = /[（(]\s*([0-9]{1,4}|[零一二三四五六七八九十百千两]{1,6})\s*[）)]/.exec(s);
  if (m) {
    const n = cnToNum(m[1]);
    if (!Number.isNaN(n)) return { num: n, kind: 'paren' };
  }
  /* v1.19.4（#1）：「【书】（一-十）」「（一～二十）」中文数字范围 */
  m = new RegExp('[（(]\\s*(' + CN_NUM_RE + ')\\s*' + DASH_CLS + '\\s*(' + CN_NUM_RE + ')\\s*[）)]').exec(s);
  if (m) {
    const a = cnToNum(m[1]);
    const b = cnToNum(m[2]);
    if (!Number.isNaN(a) && !Number.isNaN(b) && a > 0 && b > a) {
      return { num: a, start: a, end: b, range: true, kind: 'range' };
    }
  }
  m = /[\[【〔]\s*([0-9]{1,4}|[零一二三四五六七八九十百千两]{1,6})\s*[\]】〕]/.exec(s);
  if (m) {
    const n = cnToNum(m[1]);
    if (!Number.isNaN(n)) return { num: n, kind: 'bracket' };
  }

  /* 「01 引子」「001 标题」：前导数字 + 空白 */
  m = /^(\d{1,4})\s+\S/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'space' };

  /* 「35虫子」这种数字紧贴汉字的：要求数字后紧跟中文，且整串不太长 */
  m = /^(\d{1,4})(?=[\u4e00-\u9fff])/.exec(s);
  if (m && s.length <= 40) return { num: Number(m[1]), kind: 'plain' };

  /* 3. Chapter N */
  m = /^(?:chapter|ch\.?)\s*(\d{1,4})/i.exec(s);
  if (m) return { num: Number(m[1]), kind: 'en' };

  /* 4. 纯数字 */
  m = /^(\d{1,4})$/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'bare' };

  /*
   * v1.19.3（#1）：「标题 12」—— 尾部独立数字（如「某某 01」「某某 99」）。
   * 放在最后兜底，且要求数字前是空白 / 分隔符，避免把「1984」类标题拆开。
   */
  m = /[\s:：、.．\-—]+(\d{1,3})$/.exec(s);
  if (m) return { num: Number(m[1]), kind: 'tail' };

  return null;
}

/* ============================== 错序判定与重排 ============================== */

/* 无序号条目的前置关键词 / 后置关键词 */
const FRONT_RE = /^(封面|扉页|版权|书名页|内容简介|内容提要|总目录|目录|前言|序言|序$|自序|代序|译者序|出版说明|引言|导言|楔子|引子)/;
const BACK_RE = /^(后记|附录|致谢|尾声|终章|跋|编后记|审校后记|完结|全文完)/;

/**
 * v1.19.3（#1）：保守的「全局排序」—— 处理有序号但整体乱序的目录。
 *
 * 只在能证明「这本目录本来应当按编号升序、且当前确实乱了」时才动手：
 *   - 有序号条目 ≥5，且不同编号 ≥3；
 *   - 当前序列不是升序（存在逆序对）；
 *   - 重复编号必须连成一段（多卷重复编号 1..N, 1..N 会被这条挡掉）；
 *   - 不同编号的门槛（≥60% 条目不同编号）+ 编号跨度合理（避免把年份/价格
 *     当章节号乱排）。
 *
 * 返回 null 表示不安全、不处理。
 */
function tryGlobalOrder(list, parsed, idx, ord) {
  const n = idx.length;
  if (n < 5) return null;
  const keys = idx.map((i) => ord[i]);
  if (keys.some((k) => !Number.isFinite(k))) return null;

  /*
   * v1.19.4（#1）：范围型条目（「（243-252）」「第243-252章」）的**第二排序键**。
   * 范围条目以「起始号」为主键，同起点时按结束号排（「1-10」在「1-9999」之前）。
   * 范围条目天然横跨大区间，若仍套用「编号跨度 ≤ max(12, n*3)」会把
   * 「（243-252）（1-9999）（11-20）（21-30）（1-10）」这类整表范围目录误杀。
   */
  const secMap = new Map();
  idx.forEach((i) => {
    const p = parsed[i];
    secMap.set(i, p && p.range ? Number(p.end != null ? p.end : p.num) : 0);
  });
  const sec = idx.map((i) => secMap.get(i));
  const rangeCount = idx.filter((i) => parsed[i] && parsed[i].range).length;
  const rangeMajor = rangeCount >= Math.ceil(n * 0.6);

  const distinct = new Set(keys);
  if (distinct.size < 3) return null;
  if (!rangeMajor && distinct.size < Math.ceil(n * 0.6)) return null;

  /* 已经是升序就不动（范围条目按「主键 + 结束号」比较） */
  const pairKey = (i) => keys[i] + '|' + sec[i];
  let asc = true;
  for (let i = 1; i < keys.length; i += 1) {
    const prev = keys[i - 1];
    const cur = keys[i];
    if (cur < prev) { asc = false; break; }
    if (cur === prev && sec[i] < sec[i - 1]) { asc = false; break; }
  }
  if (asc) return null;

  /* 重复编号必须连续成块（同号的多卷重复会散落，直接放弃）；
     范围条目用「起点|终点」成对比较，起点相同但终点不同的两条不算重复 */
  const seen = new Map();
  for (let i = 0; i < keys.length; i += 1) {
    const pk = pairKey(i);
    if (seen.has(pk)) {
      if (seen.get(pk) !== i - 1) return null;
    }
    seen.set(pk, i);
  }

  if (!rangeMajor) {
    const lo = Math.min(...keys);
    const hi = Math.max(...keys);
    if (hi - lo > Math.max(12, n * 3)) return null;
  }

  /* 稳定排序：主键相同按结束号，仍相同则保持原顺序 */
  const sorted = idx.slice().sort((a, b) => {
    const d = ord[a] - ord[b];
    if (d !== 0) return d;
    const ds = secMap.get(a) - secMap.get(b);
    if (ds !== 0) return ds;
    return a - b;
  });
  const front = [];
  const middle = [];
  const back = [];
  list.forEach((c, i) => {
    if (parsed[i]) return;
    const title = String((c && c.title) || '').trim();
    if (FRONT_RE.test(title)) { front.push(i); return; }
    if (BACK_RE.test(title)) { back.push(i); return; }
    middle.push(i);
  });

  const order = front.concat(sorted, middle, back);
  if (order.length !== list.length) return null;

  /* 结果与原顺序一致就不算重排 */
  let changed = false;
  for (let i = 0; i < order.length; i += 1) {
    if (order[i] !== i) { changed = true; break; }
  }
  if (!changed) return null;

  const newPos = new Map();
  order.forEach((oldIdx, newIdx) => newPos.set(oldIdx, newIdx));
  const remap = (oldIdx) => {
    const v = Number(oldIdx);
    if (!Number.isFinite(v) || v < 0) return oldIdx;
    const p = newPos.get(v);
    return p == null ? oldIdx : p;
  };

  return {
    chapters: order.map((i) => list[i]),
    reordered: true,
    reason: 'global-order',
    moved: order.filter((oldIdx, newIdx) => oldIdx !== newIdx).length,
    decLen: 0,
    incLen: 0,
    remap,
  };
}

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

  /*
   * v1.18.1（#4）：复合编号（第 N 集/篇/部/卷 … 第 M 章）的排序键。
   *
   * 旧实现直接拿「第一个第 N …」当序号，同一集里的每一章都解析成同一个号
   * （「第十二集 第27章」「第十二集 第26章」都是 12），比较时全部相等，
   * 目录顺序因此永远判不出来，也不会被修正。
   * 这里给带卷号的条目算出 `vol * 100000 + num` 的复合键；没有卷号前缀的
   * 章节（如「第2章 九姜混沌州」夹在「第一集 第1章」之后）沿用前一个卷号，
   * 保证多卷书的卷内章号不会被混到一起排。
   *
   * v1.19.4（#1）：范围型编号（「（243-252）」「第243-252章」）不参与卷-章
   * 复合键 —— 它们没有真正的卷号，`vol` 一律为空，直接按结束号 num 排序。
   */
  const isRange = (p) => !!(p && (p.range || p.start != null));
  const hasVol = parsed.some((p) => p && p.vol && !isRange(p));
  let curVol = 0;
  const ord = parsed.map((p) => {
    if (!p) return NaN;
    if (p.volOnly) { curVol = p.num; return p.num * 100000; }
    if (isRange(p)) { p.vol = 0; return p.num; }
    if (p.vol) curVol = p.vol;
    else if (hasVol && curVol) p.vol = curVol;
    return p.vol ? p.vol * 100000 + p.num : p.num;
  });

  /* ---- 定位第一段：头部递减块 ---- */
  /* 允许递减块之前有「后记」「封面」这类无序号项，它们本身不参与序列 */
  let idx = [];
  parsed.forEach((p, i) => { if (p) idx.push(i); });
  if (idx.length < 5) return { chapters: list, reordered: false, reason: 'too-few-numbered' };

  const seqOf = (arr) => arr.map((i) => ord[i]);

  /* 从第 0 个有序号项开始，取最长严格递减前缀 */
  let decLen = 1;
  while (decLen < idx.length && ord[idx[decLen]] < ord[idx[decLen - 1]]) {
    decLen += 1;
  }
  /*
   * 递减块的门槛：≥3 项且首项 ≥ 8。
   * 「首项 ≥ 8」是为了把「3,2,1」这种小规模正常倒装挡在外面 ——
   * 真正的预览块首项都是最新章，数值必然不小。
   */
  const decHead = idx.slice(0, decLen);
  const decNums = seqOf(decHead);
  /*
   * v1.19.2（#2）：首项门槛从 ≥8 放宽到 ≥4。
   * 短篇站点的「最新章节」预览只有 3 条（06,05,04）时，全书也就 6 章，
   * 按 ≥8 的门槛永远判不出来，目录会一直停在「06,05,04,01,02,03」。
   */
  const decOk = decLen >= 3 && decNums[0] >= 4;

  /* ---- 定位第二段：递减块之后从 1 附近起的递增块 ---- */
  let incStart = decLen;
  let incLen = 0;
  let incLow = 0;
  if (decOk && incStart < idx.length) {
    /* 起点的「小值」看章号本身：多卷书的复合键是 10002 这种大数，不能直接比 */
    incLow = parsed[idx[incStart]].num;
    incLen = 1;
    while (incStart + incLen < idx.length
      && ord[idx[incStart + incLen]] > ord[idx[incStart + incLen - 1]]) {
      incLen += 1;
    }
  }
  /*
   * v1.19.2（#2）：短篇「06,05,04,01,02,03」的修正。
   * 上面的递减前缀会把紧随其后的 01 也算进递减段（1 < 4），于是递增段
   * 只剩 02,03 两条（<3）判不成预览块。这里再找一次：从「章号 ≤5 且
   * 后面紧跟一段 ≥3 条严格递增」的位置切开，前面就是预览块。
   */
  let spIncStart = -1;
  let spIncLen = 0;
  if (!(incLen >= 3 && incLow <= 5) && decLen >= 3) {
    for (let k = 2; k < idx.length - 2; k += 1) {
      if (parsed[idx[k]].num > 5) continue;
      let run = 1;
      while (k + run < idx.length && ord[idx[k + run]] > ord[idx[k + run - 1]]) run += 1;
      if (run >= 2 && ord[idx[k]] < ord[idx[k - 1]]) {
        spIncStart = k; spIncLen = run; incLow = parsed[idx[k]].num;
        break;
      }
    }
  }
  const incOk = incLen >= 3 && incLow <= 5;
  const spIncOk = !incOk && spIncLen >= 2 && incLow <= 5;

  let preview = [];
  let rest = idx.slice();
  let reason = '';

  if (opts.force) {
    /* 手动触发：把「头部递减块」当预览块处理（不满足条件也照做，但只搬这一段） */
    if (decLen >= 2) { preview = decHead; rest = idx.slice(decLen); reason = 'forced'; }
  } else if (decOk && incOk) {
    preview = idx.slice(0, incStart);
    rest = idx.slice(incStart);
    reason = 'preview-block-front';
  } else if (decOk && spIncOk) {
    preview = idx.slice(0, spIncStart);
    rest = idx.slice(spIncStart);
    reason = 'preview-block-front';
  }

  if (!preview.length) {
    /*
     * v1.19.3（#1）：头部预览块之外，还有一种常见的「乱序目录」——
     * 章节有编号但中间/整体乱掉（如 1,3,2,5,4,6 / 3,1,2,4 / 12,10,11,13）。
     * 只有在**能证明单卷且被重排是错乱**时才做保守修正：
     *   - 编号整体在合理范围（≥5 个有序号项，至少 3 个不同编号）；
     *   - 存在「逆序对」（否则本来就有序，不动）；
     *   - 同号重复必须连成同一块（多卷重复编号 1,2,3,1,2,3 会被这条挡掉）；
     *   - 编号基本连续（跨度 ≤ 2.5 倍条目数），避免把年份/价格之类的数字
     *     当章节号乱排。
     * 无序号项仍旧按 FRONT / BACK 分边，中间项保持原相对顺序。
     */
    const globalTry = tryGlobalOrder(list, parsed, idx, ord);
    if (globalTry) return globalTry;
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
    .map((i) => ({ i, num: parsed[i].num, ord: ord[i], title: String(list[i].title || '').trim() }));
  /*
   * v1.18.1（#4）：被折掉的重复预览项 oldIdx → 保留下来的正文项 oldIdx。
   * 旧实现遇到这种「预览块与正文目录重合」的目录（中文站最常见形态）
   * 会因为 out 比 list 短一条而走 length-mismatch 放弃重排，
   * 于是「第二十一集 第29章」这种集章编号的目录永远修不好。
   */
  const dupTo = new Map();

  for (const item of previewItems) {
    /* 同序号同标题 → 正文目录已有，丢掉预览里这条 */
    const dup = outIdx.find((j) => ord[j] === item.ord
      && String(list[j].title || '').trim() === item.title);
    if (dup != null) { dupTo.set(item.i, dup); continue; }
    let at = outIdx.length;
    for (let k = 0; k < outIdx.length; k += 1) {
      if (ord[outIdx[k]] > item.ord) { at = k; break; }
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

  /*
   * 折掉的预览重复项不再进 out：先校验「真正进 out 的条目数」对得上，
   * 再把 dupTo 里的旧下标映射到正文里那一项的 newIdx。
   * （previewSet 里的无序号项本来就跳过，不参与这里的计数。）
   */
  const dropped = new Set(dupTo.keys());
  const kept = new Set();
  front.forEach((i) => kept.add(i));
  outIdx.forEach((i) => kept.add(i));
  middle.forEach((i) => kept.add(i));
  back.forEach((i) => kept.add(i));
  if (kept.size + dropped.size !== list.length) {
    return { chapters: list, reordered: false, reason: 'length-mismatch' };
  }

  /*
   * 索引映射：oldIndex → newIndex。
   *
   * 这一步是**必须**的 —— 书目里记的 `lastChapter` 是旧数组的下标，
   * 重排后同一个数字指向了别的章节。三体那本的 `lastChapter = 4`
   * 原本是「31.古筝行动」，重排后它在第 30 位；不做迁移，
   * 用户下次打开会从「5.台球」开始读。
   *
   * v1.18.1（#4）：被折掉的重复预览项也映射到正文里保留下来那一项，
   * 不再因为 `oldIdx` 指向被丢掉的重复项而把进度留在错误章节。
   */
  const newPos = new Map();
  out.forEach((c, newIdx) => { newPos.set(c, newIdx); });
  const map = new Map();
  out.forEach((c, newIdx) => {
    const oldIdx = list.indexOf(c);
    if (oldIdx >= 0) map.set(oldIdx, newIdx);
  });
  if (dupTo.size) {
    for (const [oldIdx, keepIdx] of dupTo) {
      const np = newPos.get(list[keepIdx]);
      if (np != null) map.set(oldIdx, np);
    }
  }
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
