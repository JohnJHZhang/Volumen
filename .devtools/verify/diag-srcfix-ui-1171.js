/*
 * v1.17.1 抓取诊断的界面闭环验证。
 *
 * diag-srcfix-1171.js 验的是引擎与主进程；这里验**用户真点下去**会发生什么：
 *   ① 书源行上有「诊断」按钮，点了会去掉色并转圈；
 *   ② 四通道结果以菜单形式呈现，每条含状态图标与可读文案；
 *   ③ 结论 toast 说清「该怎么修」；
 *   ④ 点任一条能复制完整报告；
 *   ⑤ 规则里写了 ##{"webView":true} 时，引擎真的走渲染通道（不是静默回落）。
 *
 * 本地起一个「纯 HTTP 拿空壳、渲染才有内容」的站点，
 * 模拟 Cloudflare 五秒盾那种页面。
 */
'use strict';

const path = require('path');
const http = require('http');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-srcfix-ui-1171'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = '';

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = (req.url || '/').split('?')[0];
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (u === '/') { res.setHeader('set-cookie', 's=1; Path=/'); res.end('<html><body>首页</body></html>'); return; }
      /*
       * 「JS 渲染站」：HTTP 只给一个壳，真正的目录由脚本填。
       * WebView 渲染时脚本会跑，于是能拿到章节；纯 HTTP 拿到的壳里没有任何条目。
       */
      if (u === '/list') {
        res.end(`<html><head><title>目录</title></head><body>
          <ul id="list"></ul>
          <script>
            var ul = document.getElementById('list');
            for (var i = 1; i <= 5; i++) {
              var li = document.createElement('li');
              var a = document.createElement('a');
              a.href = '/c/' + i;
              a.textContent = '第' + i + '章 测试';
              li.appendChild(a); ul.appendChild(li);
            }
          <\/script></body></html>`);
        return;
      }
      if (/^\/c\/\d+$/.test(u)) {
        res.end('<html><body><h1>第 1 章 测试</h1><div id="content">正文内容在这里，足够长以通过长度判断。</div></body></html>');
        return;
      }
      res.statusCode = 404; res.end('404');
    });
    srv.listen(0, '127.0.0.1', () => { BASE = 'http://127.0.0.1:' + srv.address().port; resolve(srv); });
  });
}

