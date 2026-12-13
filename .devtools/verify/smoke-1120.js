'use strict';
/*
 * v1.12.0 专项验证：#1 / #2 / #3
 *
 * 必须在 app ready 之前 require main.js —— 它内部要调
 * protocol.registerSchemesAsPrivileged，晚一步就会抛错。
 * userData 指向临时目录，不碰真实书库。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', path.join(os.tmpdir(), 'volumen-smoke-1120-' + process.pid));

require('../../main.js');

let PASS = 0;
let FAIL = 0;
function log(name, ok, extra) {
  if (ok) PASS++; else FAIL++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await sleep(400);
  const wins = BrowserWindow.getAllWindows();
  if (!wins.length) { console.log('NO WINDOW'); app.exit(1); return; }
  const w = wins[0];
  if (w.webContents.isLoading()) {
    await new Promise((r) => w.webContents.once('did-finish-load', r));
  }
  await sleep(700);

  const js = (code) => w.webContents.executeJavaScript(code, true);

  /* ============ #1 清空搜索框后不得再发起检索 ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const step = {};
      // 造一个可用的启用书源：要有 search.url，否则 onlinePool() 过滤掉、根本不会发请求
      S.state.index.sources = [{ id: 'v1120-t', name: '测试源', url: 'https://example.com',
        enabled: true, search: { url: '/s?kw={{key}}', list: 'li' } }];
      S.state.settings.onlineSearch = true;
      window.App.goto('search');
      await w(260);

      // 打桩要打在 SRC._search 上：searchOnline 内部走的是闭包 runSearch()，
      // 直接替换 SRC.searchOnline 会被闭包里的原函数引用绕过。
      const hits = [];
      const origSearch = window.SRC._search;
      window.SRC._search = function (src, kw) { hits.push(kw); return Promise.resolve({ ok: true, data: [] }); };

      const inp = document.getElementById('searchInput');
      const mark = (k) => { step[k] = hits.slice(); hits.length = 0; };

      // 路径 A：打字 -> 420ms 防抖窗口内点清空按钮
      inp.value = '三体';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(60);
      document.getElementById('searchClear').click();
      await w(900);   // 超过 420ms 防抖
      mark('clearBtn');

      // 路径 B：打字 -> 防抖窗口内按 Esc
      inp.value = '活着';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(60);
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await w(900);
      mark('esc');

      // 路径 C：打字 -> 防抖窗口内直接调 clearOnline()
      inp.value = '围城';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(60);
      window.SRC.clearOnline();
      await w(900);
      mark('direct');

      window.SRC._search = origSearch;

      // clearOnline() 本身不管输入框，补一次真正的「清空按钮」再读值
      inp.value = '围城';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(60);
      document.getElementById('searchClear').click();
      await w(200);
      const inputValAfterClear = inp.value;

      const box = document.getElementById('onlineSearch');
      return {
        step,
        inputValAfterClear,
        onlineKw: window.SRC.__online ? SRC.__online.kw : null,
        onlineItems: window.SRC.__online ? SRC.__online.items.length : -1,
        boxHidden: box ? box.classList.contains('hide') : null,
      };
    })()`);

    const late = [].concat(r.step.clearBtn || [], r.step.esc || [], r.step.direct || []);
    log('#1 清空后没有任何迟到的检索被发出', late.length === 0,
      `clearBtn=${JSON.stringify(r.step.clearBtn)} esc=${JSON.stringify(r.step.esc)} direct=${JSON.stringify(r.step.direct)}`);
    /*
     * 输入框的值只反映「最后一次清空动作」。
     * 三条路径里路径 C 是直接调 SRC.clearOnline()，它本来就不负责改输入框，
     * 所以最后一步补一次清空按钮点击，再来读值。
     */
    log('#1 清空后输入框为空', r.inputValAfterClear === '', `"${r.inputValAfterClear}"`);
    log('#1 清空后 ONLINE.kw 被复位', !r.onlineKw, `kw="${r.onlineKw}"`);
    log('#1 清空后在线结果为空', r.onlineItems === 0, `items=${r.onlineItems}`);
    log('#1 清空后在线结果区收起', r.boxHidden === true, `hide=${r.boxHidden}`);
  }

  /* ============ #1b 正常输入仍能检索（没把功能改死） ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('search'); await w(200);
      const hits = [];
      const origSearch = window.SRC._search;
      window.SRC._search = function (src, kw) { hits.push(kw); return Promise.resolve({ ok: true, data: [] }); };
      const inp = document.getElementById('searchInput');
      inp.value = '三体';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(800);
      window.SRC._search = origSearch;
      return { hits };
    })()`);
    log('#1 正常输入仍会触发检索（防抖未被误伤）', r.hits.length === 1,
      `hits=${JSON.stringify(r.hits)}`);
  }

  /* ============ #2 搜索按钮 ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('search'); await w(240);
      const inp = document.getElementById('searchInput');
      const go = document.getElementById('searchGo');

      // 空输入时的状态
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(80);
      const emptyState = { disabled: go.disabled, off: go.classList.contains('off') };

      // 有输入时的状态
      inp.value = '三体';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await w(80);
      const filledState = { disabled: go.disabled, off: go.classList.contains('off') };

      // 点按钮要立刻触发检索（不等防抖）
      const hits = [];
      const origSearch = window.SRC._search;
      window.SRC._search = function (src, kw) {
        hits.push(kw);
        return Promise.resolve({ ok: true, data: [] });
      };
      const t0 = Date.now();
      go.click();
      const dt = Date.now() - t0;
      await w(120);
      window.SRC._search = origSearch;

      const hist = (S.state.settings.search.history || []);
      return {
        emptyState, filledState, hits, dt,
        histHas: hist.includes('三体'),
        query: S.state.query,
        rect: go.getBoundingClientRect ? { w: Math.round(go.getBoundingClientRect().width) } : null,
        label: (go.querySelector('span') || {}).textContent || '',
      };
    })()`);

    log('#2 搜索按钮存在', !!r.rect, JSON.stringify(r.rect));
    log('#2 空输入时按钮禁用', r.emptyState.disabled === true, `disabled=${r.emptyState.disabled}`);
    log('#2 空输入时有淡出标记', r.emptyState.off === true);
    log('#2 有输入时按钮可用', r.filledState.disabled === false, `disabled=${r.filledState.disabled}`);
    log('#2 有输入时淡出标记移除', r.filledState.off === false);
    log('#2 点按钮立即触发检索', r.hits.length === 1, `hits=${JSON.stringify(r.hits)}`);
    log('#2 点按钮不依赖 420ms 防抖', r.dt < 200, `${r.dt}ms`);
    log('#2 点按钮写入搜索历史', r.histHas === true);
    log('#2 点按钮同步 state.query', r.query === '三体', `query="${r.query}"`);
    log('#2 按钮有可见文案', r.label.length > 0, `"${r.label}"`);
  }

  /* ============ #3 20-20-20 / 60-60 双计时线 ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const R = window.REST;
      S.state.settings.readerBreak = { enabled: true, eyeInterval: 20, earInterval: 60 };
      R.clear();
      R.reset();
      const d0 = R.debug();
      const rule = d0.rule;

      // 阈值：眼睛 20 分钟、耳朵 60 分钟
      const eyeTh = 20 * 60000;
      const earTh = 60 * 60000;

      // 只开文本 -> 眼睛线推进，耳朵线不动
      // 注意：阈值给 1ms、主循环还会补「至少 1ms」，所以每次 tick 必定判超
      R.setActive('text', true);
      R._force = { eye: 1, ear: 999999999 };
      R.tick();
      const dText = R.debug();
      R.setActive('text', false);

      // 只听书 -> 耳朵线推进，眼睛线不动
      R.clear(); R.reset();
      R.setActive('listen', true);
      R._force = { eye: 999999999, ear: 1 };
      R.tick();
      const dListen = R.debug();
      R.setActive('listen', false);

      R._force = null;
      return { rule, d0, dText, dListen, eyeTh, earTh };
    })()`);

    log('#3 护眼法则标记为 20-20-20', r.rule.eye === '20-20-20', r.rule.eye);
    log('#3 护耳原则标记为 60-60', r.rule.ear === '60-60', r.rule.ear);
    log('#3 眼睛阈值 = 20 分钟', r.d0.eye.threshold === r.eyeTh,
      `${r.d0.eye.threshold} vs ${r.eyeTh}`);
    log('#3 耳朵阈值 = 60 分钟', r.d0.ear.threshold === r.earTh,
      `${r.d0.ear.threshold} vs ${r.earTh}`);
    log('#3 两条阈值不同（不再共用一个数）', r.d0.eye.threshold !== r.d0.ear.threshold,
      `${r.d0.eye.threshold} / ${r.d0.ear.threshold}`);
    log('#3 文本活跃只统计到眼睛线', r.dText.eye.active === true && r.dText.ear.active === false,
      `eye=${r.dText.eye.active} ear=${r.dText.ear.active}`);
    log('#3 听书活跃只统计到耳朵线', r.dListen.ear.active === true && r.dListen.eye.active === false,
      `eye=${r.dListen.eye.active} ear=${r.dListen.ear.active}`);
  }

  /* ============ #3b 弹窗文案 ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const R = window.REST;
      R._force = null;
      S.state.settings.readerBreak = { enabled: true, eyeInterval: 20, earInterval: 60 };
      R.clear(); R.reset();

      /*
       * popup() 里是 UI.confirm(...) 的直接调用，改 window.UI.confirm 能拦住；
       * 但更稳的做法是不打桩，直接读真实弹窗 DOM —— 顺带验证文案真的渲染出来了。
       */
      const readSheet = () => ({
        title: (document.getElementById('sheetTitle') || {}).textContent || '',
        text: (document.getElementById('sheetText') || {}).textContent || '',
        ok: (document.getElementById('sheetOk') || {}).textContent || '',
        on: (document.getElementById('scrim') || { classList: { contains: () => false } }).classList.contains('on'),
      });
      const dismiss = () => {
        const scrim = document.getElementById('scrim');
        const sheet = document.getElementById('sheet');
        if (scrim) scrim.classList.remove('on');
        if (sheet) sheet.classList.remove('on');
        const ok = document.getElementById('sheetOk');
        if (ok && ok.onclick) ok.onclick();
      };

      // 眼睛：阈值 1ms，跳过一次就超
      R.setActive('text', true);
      R._force = { eye: 1, ear: 999999999 };
      R.tick();
      const eye = readSheet();
      dismiss();
      await w(80);
      R.setActive('text', false);

      // 耳朵：同样处理
      R.clear(); R.reset();
      R.setActive('listen', true);
      R._force = { eye: 999999999, ear: 1 };
      R.tick();
      const ear = readSheet();
      dismiss();
      await w(80);
      R.setActive('listen', false);

      R._force = null;
      const scrim = document.getElementById('scrim');
      if (scrim) scrim.classList.remove('on');

      return { eye, ear };
    })()`);

    const eye = r.eye || {};
    const ear = r.ear || {};

    log('#3 眼睛提醒弹窗出现', !!eye.text && eye.on === true,
      `title="${eye.title}" on=${eye.on}`);
    log('#3 耳朵提醒弹窗出现', !!ear.text && ear.on === true,
      `title="${ear.title}" on=${ear.on}`);
    log('#3 弹窗含用户指定措辞（视力/听力/视疲劳/颈椎）',
      !!eye.text && /为了保护视力和听力/.test(eye.text) && /视疲劳/.test(eye.text) &&
      /颈椎不适/.test(eye.text) && /听力受损/.test(eye.text),
      (eye.text || '').split('\n')[0]);
    log('#3 弹窗尾部接 20-20-20 具体动作',
      !!eye.text && /20 秒/.test(eye.text) && /6 米/.test(eye.text));
    log('#3 护耳提示提到音量 60%',
      !!ear.text && /60%/.test(ear.text));
    log('#3 护耳提示要求暂停/摘下耳机',
      !!ear.text && /摘下耳机/.test(ear.text));
    log('#3 眼睛/耳朵标题不同',
      !!eye.title && !!ear.title && eye.title !== ear.title,
      `${eye.title} vs ${ear.title}`);
    log('#3 眼睛/耳朵按钮文案不同',
      !!eye.ok && !!ear.ok && eye.ok !== ear.ok,
      `${eye.ok} vs ${ear.ok}`);
  }

  /* ============ #3c 设置页 UI ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      S.state.settings.readerBreak = { enabled: true, eyeInterval: 20, earInterval: 60 };
      window.App.goto('settings'); await w(260);
      if (window.SETTINGS && SETTINGS.showSetCat) SETTINGS.showSetCat('general');
      await w(220);
      const eye = document.getElementById('brkEyeInterval');
      const ear = document.getElementById('brkEarInterval');
      const old = document.getElementById('brkInterval');
      const badges = Array.from(document.querySelectorAll('.brk-badge')).map((n) => n.textContent.trim());
      return {
        hasEye: !!eye, hasEar: !!ear, hasOld: !!old,
        eyeVal: eye ? eye.value : null, earVal: ear ? ear.value : null,
        eyeOpts: eye ? Array.from(eye.options).map((o) => o.value) : [],
        earOpts: ear ? Array.from(ear.options).map((o) => o.value) : [],
        badges,
      };
    })()`);

    log('#3 设置页有眼睛间隔下拉', r.hasEye === true);
    log('#3 设置页有耳朵间隔下拉', r.hasEar === true);
    log('#3 旧的单一间隔下拉已移除', r.hasOld === false);
    log('#3 眼睛默认 20 分钟', r.eyeVal === '20', `val=${r.eyeVal}`);
    log('#3 耳朵默认 60 分钟', r.earVal === '60', `val=${r.earVal}`);
    log('#3 页面上有 20-20-20 与 60-60 徽标',
      r.badges.includes('20-20-20') && r.badges.includes('60-60'), JSON.stringify(r.badges));
  }

  /* ============ 旧配置迁移 ============ */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      const R = window.REST;

      // 场景 1：旧值 45（v1.11.0 默认档），阅读沿用、听书取 min(60, 45)
      S.state.settings.readerBreak = { enabled: true, interval: 45 };
      R.clear(); R.reset();
      const d45 = R.debug();
      const c45 = JSON.parse(JSON.stringify(S.state.settings.readerBreak));

      window.App.goto('settings'); await w(200);
      R.sync();
      const eyeSel = document.getElementById('brkEyeInterval');
      const earSel = document.getElementById('brkEarInterval');
      const ui45 = { eye: eyeSel ? eyeSel.value : null, ear: earSel ? earSel.value : null };

      // 场景 2：旧值 90（v1.11.0 最大档），听书必须压到 60 上限
      S.state.settings.readerBreak = { enabled: true, interval: 90 };
      R.clear(); R.reset();
      const d90 = R.debug();
      const c90 = JSON.parse(JSON.stringify(S.state.settings.readerBreak));

      return { d45, c45, ui45, d90, c90 };
    })()`);

    log('#3 旧 interval 被迁到 eyeInterval', r.c45.eyeInterval === 45, JSON.stringify(r.c45));
    log('#3 旧值 45 时听书取 min(60,45)=45', r.c45.earInterval === 45, `ear=${r.c45.earInterval}`);
    log('#3 旧 interval 字段被清除', r.c45.interval === undefined, `interval=${r.c45.interval}`);
    log('#3 迁移后眼睛阈值按旧值生效', r.d45.eye.threshold === 45 * 60000,
      `${r.d45.eye.threshold}`);
    log('#3 旧值 90 时听书封顶 60 分钟', r.c90.earInterval === 60 && r.d90.ear.threshold === 60 * 60000,
      `ear=${r.c90.earInterval} th=${r.d90.ear.threshold}`);
    log('#3 迁移结果与设置页下拉一致', r.ui45.eye === '45' && r.ui45.ear === '45',
      `uiEye=${r.ui45.eye} uiEar=${r.ui45.ear}`);
  }

  /* ============ 无运行时错误 ============ */
  {
    const errs = await js('window.__ERR__ || []');
    log('v1.12.0 三项改动全程无运行时错误', !errs || errs.length === 0,
      JSON.stringify(errs || []));
  }

  console.log(`\n===== ${PASS} PASS / ${FAIL} FAIL =====`);
  app.exit(FAIL === 0 ? 0 : 1);
});
