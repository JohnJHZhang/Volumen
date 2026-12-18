# 竹卷 · Volumen v1.18.0

> 阅读，是一种秩序。

**发布日期**：2026-12-18
**版本类型**：功能新增 + 体验优化（次版本号递增）

本次在书源管理上补了三件日常最费手的事：**批量启用 / 停用**、**书源置顶**，以及**在线搜索可只挑一个书源**；同时把「登录验证」从「只会发 HTTP 请求」升级为**真正执行 Legado 登录脚本**，脚本书源（例如大灰狼聚合）第一次能走到服务端并拿到服务端原话。

---

## 一、新增：书源批量启用 / 停用

书源列表一直是「一行一个开关」：500 个书源里想关掉某 30 个，只能点 30 次。本版把批量动作补齐：

- 勾选若干书源后，工具栏按**所选状态**自动出现对应按钮：
  - **批量启用**：仅当所选里有「已停用」的源时出现
  - **批量停用**：仅当所选里有「已启用」的源时出现
  - **批量置顶 / 取消置顶**：同理，只在有意义时出现
- 按钮文案带数量（`批量停用 (3)`），与原有的「删除所选 (n)」同一套显隐规则；
- 操作后立刻 `saveNow()` 落盘并清在线缓存（避免旧检索结果仍来自已停用源）。

## 二、新增：书源置顶

- 每行多了一个图钉按钮（`data-pin`），点一下置顶 / 取消置顶；
- 置顶行左侧有强调色竖条、标题旁有「置顶」chip，图钉在置顶态点亮；
- 排序规则 `sortByPinned`：置顶项永远在最前，置顶内部按**置顶时间倒序**（后置顶的在上），未置顶项保持原顺序（稳定排序，不改变用户已有次序）；
- 同一套排序同时作用于**书源列表**与**在线搜索的书源池**，两处顺序一致；
- `pinned` / `pinnedAt` 随索引落盘，重启后仍在。

## 三、新增：搜索模块在线书源「单源」下拉

搜索模块顶部在线检索栏新增书源下拉（`#osSource`）：

- 默认「全部启用书源」，下面列出每个启用源，**置顶项带 ★**；
- 选中某个源后：设置写入 `settings.onlineSource`（跨会话保留），计数文案变为「仅搜『书名』」，本轮检索只跑这一个源；
- 切换即清在线缓存并立刻重搜当前关键词；
- 选中的源若被停用或删除，自动回退到「全部启用书源」，不会卡在一个不存在的范围上。

## 四、优化：书源登录验证 —— 真正执行 Legado 登录脚本

### 旧版为什么必然失败

v1.17.3 及以前，「登录验证」只会两件事：

- **Cookie 模式**：把 `Cookie` 头塞进请求，抓首页用关键词猜有没有登录；
- **账号密码模式**：把 `source.login.url` 当普通 URL 发 POST。

这对**把登录写成 JS 脚本**的书源完全无效 —— 以「大灰狼聚合5.11.14」为例：`loginUrl` 是 61712 字符的脚本（`function login(flag)` / `checkStatus()` / `logout()`），账号密码字段名是从 `loginUi` 读的「邮箱 / 密码」而不是 `username / password`，公共函数还放在 32033 字符的 `jsLib` 里。旧版压根没执行脚本，用户点验证只会得到一句笼统的「登录失败」。

### 本版怎么做的

新增 `lib/legado-worker.js`（独立 worker 线程执行脚本）+ `lib/legado-runtime.js`（主进程侧封装与结论收敛）：