app.whenReady().then(async () => {
  await startServer();
  const win = new BrowserWindow({
    width: 1280, height: 860, show: false,
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  await win.loadFile(path.join(ROOT, 'src', 'index.html'));
  await sleep(1200);
  const js = (c) => win.webContents.executeJavaScript(c, true);

  await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    await window.folio.saveIndex({ version: 1, books: [], shelves: [], sources: [] });
    await window.S.load();
    window.S.state.index.sources = [{
      id: 'diag-1171', name: 'JS渲染测试站', url: ${JSON.stringify(BASE)},
      enabled: true, group: '', addedAt: Date.now(),
      search: { url: '/s?q={{key}}', list: '.item', name: 'a@text', link: 'a@href' },
      toc: { list: '#list a', name: '@text', link: '@href' },
      chapter: { content: '#content@html' },
    }];
    window.S.saveNow();
    window.App.goto('sources');
    await w(260);
  })()`);

  /* ---- A. 按钮存在且可点 ---- */
  const a = await js(`(() => {
    const row = document.querySelector('.src-row');
    const btn = row && row.querySelector('[data-diag]');
    return {
      exists: !!btn,
      label: btn ? btn.textContent.trim() : '',
      title: btn ? (btn.getAttribute('title') || '') : '',
      probeStillThere: !!(row && row.querySelector('[data-probe]')),
      delStillThere: !!(row && row.querySelector('[data-del]')),
    };
  })()`);
  push(a.exists && a.label.length > 0, `诊断按钮存在，文案「${a.label}」`);
  push(a.title.length > 0, `按钮有 tooltip：「${a.title}」`);
  push(a.probeStillThere && a.delStillThere, '原有「测试」「删除」按钮未被挤掉');

  /* ---- B. 真点一次 ---- */
  const b = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const btn = document.querySelector('.src-row [data-diag]');
    const before = { disabled: btn.disabled, html: btn.innerHTML.length };
    btn.click();
    await w(120);
    const during = { disabled: btn.disabled, spinning: /spinner/.test(btn.innerHTML) };
    /* 等诊断跑完（含 WebView 渲染，给足时间） */
    for (let i = 0; i < 90; i += 1) {
      await w(200);
      if (!btn.disabled) break;
    }
    const menu = document.getElementById('menu');
    const items = menu ? Array.from(menu.querySelectorAll('.menu-item')).map(n => n.textContent.trim()) : [];
    /* toast 是 2.2 秒自动消失的，必须在同一段里立刻抓，不能等下一段 */
    const tbox = document.getElementById('toasts');
    const toastText = tbox ? tbox.textContent.trim() : '';
    return {
      before, during,
      afterDisabled: btn.disabled,
      afterLabel: btn.textContent.trim(),
      menuOn: !!(menu && menu.classList.contains('on')),
      items, toastText,
    };
  })()`);
  push(b.during.disabled && b.during.spinning, '点击后立即进入 loading（disabled + 转圈）');
  push(b.afterDisabled === false, '诊断结束后按钮恢复可点');
  push(b.afterLabel === a.label, `按钮文案复原为「${b.afterLabel}」`);
  push(b.menuOn && b.items.length >= 4, `结果以菜单呈现，共 ${b.items.length} 条`);
  const all = (b.items || []).join(' | ');
  push(/✓|✗/.test(all), '每条结果带 ✓/✗ 状态标记');
  push(/预热/.test(all), '包含「会话预热」一行');
  push(/桌面 UA/.test(all), '包含「桌面 UA」一行');
  push(/手机 UA/.test(all), '包含「手机 UA」一行');
  push(/WebView/.test(all), '包含「WebView 渲染」一行');

  /* ---- C. 结论 toast（在 B 段里同步抓到，这里只做断言） ---- */
  const c = { text: b.toastText || '' };
  push(!!c.text, `结论 toast 有内容：「${String(c.text).slice(0, 52)}…」`);
  push(/HTTP 通道可用|WebView|三条通道/.test(c.text), '结论说清了「该怎么修」而不是只报失败');

  /* ---- D. WebView 通道真的通了（JS 渲染站只有这条能拿到章节） ---- */
  const d = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    /* IPC 统一包成 { ok, data }，别直接读顶层字段 */
    const r = await window.folio.webRenderTest(${JSON.stringify(BASE)} + '/list', { wait: 800 });
    const d = (r && r.data) || {};
    return {
      ok: !!(r && r.ok) && (d.size || 0) > 0,
      size: d.size || 0,
      hasChapters: /第1章/.test(d.html || d.sample || ''),
    };
  })()`);
  push(d.ok && d.size > 0, `web:renderTest 渲染成功（${d.size} 字符）`);
  push(d.hasChapters, '渲染后的 DOM 里确实有脚本生成的章节（纯 HTTP 拿不到）');

  /* ---- E. 规则带 webView 时引擎走渲染通道（引擎在主进程，直接调） ---- */
  const engine = require('../../lib/source-engine');
  const webSrc = engine.normalizeSource({
    name: 'JS站', url: BASE,
    ruleToc: { chapterList: '#list a##{"webView":true,"wait":800}', chapterName: '@text', chapterUrl: '@href' },
    ruleContent: { content: '#content@html' },
  })[0];
  let toc = [];
  let tocErr = '';
  try { toc = await engine.fetchToc(webSrc, BASE + '/list'); } catch (err) { tocErr = err.message; }
  push(toc.length === 5, `规则带 webView 时抽到 ${toc.length} 章（需 5）${tocErr ? ' · ' + tocErr : ''}`);

  /* 同一条规则去掉 webView，应该抽不到（证明上面不是碰巧） */
  const plainSrc = engine.normalizeSource({
    name: 'JS站', url: BASE,
    ruleToc: { chapterList: '#list a', chapterName: '@text', chapterUrl: '@href' },
    ruleContent: { content: '#content@html' },
  })[0];
  let plainToc = [];
  let plainErr = '';
  try { plainToc = await engine.fetchToc(plainSrc, BASE + '/list'); } catch (err) { plainErr = err.message; }
  push(plainToc.length === 0 && !!plainErr,
    `去掉 webView 后抽不到（${plainToc.length} 章）—— 说明差异确实来自渲染通道`);

  const fail = log.filter((l) => l.startsWith('FAIL')).length;
  const pass = log.filter((l) => l.startsWith('PASS')).length;
  console.log('\n' + log.join('\n'));
  console.log(`\n=== ${fail === 0 ? 'ALL PASS' : 'HAS FAIL'}  ${pass}/${pass + fail} ===`);
  app.exit(fail === 0 ? 0 : 1);
}).catch((err) => {
  console.log('诊断脚本异常：', (err && err.stack) || err);
  app.exit(1);
});
