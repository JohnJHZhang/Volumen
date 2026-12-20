# 竹卷 · Volumen v1.19.3

> 阅读，是一种秩序。

**发布日期**：2026-12-20
**版本类型**：修订号递增（异常修复 + 功能优化）

本版集中做六件事：**章节排序规则扩展与多级编号修正**、**「下载到本地」真正落盘 TXT**、**本地导入同名书可选「保留两者」**、**行距 0.5–2.5 / 字号 8–36**、**阅读设置字体下拉可选**、**工具栏内容溢出折行**。

---

## 一、优化：书籍目录章节顺序

**需求**：在现有基础上识别更多章节编号写法并正确排序，覆盖：

- 单层序数：`第一章` / `第一话` / `第 1 章`（含全角数字 `第１章`）
- 纯数字范围 / 连字符：`01-99`、`1—99`、`12— 标题`
- 多级编号：`第一章 第一话`、`第一集 第一章`、`第一话 01`、`第二十一集 第29章`
- 括号 / 方括号编号：`****(01-999)`、`【****】(01-999)`、`（06）`、`[12] 标题`
- 英文与裸数字：`Chapter 1` / `Ch. 2` / `35` / `35虫子` / `01 引子`

**修复**：

| 位置 | 改动 |
| --- | --- |
| `lib/chapter-order.js` | `chapterNum` 重写：全角数字归一化 `toHalfDigits`；`第N卷/集/篇/部 … 第M章/话` 取更细一级编号（`chaps[1]`）；单条 `第N话` 后紧跟补零数字（`第一话 01` → 话号作卷、尾部数字作章号）或尾部裸数字才采信，`第三章 100 天` / `第1章 2 标题` 不误判；连字符范围 `01-99` 取后段作章号、前段作卷号；括号范围 `(01-999)` 同理；新增方括号/书名号编号 `kind:'bracket'`；其余 `dot` / `space` / `plain` / `en` / `bare` / `tail` 兜底不变。`sortChapters` 修正短篇二次扫描 bug（独立 `spIncStart/spIncLen`，条件 `run>=2`，新增 `spIncOk` 分支）；门槛 `idx.length < 5`；新增 `tryGlobalOrder` 对「有序号但整体乱序」的单卷目录做保守全局排序（有序号项 ≥5、不同编号 ≥3 且 ≥ `ceil(n*0.6)`、存在逆序对、重复编号必须连续成块以挡住多卷 `1..N,1..N`、`hi-lo <= max(12, n*3)`），无序号项按 `FRONT_RE / BACK_RE` 分到最前/中间/最后，`reason='global-order'` |
| `lib/text.js` | 本地 TXT 切章新增 `LOOSE_CHAPTER_RE` 与 `isChapterLine`：长度 ≤40，命中标准 `CHAPTER_RE` 直接算；否则须命中宽松编号规则、不含 `[。！？；…]` 且 `chapterNum` 能给出有限数值才算章节行（排除「01 号选手站起来了。」这类正文句子） |
| `main.js` | 导出 TXT 走 `store.loadBookTextOrdered(bookId)` 排序出口（无结果回落 `loadBookText`） |

排序行为保持保守：已正常的目录不动；三体预览块 / 短篇 `06,05,04,01,02,03` / 多话预览块判定为预览块搬到最前；整体乱序的单卷目录才走全局排序；毛选多卷 `1..N,1..N` 不重排。

---

## 二、修复：书籍详情「下载到本地」不落盘 TXT

**现象**：书籍详情点「下载到本地」后提示成功，但设置的下载文件夹里没有书籍或 txt 文件。

**根因**：`LIB.downloadNet` 只调用了 `net:downloadBook`（写内部 JSON 资料库 `library/books/<id>.json`）并把书合并入架，从未调用 `saveToDir` 把正文导出到下载目录；`net:saveToDir` 在未显式传目录时也不回落设置里的下载目录。

**修复**：

| 位置 | 改动 |
| --- | --- |
| `src/js/library.js` | `LIB.downloadNet` 合并入架后新增 `window.folio.saveToDir({ dir: 下载目录, filename: 安全书名 + '.txt', bookId })`（书名替换 `[\\/:*?"<>|]` 为 `_` 并截 80 字）；落盘失败 `throw new Error(saved.error)`，成功 toast 改为 `follow.downloadedTo`（`《书名》已保存到 路径`），不再谎报成功 |
| `main.js` | `net:saveToDir` 重构：按 `dataUrl` → `text` → `bookId` 统一取 `buf`（`bookId` 分支用 `loadBookTextOrdered`）；未传目录时回落到索引里 `settings.download.dir`，再经 `store.resolveDownloadDir` 落到默认下载目录；写文件后返回 `{ path, dir, bytes, filename }` |
| `src/js/i18n.js` | 5 语言新增 `follow.downloadedTo`、`follow.saveFail` |

