#!/usr/bin/env node
/*
 * v1.18.0 端到端验证
 *
 * 覆盖三件事：
 *   A. 书源批量启用 / 停用 + 置顶（排序、持久化字段、在线池同序）
 *   B. 书源登录验证：Legado 脚本运行时（jsLib 预载、java/cookie/source/cache
 *      宿主、同步 java.ajax、loginUi 字段映射、服务端原话回传）
 *   C. 搜索模块单书源下拉（设置持久化、searchOnline 按 srcId 过滤）
 *   D. 版本号 1.18.0
 *
 * 用法：node scripts/verify-1.18.0.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
const lines = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; lines.push('  PASS  ' + name); }
  else { fail += 1; lines.push('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
function group(title) { lines.push('\n' + title); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ================================================================== */
(async () => {
  const rt = require(path.join(ROOT, 'lib/legado-runtime.js'));
  const eng = require(path.join(ROOT, 'lib/source-engine.js'));

  /* ==================================================================
     A. 置顶排序 / 批量操作（纯函数层）
     ================================================================== */
  group('A. 书源批量启用 / 停用 / 置顶');

  const srcJs = read('src/js/sources.js');
  ok('sortByPinned 存在', /function sortByPinned/.test(srcJs));
  ok('sortByPinned 已导出（SRC.sortByPinned）', /SRC\.sortByPinned\s*=\s*sortByPinned/.test(srcJs));
  ok('渲染列表走置顶排序', /const shown = sortByPinned\(visibleSources\(\)\)/.test(srcJs));
  ok('onlinePool 同样走置顶排序', /return sortByPinned\(sources\(\)\.filter/.test(srcJs));

  /* 复刻排序逻辑做行为验证 */
  function sortByPinned(list) {
    const arr = (list || []).slice();
    arr.sort((a, b) => {
      const pa = !!(a && a.pinned), pb = !!(b && b.pinned);
      if (pa !== pb) return pa ? -1 : 1;
      if (pa && pb) return (Number(b.pinnedAt) || 0) - (Number(a.pinnedAt) || 0);
      return 0;
    });
    return arr;
  }
  const demo = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B', pinned: true, pinnedAt: 100 },
    { id: 'c', name: 'C' },
    { id: 'd', name: 'D', pinned: true, pinnedAt: 200 },
  ];
  const sorted = sortByPinned(demo);
  ok('置顶项排最前', sorted.slice(0, 2).every((x) => x.pinned));
  ok('置顶内部按置顶时间倒序（后置顶在前）', sorted[0].id === 'd' && sorted[1].id === 'b');
  ok('未置顶项保持原顺序', sorted.slice(2).map((x) => x.id).join(',') === 'a,c');

  ok('行内渲染带 pinned class', /src-row[^`]*\$\{s\.pinned \? ' pinned' : ''\}/.test(srcJs));
  ok('行内渲染带置顶按钮 [data-pin]', /data-pin="1"/.test(srcJs));
  ok('行内点击 [data-pin] 切换 pinned', /closest\('\[data-pin\]'\)/.test(srcJs));
  ok('批量启用按钮 #srcEnableSelected', /#srcEnableSelected/.test(srcJs));
  ok('批量停用按钮 #srcDisableSelected', /#srcDisableSelected/.test(srcJs));
  ok('批量置顶按钮 #srcPinSelected', /#srcPinSelected/.test(srcJs));
  ok('批量取消置顶按钮 #srcUnpinSelected', /#srcUnpinSelected/.test(srcJs));
  ok('updateDelBtn 同步批量按钮显隐', /setBtn\('#srcEnableSelected'/.test(srcJs));

  const html = read('src/index.html');
  ok('HTML 工具栏含四个批量按钮',
    /id="srcEnableSelected"/.test(html) && /id="srcDisableSelected"/.test(html) &&
    /id="srcPinSelected"/.test(html) && /id="srcUnpinSelected"/.test(html));
  ok('HTML 工具栏按钮带 i18n', /id="srcEnableSelected"[^>]*data-i18n="src\.enableSelected"/.test(html));

  /* 置顶字段持久化：doImport 里 pinned 不写入初始行（用户主动置顶才加），
     但行数据整体随 index:save 落盘 —— 检查 saveNow 是整份 sources 落盘即可 */
  ok('sources 整份落盘（pinned 随行一起持久化）', /sources: state\.index\.sources/.test(read('src/js/state.js')));

  /* ==================================================================
     B. Legado 脚本登录运行时
     ================================================================== */
  group('B. 登录验证：Legado 脚本运行时');

  ok('isScriptLogin 识别 http 地址为非脚本', rt.isScriptLogin({ login: { url: 'https://a.b/login' } }) === false);
  ok('isScriptLogin 识别长脚本为脚本', rt.isScriptLogin({ login: { url: 'function login(){ return 1 }' } }) === true);

  /* 字段映射：loginUi 的「邮箱 / 密码」 */
  const uiSrc = {
    login: {
      ui: JSON.stringify([
        { name: '邮箱', type: 'text' },
        { name: '密码', type: 'password' },
        { name: '♥登录书源', type: 'button', action: 'login(true)' },
      ]),
    },
  };
  const fields = rt.parseLoginUi(uiSrc);
  ok('parseLoginUi 解析出 3 项（2 输入 + 1 按钮）', fields.length === 3, JSON.stringify(fields));
  const pick = rt.pickCredFields(fields);
  ok('账号字段识别为「邮箱」', pick.userField && pick.userField.name === '邮箱');
  ok('密码字段识别为「密码」', pick.passField && pick.passField.name === '密码');
  const built = rt.buildLoginResult(uiSrc, { username: 'u@x.com', password: 'p' });
  ok('buildLoginResult 用字段名做键（邮箱/密码）',
    built.result['邮箱'] === 'u@x.com' && built.result['密码'] === 'p',
    JSON.stringify(built.result));

  /* 无 loginUi 时兜底成 邮箱/密码 */
  const built2 = rt.buildLoginResult({ login: {} }, { username: 'u', password: 'p' });
  ok('无 loginUi 时兜底键为 邮箱/密码',
    built2.result['邮箱'] === 'u' && built2.result['密码'] === 'p');

  /* normalize：从 worker 输出收敛结论 */
  const srcStub = { name: 'S', url: 'S', login: { url: 'function login(){}', ui: '' } };
  const rawFail = {
    ok: true,
    stages: [
      { name: 'jsLib', ok: true, error: '', toasts: [] },
      { name: 'loginUrl', ok: true, error: '', toasts: [] },
      { name: 'login', ok: true, error: '', toasts: ['\n\n💞正在登录中...', '\n\n💔登录校验失败！请检查密码是否正确'] },
      { name: 'check', ok: true, error: '', toasts: ['\n\n♻️检测中...', '\n检测登录失败\n请求参数中未找到密钥'] },
    ],
    toasts: ['\n\n💞正在登录中...', '\n\n💔登录校验失败！请检查密码是否正确', '\n\n♻️检测中...', '\n检测登录失败\n请求参数中未找到密钥'],
    logs: [],
    cookies: {},
    loginInfo: '{}',
  };
  const nFail = rt.normalize(srcStub, {}, rawFail, 'login');
  ok('登录失败：ok=true 但 loggedIn=false', nFail.ok === true && nFail.loggedIn === false);
  ok('失败原因取服务端原话（登录校验失败！请检查密码是否正确）',
    /登录校验失败！请检查密码是否正确/.test(nFail.reason), nFail.reason);
  ok('不把 check 阶段的「未找到密钥」当失败原因', !/未找到密钥/.test(nFail.reason), nFail.reason);

  /* 成功路径：loginInfo 里带密钥 */
  const rawOk = {
    ok: true,
    stages: [
      { name: 'login', ok: true, error: '', toasts: ['\n\n✅️登录成功'] },
    ],
    toasts: ['\n\n✅️登录成功'],
    logs: [],
    cookies: { 'v5.langge.uk': 'qttoken=abc123;deviceId=d1' },
    loginInfo: JSON.stringify({ 邮箱: 'u@x.com', 密码: 'p', 密钥: 'abc123' }),
  };
  const nOk = rt.normalize(srcStub, {}, rawOk, 'login');
  ok('登录成功：loggedIn=true 且带出 token', nOk.loggedIn === true && nOk.token === 'abc123');
  ok('成功时 cookie 里有 qttoken', /qttoken=abc123/.test(nOk.cookie));

  /* 脚本阶段报错 */
  const rawErr = {
    ok: true,
    stages: [{ name: 'login', ok: false, error: 'ReferenceError: host is not defined', toasts: [] }],
    toasts: [], logs: [], cookies: {}, loginInfo: '{}',
  };
  const nErr = rt.normalize(srcStub, {}, rawErr, 'login');
  ok('脚本阶段报错时明确报「登录脚本报错」', /登录脚本报错/.test(nErr.reason) && nErr.loggedIn === false, nErr.reason);

  /* cookie 模式对脚本登录书源的提示 */
  const srcScript = {
    name: 'S', url: 'S',
    login: { url: 'function login(){ return 1 }', ui: uiSrc.login.ui },
  };
  const cookieResp = await eng.verifyLogin(srcScript, { mode: 'cookie', cookie: 'a=b' });
  ok('脚本登录书源 + cookie 模式：提示改用账号密码',
    cookieResp.ok === true && cookieResp.loggedIn === false && cookieResp.needsAccount === true,
    cookieResp.reason);

  /* 真脚本 + 本地 mock 服务器：完整走通 login(true) → 登录成功 */
  group('B2. 真脚本端到端（本地 mock 服务端）');

  let lastBody = null;
  const server = http.createServer((req, res) => {
    if (req.url === '/login_api') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        lastBody = body;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, key: 'mock-token-xyz' }));
      });
      return;
    }
    if (req.url === '/user_api') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 1, email: 'u@x.com', nickname: 'tester', user_key: 'mock-token-xyz',
        register_time: 1700000000, last_read_time: 1700000000, day_read_count: 1,
        all_read_count: 1, device: '{}', is_banned: 0, vip_end_time: 0, vip_level: 1,
      }));
      return;
    }
    res.writeHead(404); res.end('nf');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;

  const mockScript = `
    var host = ['${base}'];
    function getArguments(open_argument, key) {
      try { open_argument = JSON.parse(open_argument); }
      catch (e) { open_argument = { server: host[0] }; }
      return key ? open_argument[key] : open_argument;
    }
    function setArgument(key, value) {
      var v = getArguments(source.getVariable(), '');
      v[key] = value; source.setVariable(JSON.stringify(v)); return JSON.stringify(v);
    }
    function getArgument(key) { return getArguments(source.getVariable(), '')[key]; }
    function putLoginInfo(info) { try { java.androidId(); return source.putLoginInfo(info); } catch (e) { return source.putLoginInfo(info); } }
    function login(flag) {
      var base_url = getArgument('server') || host[0];
      var email = String(result['邮箱'] || '').trim();
      var password = String(result['密码'] || '').trim();
      if (flag && (!email || !password)) { java.toast('\\n\\n⛔️请先填写邮箱和密码'); return; }
      var options = JSON.stringify({ method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ register_email: email, password: password }) });
      var data = JSON.parse(java.ajax(base_url + '/login_api,' + options));
      if (data.code == 0) {
        java.toast('\\n\\n✅️登录成功');
        cookie.setCookie(base_url, 'qttoken=' + data.key + ';deviceId=dev1');
        result['密钥'] = data.key;
        setArgument('qttoken', data.key);
        putLoginInfo(JSON.stringify(result));
      } else {
        java.toast('\\n\\n💔' + (data.msg || '登录失败，请重试！'));
      }
    }
    function checkStatus() {
      var base_url = getArgument('server') || host[0];
      var res = java.ajax(base_url + '/user_api,{"method":"POST","headers":{"cookie":"' + cookie.getCookie(base_url) + '"}}');
      var j = JSON.parse(res);
      if (j.id != undefined) { result['邮箱'] = j.email; putLoginInfo(JSON.stringify(result)); java.toast('\\n\\n✅已登录：' + j.nickname); }
      else { java.toast('\\n检测登录失败\\n' + j.msg); }
    }
  `;
  const mockSrc = {
    name: 'Mock', url: 'Mock', jsLib: '',
    login: {
      url: mockScript,
      ui: JSON.stringify([{ name: '邮箱', type: 'text' }, { name: '密码', type: 'password' }]),
    },
  };

  const run = await rt.runLegadoLogin(mockSrc, { mode: 'account', username: 'u@x.com', password: 'p' }, { action: 'login' });
  ok('mock 登录成功：loggedIn=true', run.loggedIn === true, JSON.stringify({ r: run.reason, m: run.messages }));
  ok('mock 登录成功：拿到 token', run.token === 'mock-token-xyz', run.token);
  ok('mock 登录成功：cookie 带 qttoken', /qttoken=mock-token-xyz/.test(run.cookie), run.cookie);
  ok('请求体用 loginUi 字段名（register_email/password）',
    lastBody && /"register_email":"u@x\.com"/.test(lastBody) && /"password":"p"/.test(lastBody), lastBody);
  ok('checkStatus 也执行了（结果里有已登录提示）',
    run.messages.some((m) => /已登录：tester/.test(m)), JSON.stringify(run.messages));

  /* 失败路径：服务端返回 code:-1 */
  const failScript = mockScript.replace(
    /res\.end\(JSON\.stringify\(\{ code: 0, key: 'mock-token-xyz' \}\)\);/,
    "res.end(JSON.stringify({ code: -1, msg: '登录校验失败！请检查密码是否正确' }));"
  );
  /* 直接改 server 的行为更简单：换一个端口再起一个 */
  server.close();
  const server2 = http.createServer((req, res) => {
    if (req.url === '/login_api') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: -1, msg: '登录校验失败！请检查密码是否正确' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: -1, msg: '请求参数中未找到密钥' }));
  });
  await new Promise((r) => server2.listen(0, '127.0.0.1', r));
  const base2 = 'http://127.0.0.1:' + server2.address().port;
  const failSrc = {
    name: 'MockFail', url: 'MockFail', jsLib: '',
    login: { url: mockScript.replace("var host = ['" + base + "'];", "var host = ['" + base2 + "'];"), ui: mockSrc.login.ui },
  };
  const runFail = await rt.runLegadoLogin(failSrc, { mode: 'account', username: 'u@x.com', password: 'bad' }, { action: 'login' });
  ok('mock 登录失败：loggedIn=false', runFail.loggedIn === false);
  ok('mock 登录失败：原因取服务端原话',
    runFail.reason === '登录校验失败！请检查密码是否正确', runFail.reason);
  ok('mock 登录失败：不把 checkStatus 的后果当原因', !/未找到密钥/.test(runFail.reason), runFail.reason);
  server2.close();

  /* 真实书源文件（若存在）：只验结构解析，不联网 */
  const realPath = '/Users/JohnJHZhang/Downloads/001.Media files/Document/Novel File/书源/大灰狼/大灰狼聚合5.11.14(vip完全版).json';
  if (fs.existsSync(realPath)) {
    const real = JSON.parse(fs.readFileSync(realPath, 'utf8'))[0];
    const list = eng.normalizeSource(JSON.stringify([real]));
    ok('大灰狼书源：normalizeSource 保留 jsLib', !!(list[0] && list[0].jsLib), String(list[0] && (list[0].jsLib || '').length));
    ok('大灰狼书源：识别为脚本登录', rt.isScriptLogin(list[0]) === true);
    ok('大灰狼书源：loginUi 解析出 邮箱/密码',
      (() => {
        const f = rt.parseLoginUi(list[0]);
        const p = rt.pickCredFields(f);
        return f.length > 0 && p.userField && p.userField.name === '邮箱' && p.passField && p.passField.name === '密码';
      })());
    ok('大灰狼书源：loginUrl 长度 > 50000（确认是脚本不是网址）',
      String(list[0].login.url || '').length > 50000);
  } else {
    lines.push('  SKIP  真实书源文件不在本机（' + realPath + '）');
  }

  /* ==================================================================
     C. 搜索模块单书源下拉
     ================================================================== */
  group('C. 搜索模块：单书源下拉');

  ok('HTML 含 #osSource 下拉', /id="osSource"/.test(html));
  ok('下拉带「书源」标签', /search\.onlineSource/.test(html));
  ok('onlineSourceId 存在且已导出', /SRC\.onlineSourceId\s*=\s*onlineSourceId/.test(srcJs));
  ok('onlineActivePool 存在且已导出', /SRC\.onlineActivePool\s*=\s*onlineActivePool/.test(srcJs));
  ok('fillOnlineSourceSelect 存在', /function fillOnlineSourceSelect/.test(srcJs));
  ok('syncOnlineSwitch 里灌下拉', /fillOnlineSourceSelect\(\);/.test(srcJs));
  ok('切换书源写 settings.onlineSource', /S\.state\.settings\.onlineSource\s*=\s*id/.test(srcJs));
  ok('切换书源后清缓存', /clearOnlineCache\(\);/.test(srcJs));
  ok('searchOnline 默认读 settings.onlineSource', /opts\.srcId !== undefined\) \? opts\.srcId : onlineSourceId\(\)/.test(srcJs));
  ok('缓存 key 带 srcId', /const key = kw \+ '\|' \+ \(srcId \|\| 'all'\)/.test(srcJs));
  ok('计数按单源显示（search.onlineSrcSingle）', /search\.onlineSrcSingle/.test(srcJs));
  ok('单源提示词条存在（search.onlineSingleTip）', /search\.onlineSingleTip/.test(read('src/js/i18n.js')));

  /* ==================================================================
     D. i18n ×5 对齐
     ================================================================== */
  group('D. i18n 五语言对齐');
  const i18n = read('src/js/i18n.js');
  const newKeys = [
    'src.enableSelected', 'src.disableSelected', 'src.pinSelected', 'src.unpinSelected',
    'src.pin', 'src.unpin', 'src.pinned',
    'src.enabledBatch', 'src.disabledBatch', 'src.pinnedBatch', 'src.unpinnedBatch',
    'src.pinnedOne', 'src.unpinnedOne', 'src.loginFieldTip',
    'search.onlineSource', 'search.onlineAllSources', 'search.onlineSrcSingle',
    'search.onlineSingleTip', 'search.onlineAllTip',
  ];
  let miss = [];
  for (const k of newKeys) {
    const n = (i18n.match(new RegExp("['\"]" + k.replace(/\./g, '\\.') + "['\"]", 'g')) || []).length;
    if (n < 5) miss.push(k + '×' + n);
  }
  ok('19 个新词条 × 5 语言齐全', miss.length === 0, miss.join(' '));

  /* ==================================================================
     E. 版本号 1.18.0
     ================================================================== */
  group('E. 版本号 1.18.0');
  ok('package.json 为 1.18.0', /"version":\s*"1\.18\.0"/.test(read('package.json')));
  ok('index.html 侧栏版本为 v1.18.0', /id="appVersion"[^>]*>v1\.18\.0</.test(html));
  ok('index.html 关于页版本为 v1.18.0', /id="aboutVer">v1\.18\.0</.test(html));

  /* ================================================================== */
  console.log(lines.join('\n'));
  console.log('\n' + '='.repeat(56));
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + (fail ? '    失败 ' + fail : '    全部通过'));
  console.log('='.repeat(56));
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('验证脚本异常：', e && e.stack || e);
  process.exit(1);
});
