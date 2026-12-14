# 竹卷 · Volumen v1.16.0

> 阅读，是一种秩序。

**发布日期**：2026-12-14
**版本类型**：缺陷修复 + 功能重做（次版本号递增）

本次共 **3 项**变更，都是对上一版的实际体验返工：#1 和 #2 在 v1.15.0 已经"实现"过一次，但用户用完反馈不达标，这次是按真实使用感受重做；#3 是一个把"站点改版"误判成原因的老 bug，真正的根因在代码里。

---

## 一、修复：搜索显示「目录规则没抽到任何章节」

这句话把原因指向了「站点改版、选择器失效」，但实测下来，**多数情况下站点根本没改版**。真正的原因是两个叠加的缺陷。

### 根因 ①：目录页地址从来没被用过

Legado 书源里有个 `ruleBookInfo.tocUrl` 字段，专门描述"目录在另一个页面上"。很多书站的详情页（`/book/123.html`）和目录页（`/list/123.html`）是两个地址，书籍信息在详情页、章节列表在目录页。

本项目的 `fetchDetail()` 一直没读这个字段，详情结果里也不返回它。前端 `showDetail` 还并行发了两个请求：

```js
/* 改前 —— 两个请求用的是同一个地址 */
window.folio.sourceDetail(src, book.link)
window.folio.sourceToc(src, book.link)
```

两个都用详情页地址。于是目录页分离的站点，拿详情页 HTML 去套目录规则，**必然抽到 0 条**，然后弹出那句"多半是这个站改版了"。

现在 `fetchDetail()` 会解析 `tocUrl` 并返回：

```js
let tocUrl = '';
try {
  const t = String(rule.tocUrl || '').trim();
  if (t) tocUrl = X.pick(body, t, base).trim();
} catch (_) { tocUrl = ''; }
if (!tocUrl) tocUrl = bookUrl;
return { /* … */ tocUrl, link: bookUrl };
```

前端改成一次请求拿全（`fetchDetailAndToc`），先解析详情、再拿 `tocUrl` 去取目录：

```js
const detail = await fetchDetail(source, bookUrl);
const tocBase = detail.tocUrl || bookUrl;
toc = await fetchToc(source, tocBase);
```

### 根因 ②：容器节点上取不到 `@href`

真实书源的目录规则极常见这么写：

```json
{ "chapterList": "#list dd", "chapterName": "@text", "chapterUrl": "@href" }
```

`#list dd` 选出来的是 `<dd>` 容器，而 `href` 在它内部的 `<a>` 上。在 `<dd>` 上取 `@href` 得到空串，于是所有章节的链接都是空、被过滤掉，最后又是 0 章。

`fetchToc()` 里加了回落：标题取不到就试 `a@text`，链接取不到就试 `a@href` 或 `a@src`。

同时补了三处健壮性：目录规则为空时按常见容器兜底（`#list dd` / `.listmain dd` / `#chapterlist li` 等 9 种）、支持 `nextTocUrl` 分页（上限 30 页防跑飞）、章节标题做轻量清洗。

**实测（本地夹具，详情页与目录页分离）**：

```
旧路径（详情页地址当目录）抽到 0 章  ← 复现用户报错
新路径 tocBase = https://t.com/list/1.html → 3 章
容器节点 @href 回落到内部 <a> → 3 章
```

---

## 二、重做：一键制作书源

v1.15.0 的这个功能有一个**根本性错误**：它把内部的纯 CSS 选择器直接写进了 Legado 字段。

```json
"ruleSearch": { "bookList": ".result-item", "name": "a@text" }
```

`.result-item` 是标准 CSS，本项目自己的解析器认识；但 Legado 用的是 Jsoup 默认语法的**三段式** `类型.名称.位置@字段`。把 `.result-item` 写进 Legado 字段的结果是：**能导入、搜不到**——因为 Legado 会把它当成一个叫 `.result-item` 的标签名去找。