1. **识别**：`isScriptLogin` 判定 `login.url` 不是 `http(s)://` 且长度 > 200 或含 `function xxx` / `source.` / `cookie.` / `java.` → 走脚本路径；
2. **字段映射**：`parseLoginUi` 解析 `loginUi`（JSON 字符串或数组）→ `pickCredFields` 挑出账号框与密码框 → `buildLoginResult` 按**字段名**构造 `result`（如 `{"邮箱":"…","密码":"…"}`），脚本里 `result['邮箱']` 拿到的就是用户输入；
3. **沙箱执行**：vm 上下文只注入 Legado 约定的宿主对象（`java` / `cookie` / `source` / `cache` / `Packages` / `JavaImporter`），没有 `require` / `process` / `fs`；
4. **同步 `java.ajax`**：Legado 脚本是同步写法（`JSON.parse(java.ajax(url, options))`），Node 没有同步 HTTP —— 在 worker 里再起一个嵌套 worker 发请求，用 `SharedArrayBuffer` + `Atomics.wait` 等结果，主进程与界面全程不卡；支持 `url,{options}` 形式（`indexOf(',{')` 才拆）、自动补 UA、有 body 无 `Content-Type` 时补 `application/json`、按响应 `charset` 解码（gbk → gb18030）；
5. **执行顺序**：`jsLib` 预载（8s）→ `loginUrl` 加载（8s）→ `login(true)`（30s）→ 再跑一遍 `checkStatus()`；`logout` / `check` 动作按需；
6. **结论收敛**（`normalize`）：
   - 阶段报错 → 失败，原因 = 阶段错误；
   - `loginInfo` 里出现「密钥」或 cookie 拿到 `qttoken` → 成功，带 token / cookie；
   - toast 出现成功提示 → 成功；
   - 否则失败，原因**优先取 `login` 阶段自己吐的提示**（服务端原话），而不是 `checkStatus` 的「未找到密钥」——那是后果不是原因。
7. **界面**：脚本书源打开登录面板时自动隐藏「Cookie / 账号密码」切换、按 `loginUi` 字段名给输入框占位符（如「邮箱（书源登录表单字段）」）、失败时把服务端原话显示在面板里的红色提示框（`#loginMsg`），并持久化到 `s.auth.reason / messages`，重开面板还能看到；脚本书源误用 Cookie 模式会被引导改用账号密码。
8. **导入补齐**：`normalizeSource` 保留 `jsLib` 与 `loginUi`；重新导入同一份书源文件时，旧条目缺的 `jsLib` / `login.ui` 会被补上（`healed` 计数）。

### 真实书源实测（大灰狼聚合5.11.14）

用用户提供的书源文件与账号实测：

```
jsLib 预载        ok    32033 字符
loginUrl 加载     ok    61712 字符
login(true)       ok    1325 ms
checkStatus()     ok    1226 ms
结论：登录未通过，服务端原话 = 「多次登录失败，请2小时后重试！」
```

脚本四个阶段全部执行成功（说明运行时链路已打通，请求确实打到了 `https://v5.langge.uk/login_api`，请求体带 `register_email` / `password`），但**服务端拒绝了该账号**：

- 此前首次实测返回的是「登录校验失败！请检查密码是否正确」；
- 连续多次尝试后服务端改为「多次登录失败，请2小时后重试！」（限流）。

即：**本版解决的是「软件根本没有执行登录脚本」的问题**，现在软件会真正跑脚本并把服务端原话如实呈现；至于该账号/密码本身能否登录成功，取决于服务端 —— 当前服务端明确拒绝，需要等限流解除后或向书源作者确认凭据。这一点在交付时如实说明，不把它包装成「修好了就能登录」。

---

## 五、顺手修掉的一处基线缺陷

`LIB.render()` 在任意视图下都会无条件改写顶栏标题 `#viewTitle`。当在线搜索、补目录这类异步流程在用户已切到书源 / 设置 / 首页之后回调 `LIB.render()` 时，会把书源二级页（如「替换和净化规则」）刚设好的标题覆盖成「书架」。现在标题与副标题只在书目类视图（书架 / 收藏 / 最近 / 有声书 / 漫画 / 搜索）写入，其它视图跳过。此前冒烟里的 `v1.15.0 cleanup: hub card opens its own sub page` 用例在基线上即失败（标题显示「书架」），本版起恢复通过。

---

## 六、验证

