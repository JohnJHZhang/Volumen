#!/usr/bin/env node
/*
 * v1.17.2 端到端验证
 *
 * 覆盖四件事：
 *   A. 目录排序（chapter-order）：只动「预览块在前」的书，其余不动；进度迁移正确
 *   B. 有声书界面：封面 DOM/CSS/JS 已彻底移除，书名上方显示
 *   C. 阅读器书签：选区浮条 + addBookmark 链路真实可用，写入格式与 tools.js 对齐
 *   D. 设置结构：备份管理并入存储与缓存；WebDAV 迁入功能管理二级菜单
 *
 * 用法：node scripts/verify-1.17.2.js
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

/* ==================================================================
   A. 目录排序
   ================================================================== */
group('A. 目录排序（lib/chapter-order.js）');

const CO = require(path.join(ROOT, 'lib/chapter-order.js'));

/* A1：中文数字解析 */
const CN = [['第一章', 1], ['第二十三章', 23], ['第十章', 10], ['第十二章', 12],
  ['第一百零五章', 105], ['第两百章', 200], ['第壹章', 1]];
let cnOk = true; const cnBad = [];
for (const [s, want] of CN) {
  const got = CO.chapterNum(s);
  if (!got || got.num !== want) { cnOk = false; cnBad.push(s + '→' + (got && got.num)); }
}
ok('中文数字 第N章 解析（7 例）', cnOk, cnBad.join(', '));

/* A2：五种序号形态 */
const KINDS = [
  ['35虫子', 35, 'plain'],
  ['33.智子', 33, 'dot'],
  ['24、叛乱', 24, 'dot'],
  ['Chapter 7', 7, 'en'],
  ['12', 12, 'bare'],
];
let kindOk = true; const kindBad = [];
for (const [s, want, kind] of KINDS) {
  const g = CO.chapterNum(s);
  if (!g || g.num !== want) { kindOk = false; kindBad.push(s + '→' + JSON.stringify(g)); }
}
ok('五种序号形态解析', kindOk, kindBad.join(', '));

/* A3：三体真实形态 —— 头部递减预览块必须被搬回正确位置 */
const santi = ['后记'];
for (let i = 35; i >= 24; i -= 1) santi.push(i + (i === 35 ? '虫子' : '.' + (i === 24 ? '叛乱' : '第' + i + '节')));
for (let i = 1; i <= 23; i += 1) santi.push(i + '.第' + i + '章');
const rs = CO.sortChapters(santi.map((title) => ({ title })));
ok('三体式目录被识别并重排', rs.reordered === true, rs.reason);
ok('三体式目录重排后从第 1 章正序（首条为 1.x）', /^1[.、]/.test(rs.chapters[0] && rs.chapters[0].title), rs.chapters[0] && rs.chapters[0].title);
ok('三体式目录 1..23 全部就位且递增', (() => {
  for (let i = 0; i < 23; i += 1) {
    const n = CO.chapterNum(rs.chapters[i].title);
    if (!n || n.num !== i + 1) return false;
  }
  return true;
})(), rs.chapters.slice(0, 24).map((c) => c.title).join(' | '));
ok('三体式目录倒数第二条为 35', /^35/.test(rs.chapters[rs.chapters.length - 2] && rs.chapters[rs.chapters.length - 2].title),
  rs.chapters[rs.chapters.length - 2] && rs.chapters[rs.chapters.length - 2].title);
ok('无序号条目「后记」被分到末尾', /后记/.test(rs.chapters[rs.chapters.length - 1].title));

/* A4：多卷书（每卷从 01 重数）绝不能被全局排序 */
const maoxuan = [];
for (let v = 0; v < 4; v += 1) {
  for (let i = 1; i <= 6; i += 1) maoxuan.push({ title: '0' + i + '、文章' + v + '-' + i });
}
const rm = CO.sortChapters(maoxuan);
ok('多卷重复编号不误伤（毛选形态）', rm.reordered === false, rm.reason);

/* A5：已正常排序的书不动 */
const normal = [];
for (let i = 1; i <= 40; i += 1) normal.push({ title: '第' + i + '章 标题' });
ok('正常顺序目录不动', CO.sortChapters(normal).reordered === false);

/* A6：条目太少不动 */
ok('少于 5 条不动', CO.sortChapters([{ title: '第1章' }, { title: '第2章' }]).reordered === false);

/* A7：进度迁移 remap 必须把旧下标映射到新位置 */
if (rs.reordered && typeof rs.remap === 'function') {
  let consistent = true;
  const total = rs.chapters.length;
  for (let oldIdx = 0; oldIdx < total; oldIdx += 1) {
    const newIdx = rs.remap(oldIdx);
    /* remap 只保证「有对应项的下标」正确，且结果必须在合法范围内 */
    if (newIdx < 0 || newIdx >= total) { consistent = false; break; }
  }
  ok('remap 输出落在合法区间', consistent);

  const oldTitles = santi.map((title) => ({ title }));
  const sample = 5;
  const oldTitle = oldTitles[sample] && oldTitles[sample].title;
  const newTitle = rs.chapters[rs.remap(sample)] && rs.chapters[rs.remap(sample)].title;
  ok('remap 迁移后章节标题一致', oldTitle === newTitle, oldTitle + ' vs ' + newTitle);
} else {
  ok('remap 存在', false, 'sortChapters 未返回 remap');
}

