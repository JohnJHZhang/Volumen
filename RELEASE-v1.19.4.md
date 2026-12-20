# 竹卷 · Volumen v1.19.4

> 阅读，是一种秩序。

**发布日期**：2026-12-21
**版本类型**：修订号递增（异常修复 + 功能新增）

本版集中做四件事：**章节顺序识别补全范围型编号**（`（243-252）`、`第243-252章`、`（1-9999）`）、**全局目录支持拖动改宽**、**隐私空间条目支持右侧查看详情并离开 5 分钟自动锁定**、**无内嵌封面的书籍 / 漫画 / 有声书回落默认封面**。

---

## 一、优化：书籍目录章节顺序（范围型编号）

**需求**：在 v1.19.3 基础上继续修正目录顺序，覆盖 `【*****】（243-252）（小说）`、`【*****】（1-9999）（小说）` 这类**范围型**章节写法。

**核心设计**：范围型编号不再套用「卷-章」复合键（`vol * 100000 + num`），而是解析为 `{ num: 起点, start, end, range: true }`，排序主键取**起始号**，第二排序键取**结束号**。补零写法（`01-999` / `01-003`）仍保持「卷-章」语义不变，避免破坏既有 `【****】(01-001)` 类目录。

| 位置 | 改动 |
| --- | --- |
| `lib/chapter-order.js` | ① 新增 `RE_CHAPTER_RANGE`：`第243-252章` / `第三一-四十话`（支持 `- – — ~ ～ － −` 七种连字符、中文数字）解析为范围，`num` 取起点 `a`，同条若前面带「第N卷/集」则一并记 `vol`；② 括号范围 `(243-252)` / `（一-十）` 新增解析：`isZeroPadded` 为真（`01-999`）仍走 `{ num: b, kind:'paren', vol: a }`，未补零且 `b > a` 判为 `{ num:a, start:a, end:b, range:true }`，`b === a`（`01-001`）归补零分支；③ `sortChapters` 新增 `isRange()`：范围条目不参与 `vol*100000+num` 复合键，`p.vol` 置 0、直接以 `num` 排序；`hasVol` 统计时排除范围条目，避免范围目录被误当作多卷目录；④ `tryGlobalOrder` 放宽：新增第二排序键 `sec`（`end`），`pairKey = keys[i] + '\|' + sec[i]` 用于判重，`rangeMajor`（范围项 ≥ 60%）时跳过 distinct 与跨度门槛，排序时主键相同再比 `sec` 再比原序 |
| `lib/text.js` | `CHAPTER_RE` 补范围写法 `第[零一二三四五六七八九十百千万两0-9]+\s*[-–—~～－−]\s*[零一二三四五六七八九十百千万两0-9]+[章节回卷篇集部幕话]`，本地 TXT 切章可识别 `第243-252章`；`LOOSE_CHAPTER_RE` 支持全角连字符 `－−` 与括号 / 方括号内范围 `（243-252）`、`（一-十）` |

实测三类目录均正确重排：

- 预览块 + 范围目录 `【…】（243-252）（小说）`：范围块整体前移，内部按起始号升序
- 乱序范围目录 `（243-252）（1-9999）（11-20）（21-30）（1-10）` → `1-10 · 11-20 · 21-30 · 243-252 · 1-9999`
- 完整小说站形态（头部倒序范围预览 + 正文正序范围 + 末尾重复范围）→ `1-10 … 41-50 213-222 223-232 233-242 243-252`

---

## 二、新增：全局目录支持拖动调整宽度

**需求**：阅读器的全局目录面板宽度可自由拖动，不再固定 266px。

| 位置 | 改动 |
| --- | --- |
| `src/index.html` | `#rdToc` 内新增拖拽手柄 `<div class="rd-toc-grip" id="rdTocGrip" role="separator" aria-orientation="vertical">` |
| `src/css/app.css` | `.rd-toc.on { width: var(--rd-toc-w, 266px) }`、`.rd-toc-inner` 宽度改用变量、`.rd-toc.dragging { transition: none }`；`.rd-toc-grip` 6px 宽 `col-resize` 光标，hover / on 时 `::after` 高亮 `var(--accent)`；`.rd-toc.on .rd-toc-grip { display: block }` |
| `src/js/reader.js` | 新增 `TOC_W_MIN=180` / `TOC_W_MAX=520` / `TOC_W_DEF=266`、`tocWidth()` / `setTocWidth(w, save)` / `applyTocWidth()`，导出 `RD.tocWidth` / `RD.setTocWidth`；`RD.init` 绑定 `#rdTocGrip` 的 mousedown 拖动（`toc.classList.add('dragging')`、`body.classList.add('col-resizing')`、松手 `setTocWidth(last, true)` 持久化）、双击复位默认宽度；`RD.open` 在 `applyStyle()` 后调用 `applyTocWidth()` |
| `src/js/state.js` | `DEFAULT_SETTINGS` 新增 `rdTocWidth: 266` |
| `src/js/i18n.js` | 5 种语言新增 `reader.tocDrag`（简中「拖动调整目录宽度，双击恢复默认」） |

