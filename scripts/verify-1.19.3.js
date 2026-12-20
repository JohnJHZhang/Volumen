#!/usr/bin/env node
/*
 * v1.19.3 端到端验证
 *
 * 覆盖六项修复/优化 + 版本号：
 *   A. #1 章节顺序识别（第一章 / 第一话 / 01-99 / 1—99 / 第一章 第一话 /
 *        第一话 01 / ****(01-999) / 【****】(01-999) / 第二十一集 第29章 等）
 *        与乱序目录的保守重排；本地 TXT 切章扩展
 *   B. #2 书籍详情「下载到本地」落盘 TXT（LIB.downloadNet → saveToDir，
 *        未传 dir 时回落设置里的下载目录）
 *   C. #3 本地导入同名书「保留两者」（UI.confirm3 三选项 + i18n ×5）
 *   D. #4 行距 0.5–2.5（50–250）、字号 8–36（8–36）
 *   E. #5 阅读设置字体下拉修复（启动即渲染 + change 幂等绑定 + 兜底）
 *   F. #6 内容溢出（.chip 不换行不收缩、#view-privacy .section-head 折行）
 *   G. 版本号 1.19.3
 *
 * 用法：node scripts/verify-1.19.3.js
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
     A. #1 章节顺序
     ================================================================== */
  group('A. #1 章节序号解析（lib/chapter-order.js）');

  const pDi = CO.chapterNum('第一章 开端');
  ok('「第一章」→ num 1', pDi && pDi.num === 1, JSON.stringify(pDi));
  const pHua = CO.chapterNum('第一话 序');
  ok('「第一话」→ num 1', pHua && pHua.num === 1, JSON.stringify(pHua));

  const pRange = CO.chapterNum('01-99');
  ok('「01-99」→ {vol:1, num:99}', pRange && pRange.vol === 1 && pRange.num === 99, JSON.stringify(pRange));
  const pRange2 = CO.chapterNum('1—99');
  ok('「1—99」（破折号）→ {vol:1, num:99}', pRange2 && pRange2.vol === 1 && pRange2.num === 99, JSON.stringify(pRange2));
  const pDash = CO.chapterNum('12—标题');
  ok('「12—标题」→ num 12', pDash && pDash.num === 12, JSON.stringify(pDash));
  const pDash2 = CO.chapterNum('12 - 标题');
  ok('「12 - 标题」→ num 12', pDash2 && pDash2.num === 12, JSON.stringify(pDash2));

  const pMulti = CO.chapterNum('第12章 第3话');
  ok('「第12章 第3话」→ vol 12 / num 3', pMulti && pMulti.vol === 12 && pMulti.num === 3, JSON.stringify(pMulti));
  const pMulti2 = CO.chapterNum('第一章 第一话');
  ok('「第一章 第一话」→ vol 1 / num 1', pMulti2 && pMulti2.vol === 1 && pMulti2.num === 1, JSON.stringify(pMulti2));

  const pHuaTail = CO.chapterNum('第一话 01');
  ok('「第一话 01」→ vol 1 / num 1', pHuaTail && pHuaTail.vol === 1 && pHuaTail.num === 1, JSON.stringify(pHuaTail));
  const pHuaTail2 = CO.chapterNum('第一话 02 标题');
  ok('「第一话 02 标题」→ vol 1 / num 2', pHuaTail2 && pHuaTail2.vol === 1 && pHuaTail2.num === 2, JSON.stringify(pHuaTail2));

  const pParen = CO.chapterNum('****(01-999)');
  ok('「****(01-999)」→ {vol:1, num:999}', pParen && pParen.vol === 1 && pParen.num === 999, JSON.stringify(pParen));
  const pParen2 = CO.chapterNum('【****】(01-999)');
  ok('「【****】(01-999)」→ {vol:1, num:999}', pParen2 && pParen2.vol === 1 && pParen2.num === 999, JSON.stringify(pParen2));
  const pParen3 = CO.chapterNum('【某书】(01)');
  ok('「【某书】(01)」→ num 1（括号编号）', pParen3 && pParen3.num === 1, JSON.stringify(pParen3));
  const pBracket = CO.chapterNum('[12] 标题');
  ok('「[12] 标题」→ num 12（方括号编号）', pBracket && pBracket.num === 12, JSON.stringify(pBracket));

  const pComp = CO.chapterNum('第二十一集 第29章 星辰');
  ok('「第二十一集 第29章」→ {vol:21, num:29}', pComp && pComp.vol === 21 && pComp.num === 29, JSON.stringify(pComp));
  const pTail = CO.chapterNum('某某 01');
  ok('「某某 01」→ num 1（尾部编号兜底）', pTail && pTail.num === 1, JSON.stringify(pTail));
  const pFull = CO.chapterNum('第１２章 开端');
  ok('全角数字「第１２章」→ num 12', pFull && pFull.num === 12, JSON.stringify(pFull));

  group('A2. #1 目录排序：新格式与乱序');

  const mk = (a) => a.map((t) => ({ title: t }));
  const mkO = (a) => a.map((t) => ({ title: t, url: 'u:' + t, text: '' }));

  /* 预览块 + 正文（第一话 01 形态） */
  const hua = ['第05话 02', '第05话 01', '第04话 02',
    '第01话 01', '第01话 02', '第02话 01', '第02话 02', '第03话 01'];
  const rHua = CO.sortChapters(mk(hua));
  ok('「第N话 NN」预览块被重排', rHua.reordered === true && rHua.reason === 'preview-block-front', rHua.reason);
  ok('「第N话 NN」重排后 01..05 顺序正确',
    rHua.chapters.map((c) => c.title).join('|') ===
    '第01话 01|第01话 02|第02话 01|第02话 02|第03话 01|第04话 02|第05话 01|第05话 02',
    rHua.chapters.map((c) => c.title).join('|'));

  /* 1—NN 顺序不动 */
  const range = []; for (let i = 1; i <= 12; i += 1) range.push('1—' + String(i).padStart(2, '0'));
  ok('「1—NN」已有序目录不动', CO.sortChapters(mk(range)).reordered === false);

  /* ****(01-999) 乱序 → 全局保守重排 */
  const parenShuffled = ['****(01-003)', '****(01-001)', '****(01-002)', '****(01-004)', '****(01-005)'];
  const rParen = CO.sortChapters(mk(parenShuffled));
  ok('「****(01-NNN)」乱序目录被重排', rParen.reordered === true && rParen.reason === 'global-order', rParen.reason);
  ok('「****(01-NNN)」重排后 01→05', rParen.chapters.map((c) => c.title).join('|') ===
    '****(01-001)|****(01-002)|****(01-003)|****(01-004)|****(01-005)',
    rParen.chapters.map((c) => c.title).join('|'));

  /* 【****】(01-999) 乱序 */
  const bracketShuffled = ['【书】(01-003)', '【书】(01-001)', '【书】(01-002)', '【书】(01-004)', '【书】(01-005)'];
  const rBracket = CO.sortChapters(mk(bracketShuffled));
  ok('「【****】(01-NNN)」乱序目录被重排', rBracket.reordered === true && rBracket.reason === 'global-order', rBracket.reason);

  /* 第一章 第一话 多级编号：同章内各话可按话号排 */
  const multi = ['第二章 第二话', '第一章 第二话', '第一章 第一话', '第二章 第一话', '第三章 第一话'];
  const rMulti = CO.sortChapters(mk(multi));
  ok('「第一章 第一话」多级编号目录被重排', rMulti.reordered === true, rMulti.reason);
  ok('「第一章 第一话」重排后章/话顺序正确',
    rMulti.chapters.map((c) => c.title).join('|') ===
    '第一章 第一话|第一章 第二话|第二章 第一话|第二章 第二话|第三章 第一话',
    rMulti.chapters.map((c) => c.title).join('|'));

  /* 乱序 1..10（单卷）→ global-order */
  const shuffled = ['第3章', '第1章', '第2章', '第5章', '第4章', '第6章', '第7章', '第8章', '第9章', '第10章'];
  const rSh = CO.sortChapters(mk(shuffled));
  ok('单卷乱序「3,1,2,5,4,6…」被重排', rSh.reordered === true && rSh.reason === 'global-order', rSh.reason);
  ok('乱序重排后 1..10 严格递增', (() => {
    for (let i = 0; i < 10; i += 1) if (CO.chapterNum(rSh.chapters[i].title).num !== i + 1) return false;
    return true;
  })(), rSh.chapters.map((c) => c.title).join(','));

  /* 逆序 10..1 */
  const rev = Array.from({ length: 10 }, (_, i) => '第' + (10 - i) + '章');
  const rRev = CO.sortChapters(mk(rev));
  ok('整本逆序 10..1 被重排为 1..10', rRev.reordered === true && rRev.chapters[0].title === '第1章' && rRev.chapters[9].title === '第10章', rRev.reason);

  /* 回归保护：多卷重复编号不误伤 / 正常顺序不动 / 页式标题不动 */
  const mao = []; for (let v = 0; v < 4; v += 1) for (let i = 1; i <= 6; i += 1) mao.push('0' + i + '、文章' + v + '-' + i);
  ok('多卷重复编号（毛选形态）仍不误伤', CO.sortChapters(mk(mao)).reordered === false);
  const dup = []; for (let v = 0; v < 3; v += 1) for (let i = 1; i <= 6; i += 1) dup.push('第' + i + '章 卷' + v);
  ok('「第N章」重复编号（多卷）不误伤', CO.sortChapters(mk(dup)).reordered === false);
  const page = Array.from({ length: 20 }, (_, i) => 'Page ' + (i + 1));
  ok('Page 1..20（无章节号）不动', CO.sortChapters(mk(page)).reordered === false);
  const normal = Array.from({ length: 40 }, (_, i) => '第' + (i + 1) + '章 标题');
  ok('正常顺序 1..40 不动', CO.sortChapters(mk(normal)).reordered === false);
  ok('少于 5 条不动', CO.sortChapters([{ title: '第1章' }, { title: '第2章' }]).reordered === false);

  /* 既有预览块（三体 / 短篇 / 复合编号）回归 */
  const santi = ['后记'];
  for (let i = 35; i >= 24; i -= 1) santi.push(i + (i === 35 ? '虫子' : '.' + (i === 24 ? '叛乱' : '第' + i + '节')));
  for (let i = 1; i <= 23; i += 1) santi.push(i + '.第' + i + '章');
  const rSanti = CO.sortChapters(mk(santi));
  ok('三体式预览块回归：仍识别并重排', rSanti.reordered === true && rSanti.reason === 'preview-block-front', rSanti.reason);
  const short = ['【新婚小娇妻】（06）（完） 06-06', '【新婚小娇妻】（05） 06-06', '【新婚小娇妻】（04） 06-06',
    '【新婚小娇妻】（01） 06-06', '【新婚小娇妻】（02） 06-06', '【新婚小娇妻】（03） 06-06'];
  const rShort = CO.sortChapters(mk(short));
  ok('短篇 06,05,04,01,02,03 回归：仍重排为 01..06', rShort.reordered === true && /（01）/.test(rShort.chapters[0].title) && /（06）/.test(rShort.chapters[5].title), rShort.reason);
  const comp = [
    ...['第二集 第12章 十二', '第二集 第11章 十一', '第二集 第10章 十'].map((t) => mkO([t])[0]),
    ...Array.from({ length: 5 }, (_, i) => mkO(['第一集 第' + (i + 1) + '章 标题' + (i + 1)])[0]),
    ...Array.from({ length: 12 }, (_, i) => mkO(['第二集 第' + (i + 1) + '章 标题' + (i + 1)])[0]),
  ];
  const rComp = CO.sortChapters(comp);
  ok('复合编号（集+章）回归：仍重排且首章第一集第1章', rComp.reordered === true && rComp.chapters[0].title === '第一集 第1章 标题1', rComp.reason);

  /* 乱序重排的 remap 合法 */
  ok('乱序重排返回 remap 且合法', typeof rSh.remap === 'function' && (() => {
    for (let i = 0; i < 10; i += 1) { const v = rSh.remap(i); if (!(v >= 0 && v < 10)) return false; }
    return true;
  })());

  group('A3. #1 本地 TXT 切章扩展（lib/text.js）');

  const t1 = '01-01 开端\n正文一\n01-02 发展\n正文二\n01-03 高潮\n正文三';
  ok('TXT 识别「01-01」连字符章节', TL.splitChapters(t1).length === 3, String(TL.splitChapters(t1).length));
  const t2 = '第一话 01\n正文A\n第一话 02\n正文B\n第二话 01\n正文C';
  ok('TXT 识别「第一话 01」章节', TL.splitChapters(t2).length === 3, String(TL.splitChapters(t2).length));
  const t3 = '【某书】(01)\n正文一\n【某书】(02)\n正文二';
  ok('TXT 识别「【某书】(01)」章节', TL.splitChapters(t3).length === 2, String(TL.splitChapters(t3).length));
  const t4 = '第一章 风起\n正文甲\n\n第二章 云涌\n正文乙';
  ok('TXT 标准「第N章」切章不受影响', TL.splitChapters(t4).length === 2);
  const plain = '只是一段普通的文字没有任何章节标记。';
  ok('无章节短文本仍为单章', TL.splitChapters(plain).length === 1 && TL.splitChapters(plain)[0].title === '');
  const prose = '今天天气很好。\n他走了出去。\n01 号选手站起来了\n01 号选手成绩不错\n02 号选手也来了\n03 号选手没来';
  ok('正文句子不会被误判成章节标题', TL.splitChapters(prose).length === 1, JSON.stringify(TL.splitChapters(prose).map((c) => c.title)));

  /* ==================================================================
     B. #2 下载到本地落盘 TXT
     ================================================================== */
  group('B. #2 书籍详情「下载到本地」落盘 TXT');

  const mainJs = read('main.js');
  const libJs = read('src/js/library.js');
  const saveSeg = mainJs.slice(mainJs.indexOf("handle('net:saveToDir'"), mainJs.indexOf("handle('net:saveToDir'") + 1800);

  ok('LIB.downloadNet 下载完成后调用 saveToDir', /saveToDir\(\{[\s\S]{0,200}filename:[\s\S]{0,80}\.txt/.test(libJs) ||
    /window\.folio\.saveToDir\(\{[\s\S]{0,240}bookId/.test(libJs));
  ok('LIB.downloadNet 用设置里的下载目录（download.dir）', /settings\.download \|\| \{\}\)\.dir/.test(libJs) || /download\.dir/.test(libJs));
  ok('LIB.downloadNet 落盘失败抛错（不谎报成功）', /if \(!saved \|\| !saved\.ok\)/.test(libJs) && /follow\.saveFail/.test(libJs));
  ok('LIB.downloadNet 成功 toast 带实际保存路径', /follow\.downloadedTo[\s\S]{0,120}path/.test(libJs));
  ok('net:saveToDir 未传 dir 时回落 settings.download.dir', /idx\.settings\.download\.dir/.test(saveSeg) && /store\.resolveDownloadDir\(chosen/.test(saveSeg));
  ok('net:saveToDir 的 bookId 分支仍走排序出口导出（与阅读器同序）', /store\.loadBookTextOrdered\(bookId\)/.test(saveSeg) && /c\.title[\s\S]{0,80}c\.text/.test(saveSeg));

  const i18n = read('src/js/i18n.js');
  const countKey = (k) => (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;
  ok('新文案 follow.downloadedTo × 5 语言', countKey('follow.downloadedTo') >= 5, String(countKey('follow.downloadedTo')));
  ok('新文案 follow.saveFail × 5 语言', countKey('follow.saveFail') >= 5, String(countKey('follow.saveFail')));

  /* ==================================================================
     C. #3 同名导入「保留两者」
     ================================================================== */
  group('C. #3 本地导入同名书「保留两者」');

  const appJs = read('src/js/app.js');
  const html = read('src/index.html');

  ok('UI.confirm3 三选项弹窗已定义', /UI\.confirm3\s*=\s*function/.test(appJs) && /done\('ok'\)/.test(appJs) && /done\('extra'\)/.test(appJs) && /done\('cancel'\)/.test(appJs));
  ok('#sheet 新增第三按钮 #sheetExtra', /id="sheetExtra"/.test(html));
  ok('UI.confirm 支持 extra 选项（向后兼容）', /const extra = \$\('#sheetExtra'\)/.test(appJs) && /opts\.extra/.test(appJs));
  ok('importPaths 同名分支改为 UI.confirm3 三选一', /UI\.confirm3\(t\('src\.sameNameReplace'/.test(libJs));
  ok('importPaths 保留「替换」分支（purgeBook）', /LIB\.purgeBook\(same\.id\)/.test(libJs));
  ok('importPaths 保留「取消」清理分支（purgeFiles）', /purgeFiles\(\[item\.id\]\)/.test(libJs));
  ok('importPaths 「保留两者」不删旧条目（else 分支存在）', /choice === 'ok'[\s\S]{0,200}else \{/.test(libJs) && /保留两者/.test(libJs));
  ok('新文案 src.sameNameKeepBoth × 5 语言', countKey('src.sameNameKeepBoth') >= 5, String(countKey('src.sameNameKeepBoth')));
  ok('旧文案 src.sameNameReplace / sameNameOk / sameNameCancel 仍在', countKey('src.sameNameReplace') >= 5 && countKey('src.sameNameOk') >= 5 && countKey('src.sameNameCancel') >= 5);

  /* ==================================================================
     D. #4 行距 0.5–2.5 / 字号 8–36
     ================================================================== */
  group('D. #4 行距 0.5–2.5 / 字号 8–36');

  ok('#rdFs 范围 8–36', /id="rdFs"[^>]*min="8"[^>]*max="36"/.test(html));
  ok('#rdLh 范围 50–250（0.50–2.50）', /id="rdLh"[^>]*min="50"[^>]*max="250"/.test(html));
  ok('#fontSizeRng 范围 8–36', /id="fontSizeRng"[^>]*min="8"[^>]*max="36"/.test(html));
  ok('#lineHeightRng 范围 50–250', /id="lineHeightRng"[^>]*min="50"[^>]*max="250"/.test(html));

  const rdJs = read('src/js/reader.js');
  ok('阅读器行距按 /100 写入 --rd-lh（0.5 / 2.5 精度正确）', /\(st\.lineHeight \/ 100\)\.toString\(\)/.test(rdJs));
  ok('applyStyle 回填行距显示为两位小数', /\(st\.lineHeight \/ 100\)\.toFixed\(2\)/.test(rdJs));
  ok('字号直接写 px（8 / 36 生效）', /st\.fontSize \+ 'px'/.test(rdJs));

  /* ==================================================================
     E. #5 阅读设置字体下拉
     ================================================================== */
  group('E. #5 阅读设置字体下拉修复');

  const setJs = read('src/js/settings.js');

  ok('boot 在 loadFonts 后调用 renderFontOptions', /await SETTINGS\.loadFonts\(\)[\s\S]{0,400}SETTINGS\.renderFontOptions\(\)/.test(appJs));
  ok('#rdFontSel 的 change 幂等绑定（dataset 标记）', /dataset\.folioBound/.test(setJs));
  ok('applyStyle 兜底：下拉为空时补渲染选项', /const fs = \$\('#rdFontSel'\)[\s\S]{0,200}!fs\.options\.length[\s\S]{0,160}renderFontOptions/.test(rdJs));
  ok('打开阅读设置浮层时兜底补渲染', /\$\('#rdSet'\)\.addEventListener\('click'[\s\S]{0,500}renderFontOptions/.test(rdJs));

  /* ==================================================================
     F. #6 内容溢出
     ================================================================== */
  group('F. #6 内容显示溢出修复');

  const css = read('src/css/app.css');
  const chipRule = (css.match(/\.chip\s*\{[\s\S]*?\n\}/) || [''])[0];
  ok('.chip 声明 white-space:nowrap 与 flex:0 0 auto', /white-space:\s*nowrap/.test(chipRule) && /flex:\s*0 0 auto/.test(chipRule));
  const privRule = (css.match(/#view-privacy \.section-head\s*\{[\s\S]*?\n\}/) || [''])[0];
  ok('#view-privacy .section-head 允许折行（flex-wrap: wrap）', /flex-wrap:\s*wrap/.test(privRule));
  ok('#view-privacy 工具栏控件不收缩（chip/seg/select/btn flex:0 0 auto）', /#view-privacy \.section-head > \.chip[\s\S]{0,220}flex:\s*0 0 auto/.test(css));
  const secRule = (css.match(/\.section-head\s*\{[\s\S]*?\n\}/) || [''])[0];
  ok('.section-head 通用规则允许折行', /flex-wrap:\s*wrap/.test(secRule));
  const subRule = (css.match(/\.sub-actions\s*\{[\s\S]*?\n\}/) || [''])[0];
  ok('.sub-actions 操作条允许折行', /flex-wrap:\s*wrap/.test(subRule));

  /* ==================================================================
     G. 版本号 1.19.3
     ================================================================== */
  group('G. 版本号 1.19.3');

  ok('package.json 为 1.19.3', /"version":\s*"1\.19\.3"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.19.3', /id="appVersion"[^>]*>v1\.19\.3</.test(html));
  ok('index.html 关于页版本为 v1.19.3', /id="aboutVer">v1\.19\.3</.test(html));
  ok('app.js 兜底版本为 1.19.3', /S\.state\.sys\.version \|\| '1\.19\.3'/.test(appJs));
  ok('冒烟版本断言已更新为 v1.19.3', /mk1173\.version === 'v1\.19\.3'/.test(read('.devtools/smoke.js')));

  /* ================================================================== */
  lines.push('\n========================================================');
  lines.push(`  通过 ${pass} / ${pass + fail}    失败 ${fail}`);
  lines.push('========================================================');
  console.log(lines.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('verify-1.19.3 异常：', e);
  process.exit(1);
});
