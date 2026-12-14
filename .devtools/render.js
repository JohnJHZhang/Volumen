/* 独立渲染截图：走真实 main.js 的 IPC，便于逐页视觉审查 */
const path = require('path');
const fs = require('fs');
const ROOT = "/Users/JohnJHZhang/Downloads/AI Output/WorkBuddy/自研软件设计/Volumen";
const SHOTS = path.join(ROOT, '.devtools/shots');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SEED = fs.readFileSync(path.join(ROOT, '.devtools/seed.js'), 'utf8');

async function run(win) {
  await sleep(900);
  const js = c => win.webContents.executeJavaScript(c, true);
  const errs = await js(`window.__E__=[];window.addEventListener('error',e=>window.__E__.push(e.message));window.__E__`);
  fs.mkdirSync(SHOTS, { recursive: true });

  // 截图前把状态还原为出厂设置，避免上一轮测试（如冒烟里的红色测试壁纸）残留污染
  await js(`(async () => {
    await window.folio.saveIndex({ version: 1, books: [], shelves: [], sources: [] });
    window.S.state.settings = JSON.parse(JSON.stringify(window.S.DEFAULT_SETTINGS));
    window.S.saveSettings();
    window.SETTINGS.applyTheme();
    window.LIB.render();
  })()`);
  await sleep(400);

  // 准备可读正文：导入真实夹具
  const { buildEpubFixture } = require('./smoke.js');
  const epubPath = buildEpubFixture();
  const txtPath = path.join(ROOT, '.devtools/fixtures/测试书.txt');
  const cbzPath = path.join(ROOT, '.devtools/fixtures/sample.cbz');
  const pdfPath = path.join(ROOT, '.devtools/fixtures/sample.pdf');
  const fontPath = [
    '/System/Library/Fonts/Supplemental/Academy Engraved LET Fonts.ttf',
    '/System/Library/Fonts/Supplemental/Apple Chancery.ttf',
  ].find((f) => fs.existsSync(f)) || '';

  // 有声书夹具：零依赖生成 3 段静音 WAV（1 秒）
  const audioDir = path.join(ROOT, '.devtools/fixtures/audiobook');
  fs.mkdirSync(audioDir, { recursive: true });
  const trackPaths = [];
  for (let i = 1; i <= 3; i++) {
    const tp = path.join(audioDir, `0${i} 第${i}章.wav`);
    if (!fs.existsSync(tp)) {
      const rate = 44100, n = rate * 1, dataLen = n * 2;
      const buf = Buffer.alloc(44 + dataLen);
      buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8);
      buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
      buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
      buf.write('data', 36); buf.writeUInt32LE(dataLen, 40);
      fs.writeFileSync(tp, buf);
    }
    trackPaths.push(tp);
  }

  const ids = await js(`(async () => {
    const a = await window.folio.importBook(${JSON.stringify(epubPath)});
    const b = await window.folio.importBook(${JSON.stringify(txtPath)});
    const c = await window.folio.importComic(${JSON.stringify(cbzPath)});
    const d = await window.folio.importComic(${JSON.stringify(pdfPath)});
    const e = ${fontPath ? `await window.folio.importFont(${JSON.stringify(fontPath)})` : 'null'};
    const f = await window.folio.importAudiobook(${JSON.stringify(trackPaths)});
    window.__SEED_IDS__ = {
      epub: a.ok ? a.data.book : null,
      txt: b.ok ? b.data.book : null,
      cbz: c.ok ? c.data : null,
      pdf: d.ok ? d.data : null,
      abo: f.ok ? f.data : null,
    };
    return { epub: a.ok ? a.data.book.id : null, txt: b.ok ? b.data.book.id : null,
      cbz: c.ok ? c.data.id : null, pdf: d.ok ? d.data.id : null,
      abo: f.ok ? f.data.id : null, font: e && e.ok ? e.data.family : null };
  })()`);
  console.log('fixture ids', JSON.stringify(ids));
  // 注意：不能再用 ids 覆盖 __SEED_IDS__，那会丢掉整条记录只剩 id 字符串
  await js(SEED);
  await sleep(300);
  await js(`(async () => {
    const s = window.__SEED_IDS__;
    // seed 会整体重建 books 数组，故漫画必须在其后写入
    if (s.cbz) window.S.upsertBook(s.cbz);
    if (s.pdf) window.S.upsertBook(s.pdf);
    if (s.abo) window.S.upsertBook(s.abo);
    await window.SETTINGS.loadFonts();
    window.SETTINGS.renderFontOptions();
    window.App.refreshCounts();
    window.LIB.render();
    await window.S.saveNow();     // 防抖会丢掉紧随其后进程退出时的写入，这里强制落盘
  })()`);
  await sleep(400);
  console.log('comic in index:', await js(`JSON.stringify(window.S.books().filter(b=>b.type==='comic').map(b=>b.id))`));

  const shot = async (name, setup, wait = 400) => {
    // 清掉上一步遗留的提示条，避免上一张图的 toast 串到这一张里
    await js(`(() => { const t=document.getElementById('toasts'); if(t) t.innerHTML=''; })()`);
    if (setup) {
      /*
       * v1.10.0：单张图失败不要中断整轮截图。
       * 之前一处 setup 抛错会让后面的图全部缺失，排查时看不出是第几张坏的。
       */
      try {
        await js(setup);
      } catch (e) {
        console.log(`SHOT STEP FAIL ${name}: ${e && e.message}`);
      }
    }
    await sleep(wait);
    win.webContents.invalidate();
    await sleep(260);
    fs.writeFileSync(path.join(SHOTS, name + '.png'), (await win.capturePage()).toPNG());
  };

  console.log('pre-r01 cnt:', await js(`JSON.stringify({fav:window.S.books().filter(b=>b.favorite).length,
    cnt:(document.getElementById('cntFav')||{}).textContent||'', badges:document.querySelectorAll('.badge-fav').length})`));
  await shot('r01-light-grid', `(() => { window.App.goto('library'); window.LIB.render(); window.LIB.select('b2'); })()`);
  console.log('post-r01 cnt:', await js(`JSON.stringify({cnt:(document.getElementById('cntFav')||{}).textContent||'',
    badges:document.querySelectorAll('.badge-fav').length, dark:document.documentElement.dataset.theme})`));
  await shot('r02-light-list', `(() => { window.S.state.settings.viewMode='list'; window.LIB.render(); })()`);
  await shot('r03-light-compact', `(() => { window.S.state.settings.viewMode='compact'; window.LIB.render(); })()`);
  await shot('r04-light-table', `(() => { window.S.state.settings.viewMode='table'; window.LIB.render(); })()`);
  await shot('r05-dark-grid', `(() => { window.S.state.settings.theme='dark'; window.SETTINGS.applyTheme(); window.S.state.settings.viewMode='grid'; window.LIB.render(); })()`);
  await shot('r06-settings', `(() => { window.S.state.settings.theme='light'; window.SETTINGS.applyTheme(); window.App.goto('settings'); window.scrollTo(0,0); })()`);
  await shot('r07-settings-wp', `(() => { const el=document.getElementById('wpPick'); el.scrollIntoView({block:'center'}); })()`);
  await shot('r08-sources', `(() => { window.App.goto('sources'); })()`);
  await shot('r09-reader', `(async () => { await window.RD.open(window.S.books().find(b=>b.format==='EPUB').id); })()`, 900);
  await shot('r10-reader-toc', `(() => { window.S.state.settings.readerTheme='night'; document.getElementById('reader').dataset.rd='night'; document.getElementById('rdToc').classList.add('on'); })()`);
  await shot('r11-reader-sepia', `(() => { window.S.state.settings.readerTheme='sepia'; document.getElementById('reader').dataset.rd='sepia'; document.getElementById('rdToc').classList.remove('on'); })()`);
  await js(`window.RD.close()`);
  await js(`(async()=>{ await window.App.setLanguage('ja'); window.App.goto('library'); window.LIB.render(); })()`);
  await shot('r12-ja', null, 500);
  await js(`(async()=>{ await window.App.setLanguage('en'); window.App.goto('settings'); SETTINGS.render(); })()`);
  await shot('r13-en-settings', null, 500);
  await js(`(async()=>{ await window.App.setLanguage('ko'); window.App.goto('library'); window.LIB.render(); })()`);
  await shot('r14-ko', null, 500);
  await js(`(async()=>{ await window.App.setLanguage('zh-TW'); window.App.goto('library'); window.LIB.render(); })()`);
  await shot('r15-tw', null, 500);
  await js(`(async()=>{ await window.App.setLanguage('zh-CN'); })()`);

  // 壁纸演示（用真实图片）
  const wpImg = path.join(ROOT, '.devtools/fixtures/wall.jpg');
  if (!require('fs').existsSync(wpImg)) {
    // 兜底：纯渐变也要有层次，至少能看出背景图的存在
    require('child_process').execSync(
      `python3 -c "from PIL import Image,ImageDraw,ImageFilter;` +
      `w,h=1600,1000; im=Image.new('RGB',(w,h)); d=ImageDraw.Draw(im);` +
      `[d.line([(0,y),(w,y)],fill=(int(18+230*(y/h)**2.2),int(30+120*(y/h)**2),int(74-32*(y/h)))) for y in range(h)];` +
      `im=im.filter(ImageFilter.GaussianBlur(1.2)); im.save('${wpImg}',quality=88)"`, { stdio: 'ignore' });
  }
  if (require('fs').existsSync(wpImg)) {
    await js(`(async () => {
      const r = await window.folio.importWallpaper(${JSON.stringify(wpImg)});
      window.S.state.settings.wallpaper = {
        rel: r.data.rel, name: 'lake-dusk.jpg', dataUrl: '', fit: 'cover',
        light: { clarity: 88, blur: 0, dim: 46 },
        dark:  { clarity: 74, blur: 2, dim: 40 },
      };
      window.SETTINGS.applyTheme();
      window.App.goto('library'); window.LIB.render();
      window.SETTINGS.render();
    })()`, 700);
    await shot('r16-wallpaper-light', null, 500);
    await shot('r17-wallpaper-dark', `(() => {
      window.S.state.settings.theme='dark'; window.SETTINGS.applyTheme();
      window.LIB.render(); window.SETTINGS.render(); })()`, 600);
    await shot('r18-settings-wp-dark', `(() => { window.App.goto('settings');
      document.getElementById('wpThumb').scrollIntoView({block:'center'}); })()`, 600);
    await js(`(() => { window.S.state.settings.theme='light'; window.SETTINGS.applyTheme();
      window.S.state.settings.wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
      window.SETTINGS.applyTheme(); window.SETTINGS.refreshWallpaperUI(); })()`);
  }

  await js(`(async () => { await window.RD.open(window.S.books().find(b=>b.format==='EPUB').id);
    document.getElementById('rdSet').click(); })()`, true);
  await shot('r19-reader-settings', null, 700);
  await js(`window.RD.close()`);

  // 自定义字体（设置页 + 阅读器应用）
  await js(`(() => { window.App.goto('settings'); window.SETTINGS.render(); })()`);
  await shot('r20-settings-fonts', `(() => {
    const box = document.getElementById('fontList');
    if (box) box.scrollIntoView({ block: 'center' });
  })()`, 600);

  const loadedFont = await js(`(() => { const f = window.SETTINGS.fonts()[0]; return f ? f.family : null; })()`);
  if (loadedFont) {
    await shot('r21-reader-custom-font', `(async () => {
      window.S.state.settings.readerFont = ${JSON.stringify(loadedFont)};
      window.SETTINGS.renderFontOptions();
      await window.RD.open(window.S.books().find(b => b.format === 'EPUB').id);
      document.getElementById('rdSet').click();
      window.RD.applyStyle();
    })()`, 900);
    await js(`window.RD.close()`);
  }

  // 漫画阅读器
  const cbzId = await js(`(() => { const b = window.S.books().find(x => x.type === 'comic' && x.format === 'CBZ'); return b ? b.id : null; })()`);
  if (cbzId) {
    await js(`(() => { window.App.goto('library'); window.S.state.settings.viewMode='grid'; window.LIB.render(); })()`);
    await shot('r22-library-comics', null, 500);
    await shot('r23-comic-reader', `(async () => { window.CM.open(${JSON.stringify(cbzId)}); })()`, 1000);
    await shot('r24-comic-strip', `(() => {
      window.CM.go(6);
      document.getElementById('cmStripBtn').click();
    })()`, 700);
    await shot('r25-comic-flow-mid', `(() => {
      document.getElementById('cmStripBtn').click();
      window.CM.go(4);
    })()`, 900);
    await shot('r26-comic-width', `(() => {
      document.querySelector('#cmFitSeg [data-fit="width"]').click();
    })()`, 900);
    await js(`(() => { window.CM.close(); const h=document.querySelector('#cmFitSeg [data-fit="width"]'); if(h) h.click(); })()`);
  }
  console.log('STEP comics done');

  // 有声书播放器
  try {
  const aboId = await js(`(() => { const b = window.S.books().find(x => x.type === 'audiobook'); return b ? b.id : null; })()`);
  console.log('STEP aboId =', aboId);
  if (aboId) {
    await js(`(() => { window.App.goto('library'); window.S.state.settings.viewMode='grid'; window.LIB.render(); })()`);
    await shot('r27-library-audiobooks', null, 500);
    await shot('r28-audiobook-player', `(async () => { window.AB.open(${JSON.stringify(aboId)}); })()`, 900);
    /*
     * v1.12.1（#2）：再截一张「播放到中段」的图。
     * 波形靠「已播放满色 / 未播放淡色」区分进度，静止态看不出这个分界，
     * 只截静止态等于没验证到最关键的那半。
     */
    await shot('r28b-audiobook-progress', `(async () => {
      const a = document.getElementById('abAudio');
      await new Promise((r) => {
        if (isFinite(a.duration) && a.duration > 0) return r();
        a.addEventListener('loadedmetadata', r, { once: true });
        setTimeout(r, 1500);
      });
      if (isFinite(a.duration) && a.duration > 0) {
        a.currentTime = a.duration * 0.42;
      }
      window.AB._drawWave(0.42);
      await new Promise(r => setTimeout(r, 260));
    })()`, 500);

    /*
     * v1.13.0（#1）：直播状态截图。
     * 必须真的 play() 才有 Analyser 数据，光 seek 只能截到静态峰值——
     * 这张图才是「波纹随声音跳」的证据。
     */
    await shot('r28c-audiobook-live', `(async () => {
      const a = document.getElementById('abAudio');
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      try { await a.play(); } catch (_) {}
      await wait(900);
    })()`, 700);

    /* v1.13.0（#2）：五种波形样式各一张，用于对比外观 */
    const styles = ['bars', 'blocks', 'area', 'line', 'dots'];
    for (const s of styles) {
      await shot(`r28d-wave-${s}`, `(async () => {
        const a = document.getElementById('abAudio');
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        try { await a.play(); } catch (_) {}
        /* 夹具只有 3 秒，播放中段才看得到「已播 / 未播」的分界 */
        if (isFinite(a.duration) && a.duration > 0) a.currentTime = a.duration * 0.38;
        window.AB._setStyle('${s}');
        await wait(650);
      })()`, 400);
    }
    await js(`(async () => {
      const a = document.getElementById('abAudio');
      a.pause();
      window.AB._setStyle('bars');
    })()`);
    await shot('r29-audiobook-tracks', `(() => {
      document.getElementById('abListBtn').click();
    })()`, 600);
    await js(`(() => { const b=document.getElementById('abListBtn'); if(b) b.click(); window.AB.close(); })()`);
  }
  } catch (err) { console.log('STEP audiobook failed:', err.message); }
  console.log('STEP audiobook done');

  // 隐私空间：设密 -> 移入 -> 解锁态 -> 锁定态
  try {
    const privId = await js(`(() => { const b = window.S.books()[1]; return b ? b.id : null; })()`);
    if (privId) {
      await shot('r30-privacy-setpass', `(() => {
        window.App.goto('privacy');
        window.PRIV.openDialog('set');
      })()`, 650);
      await js(`(async () => {
        window.PRIV.closeDialog();
        await window.S.setPrivacyPassword('1234');
        window.S.setPrivate([${JSON.stringify(privId)}], true);
        await window.S.saveNow();
        window.App.refreshCounts(); window.LIB.render(); window.PRIV.render();
      })()`);
      await shot('r31-privacy-unlocked', `(() => {
        window.App.goto('privacy'); window.PRIV.render();
      })()`, 650);
      await js(`(async () => { window.S.lockPrivacy(); window.PRIV.render(); })()`);
      await shot('r32-privacy-locked', null, 650);
      await js(`(async () => {
        // 还原：解锁并移出，避免污染后续截图
        await window.S.unlockPrivacy('1234');
        window.S.setPrivate([${JSON.stringify(privId)}], false);
        await window.S.saveNow();
        window.App.refreshCounts(); window.LIB.render();
        window.App.goto('library');
      })()`);
    }

    // 书源：筛选 + 登录面板
    /*
     * v1.11.0：App.goto('sources') 会恢复上次停留的二级模块（TOOLS.sub），
     * 前面刚截过 Z-Library / 导入页时不会落到「已导入书源」，r33 就截成了
     * 一模一样的一级页。这里显式切到 list 页。
     */
    await shot('r33-sources-filter', `(() => {
      window.App.goto('sources');
      if (window.SRC && SRC.showPane) SRC.showPane('list');
      if (window.TOOLS) TOOLS.sub = null;
      const f = document.getElementById('srcFilterInput');
      if (f) { f.value = '示例'; f.dispatchEvent(new Event('input', { bubbles: true })); }
    })()`, 650);
    await shot('r34-sources-login', `(() => {
      const f = document.getElementById('srcFilterInput');
      if (f) { f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); }
      const b = document.querySelector('[data-login="1"]');
      if (b) b.click();
    })()`, 650);
    await js(`(() => { const c=document.getElementById('loginCancel'); if(c) c.click(); window.App.goto('library'); })()`);
  } catch (err) { console.log('STEP privacy/sources failed:', err.message); }

  // 左下角作者信息
  await shot('r35-author-box', `(() => {
    window.S.state.settings.theme='light'; window.SETTINGS.applyTheme();
    window.App.goto('library'); window.LIB.render();
  })()`, 600);

  /* ---------- v1.14.0 ---------- */
  try {
    // #1 存储与缓存：壁纸分区现在可清理（截图里那张圈的卡片）
    await js(`(async () => {
      const wp = ${JSON.stringify(path.join(ROOT, '.devtools/fixtures/wall.jpg'))};
      if (window.folio && wp) {
        const r = await window.folio.importWallpaper(wp);
        if (r && r.ok) window.S.state.settings.wallpaper.rel = r.data.rel;
      }
      window.App.goto('settings');
      window.SETTINGS.showSetCat('storage');
      await window.SETTINGS.refreshCacheNow && window.SETTINGS.refreshCacheNow();
      window.SETTINGS.render();
      window.SETTINGS.showSetCat('storage');
    })()`, 900);
    await shot('r36-cache-wallpaper', `(() => {
      const g = document.getElementById('cacheGrid');
      if (g) g.scrollIntoView({ block: 'center' });
    })()`, 600);

    // #2 关于页更新区块：造一份「有新版」结果，走真实渲染
    await js(`(() => {
      window.App.goto('settings');
      window.SETTINGS.showSetCat('about');
      if (window.UPD) {
        window.UPD.state().last = {
          ok: true, current: (window.S.state.sys || {}).version || '1.14.0',
          latest: '1.15.0', hasUpdate: true,
          downloadUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
          pageUrl: 'https://github.com/JohnJHZhang/Volumen/releases',
        };
        window.UPD._syncBadge(); window.UPD._syncRow();
      }
    })()`, 600);
    await shot('r37-about-update', `(() => {
      const r = document.getElementById('updRow');
      if (r) r.scrollIntoView({ block: 'center' });
    })()`, 600);

    // #2 侧栏徽标高亮态（整屏，能看到左下角那个 v1.14.0 → v1.15.0）
    await shot('r38-badge-dark', `(() => {
      window.S.state.settings.theme='dark'; window.SETTINGS.applyTheme();
      window.App.goto('library'); window.LIB.render();
    })()`, 700);

    // 还原
    await js(`(async () => {
      window.S.state.settings.theme='light'; window.SETTINGS.applyTheme();
      window.S.state.settings.wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
      window.SETTINGS.applyTheme();
      window.SETTINGS.refreshWallpaperUI();
      if (window.UPD) { window.UPD.state().last = null; window.UPD._syncBadge(); window.UPD._syncRow(); }
      window.App.goto('library'); window.LIB.render();
    })()`);
  } catch (err) { console.log('STEP v1.14.0 failed:', err.message); }

  const e = await js(`window.__E__`);
  console.log('renderer errors:', JSON.stringify(e));
  console.log('shots written to', SHOTS);
}

module.exports = { run };
