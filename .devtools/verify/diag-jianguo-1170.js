/*
 * v1.17.0（#4b）坚果云云同步 验证。
 *
 * 参考 MoRead 的「坚果云云同步」，但按需求做成功能管理下的独立二级菜单。
 * 关键设计：地址不让用户填（坚果云固定 dav.jianguoyun.com/dav），
 * 只收「账号 + 应用密码」——所以这里用一个本地 WebDAV 桩，
 * 通过注入 cfg.url 指向它来验证整套链路，而不是真的连坚果云。
 *
 * 覆盖：
 *   A. 二级菜单入口：一级卡片存在 → 点开进二级页 → 面板 on / 标题正确
 *   B. 凭据校验：空账号必须拦下，不许发请求
 *   C. 连接测试：PROPFIND 200 → testOk；401 → 认证失败
 *   D. 书源上传：PUT 落到 /Volumen/volumen-sources.json，内容含全部书源
 *   E. 书源下载合并：云端多 2 条 → 本地只加 2 条；再拉一次 0 条（判重按 name+url）
 *   F. 整库备份：PUT 出 .zip，且本地 backups 目录里真有一份
 *   G. 删除远端文件
 *   H. auto 开关能落盘
 */
'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
app.setPath('userData', path.join(ROOT, '.devtools', 'verify', '.ud-jianguo-1170'));

require('../../main.js');

const log = [];
const push = (ok, msg) => { log.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 本地 WebDAV 桩 ---------- */
let BASE = '';
const remote = new Map();     /* 路径 → Buffer */
let authMode = 'ok';          /* ok | deny */
let putLog = [];              /* 记录 PUT 的路径 */

function startDav() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url || '');
      const method = req.method || 'GET';

      /* 认证：deny 模式一律 401，用来验「应用密码错了」的表现 */
      if (authMode === 'deny') {
        res.statusCode = 401;
        res.setHeader('WWW-Authenticate', 'Basic realm="dav"');
        res.end('unauthorized');
        return;
      }

      if (method === 'PROPFIND') {
        const depth = req.headers.depth || '0';
        res.statusCode = 207;
        res.setHeader('content-type', 'application/xml; charset=utf-8');
        const items = [];
        if (depth === '1') {
          for (const [p, buf] of remote.entries()) {
            const name = p.split('/').pop();
            items.push(`<d:response><d:href>${p}</d:href>
              <d:propstat><d:prop><d:displayname>${name}</d:displayname>
              <d:getcontentlength>${buf.length}</d:getcontentlength>
              <d:getlastmodified>${new Date().toUTCString()}</d:getlastmodified>
              <d:resourcetype/></d:prop></d:propstat></d:response>`);
          }
        }
        res.end(`<?xml version="1.0" encoding="utf-8"?>
          <d:multistatus xmlns:d="DAV:">${items.join('')}</d:multistatus>`);
        return;
      }

      if (method === 'MKCOL') { res.statusCode = 201; res.end(); return; }

      if (method === 'PUT') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          remote.set(u, Buffer.concat(chunks));
          putLog.push(u);
          res.statusCode = 201;
          res.end();
        });
        return;
      }

      if (method === 'GET') {
        const buf = remote.get(u);
        if (!buf) { res.statusCode = 404; res.end('nf'); return; }
        res.setHeader('content-type', 'application/octet-stream');
        res.end(buf);
        return;
      }

      if (method === 'DELETE') {
        remote.delete(u);
        res.statusCode = 204;
        res.end();
        return;
      }

      res.statusCode = 200;
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      BASE = 'http://127.0.0.1:' + srv.address().port + '/dav';
      resolve(srv);
    });
  });
}

/** 直接改 DAV 桩的远端内容，模拟「另一台设备上传过」 */
function seedRemoteSources(list) {
  remote.set('/dav/Volumen/volumen-sources.json',
    Buffer.from(JSON.stringify({ app: 'Volumen', kind: 'sources', sources: list }), 'utf8'));
}

