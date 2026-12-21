#!/usr/bin/env node
/*
 * v1.19.5 端到端验证
 *
 * 覆盖三项改动 + 版本号：
 *   A. #1 默认分组（书架 / 有声书 / 漫画 / 隐私空间各一条，模块首页即默认分组，
 *        不可删除 / 不可改名，新条目自动落在默认分组，移出后不再显示在默认分组）
 *        + 分组条搬到各模块内容区顶部
 *   B. #2 无内嵌封面回落「软件内嵌默认封面」（按文件类型生成的图标）
 *   C. #3 「一键制作书源」→「书源制作」：保留原一键探测 + 新增书源制作台
 *        （7 组 74 字段 / 9 工具栏 / 4 标签页，对齐 Legado 书源管理页）
 *   D. 版本号 1.19.5
 *
 * 用法：node scripts/verify-1.19.5.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let pass = 0;
let fail = 0;
const lines = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; lines.push('  PASS  ' + name); }
  else { fail += 1; lines.push('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function group(title) { lines.push('\n' + title); }

(async () => {
  const html = read('src/index.html');
  const css = read('src/css/app.css');
  const stateJs = read('src/js/state.js');
  const appJs = read('src/js/app.js');
  const libJs = read('src/js/library.js');
  const privJs = read('src/js/privacy.js');
  const utilJs = read('src/js/util.js');
  const toolsJs = read('src/js/tools.js');
  const bksJs = exists('src/js/bksmaker.js') ? read('src/js/bksmaker.js') : '';
  const i18n = read('src/js/i18n.js');
  const preloadJs = read('preload.js');
  const mainJs = read('main.js');
  const pkg = JSON.parse(read('package.json'));

  const countKey = (k) => (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;

  /* ==================================================================
     A. #1 默认分组
     ================================================================== */
  group('A. #1 默认分组（四个模块各一条，模块首页即默认分组）');

  ok('state.js 定义默认分组名「默认分组」', /DEFAULT_SHELF_NAME\s*=\s*'默认分组'/.test(stateJs));
  ok('state.js 四个模块为分组模块', /GROUP_MODULES\s*=\s*\['library',\s*'audiobooks',\s*'comics',\s*'privacy'\]/.test(stateJs));
  ok('state.js 提供 defaultShelfOf / defaultShelfIdOf', /function defaultShelfOf\(/.test(stateJs) && /function defaultShelfIdOf\(/.test(stateJs));
  ok('state.js 提供 isDefaultShelf / bookInShelf', /function isDefaultShelf\(/.test(stateJs) && /function bookInShelf\(/.test(stateJs));
  ok('state.js 提供 ensureDefaultShelves 自愈补齐', /function ensureDefaultShelves\(/.test(stateJs));
  ok('load() 末尾调用 ensureDefaultShelves()', /ensureDefaultShelves\(\);\s*\n\s*state\.ready\s*=\s*true/.test(stateJs));
  ok('默认分组 id 形如 sh-default-<模块>', /'sh-default-'\s*\+\s*mod/.test(stateJs));
  ok('ensureDefaultShelves 每条 isDefault: true 且排在最前', /isDefault:\s*true/.test(stateJs) && /arr\.unshift\(def\)/.test(stateJs));
  ok('默认分组名称被外部改写时自愈回「默认分组」', /def\.name\s*!==\s*DEFAULT_SHELF_NAME\)\s*\{\s*\n\s*def\.name\s*=\s*DEFAULT_SHELF_NAME/.test(stateJs));
  ok('同模块只允许一条默认分组（多余标记被清掉）', /if \(s !== def && s && s\.isDefault\) \{ s\.isDefault = false;/.test(stateJs));

  ok('renameShelf 拒绝改名默认分组', /function renameShelf[\s\S]{0,400}if \(s\.isDefault\) return;/.test(stateJs));
  ok('removeShelf 拒绝删除默认分组', /function removeShelf[\s\S]{0,700}if \(s && s\.isDefault\) return false;/.test(stateJs));
  ok('删除自定义分组时组内条目回默认分组（shelfId = null）', /b\.shelfId === id\) b\.shelfId = null;\s*\/\/ 被删分组的条目回到默认分组/.test(stateJs));
  ok('moveBooks 移入默认分组写回 shelfId = null', /const toDefault = !!s\.isDefault;/.test(stateJs) && /b\.shelfId = toDefault \? null : shelfId;/.test(stateJs));
  ok('shelvesOf 把默认分组排在第一', /function shelvesOf[\s\S]{0,1200}isDefault/.test(stateJs));

  ok('bookInShelf：默认分组 = 未归属自定义分组的条目', /if \(target && target\.isDefault\) return !effShelf \|\| effShelf === shelfId;/.test(stateJs));
  ok('bookInShelf：跨模块悬挂 shelfId 视为未归属（隐私空间不丢条目）', /const effShelf = ownMod === moduleOfBook\(b\) \? b\.shelfId : null;/.test(stateJs));
  ok('filtered()：未选分组时四个模块按默认分组过滤', /else if \(GROUP_MODULES\.includes\(state\.view\)\) \{\s*\n\s*const defId = defaultShelfIdOf\(state\.view\);\s*\n\s*if \(defId\) list = list\.filter\(\(b\) => bookInShelf\(b, defId\)\);/.test(stateJs));
  ok('state.js 导出 moduleBooks / bookInShelf 等', /ensureDefaultShelves,\s*moduleBooks,/.test(stateJs) && /DEFAULT_SHELF_NAME,\s*defaultShelfOf,\s*defaultShelfIdOf,\s*isDefaultShelf,\s*bookInShelf,/.test(stateJs));
  ok('shelfBookCount 走 bookInShelf', /function shelfBookCount[\s\S]{0,220}bookInShelf\(b, shelfId\)/.test(stateJs));

  ok('侧栏旧分组列表 #shelfList 已移除', !/id="shelfList"/.test(html));
  ok('#view-library 内容区顶部有 #grpBar', /id="view-library"[\s\S]*?id="grpBar"/.test(html));
  ok('#view-comics 内容区顶部有 #cmGrpBar', /id="view-comics"[\s\S]*?id="cmGrpBar"/.test(html));
  ok('app.js grpBarFor 按视图选择分组条宿主', /function grpBarFor\(view\)/.test(appJs) && /cmGrpBar/.test(appJs));
  ok('app.js 重写 renderShelves 渲染 .grp-chip 到内容区', /function renderShelves\(\)/.test(appJs) && /grp-chip/.test(appJs));
  ok('app.js shelfChipHTML 默认分组无「更多」菜单', /function shelfChipHTML/.test(appJs) && /is-default/.test(appJs) && /isDefault/.test(appJs));
  ok('app.js createShelfInView 校验重名（含默认分组名）', /function createShelfInView\(/.test(appJs));
  ok('app.js 绑定新建分组按钮 #btnNewShelf / #cmNewShelf', /#btnNewShelf/.test(appJs) && /#cmNewShelf/.test(appJs));
  ok('app.js goto 切换视图时清掉不属于该模块的分组选中', /shelfBelongsTo/.test(appJs) && /renderShelves\(\);/.test(appJs));

  ok('CSS 有 .grp-bar / .grp-chip / .grp-chip.is-default / .grp-add', /\.grp-bar\s*\{/.test(css) && /\.grp-chip\s*\{/.test(css) && /\.grp-chip\.is-default/.test(css) && /\.grp-add/.test(css));

  ok('library.js 标题显示默认分组名', /sh\.isDefault \? t\('shelf\.default'\) : sh\.name/.test(libJs));
  ok('library.js 移动菜单用 shelvesOf(view) 含默认分组', /shelvesOf\(/.test(libJs) && /s\.isDefault \? null : s\.id/.test(libJs));
  ok('library.js 详情分组兜底显示「默认分组」', /\(sh && !sh\.isDefault\) \? sh\.name : t\('shelf\.default'\)/.test(libJs));

  ok('privacy.js 分组条渲染默认分组 chip（.is-default 无更多菜单）', /is-default/.test(privJs) && /isDefault/.test(privJs));
  ok('privacy.js 过滤按 bookInShelf + 默认分组兜底', /defaultShelfIdOf\('privacy'\)/.test(privJs) && /bookInShelf/.test(privJs));
  ok('CSS 隐私空间分组条 .pv-gchip.is-default', /\.pv-gchip[^\n]*is-default|\.pv-gchip\.is-default/.test(css));

  ok('i18n 新增 shelf.default 五语言齐全', countKey('shelf.default') >= 5, String(countKey('shelf.default')));
  ok('i18n 新增 shelf.defaultHint 五语言齐全', countKey('shelf.defaultHint') >= 5, String(countKey('shelf.defaultHint')));

  /* ==================================================================
     B. #2 内嵌默认封面
     ================================================================== */
  group('B. #2 无内嵌封面回落「软件内嵌默认封面」');

  const icons = ['book', 'text', 'comic', 'audiobook', 'audio', 'net'];
  ok('util.js 定义 COVER_ICONS 六类图标', /COVER_ICONS\s*=\s*\{/.test(utilJs) && icons.slice(0, 4).every((k) => new RegExp(k + ':\\s*\'?\\.\\./assets/covers/cover-').test(utilJs)));
  ok('util.js 提供 coverIconOf(item)', /function coverIconOf\(item\)/.test(utilJs));
  ok('coverIconOf 网络书/书源条目用 net 图标', /item\.sourceName[\s\S]{0,120}COVER_ICONS\.net/.test(utilJs));
  ok('genCoverHTML 输出内嵌图标 <img class="gc-ico">', /<img class="gc-ico" src="\$\{ico\}"/.test(utilJs));
  ok('util.js 导出 coverIconOf / COVER_ICONS', /coverIconOf,\s*COVER_ICONS/.test(utilJs));
  ok('六个默认封面素材文件均存在', icons.every((k) => exists(`assets/covers/cover-${k}.png`)));
  ok('生成脚本 scripts/make-cover-icons.py 存在', exists('scripts/make-cover-icons.py'));
  ok('CSS 为 .gen-cover img.gc-ico 定义图标样式', /\.gen-cover img\.gc-ico\s*\{/.test(css));
  ok('CSS 列表/表格缩略图图标放大', /gc-ico/.test(css));
  ok('package.json 打包 files 含 assets/**/*（图标随包）', /"assets\/\*\*\/\*"/.test(read('package.json')));

  /* ==================================================================
     C. #3 书源制作
     ================================================================== */
  group('C. #3 「一键制作书源」→「书源制作」+ 制作台');

  ok('中文标题为「书源制作」（旧「一键制作书源」不再出现）', /'书源制作'/.test(i18n) && !/一键制作书源/.test(i18n));
  ok('i18n src.maker.title 五语言齐全', countKey('src.maker.title') >= 5, String(countKey('src.maker.title')));
  ok('index.html 新子标签 #bsSubTabs（自动 / 制作台）', /id="bsSubTabs"/.test(html) && /data-bs-tab="auto"/.test(html) && /data-bs-tab="studio"/.test(html));
  ok('index.html 保留原一键制作面板 #bsPaneAuto 与控件', /id="bsPaneAuto"/.test(html) && /id="mkUrl"/.test(html));
  ok('index.html 新增制作台 #bsPaneStudio（表单 / 工具栏 / 4 标签）', /id="bsPaneStudio"/.test(html) && /id="bsForm"/.test(html) && /id="bsTools"/.test(html) && /id="bsRTabs"/.test(html));
  ok('index.html 4 个标签面板齐备（编辑源 / 调试源 / 源列表 / 帮助信息）', ['bsPaneEdit', 'bsPaneDebug', 'bsPaneList', 'bsPaneHelp'].every((id) => new RegExp(`id="${id}"`).test(html)));
  ok('index.html 引入 js/bksmaker.js', /<script src="js\/bksmaker\.js"><\/script>/.test(html));

  ok('bksmaker.js 存在且导出 window.BKS', /window\.BKS\s*=/.test(bksJs));
  ok('bksmaker.js 暴露 actPush 供真实推送校验', /BKS\.actPush = actPush/.test(bksJs));
  ok('bksmaker.js 七组字段 SECTIONS（base/search/find/detail/directory/content/other）', /const SECTIONS\s*=/.test(bksJs) &&
    ['base', 'search', 'find', 'detail', 'directory', 'content', 'other'].every((s) => new RegExp("key:\\s*'" + s + "'|id:\\s*'" + s + "'|'" + s + "'").test(bksJs)));
  ok('bksmaker.js 支持子标签切换自动/制作台', /setSub/.test(bksJs));
  ok('bksmaker.js 9 个工具（推送/拉取/生成/编辑/清空/撤销/重做/调试/保存）', ['push', 'pull', 'gen', 'edit', 'clear', 'undo', 'redo', 'debug', 'save'].every((t) => new RegExp("'" + t + "'").test(bksJs)));
  ok('bksmaker.js 提供 actSave / actPush / actPull / actGen / actEdit / actClear', ['actSave', 'actPush', 'actPull', 'actGen', 'actEdit', 'actClear'].every((f) => new RegExp('function ' + f + '|' + f + ' =').test(bksJs)));
  ok('bksmaker.js 有撤销 / 重做栈', /undo/.test(bksJs) && /redo/.test(bksJs));
  ok('bksmaker.js 有调试源 runDebug（分步日志）', /function runDebug/.test(bksJs));
  ok('bksmaker.js 有源列表 renderList + 失败标红', /function renderList/.test(bksJs) && /failed/.test(bksJs));
  ok('bksmaker.js 有帮助信息 renderHelp', /function renderHelp/.test(bksJs));
  ok('bksmaker.js 支持内部结构 ↔ Legado 结构互转', /internalToLegado/.test(bksJs));
  ok('bksmaker.js 通过 folio.makerImport 入库（同 URL 更新不新增）', /folio\.makerImport\(\{ source:/.test(bksJs) && /importOne/.test(bksJs));
  ok('tools.js 渲染制作面板后调用 BKS.open()', /BKS\.open\(\)/.test(toolsJs));
  ok('preload 暴露 readSourceText / normalizeSource', /readSourceText/.test(preloadJs) && /normalizeSource/.test(preloadJs));
  ok('main.js 注册 source:readText / source:normalize', /source:readText/.test(mainJs) && /source:normalize/.test(mainJs));
  ok('main.js source:readText 含 GB18030 兜底', /gb18030|GB18030/i.test(mainJs));
  ok('CSS 书源制作台三栏布局 .bs-studio / .bs-left / .bs-center / .bs-right', /\.bs-studio/.test(css) && /\.bs-left/.test(css) && /\.bs-center/.test(css) && /\.bs-right/.test(css));
  ok('i18n 书源制作台文案（子标签 / 工具栏 / 标签页）五语言齐全', ['bs.tab.auto', 'bs.tab.studio', 'bs.t.push', 'bs.t.save', 'bs.rtab.edit', 'bs.rtab.debug', 'bs.rtab.list', 'bs.rtab.help'].every((k) => countKey(k) >= 5));
  ok('i18n bs.debug.* 调试日志文案齐全', countKey('bs.debug.start') >= 5 || countKey('bs.debug.title') >= 5);
  ok('i18n bs.help.* 帮助条目齐全', countKey('bs.help.i1') >= 5 && countKey('bs.help.i9') >= 5);

  /* ==================================================================
     D. 版本号 1.19.5
     ================================================================== */
  group('D. 版本号 1.19.5');

  ok('package.json version 为 1.19.5', pkg.version === '1.19.5', String(pkg.version));
  ok('index.html 侧栏版本为 v1.19.5', /id="appVersion"[^>]*>v1\.19\.5</.test(html));
  ok('index.html 关于页版本为 v1.19.5', /id="aboutVer">v1\.19\.5</.test(html));
  ok('app.js 兜底版本为 1.19.5', (appJs.match(/\|\|\s*'1\.19\.5'/g) || []).length >= 1);
  ok('app.js 不再残留 1.19.4 兜底', !/'1\.19\.4'/.test(appJs));
  ok('冒烟版本断言已更新为 v1.19.5', /=== 'v1\.19\.5'/.test(read('.devtools/smoke.js')));

  /* ================================================================== */
  lines.push('\n========================================================');
  lines.push(`  通过 ${pass} / ${pass + fail}    失败 ${fail}`);
  lines.push('========================================================');
  console.log(lines.join('\n'));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('verify-1.19.5 异常：', e);
  process.exit(1);
});