---

## 三、优化：本地导入同名书可选「保留两者」

**需求**：本地导入文件时若书架已有同名书，除替换/取消外增加「保留两者」。

**修复**：

| 位置 | 改动 |
| --- | --- |
| `src/index.html` | 弹窗 `#sheet` 操作区新增第三个按钮 `#sheetExtra`（默认隐藏） |
| `src/js/app.js` | 新增 `UI.confirm3(msg, opts)` 返回 `'ok' \| 'extra' \| 'cancel'`；`UI.confirm` 兼容 `opts.extra`（向后兼容）；`UI.prompt` 隐藏并清理 `extra` 回调 |
| `src/js/library.js` | `LIB.importPaths` 同名分支改用 `UI.confirm3` 三选一：替换 → `purgeBook` 旧条目；取消 → 清掉本次导入文件；保留两者 → 旧条目保留、新条目直接入架（新旧 id 本就不同，`findSameTitle` 已排除同 id 项） |
| `src/js/i18n.js` | 5 语言新增 `src.sameNameKeepBoth`（保留两者），`src.sameNameReplace` 文案补充「保留两者」说明 |

---

## 四、优化：段落行间距与字号范围

| 控件 | 原范围 | 新范围 |
| --- | --- | --- |
| 阅读设置字号 `#rdFs` / 设置页 `#fontSizeRng` | 14–28 / 14–26 | **8–36** |
| 阅读设置行距 `#rdLh` / 设置页 `#lineHeightRng` | 1.50–2.40 / 1.50–2.30 | **0.50–2.50**（滑块 50–250，显示两位小数） |

`reader.js` 的 `--rd-fs` / `--rd-lh` 应用逻辑与默认值（17px / 1.86）不变，无需额外改动。

---

## 五、修复：阅读设置中无法选择字体

**现象**：阅读时打开阅读设置浮层，字体下拉为空或选了不生效。

**根因**：`#rdFontSel` 的 `<option>` 只在 `SETTINGS.renderFontOptions()` 时填充，启动只调 `loadFonts()` 没进过设置页时下拉为空；`renderFontOptions()` 每次调用还重复 `addEventListener('change')`。

**修复**：

| 位置 | 改动 |
| --- | --- |
| `src/js/app.js` | `boot()` 在 `loadFonts()` 后调用 `SETTINGS.renderFontOptions()` |
| `src/js/settings.js` | `#rdFontSel` 的 change 绑定改为幂等（`dataset.folioBound`） |
| `src/js/reader.js` | `applyStyle()` 开头与 `#rdSet` 点击时若下拉无选项则兜底 `renderFontOptions()`，打开浮层时补 `syncFontSel(); applyStyle();` |

---

## 六、优化：内容显示溢出

**现象**：隐私空间工具栏「7 项」计数 chip 被挤成竖排两行、控件挤压溢出。

**修复**（`src/css/app.css`）：

- `.chip` 追加 `white-space: nowrap; flex: 0 0 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis;`
- `#view-privacy .section-head` 允许折行（`flex-wrap: wrap; row-gap: 8px`），标题区 `flex: 1 1 220px; min-width: 0`，chip / seg / select / btn 不收缩，select `max-width: 190px`
- 通用 `.section-head` 与 `.sub-actions` 补 `flex-wrap: wrap` 及控件 `flex: 0 0 auto`

---

## 七、验证与打包

- `scripts/verify-1.19.3.js`：**81 项**全 PASS（#1 序号解析/排序/TXT 切章、#2 下载落盘、#3 同名保留两者、#4 范围、#5 字体、#6 溢出、版本号）。
- Electron 冒烟：`TOTAL 219 · PASS 219 · FAIL 0`。
- 旧验证脚本回归：失败项均为旧版本号断言按预期变更（`verify-1.19.2.js` 46/51、`verify-1.19.1.js` 41/46、`verify-1.19.0.js` 51/56、`verify-1.18.1.js` 57/62、`verify-1.17.2.js` 69/72）；`check-extract` 95/95；`check-engine` 97/102（与基线一致）。
- 重新打包 macOS（x64 / arm64 dmg）与 Windows（x64 portable exe），安装包不含测试数据；旧版 `1.19.2` 安装包已删除。
- 发布资产（ASCII 名）：`Volumen-1.19.3-mac-x64.dmg`、`Volumen-1.19.3-mac-arm64.dmg`、`Volumen-1.19.3-win-x64.exe`；本地构建产物仍为中文名 `竹卷-1.19.3.dmg` / `竹卷-1.19.3-arm64.dmg` / `竹卷 1.19.3.exe`。
- 安装包 `app.asar` 顶层仅含 `assets` / `lib` / `src` / `main.js` / `preload.js` / `package.json`（`version: 1.19.3`），无 `.devtools`、`scripts`、`RELEASE-*.md` 与测试夹具。
