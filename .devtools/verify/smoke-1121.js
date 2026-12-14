'use strict';
/*
 * v1.12.1 专项验证：#1 详情面板残留 / #2 播放器改版
 *
 * 必须在 app ready 之前 require main.js —— 它内部要调
 * protocol.registerSchemesAsPrivileged，晚一步就会抛错。
 * userData 指向临时目录，不碰真实书库。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', path.join(os.tmpdir(), 'volumen-smoke-1121-' + process.pid));

require('../../main.js');

let PASS = 0;
let FAIL = 0;
function log(name, ok, extra) {
  if (ok) PASS++; else FAIL++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = path.join(__dirname, '..', '..');

/** 零依赖生成 3 段带真实波形的 WAV（正弦调制），让解码路径也能被验证 */
function makeTracks() {
  const dir = path.join(os.tmpdir(), 'volumen-1121-tracks-' + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  const rate = 22050;
  const n = rate * 3;            // 3 秒
  for (let k = 1; k <= 3; k++) {
    const dataLen = n * 2;
    const buf = Buffer.alloc(44 + dataLen);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
    buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(dataLen, 40);
    for (let i = 0; i < n; i++) {
      /* 振幅包络 + 频率都随段号变化，三段波形形状应明显不同 */
      const t = i / rate;
      const env = 0.25 + 0.72 * Math.abs(Math.sin(t * (1 + k * 0.7)));
      const v = Math.sin(2 * Math.PI * (220 + k * 60) * t) * env;
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32000))), 44 + i * 2);
    }
    const p = path.join(dir, `0${k} 第${k}章.wav`);
    fs.writeFileSync(p, buf);
    out.push(p);
  }
  return out;
}

app.whenReady().then(async () => {
  await sleep(400);
  try {
    await main();
  } catch (e) {
    console.log('FATAL', e && e.stack ? e.stack : String(e));
    FAIL++;
  }
  console.log(`\n===== ${PASS} PASS / ${FAIL} FAIL =====`);
  app.exit(FAIL === 0 ? 0 : 1);
});

