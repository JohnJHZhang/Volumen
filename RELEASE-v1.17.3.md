# 竹卷 · Volumen v1.17.3

> 阅读，是一种秩序。

**发布日期**：2026-12-15
**版本类型**：缺陷修复 + 功能优化（修订号递增）

本次是 v1.17.2 的**修订版**，聚焦「一键制作书源」这条链路：修掉把导航菜单当搜索结果的荒唐事故，并按《阅读3.0书源制作记录》补齐 POST 搜索、翻页与发现规则。

---

## 一、修复：一键制作书源把导航菜单当搜索结果

### 现象

对 `https://www.piaotia.com` 执行「一键制作书源」，步骤面板是这样的：

```
开始   https://www.piaotia.com
打开站点   42 KB · 2506 ms
定位搜索入口   来自站点搜索表单 · 匹配到 40 条
识别结果列表   规则 .grid tr · 首条「作者」
识别详情页   未取到书名
识别目录   详情页既没有章节列表，也没找到「目录 / 开始阅读」入口
识别正文   跳过（目录未识别）
生成书源   规则不完整，导入后可能搜得到但读不了
```

「匹配到 40 条」的那 40 条里没有一本书：首条是表头「作者」，其余是导航菜单（设为首页、新手帮助、网站首页）与分类入口（玄幻魔法、武侠修真 → `/booksort1/0/1.html`）。后续环节自然全盘落空，而界面还画出一张「成功」的结果卡，真实错误被吞掉。

### 根因（三层叠在一起）

1. **列表识别没有噪声过滤**。旧 `probeList` 的候选选择器 `.grid tr` / `ul > li` 直接命中导航与表头；只要节点够多就能得分，导航菜单拿了 43 分。
2. **打分函数看不出「这不像书单」**。旧 `scoreOf` 只看条目数与结构，不看标题重复率、分类路径占比、书名长度分布。
3. **首页书单从没被用上**。该站搜索是死接口，但首页明明有 44 条真书（`/bookinfo/1/1705.html` 这类）；旧逻辑只认搜索结果。
4. **渲染层把失败当成功**。主进程探测失败时返回 `{ok:true, data:{ok:false, error}}`，`src/js/tools.js` 的 `runMaker` 只看 `r.ok`，于是画出空卡、丢掉错误。

### 修法

- **噪声过滤**：新增 `isNoiseTitle`（导航词 / 表头词 / 纯数字 / 字数统计）、`isNoiseHref`（`#`、`javascript:`、`mailto:`、`tel:`）、`CATEGORY_PATH_RE`（分类入口路径 `/booksort…` 等，必须有 `/` 前缀且词表限定，避免误伤正常详情链接）、`GENRE_WORDS`（玄幻、武侠修真等题材词）。
- **重写 `scoreOf`**：叠加「条目数量 + 标题均长 3~24 字 + 去重后重复率惩罚 + 含数字 id 占比 + 深层路径占比 − 分类路径占比超半 − 题材词占比超半 + 单模板成批 + 书名长度比 − 超短标题占比 − 全同标题」，低于 `MIN_LIST_SCORE(40)` 直接丢弃。
- **端到端回溯 `verifyChain`**：对得分排序后的候选列表走「详情（最多试前 3 条链接）→ 目录（详内目录或跟 `findTocLink`，链接页章数 > max(2×本地, 本地+20) 才替换）→ 正文」，任一步确认完整就停。
- **首页兜底**：所有搜索候选都没结果时，用首页 `homeLists[0]` 走同一条端到端验证，并在步骤里如实注明「搜索不可用，改用首页书籍列表」。
- **渲染层修正**：`runMaker` 现在判定 `!r.ok || !data || data.ok === false`，按 `data.error` 提示，并把 `data.steps` 原样画出来。

### 实测结果（`https://www.piaotia.com`）

```
✓ 打开站点       40 KB · 856 ms
✓ 定位搜索入口   搜索不可用，改用首页书籍列表 · 匹配到 44 条
✓ 识别结果列表   规则 ul > li · 首条「傲世九重天」
✓ 识别详情页     书名 h1 → 「傲世九重天」
✓ 识别目录       跟随「(查看全部章节)」→ ul li · 2708 章
✗ 识别正文       常见正文容器都抽不到 200 字以上
✗ 生成书源       搜索未验证（站点搜索无结果），已用首页列表探出详情/目录/正文
```

首页书单、详情书名、2708 章完整目录、发现规则 12 项均已探出；该站章节页 HTML 缺少 `<body>`、正文以 `<br>` 直接裸露在表格单元格后，没有容器节点，因此如实报错并提示「需要手工指定正文规则」，不再假装成功。

---