/* A8：store 出口统一 —— 三个 IPC 都必须走 loadBookTextOrdered */
const mainSrc = read('main.js');
const ipcOk = [
  /handle\('book:chapters'[\s\S]{0,400}loadBookTextOrdered/,
  /handle\('book:chapter'[\s\S]{0,400}loadBookTextOrdered/,
  /handle\('book:chaptersText'[\s\S]{0,400}loadBookTextOrdered/,
].every((re) => re.test(mainSrc));
ok('三个书籍 IPC 统一走 loadBookTextOrdered 出口', ipcOk);

const storeSrc = read('lib/store.js');
ok('store 导出 loadBookTextOrdered', /loadBookTextOrdered/.test(storeSrc) && /module\.exports[\s\S]*loadBookTextOrdered/.test(storeSrc));
ok('进度迁移带 tocOrderFixed 只做一次的标记', /tocOrderFixed/.test(storeSrc));
ok('章节序缓存按 mtime + 长度失效', /mtimeMs/.test(storeSrc) && /chapters\.length/.test(storeSrc));

/* ==================================================================
   B. 有声书界面
   ================================================================== */
group('B. 有声书界面（#2：取消封面，书名只在上方）');

const html = read('src/index.html');
const abHtml = html.slice(html.indexOf('id="abook"'), html.indexOf('id="abAudio"'));
ok('DOM 里已无封面容器 ab-art / abArt', !/ab-art|id="abArt"/.test(abHtml));
ok('DOM 里有书名容器 abBookTitle', /id="abBookTitle"/.test(abHtml));
ok('书名容器在有声书舞台顶部（先于波形）',
  abHtml.indexOf('id="abBookTitle"') < abHtml.indexOf('id="abWaveWrap"'));
ok('曲名 abTrackName 保留且紧随书名之后',
  abHtml.indexOf('id="abTrackName"') > abHtml.indexOf('id="abBookTitle"'));
ok('曲名不再出现在 ab-songbar 里作为大标题',
  !/ab-songname/.test(abHtml));

const abJs = read('src/js/audiobook.js');
ok('JS 不再取 abArt 节点', !/q\('abArt'\)/.test(abJs));
ok('JS 不再渲染封面（无 el.art / genCoverHTML 到播放器）', !/el\.art\b/.test(abJs));
ok('JS 有 el.bookTitle 并写入书名', /el\.bookTitle\s*=\s*q\('abBookTitle'\)/.test(abJs) && /el\.bookTitle\.textContent\s*=\s*bookName/.test(abJs));

const abCss = read('src/css/app.css');
ok('CSS 已无 .ab-art 系列规则', !/\.ab-art\b/.test(abCss) && !/\.ab-art-ph/.test(abCss));
ok('CSS 有 .ab-booktitle 大号书名', /\.ab-booktitle\s*\{[^}]*font-size:\s*22px/.test(abCss));
ok('CSS 有 .ab-head 承载书名区', /\.ab-head\s*\{/.test(abCss));
ok('窄窗口媒体查询已同步（录 .ab-booktitle 字号）', /@media \(max-width: 860px\)[\s\S]{0,600}\.ab-booktitle/.test(abCss));

/* ==================================================================
   C. 阅读器书签
   ================================================================== */
group('C. 阅读器书签（#3：选中文字加书签）');

const rdJs = read('src/js/reader.js');
ok('存在 addBookmark 实现', /function addBookmark\(/.test(rdJs));
ok('addBookmark 写入 book.bookmarks', /live\.bookmarks\.unshift\(/.test(rdJs));
ok('书签字段与 tools.js 对齐（chapter/chapterTitle/text/at）',
  /chapter:\s*idx/.test(rdJs) && /chapterTitle:/.test(rdJs) && /text:\s*body\.slice/.test(rdJs) && /at:\s*Date\.now\(\)/.test(rdJs));
ok('addBookmark 后调用 S.upsertBook 落盘', /S\.upsertBook\(live\)/.test(rdJs));
ok('重复书签被拦下', /bookmarkExists/.test(rdJs));
ok('存在选区浮条定位 showSelBar', /function showSelBar\(/.test(rdJs));
ok('选区只认正文（#rdText / #rdChTitle）', /closest\('#rdText, #rdChTitle'\)/.test(rdJs));
ok('浮条按钮 mousedown 阻止了选区被清空', /rdSelBm'\)\.addEventListener\('mousedown'/.test(rdJs) && /preventDefault/.test(rdJs));
ok('顶栏书签按钮已绑定', /#rdBmBtn'\)\.addEventListener\('click'/.test(rdJs));
ok('没有选区时顶栏按钮用本章开头兜底', /RD\.bookmarkCurrent\s*=/.test(rdJs));
ok('复制走 clipboard 且有 execCommand 回落', /navigator\.clipboard/.test(rdJs) && /execCommand\('copy'\)/.test(rdJs));

ok('DOM 有选区浮条 rdSelBar', /id="rdSelBar"/.test(html));
ok('DOM 有加书签按钮 rdSelBm', /id="rdSelBm"/.test(html));
ok('DOM 有顶栏书签按钮 rdBmBtn', /id="rdBmBtn"/.test(html));

ok('CSS 有 .rd-selbar 且默认不可见', /\.rd-selbar\s*\{[^}]*opacity:\s*0/.test(abCss));
ok('CSS 有 .rd-text 可选中的显式声明', /\.rd-text,\s*\.rd-ch-title\s*\{[^}]*user-select:\s*text/.test(abCss));

/* i18n：五语言都得有新增文案 */
const i18n = read('src/js/i18n.js');
const LANGS = 5;
const countOf = (k) => (i18n.match(new RegExp("'" + k + "'", 'g')) || []).length;
for (const k of ['reader.addBookmark', 'reader.copyText', 'reader.copied', 'reader.bookmarkAdded', 'reader.bookmarkExists', 'reader.selEmpty']) {
  ok('i18n ' + k + ' 覆盖 5 语言', countOf(k) === LANGS, '实际 ' + countOf(k));
}

/* ==================================================================
   D. 设置结构
   ================================================================== */
group('D. 设置结构（#4：备份并入存储；WebDAV 迁入功能管理）');

ok('设置导航已无「备份与同步」一级项', !/data-set="backup"[^>]*data-i18n="set\.cat\.backup"/.test(html));
const setJs = read('src/js/settings.js');
ok('SET_CATS.storage 含 backup 组', /storage:\s*\['storage',\s*'download',\s*'backup'\]/.test(setJs));
ok('SET_CATS 不再有 backup 分类', !/^\s*backup:\s*\[/m.test(setJs));

ok('设置页已移除 WebDAV 分组主体', !/<div class="set-group" data-set="webdav">/.test(html));
ok('功能管理有 WebDAV 一级卡片 hubWebdav', /id="hubWebdav"/.test(html));
ok('功能管理有 WebDAV 二级面板 srcPanelWebdav', /id="srcPanelWebdav"/.test(html));
ok('原坚果云卡片 hubJianguo 已从一级页移除', !/id="hubJianguo"/.test(html));
ok('WebDAV 表单控件 id 沿用（wdUrl/wdUser/wdPass/wdDir/wdAuto）',
  ['wdUrl', 'wdUser', 'wdPass', 'wdDir', 'wdAuto'].every((id) => new RegExp('id="' + id + '"').test(html)));

const toolsJs = read('src/js/tools.js');
ok('tools.js PANELS 含 webdav', /PANELS\s*=\s*\[[^\]]*'webdav'/.test(toolsJs));
ok('tools.js CARD_OF 指向 hubWebdav', /webdav:\s*'hubWebdav'/.test(toolsJs));
ok('tools.js PANEL_SEL 指向 #srcPanelWebdav', /webdav:\s*'#srcPanelWebdav'/.test(toolsJs));
ok('进入 webdav 面板会回填配置', /sub === 'webdav'[\s\S]{0,120}refreshWebdav/.test(toolsJs));
ok('一级卡片点击绑定到 showPanel(webdav)', /#hubWebdav'\)[\s\S]{0,120}showPanel\('webdav'\)/.test(toolsJs));
ok('settings.js 导出 refreshWebdav', /SET\.refreshWebdav\s*=\s*refreshWebdav/.test(setJs));

for (const k of ['set.webdavDesc', 'set.webdavLead', 'set.webdavRemote', 'set.wdPresetJianguo']) {
  ok('i18n ' + k + ' 覆盖 5 语言', countOf(k) === LANGS, '实际 ' + countOf(k));
}

/* ==================================================================
   E. 版本号
   ================================================================== */
group('E. 版本号 1.17.2');

ok('package.json 为 1.17.2', /"version":\s*"1\.17\.2"/.test(read('package.json')));
ok('index.html 侧栏版本为 v1.17.2', /id="appVersion"[^>]*>v1\.17\.2</.test(html));
ok('index.html 关于页版本为 v1.17.2', /id="aboutVer">v1\.17\.2</.test(html));
ok('app.js 兜底版本已更新', !/1\.17\.1/.test(read('src/js/app.js')));

/* ================================================================== */
console.log(lines.join('\n'));
console.log('\n' + '='.repeat(56));
console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
console.log('='.repeat(56));
process.exit(fail ? 1 : 0);