- `scripts/verify-1.18.0.js`：**60 项全 PASS** —— 置顶排序与批量操作、Legado 运行时（识别 / 字段映射 / 成功与失败收敛 / 阶段报错 / cookie 模式引导）、本地 mock HTTP 服务端 + 真脚本端到端（登录成功带 token、请求体字段、checkStatus、失败取服务端原话）、真实大灰狼文件结构解析、单源下拉源码断言、19 个新词条 × 5 语言、版本号；
- 冒烟测试：**209 条全 PASS**（v1.17.3 基线 195 + 新增 14 条 v1.18.0 断言：批量启停按钮按需出现 / 真改 enabled 并落盘 / 行内置顶排序与标记 / 批量置顶 / pinned 落盘重读 / 批量取消置顶 / 单源下拉选项与 ★ / 单源落库与生效池收窄 / 停用回退 / 脚本登录拿 token / 失败带服务端原话 / cookie 模式引导 / 登录面板字段占位符与失败提示 / 新词条五语齐全），并修正了 1 条过时的版本号断言；
- 真实书源：大灰狼聚合5.11.14 四阶段全执行，服务端返回「多次登录失败，请2小时后重试！」（见第四节）。

---

## 七、涉及文件

| 文件 | 改动 |
| --- | --- |
| `lib/legado-worker.js` | **新建**：Legado 登录脚本执行器（vm 沙箱、宿主对象、嵌套 worker 同步 HTTP、cookie 罐、阶段与 toast 收集） |
| `lib/legado-runtime.js` | **新建**：`isScriptLogin` / `parseLoginUi` / `pickCredFields` / `buildLoginResult` / `runScript` / `normalize` / `runLegadoLogin` |
| `lib/source-engine.js` | `normalizeSource` 保留 `jsLib` 与 `loginUi`；`verifyLogin` 对脚本书源走 `runLegadoLogin`，cookie 模式返回 `needsAccount` 引导 |
| `src/js/sources.js` | 批量启停 / 置顶 / 取消置顶按钮与行内图钉、`sortByPinned`、`onlinePool` 同序；`#osSource` 单源下拉（`onlineSourceId` / `onlineActivePool` / `fillOnlineSourceSelect` / `syncOnlineSwitch` / `bindOnlineSwitch`）、`searchOnline` 按 `settings.onlineSource` 收窄；登录面板脚本登录适配与 `#loginMsg` |
| `src/js/library.js` | `LIB.render` 只在书目类视图写 `#viewTitle` / `#viewMeta` |
| `src/js/icons.js` | 新增 `pin` 图标 |
| `src/index.html` | 四个批量按钮、`#osSource` 下拉、`#loginMsg` 提示框、版本号 1.18.0 |
| `src/css/app.css` | `.src-login-msg`、`.src-row.pinned` 及竖条、`.pin-btn.on`、`.os-src` |
| `src/js/i18n.js` | 5 套语言各新增 19 个词条（批量动作、置顶、登录字段占位、单源搜索） |
| `scripts/verify-1.18.0.js` | **新建**：60 项功能验证 |
| `.devtools/smoke.js` | 新增 14 条 v1.18.0 断言，修正版本号断言（195 → 209） |
| `package.json` / `src/index.html` / `src/js/app.js` / `README.md` | 版本号 1.17.3 → 1.18.0 |
| `RELEASE-v1.18.0.md` / `CHANGELOG.md` / `README.md` | 本版说明与变更速览 |

---

## 八、升级说明

- 直接覆盖安装即可，书库、进度、书签、书源、设置全部保留；
- 已有书源的 `pinned` / `pinnedAt` 不存在时按「未置顶」处理，排序行为与旧版一致；
- 旧版导入的书源若缺 `jsLib` / `login.ui`，**重新导入同一份书源文件**即可补齐（不会重复入库）；
- 在线搜索默认仍为「全部启用书源」，只有手动在下拉里选了某个源才收窄范围。

---

## 九、安装包

| 平台 | 文件 |
| --- | --- |
| macOS（Intel） | `Volumen-1.18.0-mac-x64.dmg` |
| macOS（Apple Silicon） | `Volumen-1.18.0-mac-arm64.dmg` |
| Windows（64 位） | `Volumen-1.18.0-win-x64.exe` |

安装包**不含任何测试数据**，安装后是干净的书库。