### 现在的做法

新增 `legadoize()`，把每条规则翻成 Legado 默认语法，翻不了的用 `@css:` 显式保底：

| 内部选择器 | 导出结果 | 说明 |
|---|---|---|
| `.result-item` | `class.result-item` | 纯 class |
| `#content` | `id.content` | 纯 id |
| `h1` | `tag.h1` | 纯标签 |
| `a@href` | `tag.a@href` | 标签 + 字段 |
| `dl dd` | `tag.dl@tag.dd` | 多层次，`@` 连接 |
| `img@src` | `tag.img@src` | — |
| `h2.entry-title` | `@css:h2.entry-title` | 复合段无对应写法，退回显式 CSS |
| `text.查看目录` | `text.查看目录` | Legado 原生段名，原样放行 |

转换过程有几个坑是实测踩出来的：

- `[\w-]+` 要求至少 2 字符，会把单字母标签 `a` / `p` / `b` / `i` 全判成"转换失败"，改成 `[\w-]*`
- `h2.entry-title` 同时满足「tag.class」和「纯标签」两个模式，若不显式拦下会被放宽成 `class.entry-title`（丢掉标签约束），语义出错
- `text.查看目录@href` 这类 Legado 原生写法要原样放行，否则会被包成 `@css:text.查看目录@href`
- 规则自带的 `@字段` 要先摘掉再重新拼，否则产出一 `@css:a@href@href` 这种重复尾巴

### 目录入口自动发现

很多站点的详情页里没有章节列表，只有一个「查看目录」或「开始阅读」的链接。新增 `findTocLink()`：先按文本匹配（`开始阅读` / `查看目录` / `目录` / `章节目录` 等 10 个词），文本对不上时按 URL 形态兜底（`/list/123`、`/book/123/`、`/index/123`）。找到后跟随抓取，再从那个页面的结构反推 `ruleBookInfo.tocUrl` 该怎么写：

```js
function tocLinkSelector(html, absHref) {
  const id = (attrs.id || '').trim();
  if (id) return 'id.' + id + '@href';
  const cls = …第一个 class…;
  if (cls) return 'class.' + cls + '@tag.a@href';
  const txt = …链接文本（≤12 字）…;
  if (txt) return 'text.' + txt + '@href';
  return '';
}
```

### 同时补上：本地解析器支持 `text.` 段

生成的规则里会出现 `text.查看目录@href`。如果本项目自己读不了这个写法，就会出现「导出的源自己都用不了」——导入后详情页拿不到目录地址，报的正是第一部分那个错。

所以给内部抽取器补了 `:contains()` 伪类（`lib/html.js`），并在 `legadoSel()` 里把 `text.xxx` 映射过去。顺手修了 `splitSelector` 的一个老问题：括号内带空格的选择器（`a:contains(查看 目录)`）会被从中间劈开，现在整对括号一起吞掉。

**实测导出结果**（`complete: true`，七步全 OK）：

```json
"ruleSearch":  { "bookList": "class.book-item", "name": "tag.a@text", "bookUrl": "tag.a@href" },
"ruleBookInfo":{ "name": "tag.h1@text", "tocUrl": "text.查看目录@href" },
"ruleToc":     { "chapterList": "class.listmain@tag.dd", "chapterName": "@text", "chapterUrl": "@href" },
"ruleContent": { "content": "id.content@html" }
```

往返验证：把导出的 `class.result-item` / `class.title@tag.a@text` / `tag.a@href` 喂回本项目解析器，正确抽出 2 条结果（书名 + 链接 + 作者）。

功能形态不变，仍是「功能管理」下的二级菜单，带「导出 .json」和「直接导入」两个按钮。

---

## 三、重做：有声书波纹图

用户的原话是「重新调整波纹图样式，根据分析播放音频的声音大小实现跳动动画，同时修复当前依旧根据播放进度展示的 BUG」。后半句是关键——上一版改过一轮，但观感仍然是「一张静态图在随进度扫」。

