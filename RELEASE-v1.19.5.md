# 竹卷 · Volumen v1.19.5

> 阅读，是一种秩序。

**发布日期**：2026-12-21
**版本类型**：修订号递增（功能新增 + 异常修复）

本版集中做三件事：**书架 / 漫画 / 有声书 / 隐私空间四个模块新增「默认分组」**（模块首页即默认分组，不可删除，新条目自动落入，移走后不再显示），并把**分组条整体搬到各模块内容区顶部**；**无内嵌封面的书籍 / 漫画 / 音频改用软件内嵌默认封面**（按文件类型生成的图标）；**「一键制作书源」升级为「书源制作」**，保留原一键探测的同时新增完整的书源制作台（对齐 Legado 书源管理页）。

---

## 一、新增：默认分组 + 分组条搬至内容区顶部

**需求**：书架、漫画、有声书、隐私空间中新增「默认分组」——该分组作为模块首页无法删除，添加的书默认存在默认分组，书籍移动到其他分组后不再显示在默认分组；同时分组模块整体调整到内容区顶部（原侧栏分组区块移除）。

**核心语义**：每个分组模块（`library` / `audiobooks` / `comics` / `privacy`）各有一条 `isDefault: true` 分组，`id = sh-default-<模块>`，永远排在第一位；`shelfId` 为空 ≡ 归属默认分组；统一由 `bookInShelf(b, shelfId)` 做归属判定与计数，避免「默认分组 / 自定义分组」两套口径。

| 位置 | 改动 |
| --- | --- |
| `src/js/state.js` | ① 新增 `DEFAULT_SHELF_NAME = '默认分组'`、`defaultShelfOf(view)`、`defaultShelfIdOf(view)`、`isDefaultShelf(id)`、`bookInShelf(b, shelfId)`、`ensureDefaultShelves(force)`、`moduleBooks(view)`，并在 `load()` 迁移链末尾调用 `ensureDefaultShelves()`（老数据自动补齐四模块默认分组，被外部改过名也会自愈回「默认分组」）；② `bookInShelf` 的默认分组语义为「`shelfId` 为空或显式指向默认分组」，且**跨模块悬挂 `shelfId`（如书架分组里的书被移入隐私空间）视为未归属**，不会导致条目在隐私空间任何分组都看不见；③ `shelvesOf` 保证默认分组排第一、同模块只保留一条 `isDefault`；④ `renameShelf` 遇 `isDefault` 直接返回、`removeShelf` 遇 `isDefault` 返回 `false`（不可删 / 不可改名）；删除自定义分组时组内条目回默认分组；⑤ `moveBooks` 移入默认分组写回 `shelfId = null`；⑥ `filtered()`：`shelfId` 为空且处于带分组模块时按默认分组过滤（模块首页即默认分组），条目被移到其它分组后自然不再出现在默认分组；⑦ `shelfBookCount` 改走 `bookInShelf`；导出上述新 API |
| `src/index.html` | 删除侧栏 `.nav-header` / `#shelfList` 分组区块；在 `#view-library`（书架 / 有声书共用）与 `#view-comics` 内容区顶部新增 `#grpBar`（`#grpList` + `#btnNewShelf`）与 `#cmGrpBar`（`#cmGrpList` + `#cmNewShelf`），位置在列标题 / 表格之上 |
| `src/js/app.js` | 新增 `grpBarFor(view)`（comics → `#cmGrpBar`，library / audiobooks → `#grpBar`）、`groupCount(shelfId)`（按 `moduleBooks` + `bookInShelf`）、`isShelfActive(shelfId, view)`、`shelfChipHTML(s, count)`（`.grp-chip`，默认分组 `.is-default` 且**不提供「更多」菜单**）、`createShelfInView()`（同模块重名校验，含默认分组名）；`renderShelves()` 重写为渲染内容区 `.grp-list`；绑定 `#btnNewShelf` / `#cmNewShelf`；`App.goto` 末尾清掉不属于当前模块的 `state.shelfId` 并重渲染分组条 |
| `src/js/library.js` | 模块标题优先显示当前分组名（默认分组显示 `t('shelf.default')`）；移动菜单改用 `S.shelvesOf(view)`（默认分组排第一，移入默认分组传 `null`）；详情面板分组名兜底：`(sh && !sh.isDefault) ? sh.name : t('shelf.default')` |
| `src/js/privacy.js` | `groupsBarHTML` 渲染默认分组 chip（`.is-default`，无 `data-gsm` 菜单）+ 自定义组带 `.grp-more` 菜单；`bindGroupsBar` 处理默认组点击（`shelfId = null`）；`render()` 按 `defaultShelfIdOf('privacy')` + `bookInShelf` 过滤 |
| `src/css/app.css` | 新增 `.grp-bar` / `.grp-list` / `.grp-chip`（`.on` / `.is-default`）/ `.grp-cnt` / `.grp-more` / `.grp-add`，以及隐私空间 `.pv-gchip .grp-more` / `.pv-gchip.is-default` 样式（约 +90 行） |
| `src/js/i18n.js` | 5 种语言新增 `shelf.default`（简体「默认分组」/ 繁體「預設分組」/ English「Default group」/ 한국어 / 日本語）、`shelf.menu`、`shelf.defaultHint` |

