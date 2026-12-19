# 竹卷 · Volumen v1.19.2

> 阅读，是一种秩序。

**发布日期**：2026-12-19
**版本类型**：修订号递增（异常修复）

本版集中修三件事：**阅读器目录第一章点不动**、**在线书源正文显示「（本章内容为空）」**、**书架中在线书源书籍不显示书名**。

---

## 一、修复：阅读器目录第一章点不动

**现象**：打开阅读器 → 目录面板，第一章（目录最上方那一条）点了没反应，第二章起正常；对应截图红框位置。

**根因**：Electron 的窗口拖拽区（`-webkit-app-region: drag`）穿透全屏覆盖层。左侧栏 `.sidebar`（含 `.brand` 拖拽块）与 `.toolbar` 的 drag 盒在阅读器打开后仍留在 DOM 里，而 `.reader` 覆盖层没有声明 `no-drag`，Chromium 把「DOM 中所有 drag 盒减去 no-drag 盒」的并集当成拖拽区 —— 目录面板左上角（目录头 + 第一章）恰好落在拖拽区内，点击被拖拽区吞掉。

**修复**：

| 位置 | 改动 |
| --- | --- |
| `src/css/app.css` | `.reader` 显式声明 `-webkit-app-region: no-drag`；`.comic` / `.abook` / `.privlock` / `.menu` / `.scrim` / `.sheet` / `.rd-pop` / `.rd-selbar` / `.job` 统一 `no-drag`（各顶栏 `.rd-bar` / `.cm-bar` / `.ab-bar` 自身仍保留 drag，内部按钮 `no-drag`）；`.rd-toc-item` cursor 改 `pointer` |
| `src/js/reader.js` | 目录点击从「每条目各绑一个 click」改为容器上的 `pointerdown` 事件委托（按下即切换，不依赖 mousedown/mouseup 落点）；新增 `syncToc()` 统一高亮、滚动定位与进度更新；`lastChapter` 脏数据（字符串 / NaN / 越界）先归一化成整数 |

---

## 二、修复：在线书源正文显示「（本章内容为空）」

**现象**：书源搜索能识别小说与章节目录，但打开章节页面显示「（本章内容为空）」，例如第一版主 `m.diyibanzhu3.online`。

**根因**：书源的正文规则为空时，引擎兜底列表里没有该站正文容器 `#nr1`，抽不到内容又不抛错 → 主进程把 `（本章内容为空）` 当成正文落盘 → 阅读器把占位符当有效正文，永不重抓；另外历史落盘章节只有 `{title,text}` 没有 `url`，按需重抓时直接报「该章节没有可抓取的地址」。

**修复**：

| 层 | 改动 |
| --- | --- |
| 引擎 `lib/source-engine.js` | `fetchChapter` 先剥 `rule.content` 的 `##{...}` 选项段；`CONTENT_FALLBACKS` 补 `#nr1@html` / `.nr1@html` / `#txtContent@html` 等；新增 `contentLoosePick` 文本块兜底（含 ≥5 个 `<br>`、纯文本 ≥200 字的最小容器）；有渲染能力时按需 `fetchRendered` 重试；抽不到正文抛错，不再静默返回空串 |
| 目录 `lib/source-engine.js` | 空目录规则兜底不再「第一个能出 ≥1 条就停」，改为评估全部候选按有效章节数择优；新增 `dropTocPreviewGroups` 按父容器分组剔除「最新章节」预览块（整组链接集合是另一组真子集即判为预览）；修复 `06,05,04,01,02,03` 的目录错序 |
| 排序 `lib/chapter-order.js` | 支持括号编号（`（06）` / `（第一章）`）；短篇预览块首项门槛从 ≥8 放宽到 ≥4，并处理「递减段把 01 也吞进去」的情形，历史书目录顺序也能修正为 `01→06` |
| 持久化 `main.js` | 统一占位符判定 `PLACEHOLDER_RE` / `isPlaceholder`：`book:chapter` 把占位符当空正文返回；`book:fetchChapter` 遇占位符视为未抓取重抓，抓不到时不写占位符（`text` 留空保留 `url`）；缺 `url` 时 `resolveChapterUrl` 按目录标题回补地址；`net:downloadBook` 把占位符章节视为未抓取并补存 `url` |
| 阅读器 `src/js/reader.js` | `needFetch` 视占位符为空正文，打开即按需重抓 |
| 制作 `lib/source-maker.js` | `probeToc` 剔除预览块分组并跳过与当前页同模板的推荐书链接（`ul li` 不再混入推荐块）；正文渲染痕迹计入 `rendered`，正文页需要渲染时也补 `##{"webView":true}` |

