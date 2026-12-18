# 竹卷 · Volumen v1.19.1

> 阅读，是一种秩序。

**发布日期**：2026-12-19
**版本类型**：修订号递增（异常修复）

本版集中修两件事：**登录后的 Legado 书源（大灰狼聚合）搜不出书**、**一键制作书源在三类站点上直接报错**。

---

## 一、修复：书源登录后搜不出书（Legado 规则运行时补齐）

大灰狼聚合 5.11.14（VIP 完整版）这类 Legado 书源的规则几乎全是 JS，且内部直接调 `java.ajax(...)` 发同步 HTTP。旧实现只认「CSS / JSONPath / 正则」的静态规则，JS 地址规则被当成普通字符串拼进 URL，请求的是以 `<js>` 开头的非法地址 —— 搜索必然 0 结果。登录本身是成功的，但登录态根本带不进搜索。

本次补齐整条规则求值链路：

| 环节 | 说明 |
| --- | --- |
| **JS 地址规则** | `searchUrl` / `ruleBookInfo.init` / `ruleToc.chapterList` / `ruleContent.content` 支持 `<js>…</js>`：先主线程同步试跑（毫秒级、无 HTTP），一旦脚本调过 `java.ajax` 就升级到 Worker 里重跑（`lib/legado-eval.js` + `lib/legado-eval-worker.js`） |
| **同步 HTTP** | Worker 内用嵌套 Worker + `Atomics.wait` 做同步 `java.ajax`（`lib/legado-sync-http.js`），规则里的 `java.ajax(url, opts)` 返回真实响应体 |
| **JS 沙箱宿主** | `java`（ajax / get / post / put / remove / base64 / hexDecode / log / longToast / getWebViewUA …）、`cookie`（per-host 罐）、`source`（getVariable / setVariable / getLoginInfoMap）、`book`（getVariable / readConfig / setUseReplaceRule / type / order / durChapterIndex）、`Packages`、`JavaImporter`、`getArguments` / `setArguments`、`jsLib` 预载 |
| **`</js>` 尾段续接** | `<js>…data;</js>$.content` 的尾段在 Worker 侧用同步抽取器续接（`extract.applyTail`），对象 / 数组保留原始形态 |
| **`data:` 载荷协议** | `data:;base64,<b64>,{"type":"qingtian"}` 这种「把参数带到下一段」的地址不发 HTTP，去掉 `,{…}` 后缀后 base64 解码交给下一条规则自己解包 |
| **`java.put/get` 跨规则共享** | `ruleToc.chapterList` 里 `java.put('book_id', …)` → `ruleToc.chapterUrl` 里 `java.get('book_id')`；一次抓取会话内 kv / variable / cookies / loginInfo 共享（`makeLegadoRun`），结束后回写 `source.auth` 与 `source.__legadoState` |
| **登录态持久化** | `legado-runtime.normalize` 返回 `cookies / variable / loginInfo` 三样物料；渲染层登录成功后写入 `s.auth`，搜索 / 详情 / 目录 / 正文四条链路都拿到最新登录态 |
| **跨 IPC 的 kv** | 渲染层是「一次 IPC 拿详情、再发一次拿目录、再发一次拿正文」，主进程每次收到的是反序列化出来的新 source 对象。现在主进程按书源 key 缓存一份 kv（`withLegadoState`），调用前灌回去、调用后收回来 —— 否则正文阶段的 `book_id` 会丢 |
| **书源顶层 `variable`** | `normalizeSource` 与导入落库都保留顶层 `variable`（线路 / 搜索源等），不再整段丢掉 |

本地 mock 站点端到端验证（搜索 → 详情 → 目录 → 正文）**18 项断言全 PASS**：搜索返回 2 条、书名去掉别名后缀、`{{}}` 模板字段拼接、`bookUrl` 是 `data:` 载荷、详情简介含登录态提示（`欢迎回来：测试用户`）、目录 3 章、章节地址是 `data:` 载荷、正文含内容。

## 二、修复：一键制作书源三类站点报错

| 站点 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| `www.yxshufang.com` | 报「站点返回的是反爬验证页（命中「captcha」）」 | 正常长页面里有留言验证码区块（`captcha` 字样），被泛词误判成反爬壳 | `isShellPage` 对泛词（captcha / 人机验证 / 安全验证 / waf. / safedog / yunsuo / 拦截）加豁免：页面足够长或站内链接足够多时不再定罪；强特征（just a moment / `__cf_chl` / cf-browser-verification）仍一律判壳 |
| `www.xiguashuwu1.com` | 只收到 39 字节，报「站点返回内容过短」 | 302 → `xiguashuwu6.com`，首页只回 `<script src="/_guard/auto.js"></script>` 守卫页，纯 HTTP 抓不到任何内容 | maker 新增 `grabSmart`：HTTP 失败 / 返回过短 / 命中反爬壳时自动升级到隐藏窗口渲染（主进程 `maker.setEngine` 注入 `renderPage`）；探测阶段只要有一页靠渲染才拿到内容，就在搜索 / 目录 / 正文规则末尾追加 `##{"webView":true}`，运行时也走渲染 |
| `m.diyibanzhu3.online` | 目录识别不完整 / 生成的书源读不到章 | 详情页顶部有个指向**自己**的「目录」链接，`findTocLink` 按文本命中直接返回它，「跟随目录入口」抓回的还是详情页；另外 `probeToc` 只认第一个命中 ≥3 节点的选择器，被 9 条「推荐阅读」小列表抢先采信 | `findTocLink` 跳过指向自身的链接（`samePath`）并补「从头开始 / 完整目录 / 全部目录」等文案；`probeToc` 把所有候选都探一遍，按「章节特征 → 条目数 → 选择器优先级」择优；`verifyChain` 的「预览块 vs 完整目录」阈值从「>2 倍或 +20」放宽为「链接页更多就采信」 |

另外修掉一个导出缺陷：`##{"webView":true}` 选项段必须落在整条规则的**最后**，而 `cssToLegado` 会在后面拼 `@html` / `@href`，以前会导出 `@css:#content##{...}@html` 这种断规则 —— 现在先摘下来、转换完再补回去，且只追加一次。

## 三、版本号 1.19.1

`package.json` / `src/index.html`（侧栏徽标 + 关于页）/ `src/js/app.js` 兜底版本 / `.devtools/smoke.js` 版本断言四处同步。

---

## 验证

- `scripts/verify-1.19.1.js` **46 项**全 PASS（JS 规则求值 / `data:` 载荷 / 登录态物料 / 反爬壳判定 / 守卫页渲染兜底 / 目录识别 / 版本号）
- `node .devtools/check-extract.js` 95 / 95 PASS
- `node .devtools/check-engine.js` 97 / 102（与 v1.19.0 基线一致，5 项失败为既有问题）
- `node scripts/verify-1.19.0.js` 51 / 56（5 项失败均为「版本号为 1.19.0」断言，升版 1.19.1 后按预期变更，其余全 PASS）
- `node scripts/verify-1.18.0.js` / `verify-1.18.1.js` / `verify-1.17.2.js` / `verify-1.17.3.js` 仅版本号断言按预期变更，其余全 PASS
- 大灰狼聚合 5.11.14 本地 mock 端到端 **18 / 18 PASS**