## 二、按《阅读3.0书源制作记录》补齐制作能力

对照 https://www.cnblogs.com/Mozhiqin/p/18703637 逐条核对了本软件的解析与抓取能力：渲染侧（`lib/extract.js`）本就支持 `@XPath:` / 裸 XPath / `<js>` / `@js:` / `##regex##` / `@css:`，抓取侧（`lib/source-engine.js`）本就支持顶层 `,{options}` 与 `{{page}}`。缺的是**制作器的产出**，本版补齐：

- **POST 搜索**：新增 `legadoPostUrl(url, body)`，产出 `${url},{'method':'POST','body':'...'}`（单引号转义）；表单解析保留 hidden / radio(checked) / checkbox / select 选中项作为默认值，提交类 input 不入 body。
- **翻页**：新增 `withPageParam(body, cand)` —— 页面出现 `page=\d` 或 `name="page"` 时，给 GET 的 `url` 或 POST 的 `body` 追加 `{{page}}`。
- **发现地址规则**：新增 `exploreFromHome(html, origin)`，遍历 `<a>`，命中分类路径且文本 2~8 字的产出 `分类名::/path`，最多 12 条；书源写入 `enabledExplore` / `exploreUrl`。
- **搜索表单默认值**：`searchFromHome` 重写，把所有控件默认值拼进查询串，确保以关键字字段名为键、`{{key}}` 为值。

---

## 三、鲁棒性

- **搜索返回首页判无效**：`sameDoc(a, b)`（长度差 < 3% 且前 600 字相同）识别「站内搜索无结果时回退首页」的情况，不把它当成有效候选。
- **反爬壳识别**：首页 / 详情 / 章节三处接入 `P.isShellPage`，命中直接给出可读错误（并提示可用 `##{"webView":true}`）；实测遇到 Cloudflare Error 1015 限流页时如实报「被拦截」。
- **目录计数修正**：`probeToc.count` 由「抽样条数（≤20）」改为 `nodes.length` 真章数，预览不再截断完整目录。
- **正文宽松探测**：新增 `probeContentLoose`（按「≥5 个 `<br>` 且文本 ≥200 字的最小容器」找正文），选择器优先级 id → class → `tag:nth-child(n)`，并做回抽验证，不通过则作废。

---

## 四、验证

- `scripts/verify-1.17.3.js`：**61 项全 PASS**，覆盖噪声过滤、表单解析、阅读3.0 写法产出、端到端 mock 站点、预览块不遮蔽完整目录、搜索返回首页判定、首页兜底、`probeContentLoose`、渲染层 `data.ok === false`、版本号。
- 冒烟测试：**195 条全 PASS**（基线 192 + 新增 3 条 v1.17.3 断言：空网址被拦下 / 制作器面板元素齐全 / 侧栏版本号 v1.17.3）。
- 真实站点 `piaotia.com` 端到端实测通过（见第一节）。

---

## 五、涉及文件

| 文件 | 改动 |
| --- | --- |
| `lib/source-maker.js` | 核心改动：噪声过滤常量与函数、重写 `probeList` / `scoreOf` / `searchFromHome`、新增 `exploreFromHome` / `legadoPostUrl` / `verifyChain` / `withPageParam` / `probeContentLoose`、重写 `make`、`legadoize` 补发现规则 |
| `src/js/tools.js` | `runMaker` 按 `!r.ok \|\| !data \|\| data.ok === false` 判定失败，按 `data.error` 提示并原样渲染 `data.steps` |
| `scripts/verify-1.17.3.js` | **新建**：61 项功能验证 |
| `.devtools/smoke.js` | 新增 3 条 v1.17.3 断言（192 → 195） |
| `package.json` / `src/index.html` / `src/js/app.js` | 版本号 1.17.2 → 1.17.3 |
| `RELEASE-v1.17.3.md` / `CHANGELOG.md` / `README.md` | 本版说明与变更速览 |

---

## 六、升级说明

- 直接覆盖安装即可，书库、进度、书签、来源、设置全部保留
- 书源制作器的产出格式向下兼容：原有的 `searchUrl` / `tocUrl` / `content` 规则不变，只是新增了 POST 搜索、翻页与发现规则
- 之前用旧版制作器生成的残缺书源不会自动修复，建议重新执行一次「一键制作书源」

---

## 七、安装包

| 平台 | 文件 |
| --- | --- |
| macOS（Intel） | `Volumen-1.17.3-mac-x64.dmg` |
| macOS（Apple Silicon） | `Volumen-1.17.3-mac-arm64.dmg` |
| Windows（64 位） | `Volumen-1.17.3-win-x64.exe` |

安装包**不含任何测试数据**，安装后是干净的书库。