真实站点 `http://m.diyibanzhu3.online/` 实测：空规则书源搜索 → 详情 → 目录 6 章（`01→06`）→ 正文 2359 字；历史无 `url`、占位符章节按标题回补地址后成功重抓正文。

---

## 三、修复：书架中在线书源书籍不显示书名

**现象**：在线书源加入书架后，书架卡片 / 列表 / 详情里书名空白。

**根因**：`net:downloadBook` 返回 `title: book.name`，而 `LIB.downloadNet` 只传 `book.title` 不传 `name` → 返回 `title: undefined` → `S.upsertBook` 的 `Object.assign` 合并时把原有书名覆盖成空；且历史条目已丢失 `title`。

**修复**：

| 位置 | 改动 |
| --- | --- |
| `main.js` | `net:downloadBook` 书名按 `book.name \|\| book.title` 双字段兜底，`author` / `sourceName` / `sourceId` 一并兜底；`net:addToShelf` 书名 `d.name \|\| book.name \|\| book.title` 兜底 |
| `src/js/state.js` | `upsertBook` 过滤 `undefined` 字段，不再覆盖旧值 |
| `src/js/library.js` | `LIB.downloadNet` 同时传 `name` 与 `title`；新增 `bookTitle(b)` 统一兜底「未命名」，所有渲染位置改用 `bookTitle`；新增 `LIB.backfillTitles()` 启动时用 `sourceDetail` 回填历史无书名条目 |
| `src/js/app.js` | 启动 `boot()` 时触发 `LIB.backfillTitles()` |
| `src/js/reader.js` | 阅读器顶栏书名缺失时兜底「未命名」 |

---

## 四、验证与打包

- `scripts/verify-1.19.2.js`：**51 项**全 PASS（#1 拖拽区与点击委托、#2 引擎/持久化/阅读器/制作书源、#3 书名兜底、版本号）。
- 旧验证脚本回归：失败项均为旧版本号断言按预期变更（`verify-1.19.1.js` 41/46、`verify-1.19.0.js` 51/56、`verify-1.18.1.js` 57/62、`verify-1.18.0.js` 53/56、`verify-1.17.3.js` 58/61、`verify-1.17.2.js` 69/72）。
- Electron 探针（真实书库副本）：目录第一章点击后 `chapterIndex` 0→0、正文 2359 字、目录高亮与首章一致；清空书名后 `backfillTitles` 回填成功（`fixed:1`）。
- 重新打包 macOS（x64 / arm64 dmg）与 Windows（x64 portable exe），安装包不含测试数据；旧版 `1.19.1` 安装包已删除。
- 发布资产（ASCII 名）：`Volumen-1.19.2-mac-x64.dmg`、`Volumen-1.19.2-mac-arm64.dmg`、`Volumen-1.19.2-win-x64.exe`；本地构建产物仍为中文名 `竹卷-1.19.2.dmg` / `竹卷-1.19.2-arm64.dmg` / `竹卷 1.19.2.exe`。
- 安装包 `app.asar` 顶层仅含 `assets` / `lib` / `src` / `main.js` / `preload.js` / `package.json`（`version: 1.19.2`），无 `.devtools`、`scripts`、`RELEASE-*.md` 与测试夹具。