宽度范围钳制在 180–520px，写入 `settings.rdTocWidth` 跟随配置持久化。

---

## 三、新增：隐私空间右侧查看详情 + 离开 5 分钟自动锁定

**需求**：隐私空间中的条目也要能在右侧详情面板查看；离开隐私空间模块界面 5 分钟后自动锁定。

| 位置 | 改动 |
| --- | --- |
| `src/js/app.js` | `App.goto`：`showDetail = libraryish \|\| view === 'privacy'`，进入隐私空间也显示右侧详情面板；`#btnDetail` 切换按钮在隐私空间可见（`noChrome && view !== 'privacy'` 才隐藏）；`goto` 末尾统一调用 `PRIV.onViewChange(view)` |
| `src/js/library.js` | `listBody()` 新增 `if (S.state.view === 'privacy') return $('#privBody')`，让详情面板的分页 / 列表逻辑正确作用到隐私空间列表；`renderDetail` 开头新增守卫：条目 `b.private` 且当前视图不是隐私空间时清空 `detailId` 并渲染空态，避免在普通书架里泄漏隐私条目详情 |
| `src/js/privacy.js` | ① 新增 `selectItem(id)` → `LIB.select(id, false)`，单击即选中并在右侧显示详情（多选模式仍只切选中态），新增双击打开条目，点击空白处 `LIB.clearSelection()`；② 新增自动锁定：`AUTO_LOCK_MS = 5 * 60 * 1000`、`onViewChange(view)`（离开隐私空间起表、回到隐私空间撤表、到点 `S.lockPrivacy()` + 清隐私 `detailId` + 重渲染 + toast `privacy.locked`）、`clearAutoLock()`；手动锁定按钮先清表；`render()` 开头在锁屏 / 未设密时清掉指向隐私条目的 `detailId`；导出 `onViewChange` / `clearAutoLock` / `AUTO_LOCK_MS` |
| `src/css/app.css` | `.pv-card.sel .pv-cover` / `.pv-card.sel .pv-nm` 隐私空间选中态样式 |

---

## 四、优化：无内嵌封面回落默认封面

**需求**：书籍、漫画、有声书等封面图标，若条目无内嵌封面（或封面加载失败），统一使用默认封面。

| 位置 | 改动 |
| --- | --- |
| `src/js/library.js` | `coverInner(item)` 的 `<img>` 增加 `data-fb` 标记与 `onerror="…;if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)"`；新增 `LIB.fallbackCover(img)`：用 `U.genCoverHTML(item)` 替换加载失败的 `<img>`，并 `host.classList.remove('noimg')`。书库四视图与详情面板均由 `coverInner` 通道统一覆盖 |
| `src/js/privacy.js` | `coverOf(b)` 重写：`b.coverUrl` 优先、次 `b.cover` 拼 `folio-file:///`、无封面直接 `U.genCoverHTML(b, 'sm')`；`<img>` 同样带 `data-fb` + `LIB.fallbackCover(this)` 兜底 |
| `src/js/sources.js` | 书源搜索结果 `ri-cover` 与下载预览 `dl-cv` 的 `<img>` 改用 `LIB.fallbackCover` 兜底 |
| `src/js/importer.js` | 平台导入书架 `ps-cv` 的 `<img>` 改用 `LIB.fallbackCover` 并补 `alt` |
| `src/css/app.css` | `.ps-cv` / `.dl-cv` 追加 `position: relative`，保证 `.gen-cover` 默认封面定位正确 |

---

## 五、验证与打包

- `scripts/verify-1.19.4.js`：**61 项**全 PASS（A 范围解析/排序/TXT 切章、B 目录拖宽、C 隐私详情+自动锁、D 封面兜底、E 版本号 1.19.4）。
- 运行时 UI 验证（`.devtools/verify-1.19.4-ui.js`，经 `FOLIO_UI_VERIFY=1` 入口）：**24 项**全 PASS——目录拖宽钳制与持久化、隐私空间单击出详情、锁定清详情、切书架不暴露隐私详情、封面失败替换 `.gen-cover`、隐私空间网格默认封面。
- Electron 冒烟：`TOTAL 219 · PASS 219 · FAIL 0`。
- 旧验证脚本回归：`verify-1.19.3.js` 76/81，5 项失败均为版本号断言按预期变更。
- 重新打包 macOS（x64 / arm64 dmg）与 Windows（x64 portable exe），安装包不含测试数据；旧版 `1.19.3` 安装包已删除。
- 发布资产（ASCII 名）：`Volumen-1.19.4-mac-x64.dmg`、`Volumen-1.19.4-mac-arm64.dmg`、`Volumen-1.19.4-win-x64.exe`；本地构建产物仍为中文名 `竹卷-1.19.4.dmg` / `竹卷-1.19.4-arm64.dmg` / `竹卷 1.19.4.exe`。
- 安装包 `app.asar` 顶层仅含 `assets` / `lib` / `src` / `main.js` / `preload.js` / `package.json`（`version: 1.19.4`），无 `.devtools`、`scripts`、`RELEASE-*.md` 与测试夹具。
