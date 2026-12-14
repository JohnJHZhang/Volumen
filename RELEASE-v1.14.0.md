# 竹卷 · Volumen v1.14.0

> 阅读，是一种秩序。

**发布日期**：2026-12-14
**版本类型**：功能新增 + 缺陷修复（次版本号递增）

本次共 **3 项**变更：让**壁纸能被真正删掉**、给软件加上**版本更新检测**并在升级后清理旧缓存、把**测试数据彻底隔离出真实书库**。

---

## 一、修复：壁纸删不掉、也管不了

### 之前的做法

壁纸文件名由 `hashId(文件大小 +':'+ 当前毫秒)` 生成——**每次导入必然是一个新文件名**。导入后 `settings.wallpaper.rel` 指向最新那张，但**旧的那张没有任何引用，也没有任何入口能删它**。

于是换过几次壁纸的机器上，`library/wallpapers/` 里静静躺着几十上百个文件。开发机上实测攒了 **117 个文件 / 12.1 MB**。

更麻烦的是「存储与缓存」里那张壁纸卡片：`CACHE_KINDS` 里压根没有 `wallpapers` 这个分区，它既**不可点**、也不显示「可清理」，只孤零零地报一个数字。用户在截图里圈出来的就是它。

### 现在的做法

三道改动，缺一不可：

**1. 写入即回收旧图**

`saveWallpaper()` 写完新文件后立刻调 `pruneWallpapers(rel)`，扫一遍目录、除当前这张以外全部删掉。这意味着**壁纸目录恒定只有 1 个文件**，不管换过多少次。历史遗留的堆积也在第一次导入时被顺手清干净。

**2. 壁纸分区可清理**

`CACHE_KINDS` 增加 `wallpapers` 映射，`refreshCache()` 的可清理白名单从 `tmp / comics / avatars` 扩到含 `wallpapers`。卡片右上角出现提示圆点、边框在悬停时亮起、指针变成手型，副标题补上「· 可清理」。

同时修正了一个附带问题：**0 字节的卡片不再显示为可点**——点了也是白点，却给用户「这里能清」的错觉。

**3. 清理后同步重置设置**

清掉壁纸分区时必须一并把 `settings.wallpaper` 归零，否则设置还指着一个已经不存在的文件：缩略图空白，「移除壁纸」按钮却还是可用态，看着像坏了。`cache:clear` 现在返回 `wallCleared` 标志，前端据此重置主题并刷新壁纸 UI。

**4. 「移除壁纸」真的删文件**

原来这个按钮只重置设置，文件原地不动——看起来删了，磁盘一点没少。现在走新的 `wallpaper:remove` IPC，真正回收空间，并在提示里报出释放了多少字节。

> 验证：连续导入 4 次，目录里始终只有 **1 个文件 / 70 B**；清理分区释放 70 B 后目录归零；「移除壁纸」后文件数从 1 降到 0、设置的 `rel` 变为空串。

---

## 二、新增：版本更新检测

### 为什么网络请求必须放主进程

渲染进程的 CSP 是 `connect-src 'self' folio-file:` —— `api.github.com` 不在白名单里，页内 `fetch` 必然被拦。

所以检测逻辑全部写在主进程，用 `net.fetch`（Electron 的网络栈）请求，`ipcMain.handle('update:check')` 暴露给渲染层。`net.fetch` 自动继承系统代理设置，公司网络或代理环境下也能通。

### 检测逻辑

请求 `https://api.github.com/repos/JohnJHZhang/Volumen/releases/latest`，取 `tag_name` 去掉 `v` 前缀与本地版本做**语义化比较**（逐段按数字比，缺失段补 0，兼容 `v1.14.0` / `1.10.0` 这类多位数段）。

按平台自动挑选下载项：macOS 优先 `arm64.dmg`，Windows 找 `Setup.exe`，都没有则回落到资产列表第一项。

三个工程上的克制：

- **30 分钟内存缓存**。反复点「检查更新」不该打爆 GitHub 未授权限额（60 次/小时/IP）。带 `force` 参数才绕过缓存，手动点击走这条路。
- **启动后延后 2.6 秒**才发请求。冷启动瞬间要并行做书库加载、字体加载、首页统计，这时候再挤一个网络请求会拖慢首屏。用户感知不到少这 2 秒，但一定感知得到冷启动变慢。
- **`update:open` 只放行 `github.com` 与 `objects.githubusercontent.com`**。这是安全边界：外部链接一旦不校验域名，任何能改到设置的地方都能诱导用户打开任意地址。

### 界面表现

**侧栏版本号**从只读 `<span>` 改成 `<button>`：平时是灰色的静态标签；有新版时变成**强调色底 + 白字 + 呼吸光晕**，文案从 `v1.14.0` 变成 `v1.14.0 → v1.15.0`，鼠标移上去有 tooltip，点一下直接去下载页。（用 `<button>` 而不是给 `<span>` 绑 click，是为了键盘可达。）

**「关于」页**新增「软件更新」一行，状态文案覆盖五种情形：检查中 / 从未检查 / 发现新版（附「前往下载」）/ 已是最新 / 检查失败（细分请求过频、仓库无正式版本、网络错误）。

**「启动时自动检查」开关**放在下方，可以关掉。关掉后只有手动点「检查更新」时才联网。

### 升级后清理旧缓存