### 根因：基准是伪随机数

`barValue()` 的高度基准是 `peaks`，而 `peaks` 在没有真实解码波形时来自：

```js
function fakePeaks(seed, n) { /* 用书名的哈希当种子生成一串随机数 */ }
```

**这串数和声音毫无关系。** 上一版的公式是「伪随机骨架 × 整体增益 + 频谱纹理(0.16) + 播放头强调(0.34)」，频谱权重很小，所以高度变化的节奏其实是假的。而真正随播放位置变的只有颜色切分（已播/未播分色），视觉上就成了「静态图在扫描」。

另外还有一处：播放头附近给了一档高度抬升。这是唯一能让高度随 `currentTime` 变化的东西——只要它在，拖动进度条时柱子群就会整片移动。

### 现在的做法

**高度 100% 由实时频谱决定，播放头完全不参与高度。**

```js
function barValue(i, n, peaks, playedIdx, liveOn) {
  if (!liveOn || !wave.live) return peaks[i];   // 无音频时退回静态骨架

  const lv = wave.live[fi];                     // 1:1 映射到频谱 bin
  const agc = Math.max(0.04, wave.agc || 0);    // 自动增益参考
  let norm = lv / agc;
  norm *= 1 + 0.55 * t;                         // 高频补偿
  const spec = Math.min(1, Math.pow(norm, 0.78));

  let v = (0.06 + spec * 0.86) * (0.94 + 0.06 * base) + env * 0.10;
  /* 播放头不再参与高度 —— 进度由分色和亮线表达 */
  return Math.min(1, Math.max(0.02, v));
}
```

配套调了三处：

- **`smoothingTimeConstant` 0.72 → 0.52**。0.72 是浏览器默认值，时间常数偏大，频谱数据滞后 3~4 帧，人声已经出声了柱子还慢半拍
- **逐 bin 平滑改为快起慢落**：上升 0.88、下降 0.26（原来统一 0.55，起落一样慢，像被水托着飘上去）
- **新增自动增益 `wave.agc`**：有声书人声的 FFT 归一化幅度只有 0.08~0.35，直接画出来是一条矮毛毛虫。跟一个快升慢降（0.18 / 0.006）的参考峰值做归一化，气声、重音、停顿之间的相对高低才拉得开

静态骨架 `peaks` 只保留 ±6% 的塑形权重，因为它是伪随机数，权重再高就又回到"假跳动"。

### 验证

不依赖真实音频，直接驱动 `AB._barValue` 取真值：

```
A 进度无关：平均高度 spread=0        min=0.4444 max=0.4444
B 随声音变化：quiet=0.1849 < normal=0.4444 < loud=0.6794（增益 2.674）
C 逐柱不随进度：maxDiff=0
D 形状由频谱决定：shapeDiff=0.6613
E 静默退回骨架：maxDiff=0
```

`spread=0` 和 `maxDiff=0` 说明高度已和播放进度**完全解耦**；`quiet → normal → loud` 单调递增 2.67 倍，说明它真的在跟着声音大小走。

---

## 四、验证与打包

- 全量冒烟回归 **166 条全 PASS**（v1.15.0 基线 161 条，本版新增 5 条：#1 三段式校验、`tocUrl` 产出、#2 波纹三项）
- 目录规则诊断 14 项全 PASS（本地夹具，覆盖详情/目录分离、容器节点回落、空规则兜底）
- 打包产物不含任何测试数据

## 五、升级说明

- 存档、书源、替换规则、听书进度全部沿用，无需迁移
- **已导入的书源无需重新导入**。若之前某些书源报「没抽到章节」，本版升级后大概率直接可用（目录页地址现在会被正确读取）
- 一键制作书源的导出格式变成 Legado 三段式。如果你把 v1.15.0 导出的 `.json` 手工导入过其他阅读器且搜不到，用本版重新导一次即可
