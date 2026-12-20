#!/usr/bin/env node
/*
 * v1.19.4 端到端验证
 *
 * 覆盖四项修复/优化 + 版本号：
 *   A. #1 章节顺序：范围型编号（「（243-252）」「（1-9999）」「第243-252章」、
 *        全角连字符「－」、中文数字范围）解析与目录重排；TXT 切章识别
 *   B. #2 阅读器全局目录支持拖动调整宽度（#rdTocGrip + settings.rdTocWidth）
 *   C. #3 隐私空间支持右侧详情（LIB.select） + 离开 5 分钟自动锁定
 *   D. #4 书籍 / 漫画 / 有声书封面：无内嵌封面或加载失败时回落默认封面
 *   E. 版本号 1.19.4
 *
 * 用法：node scripts/verify-1.19.4.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
const lines = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; lines.push('  PASS  ' + name); }
  else { fail += 1; lines.push('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function group(title) { lines.push('\n' + title); }

(async () => {
  const CO = require(path.join(ROOT, 'lib/chapter-order.js'));
  const TL = require(path.join(ROOT, 'lib/text.js'));

  /* ==================================================================
     A. #1 章节顺序：范围型编号
     ================================================================== */
  group('A. #1 范围型章节编号解析（lib/chapter-order.js）');

  const pRange1 = CO.chapterNum('【*****】（243-252）（小说）');
  ok('「【*****】（243-252）（小说）」→ 范围 243–252', !!pRange1 && pRange1.range === true && pRange1.start === 243 && pRange1.end === 252 && pRange1.num === 243, JSON.stringify(pRange1));
  const pRange2 = CO.chapterNum('【*****】（1-9999）（小说）');
  ok('「【*****】（1-9999）（小说）」→ 范围 1–9999', !!pRange2 && pRange2.range === true && pRange2.start === 1 && pRange2.end === 9999 && pRange2.num === 1, JSON.stringify(pRange2));
  const pRange3 = CO.chapterNum('【*****】（243－252）（小说）');
  ok('全角连字符「（243－252）」→ 范围 243–252', !!pRange3 && pRange3.range === true && pRange3.start === 243 && pRange3.end === 252, JSON.stringify(pRange3));
  const pRange4 = CO.chapterNum('第243-252章 标题');
  ok('「第243-252章 标题」→ 范围 243–252', !!pRange4 && pRange4.range === true && pRange4.start === 243 && pRange4.end === 252, JSON.stringify(pRange4));
  const pRange5 = CO.chapterNum('【书】（一-十）');
  ok('中文数字范围「（一-十）」→ 1–10', !!pRange5 && pRange5.range === true && pRange5.start === 1 && pRange5.end === 10, JSON.stringify(pRange5));
  const pRange6 = CO.chapterNum('第１２３-１３０章');
  ok('全角数字范围「第１２３-１３０章」→ 123–130', !!pRange6 && pRange6.range === true && pRange6.start === 123 && pRange6.end === 130, JSON.stringify(pRange6));

  /* 旧形态不能回归：补零范围仍按卷-章处理 */
  const pOld1 = CO.chapterNum('01-99');
  ok('「01-99」仍为 {vol:1, num:99}', !!pOld1 && pOld1.vol === 1 && pOld1.num === 99 && !pOld1.range, JSON.stringify(pOld1));
  const pOld2 = CO.chapterNum('****(01-003)');
  ok('「****(01-003)」仍为 {vol:1, num:3}', !!pOld2 && pOld2.vol === 1 && pOld2.num === 3, JSON.stringify(pOld2));
  const pOld3 = CO.chapterNum('****(01-001)');
  ok('「****(01-001)」仍为 {vol:1, num:1}', !!pOld3 && pOld3.vol === 1 && pOld3.num === 1, JSON.stringify(pOld3));
  const pOld4 = CO.chapterNum('第二十一集 第29章 星辰');
  ok('复合编号「第二十一集 第29章」不回归', !!pOld4 && pOld4.vol === 21 && pOld4.num === 29, JSON.stringify(pOld4));

  group('A2. #1 范围型目录重排');

  const mk = (a) => a.map((t) => ({ title: t }));

  /* 场景 A：头部倒序范围预览块 + 正文正序范围（用户报的形态） */
  const A = ['【书】（243-252）（小说）', '【书】（233-242）（小说）', '【书】（223-232）（小说）', '【书】（213-222）（小说）',
    '【书】（1-10）（小说）', '【书】（11-20）（小说）', '【书】（21-30）（小说）', '【书】（31-40）（小说）', '【书】（41-50）（小说）',
    '【书】（213-222）（小说）', '【书】（223-232）（小说）', '【书】（233-242）（小说）', '【书】（243-252）（小说）'];
  const rA = CO.sortChapters(mk(A));
  ok('范围预览块（243-252 在前）被重排', rA.reordered === true && rA.reason === 'preview-block-front', rA.reason);
  ok('范围预览块重排后 1-10 开头、243-252 结尾',
    /（1-10）/.test(rA.chapters[0].title) && /（243-252）/.test(rA.chapters[rA.chapters.length - 1].title),
    rA.chapters.map((c) => c.title).join(' | '));
  ok('范围预览块重排后严格递增', (() => {
    let prev = -1;
    for (const c of rA.chapters) {
      const p = CO.chapterNum(c.title);
      if (!p || !p.range) return false;
      if (p.start < prev) return false;
      prev = p.start;
    }
    return true;
  })(), rA.chapters.map((c) => CO.chapterNum(c.title).start).join(','));

  /* 场景 B：含「（1-9999）」宽范围项的乱序目录 → 全局保守重排 */
  const B = ['【书】（243-252）', '【书】（1-9999）', '【书】（11-20）', '【书】（21-30）', '【书】（1-10）'];
  const rB = CO.sortChapters(mk(B));
  ok('含（1-9999）的乱序范围目录被重排', rB.reordered === true && rB.reason === 'global-order', rB.reason);
  ok('（1-10）排到最前、（243-252）排到最后',
    /（1-10）/.test(rB.chapters[0].title) && /（243-252）/.test(rB.chapters[rB.chapters.length - 1].title),
    rB.chapters.map((c) => c.title).join(' | '));

  /* 场景 C：第N-M章 形态 */
  const C = ['第243-252章 a', '第233-242章 b', '第223-232章 c', '第1-10章 d', '第11-20章 e', '第21-30章 f'];
  const rC = CO.sortChapters(mk(C));
  ok('「第N-M章」范围目录被重排', rC.reordered === true, rC.reason);
  ok('「第N-M章」重排后第1-10章开头', /第1-10章/.test(rC.chapters[0].title), rC.chapters.map((c) => c.title).join(' | '));

  /* 已有序的范围目录不动 */
  const ordered = ['（1-10）', '（11-20）', '（21-30）', '（31-40）', '（41-50）'];
  ok('已有序范围目录不动', CO.sortChapters(mk(ordered)).reordered === false);

  /* 回归：正常目录、多卷重复编号不误伤 */
  const normal = Array.from({ length: 40 }, (_, i) => '第' + (i + 1) + '章 标题');
  ok('正常顺序 1..40 不动', CO.sortChapters(mk(normal)).reordered === false);
  const dup = []; for (let v = 0; v < 3; v += 1) for (let i = 1; i <= 6; i += 1) dup.push('第' + i + '章 卷' + v);
  ok('多卷重复编号不误伤', CO.sortChapters(mk(dup)).reordered === false);

  group('A3. #1 TXT 切章识别范围型标题（lib/text.js）');

  const t1 = '【书】（243-252）（小说）\n正文一\n【书】（233-242）（小说）\n正文二\n【书】（223-232）（小说）\n正文三';
  const sp1 = TL.splitChapters(t1);
  ok('TXT 识别「【书】（243-252）」范围章节', sp1.length === 3, String(sp1.length));
  const t2 = '第243-252章 甲\n正文一\n第233-242章 乙\n正文二';
  const sp2 = TL.splitChapters(t2);
  ok('TXT 识别「第243-252章」范围章节', sp2.length === 2, String(sp2.length));
  const t3 = '第一章 风起\n正文甲\n\n第二章 云涌\n正文乙';
  ok('TXT 标准「第N章」切章不受影响', TL.splitChapters(t3).length === 2);
  const prose = '今天天气很好。\n他走了出去。\n（243-252）这串数字出现在句子里\n内容继续。';
  ok('含范围数字的普通句子不误判为章节', TL.splitChapters(prose).length === 1, JSON.stringify(TL.splitChapters(prose).map((c) => c.title)));

  /* ==================================================================
     B. #2 目录拖动改宽
     ================================================================== */
  group('B. #2 阅读器目录拖动改宽');

  const html = read('src/index.html');
  const css = read('src/css/app.css');
  const rdJs = read('src/js/reader.js');
  const stateJs = read('src/js/state.js');
  const i18n = read('src/js/i18n.js');
  const countKey = (k) => (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;

  ok('index.html 目录面板有拖拽手柄 #rdTocGrip', /id="rdTocGrip"/.test(html));
  ok('CSS 目录宽度走 --rd-toc-w 变量（默认 266px）', /\.rd-toc\.on\s*\{\s*width:\s*var\(--rd-toc-w,\s*266px\)/.test(css));
  ok('CSS 拖拽手柄 cursor: col-resize', /\.rd-toc-grip[\s\S]{0,220}cursor:\s*col-resize/.test(css));
  ok('reader.js 有宽度常量与钳制（180–520）', /TOC_W_MIN\s*=\s*180/.test(rdJs) && /TOC_W_MAX\s*=\s*520/.test(rdJs) && /TOC_W_DEF\s*=\s*266/.test(rdJs));
  ok('reader.js 持久化到 settings.rdTocWidth', /settings\.rdTocWidth/.test(rdJs));
  ok('reader.js 绑定 mousedown 拖动（松手 saveSettings）', /tocGrip\.addEventListener\('mousedown'/.test(rdJs) && /setTocWidth\(last, true\)/.test(rdJs));
  ok('reader.js 双击复位默认宽度', /tocGrip\.addEventListener\('dblclick'/.test(rdJs) && /setTocWidth\(TOC_W_DEF, true\)/.test(rdJs));
  ok('RD.open 每次打开恢复目录宽度', /applyTocWidth\(\)/.test(rdJs));
  ok('state.js 默认设置含 rdTocWidth: 266', /rdTocWidth:\s*266/.test(stateJs));
  ok('新文案 reader.tocDrag × 5 语言', countKey('reader.tocDrag') >= 5, String(countKey('reader.tocDrag')));

  /* ==================================================================
     C. #3 隐私空间详情 + 5 分钟自动锁定
     ================================================================== */
  group('C. #3 隐私空间右侧详情 + 离开 5 分钟自动锁定');

  const privJs = read('src/js/privacy.js');
  const libJs = read('src/js/library.js');
  const appJs = read('src/js/app.js');

  ok('app.js 隐私空间显示详情面板（showDetail）', /const showDetail = libraryish \|\| view === 'privacy'/.test(appJs) && /#detail'\)\.style\.display = showDetail/.test(appJs));
  ok('app.js 隐私空间显示详情按钮', /btnDetail'\)\.classList\.toggle\('hide', noChrome && view !== 'privacy'\)/.test(appJs));
  ok('privacy.js 单击走 LIB.select（选中看详情）', /selectItem\(host\.dataset\.id\)/.test(privJs) && /LIB\.select\(id, false\)/.test(privJs));
  ok('privacy.js 双击才打开阅读', /addEventListener\('dblclick'/.test(privJs) && /openItem\(host\.dataset\.id\)/.test(privJs));
  ok('privacy.js 点空白处取消选中', /LIB\.clearSelection\(\)/.test(privJs));
  ok('library.js listBody 支持 #privBody', /view === 'privacy'\) return \$\('#privBody'\)/.test(libJs));
  ok('library.js renderDetail 拦截非隐私视图的隐私条目', /b\.private && S\.state\.view !== 'privacy'/.test(libJs));
  ok('privacy.js 锁定时清掉隐私条目的 detailId', /db && db\.private/.test(privJs) && /S\.state\.detailId = null/.test(privJs));

  ok('privacy.js 自动锁定时长 5 分钟', /AUTO_LOCK_MS = 5 \* 60 \* 1000/.test(privJs));
  ok('privacy.js onViewChange 离开起表、回到撤表', /function onViewChange\(view\)/.test(privJs) && /view === 'privacy'\) \{ clearAutoLock\(\); return; \}/.test(privJs));
  ok('privacy.js 计时到点调用 S.lockPrivacy', /S\.lockPrivacy\(\)/.test(privJs) && /AUTO_LOCK_MS\)/.test(privJs));
  ok('app.js goto 末尾调用 PRIV.onViewChange(view)', /PRIV\.onViewChange\(view\)/.test(appJs));
  ok('PRIV 导出 onViewChange / AUTO_LOCK_MS', /onViewChange, clearAutoLock/.test(privJs) && /AUTO_LOCK_MS,/.test(privJs));
  ok('手动锁定清掉自动锁定时器', /clearAutoLock\(\);\s*\n\s*S\.lockPrivacy\(\)/.test(privJs));
  ok('CSS 隐私空间选中态 .pv-card.sel', /\.pv-card\.sel \.pv-cover/.test(css));

  /* ==================================================================
     D. #4 无内嵌封面用默认封面
     ================================================================== */
  group('D. #4 无内嵌封面 / 加载失败回落默认封面');

  ok('library.js coverInner 加载失败回落默认封面', /LIB\.fallbackCover\(this\)/.test(libJs) && /LIB\.fallbackCover = function/.test(libJs));
  ok('fallbackCover 用 genCoverHTML 生成默认封面', /LIB\.fallbackCover = function[\s\S]{0,500}genCoverHTML\(item\)/.test(libJs));
  ok('privacy.js coverOf 支持 coverUrl 与 cover 两种来源', /if \(b\.coverUrl\) src = String\(b\.coverUrl\)/.test(privJs) && /folio-file:\/\/\//.test(privJs));
  ok('privacy.js coverOf 加载失败回落默认封面', /LIB\.fallbackCover\(this\)/.test(privJs));
  ok('sources.js 搜索/下载预览封面失败回落', (read('src/js/sources.js').match(/LIB\.fallbackCover\(this\)/g) || []).length >= 2);
  ok('importer.js 平台书架封面失败回落', /LIB\.fallbackCover\(this\)/.test(read('src/js/importer.js')));
  ok('CSS .ps-cv / .dl-cv 补 position:relative 供 .gen-cover 定位', /\.ps-cv\s*\{[\s\S]{0,260}position:\s*relative/.test(css) && /\.dl-cv\s*\{[\s\S]{0,260}position:\s*relative/.test(css));

  /* ==================================================================
     E. 版本号 1.19.4
     ================================================================== */
  group('E. 版本号 1.19.4');

  ok('package.json 为 1.19.4', /"version":\s*"1\.19\.4"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.19.4', /id="appVersion"[^>]*>v1\.19\.4</.test(html));
  ok('index.html 关于页版本为 v1.19.4', /id="aboutVer">v1\.19\.4</.test(html));
  ok('app.js 兜底版本为 1.19.4', /S\.state\.sys\.version \|\| '1\.19\.4'/.test(appJs));
  ok('冒烟版本断言已更新为 v1.19.4', /mk1173\.version === 'v1\.19\.4'/.test(read('.devtools/smoke.js')));

  /* ================================================================== */
  lines.push('\n========================================================');
  lines.push(`  通过 ${pass} / ${pass + fail}    失败 ${fail}`);
  lines.push('========================================================');
  console.log(lines.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('verify-1.19.4 异常：', e);
  process.exit(1);
});