---

## 二、优化：无内嵌封面回落「软件内嵌默认封面」

**需求**：书籍、漫画、音频等文件如无内嵌封面，则使用软件内嵌默认封面——生成对应文件的图标作为软件默认内嵌封面（替换原先的程序化渐变封面）。

| 位置 | 改动 |
| --- | --- |
| `assets/covers/cover-{book,text,comic,audiobook,audio,net}.png` | **新增 6 个内嵌默认封面图标素材**（256×256 透明线性图标，由 `scripts/make-cover-icons.py` 用 PIL 4× 超采样生成；`book` / `text` / `comic` / `audiobook` / `audio` / `net` 六类） |
| `src/js/util.js` | 新增 `COVER_ICONS`（六类图标路径 `../assets/covers/cover-*.png`）与 `coverIconOf(item)`（按 `typeKey` 选 `comic` / `audiobook` / `audio` / `text`，网络书与书源条目用 `net`，其余回落 `book`）；`genCoverHTML(item)` 在程序化渐变封面上叠加 `<img class="gc-ico" src="…" alt="" draggable="false">`；导出 `coverIconOf` / `COVER_ICONS` |
| `src/css/app.css` | `.gen-cover img.gc-ico` 图标居中放大显示；列表 / 表格 / 隐私空间小缩略图中的图标尺寸同步放大，保证小尺寸下可辨识 |
| `scripts/make-cover-icons.py` | 图标生成脚本（可复现产出 6 个 PNG） |

已沿用 v1.19.4 的回落通道：`LIB.coverInner` / `LIB.fallbackCover`、`PRIV.coverOf`、`sources.js` 搜索与下载预览、`importer.js` 平台书架 —— 这些位置的默认封面现在统一带类型图标。

---

## 三、新增：「书源制作」= 原一键探测 + 新增制作台

**需求**：「一键制作书源」更名为「书源制作」，保留原有「一键制作书源」功能，同时新增制作模块，功能全量参考 Legado 书源管理页（`/bookSource`）。

