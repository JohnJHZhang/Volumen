#!/usr/bin/env node
/*
 * v1.19.0 端到端验证
 *
 * 覆盖九项改动：
 *   A. #1 登录后书源搜索注入登录态 Cookie
 *   B. #2 下载到本地写出完整正文文件（bookId 分支）
 *   C. #3/#4 阅读器顶栏/底栏 .hide 不塌缩布局（CSS 契约）
 *   D. #5 资料库位置自定义（配置读写 / 迁移 / 校验 / adopted / reset）
 *   E. #6 文本导入：HTML / Markdown 转纯文本并识别章节
 *   F. #7 导入入口统一为「导入文件」+ 按扩展名路由
 *   G. #8 取消「导入语音」入口与阅读器音频播放界面
 *   H. #9 同名书籍加入书架弹窗确认替换
 *   I. i18n ×5 对齐 + 版本号 1.19.0
 *
 * 用法：node scripts/verify-1.19.0.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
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

/* ================================================================== */
(async () => {
  const textlib = require(path.join(ROOT, 'lib/text.js'));

  /* ==================================================================
     E. #6 文本导入：HTML / Markdown 转纯文本并识别章节
     ================================================================== */
  group('E. #6 文本导入：HTML / Markdown 解析与切章');

  const html = `<!DOCTYPE html><html><head><title>t</title><style>.x{color:red}</style>
<script>var a=1;</script></head><body>
<h1>第一章 开端</h1><p>这是&nbsp;第一章的正文&amp;内容。</p><p>第二段落。</p>
<h1>第二章 发展</h1><div>第二章正文<br>换行后内容</div>
<ul><li>列表项A</li><li>列表项B</li></ul>
</body></html>`;
  const hp = textlib.parseDocument(Buffer.from(html, 'utf8'), 'html');
  ok('HTML 标签全部剥离', !/[<>]/.test(hp.text), hp.text.slice(0, 40));
  ok('HTML 实体解码（&amp; &nbsp;）', hp.text.includes('第一章的正文&内容'));
  ok('HTML 丢弃 script / style 内容', !hp.text.includes('var a=1') && !hp.text.includes('color:red'));
  ok('HTML 按 h1 切成 2 章', hp.chapters.length === 2, JSON.stringify(hp.chapters.map((c) => c.title)));
  ok('HTML 章节标题正确', hp.chapters[0].title === '第一章 开端' && hp.chapters[1].title === '第二章 发展');
  ok('HTML 列表项不误判为标题', hp.chapters[1].text.includes('列表项A') && hp.chapters.length === 2);

  const md = `# 书名总标题

一些前言内容在这里，足够长足够长足够长足够长足够长足够长足够长足够长。

## 第一节

这是**第一节**的*正文*，带[链接](http://x.com)和\`代码\`。

## 第二节

> 引用内容
- 列表1
- 列表2

第二节结束。`;
  const mp = textlib.parseDocument(Buffer.from(md, 'utf8'), 'md');
  ok('MD 去掉 # * ` > 等标记', !/[#*`>]/.test(mp.text), mp.text.slice(0, 40));
  ok('MD 链接保留文字、去掉 URL', mp.text.includes('链接') && !mp.text.includes('http://x.com'));
  ok('MD 按 # 标题切章（≥2）', mp.chapters.length >= 2, JSON.stringify(mp.chapters.map((c) => c.title)));
  ok('MD 粗体标记被清除', (mp.chapters.find((c) => c.title === '第一节') || {}).text.includes('第一节的正文'));

  const txt = `第一章 风起\n正文甲\n\n第二章 云涌\n正文乙`;
  const tp = textlib.parseDocument(Buffer.from(txt, 'utf8'), 'txt');
  ok('TXT 切章不受影响（2 章）', tp.chapters.length === 2, JSON.stringify(tp.chapters.map((c) => c.title)));
  const plain = textlib.parseDocument(Buffer.from('只是一段普通的文字没有任何章节标记。', 'utf8'), 'txt');
  ok('无章节短文本仍为单章', plain.chapters.length === 1 && plain.chapters[0].title === '');

  const mainSrc = read('main.js');
  ok('book:import 走 parseDocument', /textlib\.parseDocument\(raw, ext\)/.test(mainSrc));
  ok('media:importText 走 parseDocument', /textlib\.parseDocument\(raw, path\.extname\(filePath\)\)/.test(mainSrc));
  const rdSrc = read('src/js/reader.js');
  ok('文本素材整篇拼接展示（不再只取第 0 章）', /r\.data[\s\S]{0,200}map\(\(c\) =>[\s\S]{0,120}join\('\\n\\n\\n'\)/.test(rdSrc));

  /* ==================================================================
     A. #1 登录后书源搜索注入登录态 Cookie
     ================================================================== */
  group('A. #1 登录态 Cookie 注入');

  const engSrc = read('lib/source-engine.js');
  ok('request() 注入 source.auth.cookie', /source\.auth\.loggedIn[\s\S]{0,400}headers\['Cookie'\]\s*=\s*authCookie/.test(engSrc));
  ok('登录态 Cookie 在 needCookie 判定之前写入', (() => {
    const iAuth = engSrc.indexOf("headers['Cookie'] = authCookie");
    const iNeed = engSrc.indexOf('const needCookie');
    return iAuth > 0 && iNeed > iAuth;
  })());
  ok('未登录（loggedIn=false）不注入', /source\.auth && source\.auth\.loggedIn/.test(engSrc));

  /* ==================================================================
     B. #2 下载到本地写出完整正文文件
     ================================================================== */
  group('B. #2 下载到本地：bookId 导出完整正文');

  const saveDirIdx = mainSrc.indexOf("handle('net:saveToDir'");
  const saveDirSeg = mainSrc.slice(saveDirIdx, saveDirIdx + 1800);
  ok('bookId 分支与 dataUrl/text 平级', /else if \(bookId\)/.test(saveDirSeg) && !/if \(dataUrl\)[\s\S]{0,200}else if \(bookId\)[\s\S]{0,200}else if \(text/.test(saveDirSeg));
  ok('bookId 分支读取章节正文并拼接', /store\.loadBookText\(bookId\)/.test(saveDirSeg) && /c\.title[\s\S]{0,80}c\.text/.test(saveDirSeg));
  const srcSrc = read('src/js/sources.js');
  ok('#dExport 导出走完整下载路径', /#dExport[\s\S]{0,900}download\(info2, btn, chapters, \{ toDir: true \}\)/.test(srcSrc));

  /* ==================================================================
     C. #3 / #4 阅读器顶栏底栏 .hide 不塌缩布局
     ================================================================== */
  group('C. #3 / #4 阅读器 .hide 保持布局占位');

  const css = read('src/css/app.css');
  ok('.rd-bar.hide 保留 display:flex（不被全局 .hide 压成 none）',
    /\.rd-bar\.hide\s*\{[^}]*display:\s*flex\s*!important/.test(css));
  ok('.rd-foot.hide 保留 display:flex',
    /\.rd-foot\.hide\s*\{[^}]*display:\s*flex\s*!important/.test(css));
  ok('macOS 交通灯让位仍保留', /\[data-platform="darwin"\] \.rd-bar\s*\{[^}]*padding-left:\s*84px/.test(css));

  /* ==================================================================
     D. #5 资料库位置自定义
     ================================================================== */
  group('D. #5 资料库位置自定义');

  ok('主进程读取自定义位置配置', /DATA_LOC_FILE[\s\S]{0,200}data-location\.json/.test(mainSrc));
  ok('自定义目录无效时回落默认', /readCustomDataRoot\(\)[\s\S]{0,300}existsSync\(dir\)[\s\S]{0,80}isDirectory\(\)/.test(mainSrc));
  ok('data:getLocation / setLocation / resetLocation / relaunch 四个 IPC 齐备',
    ['data:getLocation', 'data:setLocation', 'data:resetLocation', 'data:relaunch']
      .every((k) => mainSrc.includes("'" + k + "'")));
  ok('setLocation 拒绝目标不存在 / 相同 / 子目录',
    /目标目录不存在/.test(mainSrc) && /目标与当前位置相同/.test(mainSrc) && /不能迁移到当前资料库的子目录内/.test(mainSrc));
  ok('setLocation 只拷贝不删除（源目录保留）', /fs\.cpSync\(srcLib, destLib/.test(mainSrc) && !/rmSync\(srcLib/.test(mainSrc));
  ok('目标已有 index.json 时采用而不覆盖（adopted）',
    /existsSync\(path\.join\(destLib, 'index\.json'\)\)[\s\S]{0,80}adopted = true/.test(mainSrc));
  const preloadSrc = read('preload.js');
  ok('preload 桥接 dataLocation / setDataLocation / resetDataLocation / relaunchApp',
    ['dataLocation', 'setDataLocation', 'resetDataLocation', 'relaunchApp'].every((k) => preloadSrc.includes(k)));
  const htmlSrc = read('src/index.html');
  ok('设置页有「更改位置」「恢复默认」按钮', /id="btnChangeRoot"/.test(htmlSrc) && /id="btnResetRoot"/.test(htmlSrc));
  const setSrc = read('src/js/settings.js');
  ok('settings.js 绑定更改位置与恢复默认', /btnChangeRoot/.test(setSrc) && /btnResetRoot/.test(setSrc));

  /* ==================================================================
     F. #7 导入入口统一为「导入文件」+ 按扩展名路由
     ================================================================== */
  group('F. #7 导入文件合并与按格式路由');

  const libSrc = read('src/js/library.js');
  ok('导入菜单只剩「导入文件」+「导入书源」', (() => {
    /* 取 LIB.importDialog 的定义处（赋值语句），避免命中前面的调用点 */
    const i = libSrc.indexOf('LIB.importDialog = function');
    if (i < 0) return false;
    const end = libSrc.indexOf('\n  };', i);
    const seg = libSrc.slice(i, end > i ? end : i + 900);
    return /menu\.importFile/.test(seg) && /menu\.importSource/.test(seg)
      && !/menu\.importBook|menu\.importText|menu\.importAudio|menu\.importComic/.test(seg);
  })());
  ok('library.js 全局不再引用旧导入菜单键',
    !/menu\.importBook|menu\.importText|menu\.importAudio|menu\.importComic/.test(libSrc));
  ok('按扩展名路由函数 routeKind 覆盖 book / comic / audiobook',
    /function routeKind\(ext\)[\s\S]{0,300}BOOK_EXT[\s\S]{0,120}COMIC_EXT[\s\S]{0,120}ABOOK_EXT/.test(libSrc));
  ok('importPaths 使用 routeKind 自动路由', /const kind = routeKind\(ext\)/.test(libSrc));
  ok('主进程应用菜单改为 import-file', /menu\.importFile[\s\S]{0,160}import-file/.test(mainSrc));
  ok('渲染层处理 import-file 动作', /case 'import-file': LIB\.importFiles\('auto'\)/.test(read('src/js/app.js')));

  /* ==================================================================
     G. #8 取消「导入语音」入口与阅读器音频播放界面
     ================================================================== */
  group('G. #8 取消导入语音模块及播放界面');

  ok('导入菜单不再有导入语音', !/menu\.importAudio/.test(libSrc));
  ok('阅读器不再有 audio 播放分支', !/type === 'audio'/.test(rdSrc));
  ok('旧 audio 条目迁移为 audiobook（含 tracks）', /function migrateAudioItems\(\)/.test(read('src/js/state.js')));
  ok('筛选项不再有 audio', !/\['audio', 'filter\.audio'\]/.test(read('src/js/app.js')));
  ok('隐私空间类型筛选去掉 audio', !/\['audio', 'type\.audio'\]/.test(read('src/js/privacy.js')));
  ok('主进程应用菜单去掉 import-audio', !/import-audio/.test(mainSrc));

  /* ==================================================================
     H. #9 同名书籍加入书架弹窗确认替换
     ================================================================== */
  group('H. #9 同名书籍替换确认');

  ok('state 暴露 findSameTitle', /function findSameTitle\(/.test(read('src/js/state.js')) && /findSameTitle,/.test(read('src/js/state.js')));
  ok('LIB 暴露 purgeBook（静默删除旧条目）', /LIB\.purgeBook\s*=\s*async function/.test(libSrc));
  ok('sources.download 加入同名确认', /src\.sameNameReplace/.test(srcSrc) && /LIB\.purgeBook\(same\.id\)/.test(srcSrc));
  ok('importPaths 导入同名也确认', /src\.sameNameReplace/.test(libSrc) && /purgeFiles\(\[item\.id\]\)/.test(libSrc));
  ok('isInShelf 收紧为同名同源（不同源仍可点替换）', /v1\.19\.0（#9）：判定收紧/.test(srcSrc));

  /* ==================================================================
     I. i18n ×5 对齐 + 版本号 1.19.0
     ================================================================== */
  group('I. i18n 五语言对齐');

  const i18n = read('src/js/i18n.js');
  const newKeys = [
    'menu.importFile',
    'src.sameNameReplace', 'src.sameNameOk', 'src.sameNameCancel',
    'set.dataRoot.change', 'set.dataRoot.reset', 'set.dataRoot.confirm', 'set.dataRoot.moving',
    'set.dataRoot.moved', 'set.dataRoot.adopted', 'set.dataRoot.restartHint', 'set.dataRoot.resetConfirm',
  ];
  const miss = [];
  for (const k of newKeys) {
    const n = (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;
    if (n < 5) miss.push(k + '×' + n);
  }
  ok(`${newKeys.length} 个新词条 × 5 语言齐全`, miss.length === 0, miss.join(' '));

  group('J. 版本号 1.19.0');
  const htmlNow = read('src/index.html');
  ok('package.json 为 1.19.0', /"version":\s*"1\.19\.0"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.19.0', /id="appVersion"[^>]*>v1\.19\.0</.test(htmlNow));
  ok('index.html 关于页版本为 v1.19.0', /id="aboutVer">v1\.19\.0</.test(htmlNow));
  ok('app.js 兜底版本为 1.19.0', (read('src/js/app.js').match(/'1\.19\.0'/g) || []).length >= 2);
  ok('冒烟版本断言已更新为 v1.19.0', /mk1173\.version === 'v1\.19\.0'/.test(read('.devtools/smoke.js')));

  /* ================================================================== */
  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('验证脚本异常：', e && e.stack || e);
  process.exit(1);
});
