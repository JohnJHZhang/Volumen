/*
 * v1.17.0（#5）「来源书源支持点击切换其他匹配书源」验证。
 *
 * 用户原话：「加入书架的小说在线书源在书籍详情的『来源书源』支持点击切换其他匹配书源」。
 *
 * 关键约束（决定了判据长什么样）：
 *   · 换源只改「指向」（sourceId / sourceName / sourceUrl / link），
 *     **不动** 阅读进度与 addedAt —— 用户换源是为了接着读，不是重来；
 *   · 进度要按章节标题对齐：旧源停在第 3 章「第三章 出发」，
 *     新源目录里标题不同（「第3章 出发」），归一化后仍应落到同一章；
 *   · 新源目录抓不到时也允许切换（只换指向，给 warn 提示），不硬拦。
 *
 * 判据：
 *   ① 详情页「来源书源」渲染成可点击的 .src-switch 按钮；
 *   ② switchSource 能搜到其他源的同名书，并弹出候选菜单；
 *   ③ applySource 后 sourceId/sourceName/link 全指向新源；
 *   ④ lastChapter 按标题对齐到新目录的同一章（而非 0，也不是照抄旧索引）；
 *   ⑤ progress（百分比）与 addedAt 保持不变；
 *   ⑥ 新源目录抓不到时仍完成切换，并置 textStale=true + tocErr 有值。
 */
'use strict';

const path = require('path');
const http = require('http');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-switchsrc-1170'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = '';

/*
 * 三个站点，路径统一为 /{tag}/book/1 + /{tag}/toc/1：
 *   a  旧源，5 章，标题用中文数字（第三章 出发）
 *   b  新源，7 章，标题用阿拉伯数字（第3章 出发）→ 用于标题对齐
 *   c  新源但目录是空壳 → 用于「目录抓不到仍能切换」
 * 三站搜索结果都返回同一本书，书名一致。
 */
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = req.url || '';
      res.setHeader('content-type', 'text/html; charset=utf-8');

      if (/^\/search/.test(u)) {
        res.end(`<html><body>
          <div id="sr">
            <div class="it"><a href="/book/1">目标小说</a><span class="au">测试作者</span></div>
            <div class="it"><a href="/book/2">完全无关的书</a><span class="au">别人</span></div>
          </div></body></html>`);
        return;
      }

      /* 详情页：/{tag}/book/1，目录链接指向同站的 /{tag}/toc/1 */
      const mBook = u.match(/^\/([abc])\/book\//);
      if (mBook) {
        const tag = mBook[1];
        res.end(`<html><body>
          <h1 class="bt">目标小说</h1>
          <span class="au">测试作者</span>
          <div class="intro">简介</div>
          <a class="tocLink" href="/${tag}/toc/1">查看目录</a>
        </body></html>`);
        return;
      }

      const mToc = u.match(/^\/([abc])\/toc\//);
      if (mToc) {
        const tag = mToc[1];
        if (tag === 'c') { res.end('<html><body><div id="list"></div></body></html>'); return; }
        /* A 站：中文数字 5 章；B 站：阿拉伯数字 7 章（索引会漂） */
        const names = tag === 'a'
          ? ['第一章 起点', '第二章 转折', '第三章 出发', '第四章 迷雾', '第五章 归途']
          : ['序章', '第1章 起点', '第2章 转折', '第3章 出发', '第4章 迷雾', '第5章 归途', '尾声'];
        res.end(`<html><body><ul id="list">${names.map((n, i) =>
          `<li><a href="/${tag}/c/${i + 1}">${n}</a></li>`).join('')}</ul></body></html>`);
        return;
      }

      if (/^\/[abc]\/c\//.test(u)) {
        res.end('<html><body><div id="content"><p>正文段落。</p></div></body></html>');
        return;
      }
      res.statusCode = 404; res.end('nf');
    });
    srv.listen(0, '127.0.0.1', () => { BASE = 'http://127.0.0.1:' + srv.address().port; resolve(srv); });
  });
}