「覆盖安装后本地缓存数据不清」有两层含义，这是第二层：应用从来没清理过 Electron 自己的 HTTP Cache / Code Cache。

版本一升级，`src/` 里的 js、css、字体全变了，而 Chromium 的磁盘缓存还留着上一版的副本——表现就是**装了新版，界面还是旧的**，用户只能手动删 Application Support 才能好。

现在用 `userData/.version` 标记文件判断是否换过版本：只在版本号真的变了时调用一次 `clearCache()` + `clearCodeCaches()`，同版本重启不动缓存（不影响启动速度）。**只清 cache，不碰 localStorage / IndexedDB / 书库。**

> 验证：真实请求 GitHub 返回 `latest=1.13.0`、`hasUpdate=false`；按平台正确挑出 `Volumen-1.13.0-arm64.dmg`；伪造「有新版」后徽标变 `v1.13.0 → v9.9.9` 且 `cursor:pointer`；`https://evil.example.com/x.dmg` 与 `javascript:alert(1)` 均被拦为 `{ ok:false, error:'blocked' }`。

---

## 三、修复：客户端不该带着测试数据

### 真正的根因不是打包

`build.files` 白名单一直只有 `main.js` / `preload.js` / `lib/**/*` / `src/**/*` / `assets/**/*` / `package.json` —— 解包 asar 核对过，里面**没有任何 fixture**。

真正的污染源是：`FOLIO_SMOKE` / `FOLIO_RENDER` 跑的是**真实的 main.js**，`appRoot` 指向真实的 `Application Support/Volumen/library`。于是每次截图、每次回归都在往真实书库里塞测试书、测试壁纸、测试音频，跑完不清理就永久留下。覆盖安装当然清不掉它们——那本来就在用户的资料目录里。

### 改法

在 `store.init(appRoot)` **之前**判断是否处于测试模式，把 `userData` 整个切到 `os.tmpdir()/volumen-test-<pid>`。位置很关键：`store.init` 一旦拿着旧路径初始化完，后面改 `setPath` 就没用了。

```js
const TESTING = !app.isPackaged
  && (process.env.FOLIO_SMOKE === '1' || process.env.FOLIO_RENDER === '1');
if (TESTING) {
  const sandbox = path.join(os.tmpdir(), 'volumen-test-' + process.pid);
  fs.mkdirSync(sandbox, { recursive: true });
  app.setPath('userData', sandbox);
}
const appRoot = path.join(app.getPath('userData'), 'library');
```

另外，`whenReady` 里那两个测试入口加上 `!app.isPackaged` 前置条件。打包版里 `.devtools` 根本不存在，`require` 会抛 `MODULE_NOT_FOUND`；正式版也不该保留任何测试入口。

由于沙箱目录每次进程号不同，跑完就留在 tmp 里由系统回收，**不会再有一份脏数据沉淀下来**。

> 验证：运行中 `app.getPath('userData')` 为 `/var/folders/.../T/volumen-test-93598`，`sys.dataRoot` 落在其下的 `library`；运行前后真实书库的 `index.json` mtime **完全一致**（1797230685296.8047）。

---

## 验证

专项脚本 `.devtools/verify/smoke-1140.js`，**38 项断言全部通过**。

**#1 壁纸管理（8 项）**
- 连续导入 4 次后目录里只有 1 个文件（70 B）——老实现会留 4 个
- 壁纸卡片出现在缓存网格、`data-clearable="1"`、`cursor:pointer`、`::after` 提示点存在
- 清理分区释放 70 B，目录归零，`cache:clear` 返回 `wallCleared=true`
- 「移除壁纸」后文件数 1 → 0、设置里 `rel` 变空串

**#2 版本检测（20 项）**
- 语义化比较四组：`1.14.0>1.13.0`、相等为 0、`v1.14.0>1.13.9` 忽略前缀、`1.10.0>1.9.9` 多维正确
- 真实请求成功，返回带 `latest` / `current` / `hasUpdate`，`pageUrl` 指向 releases，`downloadUrl` 是 `.dmg`
- 徽标文案、`has-update` 类、`BUTTON` 标签、tooltip、回落态全部正确
- 关于页更新区块与两个按钮存在，「前往下载」在有新版时可见且带 URL，状态行文案非空
- 自动检查开关默认开、可关可开、写回设置
- 非法域名被拦

**#3 测试隔离（5 项）**
- `userData` 在 tmp 下、名字带 `volumen-test-` 前缀
- 书库根落在沙箱内
- 真实书库 `index.json` mtime 未变
- 构建白名单不含 `.devtools`、不含 fixture / test

全量回归 `.devtools/smoke.js` **149/149** 通过，无回归。

---

## 下载

| 平台 | 文件 |
| --- | --- |
| macOS（Apple Silicon / Intel） | `Volumen-1.14.0.dmg` |
| Windows（64 位） | `Volumen-1.14.0-Setup.exe` |

## 升级说明

直接覆盖安装即可。设置、书库、书源、阅读进度、播放进度全部保留。

本次没有数据结构变更，无需迁移。`settings.autoCheckUpdate` 缺省视为 `true`，旧配置可直接使用。

装上后首次启动会自动清一次渲染层缓存（因为版本号变了），这是预期行为——它解决的是「装了新版界面还是旧的」。之后再启动不会重复清。

从这一版起，装完可以在「设置 → 关于」看到「软件更新」，侧栏左下角的版本号也会在有新版时亮起来。