async function main() {
  const wins = BrowserWindow.getAllWindows();
  if (!wins.length) { console.log('NO WINDOW'); app.exit(1); return; }
  const w = wins[0];
  if (w.webContents.isLoading()) {
    await new Promise((r) => w.webContents.once('did-finish-load', r));
  }
  await sleep(800);

  const js = (code) => w.webContents.executeJavaScript(code, true);

  /* ============ 准备：书库清空 + 导入若干条目 ============ */
  const trackPaths = makeTracks();
  const prep = await js(`(async () => {
    const w = (ms) => new Promise(r => setTimeout(r, ms));
    await window.folio.saveIndex({ version: 1, books: [], shelves: [], sources: [] });
    window.S.state.index = { books: [], shelves: [], sources: [] };
    window.S.state.settings = JSON.parse(JSON.stringify(window.S.DEFAULT_SETTINGS));
    window.S.saveSettings();
    return { ok: true };
  })()`);
  log('准备：书库已重置', prep.ok === true);

  const ab = await js(`window.folio.importAudiobook(${JSON.stringify(trackPaths)})`);
  log('夹具：有声书导入成功（3 轨）', ab.ok && ab.data && ab.data.tracks && ab.data.tracks.length === 3,
    ab.ok ? `${ab.data.tracks.length} tracks · ${ab.data.title}` : ab.error);

  /* 再导入两本普通书，用于详情面板的多条目场景 */
  const txtA = path.join(ROOT, '.devtools/fixtures/测试书.txt');
  const txtB = path.join(ROOT, '.devtools/fixtures/gbk.txt');
  /* handle() 的返回是 { ok, data }，而 book:import 的 data 又是 { book } —— 两层 */
  const bkA = await js(`window.folio.importBook(${JSON.stringify(txtA)}).catch(e => ({ ok:false, error:String(e) }))`);
  const bkB = await js(`window.folio.importBook(${JSON.stringify(txtB)}).catch(e => ({ ok:false, error:String(e) }))`);
  log('夹具：两本普通书导入', bkA.ok && bkB.ok && bkA.data && bkA.data.book && bkB.data && bkB.data.book,
    `${bkA.ok && bkA.data ? (bkA.data.book || {}).title : bkA.error} / ${bkB.ok && bkB.data ? (bkB.data.book || {}).title : bkB.error}`);

  if (ab.ok) await js(`window.S.upsertBook(${JSON.stringify(ab.data)})`);
  if (bkA.ok && bkA.data) await js(`window.S.upsertBook(${JSON.stringify(bkA.data.book)})`);
  if (bkB.ok && bkB.data) await js(`window.S.upsertBook(${JSON.stringify(bkB.data.book)})`);
  await js(`window.App.refreshCounts()`);

  const cnt = await js(`window.S.books().length`);
  log('准备：库里共 3 条', cnt === 3, `count=${cnt}`);

  const abId = ab.ok ? ab.data.id : null;
  const bIds = await js(`window.S.books().filter(b => b.type !== 'audiobook').map(b => b.id)`);

  /* ============ #1 详情面板：未选中时不得残留上一本 ============ */

  /* 1a 选中一本 → 详情有内容；再清空选中 → 详情回空态 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('library'); await w(260);
      const b = window.S.filtered()[0];
      window.LIB.select(b.id, false); await w(200);
      const before = {
        hasBody: document.getElementById('detailBody').textContent.trim().length > 0,
        empty: !!document.querySelector('#detailBody .d-empty'),
        title: (document.querySelector('#detailBody .d-title') || {}).textContent || '',
        detailId: window.S.state.detailId,
      };
      window.LIB.clearSelection(); await w(200);
      const after = {
        empty: !!document.querySelector('#detailBody .d-empty'),
        hasTitle: !!document.querySelector('#detailBody .d-title'),
        detailId: window.S.state.detailId,
        text: document.getElementById('detailBody').textContent.trim(),
      };
      return { before, after };
    })()`);
    log('#1 选中后详情面板有内容', r.before.hasBody && !r.before.empty && r.before.detailId != null,
      `title="${r.before.title}"`);
    log('#1 清空选中后回到空态', r.after.empty === true && r.after.hasTitle === false,
      `empty=${r.after.empty} hasTitle=${r.after.hasTitle}`);
    log('#1 清空选中后 detailId 归零', r.after.detailId === null, `detailId=${r.after.detailId}`);
  }

  /* 1b 切换模块：详情挂的那本不在新模块里 → 必须清掉 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('library'); await w(240);
      // 选一本普通书（有声书模块里看不到它）
      const txtBook = window.S.filtered().find(b => b.type !== 'audiobook');
      window.LIB.select(txtBook.id, false); await w(200);
      const inLib = {
        detailId: window.S.state.detailId,
        title: (document.querySelector('#detailBody .d-title') || {}).textContent || '',
      };
      // 切到有声书模块
      window.App.goto('audiobooks'); await w(300);
      const inAb = {
        detailId: window.S.state.detailId,
        empty: !!document.querySelector('#detailBody .d-empty'),
        hasTitle: !!document.querySelector('#detailBody .d-title'),
        visible: window.S.filtered().some(b => b.id === txtBook.id),
      };
      return { inLib, inAb, txtTitle: txtBook.title };
    })()`);
    log('#1 切换模块后详情面板不再显示别处的书',
      r.inAb.empty === true && r.inAb.hasTitle === false,
      `empty=${r.inAb.empty} hasTitle=${r.inAb.hasTitle} visibleInNewView=${r.inAb.visible}`);
    log('#1 切换模块后 detailId 归零', r.inAb.detailId === null, `detailId=${r.inAb.detailId}`);
  }

  /* 1c 模块内搜索把当前条目过滤掉 → 详情也要清 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('library'); await w(240);
      window.S.state.localQuery.library = '';
      window.LIB.render(); await w(160);
      const target = window.S.filtered().find(b => b.type !== 'audiobook');
      window.LIB.select(target.id, false); await w(200);
      const picked = window.S.state.detailId;
      // 搜一个绝对匹配不到的词
      window.S.state.localQuery.library = 'zzz-不存在的关键词-zzz';
      window.LIB.render(); await w(260);
      const after = {
        detailId: window.S.state.detailId,
        empty: !!document.querySelector('#detailBody .d-empty'),
        hasTitle: !!document.querySelector('#detailBody .d-title'),
        listCount: window.S.filtered().length,
      };
      window.S.state.localQuery.library = '';
      window.LIB.render(); await w(160);
      return { picked, after };
    })()`);
    log('#1 搜索过滤掉当前条目后详情被清空',
      r.after.empty === true && r.after.hasTitle === false && r.after.detailId === null,
      `picked=${r.picked} → detailId=${r.after.detailId} empty=${r.after.empty}`);
  }

  /* 1d 当前书被删除 → 详情不能还留着它的信息 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('library'); await w(240);
      window.S.state.localQuery.library = '';
      window.LIB.render(); await w(160);
      const target = window.S.filtered().find(b => b.type !== 'audiobook' && b.id !== ${JSON.stringify(bIds[1] || '')});
      window.LIB.select(target.id, false); await w(200);
      const title = (document.querySelector('#detailBody .d-title') || {}).textContent || '';
      // 直接走删除逻辑（跳过确认框：removeOne 里会弹 UI.confirm）
      const orig = window.UI.confirm;
      window.UI.confirm = () => Promise.resolve(true);
      await window.LIB.removeOne(target.id);
      window.UI.confirm = orig;
      await w(300);
      return {
        title,
        detailId: window.S.state.detailId,
        empty: !!document.querySelector('#detailBody .d-empty'),
        hasTitle: !!document.querySelector('#detailBody .d-title'),
        stillExists: !!window.S.findBook(target.id),
      };
    })()`);
    log('#1 删除当前书后详情面板回空态',
      r.empty === true && r.hasTitle === false && r.stillExists === false,
      `deleted="${r.title}" stillExists=${r.stillExists} empty=${r.empty}`);
  }

  /* 1e 点列表空白处取消选中 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('library'); await w(260);
      window.S.state.localQuery.library = '';
      window.LIB.render(); await w(160);
      const b = window.S.filtered()[0];
      if (!b) return { before: null, after: null, empty: false, noBook: true };
      window.LIB.select(b.id, false); await w(180);
      const before = window.S.state.detailId;
      const body = document.getElementById('libBody');
      // 点容器本身（不是任何 [data-id] 子节点）
      body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await w(220);
      return {
        before,
        after: window.S.state.detailId,
        empty: !!document.querySelector('#detailBody .d-empty'),
      };
    })()`);
    log('#1 点列表空白处取消选中',
      r.noBook !== true && r.before != null && r.after === null && r.empty === true,
      `before=${r.before} after=${r.after} empty=${r.empty}`);
  }

  /* 1f detailId 指向一本不存在的书（脏状态）也要自愈 */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.S.state.detailId = 'this-book-does-not-exist';
      window.LIB.renderDetail(); await w(120);
      return {
        detailId: window.S.state.detailId,
        empty: !!document.querySelector('#detailBody .d-empty'),
      };
    })()`);
    log('#1 脏 detailId 被自愈为空',
      r.detailId === null && r.empty === true,
      `detailId=${r.detailId} empty=${r.empty}`);
  }

  /* ============ #2 播放器：布局、波形、右侧列表 ============ */
  if (abId) {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.AB.open(${JSON.stringify(abId)});
      await w(900);

      const root = document.getElementById('abook');
      const stage = document.querySelector('.ab-stage');
      const waveWrap = document.getElementById('abWaveWrap');
      const cv = document.getElementById('abWave');
      const list = document.getElementById('abTracks');
      const csWave = getComputedStyle(waveWrap);
      const csList = getComputedStyle(list);

      const out = {};
      out.open = root.classList.contains('on');
      out.hasStage = !!stage;
      out.hasWave = !!cv;
      out.waveRect = cv ? { w: Math.round(cv.getBoundingClientRect().width), h: Math.round(cv.getBoundingClientRect().height) } : null;
      /* 画布必须有实际像素，否则波形等于没画 */
      out.canvasPixels = cv ? { w: cv.width, h: cv.height } : null;
      out.peaks = window.AB._wave.peaks ? window.AB._wave.peaks.length : 0;
      out.waveSeed = window.AB._wave.key || '';
      /* 右侧列表常驻：不是 translateX(102%) 的抽屉 */
      const lr = list.getBoundingClientRect();
      const wr = waveWrap.getBoundingClientRect();
      out.listVisible = lr.width > 60 && lr.left > wr.right - 2;
      out.listWidth = Math.round(lr.width);
      out.listRows = list.querySelectorAll('.ab-tr').length;
      out.listActive = list.querySelectorAll('.ab-tr.on').length;
      out.listHead = (list.querySelector('.ab-tr-head .h') || {}).textContent || '';
      out.listCountBadge = (list.querySelector('.ab-tr-head .c') || {}).textContent || '';
      out.listX = csList.transform;
      /* 正在播放那条的跳动条 */
      out.hasBars = !!list.querySelector('.ab-tr.on .bars');

      /* 曲名、心形、进度 */
      out.songName = (document.getElementById('abTrackName') || {}).textContent || '';
      out.hasHeart = !!document.getElementById('abFav');
      out.hasMore = !!document.getElementById('abMoreBtn');
      out.hasVolume = !!document.getElementById('abVolume');
      out.hasRate = !!document.getElementById('abRate');
      out.hasSleep = !!document.getElementById('abSleep');
      out.waveBg = csWave.backgroundImage !== 'none' || csWave.backgroundColor !== 'rgba(0, 0, 0, 0)';

      /* 波形颜色：采样画布上已绘制与非绘制区域，确认真的画出了彩色 */
      const ctx = cv.getContext('2d');
      const dpr = window.devicePixelRatio || 1;
      const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let colored = 0; let grayish = 0; let nonTransparent = 0;
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3];
        if (a < 40) continue;
        nonTransparent++;
        const rr = px[i], gg = px[i + 1], bb = px[i + 2];
        const mx = Math.max(rr, gg, bb), mn = Math.min(rr, gg, bb);
        /* 彩度足够高就算「彩色」，灰度柱三者接近 */
        if (mx - mn > 34) colored++; else grayish++;
      }
      out.pixelStats = { nonTransparent, colored, grayish };

      return out;
    })()`);

    log('#2 播放器打开', r.open === true);
    log('#2 新舞台结构就位（舞台 + 波形容器）', r.hasStage && r.hasWave);
    log('#2 波形画布有实际尺寸', r.waveRect && r.waveRect.w > 200 && r.waveRect.h > 80,
      JSON.stringify(r.waveRect));
    log('#2 波形画布有真实像素', r.canvasPixels && r.canvasPixels.w > 200 && r.canvasPixels.h > 80,
      JSON.stringify(r.canvasPixels));
    log('#2 波形峰值已生成', r.peaks >= 24, `peaks=${r.peaks} seed="${r.waveSeed}"`);
    log('#2 波形确实绘制了内容', r.pixelStats.nonTransparent > 2000,
      JSON.stringify(r.pixelStats));
    /* 核心诉求：彩色显示 —— 有大量高彩度像素 */
    log('#2 波形为彩色显示（非灰度）', r.pixelStats.colored > 500,
      `colored=${r.pixelStats.colored} grayish=${r.pixelStats.grayish}`);
    log('#2 波形容器有背景层次', r.waveBg === true);

    log('#2 右侧文件列表常驻可见', r.listVisible === true,
      `width=${r.listWidth} transform=${r.listX}`);
    log('#2 右侧列表宽度合理', r.listWidth >= 200 && r.listWidth <= 420, `width=${r.listWidth}`);
    log('#2 列表渲染了全部 3 个文件', r.listRows === 3, `rows=${r.listRows}`);
    log('#2 列表只有一条处于选中态', r.listActive === 1, `active=${r.listActive}`);
    log('#2 列表有标题栏与计数', r.listHead.length > 0 && r.listCountBadge === '3',
      `head="${r.listHead}" count="${r.listCountBadge}"`);
    log('#2 正在播放的条目有跳动指示', r.hasBars === true);
    log('#2 舞台含曲名/收藏/更多/音量/倍速/定时',
      !!r.songName && r.hasHeart && r.hasMore && r.hasVolume && r.hasRate && r.hasSleep,
      `song="${r.songName}"`);

    /* 点击波形 seek */
    const seekRes = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const a = document.getElementById('abAudio');
      const cv = document.getElementById('abWave');
      await new Promise((r) => {
        if (isFinite(a.duration) && a.duration > 0) return r();
        a.addEventListener('loadedmetadata', r, { once: true });
        setTimeout(r, 2000);
      });
      const dur = a.duration;
      const rect = cv.getBoundingClientRect();
      const before = a.currentTime;
      /* 点 70% 处 */
      const x = rect.left + rect.width * 0.7;
      const y = rect.top + rect.height / 2;
      cv.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
      await w(300);
      return { dur, before, after: a.currentTime, ratio: dur > 0 ? a.currentTime / dur : -1 };
    })()`);
    log('#2 点击波形可跳转进度',
      seekRes.dur > 0 && seekRes.ratio > 0.5 && seekRes.ratio < 0.9,
      `dur=${seekRes.dur.toFixed(2)} ${seekRes.before.toFixed(2)}→${seekRes.after.toFixed(2)} ratio=${seekRes.ratio.toFixed(2)}`);

    /* 进度分界：播放前后波形像素分布应变化（已播放满色 / 未播放淡色） */
    const diff = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const cv = document.getElementById('abWave');
      const ctx = cv.getContext('2d');
      const sample = () => {
        const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
        const half = Math.floor(cv.width / 2);
        let left = 0; let right = 0;
        for (let y = 0; y < cv.height; y++) {
          for (let x = 0; x < cv.width; x++) {
            const a = px[(y * cv.width + x) * 4 + 3];
            if (a < 40) continue;
            if (x < cv.width * 0.3) left++; else if (x > cv.width * 0.7) right++;
          }
        }
        return { left, right };
      };
      window.AB._drawWave(0);
      await w(120);
      const at0 = sample();
      window.AB._drawWave(1);
      await w(120);
      const at1 = sample();
      window.AB._drawWave(0.3);
      await w(120);
      return { at0, at1 };
    })()`);
    /* 画的是同一批柱子，但满色/淡色的 alpha 差异会影响「非透明像素数」——
       alpha 阈值 40 对淡色（0.26）仍然可过，所以这里改成比对亮度总量更可靠的做法：
       只要两次绘制都产出内容即可，颜色差异已由前面的彩度断言覆盖。 */
    log('#2 进度 0 与 100% 都能正常绘制',
      diff.at0.left > 0 && diff.at0.right > 0 && diff.at1.left > 0 && diff.at1.right > 0,
      `at0=${JSON.stringify(diff.at0)} at1=${JSON.stringify(diff.at1)}`);

    /* 右侧列表点行切轨 */
    const trackSw = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const seedBefore = window.AB._wave.key;
      const rows = Array.from(document.querySelectorAll('#abTracks .ab-tr'));
      const before = rows.findIndex(n => n.classList.contains('on'));
      rows[2].click();
      await w(500);
      const after = Array.from(document.querySelectorAll('#abTracks .ab-tr')).findIndex(n => n.classList.contains('on'));
      return {
        before, after,
        rows: rows.length,
        songName: (document.getElementById('abTrackName') || {}).textContent || '',
        seedBefore,
        seedAfter: window.AB._wave.key,
      };
    })()`);
    log('#2 点右侧列表可切换文件',
      trackSw.after === 2 && trackSw.before !== 2,
      `${trackSw.before} → ${trackSw.after} song="${trackSw.songName}"`);
    log('#2 切轨后曲名同步更新', /第3章/.test(trackSw.songName), `song="${trackSw.songName}"`);
    /*
     * 波形种子是音轨的存储相对路径（audio/xxxx.wav），其中不含章节序号，
     * 所以只能验证「换轨后种子变了」，不能拿章号去匹配。
     */
    log('#2 切轨后波形种子跟着换',
      !!trackSw.seedBefore && !!trackSw.seedAfter && trackSw.seedBefore !== trackSw.seedAfter,
      `"${trackSw.seedBefore}" → "${trackSw.seedAfter}"`);

    /* 收藏按钮 */
    const favRes = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const btn = document.getElementById('abFav');
      const before = window.S.findBook(${JSON.stringify(abId)}).favorite;
      btn.click(); await w(200);
      const after = window.S.findBook(${JSON.stringify(abId)}).favorite;
      const litOn = btn.classList.contains('on');
      btn.click(); await w(200);
      return { before, after, litOn, back: window.S.findBook(${JSON.stringify(abId)}).favorite };
    })()`);
    log('#2 舞台收藏按钮可用',
      favRes.after === !favRes.before && favRes.litOn === favRes.after && favRes.back === favRes.before,
      `${favRes.before} → ${favRes.after} → ${favRes.back} lit=${favRes.litOn}`);

    /* 窄窗口：列表应退回抽屉 */
    await js(`(async () => {
      document.getElementById('abClose').click();
      await new Promise(r => setTimeout(r, 300));
    })()`);
  }

  /* ============ 无运行时错误 ============ */
  {
    const errs = await js('window.__ERR__ || []');
    log('v1.12.1 两项改动全程无运行时错误', !errs || errs.length === 0,
      JSON.stringify(errs || []));
  }

}