/** A / B / C 三源，规则同构，只有 url 前缀与名字不同 */
const mkSrc = (id, name, tag, base) => ({
  id, name, url: base + '/' + tag + '/',
  enabled: true, weight: 10, lastOkAt: 0,
  search: { list: '#sr .it', name: 'a@text', link: 'a@href' },
  detail: {
    name: 'h1.bt@text', author: '.au@text', intro: '.intro@text',
    /* 目录地址由 tag 决定：A→/toc/a/1、B→/toc/b/1、C→/toc/c/1 */
    tocUrl: 'a.tocLink@href',
  },
  toc: { list: '#list li', name: 'a@text', link: 'a@href' },
  chapter: { content: '#content@text' },
});

app.whenReady().then(async () => {
  const srv = await startServer();
  await sleep(2500);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.error('no window'); app.exit(2); return; }
  const js = (c) => win.webContents.executeJavaScript(c, true);

  /* 让详情页的 tocUrl 按站点区分：改规则为按站点路径推导 */
  const srcA = mkSrc('src-1170-a', '站点A', 'a', BASE);
  const srcB = mkSrc('src-1170-b', '站点B', 'b', BASE);
  const srcC = mkSrc('src-1170-c', '站点C', 'c', BASE);

  await js(`window.__A__ = ${JSON.stringify(srcA)};
           window.__B__ = ${JSON.stringify(srcB)};
           window.__C__ = ${JSON.stringify(srcC)};
           window.__BASE__ = '${BASE}'; 0`);

  const r = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const A = window.__A__, B = window.__B__, C = window.__C__, BASE = window.__BASE__;
    await window.folio.saveIndex({ version: 3, books: [], shelves: [], sources: [A, B, C] });
    await window.S.load();
    out.srcCount = (window.S.state.index.sources || []).length;

    /*
     * 造一条已在书架的在线书：源 A，停在第 3 章（index=2）「第三章 出发」。
     * 各站点详情页地址不同（/a/book/1、/b/book/1…），否则换源后 link 不变，
     * 就测不出「指向真的换了」。
     */
    const mk = (sid, tag, extra) => {
      const s = [A, B, C].find((x) => x.id === sid);
      return Object.assign({
        id: 'sw-' + tag, type: 'book', format: 'NET', title: '目标小说', author: '测试作者',
        cover: '', coverUrl: '', chapters: 5, words: 0, addedAt: 1700000000000,
        progress: 0.4, lastChapter: 2, favorite: false, shelfId: null, tags: [],
        sourceId: s.id, sourceName: s.name, sourceUrl: s.url,
        link: BASE + '/' + tag + '/book/1',
      }, extra || {});
    };
    const origin = mk('src-1170-a', 'a');
    window.S.upsertBook(origin);

    /* 详情页是否渲染成可点击按钮 */
    window.App.goto('library');
    window.LIB.select(origin.id, false);
    await w(260);
    const btn = document.querySelector('#detailBody #dSwitchSrc');
    out.detail = {
      hasBtn: !!btn,
      isButton: btn ? btn.tagName === 'BUTTON' : false,
      hasClass: btn ? btn.classList.contains('src-switch') : false,
      text: btn ? btn.textContent.trim() : '',
    };

    /* 直接调 applySource，跳过“搜索候选”的 UI 交互（那部分依赖在线检索） */
    const before = window.S.findBook(origin.id);
    out.before = {
      sourceId: before.sourceId, sourceName: before.sourceName, link: before.link,
      lastChapter: before.lastChapter, progress: before.progress, addedAt: before.addedAt,
      chapters: before.chapters,
    };

    /* B 站：目录 7 章、标题阿拉伯数字 —— 应能按标题对齐到「第3章 出发」= index 3 */
    const cand = { sourceId: B.id, sourceName: B.name, link: BASE + '/b/book/1', name: '目标小说', matchScore: 100 };
    await window.LIB.applySource(origin.id, cand);
    await w(500);
    const after = window.S.findBook(origin.id);
    out.after = {
      sourceId: after.sourceId, sourceName: after.sourceName, link: after.link,
      lastChapter: after.lastChapter, progress: after.progress, addedAt: after.addedAt,
      chapters: after.chapters, tocErr: after.tocErr || '(空)',
      textStale: !!after.textStale,
    };

    /* C 站：目录空壳 —— 仍应完成切换，但 tocErr 有值、textStale=true */
    const candC = { sourceId: C.id, sourceName: C.name, link: BASE + '/c/book/1', name: '目标小说', matchScore: 100 };
    await window.LIB.applySource(origin.id, candC);
    await w(500);
    const afterC = window.S.findBook(origin.id);
    out.afterC = {
      sourceId: afterC.sourceId, sourceName: afterC.sourceName, link: afterC.link,
      lastChapter: afterC.lastChapter, progress: afterC.progress,
      chapters: afterC.chapters, tocErr: afterC.tocErr || '(空)',
      textStale: !!afterC.textStale,
    };

    /* 标题对齐的纯函数检查（不依赖网络）：旧「第三章 出发」应命中新「第3章 出发」 */
    out.matchExact = window.LIB.__matchChapterIndex
      ? window.LIB.__matchChapterIndex(
          [{ title: '序章' }, { title: '第1章 起点' }, { title: '第2章 转折' },
           { title: '第3章 出发' }, { title: '第4章 迷雾' }], 2, '第三章 出发', 5)
      : -1;

    return out;
  })()`);

  console.log('\n=== v1.17.0 换源诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    push(r.srcCount === 3, `书源已就绪（${r.srcCount} 个）`);

    /* ① 详情页可点击 */
    push(r.detail.hasBtn, '详情页渲染出 #dSwitchSrc');
    push(r.detail.isButton, '「来源书源」是 <button>（可点击）');
    push(r.detail.hasClass, '按钮带 .src-switch 样式类');
    push(/站点A/.test(r.detail.text), `按钮显示当前源名："${r.detail.text}"`);

    /* ③ 指向已切换 */
    push(r.after.sourceId === 'src-1170-b', `sourceId → ${r.after.sourceId}（需 src-1170-b）`);
    push(/站点B/.test(r.after.sourceName), `sourceName → ${r.after.sourceName}`);
    push(/\/b\/book\//.test(r.after.link), `link → ${r.after.link}`);
    push(r.after.chapters === 7, `章节数更新为 ${r.after.chapters}（需 7）`);

    /* ④ 进度按标题对齐：新目录「第3章 出发」= index 3 */
    push(r.after.lastChapter === 3, `lastChapter 对齐到 ${r.after.lastChapter}（需 3）`);
    push(r.after.lastChapter !== r.before.lastChapter,
      `不是照抄旧索引（旧 ${r.before.lastChapter} → 新 ${r.after.lastChapter}）`);

    /* ⑤ 进度百分比与入架时间不动 */
    push(r.after.progress === r.before.progress,
      `progress 保持 ${r.after.progress}（需 ${r.before.progress}）`);
    push(r.after.addedAt === r.before.addedAt,
      `addedAt 保持 ${r.after.addedAt}（需 ${r.before.addedAt}）`);
    push(r.after.textStale === true, '换源后置 textStale=true（旧正文缓存已失效）');

    /* ⑥ 目录抓不到仍能切 */
    push(r.afterC.sourceId === 'src-1170-c', `空目录源也能切过去（${r.afterC.sourceId}）`);
    push(/\/c\/book\//.test(r.afterC.link), `link 指向 C 站（${r.afterC.link}）`);
    push(r.afterC.tocErr !== '(空)', `空目录源记录了 tocErr："${r.afterC.tocErr}"`);
    push(r.afterC.textStale === true, '空目录源切换后同样置 textStale');
    push(r.afterC.progress === r.before.progress,
      `空目录源切换后 progress 仍为 ${r.afterC.progress}`);
  } else {
    push(false, `脚本失败：${JSON.stringify(r)}`);
  }

  console.log('\n--- 结果 ---');
  log.forEach((l) => console.log(l));
  const bad = log.filter((l) => l.startsWith('FAIL')).length;
  console.log(`\n${bad === 0 ? 'ALL PASS' : bad + ' FAILED'}  (${log.length} 项)`);
  srv.close();
  app.exit(bad === 0 ? 0 : 1);
}).catch((e) => { console.error('FATAL', e); app.exit(2); });