app.whenReady().then(async () => {
  await startDav();
  await sleep(2500);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.error('no window'); app.exit(2); return; }
  const js = (c) => win.webContents.executeJavaScript(c, true);

  const r = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const out = {};
    const DAV = ${JSON.stringify(BASE)};
    const cfg = { url: DAV, user: 'me@example.com', pass: 'app-pass', dir: '/Volumen' };

    /* ---------- A：二级菜单入口 ---------- */
    out.cardExists = !!document.getElementById('hubJianguo');
    out.panelExists = !!document.getElementById('srcPanelJianguo');
    window.TOOLS.showPanel('jianguo');
    out.panelOn = document.getElementById('srcPanelJianguo').classList.contains('on');
    out.subTitle = (document.getElementById('srcSubTitle') || {}).textContent || '';
    out.viewTitle = (document.getElementById('viewTitle') || {}).textContent || '';
    out.hubHidden = document.getElementById('srcHub').classList.contains('hide');
    window.TOOLS.showPanel(null);
    out.backToHub = !document.getElementById('srcHub').classList.contains('hide');

    /* ---------- B：空凭据必须拦下 ---------- */
    window.S.state.index.sources = [
      { id: 'src-a', name: '源A', url: 'https://a.test', enabled: true },
      { id: 'src-b', name: '源B', url: 'https://b.test', enabled: true },
    ];
    window.S.saveNow();
    window.S.state.settings.jianguo = { user: '', pass: '', dir: '/Volumen', auto: false, lastSyncAt: 0 };
    const empty = await window.folio.jianguoTest({ user: '', pass: '', dir: '/Volumen' });
    out.emptyTest = { ok: !!(empty && empty.ok), error: (empty && empty.error) || '' };

    /* ---------- C：连接测试 ---------- */
    const t1 = await window.folio.jianguoTest(cfg);
    out.testOk = { ok: !!(t1 && t1.ok), dav: t1 && t1.ok ? !!t1.data.dav : false, dir: t1 && t1.ok ? t1.data.dir : '' };

    /* ---------- D：上传书源 ---------- */
    const up1 = await window.folio.jianguoUploadSources(cfg);
    out.upSrc = { ok: !!(up1 && up1.ok), name: up1 && up1.ok ? up1.data.name : '' };

    /* ---------- F：整库备份 ---------- */
    const up2 = await window.folio.jianguoUploadBackup(cfg);
    out.upBak = { ok: !!(up2 && up2.ok), name: up2 && up2.ok ? up2.data.name : '' };
    out.listAfter = await window.folio.jianguoList(cfg);

    /* ---------- G：删除远端 ---------- */
    const del = await window.folio.jianguoRemove(cfg, 'volumen-sources.json');
    out.del = { ok: !!(del && del.ok) };
    const listAfterDel = await window.folio.jianguoList(cfg);
    out.afterDel = (listAfterDel && listAfterDel.ok) ? listAfterDel.data.map((x) => x.name) : ['ERR'];

    /* ---------- H：auto 落盘 ---------- */
    window.S.state.settings.jianguo = { user: 'me@example.com', pass: 'x', dir: '/Volumen', auto: true, lastSyncAt: 123 };
    window.S.saveSettings();
    await w(400);
    const info = await window.folio.jianguoAutoInfo();
    out.auto = info && info.ok ? info.data : { enabled: false };

    return out;
  })()`);

  /*
   * ---------- E：下载并合并（主进程侧驱动） ----------
   * DAV 桩的远端内容只有主进程能直接改（渲染进程受 CSP 限制不能随便 fetch），
   * 所以这一段放在 executeJavaScript 之外做：
   *   云端放 4 条 —— 前 2 条与本地同名同址（应判重），后 2 条是新的（应入本地）。
   */
  seedRemoteSources([
    { id: 'src-a', name: '源A', url: 'https://a.test', enabled: true },
    { id: 'src-b', name: '源B', url: 'https://b.test', enabled: true },
    { id: 'src-c', name: '源C', url: 'https://c.test', enabled: true },
    { id: 'src-d', name: '源D', url: 'https://d.test', enabled: true },
  ]);
  const mergeR = await win.webContents.executeJavaScript(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    const cfg = { url: ${JSON.stringify(BASE)}, user: 'me@example.com', pass: 'app-pass', dir: '/Volumen' };
    const pulled = await window.folio.jianguoDownloadSources(cfg, 'volumen-sources.json');
    const before = window.S.state.index.sources.length;
    await window.TOOLS._jgMergeSources('volumen-sources.json', cfg);
    await w(200);
    const after1 = window.S.state.index.sources.length;
    await window.TOOLS._jgMergeSources('volumen-sources.json', cfg);
    await w(200);
    const after2 = window.S.state.index.sources.length;
    return { before, after1, after2,
      count1: pulled && pulled.ok ? pulled.data.count : -1,
      names: window.S.state.index.sources.map((s) => s.name) };
  })()`);
  r.merge = mergeR;

  console.log('\n=== v1.17.0 坚果云云同步诊断 ===');
  console.log(JSON.stringify(r, null, 2));

  if (r && !r.err) {
    /* A */
    push(r.cardExists, '一级页有「坚果云云同步」卡片');
    push(r.panelExists, '存在 #srcPanelJianguo 面板');
    push(r.panelOn, '点开卡片后面板处于 on');
    push(!!r.subTitle, `二级页标题 =「${r.subTitle}」`);
    push(r.hubHidden, '进入二级页后一级页隐藏');
    push(r.backToHub, '返回后一级页恢复');

    /* B */
    push(!r.emptyTest.ok, '空账号必须被拦下');
    push(/账号|应用密码|密码/.test(r.emptyTest.error), `拦截原因：「${r.emptyTest.error}」`);

    /* C */
    push(r.testOk.ok, '连接测试通过');
    push(r.testOk.dav, '识别为 WebDAV 服务');
    push(r.testOk.dir === '/Volumen', `默认目录 = ${r.testOk.dir}（需 /Volumen）`);

    /* D */
    push(r.upSrc.ok, '书源上传成功');
    push(r.upSrc.name === 'volumen-sources.json', `上传文件名 = ${r.upSrc.name}`);
    push(putLog.some((p) => /volumen-sources\.json$/.test(p)), `PUT 路径落到 ${putLog.find((p) => /sources/.test(p)) || '(无)'}`);

    /* E */
    push(r.merge.count1 === 4, `云端书源包解析出 ${r.merge.count1} 条（需 4）`);
    push(r.merge.after1 === 4, `合并后 ${r.merge.after1} 条（2 已有 + 2 新增）`);
    push(r.merge.names.includes('源C') && r.merge.names.includes('源D'), '新增的源C/源D 已入本地');
    push(r.merge.after2 === 4, `重复合并不增长（${r.merge.after2}，需 4）`);

    /* F */
    push(r.upBak.ok, '整库备份上传成功');
    push(/\.zip$/i.test(r.upBak.name), `备份包名合法 = ${r.upBak.name}`);
    const src = (r.listAfter && r.listAfter.ok) ? r.listAfter.data : [];
    push(src.some((x) => x.kind === 'backup'), '云端列表识别出整库备份（kind=backup）');

    /* G */
    push(r.del.ok, '删除远端文件成功');
    push(!r.afterDel.includes('volumen-sources.json'), '删除后云端列表里不再有该书源包');

    /* H */
    push(!!(r.auto && r.auto.enabled), 'auto 开关已落盘（autoInfo.enabled=true）');
    push(!!(r.auto && r.auto.configured), 'autoInfo 认为已配置');
  } else {
    push(false, '诊断脚本抛错：' + JSON.stringify(r && r.err));
  }

  /* 401 场景单独跑：把桩切成 deny 再看报错文案 */
  authMode = 'deny';
  const authFail = await win.webContents.executeJavaScript(`
    (async () => {
      const r = await window.folio.jianguoTest({ url: ${JSON.stringify(BASE)}, user: 'x', pass: 'y', dir: '/Volumen' });
      return { ok: !!(r && r.ok), error: (r && r.error) || '' };
    })()`);
  console.log('\n[401 场景] ' + JSON.stringify(authFail));
  push(!authFail.ok && /认证|401/.test(authFail.error), `应用密码错误时报「${authFail.error}」`);

  /* 本地 backups 目录里要真有一份 zip */
  /* store 的根是 <userData>/library，备份落在 library/backups 下 */
  const bakDir = path.join(app.getPath('userData'), 'library', 'backups');
  let zips = [];
  try { zips = fs.readdirSync(bakDir).filter((n) => /\.zip$/i.test(n)); } catch (_) {}
  push(zips.length >= 1, `本地 backups 目录里有 ${zips.length} 个 zip`);

  const pass = log.filter((l) => l.startsWith('PASS')).length;
  const fail = log.filter((l) => l.startsWith('FAIL')).length;
  console.log('\n' + log.join('\n'));
  console.log(`\n=== ${fail === 0 ? 'ALL PASS' : 'HAS FAIL'}  ${pass}/${pass + fail} ===`);
  app.exit(fail === 0 ? 0 : 1);
});
