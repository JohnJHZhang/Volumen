'use strict';
/*
 * v1.10.0 #6 #7 #8 #9 #10 验收（真实主进程，隔离 userData）
 *   #6 没建分组时左侧留白
 *   #7 首页「管理存储」跳到设置的存储与缓存
 *   #8 侧栏品牌区可拖动窗口
 *   #9 书源搜索线程档位 2/4/8/16/32/64/128/256，且不被静默截断
 *   #10 左侧顶部品牌区有徽标、层级清晰
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

const UD = path.join(os.tmpdir(), 'volumen-smoke-610-' + process.pid);
app.setPath('userData', UD);
require('../../main.js');

const ROOT = path.join(UD, 'library');
const P = (...a) => path.join(ROOT, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function log(n, ok, x) {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`);
}

app.whenReady().then(async () => {
  await sleep(2200);
  const w = BrowserWindow.getAllWindows()[0];
  const js = (c) => w.webContents.executeJavaScript(c, true);

  try {
    await js('window.__ERR__=[];window.addEventListener("error",e=>window.__ERR__.push(e.message));0');

    /* ================= #6 未建分组时留白 ================= */
    {
      const r = await js(`(async () => {
        const w = (ms) => new Promise(r => setTimeout(r, ms));
        window.App.goto('library');
        await w(420);
        const box = document.querySelector('#shelfList');
        const before = { html: box.innerHTML.trim(), text: box.textContent.trim() };
        // 造一个分组，确认有分组时仍正常显示
        window.S.addShelf('技术书', null, 'library');
        window.App.refreshCounts();
        window.App.renderShelves ? window.App.renderShelves() : null;
        document.querySelectorAll('.nav-item').forEach(n => {
          if (n.dataset.view === 'library') n.click();
        });
        await w(420);
        return { before, afterText: document.querySelector('#shelfList').textContent.trim() };
      })()`);
      log('#6 未建分组时区域内无文字', r.before.text === '', `text="${r.before.text}"`);
      log('#6 未建分组时无「新建分组」字样', !/新建分组/.test(r.before.html),
        r.before.html.slice(0, 40));
      log('#6 建了分组后能正常显示', /技术书/.test(r.afterText), r.afterText.slice(0, 20));
    }

    /* ================= #7 首页管理存储跳转 ================= */
    {
      const r = await js(`(async () => {
        const w = (ms) => new Promise(r => setTimeout(r, ms));
        window.App.goto('home');
        await w(600);
        const btn = document.querySelector('#hmStoreClear');
        if (!btn) return { noBtn: true };
        btn.click();
        await w(700);
        const view = document.querySelector('#view-settings');
        const activeCat = document.querySelector('#setNav .sn-item.on');
        const storageGroup = document.querySelector('#setBody .set-group[data-set="storage"]');
        return {
          btnText: btn.textContent.trim(),
          viewOn: !!view && view.classList.contains('on'),
          cat: activeCat ? activeCat.dataset.set : '',
          catLabel: activeCat ? activeCat.textContent.trim() : '',
          storageVisible: !!storageGroup && !storageGroup.classList.contains('hide'),
          title: document.querySelector('#viewTitle').textContent.trim(),
        };
      })()`);
      log('#7 首页存在「管理存储」按钮', !r.noBtn && r.btnText.length > 0, r.btnText);
      log('#7 点击后进入设置页', r.viewOn === true);
      log('#7 直接落在「存储与缓存」分类', r.cat === 'storage', `cat=${r.cat} "${r.catLabel}"`);
      log('#7 存储分组可见', r.storageVisible === true);
    }

    /* ================= #8 侧栏品牌区可拖动 ================= */
    {
      const r = await js(`(() => {
        const brand = document.querySelector('.brand');
        const bar = document.querySelector('.titlebar');
        const cs = (n) => n ? getComputedStyle(n)['-webkit-app-region'] : '';
        const kids = brand ? [...brand.children].map(cs) : [];
        return {
          hasBrand: !!brand,
          brandRegion: cs(brand),
          brandKids: kids,
          titlebarRegion: cs(bar),
          // 品牌区里的文字不应拦截鼠标事件（否则点在字上还是拖不动）
          pointer: brand ? getComputedStyle(brand.querySelector('.name')).pointerEvents : '',
          brandH: brand ? Math.round(brand.getBoundingClientRect().height) : 0,
        };
      })()`);
      log('#8 品牌区存在', r.hasBrand);
      log('#8 品牌区为可拖动区域', r.brandRegion === 'drag', `region=${r.brandRegion}`);
      log('#8 品牌区子元素也为 drag', r.brandKids.length > 0 && r.brandKids.every(x => x === 'drag'),
        JSON.stringify(r.brandKids));
      log('#8 品牌区文字不拦截点击', r.pointer === 'none', `pointer=${r.pointer}`);
      log('#8 标题栏仍是可拖动', r.titlebarRegion === 'drag');
      log('#8 品牌区高度合理（>=54）', r.brandH >= 54, `h=${r.brandH}`);
    }

    /* ================= #9 线程档位 ================= */
    {
      const r = await js(`(async () => {
        const w = (ms) => new Promise(r => setTimeout(r, ms));
        window.App.goto('search');
        await w(500);
        const sel = document.querySelector('#osThread');
        const opts = sel ? [...sel.options].map(o => Number(o.value)) : [];
        const cfg0 = window.S.state.settings.sourceSearch.concurrency;
        // 逐个档位写入，确认没有被截断
        const applied = {};
        for (const v of opts) {
          sel.value = String(v);
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          await w(90);
          applied[v] = window.S.state.settings.sourceSearch.concurrency;
        }
        return { opts, cfg0, applied, selected: Number(sel.value) };
      })()`);
      const want = [2, 4, 8, 16, 32, 64, 128, 256];
      log('#9 档位为 2/4/8/16/32/64/128/256',
        JSON.stringify(r.opts) === JSON.stringify(want), JSON.stringify(r.opts));
      const bad = Object.keys(r.applied).filter((k) => Number(k) !== r.applied[k]);
      log('#9 每个档位都被完整接受（无 96 截断）', bad.length === 0,
        bad.length ? JSON.stringify(r.applied) : 'all ok');
      log('#9 选 256 后确实生效', r.applied['256'] === 256, `applied=${r.applied['256']}`);
    }

    /* ================= #9 并发上限（读取路径收敛） ================= */
    {
      /*
       * 收敛发生在 searchCfg() 里：设置里即使残留越界值，
       * 每次真正要用并发数时都会先被夹到 [1,256]，不会真的发 9999 个请求。
       */
      const r = await js(`(() => {
        const s = window.S.state.settings.sourceSearch;
        const prev = s.concurrency;
        s.concurrency = 9999;
        const hi = window.SRC.searchCfg().concurrency;
        s.concurrency = 0;
        const lo = window.SRC.searchCfg().concurrency;
        s.concurrency = 128;
        const ok = window.SRC.searchCfg().concurrency;
        s.concurrency = prev;
        return { hi, lo, ok };
      })()`);
      log('#9 越界上值在使用时被夹到 256', r.hi === 256, `hi=${r.hi}`);
      log('#9 越界下值在使用时被夹到 >=1', r.lo >= 1, `lo=${r.lo}`);
      log('#9 合法值原样保留', r.ok === 128, `ok=${r.ok}`);
    }

    /* ================= #10/#2 品牌区视觉（v1.11.0 起去掉徽标） ================= */
    {
      const r = await js(`(() => {
        const brand = document.querySelector('.brand');
        const mark = document.querySelector('.brand-mark');
        const name = document.querySelector('.brand .name');
        const latin = document.querySelector('.brand .name .latin');
        const sub = document.querySelector('.brand .sub');
        const g = (n, p) => n ? getComputedStyle(n)[p] : '';
        const pad = brand ? g(brand, 'paddingTop') + '/' + g(brand, 'paddingBottom') : '';
        return {
          hasMark: !!mark,
          padTop: brand ? parseFloat(g(brand, 'paddingTop')) : 0,
          padBottom: brand ? parseFloat(g(brand, 'paddingBottom')) : 0,
          pad,
          nameSize: name ? parseFloat(g(name, 'fontSize')) : 0,
          nameWeight: name ? Number(g(name, 'fontWeight')) : 0,
          latinColor: latin ? g(latin, 'color') : '',
          subSpacing: sub ? g(sub, 'letterSpacing') : '',
          subSize: sub ? parseFloat(g(sub, 'fontSize')) : 0,
          text: name ? name.textContent.replace(/\\s+/g, '') : '',
        };
      })()`);
      log('#2 品牌区不再有徽标图标', r.hasMark === false);
      log('#2 顶部留白足够避开 macOS 交通灯', r.padTop >= 22, `top=${r.padTop}px`);
      log('#2 底部留白与导航拉开', r.padBottom >= 14, `bottom=${r.padBottom}px`);
      log('#2 上下留白不对称（上多下少）', r.padTop > r.padBottom,
        `${r.padTop}/${r.padBottom}`);
      log('#10 名称字号 >=15 且加粗', r.nameSize >= 15 && r.nameWeight >= 600,
        `${r.nameSize}px / ${r.nameWeight}`);
      log('#10 「Volumen」与中文分层', /竹卷·Volumen/.test(r.text), r.text);
      log('#10 副标题有字距', parseFloat(r.subSpacing) > 0.03, r.subSpacing);
      log('#10 副标题字号不超过 10.5', r.subSize <= 10.5, `${r.subSize}px`);
    }

    /* ================= 主题切换后品牌区仍可读 ================= */
    {
      const r = await js(`(async () => {
        const w = (ms) => new Promise(r => setTimeout(r, ms));
        const root = document.documentElement;
        const out = {};
        for (const t of ['light', 'dark']) {
          root.setAttribute('data-theme', t);
          await w(200);
          const name = document.querySelector('.brand .name');
          const latin = document.querySelector('.brand .name .latin');
          const sub = document.querySelector('.brand .sub');
          out[t] = {
            nameColor: getComputedStyle(name).color,
            latinColor: getComputedStyle(latin).color,
            subColor: getComputedStyle(sub).color,
          };
        }
        root.setAttribute('data-theme', 'light');
        return out;
      })()`);
      /* v1.11.0（#2）：徽标已移除，改成校验文字三层的配色是否随主题变化 */
      log('#10 亮暗两套主题文字色不同（未写死）',
        r.light.nameColor !== r.dark.nameColor,
        `${r.light.nameColor} vs ${r.dark.nameColor}`);
      log('#10 亮暗两套主题副标题色也不同',
        r.light.subColor !== r.dark.subColor,
        `${r.light.subColor} vs ${r.dark.subColor}`);
      log('#10 「Volumen」在两种主题下都有前景色',
        r.light.latinColor !== 'rgba(0, 0, 0, 0)' && r.dark.latinColor !== 'rgba(0, 0, 0, 0)',
        `${r.light.latinColor} / ${r.dark.latinColor}`);
    }

    /* ================= 无运行时错误 ================= */
    {
      const errs = await js('window.__ERR__ || []');
      log('#6-#10 全程无运行时错误', !errs || errs.length === 0,
        JSON.stringify(errs || []).slice(0, 140));
    }
  } catch (e) {
    fail += 1;
    console.log('FAIL  #6-#10 脚本异常 — ' + (e && e.stack || e));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch (_) {}
  app.exit(fail ? 1 : 0);
});