| 位置 | 改动 |
| --- | --- |
| `src/index.html` | `#srcPanelMaker` 重构为**子标签双层结构**：`#bsSubTabs`（`data-bs-tab="auto"` 一键探测 / `data-bs-tab="studio"` 书源制作）+ `#bsPaneAuto`（原有一键制作的全部控件**原封不动**：`#mkUrl` 等）+ `#bsPaneStudio`（制作台：`#bsForm` 左侧表单、`#bsTools` 中间 9 按钮工具栏、`#bsRTabs` 右侧 4 标签页 —— `#bsPaneEdit` 含 `#source-json`、`#bsPaneDebug` 含 `#debug-key` / `#debug-text`、`#bsPaneList` 含筛选 / 打开 / 导出 / 删除 / 清空 / `#bsSrcList` / `#bsFilePick`、`#bsPaneHelp` 含 `#bsHelp`）；引入 `js/bksmaker.js` |
| `src/js/bksmaker.js`（新，约 1020 行，`window.BKS`） | 全量复刻 Legado 书源管理页：**7 组 74 个字段**（base 14 / search 11 / find 10 / detail 11 / directory 10 / content 11 / other 7，必填 `bookSourceType` / `bookSourceUrl` / `bookSourceName`）、**9 个工具栏**（推送源 / 拉取源 / 生成源 / 编辑源 / 清空表单 / 撤销操作 / 重做操作 / 调试源 / 保存源）、**4 个标签页**（编辑源 JSON / 调试源 / 源列表 / 帮助信息）；状态含 `cur / list / saved / failed / sel / filter / rtab / sub / undo / redo`；`validSource` 校验、`cleanDeep` 清空、`internalToLegado` 转 Legado 原生结构、`actSave`（校验 → `folio.makerImport` 入库 → 同步列表）、`actPush`（批量校验，失败 URL 记入 `failed` 并在源列表标红）、`actPull`、`actGen`（表单 → JSON）、`actEdit`（JSON → 表单，非法 JSON 拒绝且不破坏当前源）、`actClear`、`actUndo/Redo`、`runDebug`（normalize → search → detail → toc → chapter 分步日志）、`renderList`（`.bs-src-item`，`cur` / `unsaved` / `fail` / `sel` 态）、`loadTextSources`、`actListDelete/Clear/Export`、`renderHelp` |
| `src/js/tools.js` | `renderMaker` 末尾调用 `BKS.open()`，一键制作面板与制作台共用同一入口并记住子标签 |
| `preload.js` / `main.js` | 新增 IPC `source:readText`（读本地书源文本，UTF-8/BOM 嗅探 + **GB18030 兜底**）与 `source:normalize`（`raw.bookSource \|\| raw` → `engine.normalizeSource`，把 Legado 结构规范化为内部结构）；preload 暴露 `readSourceText` / `normalizeSource` |
| `src/css/app.css` | 新增 `.bs-subtabs` / `.bs-subtab` / `.bs-subpane` 与制作台 `.bs-studio` / `.bs-left` / `.bs-center` / `.bs-right` 三栏布局、表单 / 工具栏 / 源列表 / 调试日志 / 帮助页样式（约 +164 行） |
| `src/js/i18n.js` | 5 种语言新增约 60 个键：子标签、7 组组名、9 个工具、4 个标签页、消息提示、帮助条目 `bs.help.i1–i9 / r1–r4 / f1–f4 / n1–n2`、调试日志 `bs.debug.*`；`src.maker.title` 等文案由「一键制作书源」改为「书源制作」 |

字段配置：参考站 `assets/index-BnbUYdid.js` 中的字段表（各组标题 / 提示 / `required` / `namespace`）已逐项核对，与本实现 `FIELDS` 一致；9 个工具栏文案与参考站一致。

---

## 四、验证与打包

- `scripts/verify-1.19.5.js`：**81 项**全 PASS（A 默认分组 / 分组条位置/跨模块悬挂 shelfId、B 内嵌默认封面六类素材与生成、C 书源制作子标签/74 字段/9 工具/4 标签/IPC、D 版本号 1.19.5）。
- 运行时 UI 验证（`.devtools/verify-1.19.5-ui.js`，经 `FOLIO_UI_VERIFY=1` 入口）：**56 项**全 PASS —— 默认分组存在于四模块、分组条位于内容区顶部、移组后默认分组不显示、默认分组不可删不可改名、漫画 / 隐私空间分组过滤、详情面板分组显示、六类封面图标可加载、书源制作台卡片名与子标签、7 组 74 字段渲染、9 工具、4 标签切换、表单 ↔ JSON 双向、保存入库并规范化、同 URL 不新增、拉取源、列表筛选、校验失败标红、帮助信息、调试日志。
- Electron 冒烟：`TOTAL 219 · PASS 219 · FAIL 0`（相比 v1.19.4 修复 1 项：跨模块悬挂 `shelfId` 会让条目在隐私空间默认分组里消失）。
- 旧验证脚本回归：`verify-1.19.4.js` 56/61、`verify-1.19.3.js` 76/81、`verify-1.19.2.js` 46/51、`verify-1.19.1.js` 41/46、`verify-1.19.0.js` 51/56 —— 失败项**均为 5 个旧版本号断言**按预期变更，其余全部通过。
- 重新打包 macOS（x64 / arm64 dmg）与 Windows（x64 portable exe），安装包**不含测试数据**；旧版 `1.19.4` 安装包已清理。
- 发布资产（ASCII 名）：`Volumen-1.19.5-mac-x64.dmg`、`Volumen-1.19.5-mac-arm64.dmg`、`Volumen-1.19.5-win-x64.exe`；本地构建产物仍为中文名 `竹卷-1.19.5.dmg` / `竹卷-1.19.5-arm64.dmg` / `竹卷 1.19.5.exe`。
- 安装包 `app.asar` 顶层仅含 `assets` / `lib` / `src` / `main.js` / `preload.js` / `package.json`（`version: 1.19.5`），`assets/covers/cover-*.png` 六类图标随包，无 `.devtools`、`scripts`、`RELEASE-*.md` 与测试夹具。
