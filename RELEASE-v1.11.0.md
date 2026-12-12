# 竹卷 · Volumen v1.11.0 更新说明

> 发布日期：2026-12-13
> 上一版本：v1.10.0

这是一个小版本的收口，只有 3 项改动：一个点错地方的按钮、一块不够舒展的品牌区、两处重复的搜书入口。

---

## 一、修复：「导入书源」跳到了错误的页面

**现象**：点全局「导入 → 导入书源…」，结果落到了「已导入书源」页 —— 一个只做管理的页面，连一个导入控件都没有。用户想导入，却被送去浏览自己已有的书源列表。

**根因**：`SRC.focusImport()` 里写的是 `showPane('list')`。`showPane()` 的参数语义是「进哪一层」：`'list'` 对应「已导入书源」二级页，`'hub'` 才是一级页。而 v1.10.0 把「导入新书源」从一级页的就地展开改成了独立二级页 `#srcPaneSub`，这个函数却没跟着改 —— 它还在按老结构跳转。

**改法**：

```js
SRC.focusImport = function () {
  App.goto('sources');
  if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('new');
  const paste = $('#srcPanelPaste');
  if (paste) paste.classList.remove('on');
  const url = $('#srcPanelUrl');
  if (url) url.classList.add('on');
  setTimeout(() => { const n = $('#srcUrlInput'); if (n) n.focus(); }, 80);
};
```

改走 `TOOLS.showPanel('new')`，落到「导入新书源」二级页；再把「从网址导入」那条子表单展开、光标落到网址输入框 —— 点一次就能直接开始填，不必再点两下。

**验证**：9 条断言覆盖 view、二级页归属、一级页收起、`TOOLS.sub`、顶栏标题、子表单展开、光标落点。

---

## 二、优化：左侧顶部品牌区

**现象**（v1.10.0 版本）：品牌区左侧有一个蓝色渐变的圆角徽标，后面跟着「竹卷 · Volumen」，整体压在侧栏最上方，和下方导航挤在一起。

**改动两处**：

1. **去掉徽标图标**，只保留文字。徽标在时靠 27px 的高度撑住了视觉重量，撤掉后纵向节奏会散，所以同时重配了留白。
2. **重配上下留白**：

| 项 | 改前 | 改后 |
| --- | --- | --- |
| padding-top | 4px | **26px** |
| padding-bottom | 14px | **18px** |
| 高度 | 写死 58px | 由内容撑开 |
| `.brand-text` 行距 | 1px | 3px |

顶部 26px 是给 macOS 交通灯留位的（`trafficLightPosition` 在 y=16、按钮高约 14px），低于这个值名称会被压到按钮下方。底部 18px 让名称块与第一条导航之间拉开呼吸。

不再写死 `height` —— 换字体、换语言（英/韩/日副标题长度差异大）时让内容自己撑开，不会错位。

同时删掉 `.brand-mark` 的全部样式（渐变底、内阴影高光、图标尺寸），以及 `.src-search` 等随之失效的规则。

---

## 三、调整：移除两处重复的搜书入口

**现象**：「已导入书源」和「Z-Library 账号」两个面板底部各有一块「搜索书籍 / 搜索并下载」区域 —— 输入框 + 范围下拉 + 搜索按钮 + 结果列表。

**为什么去掉**：左侧「搜索」模块已经承担了搜书职责，而且能**跨全部书源聚合**、带筛选和排序。书源页再放一个同类入口，功能重叠，还把「书源管理」这一页的职责搅浑了 —— 它本该只管书源本身。

| 位置 | 移除内容 |
| --- | --- |
| 已导入书源 | `#srcSearchInput`、`#srcSearchScope`、`#srcSearchBtn`、`#srcResults`，以及 `renderResults()` |
| Z-Library 账号 | `#zlibKw`、`#zlibSearchBtn`、`#zlibResults`，以及 `search()` / `downloadBook()` |
| 导入新书源 | 本就没有搜书框（已核实），无需改动 |

**关于「导入新书源」**：用户提问里也点了这一项，但核查后该面板只有「从网址导入 / 从文件导入 / 粘贴规则」三张卡片，从来没有搜书框。未做改动，专项脚本里加了一条断言锁住这个事实，避免以后误加回来。

**连带清理**：

- `sources.js`：删除 `doSearch()`、`#srcSearchScope` 的下拉填充、`#srcResults` 的点击绑定
- `zlib.js`：删除 `search()`、`downloadBook()`、两个事件绑定；`logout()` 里对 `#zlibResults` 的清理一并去掉
- `showDetail()` 的默认容器从 `#srcResults` 改为 `#onlineBody`，宿主不存在时直接返回，避免往 null 写 `innerHTML`
- `app.css`：删除 `.src-search` 整组样式

**保留的部分**：「已导入书源」页顶部那个「按名称或地址筛选」的输入框**不是搜书框**，是过滤书源列表用的，保留不动。Z-Library 的域名检测、登录/退出、镜像选择全部保留 —— 只是不再从这里发起检索。

> 如果后续需要在书源页内直接搜书，入口仍在左侧「搜索」模块，且支持只勾选某个书源检索。

---

## 验证与回归

| 项目 | 结果 |
| --- | --- |
| 全量回归 `.devtools/smoke.js` | **149 / 149 通过** |
| 新增 `smoke-1110.js`（本次 3 项） | **29 / 29 通过** |
| `smoke-610.js`（品牌区断言已随 #2 更新） | 全部通过 |
| `smoke-cache.js` / `smoke-tools.js` / `smoke-local-search.js` / `smoke-search5.js` | 24 / 43 / 33 / 19 全通过 |

新增专项脚本 `smoke-1110.js` 的检查点：

- **#1**：`view === 'sources'`、`#srcPaneSub.on`、`#srcPaneList` 未激活、一级页收起、`TOOLS.sub === 'new'`、顶栏标题、`#srcPanelUrl.on`、光标落在 `#srcUrlInput`
- **#2**：`.brand-mark` 不存在、品牌区内 svg 数为 0、`padding-top >= 22`、`padding-bottom >= 14`、上留白 > 下留白、名称文字与字号
- **#3**：7 个被移除的节点全部为 `null`、导入面板内无 `.src-search`、页面内无 `.src-search` 区块、残留搜索输入框只剩工具栏那一个、Z-Library 登录控件全在

顺带修了 `.devtools/render.js` 一个截图脚本的老问题：`App.goto('sources')` 会恢复上次停留的二级模块，导致 `r33-sources-filter` 截出来的其实是一级页。已显式切到 list 页。

---

## 打包

| 平台 | 产物 |
| --- | --- |
| macOS (Apple Silicon) | `竹卷-1.11.0-arm64.dmg` |
| macOS (Intel) | `竹卷-1.11.0.dmg` |
| Windows (x64) | `竹卷-1.11.0-portable.exe` |

`productName` 保持「竹卷」不变，`userData` 目录与数据迁移逻辑（`竹卷` → `Volumen` → `Folio` 链式认领）沿用 v1.10.0，本次升级书库无需任何处理。
